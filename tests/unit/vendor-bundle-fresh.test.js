// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The vendor bundle the app serves (public/js/vendor/pierre-diffs.js) and the
 * worker next to it are build outputs: gitignored, written by
 * scripts/build-pierre-diffs.mjs from node_modules/@pierre/diffs. The E2E
 * server serves them as static files.
 *
 * Nothing rebuilds them when the dependency changes without a `pnpm install`
 * (a branch switch, a lockfile edit applied with --ignore-scripts, a manual
 * copy). The app and the whole E2E suite would then keep running the OLD
 * vendor while package.json names the new one, and every result would be
 * about a version nobody ships. A new bundle next to an old worker is the
 * other realistic failure: the two speak a versioned message protocol.
 *
 * The build script stamps the vendor version and a hash of the build inputs
 * (the entry, which names the exports; the build script; the files it
 * injects; the installed esbuild's version: scripts/pierre-diffs-build-inputs.cjs) into the first line of the
 * bundle. These tests compare that stamp, and the worker's bytes, with what
 * is installed and what is on disk. A bundle built before the entry changed
 * at the same vendor version is stale too (the 1.7 upgrade added an export,
 * DiffHunksRenderer, at the same version; an old bundle would cut long
 * lines with nothing but a warning).
 */

import { describe, it, expect } from 'vitest';

const fs = require('fs');
const path = require('path');
const { parseBundleStamp, readBundleStamp, bundleStaleness, currentBuildInputs } = require('../contract/harness/paths');
const { BUILD_INPUT_KEYS, ESBUILD_VERSION, hashBuildInputs, readBuildInputs } = require('../../scripts/pierre-diffs-build-inputs.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const VENDOR_PACKAGE_DIR = path.join(REPO_ROOT, 'node_modules', '@pierre', 'diffs');
const BUNDLE = path.join(REPO_ROOT, 'public', 'js', 'vendor', 'pierre-diffs.js');
const WORKER = path.join(REPO_ROOT, 'public', 'js', 'vendor', 'pierre-diffs-worker.js');
const BUILD_SCRIPT = path.join(REPO_ROOT, 'scripts', 'build-pierre-diffs.mjs');

const REBUILD_HINT = 'Run `pnpm run build:diffs` to rebuild the vendor bundle.';

function installedVersion() {
  return JSON.parse(fs.readFileSync(path.join(VENDOR_PACKAGE_DIR, 'package.json'), 'utf8')).version;
}

describe('vendor bundle freshness', () => {
  it('parseBundleStamp reads a stamp line and rejects anything else', () => {
    expect(parseBundleStamp('/*! @pierre/diffs@1.7.2 production inputs:0123456789abcdef */\nvar PierreDiffs=')).toEqual({
      version: '1.7.2',
      mode: 'production',
      inputs: '0123456789abcdef',
    });
    // A stamp from before the hash: read, and stale (its inputs are null).
    expect(parseBundleStamp('/*! @pierre/diffs@1.6.4 production */\nvar PierreDiffs=')).toEqual({
      version: '1.6.4',
      mode: 'production',
      inputs: null,
    });
    expect(parseBundleStamp('/*! @pierre/diffs@2.0.0-beta.1 development */\n')).toEqual({
      version: '2.0.0-beta.1',
      mode: 'development',
      inputs: null,
    });
    // An unstamped bundle (built before the stamp existed) is not "fresh".
    expect(parseBundleStamp('var PierreDiffs=(()=>{')).toBeNull();
    // The stamp must be the first thing in the file.
    expect(parseBundleStamp('\n/*! @pierre/diffs@1.6.4 production */')).toBeNull();
    expect(parseBundleStamp('')).toBeNull();
  });

  it('readBundleStamp returns null for a missing file', () => {
    expect(readBundleStamp(path.join(REPO_ROOT, 'tests', 'no-such-bundle.js'))).toBeNull();
  });

  it('the build script writes the stamp format this test parses', () => {
    const source = fs.readFileSync(BUILD_SCRIPT, 'utf8');
    expect(source).toContain('js: `/*! @pierre/diffs@${version} ${mode} inputs:${currentBuildInputsHash(root)} */`');
  });

  it('the served bundle exists', () => {
    expect(fs.existsSync(BUNDLE), `${BUNDLE} is missing. ${REBUILD_HINT}`).toBe(true);
    expect(fs.existsSync(WORKER), `${WORKER} is missing. ${REBUILD_HINT}`).toBe(true);
  });

  it('the served bundle was built from the installed @pierre/diffs, in production mode', () => {
    const stamp = readBundleStamp(BUNDLE);
    expect(stamp, `${BUNDLE} has no version stamp. ${REBUILD_HINT}`).not.toBeNull();
    expect(
      stamp.version,
      `public/js/vendor/pierre-diffs.js was built from @pierre/diffs ${stamp.version} but ` +
        `${installedVersion()} is installed. ${REBUILD_HINT}`
    ).toBe(installedVersion());
    // The development flavour belongs in tests/.cache only: it is unminified
    // and compiles in vendor self-checks that log on every layout pass.
    expect(stamp.mode).toBe('production');
  });

  it('the served bundle was built from the entry and the build script on disk', () => {
    const stamp = readBundleStamp(BUNDLE);
    const problems = bundleStaleness(stamp, { version: installedVersion(), mode: 'production', inputs: currentBuildInputs() });
    expect(problems, `public/js/vendor/pierre-diffs.js is stale: ${problems.join('; ')}. ${REBUILD_HINT}`).toEqual([]);
  });

  it('a bundle built from the previous entry, at the same vendor version, is stale', () => {
    // The entry before the long-line correction of the 1.7 upgrade: the same
    // file without the DiffHunksRenderer export.
    const inputs = readBuildInputs(REPO_ROOT);
    const entry = inputs['scripts/pierre-diffs-entry.mjs'];
    expect(entry).toContain('DiffHunksRenderer,');
    const previousEntry = entry.replace(/\n\n  \/\/ The row renderer of the viewer's diff items\.[\s\S]*?DiffHunksRenderer,\n/, '\n');
    expect(previousEntry).not.toContain('DiffHunksRenderer');
    const previous = hashBuildInputs({ ...inputs, 'scripts/pierre-diffs-entry.mjs': previousEntry });
    const stamp = parseBundleStamp(`/*! @pierre/diffs@${installedVersion()} production inputs:${previous} */\n`);
    const problems = bundleStaleness(stamp, { version: installedVersion(), mode: 'production', inputs: currentBuildInputs() });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('built from other build inputs');
    // And a bundle stamped before the hash existed.
    expect(bundleStaleness(parseBundleStamp(`/*! @pierre/diffs@${installedVersion()} production */`), { version: installedVersion(), mode: 'production', inputs: currentBuildInputs() })).toHaveLength(1);
  });

  it('the hash covers every build input and the esbuild version, in order, and changes with any of them', () => {
    const inputs = readBuildInputs(REPO_ROOT);
    expect(Object.keys(inputs)).toEqual(BUILD_INPUT_KEYS);
    const installedEsbuild = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'node_modules', 'esbuild', 'package.json'), 'utf8')).version;
    expect(inputs[ESBUILD_VERSION]).toBe(installedEsbuild);
    const base = hashBuildInputs(inputs);
    expect(base).toMatch(/^[0-9a-f]{16}$/);
    // Another esbuild, the same files: another hash (a bundle built by the old one is stale).
    expect(hashBuildInputs({ ...inputs, [ESBUILD_VERSION]: '0.0.1' })).not.toBe(base);
    for (const name of BUILD_INPUT_KEYS) {
      expect(hashBuildInputs({ ...inputs, [name]: `${inputs[name]} ` }), name).not.toBe(base);
    }
  });

  it('the served worker is byte-identical to the installed portable worker', () => {
    const installed = fs.readFileSync(path.join(VENDOR_PACKAGE_DIR, 'dist', 'worker', 'worker-portable.js'));
    const served = fs.readFileSync(WORKER);
    expect(
      served.equals(installed),
      `public/js/vendor/pierre-diffs-worker.js differs from the installed worker. ${REBUILD_HINT}`
    ).toBe(true);
  });
});
