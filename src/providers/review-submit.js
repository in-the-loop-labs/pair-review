// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Review submission: turn a review's comments into a GitHub review. The one
 * write behind the submit routes of PR and local mode and the headless
 * --ai-review / --ai-draft runs. The caller decides which pull request, which credential and which diff.
 */

const { query, ReviewRepository, CommentRepository, canonicalCommentRow } = require('../database');
const { GitHubClient } = require('../github/client');
const { buildSubmitPrContext } = require('../github/submit-pr-context');
const { recordReviewSubmission, recordRetainedSubmission } = require('../github/record-submission');
const { broadcastReviewEvent } = require('../events/review-events');
const { buildReviewComments } = require('../utils/diff-annotator');
const logger = require('../utils/logger');

const defaults = { GitHubClient };

/** Reviews being submitted, by database: a second submit would send the same comments. */
const submitting = new WeakMap();

/** The review events that can be submitted. */
const SUBMIT_EVENTS = Object.freeze(['APPROVE', 'REQUEST_CHANGES', 'COMMENT', 'DRAFT']);

/** A refusal this module decides, with the HTTP status and code to answer with. */
class SubmitReviewError extends Error {
  constructor(message, { status = 400, code = 'submit_refused' } = {}) {
    super(message);
    this.name = 'SubmitReviewError';
    this.status = status;
    this.code = code;
  }
}

/**
 * The reviewer's comments that are not on GitHub yet, under repository-relative
 * paths: a row stored as `./src/a.js` must map onto the diff (#647).
 */
async function loadSubmittableComments(db, reviewId) {
  const rows = await query(db, `
    SELECT id, file, line_start, line_end, body, diff_position, side, commit_sha, is_file_level, file_blob
    FROM comments
    WHERE review_id = ? AND source = 'user' AND ${CommentRepository.pendingCommentSql('comments')}
    ORDER BY file, line_start
  `, [reviewId]);
  return rows.map(canonicalCommentRow);
}

/**
 * Submit a review, or save it as a draft, and record what was posted.
 *
 * The GitHub write comes before the database transaction, so that no lock is
 * held across the network. When GitHub took the review and the database write
 * then fails, a draft is found again by the next draft sync; a submitted review
 * is not. When the GitHub write fails part way, the comments that reached a
 * review still on GitHub are recorded, so that a retry does not send them again.
 *
 * One submit per review at a time. Throws `SubmitReviewError` for its own
 * refusals; GitHub and database errors pass through for the caller to classify.
 *
 * @param {Object} params
 * @param {Object} params.db
 * @param {number} params.reviewId - `reviews.id`
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.prNumber
 * @param {string} params.event - One of `SUBMIT_EVENTS`
 * @param {string} [params.body] - Review summary
 * @param {Object|string} [params.credential] - Host binding or bare token
 * @param {Object} [params.client] - A GitHubClient to use instead of a credential
 * @param {Object} params.prData - The pull request: `node_id`, `head_sha`
 * @param {string} [params.diffContent] - The pull request's diff. Without one,
 *   every comment becomes file-level.
 * @param {Array<Object>} [params.comments] - Rows to send instead of the
 *   reviewer's own comments (headless runs send AI suggestions)
 * @param {(row: Object) => string} [params.formatBody] - See buildReviewComments
 * @param {(comments: Array<Object>) => Promise<{prData: Object, diffContent?: string, trustAnchor?: Function, commitSha?: string}>} [params.prepare] -
 *   Checks the comments about to be sent, and gives what the caller cannot know
 *   before. Runs inside the one submit of the review; throws to refuse.
 * @param {string} [params.hostName] - Display name of the host, for the message
 * @param {string} [params.sourceClientId] - The submitting tab
 * @param {Object} [params._deps] - Test overrides for `{ GitHubClient }`
 * @returns {Promise<{success: true, message: string, github_url: string,
 *   comments_submitted: number, event: string, status: string|undefined}>}
 */
async function submitReview(params) {
  const { db, reviewId } = params;
  const active = submitting.get(db) || new Set();
  submitting.set(db, active);
  if (active.has(reviewId)) {
    throw new SubmitReviewError('This review is already being submitted.', { status: 409, code: 'submit_in_progress' });
  }
  active.add(reviewId);
  try {
    return await writeReview(params);
  } finally {
    active.delete(reviewId);
  }
}

