// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * One rule for a path that names a stored row or decides what is submitted
 * (PR #656 review, fix round 2, M1): it loses a leading `./` (repeated), a
 * leading `/` and doubled slashes, and nothing else. Whitespace is part of a
 * file name (git allows `sp.js ` next to `sp.js`); rename syntax is not
 * resolved. The server (`normalizeRepoPath`, and `canonicalCommentRow` on a
 * row) and the browser (`DiffRenderer.normalizeRepoPath`) must give the same
 * answer for every input: the table below holds the verifier's probe list.
 */
import { describe, it, expect } from 'vitest';

const { normalizeRepoPath, normalizePath } = require('../../src/utils/paths');
const { canonicalCommentRow } = require('../../src/database');
const { DiffRenderer } = require('../../public/js/modules/diff-renderer.js');

// [input, expected]
const TABLE = [
  ['src/a.js', 'src/a.js'],
  ['./src/a.js', 'src/a.js'],
  ['/src/a.js', 'src/a.js'],
  ['././src/a.js', 'src/a.js'],
  ['//./a', 'a'],
  ['/./src/a.js', 'src/a.js'],
  ['a//b', 'a/b'],
  ['.//a', 'a'],
  ['src//a.js', 'src/a.js'],
  ['a/./b', 'a/./b'],
  ['../x', '../x'],
  ['../.github', '../.github'],
  ['./', ''],
  ['/', ''],
  ['', ''],
  [null, ''],
  [undefined, ''],
  [42, ''],
  ['a\\b', 'a\\b'],
  ['.\\a', '.\\a'],
  ['.github/x', '.github/x'],
  ['.env', '.env'],
  ['./.github/x', '.github/x'],
  ['.', '.'],
  ['./.', '.'],
  ['~/a', '~/a'],
  // Rename syntax is a path like any other here (the server never resolved it on read).
  ['src/{a.js => b.js}', 'src/{a.js => b.js}'],
  ['{old => new}/x.js', '{old => new}/x.js'],
  // Whitespace is part of the name.
  [' src/a.js', ' src/a.js'],
  ['src/a.js ', 'src/a.js '],
  ['  ', '  '],
  ['src/a.js\n', 'src/a.js\n'],
  ['\tsrc/a.js', '\tsrc/a.js'],
  ['./ sp.js', ' sp.js'],
  ['/sp.js ', 'sp.js '],
  ['./sp.js\t', 'sp.js\t'],
];

describe('the repository-path rule, server and browser alike', () => {
  it.each(TABLE)('%j -> %j on the server', (input, expected) => {
    expect(normalizeRepoPath(input)).toBe(expected);
  });

  it.each(TABLE)('%j -> %j in the browser', (input, expected) => {
    expect(DiffRenderer.normalizeRepoPath(input)).toBe(expected);
  });

  it.each(TABLE)('%j: canonicalCommentRow gives the same path (the stored value when nothing is left)', (input, expected) => {
    const row = { id: 1, file: input };
    expect(canonicalCommentRow(row).file).toBe(expected === '' ? input : expected);
  });

  it('never makes one path of two file names that differ by whitespace', () => {
    const names = ['sp.js', 'sp.js ', ' sp.js', '\tsp.js', 'sp.js\n', 'sp.js\t'];
    expect(new Set(names.map(normalizeRepoPath)).size).toBe(names.length);
    expect(new Set(names.map(DiffRenderer.normalizeRepoPath)).size).toBe(names.length);
  });

  it('is what normalizePath gives for every input without edge whitespace or rename syntax', () => {
    for (const [input] of TABLE) {
      if (typeof input !== 'string' || input !== input.trim() || input.includes('=>')) continue;
      expect(normalizeRepoPath(input), JSON.stringify(input)).toBe(normalizePath(input));
    }
  });
});
