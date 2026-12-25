// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
const { findGitRoot, getHeadSha, getCurrentBranch, getRepositoryName, generateScopedDiff, generateLocalReviewId, computeScopedDigest, findMainGitRoot, resolveScopeAndBase, persistScopeSelection } = require('../local-review');
const { ReviewRepository, RepoSettingsRepository } = require('../database');
const { localReviewDiffs } = require('../routes/shared');
const { fireHooks, hasHooks } = require('../hooks/hook-runner');
const { buildReviewStartedPayload, buildReviewLoadedPayload, getCachedUser } = require('../hooks/payloads');
const { STOPS } = require('../local-scope');
const logger = require('../utils/logger');
const { isLocalPathUrlError, rejectUrlLikeLocalReviewPath } = require('../utils/local-path-input');
const path = require('path');
const fs = require('fs').promises;

/**
 * Orchestrate local review setup with progress callbacks.
 *
 * Each step reports { step, status, message } via onProgress so callers
 * (CLI, MCP, future GUI) can render progress however they choose.
 *
 * @param {Object} options
 * @param {Object} options.db - Initialized database instance
 * @param {string} options.targetPath - Path to review (file or directory)
 * @param {Function} [options.onProgress] - Progress callback ({ step, status, message })
 * @param {Object} [options.config] - App config (for hooks)
 * @param {Object} [options.flags] - Scope override { scope?, base? } forwarded from
 *   a delegated `--scope`/`--base` launch. The route MUST have validated these
 *   first. Absent flags leave scope resolution at persisted/default (unchanged).
 * @returns {Promise<Object>} Review session info
 */
