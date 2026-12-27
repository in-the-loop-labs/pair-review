// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * The council document: a council as a file, `<name-slug>.council.json`.
 *
 *   {
 *     "pair_review_council": 1,        // format version
 *     "name": "Dream Team",
 *     "type": "council",               // or "advanced"
 *     "config": { ... }                // as stored in the database
 *   }
 *
 * The server requires this file too, so nothing here may touch the DOM.
 */
(function () {
  const COUNCIL_DOCUMENT_VERSION = 1;

  const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

  /**
   * Fold case and accent encoding, so equal-looking names compare equal.
   * @param {string} s - Input string
   * @returns {string} Lowercase, NFC-normalized string
   */
  function foldName(s) {
    return String(s || '').normalize('NFC').toLowerCase();
  }

  /**
   * Normalize a string for fuzzy name matching: its words (letters, marks and
   * digits of any script), lowercase and joined with dashes. Emoji are not words,
   * nor are the invisible variation selectors and keycap marks they carry. A name
   * without any words gives '', which callers must not treat as a match.
   * @param {string} s - Input string
   * @returns {string} Normalized slug-like string
   */
  function slugifyCouncilName(s) {
    const words = foldName(s)
      .replace(/[\p{Variation_Selector}\p{Me}]/gu, '')
      .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu);
    return words ? words.join('-') : '';
  }

  /**
   * @param {{name: string, type: string, config: Object}} council
   * @returns {Object} The council document
   */
  function buildCouncilDocument({ name, type, config }) {
    return { pair_review_council: COUNCIL_DOCUMENT_VERSION, name: name.trim(), type, config };
  }

  /**
   * The file name of a council. Its first part is the name's slug, which works as
   * a `--council` handle, unless the name has no words or its slug is a device
   * name that Windows reserves. Slugs over 60 characters are cut, because file
   * names may have 255 bytes; what is left is only a fragment of the handle.
   */
  function councilFilename(name) {
    let stem = [...slugifyCouncilName(name)].slice(0, 60).join('') || 'council';
    if (/^(con|prn|aux|nul|(com|lpt)[0-9¹²³])$/.test(stem)) stem += '-council';
    return `${stem}.council.json`;
  }

  /**
   * Normalize a council config to match the expected shape for its type.
   *
   * When type is 'council' (voice-centric) but the config is in the levels-based
   * (advanced) format — e.g. from a previously saved council or a migration — this
   * extracts the voices and converts the levels to booleans so it passes validation.
   *
   * When type is anything else, or the config already matches, returns the config
   * as-is.
   *
   * @param {Object} config - Council configuration
   * @param {string} [type] - The council type ('council' or 'advanced')
   * @returns {Object} Normalized config (may be the original object if no changes needed)
   */
  function normalizeCouncilConfig(config, type) {
    if (!config || typeof config !== 'object' || type !== 'council') {
      return config;
    }

    // If it already has a voices array, it's already in voice-centric format
    if (Array.isArray(config.voices) && config.voices.length > 0) {
      return config;
    }

    // Check if levels are in the advanced format (objects with enabled/voices)
    if (!isObject(config.levels)) {
      return config;
    }

    const hasAdvancedLevels = Object.values(config.levels).some(
      val => typeof val === 'object' && val !== null && 'enabled' in val
    );

    if (!hasAdvancedLevels) {
      return config;
    }

    // Convert from advanced (levels-based) to voice-centric format
    const normalizedVoices = [];
    const seenVoices = new Set();
    const normalizedLevels = {};

    for (const [key, levelConfig] of Object.entries(config.levels)) {
      if (isObject(levelConfig)) {
        normalizedLevels[key] = levelConfig.enabled !== false;
        if (levelConfig.enabled !== false && Array.isArray(levelConfig.voices)) {
          for (const v of levelConfig.voices) {
            const voiceSig = JSON.stringify(v, v && Object.keys(v).sort());
            if (!seenVoices.has(voiceSig)) {
              seenVoices.add(voiceSig);
              normalizedVoices.push(v);
            }
          }
        }
      } else {
        // Already boolean, or broken: left for the validator to refuse
        normalizedLevels[key] = levelConfig;
      }
    }

    // Destructure out orchestration so it does not leak into the normalized output
    const { orchestration, ...rest } = config;
    return {
      ...rest,
      voices: normalizedVoices,
      levels: normalizedLevels,
      consolidation: config.consolidation || orchestration || undefined
    };
  }

  const CouncilDocument = {
    COUNCIL_DOCUMENT_VERSION, foldName, slugifyCouncilName, buildCouncilDocument, councilFilename, normalizeCouncilConfig
  };

  if (typeof window !== 'undefined') {
    window.CouncilDocument = CouncilDocument;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CouncilDocument;
  }
})();
