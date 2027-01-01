// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
'use strict';

const fs = require('fs');
const logger = require('../utils/logger');
const { WorktreePoolRepository, WorktreeRepository, RepoSettingsRepository, generateWorktreeId } = require('../database');
const { GitWorktreeManager, getPRHeadBranch } = require('./worktree');
const { WorktreePoolUsageTracker } = require('./worktree-pool-usage');
const { normalizeRepository } = require('../utils/paths');
const { resolvePoolConfig } = require('../config');
const { isProcessAlive, getBootTimeMs } = require('../utils/process-liveness');

/**
 * Consolidates the worktree pool state machine: absorbs WorktreePoolManager
 * and composes WorktreePoolUsageTracker to provide a single entry point for
 * all pool lifecycle operations (acquire, release, session/analysis tracking,
 * startup rehydration).
 */
class WorktreePoolLifecycle {
  /**
   * @param {Object} db - Database instance
   * @param {Object} config - Configuration object from loadConfig()
   * @param {Object} [_deps={}] - Injected dependencies for testing
   */
  constructor(db, config, _deps = {}) {
    const defaults = {
      poolRepo: new WorktreePoolRepository(db),
      worktreeRepo: new WorktreeRepository(db),
      repoSettingsRepo: new RepoSettingsRepository(db),
      usageTracker: new WorktreePoolUsageTracker(),
      fs: fs,
      simpleGit: require('simple-git'),
      GitWorktreeManager: GitWorktreeManager,
      pid: process.pid,
      isProcessAlive: isProcessAlive,
      getBootTimeMs: getBootTimeMs,
    };
    const deps = { ...defaults, ..._deps };

    this.db = db;
    this.config = config;
    this._poolRepo = deps.poolRepo;
    this._worktreeRepo = deps.worktreeRepo;
    this._repoSettingsRepo = deps.repoSettingsRepo;
    this._usageTracker = deps.usageTracker;
    this._fs = deps.fs;
    this._simpleGit = deps.simpleGit;
    this._GitWorktreeManager = deps.GitWorktreeManager;
    // The process this lifecycle claims pool rows as. Several pair-review
    // processes can share one database; every claim is stamped with this pid
    // and normal releases are gated on still holding the row. The exceptions
    // are user-initiated deletes (releaseForDeletion, destroyPoolWorktree),
    // removal of stale rows just claimed, and failed-reservation cleanup; see
    // WorktreePoolRepository.
    this._pid = deps.pid;
    this._isProcessAlive = deps.isProcessAlive;
    this._getBootTimeMs = deps.getBootTimeMs;
  }

  /**
   * Read-only accessor for the pool repository (used by callers that
   * need direct DB queries, e.g. route handlers checking pool status).
   */
  get poolRepo() {
    return this._poolRepo;
  }

  // ── Absorbed from WorktreePoolManager ────────────────────────────────────

