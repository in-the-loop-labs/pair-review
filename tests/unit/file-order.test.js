// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach } from 'vitest';

// The browser module attaches itself to window.FileOrderUtils and, under
// Node, exports the same object.
const MODULE_PATH = require.resolve('../../public/js/utils/file-order.js');
const FileOrderUtils = require(MODULE_PATH);

const { compareFilePaths, sortFilesByPath, createFileOrderMap, buildDirectoryTree } = FileOrderUtils;

describe('FileOrderUtils', () => {
  describe('module exports', () => {
    it('loads without a window and exports its functions', () => {
      expect(typeof window).toBe('undefined');
      expect(Object.keys(FileOrderUtils).sort()).toEqual(
        ['buildDirectoryTree', 'compareFilePaths', 'compareNames', 'createFileOrderMap', 'sortFilesByPath']
      );
    });

    it('attaches the same functions to window.FileOrderUtils in a browser', () => {
      global.window = {};
      try {
        delete require.cache[MODULE_PATH];
        const loaded = require(MODULE_PATH);
        expect(window.FileOrderUtils).toBe(loaded);
        expect(Object.keys(window.FileOrderUtils)).toEqual(Object.keys(FileOrderUtils));
      } finally {
        delete global.window;
        delete require.cache[MODULE_PATH];
      }
    });
  });

  describe('compareFilePaths', () => {
    const sorted = (paths) => paths.slice().sort(compareFilePaths);

    it('puts the files of a directory before its subdirectories', () => {
      expect(sorted(['app/core/engine/note.js', 'app/core/z.js'])).toEqual(['app/core/z.js', 'app/core/engine/note.js']);
      expect(sorted(['src/a/b.js', 'src/z.js', 'README.md'])).toEqual(['README.md', 'src/z.js', 'src/a/b.js']);
    });

    it('orders numbers by value, in names and in directories', () => {
      expect(sorted(['file10.js', 'file3.js', 'file2.js'])).toEqual(['file2.js', 'file3.js', 'file10.js']);
      expect(sorted(['v10/a.js', 'v9/a.js'])).toEqual(['v9/a.js', 'v10/a.js']);
    });

    it('orders letters regardless of case, not capitals first', () => {
      expect(sorted(['Zeta.js', 'alpha.js', 'Beta.js'])).toEqual(['alpha.js', 'Beta.js', 'Zeta.js']);
    });

    // #647: names localeCompare calls equal are told apart by their code
    // units, in every directory segment and in the file name.
    it('names that compare equal alphabetically are ordered by their code units, and directories stay together', () => {
      expect(sorted(['file1.js', 'file01.js'])).toEqual(['file01.js', 'file1.js']);
      expect(sorted(['v1/c.js', 'v01/b.js', 'v1/a.js'])).toEqual(['v01/b.js', 'v1/a.js', 'v1/c.js']);
      const nfc = 'caf\u00e9';
      const nfd = 'cafe\u0301';
      expect(nfc.localeCompare(nfd)).toBe(0);
      expect(sorted([`${nfc}/x.js`, `${nfd}/y.js`, `${nfc}/z.js`])).toEqual([`${nfd}/y.js`, `${nfc}/x.js`, `${nfc}/z.js`]);
      expect(Math.sign(compareFilePaths('v01/b.js', 'v1/a.js'))).toBe(-1);
      expect(Math.sign(compareFilePaths('v1/a.js', 'v01/b.js'))).toBe(1);
    });

    it('is zero only for paths it cannot tell apart', () => {
      expect(compareFilePaths('src/a.js', 'src/a.js')).toBe(0);
      expect(Math.sign(compareFilePaths('src/a.js', 'src/b.js'))).toBe(-1);
      expect(Math.sign(compareFilePaths('src/b.js', 'src/a.js'))).toBe(1);
    });
  });

  describe('sortFilesByPath', () => {
    describe('basic sorting', () => {
      it('should sort files by directory first, then by filename', () => {
        const files = [
          { file: 'src/utils/helper.js' },
          { file: 'src/index.js' },
          { file: 'src/utils/api.js' }
        ];

        const sorted = sortFilesByPath(files);

        expect(sorted.map(f => f.file)).toEqual([
          'src/index.js',
          'src/utils/api.js',
          'src/utils/helper.js'
        ]);
      });

      it('should sort directories alphabetically before sorting filenames', () => {
        const files = [
          { file: 'tests/unit/foo.test.js' },
          { file: 'src/main.js' },
          { file: 'public/index.html' }
        ];

        const sorted = sortFilesByPath(files);

        expect(sorted.map(f => f.file)).toEqual([
          'public/index.html',
          'src/main.js',
          'tests/unit/foo.test.js'
        ]);
      });

      it('should handle files in same directory - sort by filename', () => {
        const files = [
          { file: 'src/zebra.js' },
          { file: 'src/alpha.js' },
          { file: 'src/beta.js' }
        ];

        const sorted = sortFilesByPath(files);

        expect(sorted.map(f => f.file)).toEqual([
          'src/alpha.js',
          'src/beta.js',
          'src/zebra.js'
        ]);
      });
    });

    describe('the specific bug case - directory-then-filename vs simple localeCompare', () => {
      it('should place public/local.html BEFORE public/js/components/AIPanel.js', () => {
        // This is the key test case that would fail with simple path.localeCompare
        // Simple localeCompare: 'public/js/...' < 'public/local.html' (j < l)
        // Correct behavior: 'public/' < 'public/js/', so local.html comes first
        const files = [
          { file: 'public/js/components/AIPanel.js' },
          { file: 'public/local.html' }
        ];

        const sorted = sortFilesByPath(files);

        expect(sorted.map(f => f.file)).toEqual([
          'public/local.html',
          'public/js/components/AIPanel.js'
        ]);
      });

      it('should handle the full original bug scenario with all affected files', () => {
        // These are actual files from the git status that showed the bug
        const files = [
          { file: 'public/js/components/AIPanel.js' },
          { file: 'public/js/components/ReviewModal.js' },
          { file: 'public/js/local.js' },
          { file: 'public/js/pr.js' },
          { file: 'public/local.html' },
          { file: 'public/pr.html' }
        ];

        const sorted = sortFilesByPath(files);

        // Files in public/ directory should come before files in public/js/
        // Within public/, sort alphabetically: local.html, pr.html
        // Within public/js/, sort alphabetically: local.js, pr.js
        // Within public/js/components/, sort alphabetically: AIPanel.js, ReviewModal.js
        expect(sorted.map(f => f.file)).toEqual([
          'public/local.html',
          'public/pr.html',
          'public/js/local.js',
          'public/js/pr.js',
          'public/js/components/AIPanel.js',
          'public/js/components/ReviewModal.js'
        ]);
      });

      it('should demonstrate difference from naive localeCompare on full path', () => {
        // This test documents what the BUG would have produced
        // With naive fullPath.localeCompare(), 'public/js' < 'public/local' because 'j' < 'l'
        const files = [
          { file: 'public/local.html' },
          { file: 'public/js/file.js' }
        ];

        // Naive sorting would be wrong:
        // const naiveSorted = [...files].sort((a, b) => a.file.localeCompare(b.file));
        // naiveSorted would be: ['public/js/file.js', 'public/local.html'] - WRONG!

        const sorted = sortFilesByPath(files);

        // Correct sorting: public/ files before public/js/ files
        expect(sorted.map(f => f.file)).toEqual([
          'public/local.html',
          'public/js/file.js'
        ]);
      });
    });

    describe('edge cases', () => {
      it('should return empty array for empty input', () => {
        expect(sortFilesByPath([])).toEqual([]);
      });

      it('should return empty array for non-array input', () => {
        expect(sortFilesByPath(null)).toEqual([]);
        expect(sortFilesByPath(undefined)).toEqual([]);
        expect(sortFilesByPath('string')).toEqual([]);
        expect(sortFilesByPath(123)).toEqual([]);
        expect(sortFilesByPath({})).toEqual([]);
      });

      it('should handle single file', () => {
        const files = [{ file: 'src/main.js' }];
        const sorted = sortFilesByPath(files);
        expect(sorted).toEqual([{ file: 'src/main.js' }]);
      });

      it('should handle files in root directory (no slashes)', () => {
        const files = [
          { file: 'README.md' },
          { file: 'package.json' },
          { file: '.gitignore' }
        ];

        const sorted = sortFilesByPath(files);

        // Root files should be sorted alphabetically
        // '.' directory is used for root files
        expect(sorted.map(f => f.file)).toEqual([
          '.gitignore',
          'package.json',
          'README.md'
        ]);
      });

      it('should place root files before subdirectory files', () => {
        const files = [
          { file: 'src/main.js' },
          { file: 'README.md' }
        ];

        const sorted = sortFilesByPath(files);

        // '.' (root) comes before 'src' alphabetically
        expect(sorted.map(f => f.file)).toEqual([
          'README.md',
          'src/main.js'
        ]);
      });

      it('should handle files with empty file property', () => {
        const files = [
          { file: 'src/main.js' },
          { file: '' },
          { file: 'README.md' }
        ];

        const sorted = sortFilesByPath(files);

        // Empty string has directory '.' and filename ''
        expect(sorted).toHaveLength(3);
        // Should not throw and should include all items
      });

      it('should handle files with missing file property', () => {
        const files = [
          { file: 'src/main.js' },
          { notFile: 'something' },
          { file: 'README.md' }
        ];

        const sorted = sortFilesByPath(files);

        // Missing file property treated as empty string
        expect(sorted).toHaveLength(3);
      });
    });

    describe('multiple directory depths', () => {
      it('should sort files across various directory depths correctly', () => {
        const files = [
          { file: 'src/components/ui/Button.js' },
          { file: 'src/components/Header.js' },
          { file: 'src/index.js' },
          { file: 'tests/unit/Button.test.js' },
          { file: 'package.json' }
        ];

        const sorted = sortFilesByPath(files);

        expect(sorted.map(f => f.file)).toEqual([
          'package.json',                     // root (.)
          'src/index.js',                     // src/
          'src/components/Header.js',         // src/components/
          'src/components/ui/Button.js',      // src/components/ui/
          'tests/unit/Button.test.js'         // tests/unit/
        ]);
      });

      it('should handle deeply nested directories', () => {
        const files = [
          { file: 'a/b/c/d/e/deep.js' },
          { file: 'a/b/shallow.js' },
          { file: 'a/top.js' }
        ];

        const sorted = sortFilesByPath(files);

        expect(sorted.map(f => f.file)).toEqual([
          'a/top.js',
          'a/b/shallow.js',
          'a/b/c/d/e/deep.js'
        ]);
      });
    });

    describe('preserves original array', () => {
      it('should not mutate the original array', () => {
        const original = [
          { file: 'b.js' },
          { file: 'a.js' }
        ];
        const originalCopy = [...original];

        sortFilesByPath(original);

        expect(original).toEqual(originalCopy);
      });

      it('should return a new array instance', () => {
        const original = [{ file: 'a.js' }];
        const sorted = sortFilesByPath(original);

        expect(sorted).not.toBe(original);
      });
    });

    describe('matches file navigator order', () => {
      it('should list files in navigator tree order', () => {
        // The file navigator renders a directory tree listing each directory's
        // files before its subdirectories
        const files = [
          { file: 'public/css/pr.css' },
          { file: 'public/js/components/AIPanel.js' },
          { file: 'public/js/components/ReviewModal.js' },
          { file: 'public/js/local.js' },
          { file: 'public/js/pr.js' },
          { file: 'public/local.html' },
          { file: 'public/pr.html' },
          { file: 'src/routes/analysis.js' },
          { file: 'src/routes/local.js' }
        ];

        const sorted = sortFilesByPath(files);

        // Expected order by directory groups:
        // 1. public/css/ -> pr.css
        // 2. public/js/ -> local.js, pr.js
        // 3. public/js/components/ -> AIPanel.js, ReviewModal.js
        // 4. public/ -> local.html, pr.html
        // 5. src/routes/ -> analysis.js, local.js

        // Wait - 'public/' comes before 'public/css/' alphabetically
        // Let me reconsider: directory comparison
        // 'public' vs 'public/css' - 'public' < 'public/css' (shorter)
        // 'public' vs 'public/js' - 'public' < 'public/js'
        // So public/ files should come first!

        expect(sorted.map(f => f.file)).toEqual([
          'public/local.html',
          'public/pr.html',
          'public/css/pr.css',
          'public/js/local.js',
          'public/js/pr.js',
          'public/js/components/AIPanel.js',
          'public/js/components/ReviewModal.js',
          'src/routes/analysis.js',
          'src/routes/local.js'
        ]);
      });
    });
  });

  describe('buildDirectoryTree', () => {
    // Flatten a tree into indented "label" lines to make expectations readable
    const outline = (node, depth = 0, getName = f => f.split('/').pop()) => {
      const pad = '  '.repeat(depth);
      return [
        ...node.files.map(f => `${pad}${getName(f)}`),
        ...node.dirs.flatMap(d => [`${pad}${d.name}/`, ...outline(d, depth + 1, getName)])
      ];
    };
    const tree = paths => buildDirectoryTree(paths, p => p);

    // #647: the tree orders names that compare equal as compareFilePaths does.
    it('orders names that compare equal alphabetically by their code units, as compareFilePaths does', () => {
      const paths = ['v1/c.js', 'v01/b.js', 'v1/a.js', 'file1.js', 'file01.js'];
      const walk = (node) => [...node.files, ...node.dirs.flatMap(walk)];
      expect(walk(tree(paths))).toEqual(['file01.js', 'file1.js', 'v01/b.js', 'v1/a.js', 'v1/c.js']);
      expect(walk(tree(paths))).toEqual(paths.slice().sort(compareFilePaths));
      expect(tree(paths).dirs.map(d => d.name)).toEqual(['v01', 'v1']);
    });

    it('collapses a shared prefix and nests subdirectories', () => {
      const result = tree([
        'root/foo/bar/xyz/example.rb',
        'root/foo/bar/index.md',
        'root/foo/README.md'
      ]);

      expect(outline(result)).toEqual([
        'root/foo/',
        '  README.md',
        '  bar/',
        '    index.md',
        '    xyz/',
        '      example.rb'
      ]);
    });

    it('collapses single-child chains below a branching directory', () => {
      const result = tree([
        'packages/app/web/config.yml',
        'packages/app/web-rs/crates/api/src/a.rs',
        'packages/app/web-rs/crates/api/src/a/pins.rs',
        'packages/app/web-rs/crates/cli/b.txt'
      ]);

      expect(outline(result)).toEqual([
        'packages/app/',
        '  web/',
        '    config.yml',
        '  web-rs/crates/',
        '    api/src/',
        '      a.rs',
        '      a/',
        '        pins.rs',
        '    cli/',
        '      b.txt'
      ]);
    });

    it('keeps the full directory path on collapsed nodes', () => {
      const result = tree(['a/b/c/file.js', 'a/b/d.js']);
      const ab = result.dirs[0];
      expect(ab.name).toBe('a/b');
      expect(ab.path).toBe('a/b');
      expect(ab.dirs[0].name).toBe('c');
      expect(ab.dirs[0].path).toBe('a/b/c');
    });

    it('collapses a lone directory holding a single file', () => {
      expect(outline(tree(['src/js/utils/file-order.js']))).toEqual([
        'src/js/utils/',
        '  file-order.js'
      ]);
    });

    it('keeps root-level files on the root node, before directories', () => {
      const result = tree(['src/index.js', 'README.md', 'package.json']);
      expect(result.path).toBe('');
      expect(outline(result)).toEqual([
        'package.json',
        'README.md',
        'src/',
        '  index.js'
      ]);
    });

    it('sorts directories and files with numeric awareness', () => {
      expect(outline(tree(['v10/a.js', 'v2/a.js', 'x/file10.js', 'x/file2.js']))).toEqual([
        'v2/',
        '  a.js',
        'v10/',
        '  a.js',
        'x/',
        '  file2.js',
        '  file10.js'
      ]);
    });

    it('defaults to reading the `file` property', () => {
      const result = buildDirectoryTree([{ file: 'a/b.js' }, { file: 'c.js' }]);
      expect(result.files).toEqual([{ file: 'c.js' }]);
      expect(result.dirs[0].files).toEqual([{ file: 'a/b.js' }]);
    });

    it('returns an empty root for empty or invalid input', () => {
      for (const input of [[], null, undefined, 'nope']) {
        expect(buildDirectoryTree(input)).toEqual({ name: '', path: '', files: [], dirs: [] });
      }
    });

    it('orders merged folders like sortFilesByPath next to punctuated siblings', () => {
      // foo/bar, src/main and lib/core are merged into one row each. Their
      // siblings share a prefix followed by '-', '.' or '_', which sort before
      // '/', so comparing merged labels would put the siblings first.
      const paths = [
        'src/main/a.js',
        'src-tauri/b.rs',
        'foo.d/x',
        'foo/bar/y',
        'foo-x/b.js',
        'lib_utils/c.js',
        'lib/core/d.js'
      ];
      const flatten = node => [...node.files, ...node.dirs.flatMap(flatten)];
      const result = tree(paths);

      expect(result.dirs.map(d => d.name)).toEqual([
        'foo/bar', 'foo-x', 'foo.d', 'lib/core', 'lib_utils', 'src/main', 'src-tauri'
      ]);
      expect(flatten(result)).toEqual(sortFilesByPath(paths.map(file => ({ file }))).map(f => f.file));
    });

    it('produces the same order as sortFilesByPath', () => {
      const paths = [
        'public/js/pr.js',
        'a-c/x.js',
        'a/b/y.js',
        'README.md',
        'public/css/pr.css',
        'public/local.html',
        'a/z.js',
        'public/js/components/AIPanel.js'
      ];
      const flatten = node => [...node.files, ...node.dirs.flatMap(flatten)];

      expect(flatten(tree(paths))).toEqual(sortFilesByPath(paths.map(file => ({ file }))).map(f => f.file));
    });
  });

  describe('createFileOrderMap', () => {
    describe('basic functionality', () => {
      it('should create a map with correct indices', () => {
        const files = [
          { file: 'src/a.js' },
          { file: 'src/b.js' },
          { file: 'src/c.js' }
        ];

        const orderMap = createFileOrderMap(files);

        expect(orderMap.get('src/a.js')).toBe(0);
        expect(orderMap.get('src/b.js')).toBe(1);
        expect(orderMap.get('src/c.js')).toBe(2);
      });

      it('should return a Map instance', () => {
        const files = [{ file: 'test.js' }];
        const orderMap = createFileOrderMap(files);

        expect(orderMap).toBeInstanceOf(Map);
      });

      it('should have size equal to number of files', () => {
        const files = [
          { file: 'a.js' },
          { file: 'b.js' },
          { file: 'c.js' }
        ];

        const orderMap = createFileOrderMap(files);

        expect(orderMap.size).toBe(3);
      });
    });

    describe('indices match sorted order', () => {
      it('should create indices that match the sorted order from sortFilesByPath', () => {
        const files = [
          { file: 'public/js/main.js' },
          { file: 'public/index.html' },
          { file: 'src/app.js' }
        ];

        const sorted = sortFilesByPath(files);
        const orderMap = createFileOrderMap(sorted);

        // Verify the map indices match the sorted array positions
        sorted.forEach((file, index) => {
          expect(orderMap.get(file.file)).toBe(index);
        });
      });
    });

    describe('edge cases', () => {
      it('should return empty map for empty array', () => {
        const orderMap = createFileOrderMap([]);
        expect(orderMap.size).toBe(0);
      });

      it('should return empty map for non-array input', () => {
        expect(createFileOrderMap(null).size).toBe(0);
        expect(createFileOrderMap(undefined).size).toBe(0);
        expect(createFileOrderMap('string').size).toBe(0);
        expect(createFileOrderMap(123).size).toBe(0);
        expect(createFileOrderMap({}).size).toBe(0);
      });

      it('should handle files with string paths directly (not objects)', () => {
        const files = ['src/a.js', 'src/b.js'];

        const orderMap = createFileOrderMap(files);

        expect(orderMap.get('src/a.js')).toBe(0);
        expect(orderMap.get('src/b.js')).toBe(1);
      });

      it('should handle mixed object and string inputs', () => {
        const files = [
          { file: 'src/a.js' },
          'src/b.js'
        ];

        const orderMap = createFileOrderMap(files);

        expect(orderMap.get('src/a.js')).toBe(0);
        expect(orderMap.get('src/b.js')).toBe(1);
      });

      it('should handle files with missing file property', () => {
        const files = [
          { file: 'src/a.js' },
          { notFile: 'something' }
        ];

        const orderMap = createFileOrderMap(files);

        expect(orderMap.get('src/a.js')).toBe(0);
        // When file.file is undefined/falsy, implementation uses file.file || file
        // which returns the whole object as the key
        expect(orderMap.size).toBe(2);
      });
    });

    describe('lookup performance', () => {
      it('should allow O(1) lookup of file order', () => {
        // Create a reasonably sized file list
        const files = [];
        for (let i = 0; i < 100; i++) {
          files.push({ file: `src/file${i}.js` });
        }

        const orderMap = createFileOrderMap(files);

        // Map.get should be O(1)
        expect(orderMap.get('src/file50.js')).toBe(50);
        expect(orderMap.get('src/file99.js')).toBe(99);
        expect(orderMap.get('src/file0.js')).toBe(0);
      });
    });
  });

  describe('integration: sortFilesByPath + createFileOrderMap', () => {
    it('should work together to provide consistent file ordering', () => {
      const unsortedFiles = [
        { file: 'public/js/main.js' },
        { file: 'README.md' },
        { file: 'public/index.html' },
        { file: 'src/utils/helper.js' },
        { file: 'src/app.js' }
      ];

      // Sort files first
      const sortedFiles = sortFilesByPath(unsortedFiles);

      // Create order map from sorted files
      const orderMap = createFileOrderMap(sortedFiles);

      // Verify we can use the map to sort items by the canonical file order
      const itemsToSort = [
        { path: 'src/app.js', data: 'app' },
        { path: 'README.md', data: 'readme' },
        { path: 'public/index.html', data: 'index' }
      ];

      const sortedItems = itemsToSort.sort((a, b) => {
        const orderA = orderMap.get(a.path) ?? Infinity;
        const orderB = orderMap.get(b.path) ?? Infinity;
        return orderA - orderB;
      });

      // Should match the order in sortedFiles
      const sortedPaths = sortedFiles.map(f => f.file);
      const itemPaths = sortedItems.map(i => i.path);

      // Filter sortedPaths to only include paths that are in itemPaths
      const expectedOrder = sortedPaths.filter(p => itemPaths.includes(p));
      expect(itemPaths).toEqual(expectedOrder);
    });
  });
});
