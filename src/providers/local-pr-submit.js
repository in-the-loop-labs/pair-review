// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Submitting a local review to the GitHub PR linked to it, and reading the
 * draft the user has there. The write itself is `submitReview`; this module
 * decides whether the checkout and its comments fit the PR.
 */

const { ReviewRepository } = require('../database');
const { GitWorktreeManager } = require('../git/worktree');
const { resolveHostName } = require('../links/repo-links');
const { buildReviewComments } = require('../utils/diff-annotator');
const { parseUnifiedDiffPatches } = require('../utils/diff-file-list');
const { resolveBindingRepositoryForHost } = require('../utils/host-resolution');
const { syncPendingDraft, serializePendingDraft } = require('./draft-sync');
const { linkedLocalPR } = require('./local-pr');
const { blobAt, workingBlobs } = require('./local-pr-comments');
const { submitReview, SubmitReviewError } = require('./review-submit');
const logger = require('../utils/logger');

const refuse = (code, message, status = 409) => new SubmitReviewError(message, { status, code });
/** The host is configurable, so its answers do not decide what a click runs. */
const httpUrl = (url) => (/^https?:\/\//i.test(url || '') ? url : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The right-hand blob id of each file in a stored diff. */
function shownBlobs(diff) {
  return new Map([...parseUnifiedDiffPatches(diff || '')].map(([file, patch]) => [
    file, patch.split(/^@@/m, 1)[0].match(/^index [0-9a-f]+\.\.([0-9a-f]+)/m)?.[1] || null
  ]));
}

/**
 * The files whose line numbers mean the same in the PR: the working file is the
 * PR's version, and so is what the review shows, which is its stored diff or,
 * for a context file, the file at the review's HEAD.
 */
async function filesAsInPR({ db, reviewId, localPath, localHeadSha, headSha, files }) {
  const working = await workingBlobs(localPath, files);
  const shown = shownBlobs((await new ReviewRepository(db).getLocalDiff(reviewId))?.diff);
  const same = await Promise.all(files.map(async (file) => {
    const blob = working.get(file);
    if (!blob || blob !== await blobAt(localPath, `${headSha}:${file}`)) return false;
    if (!shown.has(file)) return blob === await blobAt(localPath, `${localHeadSha}:${file}`);
    // A diff stored by an earlier version has abbreviated ids.
    return Boolean(shown.get(file) && blob.startsWith(shown.get(file)));
  }));
  return new Set(files.filter((_, i) => same[i]));
}

/** Check the PR and the checkout as they are now; gives `submitReview` what it needs to send the comments. */
async function prepare({ db, reviewId, event, allowFileLevel, link, client, generateDiff }, comments) {
  const { owner, repo, number, localPath } = link;
  const prData = await client.fetchPullRequest(owner, repo, number);

  if (event !== 'COMMENT' && (prData.merged || prData.state === 'closed')) {
    throw refuse(prData.merged ? 'pr_merged' : 'pr_closed',
      `PR #${number} is ${prData.merged ? 'merged' : 'closed'}. You can still submit a Comment review.`);
  }
  const head = await blobAt(localPath, 'HEAD^{commit}');
  if (!head || head !== prData.head_sha) {
    throw refuse('head_differs',
      `Your checkout is not on the latest commit of PR #${number}. Push or pull so that both are the same, then submit again.`);
  }
  if (event === 'APPROVE' && link.localHeadSha !== head) {
    throw refuse('diff_outdated', 'There are commits this page does not show yet. Refresh the diff before you approve.');
  }
  if (comments.length === 0) return { prData };

  let diffContent;
  try {
    diffContent = await generateDiff(localPath, prData);
  } catch (error) {
    logger.warn(`Could not make the diff of PR #${number}: ${error.message}`);
    throw refuse('no_pr_diff',
      `The base of PR #${number} is not in your checkout, so your comments cannot be placed. Run "git fetch origin ${prData.base_branch}", then submit again.`);
  }

  // GitHub refuses even a file-level comment on these, and with it the whole review.
  const inPR = parseUnifiedDiffPatches(diffContent);
  const files = [...new Set(comments.map((comment) => comment.file))];
  const outside = files.filter((file) => !inPR.has(file));
  if (outside.length > 0) {
    throw refuse('files_not_in_pr',
      `PR #${number} does not change ${outside.join(', ')}, so GitHub does not take comments there. Dismiss them or move them to a file of the PR, then submit again.`);
  }

  const same = await filesAsInPR({ db, reviewId, localPath, localHeadSha: link.localHeadSha, headSha: head, files });
  // The base a comment on a deleted line was written on is not stored.
  const trustAnchor = (comment) => comment.side !== 'LEFT' && same.has(comment.file);
  const moved = buildReviewComments(comments, diffContent, { trustAnchor })
    .filter((sent, i) => sent.isFileLevel && comments[i].is_file_level !== 1).length;
  if (moved > 0 && !allowFileLevel) {
    throw refuse('comments_lose_line',
      `${plural(moved, 'comment')} cannot be placed on ${moved === 1 ? 'its' : 'their'} line in PR #${number}. ${moved === 1 ? 'It' : 'They'} would be posted on the file, starting with the line number.`);
  }
  return { prData, diffContent, trustAnchor };
}

/**
 * Submit a local review to its PR.
 *
 * @param {Object} params
 * @param {Object} params.db
 * @param {Object} params.config
 * @param {number} params.reviewId
 * @param {string} params.event - One of `SUBMIT_EVENTS`
 * @param {string} [params.body]
 * @param {{number: number, url: string}} params.pr - The PR the page shows; refused when another one is linked
 * @param {boolean} [params.allowFileLevel] - The user agreed that comments lose their line
 * @param {string} [params.sourceClientId]
 * @param {Object} [params._deps] - As for `linkedLocalPR`, and `generateDiff`
 * @returns {Promise<Object>} As `submitReview`
 */
async function submitLocalReview({ db, config, reviewId, event, body, pr, allowFileLevel = false, sourceClientId, _deps }) {
  const link = await linkedLocalPR({ db, config, reviewId, _deps });
  if (!link || link.number !== pr?.number || link.url !== pr.url) {
    throw refuse('pr_changed', 'The PR of this review has changed. Refresh the page, then submit again.');
  }
  const client = link.connect();
  const generateDiff = _deps?.generateDiff || ((localPath, prData) => new GitWorktreeManager(db).generateUnifiedDiff(localPath, prData));
  const { owner, repo, number, host } = link;
  const result = await submitReview({
    db, reviewId, owner, repo, prNumber: number, event, body, client, sourceClientId,
    hostName: resolveHostName(config, resolveBindingRepositoryForHost(owner, repo, config, host), host),
    prepare: (comments) => prepare({ db, reviewId, event, allowFileLevel, link, client, generateDiff }, comments)
  });
  return { ...result, github_url: httpUrl(result.github_url) };
}

/**
 * The user's draft on the linked PR. `syncSucceeded: false` when GitHub could
 * not be asked, so that the page keeps what it shows.
 */
async function syncLocalDraft({ db, config, reviewId, _deps }) {
  const link = await linkedLocalPR({ db, config, reviewId, _deps });
  if (!link) return { pendingDraft: null, syncSucceeded: true };
  const { pendingDraft, syncSucceeded } = await syncPendingDraft({
    db, reviewId, owner: link.owner, repo: link.repo, prNumber: link.number, client: link.connect()
  });
  const draft = serializePendingDraft(pendingDraft);
  return { pendingDraft: draft && { ...draft, github_url: httpUrl(draft.github_url) }, syncSucceeded };
}

module.exports = { submitLocalReview, syncLocalDraft };