  /**
   * Acquire a pool worktree for a PR review.
   *
   * Claim steps use DB-level serialization (BEGIN IMMEDIATE transactions in
   * poolRepo.claimByPR / claimAvailable) so that concurrent requests cannot
   * grab the same slot -- even across independent instances.
   *
   * Decision tree:
   * 1. Pool worktree already assigned to this PR -> claim atomically, refresh and return.
   *    If another live process is using it -> throw, without touching the row or
   *    the folder and without trying steps 2-4
   * 2. Available (LRU) pool worktree exists -> claim atomically, switch to this PR
   * 3. Pool not full -> create a new pool worktree
   * 4. All slots occupied -> create a standard non-pool worktree (slower fallback)
   *
   * @param {Object} prInfo - { owner, repo, prNumber, repository }
   * @param {Object} prData - { head: { sha, ref }, base: { sha, ref } }
   * @param {string} repositoryPath - Path to the main repository clone
   * @param {Object} options - { worktreeSourcePath, checkoutScript, checkoutTimeout, resetScript, worktreeConfig, poolSize }
   * @returns {Promise<{ worktreePath: string, worktreeId: string }>}
   */
  async acquireForPR(prInfo, prData, repositoryPath, options = {}) {
    const repository = prInfo.repository || normalizeRepository(prInfo.owner, prInfo.repo);
    const { poolSize } = options;

    // 1. Already assigned to this PR? Atomically claim via DB transaction.
    // Throws when another live process is using the worktree for this PR.
    const bootTimeMs = this._getBootTimeMs();
    const existingPool = await this._poolRepo.claimByPR(
      prInfo.prNumber,
      repository,
      this._pid,
      (row) => this._isHeldByLivePeer(row, bootTimeMs)
    );
    if (existingPool) {
      // A grace timer armed for this row's previous use must not fire during
      // the refresh fetch and free the row under this claim.
      this._usageTracker.cancelGrace(existingPool.id);
      if (existingPool.previousHolderPid) {
        logger.info(`Taking over pool worktree ${existingPool.id}, left behind by pid ${existingPool.previousHolderPid} (same PR)`);
      }
      const worktreeRecord = await this._worktreeRepo.findById(existingPool.id);
      if (worktreeRecord) {
        if (!this._fs.existsSync(worktreeRecord.path)) {
          logger.warn(`Pool worktree ${existingPool.id} directory missing from disk (${worktreeRecord.path}) -- removing stale records`);
          await this._poolRepo.delete(existingPool.id);
          await this._worktreeRepo.delete(existingPool.id);
        } else {
          logger.info(`Pool worktree ${existingPool.id} already assigned to PR #${prInfo.prNumber}, refreshing`);
          try {
            return await this._refreshPoolWorktree(existingPool, worktreeRecord, prInfo, prData);
          } catch (err) {
            // Put the row back as it was before the claim. A row that was in_use
            // with no recorded holder stays in_use: an older version may still be
            // reading the folder. A row left behind by a dead process goes back
            // to it, and startup reclaims it.
            try {
              const undone = await this._poolRepo.undoClaim(existingPool.id, existingPool.claim);
              if (undone) {
                logger.info(`Undid claim on pool worktree ${existingPool.id} after refresh failure`);
              } else {
                logger.info(`Pool worktree ${existingPool.id} left alone after refresh failure: no longer held by this claim`);
              }
              // If the row is back with this process, which no longer uses it, free
              // it: the claim cancelled the grace timer that would have.
              // markAvailable leaves any other row alone: one held by another
              // process, or in_use with no holder (an older version may be using
              // it; the next startup reclaims it).
              if (undone && !this._usageTracker.isInUse(existingPool.id)) {
                await this._poolRepo.markAvailable(existingPool.id, this._pid);
              }
            } catch (undoErr) {
              logger.error(`Failed to undo claim on pool worktree ${existingPool.id} after refresh failure: ${undoErr.message}`);
            }
            throw err;
          }
        }
      } else {
        logger.warn(`Orphaned pool entry ${existingPool.id} -- removing`);
        await this._poolRepo.delete(existingPool.id);
      }
    }

    // 2. Available slot (LRU eviction)? Atomically claim via DB transaction.
    const available = await this._poolRepo.claimAvailable(repository, this._pid);
    if (available) {
      this._usageTracker.cancelGrace(available.id);
      const worktreeRecord = await this._worktreeRepo.findById(available.id);
      if (worktreeRecord) {
        if (!this._fs.existsSync(worktreeRecord.path)) {
          logger.warn(`Pool worktree ${available.id} directory missing from disk (${worktreeRecord.path}) -- removing stale records`);
          await this._poolRepo.delete(available.id);
          await this._worktreeRepo.delete(available.id);
        } else {
          logger.info(`Switching pool worktree ${available.id} to PR #${prInfo.prNumber}`);
          return this._switchPoolWorktree(available, worktreeRecord, prInfo, prData, options);
        }
      } else {
        logger.warn(`Orphaned pool entry ${available.id} -- removing`);
        await this._poolRepo.delete(available.id);
      }
    }

    // 3. Pool not full -- atomically reserve a slot, then create
    const poolId = generateWorktreeId();
    const reserved = await this._poolRepo.reserveSlot(poolId, repository, poolSize, this._pid);
    if (reserved) {
      logger.info(`Reserved pool slot ${poolId} for PR #${prInfo.prNumber}, creating worktree`);
      return this._createPoolWorktree(prInfo, prData, repositoryPath, options, poolId);
    }

    // 4. All slots occupied — fall back to a standard non-pool worktree
    //    (slower but functional; the pool is pre-warmed capacity, not a hard limit)
    logger.warn(`Pool full for ${repository} (${poolSize} slots), creating non-pool worktree for PR #${prInfo.prNumber} — setup will be slower`);

    const normalizedPrData = {
      head_sha: prData.head?.sha || prData.head_sha,
      head_branch: getPRHeadBranch(prData),
      base_sha: prData.base?.sha || prData.base_sha,
      base_branch: prData.base?.ref || prData.base_branch,
      repository: prData.repository,
    };

    const normalizedPrInfo = {
      owner: prInfo.owner,
      repo: prInfo.repo,
      number: prInfo.prNumber,
    };

    const worktreeManager = new this._GitWorktreeManager(this.db, options.worktreeConfig || {});
    const { path: worktreePath, id: worktreeId } = await worktreeManager.createWorktreeForPR(
      normalizedPrInfo,
      normalizedPrData,
      repositoryPath,
      { worktreeSourcePath: options.worktreeSourcePath, checkoutScript: options.checkoutScript, checkoutTimeout: options.checkoutTimeout }
    );

    return { worktreePath, worktreeId };
  }

