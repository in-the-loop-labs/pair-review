// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
const simpleGit = require('simple-git');
const path = require('path');
const fs = require('fs').promises;
const os = require('os');
const { getConfigDir, DEFAULT_CHECKOUT_TIMEOUT_MS } = require('../config');
const { WorktreeRepository, WorktreePoolRepository, generateWorktreeId } = require('../database');
const { getGeneratedFilePatterns } = require('./gitattributes');
const { normalizeRepository } = require('../utils/paths');
const { buildChangedFileEntries } = require('../utils/diff-file-list');
const { decodeGitPath } = require('../utils/git-paths');
const { GIT_DIFF_FLAGS_ARRAY, SIMPLE_GIT_PATH_OPTIONS } = require('./diff-flags');
const { rawFetchNoTags, fetchWithPruneRecovery } = require('./fetch-helpers');
const { spawn, execSync } = require('child_process');

const MISSING_COMMIT_ERROR_CODE = 'PAIR_REVIEW_MISSING_COMMIT';

/**
 * Resolve the PR head branch consistently for stored and REST metadata.
 * @param {Object|null} prData
 * @returns {string}
 */
function getPRHeadBranch(prData) {
  return prData?.head_branch || prData?.head?.ref || '';
}

/**
 * Git worktree manager for handling PR branch checkouts and diffs
 */
class GitWorktreeManager {
  /**
   * Create a new GitWorktreeManager instance
   * @param {sqlite3.Database} [db] - Optional database instance for worktree tracking
   * @param {Object} [options] - Optional settings
   * @param {string} [options.worktreeBaseDir] - Custom base directory for worktrees
   * @param {string} [options.nameTemplate] - Template for worktree directory names
   *   Supported variables: {id}, {pr_number}, {repo}, {owner}
   *   Default: '{id}' (preserves current behavior)
   */
  constructor(db = null, options = {}) {
    this.worktreeBaseDir = options.worktreeBaseDir || path.join(getConfigDir(), 'worktrees');
    this.nameTemplate = options.nameTemplate || '{id}';
    this.db = db;
    this.worktreeRepo = db ? new WorktreeRepository(db) : null;
    this.poolRepo = db ? new WorktreePoolRepository(db) : null;
  }

  /**
   * Create a simple-git instance for a path. Extracted for testability.
   * @param {string} dirPath
   * @returns {import('simple-git').SimpleGit}
   */
  _gitFor(dirPath) {
    return simpleGit(dirPath, SIMPLE_GIT_PATH_OPTIONS);
  }

  /**
   * Apply the name template to generate a worktree directory name
   * @param {Object} context - Template context variables
   * @param {string} context.id - Random worktree ID
   * @param {number} [context.prNumber] - PR number
   * @param {string} [context.repo] - Repository name
   * @param {string} [context.owner] - Repository owner
   * @returns {string} Resolved directory name
   */
  applyNameTemplate(context) {
    let name = this.nameTemplate;
    name = name.replace(/\{id\}/g, context.id);
    if (context.prNumber !== undefined) {
      name = name.replace(/\{pr_number\}/g, String(context.prNumber));
    }
    if (context.repo) {
      name = name.replace(/\{repo\}/g, context.repo);
    }
    if (context.owner) {
      name = name.replace(/\{owner\}/g, context.owner);
    }
    return name;
  }

  /**
   * Resolve which git remote points to the given repository URLs.
   * Compares normalized URLs against all configured remotes. If no match is
   * found, falls back to an existing non-managed remote instead of mutating the
   * repository's git config. This preserves proxy/mirror setups where the
   * canonical fetch URL may differ from GitHub's clone URL.
   *
   * A remote matching `cloneUrl` always wins over one matching `sshUrl`,
   * regardless of `git remote -v` ordering: `cloneUrl` may be the user's
   * explicitly configured `repos[...].clone_url`, while `sshUrl` still comes
   * from the API and can name a different host.
   *
   * @param {Object} git - simple-git instance
   * @param {string} cloneUrl - HTTPS clone URL of the target repository
   * @param {string} sshUrl - SSH URL of the target repository (may be empty/null)
   * @returns {Promise<string>} Remote name to use for fetch/checkout operations
   */
  async resolveRemoteForRepo(git, cloneUrl, sshUrl) {
    const MANAGED_REMOTE = 'pair-review-base';

    // Get all remotes with their URLs
    const remoteOutput = await git.raw(['remote', '-v']);

    if (!remoteOutput || !remoteOutput.trim()) {
      throw new Error(`No remotes configured — cannot resolve base repository for ${cloneUrl}`);
    }

    // Parse remote output into { name: url } map (fetch URLs only).
    // `git remote -v` annotates a partial-clone remote's fetch line with its
    // object filter (`origin<TAB>https://… (fetch) [blob:none]`), so the
    // `(fetch)` marker is not always the end of the line. Anchoring on it
    // would drop every filtered remote — typically `origin` itself on a
    // partial clone — and send resolution to an unrelated remote.
    const remotes = {};
    for (const line of remoteOutput.trim().split('\n')) {
      const match = line.match(/^(\S+)\s+(\S+)\s+\(fetch\)(?:\s|$)/);
      if (match) {
        remotes[match[1]] = match[2];
      }
    }

    /**
     * Normalize a git remote URL for comparison.
     * Strips `.git` suffix, trailing slashes, lowercases, and canonicalizes
     * `ssh://git@host/path` to `git@host:path` form.
     */
    const normalizeUrl = (url) => {
      if (!url) return '';
      let normalized = url.trim().toLowerCase();
      normalized = normalized.replace(/\.git$/, '');
      normalized = normalized.replace(/\/+$/, '');
      // Canonicalize ssh:// protocol form to scp-like form
      const sshProtoMatch = normalized.match(/^ssh:\/\/([^/]+)\/(.+)$/);
      if (sshProtoMatch) {
        normalized = `${sshProtoMatch[1]}:${sshProtoMatch[2]}`;
      }
      return normalized;
    };

    const normalizedCloneUrl = normalizeUrl(cloneUrl);
    const normalizedSshUrl = sshUrl ? normalizeUrl(sshUrl) : '';
    const remoteNames = Object.keys(remotes);
    const fallbackRemote = remotes.origin
      ? 'origin'
      : remoteNames.find((name) => name !== MANAGED_REMOTE) || 'origin';

    // Check each non-managed remote for a direct URL match, in TWO passes:
    // the clone URL first across every remote, only then the SSH URL.
    //
    // A single pass would let `git remote -v` ordering decide between them,
    // which breaks an explicitly configured `repos[...].clone_url`: that value
    // replaces the API's `base.repo.clone_url` but NOT its `ssh_url`, so an
    // earlier-sorting remote matching the (possibly wrong-host) API ssh_url
    // would outrank the remote the user pointed us at. When both URLs name the
    // same repository the two passes pick the same remote as before.
    const nonManagedRemotes = Object.entries(remotes).filter(([name]) => name !== MANAGED_REMOTE);
    for (const target of [normalizedCloneUrl, normalizedSshUrl]) {
      if (!target) {
        continue;
      }
      for (const [name, url] of nonManagedRemotes) {
        if (normalizeUrl(url) === target) {
          console.log(`Found matching remote '${name}' for base repository`);
          return name;
        }
      }
    }

    console.warn(
      `No configured remote matched ${cloneUrl}; using existing remote '${fallbackRemote}' without modifying git config`
    );
    // NOTE: For fork PRs this may return a remote that does not point to the
    // base repository. Callers rely on fetchPRHead's SHA-fallback path and
    // tolerant base-branch fetching to handle this without mutating git config.
    return fallbackRemote;
  }

