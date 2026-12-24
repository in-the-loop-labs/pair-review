// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Council config normalization and validation, for the routes and the CLI.
 */

const { getProviderClass } = require('../ai/provider');

const COUNCIL_TYPES = ['council', 'advanced'];

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value !== '';

/** @returns {string|null} What is wrong with a reviewer, `path` naming it */
function validateVoice(voice, path) {
  if (!isObject(voice)) return `${path} must be an object`;
  if (!isText(voice.provider)) return `${path}.provider is required`;
  if (!isText(voice.model)) return `${path}.model is required`;
  return null;
}

/** @returns {string|null} What is wrong with the optional consolidation under `key` */
function validateConsolidation(config, key) {
  const voice = config[key];
  if (!voice || (isText(voice.provider) && isText(voice.model))) return null;
  return `${key}.provider and ${key}.model are required when ${key} is specified`;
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

/**
 * Validate a council config object
 * @param {Object} config - Council configuration
 * @param {string} [type] - The council type ('council' or 'advanced'), provided as a sibling field from req.body
 * @returns {string|null} Error message or null if valid
 */
function validateCouncilConfig(config, type) {
  if (!isObject(config)) {
    return 'config must be an object';
  }

  // Dispatch based on explicit type parameter (from req.body.type, not config.type)
  if (type === 'council') {
    return validateCouncilFormat(config);
  }

  // Legacy configs (no type) and type === 'advanced' use level-centric format
  return validateAdvancedFormat(config);
}

/**
 * Validate the voice-centric council format (type: 'council')
 * @param {Object} config
 * @returns {string|null} Error message or null if valid
 */
function validateCouncilFormat(config) {
  if (!isObject(config.levels)) {
    return 'config.levels is required and must be an object';
  }

  // Validate voices array
  if (!Array.isArray(config.voices) || config.voices.length === 0) {
    return 'config.voices must be a non-empty array';
  }

  for (const [i, voice] of config.voices.entries()) {
    const error = validateVoice(voice, `voices[${i}]`);
    if (error) return error;
  }

  for (const [levelKey, level] of Object.entries(config.levels)) {
    // Not only booleans: an analysis also reads { enabled } objects here.
    if (typeof level !== 'boolean' && !isObject(level)) {
      return `levels.${levelKey} must be true or false`;
    }
  }

  // Skip level requirement when all voices are executable providers
  const allExecutable = config.voices.every(v => {
    const ProviderClass = getProviderClass(v.provider);
    return ProviderClass?.isExecutable;
  });

  if (!allExecutable) {
    const validLevels = ['1', '2', '3'];
    const hasEnabled = Object.entries(config.levels).some(([key, val]) =>
      validLevels.includes(key) && val === true
    );
    if (!hasEnabled) {
      return 'At least one level (1, 2, or 3) must be enabled for non-executable providers';
    }
  }

  // Validate consolidation (optional)
  return validateConsolidation(config, 'consolidation');
}

/**
 * Validate the level-centric advanced format (type: 'advanced' or legacy no-type)
 * @param {Object} config
 * @returns {string|null} Error message or null if valid
 */
function validateAdvancedFormat(config) {
  // Validate levels
  if (!isObject(config.levels)) {
    return 'config.levels is required and must be an object';
  }

  const validLevels = ['1', '2', '3'];
  for (const [levelKey, level] of Object.entries(config.levels)) {
    if (!validLevels.includes(levelKey)) {
      return `Invalid level key: "${levelKey}". Valid keys: ${validLevels.join(', ')}`;
    }

    if (!isObject(level)) {
      return `levels.${levelKey} must be an object`;
    }

    if (typeof level.enabled !== 'boolean') {
      return `levels.${levelKey}.enabled must be a boolean`;
    }

    if (level.enabled) {
      if (!Array.isArray(level.voices) || level.voices.length === 0) {
        return `levels.${levelKey}.voices must be a non-empty array when enabled`;
      }

      for (const [i, voice] of level.voices.entries()) {
        const error = validateVoice(voice, `levels.${levelKey}.voices[${i}]`);
        if (error) return error;
      }
    } else if (level.voices) {
      // Not run, so reviewers may be unfinished, but the editor shows them.
      if (!Array.isArray(level.voices)) {
        return `levels.${levelKey}.voices must be an array`;
      }
      const broken = level.voices.findIndex(voice => !isObject(voice));
      if (broken !== -1) {
        return `levels.${levelKey}.voices[${broken}] must be an object`;
      }
    }
  }

  // Ensure at least one level is enabled with voices
  const hasEnabledLevel = Object.values(config.levels).some(l => l.enabled);
  if (!hasEnabledLevel) {
    return 'At least one level must be enabled';
  }

  // Optional: defaults are applied at runtime. 'orchestration' is its older key.
  return validateConsolidation(config, 'consolidation') || validateConsolidation(config, 'orchestration');
}

/**
 * The type to run a stored council as. A request may override it, but not for a
 * council file: the file may have changed type since the page or CLI read it.
 */
function resolveCouncilType(council, requestedType) {
  return (council.source !== 'file' && requestedType) || council.type || 'advanced';
}

module.exports = { COUNCIL_TYPES, normalizeCouncilConfig, resolveCouncilType, validateCouncilConfig };
