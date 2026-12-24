// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * What a checkout says about its PR: the version of the file each PR comment
 * was written on, and how far the two histories are apart. Reads the local
 * repository only, and never fetches into it.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Output of a git command; null when it fails. */
function git(cwd, args, input = '') {
  return new Promise((resolve) => {
    // A partial clone would otherwise fetch a missing object over the network.
    const child = spawn('git', args, { cwd, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
    child.stdin.end(input);
  });
}

const lines = (output) => (output || '').split('\n').slice(0, -1);

/** Blob ids of the working files, as `git diff` names them; files that are not there are left out. */
async function workingBlobs(localPath, files) {
  const present = files.filter((file) => {
    // git reads a line that starts with a quote as an escaped path.
    if (file.includes('\n') || file.startsWith('"')) return false;
    // git gets the path as it is, so it must be the one that is checked below.
    if (path.isAbsolute(file) || path.normalize(file) !== file) return false;
    try {
      const full = path.join(localPath, file);
      // A folder on the way can be a link that leads out of the checkout.
      const inside = path.relative(fs.realpathSync(localPath), fs.realpathSync(full));
      return fs.lstatSync(full).isFile() && inside.split(path.sep)[0] !== '..' && !path.isAbsolute(inside);
    } catch {
      return false;
    }
  });
  if (present.length === 0) return new Map();
  const ids = lines(await git(localPath, ['hash-object', '--stdin-paths'], `${present.join('\n')}\n`));
  return ids.length === present.length ? new Map(present.map((file, i) => [file, ids[i]])) : new Map();
}

/** Blob id of `<commit>:<path>`, or of `:<path>` in the index; null when there is none. */
async function blobAt(localPath, spec) {
  return (await git(localPath, ['rev-parse', '--verify', '-q', spec]))?.trim() || null;
}

/**
 * Say for each thread which version of its file it was written on, so that
 * the page can tell whether its line numbers fit the file it shows.
 *
 * Adds `anchor: { blob, working_blob, context_blob }`: the blob the line
 * numbers count in (null when that cannot be told), the blob of the
 * working file, and the blob a context file shows (GET .../file-content: the
 * review's HEAD, else the working file).
 *
 * @param {Array<Object>} threads - From ExternalCommentRepository.listThreadsByReview
 * @param {{localPath: string, localHeadSha: string|null, baseSha: string|null}} checkout -
 *   `localHeadSha`: HEAD as the review stores it; `baseSha`: base commit of the PR
 * @returns {Promise<Array<Object>>}
 */
async function anchorThreads(threads, { localPath, localHeadSha, baseSha }) {
  const mergeBases = new Map();
  const commitOf = async (thread) => {
    // The line the page uses: ExternalCommentManager._resolveAnchor.
    const original = thread.is_outdated ? thread.original_line_end != null : thread.line_end == null;
    const commit = original ? thread.original_commit_sha : thread.commit_sha;
    if (!SHA.test(commit || '')) return null;
    if (thread.side !== 'LEFT') return commit;
    // The left side of a PR's diff is the merge base, not the tip of its base branch.
    // For an original line that is the base the PR had then, which GitHub does not tell.
    if (original || !SHA.test(baseSha || '')) return null;
    if (!mergeBases.has(commit)) {
      mergeBases.set(commit, git(localPath, ['merge-base', baseSha, commit]).then((out) => out?.trim() || null));
    }
    return mergeBases.get(commit);
  };

  const specs = await Promise.all(threads.map(async (thread) => {
    if (thread.is_file_level || thread.file.includes('\n')) return null;
    const commit = await commitOf(thread);
    return commit && `${commit}:${thread.file}`;
  }));
  const contextSpec = (thread) => (SHA.test(localHeadSha || '') && !thread.file.includes('\n') ? `${localHeadSha}:${thread.file}` : null);
  const asked = [...new Set([...specs, ...threads.map(contextSpec)].filter(Boolean))];
  const answers = asked.length > 0 ? lines(await git(localPath, ['cat-file', '--batch-check'], `${asked.join('\n')}\n`)) : [];
  const blobs = new Map(asked.map((spec, i) => [spec, answers[i]?.match(/^([0-9a-f]+) blob \d+$/)?.[1] || null]));
  const working = await workingBlobs(localPath, [...new Set(threads.map((thread) => thread.file))]);

  return threads.map((thread, i) => {
    const workingBlob = working.get(thread.file) || null;
    return {
      ...thread,
      anchor: { blob: blobs.get(specs[i]) || null, working_blob: workingBlob, context_blob: blobs.get(contextSpec(thread)) || workingBlob }
    };
  });
}

/**
 * Commits the checkout has and the PR does not, and the other way round.
 * @returns {Promise<{ahead: number, behind: number}|{behind: null}>} `behind: null` when the
 *   PR's head commit is not in the checkout, so there are some but nobody can say how many
 */
async function comparePRHead(localPath, headSha) {
  if (!SHA.test(headSha || '')) return null;
  const counts = await git(localPath, ['rev-list', '--left-right', '--count', `HEAD...${headSha}`]);
  if (counts) {
    const [ahead, behind] = counts.trim().split(/\s+/).map(Number);
    return { ahead, behind };
  }
  const head = await git(localPath, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  return head ? { behind: null } : null;
}

module.exports = { anchorThreads, blobAt, comparePRHead, workingBlobs };
