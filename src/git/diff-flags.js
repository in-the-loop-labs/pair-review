// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0

/**
 * Shared git diff flags used across all diff operations.
 *
 * Rationale for each flag:
 * - --no-color: Disable color output for consistent parsing (overrides color.diff / color.ui)
 * - --no-ext-diff: Disable external diff drivers (overrides diff.external)
 * - --src-prefix=a/ --dst-prefix=b/: Ensure consistent a/ b/ prefixes (overrides diff.noprefix / diff.mnemonicPrefix)
 * - --no-relative: Ensure paths are repo-root-relative (overrides diff.relative)
 * - --full-index: Persist full blob IDs so diff snapshots remain durable over time
 * - --unified=3: three lines of context, git's default and GitHub's
 *   (overrides diff.context). The rule: the constants carry it, and a caller
 *   that wants another width appends its own -U<n> AFTER them (Local mode's
 *   scoped diffs append --unified=25; git takes the last one). A caller that
 *   gives -U3 before them (the PR diffs) gets the same three lines.
 * - --inter-hunk-context=0: Hunks are never fused across unchanged lines
 *   (overrides diff.interHunkContext)
 * - --diff-algorithm=myers: git's default algorithm (overrides diff.algorithm,
 *   e.g. histogram or patience, which can place changes, and so hunks,
 *   elsewhere)
 * - --indent-heuristic: git's default slider placement (overrides
 *   diff.indentHeuristic=false, which can shift a hunk by a line)
 * - --find-renames: git's default rename detection, renames at 50%
 *   similarity and no copies (overrides diff.renames=false, under which a
 *   renamed file with a small edit is one all-added hunk, and
 *   diff.renames=copies/copy, under which a copied file is a copy, not an
 *   added file). GitHub detects renames, not copies.
 *
 * The last five are git's defaults, so for a user without those settings
 * every diff is byte-identical with or without them. They make the hunks the
 * same shape as GitHub's (git defaults, three lines of context where the
 * caller asks for -U3): src/utils/diff-annotator.js decides from these hunks
 * which lines GitHub can anchor a comment on, and GitHub rejects the whole
 * pending review when one comment's range is not inside one of ITS hunks
 * (#647). For Local mode they keep stored diff snapshots independent of the
 * machine's git config, like the other flags. Flags a caller appends after
 * these (e.g. local-review extraArgs, a provider's diff_args: `--no-renames`,
 * `-M90%`) still win: git takes the last one. No caller in src/ passes a
 * rename option or reads --name-status/--numstat output; the --stat and
 * --name-only callers count or list files, and under the pin a renamed file
 * is one entry (its new name), as with git's default config.
 *
 * Minimum git versions: --indent-heuristic needs git 2.11 (older git rejects
 * every diff call with "unknown option"), --diff-algorithm needs 1.8.2, and
 * --inter-hunk-context and --find-renames are older still. "Byte-identical
 * with default config" holds from git 2.14, where the indent heuristic became
 * the default (2.11 to 2.13 had it off, so there the pin changes the output
 * to 2.14's; rename detection has been git diff's default since 2.9).
 */

/**
 * String form for execSync / exec shell calls (e.g. `git diff ${GIT_DIFF_FLAGS} ...`).
 */
const GIT_DIFF_FLAGS = '--no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ --no-relative --full-index ' +
  '--unified=3 --inter-hunk-context=0 --diff-algorithm=myers --indent-heuristic --find-renames';

/**
 * Array form for simple-git .diff() calls (full diff output including file content).
 */
const GIT_DIFF_FLAGS_ARRAY = [
  '--no-color',
  '--no-ext-diff',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--no-relative',
  '--full-index',
  '--unified=3',
  '--inter-hunk-context=0',
  '--diff-algorithm=myers',
  '--indent-heuristic',
  '--find-renames'
];

/**
 * Git config that makes path-producing commands print names verbatim.
 *
 * With git's default core.quotePath=true, any path with a byte >= 0x80 is
 * C-quoted with octal escapes (`"caf\303\251.js"`) in diff headers,
 * --name-only, --numstat and ls-files output. Pinning it off keeps non-ASCII
 * names readable everywhere. `-c` must precede the subcommand, so exec calls
 * spell commands as `git ${GIT_PATH_CONFIG} diff ...`.
 *
 * Git still quotes paths containing control characters, `"` or `\` in diff
 * headers; src/utils/git-paths.js decodes those. Path LISTS are read with -z,
 * which is never quoted.
 */
const GIT_PATH_CONFIG = '-c core.quotePath=false';

/**
 * Array form of GIT_PATH_CONFIG for execFile / spawn argument lists.
 */
const GIT_PATH_CONFIG_ARRAY = ['-c', 'core.quotePath=false'];

/**
 * simple-git constructor options carrying the same config, for every
 * simple-git instance that runs diff: `simpleGit(dir, SIMPLE_GIT_PATH_OPTIONS)`.
 */
const SIMPLE_GIT_PATH_OPTIONS = Object.freeze({ config: ['core.quotePath=false'] });

module.exports = {
  GIT_DIFF_FLAGS,
  GIT_DIFF_FLAGS_ARRAY,
  GIT_PATH_CONFIG,
  GIT_PATH_CONFIG_ARRAY,
  SIMPLE_GIT_PATH_OPTIONS
};
