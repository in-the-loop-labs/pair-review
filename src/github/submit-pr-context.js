// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
const logger = require('../utils/logger');

/**
 * Build the `prContext` handed to `createReviewGraphQL` /
 * `createDraftReviewGraphQL` when a review is submitted to GitHub or an
 * alt-host.
 *
 * `headSha` (the PR head SHA) is required by the host pending-review-comments
 * path: GitHub-compatible alt-hosts validate each inline comment like
 * `pulls.createReviewComment`, which rejects a missing `commit_id` with a 422.
 * The GraphQL path on github.com ignores it (the pending review pins the
 * commit implicitly), so threading it through is harmless there.
 *
 * Without one the context carries `headSha: null`, and a warning is logged so
 * that the resulting 422 can be explained.
 *
 * @param {Object} params
 * @param {string} params.owner - Repository owner
 * @param {string} params.repo - Repository name
 * @param {number} params.prNumber - Pull request number
 * @param {Object|null} [params.existingDraft] - The user's pending review, if
 *   any; its numeric `databaseId` becomes `reviewId` for REST/host paths
 * @param {Object|null} [params.prData] - Parsed `pr_data` JSON
 * @returns {{ owner: string, repo: string, prNumber: number, reviewId: (number|undefined), headSha: (string|null) }}
 */
function buildSubmitPrContext({ owner, repo, prNumber, existingDraft = null, prData = null }) {
  const headSha = prData?.head_sha || null;
  if (!headSha) {
    logger.warn(
      `Submit review for ${owner}/${repo}#${prNumber}: PR head SHA is missing ` +
      `(no head_sha in the stored PR data). Host inline-comment ` +
      `posting will likely fail with a 422 missing commit_id error.`
    );
  }

  return {
    owner,
    repo,
    prNumber,
    reviewId: existingDraft?.databaseId,
    headSha
  };
}

module.exports = { buildSubmitPrContext };
