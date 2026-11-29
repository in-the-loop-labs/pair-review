// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
//
// Injected into the DEVELOPMENT bundle only (scripts/build-pierre-diffs.mjs
// --dev): every free reference to `process` inside the bundle reads this
// binding, so the bundle sees a `process` and the page does not get one.
//
// Why. From 1.7.0-beta.2 on, @pierre/diffs runs its development height
// validator (`__devOnlyValidateItemHeights`) only when
// `typeof process !== "undefined" && process.env.NODE_ENV === "development"`.
// esbuild's `define` rewrites `process.env.NODE_ENV` but not
// `typeof process`, which in a browser is "undefined": without this binding
// the validator is compiled in and silent, and every "validator 0" of the
// contract suite and of the development-bundle E2E run would pass unseen
// (tests/contract/vendor/bundle.spec.js "the height validator exists only in
// the development bundle" fails then). The production bundle does not get
// this: there `typeof process` stays "undefined" and every development-only
// branch stays off.
export const process = { env: { NODE_ENV: 'development' } };
