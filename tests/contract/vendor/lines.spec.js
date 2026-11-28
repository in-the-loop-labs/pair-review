// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Vendor contract: the text of a parsed line.
 *
 * Fact (plans/codeview-virtualized-diff.md, "Vendor facts"):
 *   F32  the lines a parse gives (`additionLines`, `deletionLines`) keep their
 *        line ending: "\n", or "\r\n" for a file with Windows line endings.
 *        `parsePatchFiles` gives the lines of the hunks (`isPartial: true`);
 *        `parseDiffFromFile` gives the whole file, line n at index n - 1
 *        (`isPartial: false`).
 *
 * Depends on it: PierreBridge.getCodeFromLines, which builds the block the
 * suggestion button inserts. It strips each line's ending before joining
 * the lines with "\n" (a block of three lines is three lines, with no empty
 * line between them; ledger H181), and reads a line outside the hunks from
 * the full contents, by its number, only when the metadata is not partial.
 */

import { test, expect } from '../harness/contract-test.js';

const PATCH = (eol) => [
  'diff --git a/a.js b/a.js',
  'index 1111111..2222222 100644',
  '--- a/a.js',
  '+++ b/a.js',
  '@@ -1,4 +1,5 @@',
  ' one',
  '-two',
  '+TWO',
  '+two-and-a-half',
  ' three',
  ' four',
  '',
].join(eol);

test('F32: parsePatchFiles keeps each line\'s ending, "\\n" or "\\r\\n"', async ({ harness }) => {
  const page = await harness.open();
  const result = await page.evaluate(({ lf, crlf }) => {
    const P = window.PierreDiffs;
    const parse = (patch) => {
      const diff = P.parsePatchFiles(patch)[0].files[0];
      return {
        isPartial: diff.isPartial,
        additionLines: diff.additionLines,
        deletionLines: diff.deletionLines,
        hunk: { additionLineIndex: diff.hunks[0].additionLineIndex, additionStart: diff.hunks[0].additionStart },
      };
    };
    return { lf: parse(lf), crlf: parse(crlf) };
  }, { lf: PATCH('\n'), crlf: PATCH('\r\n') });

  expect(result.lf).toEqual({
    isPartial: true,
    additionLines: ['one\n', 'TWO\n', 'two-and-a-half\n', 'three\n', 'four\n'],
    deletionLines: ['one\n', 'two\n', 'three\n', 'four\n'],
    hunk: { additionLineIndex: 0, additionStart: 1 },
  });
  expect(result.crlf.isPartial).toBe(true);
  expect(result.crlf.additionLines).toEqual(['one\r\n', 'TWO\r\n', 'two-and-a-half\r\n', 'three\r\n', 'four\r\n']);
  expect(result.crlf.deletionLines).toEqual(['one\r\n', 'two\r\n', 'three\r\n', 'four\r\n']);
});

test('F32: parseDiffFromFile holds the whole file, line n at index n - 1, each with its ending', async ({ harness }) => {
  const page = await harness.open();
  const result = await page.evaluate(() => {
    const P = window.PierreDiffs;
    const lines = Array.from({ length: 25 }, (_, i) => `l${i + 1}`);
    const changed = lines.map((line, i) => (i === 1 ? 'L2' : line));
    const diff = P.parseDiffFromFile(
      { name: 'a.js', contents: `${lines.join('\n')}\n` },
      { name: 'a.js', contents: `${changed.join('\n')}\n` }
    );
    const crlf = P.parseDiffFromFile(
      { name: 'b.js', contents: 'one\r\ntwo\r\n' },
      { name: 'b.js', contents: 'one\r\nTWO\r\n' }
    );
    return {
      isPartial: diff.isPartial,
      count: diff.additionLines.length,
      first: diff.additionLines.slice(0, 3),
      line20: diff.additionLines[19],
      last: diff.additionLines[24],
      crlf: crlf.additionLines,
    };
  });

  expect(result).toEqual({
    isPartial: false,
    count: 25,
    first: ['l1\n', 'L2\n', 'l3\n'],
    line20: 'l20\n',
    last: 'l25\n',
    crlf: ['one\r\n', 'TWO\r\n'],
  });
});