  /**
   * Create a new pool worktree from scratch.
   * Expects that the caller has already reserved a pool slot via
   * poolRepo.reserveSlot(). Delegates to GitWorktreeManager.createWorktreeForPR,
   * then finalizes the reservation on success or deletes it on failure.
   *
   * @param {Object} prInfo
   * @param {Object} prData
   * @param {string} repositoryPath
   * @param {Object} options
   * @param {string} poolId - Pre-reserved pool worktree ID
   * @returns {Promise<{ worktreePath: string, worktreeId: string }>}
   */
  async _createPoolWorktree(prInfo, prData, repositoryPath, options, poolId) {
    const repository = prInfo.repository || normalizeRepository(prInfo.owner, prInfo.repo);
    const { worktreeSourcePath, checkoutScript, checkoutTimeout, worktreeConfig } = options;

    // Build worktree config with pool ID substituted into the name template.
    // Preserve any user-configured template (e.g., '{id}/src' for monorepos)
    // and only replace the {id} placeholder with the pool-specific ID.
    const poolWorktreeConfig = {
      ...(worktreeConfig || {}),
      nameTemplate: (worktreeConfig?.nameTemplate || '{id}').replace(/\{id\}/g, poolId),
    };

    const worktreeManager = new this._GitWorktreeManager(this.db, poolWorktreeConfig);

    // Normalize prData into the shape createWorktreeForPR expects
    const normalizedPrData = {
      head_sha: prData.head?.sha || prData.head_sha,
      head_branch: getPRHeadBranch(prData),
      base_sha: prData.base?.sha || prData.base_sha,
      base_branch: prData.base?.ref || prData.base_branch,
      repository: prData.repository,
    };

    const normalizedPrInfo = {
      owner: prInfo.owner,
      repo: prInfo.repo,
      number: prInfo.prNumber,
    };

    try {
      const { path: worktreePath, id: worktreeId } = await worktreeManager.createWorktreeForPR(
        normalizedPrInfo,
        normalizedPrData,
        repositoryPath,
        { worktreeSourcePath, checkoutScript, checkoutTimeout, explicitId: poolId }
      );

      // Finalize the reservation: set path and mark in_use.
      // Use poolId (the reserved pool slot ID), NOT worktreeId (the worktrees-table ID).
      const finalized = await this._poolRepo.finalizeReservation(poolId, worktreePath, prInfo.prNumber, this._pid);
      if (!finalized) {
        logger.warn(`Pool reservation ${poolId} was no longer creating and held by this process when finalizing; pool row not updated`);
      }

      logger.info(`Created pool worktree ${poolId} at ${worktreePath}`);
      return { worktreePath, worktreeId: poolId };
    } catch (err) {
      // Creation failed -- remove the placeholder to free the slot
      try {
        await this._poolRepo.deleteReservation(poolId);
      } catch (cleanupErr) {
        logger.error(`Failed to delete reservation ${poolId} after creation failure: ${cleanupErr.message}`);
      }
      throw err;
    }
  }

