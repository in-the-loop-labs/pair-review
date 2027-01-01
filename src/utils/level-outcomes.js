// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0

/**
 * Whether a level or a council reviewer of a run failed, so that a run without
 * findings is not a clean review. A failed consolidation does not count: the
 * findings are all there, only not merged.
 *
 * @param {Object|null} levelOutcomes - A run's parsed `level_outcomes`. A
 *   council records `reviewers: 'failed'` when a reviewer, or a level of one,
 *   failed.
 * @returns {boolean}
 */
function isIncomplete(levelOutcomes) {
  const { level1, level2, level3, reviewers } = levelOutcomes || {};
  return [level1, level2, level3, reviewers].includes('failed');
}

module.exports = { isIncomplete };
