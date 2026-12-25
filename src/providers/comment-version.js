// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Which version of its file a line comment of a local review was written on,
 * as a git blob id (`comments.file_blob`). Its line numbers count only there.
 * Null when that is not certain.
 */

const fs = require('fs');
const path = require('path');
const { query, run, canonicalCommentRow, ReviewRepository } = require('../database');
const logger = require('../utils/logger');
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

/** The working files as they are now: blob id, and when each last changed (ctime: a file moved away and back keeps its mtime). */
async function readVersions(localPath, files) {
  const blobs = await workingBlobs(localPath, files);
  return new Map([...blobs].map(([file, blob]) => [file, { blob, changed: fs.statSync(path.join(localPath, file)).ctimeMs }]));
}

/**
 * Run an analysis. In a local review, store with each suggestion the version of
 * its file, unless the file was written while the models could be reading it.
 * An adopted suggestion passes its version on. This never fails the analysis.
 *
 * @param {Object} db
 * @param {{worktreePath: string, prMetadata: Object, changedFiles: Array<string>|null}} context
 * @param {() => Promise<{runId: string}>} analyze
 */
async function withFileVersions(db, { worktreePath, prMetadata, changedFiles }, analyze) {
  if (prMetadata?.reviewType !== 'local' || !changedFiles?.length) return analyze();
  const read = () => readVersions(worktreePath, changedFiles).catch((error) => {
    logger.warn(`Could not read the file versions of an analysis: ${error.message}`);
    return new Map();
  });
  const before = await read();
  const result = await analyze();
  const after = await read();
  try {
    const suggestions = await query(db, `
      SELECT id, file FROM comments
      WHERE source = 'ai' AND side = 'RIGHT' AND is_file_level = 0 AND file_blob IS NULL
        AND (ai_run_id = ? OR ai_run_id IN (SELECT id FROM analysis_runs WHERE parent_run_id = ?))
    `, [result.runId, result.runId]);
    for (const { id, file } of suggestions.map(canonicalCommentRow)) {
      const [was, is] = [before.get(file), after.get(file)];
      if (was && is && was.blob === is.blob && was.changed === is.changed) {
        await run(db, 'UPDATE comments SET file_blob = ? WHERE id = ?', [is.blob, id]);
      }
    }
  } catch (error) {
    logger.warn(`Could not store the file versions of an analysis: ${error.message}`);
  }
  return result;
}

module.exports = { currentVersion, withFileVersions };
