// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The GitHub PR of a local review.
 *
 * A local review keeps its own record of its PR (`reviews.associated_pr`). It
 * never writes to `pr_metadata`: that row describes the diff PR mode stored.
 * The record names the branch and repository it was found for and counts only
 * while the checkout is still on them.
 */

const { ReviewRepository } = require('../database');
const { resolveHostBinding, resolveBindingRepositoryFromPR, getRepoConfig, isExclusiveAltHost } = require('../config');
const {
  getConfiguredApiHost,
  getRemoteHostname,
  isGitHubHostname,
  hostnameMatchesApiHost,
  resolveBindingRepositoryForHost
} = require('../utils/host-resolution');
const { GitHubClient } = require('../github/client');
const logger = require('../utils/logger');

const defaults = {
  getRemoteHostname,
  getCurrentBranch: (localPath) => require('../local-review').getCurrentBranch(localPath),
  getRepositoryName: (localPath) => require('../local-review').getRepositoryName(localPath),
  createClient: (binding) => new GitHubClient(binding)
};

const sameRepository = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** A reason the page can show instead of a PR. */
class LocalPRUnavailable extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

/** The stored record, if it belongs to this branch and repository. */
function currentRecord(record, { branch, repository }) {
  return record && record.branch === branch && sameRepository(record.repository, repository) ? record : null;
}

/** What the page shows of a record: null for none, or for one the user unlinked. */
function toAssociatedPR(record) {
  if (!record || record.unlinked) return null;
  const { number, repository, chosen, title, author, url, state, merged } = record;
  return { number, repository, chosen: Boolean(chosen), title, author, url, state, merged: Boolean(merged) };
}

/**
 * The host a checkout's PRs live on: null for github.com, or the repo's
 * `api_host`. The checkout's remote decides; config fills in where the remote
 * says nothing. Throws rather than guess.
 */
function resolveCheckoutHost({ owner, repo, config, localPath, record, deps }) {
  const matched = resolveBindingRepositoryFromPR(owner, repo, config);
  const apiHost = getConfiguredApiHost(config, matched);
  const remote = deps.getRemoteHostname(localPath);

  if (isGitHubHostname(remote)) {
    // A directly configured alt-host-only repo has no github.com side.
    const key = resolveBindingRepositoryForHost(owner, repo, config, null);
    return isExclusiveAltHost(getRepoConfig(config, key)) ? apiHost : null;
  }
  if (apiHost && hostnameMatchesApiHost(remote, apiHost)) return apiHost;
  if (record?.host && record.host !== apiHost) {
    throw new LocalPRUnavailable('host-not-configured',
      `PR #${record.number} is on ${record.host}, which is no longer configured for ${owner}/${repo}.`);
  }
  if (apiHost) {
    if (isExclusiveAltHost(getRepoConfig(config, matched))) return apiHost;
    if (record && !record.unlinked) return record.host;
    throw new LocalPRUnavailable('host-unknown',
      `${owner}/${repo} can be on github.com or ${apiHost}, and this checkout's origin remote matches neither.`);
  }
  // A name without a dot is an SSH alias, which says nothing about the host.
  if (remote && remote.includes('.')) {
    throw new LocalPRUnavailable('other-host', `${remote} is not a configured GitHub host.`);
  }
  return null;
}

/** Everything a request about this review's PR needs, read from the checkout as it is now. */
async function openContext({ db, config, reviewId, deps }) {
  const reviewRepo = new ReviewRepository(db);
  const review = await reviewRepo.getLocalReviewById(reviewId);
  if (!review?.local_path) throw new LocalPRUnavailable('no-checkout', 'This review has no local checkout.');

  const branch = await deps.getCurrentBranch(review.local_path);
  if (!branch || branch === 'HEAD') {
    throw new LocalPRUnavailable('detached', 'The checkout is not on a branch.');
  }
  if (review.local_head_branch && review.local_head_branch !== branch) {
    throw new LocalPRUnavailable('other-branch', `The checkout is on ${branch}, this review on ${review.local_head_branch}.`);
  }
  let repository = review.repository;
  if (!repository?.includes('/')) repository = await deps.getRepositoryName(review.local_path);
  const [owner, repo, ...rest] = String(repository || '').split('/');
  if (!owner || !repo || rest.length > 0) {
    throw new LocalPRUnavailable('no-repository', 'The checkout has no GitHub repository.');
  }

  const stored = await reviewRepo.getAssociatedPR(reviewId);
  return { reviewRepo, reviewId, localPath: review.local_path, branch, repository, owner, repo, config, deps, stored, record: currentRecord(stored, { branch, repository }) };
}