  /**
   * Convenience wrapper: resolve the correct remote for a PR's base repository.
   * Extracts clone/SSH URLs from prData.repository when available, otherwise
   * constructs a GitHub HTTPS URL from prInfo.owner/repo.
   *
   * @param {Object} git - simple-git instance
   * @param {Object|null} prData - PR data from GitHub API (may be null)
   * @param {Object|null} prInfo - PR info { owner, repo, number } (may be null)
   * @returns {Promise<string>} Remote name to use
   */
  async resolveRemoteForPR(git, prData, prInfo) {
    let cloneUrl, sshUrl;

    if (prData?.repository) {
      cloneUrl = prData.repository.clone_url;
      sshUrl = prData.repository.ssh_url || '';
    }

    // Fallback: construct URL from prInfo
    if (!cloneUrl && prInfo?.owner && prInfo?.repo) {
      cloneUrl = `https://github.com/${prInfo.owner}/${prInfo.repo}.git`;
      sshUrl = '';
    }

    if (!cloneUrl) {
      console.warn('Could not determine base repository URL, falling back to origin');
      return 'origin';
    }

    return this.resolveRemoteForRepo(git, cloneUrl, sshUrl);
  }

  /**
   * Extract a PR number from either { number } or { prNumber } shapes.
   * @param {Object|null} prInfo
   * @returns {number|null}
   */
  getPRNumber(prInfo) {
    if (!prInfo) return null;
    return prInfo.number || prInfo.prNumber || null;
  }

  /**
   * Extract the PR head branch name from either REST or stored PR metadata.
   * @param {Object|null} prData
   * @returns {string}
   */
  getPRHeadBranch(prData) {
    return getPRHeadBranch(prData);
  }

  /**
   * Extract the PR head SHA from either REST or stored PR metadata.
   * @param {Object|null} prData
   * @returns {string}
   */
  getPRHeadSha(prData) {
    return prData?.head?.sha || prData?.head_sha || '';
  }

  /**
   * Extract the PR base SHA from either REST or stored PR metadata.
   * @param {Object|null} prData
   * @returns {string}
   */
  getPRBaseSha(prData) {
    return prData?.base?.sha || prData?.base_sha || '';
  }

  /**
   * Extract the PR base branch from either REST or stored PR metadata.
   * @param {Object|null} prData
   * @returns {string|null}
   */
  getPRBaseBranch(prData) {
    return prData?.base_branch || prData?.base?.ref || null;
  }

  /**
   * Fetch one base branch into its remote-tracking ref (`<remote>/<branch>`),
   * recovering from ref hierarchy conflicts. Throws git's error on failure.
   * @param {Object} git - simple-git instance
   * @param {string} remote
   * @param {string} baseBranch
   * @returns {Promise<void>}
   */
  async fetchBaseBranch(git, remote, baseBranch) {
    await fetchWithPruneRecovery(git, remote, `+refs/heads/${baseBranch}:refs/remotes/${remote}/${baseBranch}`);
  }

  /**
   * Check whether the given commit object is already available locally.
   * @param {Object} git - simple-git instance
   * @param {string} sha
   * @returns {Promise<boolean>}
   */
  async hasCommitLocally(git, sha) {
    if (!sha) {
      return false;
    }

    try {
      const objectType = (await git.raw(['cat-file', '-t', sha])).trim();
      return objectType === 'commit';
    } catch {
      return false;
    }
  }

