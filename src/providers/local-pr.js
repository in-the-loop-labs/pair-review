// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The GitHub PR of a local review.
 *
 * A local review keeps its own record of its PR, one per branch
 * (`reviews.associated_prs`). It never writes to `pr_metadata`: that row
 * describes the diff PR mode stored. A record counts only while the checkout
 * is on its branch and its `origin` is still the repository it was made for.
 */

const { ReviewRepository } = require('../database');
const { resolveHostBinding, resolveBindingRepositoryFromPR, getRepoConfig, isExclusiveAltHost } = require('../config');
const {
  getConfiguredApiHost,
  getRemoteHostname,
  gitUrlHostname,
  isGitHubHostname,
  hostnameMatchesApiHost,
  resolveBindingRepositoryForHost
} = require('../utils/host-resolution');
const { GitHubClient } = require('../github/client');
const { PRArgumentParser } = require('../github/parser');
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

/** The record, if it was made for this repository. */
function forRepository(record, repository) {
  return record && sameRepository(record.repository, repository) ? record : null;
}

/** What the user decided in a record; null if a lookup made it. */
const decision = (record) => (record?.unlinked ? 'unlinked' : record?.chosen ? record.number : null);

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
function resolveCheckoutHost({ owner, repo, config, localPath, record, deps }, { replacing }) {
  const key = resolveBindingRepositoryFromPR(owner, repo, config);
  const entry = getRepoConfig(config, key);
  const apiHost = getConfiguredApiHost(config, key);
  // A `url_pattern` can claim any repository; only an entry by name says where this one lives.
  const altHostOnly = isExclusiveAltHost(entry) && sameRepository(key, `${owner}/${repo}`);
  const remote = deps.getRemoteHostname(localPath);

  if (!replacing && record?.host && record.host !== apiHost) {
    throw new LocalPRUnavailable('host-not-configured',
      `PR #${record.number} is on ${record.host}, which is no longer configured for ${owner}/${repo}.`);
  }
  if (altHostOnly) return apiHost;
  if (isGitHubHostname(remote)) return null;
  if (apiHost && remote && (hostnameMatchesApiHost(remote, apiHost) || remote === gitUrlHostname(entry.clone_url))) return apiHost;
  // Another server, or no server at all. A name without a dot is an SSH alias.
  if (!remote || (remote.includes('.') && (!apiHost || !sameRepository(key, `${owner}/${repo}`)))) {
    throw new LocalPRUnavailable('other-host', `${remote || 'The origin remote'} is not a configured GitHub host.`);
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
  // The live remote, like the host: the stored name may predate a changed origin.
  const repository = await deps.getRepositoryName(review.local_path);
  const [owner, repo, ...rest] = String(repository || '').split('/');
  if (!owner || !repo || rest.length > 0) {
    throw new LocalPRUnavailable('no-repository', 'The checkout has no GitHub repository.');
  }

  const record = forRepository(await reviewRepo.getAssociatedPR(reviewId, branch), repository);
  return { reviewRepo, reviewId, localPath: review.local_path, branch, repository, owner, repo, config, deps, record };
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

function toRecord(pr, { repository }, host, chosen) {
  return {
    number: pr.number, repository, host, chosen,
    title: pr.title, author: pr.author, url: pr.html_url, state: pr.state, merged: Boolean(pr.merged),
    head_sha: pr.head_sha, base_sha: pr.base_sha, node_id: pr.node_id
  };
}

/** Save, unless the user decided something else since this request began. */
function save({ reviewRepo, reviewId, branch, repository, record: before }, record) {
  return reviewRepo.updateAssociatedPR(reviewId, branch, (stored) => {
    const current = forRepository(stored, repository);
    return decision(current) === decision(before) ? record : current;
  });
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
    const { host, client } = connect(context, { replacing: params.reset });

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

/** Link the PR the user picked, by `number` or by `url`. */
async function chooseLocalPR(params) {
  return answering(params, async (context) => {
    const { number, host: named } = params.url ? parsePRUrl(params.url, context) : { number: params.number };
    const { host, client } = connect(context, { replacing: true, named });
    const pr = await client.fetchPullRequest(context.owner, context.repo, number);
    return view(await save(context, toRecord(pr, context, host, true)));
  });
}

/** Unlink the PR, and keep lookups from linking one again on this branch. */
async function unlinkLocalPR(params) {
  return answering(params, async ({ reviewRepo, reviewId, branch, repository, record }) => (
    view(await reviewRepo.updateAssociatedPR(reviewId, branch, () => ({ unlinked: true, repository, host: record?.host })))
  ));
}

/** What a page load shows before the first lookup: the stored PR of the checkout's branch. */
async function storedLocalPR({ db, review, branch }) {
  if (!review.local_path || (review.local_head_branch && review.local_head_branch !== branch)) return null;
  const record = await new ReviewRepository(db).getAssociatedPR(review.id, branch);
  return record && toAssociatedPR(forRepository(record, await defaults.getRepositoryName(review.local_path)));
}

module.exports = { lookUpLocalPR, chooseLocalPR, unlinkLocalPR, storedLocalPR };
