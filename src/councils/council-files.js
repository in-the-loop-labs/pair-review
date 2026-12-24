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

/** The last warning per file, so that reading often does not log often. */
const warned = new Map();

function isFileCouncilId(id) {
  return typeof id === 'string' && id.startsWith(ID_PREFIX);
}

/** The file name behind a file council's id. */
function councilFileName(id) {
  return id.slice(ID_PREFIX.length) + SUFFIX;
}

function councilsDir() {
  // The variable keeps tests away from the developer's own councils.
  return process.env.PAIR_REVIEW_COUNCILS_DIR || path.join(configModule.getConfigDir(), 'councils');
}

function warnOnce(file, message) {
  if (warned.get(file) === message) return;
  warned.set(file, message);
  logger.warn(message);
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

async function readCouncilFile(dir, filename) {
  const file = path.join(dir, filename);
  try {
    // Checked before opening: a link to a device would never end.
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error('not a regular file');
    if (stat.size > MAX_BYTES) throw new Error('larger than 1 MB');
    const council = parseCouncilDocument(await fs.readFile(file, 'utf8'));
    warned.delete(file);
    return {
      // macOS may report accents decomposed.
      id: ID_PREFIX + filename.slice(0, -SUFFIX.length).normalize('NFC'),
      ...council,
      source: 'file',
      last_used_at: null,
      created_at: null,
      updated_at: null
    };
  } catch (error) {
    // Removed between listing and reading: simply gone.
    if (error.code !== 'ENOENT') warnOnce(file, `Skipping council file ${file}: ${error.message}`);
    return null;
  }
}

/**
 * Read the shared councils. Files that are broken are skipped with a warning.
 * @returns {Promise<Array<Object>>} Rows like those of CouncilRepository, with
 *   `source: 'file'`, sorted by name
 */
async function readCouncilFiles() {
  const dir = councilsDir();
  let filenames;
  try {
    filenames = await fs.readdir(dir);
  } catch (error) {
    if (error.code !== 'ENOENT') warnOnce(dir, `Could not read the councils folder ${dir}: ${error.message}`);
    return [];
  }
  const councils = await Promise.all(filenames
    .filter(name => name.endsWith(SUFFIX) && name.length > SUFFIX.length)
    .map(name => readCouncilFile(dir, name)));
  return councils.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

module.exports = { isFileCouncilId, councilFileName, readCouncilFiles };