  /**
   * Check whether `sha` is an ancestor of the remote-tracking branch `ref`.
   * Uses `git merge-base`, which reads the commits behind `sha`: a commit that is
   * present without its parents (a fetch that stopped part-way) is an error here,
   * not reachable. (`merge-base --is-ancestor` would do, but simple-git resolves
   * its silent exit 1 as success, so the two answers could not be told apart.)
   * @param {Object} git - simple-git instance
   * @param {string} sha
   * @param {string} ref - e.g. refs/remotes/origin/main
   * @returns {Promise<{state: 'reachable'|'unreachable'|'no-ref'|'error', error?: Error}>}
   *   unreachable: git read the history and `sha` is not on `ref`;
   *   no-ref: `ref` does not exist; error: git could not answer (its error attached).
   */
  async checkCommitReachable(git, sha, ref) {
    let refSha = '';
    try {
      refSha = (await git.raw(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
    } catch {
      refSha = '';
    }
    if (!refSha) {
      return { state: 'no-ref' };
    }

    try {
      const mergeBase = (await git.raw(['merge-base', sha, refSha])).trim().toLowerCase();
      return { state: mergeBase && mergeBase.startsWith(sha.toLowerCase()) ? 'reachable' : 'unreachable' };
    } catch (error) {
      return { state: 'error', error };
    }
  }

  /**
   * Ensure a specific commit is available locally, fetching when needed.
   *
   * Without `branch`, presence of the commit object is enough; otherwise it is
   * fetched by SHA.
   *
   * With `branch`, presence is not enough: a fetch that stopped part-way can
   * leave the commit without its parents, and `git merge-base` then fails on
   * it. So `git merge-base <sha> <remote>/<branch>` must succeed: then git has
   * read the commit's history down to a common ancestor with the branch (or
   * to its roots, if there is none), and
   * the commit is used, whether or not it is on the local `<remote>/<branch>`
   * (that ref may be behind, or the branch force-pushed). Only when git cannot
   * read that history (or the commit is absent), or `<remote>/<branch>` does
   * not exist locally, is the branch fetched, then the SHA (git refetches a
   * present commit whose history is incomplete). If git still cannot read the
   * history, this fails with git's own error. With no `<remote>/<branch>` even
   * then, a present commit is accepted when the SHA fetch succeeded.
   * @param {Object} git - simple-git instance
   * @param {string} sha
   * @param {string} remote
   * @param {string} label
   * @param {Object} [options]
   * @param {string|null} [options.branch] - Branch on `remote` that should contain `sha`
   * @returns {Promise<void>}
   */
  async ensureCommitAvailable(git, sha, remote, label = 'Commit', { branch = null } = {}) {
    if (!sha) {
      return;
    }

    if (branch) {
      await this._ensureCommitReachable(git, sha, remote, label, branch);
      return;
    }

    if (await this.hasCommitLocally(git, sha)) {
      return;
    }

    let fetchError = null;
    try {
      await rawFetchNoTags(git, [remote, sha]);
    } catch (error) {
      fetchError = error;
    }

    if (await this.hasCommitLocally(git, sha)) {
      return;
    }

    if (fetchError) {
      const error = new Error(`${label} ${sha} is not available locally and fetch from ${remote} failed: ${fetchError.message}`);
      error.code = MISSING_COMMIT_ERROR_CODE;
      error.commitSha = sha;
      error.commitLabel = label;
      error.remote = remote;
      error.cause = fetchError;
      throw error;
    }

    const error = new Error(`${label} ${sha} is not available locally after fetch from ${remote}`);
    error.code = MISSING_COMMIT_ERROR_CODE;
    error.commitSha = sha;
    error.commitLabel = label;
    error.remote = remote;
    throw error;
  }

  /**
   * The `branch` case of ensureCommitAvailable.
   * @private
   */
  async _ensureCommitReachable(git, sha, remote, label, branch) {
    const ref = `refs/remotes/${remote}/${branch}`;
    // 'reachable' and 'unreachable' both mean git read the history down to a
    // common ancestor with the branch (or to its roots), so the commit is
    // usable as it is.
    const readable = (result) => {
      if (result.state === 'reachable') return true;
      if (result.state === 'unreachable') {
        console.log(`${label} ${sha} is not on the local ${remote}/${branch} (behind, or force-pushed); its history is readable, using it`);
        return true;
      }
      return false;
    };

    let check = await this.checkCommitReachable(git, sha, ref);
    if (readable(check)) {
      return;
    }

    const why = check.state === 'no-ref' ? `${remote}/${branch} does not exist locally` : `git cannot read ${label} ${sha} or its history`;
    console.log(`${why}; fetching ${branch} from ${remote}...`);
    let branchFetchError = null;
    try {
      await this.fetchBaseBranch(git, remote, branch);
    } catch (error) {
      branchFetchError = error;
    }
    check = await this.checkCommitReachable(git, sha, ref);
    if (readable(check)) {
      return;
    }

    console.log(`${label} ${sha} is still not readable from ${remote}/${branch}; fetching it from ${remote}...`);
    let shaFetchError = null;
    try {
      await rawFetchNoTags(git, [remote, sha]);
    } catch (error) {
      shaFetchError = error;
    }
    check = await this.checkCommitReachable(git, sha, ref);
    if (readable(check)) {
      return;
    }
    if (check.state === 'no-ref' && !shaFetchError && await this.hasCommitLocally(git, sha)) {
      console.warn(`${remote}/${branch} does not exist locally; using ${label} ${sha} as fetched`);
      return;
    }

    const reasons = [];
    if (check.state === 'error') {
      reasons.push(`git cannot read its history: ${check.error.message.trim()}`);
    } else {
      reasons.push(`${remote}/${branch} does not exist locally`);
    }
    if (branchFetchError) reasons.push(`fetching ${branch} failed: ${branchFetchError.message.trim()}`);
    if (shaFetchError) reasons.push(`fetching ${sha} failed: ${shaFetchError.message.trim()}`);
    const error = new Error(`${label} ${sha} is not reachable from ${remote}/${branch}; ${reasons.join('; ')}`);
    error.code = MISSING_COMMIT_ERROR_CODE;
    error.commitSha = sha;
    error.commitLabel = label;
    error.remote = remote;
    error.cause = check.error || shaFetchError || branchFetchError;
    throw error;
  }

  /**
   * Ensure the PR base commit is available in the local repository before diffing.
   * @param {Object} git - simple-git instance
   * @param {Object|null} prData
   * @param {string} remote
   * @returns {Promise<void>}
   */
  async ensureBaseShaAvailable(git, prData, remote) {
    const baseSha = this.getPRBaseSha(prData);
    if (!baseSha) {
      return;
    }

    console.log(`Ensuring base commit ${baseSha} is available...`);
    await this.ensureCommitAvailable(git, baseSha, remote, 'Base SHA', { branch: this.getPRBaseBranch(prData) });
  }

  /**
   * Fail with a targeted message when a required diff commit is missing locally.
   * @param {Object} git - simple-git instance
   * @param {string} sha
   * @param {string} label
   * @returns {Promise<void>}
   */
  async assertCommitAvailableLocally(git, sha, label = 'Commit') {
    if (!sha) {
      throw new Error(`${label} is required but missing from PR data`);
    }

    if (await this.hasCommitLocally(git, sha)) {
      return;
    }

    const error = new Error(`${label} ${sha} is not available locally. Refresh the worktree to fetch the missing commit before generating the diff.`);
    error.code = MISSING_COMMIT_ERROR_CODE;
    error.commitSha = sha;
    error.commitLabel = label;
    throw error;
  }

  /**
   * Preserve machine-checkable error metadata when wrapping lower-level git failures.
   * @param {string} prefix
   * @param {Error} error
   * @returns {Error}
   */
  wrapError(prefix, error) {
    const wrapped = new Error(`${prefix}: ${error.message}`);
    if (error?.code) wrapped.code = error.code;
    if (error?.commitSha) wrapped.commitSha = error.commitSha;
    if (error?.commitLabel) wrapped.commitLabel = error.commitLabel;
    if (error?.remote) wrapped.remote = error.remote;
    if (error) wrapped.cause = error;
    return wrapped;
  }

  /**
   * Detect whether a fetch failed because the remote does not expose a PR ref.
   * @param {Error} error
   * @returns {boolean}
   */
  isMissingRemoteRefError(error) {
    const message = String(error?.message || '').toLowerCase();
    return message.includes('couldn\'t find remote ref') ||
      message.includes('could not find remote ref') ||
      message.includes('remote ref does not exist') ||
      message.includes('fatal: invalid refspec');
  }

  /**
   * Fetch a PR head into a stable tracking ref, falling back from GitHub PR
   * refs to a direct SHA fetch when the git transport does not expose
   * refs/pull/* (for example, alternate internal fetch backends).
   *
   * @param {Object} git - simple-git instance
   * @param {Object} prInfo - PR info { owner, repo, number } or { prNumber }
   * @param {Object} prData - PR data from GitHub API or stored metadata
   * @param {Object} [options={}]
   * @param {string|null} [options.remote] - Base repository remote to use for PR-ref fetch
   * @returns {Promise<{remote: string, trackingRef: string|null, checkoutTarget: string}>}
   */
  async fetchPRHead(git, prInfo, prData, options = {}) {
    const prNumber = this.getPRNumber(prInfo);
    const headSha = this.getPRHeadSha(prData);
    const baseRemote = options.remote || await this.resolveRemoteForPR(git, prData, prInfo);

    if (!prNumber) {
      throw new Error('Cannot fetch PR head without a PR number');
    }

    const prTrackingRef = `refs/remotes/${baseRemote}/pr-${prNumber}`;

    try {
      // Through fetchWithPruneRecovery so a stale `pr-N/*` remote-tracking
      // hierarchy self-heals instead of failing every fetch for this PR.
      await fetchWithPruneRecovery(git, baseRemote, `+refs/pull/${prNumber}/head:${prTrackingRef}`);
      return {
        remote: baseRemote,
        trackingRef: prTrackingRef,
        checkoutTarget: prTrackingRef
      };
    } catch (prRefError) {
      if (!this.isMissingRemoteRefError(prRefError)) {
        throw prRefError;
      }

      console.warn(`PR ref fetch unavailable for PR #${prNumber} on remote ${baseRemote}, falling back to SHA fetch: ${prRefError.message}`);

      if (!headSha) {
        throw prRefError;
      }

      await rawFetchNoTags(git, [baseRemote, headSha]);
      return {
        remote: baseRemote,
        trackingRef: null,
        checkoutTarget: headSha
      };
    }
  }

  /**
   * Execute a user-provided checkout script in the worktree.
   * The script receives PR context as environment variables and is responsible
   * for configuring sparse-checkout (or any other worktree setup).
   *
   * @param {string} script - Script path or command to execute
   * @param {string} worktreePath - Path to the worktree (used as cwd)
   * @param {Object} env - Environment variables to pass (BASE_BRANCH, HEAD_BRANCH, etc.)
   * @param {number} [timeout=DEFAULT_CHECKOUT_TIMEOUT_MS] - Timeout in milliseconds (default: 5 minutes)
   * @returns {Promise<{stdout: string, stderr: string}>} Script output
   */
  async executeCheckoutScript(script, worktreePath, env, timeout = DEFAULT_CHECKOUT_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const child = spawn(script, [], {
        cwd: worktreePath,
        shell: true,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (data) => {
        const chunk = data.toString();
        stdout += chunk;
        // When PAIR_REVIEW_QUIET_STDOUT is set (headless --json or MCP stdio
        // mode, via redirectConsoleToStderr in src/mcp-stdio.js), stdout is
        // reserved for a machine-readable document (JSON / JSON-RPC). Mirror the
        // child's stdout to stderr in that case so it doesn't corrupt the
        // reserved stream; otherwise mirror it to stdout as before.
        const sink = process.env.PAIR_REVIEW_QUIET_STDOUT ? process.stderr : process.stdout;
        sink.write(chunk);
      });
      child.stderr.on('data', (data) => {
        const chunk = data.toString();
        stderr += chunk;
        process.stderr.write(chunk);
      });

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`Checkout script timed out after ${timeout}ms.\nstdout: ${stdout}\nstderr: ${stderr}`));
      }, timeout);