  /**
   * Switch an existing pool worktree to a different PR.
   *
   * @param {Object} poolEntry - Pool table record
   * @param {Object} worktreeRecord - Worktrees table record
   * @param {Object} prInfo
   * @param {Object} prData
   * @param {Object} options
   * @returns {Promise<{ worktreePath: string, worktreeId: string }>}
   */
  async _switchPoolWorktree(poolEntry, worktreeRecord, prInfo, prData, options) {
    // Note: poolEntry was already atomically marked 'switching' by claimAvailable()
    try {
      const git = this._simpleGit(poolEntry.path);
      const worktreeManager = new this._GitWorktreeManager(this.db);

      // Resolve the remote
      const remoteName = await worktreeManager.resolveRemoteForPR(git, prData, {
        owner: prInfo.owner,
        repo: prInfo.repo,
        number: prInfo.prNumber,
      });

      // Fetch new PR refs (incremental -- cheap on a warm worktree) with fallback
      logger.info(`Fetching PR #${prInfo.prNumber} refs into pool worktree ${poolEntry.id}`);
      const fetchedHead = await worktreeManager.fetchPRHead(git, {
        owner: prInfo.owner,
        repo: prInfo.repo,
        number: prInfo.prNumber,
      }, prData, { remote: remoteName });

      // No unconditional base-branch fetch here (it can be slow on a large
      // repo): ensureBaseShaAvailable fetches the base branch, then the SHA,
      // only when git cannot read the base's history or `<remote>/<base>` is
      // missing locally. A base newer than a stale `<remote>/<base>` (the head
      // fetch already brought its history) makes no fetch.
      await worktreeManager.ensureBaseShaAvailable(git, prData, remoteName);

      // Clean the working tree before switching PRs. Without this, untracked
      // files (build artifacts, generated code) from the previous PR leak into
      // the new checkout, and modified tracked files can cause checkout to fail.
      // Use -fd (not -fdx) to preserve gitignored files like node_modules that
      // the resetScript may depend on.
      await git.reset(['--hard', 'HEAD']);
      await git.clean('f', ['-d']);

      // Checkout specific head SHA (stored SHA in restore mode, latest in fresh mode)
      const targetSha = worktreeManager.getPRHeadSha(prData);
      if (targetSha) {
        await git.checkout([targetSha]);
      } else {
        await git.checkout([fetchedHead.checkoutTarget]);
      }

      // Run reset_script if configured
      if (options.resetScript) {
        logger.info(`Executing reset script: ${options.resetScript}`);
        const headRef = getPRHeadBranch(prData);
        const baseRef = prData.base?.ref || prData.base_branch || '';
        const headSha = worktreeManager.getPRHeadSha(prData);
        const baseSha = worktreeManager.getPRBaseSha(prData);

        const scriptEnv = {
          BASE_BRANCH: baseRef,
          HEAD_BRANCH: headRef,
          BASE_SHA: baseSha,
          HEAD_SHA: headSha,
          PR_NUMBER: String(prInfo.prNumber),
          WORKTREE_PATH: poolEntry.path,
        };
        await worktreeManager.executeCheckoutScript(
          options.resetScript, poolEntry.path, scriptEnv, options.checkoutTimeout
        );
      }

      // Update worktrees table. A temporary folder this PR already has is kept:
      // another process may be reading it, and stale cleanup removes it later.
      await this._worktreeRepo.switchPR(poolEntry.id, prInfo.prNumber, getPRHeadBranch(prData));

      // Forcefully clear all previous tracking state (sessions, analyses, grace
      // timers, review mappings) before assigning to the new PR. Without this,
      // zombie holds from the previous PR could trigger a false onIdle event
      // that marks the worktree available while the new PR is using it.
      this._usageTracker.clearWorktree(poolEntry.id);

      // Mark in_use in pool table -- only if the row is still switching under
      // this process. False means it was taken over mid-switch.
      const marked = await this._poolRepo.markInUse(poolEntry.id, prInfo.prNumber, this._pid, 'switching');
      if (!marked) {
        throw new Error(`pool worktree ${poolEntry.id} was taken over during switch`);
      }

      logger.info(`Switched pool worktree ${poolEntry.id} to PR #${prInfo.prNumber}`);
      return { worktreePath: poolEntry.path, worktreeId: poolEntry.id };
    } catch (err) {
      // Roll back to available on failure (only while still switching under
      // this process -- never frees a row someone else now holds)
      try {
        await this._poolRepo.abandonSwitch(poolEntry.id, this._pid);
      } catch (rollbackErr) {
        logger.error(`Failed to roll back pool worktree ${poolEntry.id} status: ${rollbackErr.message}`);
      }
      throw err;
    }
  }

