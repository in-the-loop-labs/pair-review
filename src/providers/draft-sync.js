// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Draft sync: keeps the stored github_reviews rows of a review in step with the
 * pending review ("draft") that the user has on GitHub for the pull request.
 */

const { GitHubReviewRepository, withTransaction } = require('../database');
const { broadcastReviewEvent } = require('../events/review-events');
const { GitHubClient } = require('../github/client');
const logger = require('../utils/logger');

const defaults = { GitHubClient };

/** Running syncs, by database and review id: a second caller joins the first. */
const running = new WeakMap();

/** GitHub's review state in the terms of github_reviews.state. */
function storedState(githubState) {
  if (githubState === 'PENDING') return 'pending';
  return githubState === 'DISMISSED' ? 'dismissed' : 'submitted';
}

/**
 * Find out what became of pending rows that are no longer the user's draft, and
 * store the answers in one short transaction. A failed lookup says nothing, so
 * its row stays pending and is asked about again on the next sync. A row without
 * any id cannot be looked up and is not the draft: it counts as dismissed.
 * Comment postings stay as they are and take their state from these rows.
 * @returns {Promise<boolean>} Whether any row changed state
 */
async function reconcileStalePendingRecords(repo, records, githubClient, prContext) {
  const updates = [];
  for (const record of records) {
    const lookupId = record.github_node_id || record.github_review_id;
    const update = { state: 'dismissed' };
    if (lookupId) {
      try {
        const data = await githubClient.getReviewById(lookupId, { ...prContext, reviewId: record.github_review_id });
        if (data) update.state = storedState(data.state);
        if (update.state === 'submitted' && data.submittedAt) update.submitted_at = data.submittedAt;
      } catch (error) {
        logger.warn(`Error querying GitHub for old review ${lookupId}: ${error.message}`);
        continue;
      }
    }
    if (update.state !== 'pending') updates.push({ record, update });
  }
  if (!updates.length) return false;

  const changedReviews = new Set();
  await withTransaction(repo.db, async () => {
    for (const { record, update } of updates) {
      // A submit may have completed while the lookups were in flight.
      const current = await repo.getById(record.id);
      if (current?.state !== 'pending') continue;
      await repo.update(record.id, update);
      changedReviews.add(record.review_id);
    }
  });
  // Include the requesting tab: its initial comments fetch may have raced us.
  for (const reviewId of changedReviews) {
    broadcastReviewEvent(reviewId, { type: 'review:comments_changed' });
  }
  return changedReviews.size > 0;
}

async function runSync({ db, reviewId, owner, repo, prNumber, githubClient }) {
  const reviews = new GitHubReviewRepository(db);
  const prContext = { owner, repo, prNumber };
  let draft;
  try {
    draft = await githubClient.getPendingReviewForUser(owner, repo, prNumber);
  } catch (error) {
    // The draft is extra information: answer with what is stored.
    logger.warn('Failed to fetch pending review from GitHub:', error.message);
    return { pendingDraft: null, allGithubReviews: await reviews.findByReviewId(reviewId), syncSucceeded: false };
  }

  const databaseId = draft?.databaseId == null ? null : String(draft.databaseId);
  const isDraft = row => draft && (
    (row.github_node_id && row.github_node_id === draft.id) || (databaseId && row.github_review_id === databaseId));
  const pending = await reviews.findPendingByReviewId(reviewId);
  await reconcileStalePendingRecords(reviews, pending.filter(row => !isDraft(row)), githubClient, prContext);

  let pendingDraft = null;
  if (draft) {
    const stored = await reviews.upsertFromGitHub(reviewId, {
      github_review_id: databaseId, github_node_id: draft.id, github_url: draft.url, body: draft.body, state: 'pending'
    });
    // Submitted while we were asking: no longer a draft.
    if (stored.state === 'pending') pendingDraft = { ...stored, comments_count: draft.comments?.totalCount || 0 };
  }
  return { pendingDraft, allGithubReviews: await reviews.findByReviewId(reviewId), syncSucceeded: true };
}

/**
 * Fetch the user's draft for a pull request and store what GitHub says.
 *
 * A failed GitHub request does not throw: the stored rows are returned, and
 * `syncSucceeded` tells "no draft" from "could not ask". An unusable credential
 * and database errors do throw.
 *
 * @param {Object} params
 * @param {Object} params.db
 * @param {number} params.reviewId - `reviews.id`
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.prNumber
 * @param {Object|string} params.credential - Host binding or bare token
 * @param {Object} [params._deps] - Test overrides for `{ GitHubClient }`
 * @returns {Promise<{pendingDraft: Object|null, allGithubReviews: Array<Object>, syncSucceeded: boolean}>}
 */
async function syncPendingDraft({ credential, _deps, ...params }) {
  const { GitHubClient: Client } = { ...defaults, ..._deps };
  const githubClient = new Client(credential);
  const syncs = running.get(params.db) || new Map();
  running.set(params.db, syncs);
  if (!syncs.has(params.reviewId)) {
    syncs.set(params.reviewId, runSync({ ...params, githubClient }).finally(() => syncs.delete(params.reviewId)));
  }
  return syncs.get(params.reviewId);
}

/** The fields of a draft that the page gets. */
function serializePendingDraft(draft) {
  if (!draft) return null;
  const { id, github_review_id, github_node_id, github_url, comments_count, created_at } = draft;
  return { id, github_review_id, github_node_id, github_url, comments_count: comments_count || 0, created_at };
}

module.exports = { syncPendingDraft, serializePendingDraft, reconcileStalePendingRecords };