/** The client for the context's host, and that host. */
function connect(context) {
  const { owner, repo, config, deps } = context;
  const host = resolveCheckoutHost(context);
  const binding = resolveHostBinding(resolveBindingRepositoryForHost(owner, repo, config, host), config, { host });
  if (!binding.token) {
    throw new LocalPRUnavailable('no-token', `No token is configured for ${host || 'github.com'}.`);
  }
  return { host, client: deps.createClient(binding) };
}

function toRecord(pr, { branch, repository }, host, chosen) {
  return {
    number: pr.number, repository, host, branch, chosen,
    title: pr.title, author: pr.author, url: pr.html_url, state: pr.state, merged: Boolean(pr.merged),
    head_sha: pr.head_sha, base_sha: pr.base_sha, node_id: pr.node_id
  };
}

/** Save over the record this request started from; if it changed meanwhile, that one wins. */
async function save(context, record) {
  const { reviewRepo, reviewId, stored } = context;
  if (await reviewRepo.replaceAssociatedPR(reviewId, stored, record)) return record;
  return currentRecord(await reviewRepo.getAssociatedPR(reviewId), context);
}

const view = (record, candidates = []) => ({
  associatedPR: toAssociatedPR(record),
  unlinked: Boolean(record?.unlinked),
  candidates: candidates.map(({ number, title, author, html_url: url }) => ({ number, title, author, url }))
});

/** Runs `work`; a known obstacle becomes a reason next to what is already recorded. */
async function answering({ db, config, reviewId, _deps }, work) {
  let context;
  try {
    context = await openContext({ db, config: config || {}, reviewId, deps: { ...defaults, ..._deps } });
    return await work(context);
  } catch (error) {
    if (!(error instanceof LocalPRUnavailable)) throw error;
    logger.debug(`PR of local review ${reviewId}: ${error.message}`);
    const showRecord = error.reason === 'no-token';
    return { ...view(showRecord || context?.record?.unlinked ? context.record : null), reason: error.reason, message: error.message };
  }
}

/**
 * Find or refresh the PR of a local review.
 *
 * One open PR for the branch is linked by itself; several are returned as
 * candidates. A linked PR that was closed gives way to a single open one,
 * unless the user chose it. A failed request throws and changes nothing.
 *
 * @param {Object} params
 * @param {Object} params.db
 * @param {Object} params.config
 * @param {number} params.reviewId
 * @param {boolean} [params.reset] - Forget what the user chose or unlinked
 * @param {Object} [params._deps]
 */
async function lookUpLocalPR(params) {
  return answering(params, async (context) => {
    const record = params.reset ? null : context.record;
    if (record?.unlinked) return view(record);
    const { owner, repo, branch } = context;
    const { host, client } = connect(context);

    let linked = null;
    if (record && record.host === host) {
      try {
        linked = await client.fetchPullRequest(owner, repo, record.number);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      if (linked && (record.chosen || linked.state === 'open')) {
        return view(await save(context, toRecord(linked, context, host, record.chosen)));
      }
    }

    const open = await client.findOpenPRsByBranch(owner, repo, branch);
    const found = open.length === 1 ? open[0] : linked;
    const saved = await save(context, found && toRecord(found, context, host, false));
    return view(saved, open.length > 1 ? open : []);
  });
}

/** Link the PR the user picked. */
async function chooseLocalPR(params) {
  return answering(params, async (context) => {
    const { host, client } = connect(context);
    const pr = await client.fetchPullRequest(context.owner, context.repo, params.number);
    const record = toRecord(pr, context, host, true);
    // The user's choice wins over a lookup that finished meanwhile.
    await context.reviewRepo.setAssociatedPR(context.reviewId, record);
    return view(record);
  });
}

/** Unlink the PR, and keep lookups from linking one again on this branch. */
async function unlinkLocalPR(params) {
  return answering(params, async ({ reviewRepo, reviewId, branch, repository }) => {
    const record = { unlinked: true, branch, repository };
    await reviewRepo.setAssociatedPR(reviewId, record);
    return view(record);
  });
}

module.exports = { lookUpLocalPR, chooseLocalPR, unlinkLocalPR, currentRecord, toAssociatedPR };