  /**
   * Refresh an existing pool worktree that is already assigned to the right PR.
   * Delegates to GitWorktreeManager.refreshWorktree for the git operations,
   * then ensures the pool entry is marked as in_use.
   *
   * @param {Object} poolEntry - Pool table record
   * @param {Object} worktreeRecord - Worktrees table record
   * @param {Object} prInfo
   * @param {Object} prData
   * @returns {Promise<{ worktreePath: string, worktreeId: string }>}
   */
  async _refreshPoolWorktree(poolEntry, worktreeRecord, prInfo, prData) {
    const targetSha = prData.head?.sha || prData.head_sha;
    let alreadyAtTarget = false;
    if (targetSha) {
      try {
        const git = this._simpleGit(poolEntry.path);
        const currentHead = (await git.revparse(['HEAD'])).trim();
        if (currentHead === targetSha) {
          const worktreeManager = new this._GitWorktreeManager(this.db);
          const remote = await worktreeManager.resolveRemoteForPR(git, prData, {
            owner: prInfo.owner,
            repo: prInfo.repo,
            number: prInfo.prNumber,
          });
          await worktreeManager.ensureBaseShaAvailable(git, prData, remote);
          alreadyAtTarget = true;
        }
      } catch (err) {
        logger.warn(`Could not check HEAD of pool worktree ${poolEntry.id}: ${err.message}`);
      }
    }
    // Outside the try above: a takeover detected here must propagate, not
    // fall through to a full refresh (reset/clean) of a row someone else holds.
    if (alreadyAtTarget) {
      logger.info(`Pool worktree ${poolEntry.id} already at target SHA ${targetSha.slice(0, 8)}, skipping refresh`);
      await this._markRefreshedInUse(poolEntry.id, prInfo.prNumber);
      return { worktreePath: poolEntry.path, worktreeId: poolEntry.id };
    }

    const normalizedPrData = {
      head_sha: prData.head?.sha || prData.head_sha,
      head_branch: getPRHeadBranch(prData),
      base_sha: prData.base?.sha || prData.base_sha,
      base_branch: prData.base?.ref || prData.base_branch,
      repository: prData.repository,
    };

    const normalizedPrInfo = {
      owner: prInfo.owner,
      repo: prInfo.repo,
      number: prInfo.prNumber,
    };

    // Pool worktrees are unattended — dirty state is leftover noise, not
    // intentional edits.  Clean before refresh so refreshWorktree's
    // hasLocalChanges guard never trips.  Mirrors _switchPoolWorktree cleanup.
    const refreshGit = this._simpleGit(poolEntry.path);
    await refreshGit.reset(['--hard', 'HEAD']);
    await refreshGit.clean('f', ['-d']);

    const worktreeManager = new this._GitWorktreeManager(this.db);
    await worktreeManager.refreshWorktree(worktreeRecord, normalizedPrInfo.number, normalizedPrData, normalizedPrInfo);

    // refreshWorktree fetches from GitHub and resets to FETCH_HEAD, which is
    // the latest PR head.  In restore mode targetSha may be an older commit
    // from the cached review.  Explicitly check out the target SHA so the
    // worktree lands on the expected commit rather than FETCH_HEAD.
    if (targetSha) {
      try {
        const git = this._simpleGit(poolEntry.path);
        await git.checkout([targetSha]);
      } catch (err) {
        logger.warn(`Could not checkout target SHA ${targetSha.slice(0, 8)} in pool worktree ${poolEntry.id}, continuing at FETCH_HEAD: ${err.message}`);
      }
    }

    // Ensure pool entry is still in_use for this PR under this process
    await this._markRefreshedInUse(poolEntry.id, prInfo.prNumber);

    logger.info(`Refreshed pool worktree ${poolEntry.id} for PR #${prInfo.prNumber}`);
    return { worktreePath: poolEntry.path, worktreeId: poolEntry.id };
  }

  /**
   * Conditionally confirm a refreshed pool row is still in_use for the PR
   * under this process. Throws if it was taken over while refreshing.
   *
   * @param {string} worktreeId - Pool worktree ID
   * @param {number} prNumber - PR number
   * @private
   */
  async _markRefreshedInUse(worktreeId, prNumber) {
    const marked = await this._poolRepo.markInUse(worktreeId, prNumber, this._pid, 'in_use');
    if (!marked) {
      throw new Error(`pool worktree ${worktreeId} was taken over during refresh`);
    }
  }

  /**
   * Take an `available` pool worktree that still carries this PR back into
   * use under this process (the setup route's reclaim fast path). Atomic and
   * conditional: false when a peer claimed or reassigned the row first.
   *
   * @param {string} worktreeId - Pool worktree ID
   * @param {number} prNumber - PR number the row must still carry
   * @returns {Promise<boolean>} true if the row was reclaimed
   */
  async reclaimForPR(worktreeId, prNumber) {
    return this._poolRepo.reclaimAvailableForPR(worktreeId, prNumber, this._pid);
  }

