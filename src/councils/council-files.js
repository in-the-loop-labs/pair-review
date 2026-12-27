// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Shared councils: council documents (see public/js/utils/council-document.js)
 * in the `councils` folder of the config directory. `<stem>.council.json` is the
 * council `file:<stem>`, read-only in the app.
 *
 * The folder is read on every call. It is small, and a file that a person or a
 * script changes then applies at once, in every process.
 */

const fs = require('fs').promises;
const path = require('path');
// Not destructured: the E2E server replaces getConfigDir after this module loads.
const configModule = require('../config');
const logger = require('../utils/logger');
const { COUNCIL_DOCUMENT_VERSION } = require('../../public/js/utils/council-document');
const { COUNCIL_TYPES, normalizeCouncilConfig, validateCouncilConfig } = require('./council-validation');

const ID_PREFIX = 'file:';
const SUFFIX = '.council.json';
const MAX_BYTES = 1024 * 1024;

/** What the last read found wrong, by path, so that reading often does not log often. */
let knownProblems = new Map();

function isFileCouncilId(id) {
  return typeof id === 'string' && id.toLowerCase().startsWith(ID_PREFIX);
}

/** The file name behind a file council's id. */
function councilFileName(id) {
  return id.slice(ID_PREFIX.length) + SUFFIX;
}

function councilsDir() {
  // The variable keeps tests away from the developer's own councils.
  return process.env.PAIR_REVIEW_COUNCILS_DIR || path.join(configModule.getConfigDir(), 'councils');
}

/** Log the problems that the last read did not have. */
function reportProblems(problems) {
  for (const [file, message] of problems) {
    // File names and JSON errors can hold characters that control a terminal.
    if (knownProblems.get(file) !== message) logger.warn(message.replace(/\p{Cc}+/gu, ' '));
  }
  knownProblems = problems;
}

/**
 * @param {string} text - A council document
 * @returns {{name: string, type: string, config: Object}}
 * @throws {Error} Saying what is wrong with it
 */
function parseCouncilDocument(text) {
  const doc = JSON.parse(text);
  if (doc?.pair_review_council !== COUNCIL_DOCUMENT_VERSION) {
    throw new Error(`"pair_review_council" must be ${COUNCIL_DOCUMENT_VERSION}`);
  }
  const { name, type, config } = doc;
  if (typeof name !== 'string' || !name.trim()) throw new Error('"name" is required');
  if (/\p{Cc}/u.test(name)) throw new Error('"name" must not contain control characters');
  if (!COUNCIL_TYPES.includes(type)) throw new Error('"type" must be "council" or "advanced"');
  const error = validateCouncilConfig(normalizeCouncilConfig(config, type), type);
  if (error) throw new Error(error);
  return { name: name.trim(), type, config };
}

async function readCouncilFile(file) {
  const stem = path.basename(file, SUFFIX);
  if (/\p{Cc}/u.test(stem)) throw new Error('the file name must not contain control characters');
  // Checked before opening: a link to a device would never end.
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error('not a regular file');
  if (stat.size > MAX_BYTES) throw new Error('larger than 1 MB');
  return {
    // macOS may report accents decomposed.
    id: ID_PREFIX + stem.normalize('NFC'),
    ...parseCouncilDocument(await fs.readFile(file, 'utf8')),
    source: 'file',
    last_used_at: null,
    created_at: null,
    updated_at: null
  };
}

/** Whether the folder still lists the file, which then is a link to nothing. */
function isListed(file) {
  return fs.lstat(file).then(() => true, () => false);
}

/**
 * Read the shared councils. Files that are broken are skipped with a warning.
 * @returns {Promise<Array<Object>>} Rows like those of CouncilRepository, with
 *   `source: 'file'`, sorted by name
 */
async function readCouncilFiles() {
  const dir = councilsDir();
  const problems = new Map();
  const councils = new Map();
  try {
    const files = (await fs.readdir(dir))
      .filter(name => name.endsWith(SUFFIX) && name.length > SUFFIX.length)
      .sort()
      .map(name => path.join(dir, name));
    const results = await Promise.allSettled(files.map(readCouncilFile));
    for (const [i, { value: council, reason }] of results.entries()) {
      const file = files[i];
      let problem = reason?.message;
      if (reason?.code === 'ENOENT') {
        // Removed between listing and reading: simply gone.
        if (!await isListed(file)) continue;
        problem = 'a link to a missing file';
      } else if (council && councils.has(council.id)) {
        problem = `another file is already ${council.id}`;
      }
      if (problem) problems.set(file, `Skipping council file ${file}: ${problem}`);
      else councils.set(council.id, council);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') problems.set(dir, `Could not read the councils folder ${dir}: ${error.message}`);
  }
  reportProblems(problems);
  return [...councils.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

module.exports = { isFileCouncilId, councilFileName, councilsDir, parseCouncilDocument, readCouncilFiles };