      child.on('error', (err) => {
        clearTimeout(timer);
        if (err.code === 'ENOENT') {
          reject(new Error(`Checkout script not found: ${script}`));
        } else {
          reject(new Error(`Checkout script failed to start: ${err.message}`));
        }
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({ stdout, stderr });
        } else {
          reject(new Error(`Checkout script exited with code ${code}.\nstdout: ${stdout}\nstderr: ${stderr}`));
        }
      });
    });
  }

  /**
   * Create a git worktree for a PR and checkout to the PR head commit.
   * If the PR has no record, it gets no folder that is already a pool worktree, even
   * one named after this PR: another PR's review may have it.
   * @param {Object} prInfo - PR information { owner, repo, number }
   * @param {Object} prData - PR data from GitHub API
   * @param {string} repositoryPath - Local repository path (main git root)
   * @param {Object} [options] - Optional settings
   * @param {string} [options.worktreeSourcePath] - Path to use as cwd for git worktree add
   *   (to inherit sparse-checkout from an existing worktree). Falls back to repositoryPath.
   * @param {string} [options.checkoutScript] - Path to a script that configures sparse-checkout in the worktree.
   *   When set, worktree is created with --no-checkout from the main git root (no sparse-checkout inheritance),
   *   and the script is executed before checkout with PR context as environment variables.
   * @param {number} [options.checkoutTimeout] - Timeout in ms for checkout script (default: 300000 = 5 minutes)
   * @param {string} [options.explicitId] - When provided, use this ID for the worktrees-table record
   *   instead of generating one. Used by the worktree pool to align the worktrees-table ID with the pool ID.
   * @returns {Promise<{ path: string, id: string }>} Path and database ID of created worktree
   */
  async createWorktreeForPR(prInfo, prData, repositoryPath, options = {}) {
    const { worktreeSourcePath, checkoutScript, checkoutTimeout, explicitId } = options;
    // Check if worktree already exists in DB
    const repository = normalizeRepository(prInfo.owner, prInfo.repo);
    let worktreePath;
    let worktreeRecord = null;

    if (this.worktreeRepo) {
      worktreeRecord = await this.worktreeRepo.findByPR(prInfo.number, repository);
    }

    if (worktreeRecord) {
      // Use existing worktree path from DB
      worktreePath = worktreeRecord.path;

      // Check if the directory still exists on disk
      const directoryExists = await this.pathExists(worktreePath);

      if (directoryExists && await this.isValidGitWorktree(worktreePath)) {
        // Try to reuse existing worktree by refreshing it
        console.log(`Found existing worktree for PR #${prInfo.number} at ${worktreePath}`);
        try {
          const refreshedPath = await this.refreshWorktree(worktreeRecord, prInfo.number, prData, prInfo);
          let returnId = worktreeRecord.id;

          // If explicitId is provided and differs from the existing record's ID,
          // migrate the worktrees-table row to use the pool ID. This happens when
          // pool mode is enabled for a repo that already has legacy worktree records.
          if (explicitId && worktreeRecord.id !== explicitId && this.worktreeRepo) {
            const migrated = await this.worktreeRepo.getOrCreate({
              prNumber: prInfo.number,
              repository,
              branch: this.getPRHeadBranch(prData),
              path: refreshedPath,
              explicitId,
            });
            returnId = migrated.id;
            console.log(`Migrated worktree record from ${worktreeRecord.id} to ${explicitId}`);
          }

          return { path: refreshedPath, id: returnId };
        } catch (refreshError) {
          // If refresh fails due to uncommitted changes, propagate that error
          if (refreshError.message.includes('uncommitted changes')) {
            throw refreshError;
          }
          // For other errors, log and fall through to recreate
          console.log(`Could not refresh existing worktree, will recreate: ${refreshError.message}`);
        }
      } else if (directoryExists) {
        console.log(`Worktree directory at ${worktreePath} is not a valid git worktree, will recreate`);
      } else {
        console.log(`Worktree directory no longer exists at ${worktreePath}, will recreate`);
      }
    } else {
      // Check for legacy worktree before generating new ID
      // Legacy worktrees used naming format: owner-repo-number
      const legacyDirName = `${prInfo.owner}-${prInfo.repo}-${prInfo.number}`;
      const legacyPath = path.join(this.worktreeBaseDir, legacyDirName);
      const legacyExists = !await this.poolRepo?.isPoolPath(legacyPath) && await this.pathExists(legacyPath);

      if (legacyExists && await this.isValidGitWorktree(legacyPath)) {
        console.log(`Found legacy worktree for PR #${prInfo.number} at ${legacyPath}, adopting it`);

        // Create DB record for the legacy worktree — pass explicitId so the record
        // is created with the pool ID when pool mode is active
        if (this.worktreeRepo) {
          worktreeRecord = await this.worktreeRepo.getOrCreate({
            prNumber: prInfo.number,
            repository,
            branch: this.getPRHeadBranch(prData),
            path: legacyPath,
            explicitId,
          });
          console.log(`Created database record for legacy worktree`);
        }

        // Try to refresh and reuse the legacy worktree
        try {
          const refreshedPath = await this.refreshWorktree({ path: legacyPath, id: worktreeRecord?.id }, prInfo.number, prData, prInfo);
          return { path: refreshedPath, id: worktreeRecord?.id };
        } catch (refreshError) {
          // If refresh fails due to uncommitted changes, propagate that error
          if (refreshError.message.includes('uncommitted changes')) {
            throw refreshError;
          }
          // For other errors, log and fall through to recreate with new ID
          console.log(`Could not refresh legacy worktree, will create new one: ${refreshError.message}`);
        }
      }

      // Generate new random ID for worktree directory and apply name template
      const worktreeId = generateWorktreeId();
      const worktreeDirName = this.applyNameTemplate({
        id: worktreeId,
        prNumber: prInfo.number,
        repo: prInfo.repo,
        owner: prInfo.owner
      });
      worktreePath = path.join(this.worktreeBaseDir, worktreeDirName);
      // A template without {id} gives the same path each time the PR is opened
      if (await this.poolRepo?.isPoolPath(worktreePath)) {
        worktreePath += `-${explicitId || worktreeId}`;
      }
    }

    try {
      console.log(`Creating worktree for PR #${prInfo.number} at ${worktreePath}`);

      // Ensure worktree base directory exists
      await this.ensureWorktreeBaseDir();

      // Clean up existing worktree if it exists
      await this.cleanupWorktree(worktreePath);
      
      // Create git instance for the source repository
      const git = this._gitFor(repositoryPath);

      // Resolve which remote points to the PR's base repository (handles forks)
      const remote = await this.resolveRemoteForPR(git, prData, prInfo);

      // Fetch only the specific base branch we need, recovering from ref hierarchy
      // conflicts. Nested REST payloads carry the ref under base.ref rather than
      // base_branch, so accept either form.
      const baseBranch = this.getPRBaseBranch(prData);
      // Start point for `git worktree add`. Normally the remote-tracking base
      // branch; PR payloads carrying only a base SHA fall back to the bare SHA,
      // which must already exist in the source repo's object store — the worktree
      // add happens before ensureBaseShaAvailable could fetch it.
      let startPoint;
      if (baseBranch) {
        startPoint = `${remote}/${baseBranch}`;
        console.log(`Fetching base branch ${baseBranch} from ${remote}...`);
        try {
          await this.fetchBaseBranch(git, remote, baseBranch);
        } catch (fetchError) {
          // Continue anyway - the branch might already be available locally
          console.warn(`Could not fetch base branch ${baseBranch} (${fetchError.message}), will try to use existing ref`);
        }
      } else {
        const baseSha = this.getPRBaseSha(prData);
        if (!baseSha) {
          throw new Error(`Cannot create worktree for PR #${prInfo.number} (${prInfo.owner}/${prInfo.repo}): PR data has neither a base branch nor a base SHA to start from`);
        }
        console.warn(`No base branch recorded for PR #${prInfo.number}; creating the worktree from base SHA ${baseSha} instead`);
        await this.ensureCommitAvailable(git, baseSha, remote, 'Base SHA');
        startPoint = baseSha;
      }
      
      // Create worktree — strategy depends on whether a checkout script is configured
      if (checkoutScript) {
        // With checkout_script: create worktree with --no-checkout from main git root.
        // The script will configure sparse-checkout before files are populated.
        console.log(`Creating worktree at ${worktreePath} from ${startPoint} (--no-checkout, script will configure sparse-checkout)...`);
        try {
          await git.raw(['worktree', 'add', '--no-checkout', worktreePath, startPoint]);
        } catch (worktreeError) {
          if (worktreeError.message.includes('already registered')) {
            console.log('Worktree already registered, trying with --force...');
            await git.raw(['worktree', 'add', '--force', '--no-checkout', worktreePath, startPoint]);
          } else {
            throw worktreeError;
          }
        }
      } else {
        // Without checkout_script: use worktreeSourcePath as cwd if provided
        // (to inherit sparse-checkout from existing worktree)
        const worktreeAddGit = worktreeSourcePath ? this._gitFor(worktreeSourcePath) : git;
        if (worktreeSourcePath) {
          console.log(`Creating worktree at ${worktreePath} from ${startPoint} (inheriting sparse-checkout from ${worktreeSourcePath})...`);
        } else {
          console.log(`Creating worktree at ${worktreePath} from ${startPoint}...`);
        }
        try {
          await worktreeAddGit.raw(['worktree', 'add', worktreePath, startPoint]);
        } catch (worktreeError) {
          if (worktreeError.message.includes('already registered')) {
            console.log('Worktree already registered, trying with --force...');
            await worktreeAddGit.raw(['worktree', 'add', '--force', worktreePath, startPoint]);
          } else {
            throw worktreeError;
          }
        }
      }
      
      // Create git instance for the worktree
      const worktreeGit = this._gitFor(worktreePath);

      // Ensure base SHA is available (in case base branch was force-pushed or rebased)
      await this.ensureBaseShaAvailable(worktreeGit, prData, remote);

      // Fetch the PR head using PR refs when available, with a branch/SHA fallback
      console.log(`Fetching PR #${prInfo.number} head...`);
      const fetchedHead = await this.fetchPRHead(worktreeGit, prInfo, prData, { remote });

      // Execute checkout script if configured (before checkout so sparse-checkout is set up)
      if (checkoutScript) {
        // Fetch the actual head branch by name (for checkout scripts that expect branch refs)
        // This may fail for fork PRs where the branch is in a different repo - that's okay
        const headBranch = this.getPRHeadBranch(prData);
        if (headBranch) {
          try {
            console.log(`Fetching head branch ${headBranch}...`);
            await fetchWithPruneRecovery(worktreeGit, remote, `+refs/heads/${headBranch}:refs/remotes/${remote}/${headBranch}`);
            // Create/update a local branch pointing to the fetched ref so tooling can reference it by name
            await worktreeGit.branch(['-f', headBranch, `${remote}/${headBranch}`]);
          } catch (branchFetchError) {
            // Expected for fork PRs - the branch exists in the fork, not the base repo
            console.log(`Could not fetch head branch (may be from a fork): ${branchFetchError.message}`);
          }
        }

        console.log(`Executing checkout script: ${checkoutScript}`);
        const scriptEnv = {
          BASE_BRANCH: baseBranch,
          HEAD_BRANCH: headBranch,
          BASE_SHA: this.getPRBaseSha(prData),
          HEAD_SHA: this.getPRHeadSha(prData),
          PR_NUMBER: String(prInfo.number),
          WORKTREE_PATH: worktreePath
        };
        await this.executeCheckoutScript(checkoutScript, worktreePath, scriptEnv, checkoutTimeout);
        console.log('Checkout script completed successfully');
      }

      // Checkout to PR head commit
      const targetSha = this.getPRHeadSha(prData);
      if (targetSha) {
        console.log(`Checking out to PR head commit ${targetSha}...`);
        await worktreeGit.checkout([targetSha]);
      } else {
        console.log(`Checking out to PR head ref ${fetchedHead.checkoutTarget}...`);
        await worktreeGit.checkout([fetchedHead.checkoutTarget]);
      }
      
      // Verify we're at the correct commit
      const currentCommit = await worktreeGit.revparse(['HEAD']);
      if (targetSha && currentCommit.trim() !== targetSha) {
        console.warn(`Warning: Expected commit ${targetSha}, but got ${currentCommit.trim()}`);
      }

      // Store/update worktree record in database
      let worktreeDbId;
      if (this.worktreeRepo) {
        const record = await this.worktreeRepo.getOrCreate({
          prNumber: prInfo.number,
          repository,
          branch: this.getPRHeadBranch(prData),
          path: worktreePath,
          explicitId,
        });
        worktreeDbId = record.id;
        console.log(`Worktree record stored in database`);
      }

      console.log(`Worktree created successfully at ${worktreePath}`);
      return { path: worktreePath, id: worktreeDbId };

    } catch (error) {
      console.error('Error creating worktree:', error);
      
      // Clean up on failure
      try {
        await this.cleanupWorktree(worktreePath);
      } catch (cleanupError) {
        console.error('Error during cleanup:', cleanupError);
      }
      
      throw this.wrapError('Failed to create git worktree', error);
    }
  }

  /**
   * Update an existing worktree with latest PR changes
   * @param {string} owner - Repository owner
   * @param {string} repo - Repository name
   * @param {number} number - PR number
   * @param {Object} prData - PR data from GitHub API (for remote resolution)
   * @returns {Promise<string>} Path to updated worktree
   */
  async updateWorktree(owner, repo, number, prData) {
    const prInfo = { owner, repo, number };
    const headSha = this.getPRHeadSha(prData);
    const worktreePath = await this.getWorktreePath(prInfo);

    try {
      // Check if worktree exists
      const exists = await this.worktreeExists(prInfo);
      if (!exists) {
        throw new Error(`Worktree does not exist at ${worktreePath}`);
      }

      console.log(`Updating worktree for PR #${number} at ${worktreePath}`);

      // Create git instance for the worktree
      const worktreeGit = this._gitFor(worktreePath);

      // Resolve which remote points to the PR's base repository (handles forks)
      const remote = await this.resolveRemoteForPR(worktreeGit, prData, prInfo);

      // Fetch only the PR's base branch so ensureBaseShaAvailable does not have to
      // fall back to `git fetch <remote> <sha>`, which some Git servers and mirrors
      // reject (they require uploadpack.allowReachableSHA1InWant). This mirrors the
      // targeted fetch used in createWorktreeForPR; ensureBaseShaAvailable below is
      // the correctness backstop if the ref cannot be updated.
      const baseBranch = this.getPRBaseBranch(prData);
      if (baseBranch) {
        console.log(`Fetching base branch ${baseBranch} from ${remote}...`);
        try {
          await this.fetchBaseBranch(worktreeGit, remote, baseBranch);
        } catch (fetchError) {
          console.warn(`Targeted base-branch fetch failed, will rely on existing refs: ${fetchError.message}`);
        }
      } else {
        console.warn(`No base branch recorded for PR #${number}; skipping targeted base fetch (ensureBaseShaAvailable may fall back to a direct SHA fetch)`);
      }

      await this.ensureBaseShaAvailable(worktreeGit, prData, remote);

      // Fetch the PR head using PR refs when available, with a branch/SHA fallback
      console.log(`Fetching PR #${number} head...`);
      const fetchedHead = await this.fetchPRHead(worktreeGit, prInfo, prData, { remote });

      // Checkout to PR head commit
      console.log(`Checking out to PR head ${headSha || fetchedHead.checkoutTarget}...`);
      await worktreeGit.checkout([fetchedHead.checkoutTarget]);

      // Verify we're at the correct commit
      const currentCommit = await worktreeGit.revparse(['HEAD']);
      if (headSha && currentCommit.trim() !== headSha) {
        console.warn(`Warning: Expected commit ${headSha}, but got ${currentCommit.trim()}`);
      }

      console.log(`Worktree updated successfully at ${worktreePath}`);
      return worktreePath;

    } catch (error) {
      console.error('Error updating worktree:', error);
      throw this.wrapError('Failed to update git worktree', error);
    }
  }

  /**
   * Generate unified diff between base and head branches
   * @param {string} worktreePath - Path to worktree
   * @param {Object} prData - PR data from GitHub API
   * @returns {Promise<string>} Unified diff content
   */
  async generateUnifiedDiff(worktreePath, prData) {
    try {
      const git = this._gitFor(worktreePath);
      const baseSha = this.getPRBaseSha(prData);
      const headSha = this.getPRHeadSha(prData);

      console.log(`Generating diff between ${baseSha} and ${headSha}...`);

      await this.assertCommitAvailableLocally(git, baseSha, 'Base SHA');
      await this.assertCommitAvailableLocally(git, headSha, 'Head SHA');

      // Generate diff between base SHA and head SHA (not branch names)
      // This ensures we compare the exact commits from the PR, even if the base branch has moved
      // Defensive flags to normalize output regardless of user's git config
      // (see src/git/diff-flags.js for rationale)
      const diff = await git.diff([
        `${baseSha}...${headSha}`,
        '--unified=3',
        ...GIT_DIFF_FLAGS_ARRAY
      ]);

      return diff;

    } catch (error) {
      console.error('Error generating diff:', error);
      throw this.wrapError('Failed to generate diff', error);
    }
  }

  /**
   * Get list of changed files in the PR, built from its unified diff.
   *
   * The diff is the one source of PR paths: renames come from its explicit
   * `rename from` / `rename to` lines and counts from its hunks, so
   * changed_files spells every file exactly like the diff headers the
   * browser keys on (see buildChangedFileEntries).
   *
   * @param {string} worktreePath - Path to worktree (for .gitattributes)
   * @param {string} diff - Unified diff from generateUnifiedDiff
   * @returns {Promise<Array>} Array of changed file information
   */
  async getChangedFiles(worktreePath, diff) {
    try {
      const gitattributes = await getGeneratedFilePatterns(worktreePath);
      return buildChangedFileEntries(diff, gitattributes);
    } catch (error) {
      console.error('Error getting changed files:', error);
      throw this.wrapError('Failed to get changed files', error);
    }
  }

  /**
   * Get worktree path for a PR
   * Looks up path from database if available, otherwise falls back to legacy naming
   * @param {Object} prInfo - PR information { owner, repo, number }
   * @returns {Promise<string>} Worktree path
   */
  async getWorktreePath(prInfo) {
    // Try to look up from database first
    if (this.worktreeRepo) {
      const repository = normalizeRepository(prInfo.owner, prInfo.repo);
      const record = await this.worktreeRepo.findByPR(prInfo.number, repository);
      if (record) {
        return record.path;
      }
    }

    // Fallback to legacy naming for backwards compatibility
    // This handles worktrees created before random ID implementation
    const dirName = `${prInfo.owner}-${prInfo.repo}-${prInfo.number}`;
    return path.join(this.worktreeBaseDir, dirName);
  }

  /**
   * Check if worktree exists for a PR
   * @param {Object} prInfo - PR information { owner, repo, number }
   * @returns {Promise<boolean>} Whether worktree exists
   */
  async worktreeExists(prInfo) {
    const worktreePath = await this.getWorktreePath(prInfo);
    
    try {
      const stat = await fs.stat(worktreePath);
      return stat.isDirectory();
    } catch (error) {
      return false;
    }
  }

  /**
   * Resolve the owning git repository for a worktree path.
   * Uses `git rev-parse --git-common-dir` to find the main repo,
   * which works even when worktrees are outside the parent repo directory.
   * @param {string} worktreePath - Path to a worktree
   * @returns {Promise<import('simple-git').SimpleGit|null>} simpleGit instance for the owning repo, or null
   */
  async resolveOwningRepo(worktreePath) {
    try {
      const git = this._gitFor(worktreePath);
      const commonDir = (await git.raw(['rev-parse', '--git-common-dir'])).trim();
      // commonDir is either a .git subdirectory (regular repos) or the bare repo root itself.
      // Only strip the last component when it's actually a .git directory.
      const resolvedCommonDir = path.resolve(worktreePath, commonDir);
      const repoRoot = path.basename(resolvedCommonDir) === '.git'
        ? path.dirname(resolvedCommonDir)
        : resolvedCommonDir;
      return simpleGit(repoRoot);
    } catch {
      return null;
    }
  }

  /**
   * Cleanup a specific worktree
   * @param {string} worktreePath - Path to worktree to cleanup
   * @returns {Promise<void>}
   */
  async cleanupWorktree(worktreePath) {
    try {
      // First try to prune any stale worktree registrations
      await this.pruneWorktrees(worktreePath);

      // Check if worktree exists
      const exists = await this.pathExists(worktreePath);

      if (exists) {
        // Try to remove via git worktree remove first (handles both directory and registration)
        try {
          const owningRepo = await this.resolveOwningRepo(worktreePath);
          if (!owningRepo) {
            throw new Error('Could not resolve owning repository');
          }
          await owningRepo.raw(['worktree', 'remove', '--force', worktreePath]);
          console.log(`Removed worktree via git: ${worktreePath}`);
          return;
        } catch (gitError) {
          console.log('Git worktree remove failed, trying manual cleanup...');
        }

        // git remove failed — remove directory manually
        await this.removeDirectory(worktreePath);
        console.log(`Removed worktree directory: ${worktreePath}`);
      }

    } catch (error) {
      console.warn(`Warning: Could not cleanup worktree at ${worktreePath}: ${error.message}`);
      // Don't throw - this is cleanup, continue with creation
    }
  }

  /**
   * Cleanup all worktrees for a repository
   * @param {string} owner - Repository owner
   * @param {string} repo - Repository name
   * @returns {Promise<void>}
   */
  async cleanupRepositoryWorktrees(owner, repo) {
    try {
      const pattern = `${owner}-${repo}-*`;
      const worktrees = await this.findWorktreesByPattern(pattern);
      
      for (const worktreePath of worktrees) {
        await this.cleanupWorktree(worktreePath);
      }
      
    } catch (error) {
      console.warn(`Warning: Could not cleanup repository worktrees: ${error.message}`);
    }
  }

  /**
   * Ensure worktree base directory exists
   * @returns {Promise<void>}
   */
  async ensureWorktreeBaseDir() {
    try {
      await fs.mkdir(this.worktreeBaseDir, { recursive: true });
    } catch (error) {
      throw new Error(`Could not create worktree directory ${this.worktreeBaseDir}: ${error.message}`);
    }
  }

  /**
   * Check if path exists
   * @param {string} path - Path to check
   * @returns {Promise<boolean>} Whether path exists
   */
  async pathExists(path) {
    try {
      await fs.access(path);
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Check if a directory is a valid git worktree
   * @param {string} dirPath - Directory path to check
   * @returns {Promise<boolean>} Whether directory is a valid git worktree
   */
  async isValidGitWorktree(dirPath) {
    try {
      // A git worktree has a .git file (not directory) that points to the main repo
      const gitPath = path.join(dirPath, '.git');
      const stat = await fs.stat(gitPath);

      // In a worktree, .git is a file containing "gitdir: <path>"
      // In a regular repo, .git is a directory
      if (stat.isFile()) {
        // Verify it's actually a git repo by trying to get the HEAD
        const git = simpleGit(dirPath);
        await git.revparse(['HEAD']);
        return true;
      }

      return false;
    } catch (error) {
      return false;
    }
  }

  /**
   * Remove directory recursively
   * @param {string} dirPath - Directory path to remove
   * @returns {Promise<void>}
   */
  async removeDirectory(dirPath) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
    } catch (error) {
      // Fallback for older Node.js versions
      if (process.platform === 'win32') {
        execSync(`rmdir /s /q "${dirPath}"`, { stdio: 'ignore' });
      } else {
        execSync(`rm -rf "${dirPath}"`, { stdio: 'ignore' });
      }
    }
  }

  /**
   * Find worktrees matching a pattern
   * @param {string} pattern - Pattern to match (e.g., "owner-repo-*")
   * @returns {Promise<Array<string>>} Array of matching worktree paths
   */
  async findWorktreesByPattern(pattern) {
    try {
      const exists = await this.pathExists(this.worktreeBaseDir);
      if (!exists) {
        return [];
      }

      const entries = await fs.readdir(this.worktreeBaseDir);
      const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
      
      return entries
        .filter(entry => regex.test(entry))
        .map(entry => path.join(this.worktreeBaseDir, entry));
        
    } catch (error) {
      console.warn(`Warning: Could not find worktrees by pattern: ${error.message}`);
      return [];
    }
  }

  /**
   * Prune stale worktree registrations from the owning repository.
   * @param {string|import('simple-git').SimpleGit} [worktreePathOrGit] - A worktree path to
   *   resolve the owning repo from, or a SimpleGit instance directly. Falls back to process.cwd().
   * @returns {Promise<void>}
   */
  async pruneWorktrees(worktreePathOrGit) {
    try {
      let git;
      if (worktreePathOrGit && typeof worktreePathOrGit === 'object') {
        git = worktreePathOrGit;
      } else if (typeof worktreePathOrGit === 'string') {
        git = await this.resolveOwningRepo(worktreePathOrGit);
      }
      if (!git) {
        git = simpleGit(process.cwd());
      }
      await git.raw(['worktree', 'prune']);
      console.log('Pruned stale worktree registrations');
    } catch (error) {
      console.log('Could not prune worktrees (this is normal if not in a git repo):', error.message);
    }
  }

  /**
   * Check if a worktree has uncommitted local changes
   * @param {string} worktreePath - Path to worktree
   * @returns {Promise<boolean>} True if there are uncommitted changes
   */
  async hasLocalChanges(worktreePath) {
    try {
      const git = this._gitFor(worktreePath);
      const status = await git.raw(['status', '--porcelain']);
      return status.trim().length > 0;
    } catch (error) {
      console.error('Error checking for local changes:', error);
      throw new Error(`Failed to check for local changes: ${error.message}`);
    }
  }

  /**
   * Refresh an existing worktree with latest PR changes from remote
   * @param {Object} worktreeRecord - Database record for the worktree
   * @param {number} prNumber - PR number to refresh
   * @param {Object} [prData=null] - PR data from GitHub API (for remote resolution)
   * @param {Object} [prInfo=null] - PR info { owner, repo, number } (for remote resolution)
   * @returns {Promise<string>} Path to the refreshed worktree
   * @throws {Error} If worktree has uncommitted changes
   */
  async refreshWorktree(worktreeRecord, prNumber, prData = null, prInfo = null) {
    const worktreePath = worktreeRecord.path;

    try {
      console.log(`Refreshing existing worktree for PR #${prNumber} at ${worktreePath}`);

      // Check for uncommitted changes
      const hasChanges = await this.hasLocalChanges(worktreePath);
      if (hasChanges) {
        throw new Error(`Worktree has uncommitted changes. Please resolve manually at: ${worktreePath}`);
      }

      const git = this._gitFor(worktreePath);

      // Resolve which remote points to the PR's base repository (handles forks)
      const remote = await this.resolveRemoteForPR(git, prData, prInfo);

      // Fetch the PR's base branch first, exactly as createWorktreeForPR and
      // updateWorktree do, so ensureBaseShaAvailable does not have to fall back
      // to `git fetch <remote> <sha>` — a form some servers and mirrors reject.
      const baseBranch = this.getPRBaseBranch(prData);
      if (baseBranch) {
        console.log(`Fetching base branch ${baseBranch} from ${remote}...`);
        try {
          await this.fetchBaseBranch(git, remote, baseBranch);
        } catch (fetchError) {
          console.warn(`Targeted base-branch fetch failed, will rely on existing refs: ${fetchError.message}`);
        }
      } else {
        console.warn(`No base branch recorded for PR #${prNumber}; skipping targeted base fetch (ensureBaseShaAvailable may fall back to a direct SHA fetch)`);
      }

      await this.ensureBaseShaAvailable(git, prData, remote);

      // Fetch the latest PR head from remote
      console.log(`Fetching PR #${prNumber} head from ${remote}...`);
      const fetchedHead = await this.fetchPRHead(git, prInfo || { number: prNumber }, prData, { remote });

      // Reset to the fetched PR head
      console.log(`Resetting worktree to PR head...`);
      await git.raw(['reset', '--hard', fetchedHead.checkoutTarget]);

      // Update last_accessed_at in database
      if (this.worktreeRepo) {
        await this.worktreeRepo.updateLastAccessed(worktreeRecord.id);
        console.log(`Updated last_accessed_at timestamp for worktree`);
      }

      console.log(`Worktree refreshed successfully at ${worktreePath}`);
      return worktreePath;

    } catch (error) {
      // Re-throw errors about uncommitted changes as-is
      if (error.message.includes('uncommitted changes')) {
        throw error;
      }
      console.error('Error refreshing worktree:', error);
      throw this.wrapError('Failed to refresh worktree', error);
    }
  }

  /**
   * Checkout a different PR branch in an existing worktree.
   *
   * Used by stack analysis to switch the shared worktree between PRs.
   * Stores a persistent ref (refs/remotes/<remote>/pr-<N>) instead of
   * overwriting FETCH_HEAD, so multiple PR heads can coexist.
   *
   * @param {string} worktreePath - Absolute path to the worktree
   * @param {number} prNumber - PR number to checkout
   * @param {Object} [options={}]
   * @param {string} [options.remote='origin'] - Git remote name (overridden by resolveRemoteForPR if prData provided)
   * @param {Object} [options.prData=null] - PR data from GitHub API (for fork remote resolution)
   * @param {Object} [options.prInfo=null] - PR info { owner, repo, number } (for fork remote resolution)
   * @returns {Promise<string>} The HEAD SHA after checkout
   * @throws {Error} If the worktree has uncommitted changes
   */
  async checkoutBranch(worktreePath, prNumber, options = {}) {
    const { remote: defaultRemote = 'origin', prData = null, prInfo = null } = options;

    try {
      // 1. Reject if worktree has uncommitted changes
      const hasChanges = await this.hasLocalChanges(worktreePath);
      if (hasChanges) {
        throw new Error(`Worktree has uncommitted changes. Cannot checkout PR #${prNumber} at: ${worktreePath}`);
      }

      const git = this._gitFor(worktreePath);

      // 2. Resolve the correct remote (handles fork PRs)
      const remote = (prData || prInfo)
        ? await this.resolveRemoteForPR(git, prData, prInfo)
        : defaultRemote;

      // 3. Fetch PR head into a persistent ref (or by SHA when refs are unavailable)
      console.log(`Fetching PR #${prNumber} head from ${remote}...`);
      const fetchedHead = await this.fetchPRHead(git, prInfo || { number: prNumber }, prData, { remote });

      // 4. Reset worktree to the fetched ref
      console.log(`Resetting worktree to ${fetchedHead.checkoutTarget}...`);
      await git.raw(['reset', '--hard', fetchedHead.checkoutTarget]);

      // 5. Return the new HEAD SHA
      const headSha = (await git.revparse(['HEAD'])).trim();
      console.log(`Worktree checked out PR #${prNumber} at ${headSha}`);
      return headSha;

    } catch (error) {
      if (error.message.includes('uncommitted changes')) {
        throw error;
      }
      console.error(`Error checking out PR #${prNumber}:`, error);
      throw new Error(`Failed to checkout PR #${prNumber}: ${error.message}`);
    }
  }

  /**
   * Cleanup stale worktrees that haven't been accessed within the retention period
   * @param {number} retentionDays - Number of days to retain worktrees (default: 7)
   * @returns {Promise<Object>} Cleanup result with count and details
   */
  async cleanupStaleWorktrees(retentionDays = 7) {
    const result = {
      cleaned: 0,
      failed: 0,
      errors: []
    };

    if (!this.worktreeRepo) {
      console.log('[pair-review] No database connection, skipping stale worktree cleanup');
      return result;
    }

    try {
      // Calculate the cutoff date
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

      // Find stale worktrees from database
      const staleWorktrees = await this.worktreeRepo.findStale(cutoffDate);

      if (staleWorktrees.length === 0) {
        return result;
      }

      console.log(`[pair-review] Found ${staleWorktrees.length} stale worktrees older than ${retentionDays} days`);

      // Resolve owning repos BEFORE cleanup removes directories
      const owningRepos = new Map();
      for (const worktree of staleWorktrees) {
        try {
          const repo = await this.resolveOwningRepo(worktree.path);
          if (repo) {
            const repoPath = (await repo.raw(['rev-parse', '--git-dir'])).trim();
            if (!owningRepos.has(repoPath)) {
              owningRepos.set(repoPath, repo);
            }
          }
        } catch {
          // ignore - will fall back to manual removal
        }
      }

      for (const worktree of staleWorktrees) {
        try {
          // Try to remove via git worktree remove first
          try {
            const owningRepo = await this.resolveOwningRepo(worktree.path);
            if (!owningRepo) {
              throw new Error('Could not resolve owning repository');
            }
            await owningRepo.raw(['worktree', 'remove', '--force', worktree.path]);
            console.log(`[pair-review] Removed worktree via git: ${worktree.path}`);
          } catch (gitError) {
            // If git worktree remove fails, try manual directory removal
            const exists = await this.pathExists(worktree.path);
            if (exists) {
              await this.removeDirectory(worktree.path);
              console.log(`[pair-review] Removed worktree directory manually: ${worktree.path}`);
            }
          }

          // Delete the database record
          await this.worktreeRepo.delete(worktree.id);
          result.cleaned++;

        } catch (error) {
          result.failed++;
          result.errors.push({
            id: worktree.id,
            path: worktree.path,
            error: error.message
          });
          console.warn(`[pair-review] Failed to cleanup worktree ${worktree.id}: ${error.message}`);
        }
      }

      // Prune each unique owning repo
      for (const repo of owningRepos.values()) {
        await this.pruneWorktrees(repo);
      }

      if (result.cleaned > 0) {
        console.log(`[pair-review] Cleaned up ${result.cleaned} stale worktrees (older than ${retentionDays} days)`);
      }

    } catch (error) {
      console.error('[pair-review] Error during stale worktree cleanup:', error.message);
      result.errors.push({ error: error.message });
    }

    return result;
  }

  /**
   * Get worktree information
   * @param {string} worktreePath - Path to worktree
   * @returns {Promise<Object>} Worktree information
   */
  async getWorktreeInfo(worktreePath) {
    try {
      const git = simpleGit(worktreePath);
      const currentBranch = await git.branch();
      const currentCommit = await git.revparse(['HEAD']);
      
      return {
        path: worktreePath,
        branch: currentBranch.current,
        commit: currentCommit.trim(),
        exists: await this.pathExists(worktreePath)
      };
      
    } catch (error) {
      return {
        path: worktreePath,
        branch: null,
        commit: null,
        exists: false,
        error: error.message
      };
    }
  }

  /**
   * Check if sparse-checkout is enabled for a git repository
   * @param {string} repoPath - Path to the git repository or worktree
   * @returns {Promise<boolean>} Whether sparse-checkout is enabled
   */
  async isSparseCheckoutEnabled(repoPath) {
    try {
      const git = simpleGit(repoPath);
      const config = await git.raw(['config', 'core.sparseCheckout']);
      return config.trim() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Get current sparse-checkout patterns
   * @param {string} repoPath - Path to the git repository or worktree
   * @returns {Promise<string[]>} Array of sparse-checkout patterns
   */
  async getSparseCheckoutPatterns(repoPath) {
    try {
      // `sparse-checkout list` C-quotes names like a diff header does:
      // core.quotePath=false keeps non-ASCII verbatim, and decodeGitPath
      // undoes the quoting git still applies to `"`, `\` and control chars.
      const git = this._gitFor(repoPath);
      const output = await git.raw(['sparse-checkout', 'list']);
      return output.split('\n').filter(Boolean).map(decodeGitPath);
    } catch {
      return [];
    }
  }

  /**
   * Ensure all directories containing changed files are in sparse-checkout.
   * Finds the minimal set of directories to add.
   *
   * @param {string} worktreePath - Path to the worktree
   * @param {Array} changedFiles - Array of changed file objects with filename or file property
   * @returns {Promise<string[]>} Directories that were added
   */
  async ensurePRDirectoriesInSparseCheckout(worktreePath, changedFiles) {
    if (!await this.isSparseCheckoutEnabled(worktreePath)) {
      return [];
    }

    const currentPatterns = await this.getSparseCheckoutPatterns(worktreePath);

    // Extract unique directory paths from changed files
    // Support both {filename} and {file} properties
    const neededDirs = new Set();
    for (const file of changedFiles) {
      const filename = file.filename || file.file;
      if (!filename) continue;
      // Add only the immediate parent directory of the file.
      // Root-level files (no '/') are skipped — cone mode always includes the repo root.
      const lastSlash = filename.lastIndexOf('/');
      if (lastSlash > 0) {
        neededDirs.add(filename.substring(0, lastSlash));
      }
    }

    // Find directories not covered by current patterns.
    // NOTE: This uses startsWith() for directory-based comparison, which only
    // supports cone mode (directory path patterns). Glob-based sparse-checkout
    // patterns (e.g., '*.js', '**/test/') would not be matched correctly.
    // This is acceptable for now since we only support cone mode throughout
    // the worktree implementation. See tech debt tracking for glob support.
    const missingDirs = [...neededDirs].filter(dir => {
      // Check if dir is already covered by an existing pattern
      return !currentPatterns.some(pattern => {
        // Covered if: exact match or dir is inside pattern (pattern is parent).
        // Note: we do NOT check pattern.startsWith(dir + '/') because a child
        // pattern (e.g., 'packages/core') does not cover files directly under
        // the parent directory (e.g., 'packages/package.json').
        return dir === pattern ||
               dir.startsWith(pattern + '/');
      });
    });

    // Find minimal set (remove dirs whose parents are also in missingDirs)
    const minimalDirs = missingDirs.filter(dir => {
      return !missingDirs.some(other =>
        other !== dir && dir.startsWith(other + '/')
      );
    });

    if (minimalDirs.length > 0) {
      const git = simpleGit(worktreePath);
      await git.raw(['sparse-checkout', 'add', ...minimalDirs]);
    }

    return minimalDirs;
  }
}

module.exports = { GitWorktreeManager, MISSING_COMMIT_ERROR_CODE, getPRHeadBranch };