  // ── New lifecycle methods ────────────────────────────────────────────────

  /**
   * Register a WebSocket session for a pool worktree.
   * Looks up the worktree by review ID, then adds the session to the
   * in-memory usage tracker.
   *
   * @param {number} reviewId - The review ID to look up
   * @param {string} sessionKey - Unique key for this WS connection
   * @returns {Promise<{ worktreeId: string }|null>} worktreeId if found, null otherwise
   */
  async startSession(reviewId, sessionKey) {
    const entry = await this._poolRepo.findByReviewId(reviewId);
    if (!entry) return null;

    this._usageTracker.addSession(entry.id, sessionKey);
    return { worktreeId: entry.id };
  }

  /**
   * Remove a WebSocket session from the usage tracker.
   * Synchronous -- does not touch the database.
   *
   * @param {string} worktreeId - Pool worktree ID
   * @param {string} sessionKey - Unique key for the WS connection
   */
  endSession(worktreeId, sessionKey) {
    this._usageTracker.removeSession(worktreeId, sessionKey);
  }

  /**
   * Register an AI analysis for a pool worktree.
   * Looks up the worktree by review ID, then adds the analysis to the
   * in-memory usage tracker.
   *
   * @param {number} reviewId - The review ID to look up
   * @param {string} analysisId - Unique analysis identifier
   * @returns {Promise<string|null>} worktreeId if found, null otherwise
   */
  async startAnalysis(reviewId, analysisId) {
    const entry = await this._poolRepo.findByReviewId(reviewId);
    if (!entry) return null;

    this._usageTracker.addAnalysis(entry.id, analysisId);
    return entry.id;
  }

  /**
   * Remove an analysis hold from the usage tracker by analysis ID.
   * Synchronous -- does not touch the database.
   *
   * @param {string} analysisId - Unique analysis identifier
   */
  endAnalysis(analysisId) {
    this._usageTracker.removeAnalysisById(analysisId);
  }

  /**
   * Release a worktree for deletion: clear usage state first, then
   * mark available in the database. User-initiated, so unconditional
   * (whoever holds the row).
   *
   * @param {string} worktreeId - Pool worktree ID
   */
  async releaseForDeletion(worktreeId) {
    this._usageTracker.clearWorktree(worktreeId);
    await this._poolRepo.forceMarkAvailable(worktreeId);
  }

  /**
   * Release a worktree after a headless analysis completes: clear in-memory
   * usage state first, then mark available in the database. Clearing state
   * before the DB write prevents a race where another request claims the slot
   * (after the DB write) and then has its tracking state wiped by clearWorktree.
   *
   * The DB write only frees a row this process still holds; a row another
   * process has since taken over is left alone.
   *
   * @param {string} worktreeId - Pool worktree ID
   * @returns {Promise<boolean>} true if the row was released, false if this
   *   process no longer held it
   */
  async releaseAfterHeadless(worktreeId) {
    this._usageTracker.clearWorktree(worktreeId);
    return this._poolRepo.markAvailable(worktreeId, this._pid);
  }

  /**
   * Permanently destroy a pool worktree: cancel active analyses, clear
   * in-memory tracking, remove from disk, and delete from both DB tables.
   *
   * Unlike releaseForDeletion (which merely marks the slot available),
   * this removes the worktree entirely. The pool will create a replacement
   * when the next acquireForPR call triggers reserveSlot.
   *
   * @param {string} worktreeId - Pool worktree ID
   * @param {Object} [options={}]
   * @param {Function} [options.cancelAnalyses] - Async callback(worktreeId, analysisIdSet) to cancel running analyses
   */
  async destroyPoolWorktree(worktreeId, { cancelAnalyses } = {}) {
    const poolEntry = await this._poolRepo.getPoolEntry(worktreeId);
    if (poolEntry && (poolEntry.status === 'creating' || poolEntry.status === 'switching')) {
      throw new Error(`Cannot delete worktree ${worktreeId}: currently ${poolEntry.status}`);
    }

    const activeIds = this._usageTracker.getActiveAnalyses(worktreeId);
    if (activeIds.size > 0 && cancelAnalyses) {
      await cancelAnalyses(worktreeId, activeIds);
    }

    this._usageTracker.clearWorktree(worktreeId);

    const record = await this._worktreeRepo.findById(worktreeId);
    if (record && record.path) {
      try {
        const mgr = new this._GitWorktreeManager(this.db);
        await mgr.cleanupWorktree(record.path);
      } catch (err) {
        logger.warn(`Could not clean up pool worktree ${worktreeId} from disk: ${err.message}`);
      }
    }

    await this._poolRepo.delete(worktreeId);
    await this._worktreeRepo.delete(worktreeId);
    logger.info(`Destroyed pool worktree ${worktreeId}`);
  }

