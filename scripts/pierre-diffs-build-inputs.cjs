// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
//
// What a vendor bundle is built from besides the installed @pierre/diffs:
// the entry (which names the bundle exports), the build script (its options)
// and the development bundle's injected `process`. Their hash goes into the
// stamp line of every bundle (scripts/build-pierre-diffs.mjs), so a bundle
// built before one of them changed is known to be stale even when the vendor
// version is the same (tests/unit/vendor-bundle-fresh.test.js, the contract
// suite's global setup).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** The build inputs, relative to the repository root, in a fixed order. */
const BUILD_INPUTS = [
  'scripts/pierre-diffs-entry.mjs',
  'scripts/build-pierre-diffs.mjs',
  'scripts/pierre-diffs-dev-process.mjs',
  'scripts/pierre-diffs-build-inputs.cjs',
];

/**
 * The hash of the build inputs' contents.
 * @param {Object<string, string>} contents - path (as in BUILD_INPUTS) -> text
 * @returns {string} 16 hex characters
 */
function hashBuildInputs(contents) {
  const hash = crypto.createHash('sha256');
  for (const name of BUILD_INPUTS) {
    hash.update(`${name}\0${contents[name] ?? ''}\0`);
  }
  return hash.digest('hex').slice(0, 16);
}

/** The build inputs as they are on disk. */
function readBuildInputs(repoRoot) {
  return Object.fromEntries(BUILD_INPUTS.map((name) => [name, fs.readFileSync(path.join(repoRoot, name), 'utf8')]));
}

/** The hash of the build inputs as they are on disk. */
function currentBuildInputsHash(repoRoot) {
  return hashBuildInputs(readBuildInputs(repoRoot));
}

module.exports = { BUILD_INPUTS, hashBuildInputs, readBuildInputs, currentBuildInputsHash };
