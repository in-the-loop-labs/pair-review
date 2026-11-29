// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The constants PierreBridge publishes as statics, read from the production
 * module itself for test code that runs in Node outside a page (the contract
 * specs and the E2E helpers build their files before any page exists).
 *
 * public/js/modules/pierre-bridge.js is a browser script: it ends by
 * assigning `window.PierreBridge` (and `module.exports` where there is a
 * module). It is run here in a context of its own with an empty `window`;
 * nothing else of the page is touched while it loads. What a test reads is
 * the value production uses, so a test that sizes a file by the row block
 * follows the constant instead of a copy of it.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BRIDGE = path.join(__dirname, '../../public/js/modules/pierre-bridge.js');

let statics = null;

/** @returns {Function} the PierreBridge class as the module defines it */
function loadBridge() {
  if (statics) return statics;
  const context = { window: {}, module: { exports: {} }, console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(BRIDGE, 'utf8'), context, { filename: BRIDGE });
  statics = context.module.exports;
  return statics;
}

/** How many rows the viewer draws of an item at a time (PierreBridge.ROWS_PER_ITEM_WINDOW). */
const ROWS_PER_ITEM_WINDOW = loadBridge().ROWS_PER_ITEM_WINDOW;
if (!Number.isInteger(ROWS_PER_ITEM_WINDOW) || ROWS_PER_ITEM_WINDOW <= 0) {
  throw new Error(`PierreBridge.ROWS_PER_ITEM_WINDOW is not a positive integer: ${ROWS_PER_ITEM_WINDOW}`);
}

module.exports = { loadBridge, ROWS_PER_ITEM_WINDOW };