async function writeReview({
  db, reviewId, owner, repo, prNumber, event, body: summary, credential, client, prData, diffContent = '',
  comments: suppliedComments, formatBody, trustAnchor, prepare, hostName = 'GitHub', sourceClientId, _deps
}) {
  const deps = { ...defaults, ..._deps };
  const isDraft = event === 'DRAFT';
  const body = summary || '';
  const githubClient = client || new deps.GitHubClient(credential);
  const comments = suppliedComments || await loadSubmittableComments(db, reviewId);

  let commitSha;
  if (prepare) ({ prData, diffContent = '', trustAnchor, commitSha } = await prepare(comments));
  const sentComments = buildReviewComments(comments, diffContent, { formatBody, trustAnchor });

  logger.log('API', `${isDraft ? 'Creating draft review' : 'Submitting review'} for PR #${prNumber} with ${comments.length} comments`, 'cyan');

  // GitHub allows one pending review per user and pull request: join it.
  const existingDraft = await githubClient.getPendingReviewForUser(owner, repo, prNumber);

  // Only GraphQL addresses the pull request by node id, and only to create a
  // review or add comments; REST and host calls use the number.
  const { review_lifecycle: lifecycle, pending_review_comments: commentMode } = githubClient.features;
  const needsNodeId = (lifecycle === 'graphql' && !existingDraft)
    || (commentMode === 'graphql' && sentComments.length > 0);
  if (needsNodeId && !prData.node_id) {
    throw new SubmitReviewError(
      `GraphQL PR node id required for ${owner}/${repo}#${prNumber} `
      + `(features.review_lifecycle = "${lifecycle}", pending_review_comments = "${commentMode}"). `
      + 'PR record is missing node_id — refresh the PR data and try again.',
      { status: 400, code: 'missing_pr_node_id' }
    );
  }
  const prNodeId = prData.node_id ?? null;
  const prContext = buildSubmitPrContext({ owner, repo, prNumber, existingDraft, prData });
  // A new review is of the commit that was checked, even if someone pushes now.
  if (commitSha) prContext.commitSha = commitSha;

  let githubReview;
  try {
    githubReview = isDraft
      ? await githubClient.createDraftReviewGraphQL(prNodeId, body, sentComments, existingDraft?.id, prContext)
      : await githubClient.createReviewGraphQL(prNodeId, event, body, sentComments, existingDraft?.id, prContext);
  } catch (error) {
    await recordRetainedSubmission(db, error, {
      reviewId, body, existingDraft, sourceRows: comments, sentComments
    // To the submitting tab too: it only reloads by itself after a success.
    }, () => broadcastReviewEvent(reviewId, { type: 'review:comments_changed' }));
    throw error;
  }

  // The comments joined a draft, so its own comments are part of the review.
  if (existingDraft) {
    githubReview.html_url = githubReview.html_url || existingDraft.url;
    githubReview.comments_count += existingDraft.comments?.totalCount || 0;
  }

  db.transaction(() => {
    new ReviewRepository(db).updateAfterSubmission(reviewId, {
      event,
      reviewData: {
        github_node_id: String(githubReview.id),
        github_url: githubReview.html_url,
        event,
        body,
        comments_count: githubReview.comments_count,
        [isDraft ? 'created_at' : 'submitted_at']: new Date().toISOString()
      }
    });
    recordReviewSubmission(db, {
      reviewId, event, body, githubReview, existingDraft,
      sourceRows: comments, sentComments, postedComments: githubReview.postedComments
    });
  }).immediate();
  // After COMMIT, so that no other tab reloads rolled-back state. The
  // submitting tab reloads by itself and skips its own echo.
  broadcastReviewEvent(reviewId, { type: 'review:comments_changed' }, { sourceClientId });

  return {
    success: true,
    message: `${isDraft ? 'Draft review created' : 'Review submitted'} successfully ${isDraft ? 'on' : 'to'} ${hostName}`,
    github_url: githubReview.html_url,
    comments_submitted: githubReview.comments_count,
    event,
    status: isDraft ? githubReview.state : undefined
  };
}

module.exports = { SUBMIT_EVENTS, SubmitReviewError, submitReview };