test('parseDiffFromFile takes the number of context lines (`context`, passed on to the diff library): 4 by default, 3 as GitHub\'s patches have', async ({ harness }) => {
  // Depends on it: nothing yet. The content upgrade re-diffs a changed file
  // with the default (D5a; four lines of context next to each change), while
  // GitHub's patch has three, so a comment on the outermost context line of a
  // hunk cannot be anchored on GitHub (issue #647). The option is the
  // vendor's way to make the re-diff match the patch. Measured on 1.6.4 and
  // 1.7.2 alike (both hand the options to the diff library's
  // createTwoFilesPatch, the default library being jsdiff).
  const page = await harness.open();
  const result = await page.evaluate(() => {
    const P = window.PierreDiffs;
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const changed = lines.map((line, i) => (i === 19 ? 'CHANGED' : line));
    const oldFile = { name: 'a.txt', contents: `${lines.join('\n')}\n` };
    const newFile = { name: 'a.txt', contents: `${changed.join('\n')}\n` };
    const shape = (options) => {
      const diff = options === undefined ? P.parseDiffFromFile(oldFile, newFile) : P.parseDiffFromFile(oldFile, newFile, options);
      const [hunk] = diff.hunks;
      return { hunks: diff.hunks.length, additionStart: hunk.additionStart, additionCount: hunk.additionCount, collapsedBefore: hunk.collapsedBefore, isPartial: diff.isPartial };
    };
    return { byDefault: shape(undefined), three: shape({ context: 3 }), none: shape({ context: 0 }) };
  });
  // The change is line 20: four lines on each side (16-24), three (17-23), none.
  expect(result.byDefault).toEqual({ hunks: 1, additionStart: 16, additionCount: 9, collapsedBefore: 15, isPartial: false });
  expect(result.three).toEqual({ hunks: 1, additionStart: 17, additionCount: 7, collapsedBefore: 16, isPartial: false });
  expect(result.none).toEqual({ hunks: 1, additionStart: 20, additionCount: 1, collapsedBefore: 19, isPartial: false });
});

test('F34: from 1.7 a line longer than tokenizeMaxLineLength is cut, with a "Show full line" button; with the row renderer\'s cut length Infinity it is drawn whole and uncoloured, as on 1.6.4; 0 draws it whole and coloured', async ({ harness }) => {
  // Depends on it: PierreBridge.drawLongLinesWhole. On 1.6.4 the option only
  // stopped the highlighting of a longer line, which was drawn whole. On 1.7
  // the same option also cuts the line. The bridge keeps the limit (1000)
  // and answers Infinity for `DiffHunksRenderer.prototype.getLineCutLength`;
  // 0 would draw the line whole but tokenize every line however long (ledger
  // H188: a worker busy for a minute on a minified line of 20,000
  // characters). The line is the one of E2E diff-render.spec.js "a very long
  // line wraps".
  const page = await harness.open();
  const result = await page.evaluate(async () => {
    const H = window.H;
    const long = `const after = '${'lorem ipsum dolor sit amet '.repeat(88)}';`;
    const patch = `diff --git a/long.js b/long.js\nnew file mode 100644\n--- /dev/null\n+++ b/long.js\n@@ -0,0 +1,3 @@\n+const a = 1;\n+${long}\n+const b = 2;\n`;
    const prototype = window.PierreDiffs.DiffHunksRenderer.prototype;
    const vendorCutLength = prototype.getLineCutLength;
    const draw = async (tokenizeMaxLineLength, wholeLines) => {
      prototype.getLineCutLength = wholeLines ? function () { return Infinity; } : vendorCutLength;
      H.loadWorkload();
      document.getElementById('root').style.setProperty('--diffs-font-size', '12px');
      document.getElementById('root').style.setProperty('--diffs-line-height', '1.45');
      H.items = [{ id: 'long.js', type: 'diff', fileDiff: window.PierreDiffs.parsePatchFiles(patch)[0].files[0], annotations: [], version: 0 }];
      H.create({ ...H.APP_OPTIONS, tokenizeMaxLineLength, itemMetrics: { diffHeaderHeight: 40, lineHeight: 17.390625 } }, H.APP_CALLBACKS);
      H.cv.setItems(H.items);
      await H.settle(300);
      await H.until(() => (H.shape('long.js')?.tokens ?? 0) > 0, 10000);
      const row = H.findRow('long.js', 2, 'additions');
      const button = row.querySelector('[data-expand-line]');
      const out = {
        text: row.textContent.length,
        button: !!button,
        label: button ? button.getAttribute('aria-label') : null,
        coloured: row.querySelectorAll('span[style*="--diffs-token"]').length > 0,
        otherLinesColoured: H.findRow('long.js', 1, 'additions').querySelectorAll('span[style*="--diffs-token"]').length > 0,
        height: Math.round(row.getBoundingClientRect().height),
        clean: H.auditClean(),
      };
      if (button) {
        button.click();
        await H.settle(300);
        out.afterClick = { text: H.findRow('long.js', 2, 'additions').textContent.length, clean: H.auditClean() };
      }
      H.cv.cleanUp();
      prototype.getLineCutLength = vendorCutLength;
      return out;
    };
    return { long: long.length, cut: await draw(1000, false), whole: await draw(1000, true), off: await draw(0, false) };
  });
  // The vendor's default with the bridge's limit: cut, the rest behind the button.
  expect(result.cut).toMatchObject({ text: 1000, button: true, label: 'Show full line', coloured: false, otherLinesColoured: true, clean: true, afterClick: { text: result.long, clean: true } });
  // What the bridge draws: the whole line, wrapped, uncoloured; the other lines coloured.
  expect(result.whole).toMatchObject({ text: result.long, button: false, label: null, coloured: false, otherLinesColoured: true, clean: true });
  expect(result.whole.height).toBeGreaterThan(result.cut.height * 2);
  // The option switched off: whole, and the long line coloured too.
  expect(result.off).toMatchObject({ text: result.long, button: false, coloured: true, otherLinesColoured: true, clean: true, height: result.whole.height });
});
