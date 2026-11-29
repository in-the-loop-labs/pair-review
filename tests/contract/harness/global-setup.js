// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Playwright global setup for the contract suite: make sure both vendor
 * bundles exist and were built from the installed @pierre/diffs.
 *
 * The development flavour (tests/.cache, gitignored) is rebuilt on every run:
 * it takes about 100 ms and a stale one would validate the wrong vendor. The
 * production bundle under public/ is rebuilt only when its stamp does not
 * match (the vendor version, or the hash of the build inputs: the entry,
 * the build script, the injected files, the esbuild version), so a contract run never churns the file the app serves. The bundle
 * of vendor functions only this suite calls (vendor-extras.js) is rebuilt on
 * every run too.
 */

const { execFileSync } = require('child_process');
const { PATHS, readBundleStamp, bundleStaleness, currentBuildInputs, installedVendorVersion } = require('./paths');
const { buildTestExtras } = require('./vendor-extras');

function build(args) {
  execFileSync(process.execPath, [PATHS.buildScript, ...args], { cwd: PATHS.repoRoot, stdio: 'inherit' });
}

module.exports = async function globalSetup() {
  const version = installedVendorVersion();
  const inputs = currentBuildInputs();

  build(['--dev']);
  await buildTestExtras();
  const dev = bundleStaleness(readBundleStamp(PATHS.devBundle), { version, mode: 'development', inputs });
  if (dev.length > 0) {
    throw new Error(`Contract suite: the development bundle is stale after its build: ${dev.join('; ')}`);
  }

  // The bundle the app serves is rebuilt when the installed vendor or a
  // build input (the entry, the build script) changed since it was built.
  if (bundleStaleness(readBundleStamp(PATHS.prodBundle), { version, mode: 'production', inputs }).length > 0) {
    build([]);
    const rebuilt = bundleStaleness(readBundleStamp(PATHS.prodBundle), { version, mode: 'production', inputs });
    if (rebuilt.length > 0) {
      throw new Error(`Contract suite: the production bundle is stale after its build: ${rebuilt.join('; ')}`);
    }
  }
};
