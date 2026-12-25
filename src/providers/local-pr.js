// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The GitHub PR of a local review.
 *
 * A local review keeps its own record of its PR, one per branch
 * (`reviews.associated_prs`). It never writes to `pr_metadata`: that row
 * describes the diff PR mode stored. A record counts only while the checkout
 * is on its branch and its `origin` is still the repository it was made for.
 */

const { randomUUID } = require('crypto');
const { ReviewRepository } = require('../database');
const { resolveHostBinding, resolveBindingRepositoryFromPR, getRepoConfig, isExclusiveAltHost } = require('../config');
const {
  getConfiguredApiHost,
  getOrigin,
  parseGitUrl,
  isGitHubHostname,
  hostnameMatchesApiHost,
  resolveBindingRepositoryForHost
} = require('../utils/host-resolution');
const { resolveHostName } = require('../links/repo-links');
const { GitHubClient } = require('../github/client');
const { PRArgumentParser } = require('../github/parser');
const { comparePRHead } = require('./local-pr-comments');
const logger = require('../utils/logger');

const defaults = {
  getOrigin,
  getCurrentBranch: (localPath) => require('../local-review').getCurrentBranch(localPath),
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

/** The record, if it was made for this repository. */
function forRepository(record, repository) {
  return record && sameRepository(record.repository, repository) ? record : null;
}

/** What the page shows of a record: null for none, or for one the user unlinked. */
function toAssociatedPR(record) {
  if (!record || record.unlinked) return null;
  const { number, repository, chosen, title, author, url, state, merged } = record;
  return { number, repository, chosen: Boolean(chosen), title, author, url, state, merged: Boolean(merged) };
}

/**
 * The host a checkout's PRs live on: null for github.com, or the repo's
 * `api_host`. The checkout's remote decides, then what the record already
 * settled. Throws rather than guess.
 */
function resolveCheckoutHost({ owner, repo, config, remote, record }, { replacing }) {
  const key = resolveBindingRepositoryFromPR(owner, repo, config);
  const entry = getRepoConfig(config, key);
  const apiHost = getConfiguredApiHost(config, key);
  // A `url_pattern` can claim any repository; only an entry by name says where this one lives.
  const altHostOnly = isExclusiveAltHost(entry) && sameRepository(key, `${owner}/${repo}`);

  if (!replacing && record?.host && record.host !== apiHost) {
    throw new LocalPRUnavailable('host-not-configured',
      `PR #${record.number} is on ${record.host}, which is no longer configured for ${owner}/${repo}.`);
  }
  if (altHostOnly) return apiHost;
  if (isGitHubHostname(remote)) return null;
  if (apiHost && (hostnameMatchesApiHost(remote, apiHost) || remote === parseGitUrl(entry.clone_url)?.hostname)) return apiHost;
  // Another server. A name without a dot is an SSH alias.
  if (remote.includes('.') && (!apiHost || !sameRepository(key, `${owner}/${repo}`))) {
    throw new LocalPRUnavailable('other-host', `${remote} is not a configured GitHub host.`);
  }
  if (record?.host === null || (record?.host && record.host === apiHost)) return record.host;
  throw new LocalPRUnavailable('host-unknown',
    `The origin remote of this checkout is on "${remote}", which does not say whether ${owner}/${repo} is on github.com${apiHost ? ` or ${apiHost}` : ''}. Link the PR by its URL.`);
}

/** Number and host of a PR URL; throws when it is not a PR of the checkout's repository. */
function parsePRUrl(url, { owner, repo, config }) {
  let parsed = new PRArgumentParser(config).parsePRUrl(url);
  if (!parsed) {
    const [, hostname, ...rest] = url.trim().match(/^https?:\/\/([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/i) || [];
    const apiHost = getConfiguredApiHost(config, resolveBindingRepositoryFromPR(owner, repo, config));
    if (isGitHubHostname(hostname)) parsed = { host: null };
    else if (hostnameMatchesApiHost(hostname, apiHost)) parsed = { host: apiHost };
    if (parsed) Object.assign(parsed, { owner: rest[0], repo: rest[1], number: Number(rest[2]) });
  }
  if (!parsed) throw badRequest('That is not the URL of a PR on a configured host.');
  if (!sameRepository(`${parsed.owner}/${parsed.repo}`, `${owner}/${repo}`)) {
    throw badRequest(`That PR is in ${parsed.owner}/${parsed.repo}, this checkout is ${owner}/${repo}.`);
  }
  return { number: Number(parsed.number), host: parsed.host ?? null };
}

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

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
  // Not the stored repository, which may predate a changed origin.
  const { hostname: remote, repository = '' } = deps.getOrigin(review.local_path) || {};
  const [owner, repo, ...rest] = repository.split('/');
  if (!owner || !repo || rest.length > 0) {
    throw new LocalPRUnavailable('no-repository', 'The checkout has no GitHub repository.');
  }

  const record = forRepository(await reviewRepo.getAssociatedPR(reviewId, branch), repository);
  return { reviewRepo, reviewId, localPath: review.local_path, localHeadSha: review.local_head_sha, branch, remote, repository, owner, repo, config, deps, record };
}

/**
 * The client for the checkout's host, and that host.
 * @param {boolean} [options.replacing] - The user asked for another PR than the recorded one
 * @param {string|null} [options.named] - Host of the URL the user gave; settles an unclear one
 */
function connect(context, { replacing = false, named } = {}) {
  const { owner, repo, config, deps } = context;
  let host;
  try {
    host = resolveCheckoutHost(context, { replacing });
  } catch (error) {
    if (error.reason !== 'host-unknown' || named === undefined) throw error;
    host = named;
  }
  const key = resolveBindingRepositoryForHost(owner, repo, config, host);
  if ((named !== undefined && named !== host) || (host && host !== getConfiguredApiHost(config, key))) {
    throw badRequest(`That PR is on ${named || 'github.com'}, this checkout is on ${host || 'github.com'}.`);
  }
  const binding = resolveHostBinding(key, config, { host });
  if (!binding.token) {
    throw new LocalPRUnavailable('no-token', `No token is configured for ${host || 'github.com'}.`);
  }
  return { host, client: deps.createClient(binding) };
}

/** @param {string|null} decided - Id of the user's decision for this PR; null when a lookup found it */
function toRecord(pr, { repository }, host, decided) {
  return {
    number: pr.number, repository, host, chosen: Boolean(decided), decided,
    title: pr.title, author: pr.author, url: pr.html_url, state: pr.state, merged: Boolean(pr.merged),
    head_sha: pr.head_sha, base_sha: pr.base_sha, node_id: pr.node_id
  };
}

/** Save, unless the user decided something else since this request began. */
function save({ reviewRepo, reviewId, branch, repository, record: before }, record) {
  return reviewRepo.updateAssociatedPR(reviewId, branch, (stored) => {
    const current = forRepository(stored, repository);
    return (current?.decided ?? null) === (before?.decided ?? null) ? record : current;
  });
}

const view = (record, candidates = []) => ({
  associatedPR: toAssociatedPR(record),
  unlinked: Boolean(record?.unlinked),
  candidates: candidates.map(({ number, title, author, html_url: url }) => ({ number, title, author, url }))
});

/** Runs `work`, which gives `{ record, candidates }`; a known obstacle becomes a reason next to what is already recorded. */
async function answering({ db, config, reviewId, _deps }, work) {
  let context;
  try {
    context = await openContext({ db, config: config || {}, reviewId, deps: { ...defaults, ..._deps } });
    const { record, candidates } = await work(context);
    const answer = view(record, candidates);
    if (answer.associatedPR) {
      const { owner, repo } = context;
      const key = resolveBindingRepositoryForHost(owner, repo, context.config, record.host);
      answer.associatedPR.hostName = resolveHostName(context.config, key, record.host);
      answer.associatedPR.drift = await comparePRHead(context.localPath, record.head_sha);
    }
    return answer;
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
 * unless the user chose it. A failed request changes nothing and throws, with
 * what is stored for the checkout's branch as `error.view`.
 *
 * @param {Object} params
 * @param {Object} params.db
 * @param {Object} params.config
 * @param {number} params.reviewId
 * @param {boolean} [params.reset] - Forget what the user chose or unlinked
 * @param {Object} [params._deps]
 */
async function lookUpLocalPR(params) {
  return answering(params, (context) => findPR(params, context).catch((error) => {
    throw Object.assign(error, { view: view(context.record) });
  }));
}

async function findPR(params, context) {
  const record = params.reset ? null : context.record;
  if (record?.unlinked) return { record };
  const { owner, repo, branch } = context;
  const { host, client } = connect(context, { replacing: params.reset });

  let linked = null;
  if (record && record.host === host) {
    try {
      linked = await client.fetchPullRequest(owner, repo, record.number);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (linked && (record.chosen || linked.state === 'open')) {
      return { record: await save(context, toRecord(linked, context, host, record.decided)) };
    }
  }

  const open = await client.findOpenPRsByBranch(owner, repo, branch);
  const found = open.length === 1 ? open[0] : linked;
  const saved = await save(context, found && toRecord(found, context, host, null));
  return { record: saved, candidates: open.length > 1 ? open : [] };
}

/** Link the PR the user picked, by `number` or by `url`. */
async function chooseLocalPR(params) {
  return answering(params, async (context) => {
    const { number, host: named } = params.url ? parsePRUrl(params.url, context) : { number: params.number };
    const { host, client } = connect(context, { replacing: true, named });
    const pr = await client.fetchPullRequest(context.owner, context.repo, number);
    return { record: await save(context, toRecord(pr, context, host, randomUUID())) };
  });
}

/** Unlink the PR, and keep lookups from linking one again on this branch. */
async function unlinkLocalPR(params) {
  return answering(params, async ({ reviewRepo, reviewId, branch, repository, record }) => ({
    record: await reviewRepo.updateAssociatedPR(reviewId, branch, () => ({ unlinked: true, decided: randomUUID(), repository, host: record?.host }))
  }));
}

/** What a page load shows before the first lookup: the stored PR of the checkout's branch. */
async function storedLocalPR({ db, review, branch }) {
  if (!review.local_path || (review.local_head_branch && review.local_head_branch !== branch)) return null;
  const record = await new ReviewRepository(db).getAssociatedPR(review.id, branch);
  return record && toAssociatedPR(forRepository(record, defaults.getOrigin(review.local_path)?.repository));
}

/**
 * The PR linked to a local review; null without one.
 * `connect()` gives the client for the PR's host, or throws an error with a `status`.
 */
async function linkedLocalPR({ db, config, reviewId, _deps }) {
  let context;
  try {
    context = await openContext({ db, config: config || {}, reviewId, deps: { ...defaults, ..._deps } });
  } catch (error) {
    if (error instanceof LocalPRUnavailable) return null;
    throw error;
  }
  const { record, owner, repo, localPath, localHeadSha } = context;
  if (!record || record.unlinked) return null;
  return {
    // Names the PR in `external_comments.pull_request`.
    key: `${record.host || 'github.com'} ${record.repository.toLowerCase()}#${record.number}`,
    owner, repo, number: record.number, url: record.url, host: record.host, baseSha: record.base_sha, localPath, localHeadSha,
    connect: () => {
      try {
        const { host, client } = connect(context);
        if (host !== record.host) throw new LocalPRUnavailable('other-host', `PR #${record.number} is on another host than this checkout.`);
        return client;
      } catch (error) {
        if (error instanceof LocalPRUnavailable) error.status = error.reason === 'no-token' ? 401 : 409;
        throw error;
      }
    }
  };
}

module.exports = { linkedLocalPR, lookUpLocalPR, chooseLocalPR, unlinkLocalPR, storedLocalPR };
