// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';

const BRIDGE_PATH = '../../public/js/modules/pierre-bridge.js';

describe('PierreBridge.getCodeFromLines()', () => {
  let bridge;

  beforeEach(() => {
    delete require.cache[require.resolve(BRIDGE_PATH)];
    global.document = new JSDOM('<!doctype html><body></body>').window.document;
    global.window = { PierreDiffs: undefined, matchMedia: () => ({ matches: false }) };
    const PierreBridge = require(BRIDGE_PATH);
    bridge = new PierreBridge({});
    // Lines as the vendor parses them: each keeps its line ending, except the
    // last line of a file without a final newline.
    const metadata = {
      additionLines: ['one\n', '\n', 'three\r\n', 'four'],
      deletionLines: ['old one\n', 'old two\n'],
      hunks: [{
        additionStart: 10, additionCount: 4, additionLineIndex: 0,
        deletionStart: 10, deletionCount: 2, deletionLineIndex: 0
      }]
    };
    bridge.files.set('a.js', { metadata });
  });

  afterEach(() => {
    delete global.window;
    delete global.document;
  });

  it('returns one line without its line ending', () => {
    expect(bridge.getCodeFromLines('a.js', 10, 10, 'RIGHT')).toBe('one');
  });

  it('joins several lines with one newline and keeps a blank line of the code', () => {
    expect(bridge.getCodeFromLines('a.js', 10, 13, 'RIGHT')).toBe('one\n\nthree\nfour');
  });

  it('reads the old side the same way', () => {
    expect(bridge.getCodeFromLines('a.js', 10, 11, 'LEFT')).toBe('old one\nold two');
  });
});