async function setupLocalReview({ db, targetPath, onProgress, config, flags = {} }) {
  const progress = typeof onProgress === 'function'
    ? onProgress
    : () => {};

  // ── Step: validate ──────────────────────────────────────────────────
  let resolvedPath;
  try {
    progress({ step: 'validate', status: 'running', message: 'Validating target path...' });
    rejectUrlLikeLocalReviewPath(targetPath, config);
    resolvedPath = path.resolve(targetPath);
    await fs.access(resolvedPath);
    progress({ step: 'validate', status: 'completed', message: `Path resolved to ${resolvedPath}` });
  } catch (err) {
    // Branch on the error CODE, never the message: the URL error names the
    // configured hosts, so its text varies per installation.
    const message = isLocalPathUrlError(err)
      ? err.message
      : `Path does not exist: ${path.resolve(targetPath)}`;
    progress({ step: 'validate', status: 'error', message });
    throw new Error(message);
  }

  // ── Step: git ───────────────────────────────────────────────────────
  let repoPath;
  try {
    progress({ step: 'git', status: 'running', message: 'Finding git repository root...' });
    repoPath = await findGitRoot(resolvedPath);
    progress({ step: 'git', status: 'completed', message: `Git root: ${repoPath}` });
  } catch (err) {
    progress({ step: 'git', status: 'error', message: err.message });
    throw err;
  }

  // ── Step: identity ──────────────────────────────────────────────────
  let headSha, branch, reviewId, existingReview, repository;
  try {
    progress({ step: 'identity', status: 'running', message: 'Reading repository identity...' });

    headSha = await getHeadSha(repoPath);
    branch = await getCurrentBranch(repoPath);
    reviewId = generateLocalReviewId(repoPath, headSha);

    const reviewRepo = new ReviewRepository(db);
    existingReview = await reviewRepo.getLocalReview(repoPath, headSha, branch);

    // Adopt legacy sessions that predate branch tracking
    if (!existingReview) {
      const legacy = await reviewRepo.getLocalReviewByPathAndSha(repoPath, headSha);
      if (legacy && legacy.local_head_branch === null) {
        existingReview = legacy;
      }
    }

    // Check for branch-scope session (persists across HEAD changes)
    if (!existingReview) {
      const branchSession = await reviewRepo.getLocalBranchReview(repoPath, branch);
      if (branchSession) existingReview = branchSession;
    }

    repository = await getRepositoryName(repoPath);

    // Register local path for GitHub-connected repos (owner/repo format)
    if (repository.includes('/')) {
      try {
        const mainRepoRoot = await findMainGitRoot(repoPath);
        const repoSettingsRepo = new RepoSettingsRepository(db);
        await repoSettingsRepo.setLocalPath(repository, mainRepoRoot);
      } catch (_regErr) {
        // Non-fatal: registration failure should not block the review
      }
    }

    const identityMessage = existingReview
      ? `Existing session found (ID: ${existingReview.id}) for ${repository} on ${branch}`
      : `New session for ${repository} on ${branch} at ${headSha.substring(0, 8)}`;
    progress({ step: 'identity', status: 'completed', message: identityMessage });
  } catch (err) {
    progress({ step: 'identity', status: 'error', message: err.message });
    throw err;
  }

  // ── Step: diff ──────────────────────────────────────────────────────
  // Resolve scope + base via the shared helper so a delegated --scope/--base
  // launch is honored identically to the cold-start CLI path. With no override
  // (flags absent) this yields the persisted/default scope — unchanged behavior.
  let diff, stats, digest, scopeStart, scopeEnd, baseBranch, scopeOverridden;
  try {
    ({ scopeStart, scopeEnd, baseBranch, scopeOverridden } = await resolveScopeAndBase({
      existingReview, flags, repoPath, branch, repository, config
    }));

    progress({ step: 'diff', status: 'running', message: 'Generating diff for local changes...' });

    const diffResult = await generateScopedDiff(repoPath, scopeStart, scopeEnd, baseBranch);
    diff = diffResult.diff;
    stats = diffResult.stats;

    digest = await computeScopedDigest(repoPath, scopeStart, scopeEnd);

    progress({ step: 'diff', status: 'completed', message: `Diff ready: ${stats.unstagedChanges} unstaged, ${stats.untrackedFiles} untracked` });
  } catch (err) {
    progress({ step: 'diff', status: 'error', message: err.message });
    throw err;
  }

  // ── Step: store ─────────────────────────────────────────────────────
  let sessionId;
  try {
    progress({ step: 'store', status: 'running', message: 'Persisting review session...' });

    const storeRepo = new ReviewRepository(db);
    if (existingReview) {
      sessionId = existingReview.id;
      if (existingReview.local_head_sha !== headSha) {
        await storeRepo.updateLocalHeadSha(sessionId, headSha);
      }
      if (existingReview.local_head_branch === null) {
        await storeRepo.updateReview(sessionId, { local_head_branch: branch });
      }
    } else {
      sessionId = await storeRepo.upsertLocalReview({
        localPath: repoPath,
        localHeadSha: headSha,
        repository,
        localHeadBranch: branch
      });
    }

    // Persist an explicitly-overridden scope (and its resolved base) so the web
    // UI opens this delegated session at the requested scope — only after the
    // diff above succeeded. No-op when no override was supplied.
    if (scopeOverridden) {
      await persistScopeSelection({
        reviewRepo: storeRepo, sessionId, existingReview, scopeStart, scopeEnd, baseBranch, branch, repoPath
      });
    }

    localReviewDiffs.set(sessionId, { diff, stats, digest });
    await storeRepo.saveLocalDiff(sessionId, { diff, stats, digest });

    progress({ step: 'store', status: 'completed', message: `Review session ${sessionId} stored` });
  } catch (err) {
    progress({ step: 'store', status: 'error', message: err.message });
    throw err;
  }

  // Fire review hook (non-blocking)
  const hookEvent = existingReview ? 'review.loaded' : 'review.started';
  if (config && hasHooks(hookEvent, config)) {
    getCachedUser(config).then(user => {
      const builder = existingReview ? buildReviewLoadedPayload : buildReviewStartedPayload;
      // Reflect the resolved (possibly overridden) scope, not just the persisted one.
      const si = STOPS.indexOf(scopeStart);
      const ei = STOPS.indexOf(scopeEnd);
      const scope = STOPS.slice(si, ei + 1);
      const payload = builder({ reviewId: sessionId, mode: 'local', localContext: { path: repoPath, branch, headSha, scope }, user });
      fireHooks(hookEvent, payload, config);
    }).catch(err => { logger.warn(`Review hook failed: ${err.message}`); });
  }

  return {
    reviewId: sessionId,
    reviewUrl: '/local/' + sessionId,
    existing: !!existingReview,
    branch,
    repository,
    repoPath
  };
}

module.exports = { setupLocalReview };
