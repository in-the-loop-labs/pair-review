// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Which version of its file a line comment of a local review was written on,
 * as a git blob id (`comments.file_blob`). Its line numbers count only there.
 * Null when that is not certain.
 */

const { ReviewRepository, AnalysisRunRepository } = require('../database');
const { parseUnifiedDiffPatches } = require('../utils/diff-file-list');
const { blobAt, workingBlobs } = require('./local-pr-comments');

const isLocal = (review) => Boolean(review?.review_type === 'local' && review.local_path);

/** The right-hand blob id of each file in a diff. */
function rightBlobs(diff) {
  return new Map([...parseUnifiedDiffPatches(diff || '')].map(([file, patch]) => [
    file, patch.split(/^@@/m, 1)[0].match(/^index [0-9a-f]+\.\.([0-9a-f]+)/m)?.[1] || null
  ]));
}

/**
 * For a comment whose writer does not say what it saw (an agent): the working
 * file, if the review shows that same version.
 */
async function currentVersion({ db, review, file }) {
  if (!isLocal(review)) return null;
  const working = (await workingBlobs(review.local_path, [file])).get(file);
  if (!working) return null;
  const shown = rightBlobs((await new ReviewRepository(db).getLocalDiff(review.id))?.diff);
  // A file outside the diff is shown as it is at the review's HEAD.
  const blob = shown.has(file) ? shown.get(file) : await blobAt(review.local_path, `${review.local_head_sha}:${file}`);
  return blob && working.startsWith(blob) ? working : null;
}

/** For an adopted suggestion: the version its analysis read. The run stores `git diff HEAD`. */
async function analyzedVersion({ db, review, suggestion }) {
  if (!isLocal(review) || !suggestion.ai_run_id) return null;
  const run = await new AnalysisRunRepository(db).getById(suggestion.ai_run_id, { includeDiff: true });
  if (!run || run.diff === null || !run.head_sha) return null;
  const changed = rightBlobs(run.diff);
  return changed.has(suggestion.file) ? changed.get(suggestion.file) : blobAt(review.local_path, `${run.head_sha}:${suggestion.file}`);
}

module.exports = { currentVersion, analyzedVersion };