  /**
   * Set the review ID that owns a pool worktree (persistent ownership).
   *
   * @param {string} worktreeId - Pool worktree ID
   * @param {number|null} reviewId - Review ID that owns the worktree
   */
  async setReviewOwner(worktreeId, reviewId) {
    await this._poolRepo.setCurrentReviewId(worktreeId, reviewId);
  }

  /**
   * Free a worktree the server has just prepared unless a browser tab or an
   * analysis starts using it within the grace period. Without this, closing
   * the tab during setup would leave the worktree in_use until the server exits.
   *
   * Only for setup done by a server. A terminal headless run releases its own
   * worktree, and a timer could free it mid-run.
   *
   * @param {string} worktreeId - Pool worktree ID
   */
  releaseIfUnused(worktreeId) {
    this._usageTracker.startGraceIfIdle(worktreeId);
  }

  /**
   * Return the set of active analysis IDs for a worktree.
   *
   * @param {string} worktreeId - Pool worktree ID
   * @returns {Set<string>} Active analysis IDs (may be empty)
   */
  getActiveAnalyses(worktreeId) {
    return this._usageTracker.getActiveAnalyses(worktreeId);
  }

  /**
   * Decide whether another live process holds a pool row. Used at startup
   * (resetAndRehydrate leaves such rows alone) and when claiming the row a PR
   * already has (acquireForPR refuses).
   *
   * False when: no holder recorded (legacy rows); the holder is this pid (at
   * startup it means the pid was reused, since a process that has just started
   * holds nothing; later it is this process's own row); the claim time is
   * missing, unparseable or before the OS booted; or the holder process no
   * longer exists. Uncertain liveness answers count as alive, and so does a
   * pid that another program has reused since the claim.
   *
   * @param {{holder_pid: number|null, holder_claimed_at: string|null}} row
   * @param {number} bootTimeMs - OS boot time (ms since epoch)
   * @returns {boolean}
   * @private
   */
  _isHeldByLivePeer(row, bootTimeMs) {
    if (row.holder_pid == null) return false;
    if (row.holder_pid === this._pid) return false;
    const claimedAtMs = row.holder_claimed_at ? Date.parse(row.holder_claimed_at) : NaN;
    if (Number.isNaN(claimedAtMs) || claimedAtMs < bootTimeMs) return false;
    return this._isProcessAlive(row.holder_pid);
  }

  /**
   * Reset stale pool entries and rehydrate preserved ones on startup.
   *
   * MUST run before this process acquires any pool worktree (true for both
   * callers, src/main.js and src/server.js): the startup liveness check
   * treats rows stamped with this process's own pid as left over by a dead
   * process that had the same pid.
   *
   * This method:
   * 1. Calls resetStaleAndPreserve() to clean up stale DB entries and
   *    identify entries with valid review ownership. Rows held by another
   *    live pair-review process are skipped; preserved rows are taken over
   *    by this process
   * 2. Wires the onIdle callback with retry logic (2 attempts, 1s delay)
   *    so that idle worktrees are automatically marked available
   * 3. Rehydrates preserved entries by triggering a synthetic
   *    session add/remove cycle, which starts the grace-period timer.
   *    If a real user reconnects before the timer fires, their WS
   *    session will cancel it automatically.
   *
   * @returns {Promise<Array<{id: string, current_review_id: number}>>} Preserved entries
   */
  async resetAndRehydrate() {
    // 1. Reset stale entries and get preserved ones
    const bootTimeMs = this._getBootTimeMs();
    const preserved = await this._poolRepo.resetStaleAndPreserve(
      this._pid,
      (row) => !this._isHeldByLivePeer(row, bootTimeMs)
    );
    if (preserved.length > 0) {
      logger.info(`Pool startup: preserved ${preserved.length} active worktree(s)`);
    }

    // 1b. Adopt existing non-pool worktrees into pool for pool-enabled repos
    const adopted = await this._adoptExistingWorktrees();
    for (const entry of adopted) {
      preserved.push(entry);
    }

    // 2. Wire up idle callback with retry logic (2 attempts, 1s delay)
    this._usageTracker.onIdle = async (worktreeId) => {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const released = await this._poolRepo.markAvailable(worktreeId, this._pid);
          if (released) {
            logger.info(`Pool worktree ${worktreeId} is now available`);
          } else {
            // Not an error: the row is no longer in_use under this process
            // (freed, switched, or taken over). Retrying cannot change that.
            logger.info(`Pool worktree ${worktreeId} idle but not released: no longer held by this process`);
          }
          return;
        } catch (err) {
          if (attempt < 2) {
            logger.warn(`Failed to release pool worktree ${worktreeId} (attempt ${attempt}), retrying: ${err.message}`);
            await new Promise(r => setTimeout(r, 1000));
          } else {
            logger.error(`Failed to release pool worktree ${worktreeId} after ${attempt} attempts: ${err.message}`);
          }
        }
      }
    };

    // 3. Rehydrate preserved entries by triggering grace-period timers
    if (preserved.length > 0) {
      logger.info(`Pool startup: preserved ${preserved.length} active worktree(s), starting grace periods`);
      for (const entry of preserved) {
        // Add then immediately remove a synthetic session to trigger the
        // idle grace period timer. If a real user reconnects before the
        // timer fires, their WS session will cancel it automatically.
        this._usageTracker.addSession(entry.id, 'startup-rehydration');
        this._usageTracker.removeSession(entry.id, 'startup-rehydration');
      }
    }

    return preserved;
  }

  /**
   * Adopt existing non-pool worktrees into the pool for repos that have pool_size configured.
   * Worktrees already in worktree_pool are skipped. Adoption stops at pool capacity.
   *
   * Returns adopted entries that have `status = 'in_use'` so the caller can
   * rehydrate them with synthetic sessions (same as preserved entries).
   *
   * @returns {Promise<Array<{id: string, current_review_id: number}>>} Adopted in_use entries
   * @private
   */
  async _adoptExistingWorktrees() {
    const config = this.config || {};
    const repoSettingsRows = await this._repoSettingsRepo.findPoolConfiguredRepoSettings();
    const settingsByRepo = new Map(
      repoSettingsRows.map(row => [String(row.repository).toLowerCase(), row])
    );
    const repoNames = new Set(Object.keys(config.repos || {}));
    for (const row of repoSettingsRows) {
      repoNames.add(String(row.repository).toLowerCase());
    }
    const adoptedInUse = [];

    for (const repoName of repoNames) {
      const repoSettings = settingsByRepo.get(String(repoName).toLowerCase()) || null;
      const { poolSize } = resolvePoolConfig(config, repoName, repoSettings);
      if (!poolSize) continue;

      // Count existing pool entries for this repo
      const existingCount = await this._poolRepo.countForRepo(repoName);
      if (existingCount >= poolSize) continue; // already at capacity

      // Find worktrees for this repo that are NOT in the pool (includes review ID via JOIN)
      const orphans = await this._poolRepo.findOrphanWorktrees(repoName);

      let adopted = 0;
      for (const orphan of orphans) {
        if (existingCount + adopted >= poolSize) break; // respect capacity

        // Skip orphans whose directory no longer exists on disk
        if (!this._fs.existsSync(orphan.path)) {
          logger.warn(`Pool startup: skipping adoption of ${orphan.id} — directory missing (${orphan.path})`);
          continue;
        }

        if (orphan.reviewId) {
          // Adopt as in_use with review ownership
          await this._poolRepo.create({
            id: orphan.id,
            repository: orphan.repository,
            path: orphan.path,
            prNumber: orphan.pr_number,
            holderPid: this._pid,
          });
          await this._poolRepo.setCurrentReviewId(orphan.id, orphan.reviewId);
          adoptedInUse.push({ id: orphan.id, current_review_id: orphan.reviewId });
          logger.info(`Pool startup: adopted worktree ${orphan.id} for PR #${orphan.pr_number} (in_use, review ${orphan.reviewId})`);
        } else {
          // Adopt as available (no active review)
          await this._poolRepo.create({
            id: orphan.id,
            repository: orphan.repository,
            path: orphan.path,
          });
          logger.info(`Pool startup: adopted worktree ${orphan.id} for PR #${orphan.pr_number} (available, no review)`);
        }

        adopted++;
      }

      if (adopted > 0) {
        logger.info(`Pool startup: adopted ${adopted} worktree(s) for ${repoName}`);
      }
    }

    return adoptedInUse;
  }
}

module.exports = { WorktreePoolLifecycle };
