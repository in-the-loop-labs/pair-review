// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Timeout of each AI call of a single-model analysis: the call of each of the
 * three levels and the consolidation call.
 *
 * Set by the `level_timeout_ms` config key (also an in-app setting) or the
 * PAIR_REVIEW_LEVEL_TIMEOUT_MS environment variable. Between those two the
 * global-settings precedence applies, as the settings page shows it: an in-app
 * setting, then the environment variable, then the config files. A key that
 * configuration declares `final` takes only the config files' value.
 *
 * `applyConfigOverrides()` resolves the value once at startup, after the
 * in-app settings are folded into the config, so a change applies on the next
 * start. `analyzeAllLevels` reads it with `getLevelTimeoutMs()`, after a
 * timeout its caller passes and before the provider's default timeout.
 * Council voices and executable providers keep their own timeouts.
 */
const logger = require('../utils/logger');

const LEVEL_TIMEOUT_KEY = 'level_timeout_ms';
const LEVEL_TIMEOUT_ENV = 'PAIR_REVIEW_LEVEL_TIMEOUT_MS';

// A day. Node fires a delay above 2^31 - 1 ms (about 24.8 days) after 1 ms.
const MAX_LEVEL_TIMEOUT_MS = 24 * 60 * 60 * 1000;

let levelTimeoutMs = null;

function isValidMs(ms) {
  return Number.isInteger(ms) && ms > 0 && ms <= MAX_LEVEL_TIMEOUT_MS;
}

function warnIgnored(source, shown) {
  logger.warn(
    `${source}=${shown} is not a whole number of milliseconds from 0 to ${MAX_LEVEL_TIMEOUT_MS}, ignoring it`
  );
}

/**
 * Parse a PAIR_REVIEW_LEVEL_TIMEOUT_MS value, without a warning. Also the
 * registry entry's `parseEnv`, so the settings page shows the value used.
 * @param {string} raw - A non-empty value
 * @returns {number|null} The timeout in ms (0: the provider's own, as for the
 *   config key), or null when the value is not a whole number from 0 to
 *   MAX_LEVEL_TIMEOUT_MS in digits only
 */
function parseLevelTimeoutEnv(raw) {
  const ms = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  return ms === 0 || isValidMs(ms) ? ms : null;
}

/**
 * Read PAIR_REVIEW_LEVEL_TIMEOUT_MS.
 * @param {Object} [env=process.env]
 * @returns {number|null|undefined} The timeout in ms (0: the provider's own);
 *   null when the value is not a whole number from 0 to MAX_LEVEL_TIMEOUT_MS in
 *   digits only (with a warning); undefined when the variable is unset or empty.
 */
function levelTimeoutFromEnv(env = process.env) {
  const raw = env[LEVEL_TIMEOUT_ENV];
  if (raw === undefined || raw === '') return undefined;
  const ms = parseLevelTimeoutEnv(raw);
  if (ms !== null) return ms;
  warnIgnored(LEVEL_TIMEOUT_ENV, JSON.stringify(raw));
  return null;
}

/**
 * Parse a `level_timeout_ms` value from a config file, without a warning.
 * Also the registry entry's `parseFile`, so the settings page shows the value
 * used.
 * @param {*} value
 * @returns {number|null} The value (0: the provider's own timeout), or null
 *   when it is not a whole number (a JSON number, not a string) from 0 to
 *   MAX_LEVEL_TIMEOUT_MS
 */
function parseLevelTimeoutConfigValue(value) {
  return value === 0 || isValidMs(value) ? value : null;
}

/**
 * Read a `level_timeout_ms` config value.
 * @param {*} value
 * @param {string} source - Where the value came from, for the warning
 * @returns {number|null} The timeout in ms; null when unset, 0 (the default,
 *   meaning the provider's own timeout) or invalid (with a warning).
 */
function levelTimeoutFromConfigValue(value, source) {
  if (value === undefined || value === null) return null;
  const ms = parseLevelTimeoutConfigValue(value);
  if (ms !== null) return ms === 0 ? null : ms;
  warnIgnored(source, JSON.stringify(value));
  return null;
}

/**
 * Resolve the level timeout from the effective config and the environment.
 * @param {Object} config - Effective config (may carry `_globalOverrides` and
 *   `_finalKeys` from the global-settings overlay)
 * @param {Object} [env=process.env]
 * @returns {number|null} The timeout in ms, or null for the provider's default
 */
function resolveLevelTimeoutMs(config, env = process.env) {
  const cfg = config || {};
  const isFinal = Array.isArray(cfg._finalKeys) && cfg._finalKeys.includes(LEVEL_TIMEOUT_KEY);
  const overrides = cfg._globalOverrides || {};
  if (!isFinal && Object.prototype.hasOwnProperty.call(overrides, LEVEL_TIMEOUT_KEY)) {
    return levelTimeoutFromConfigValue(overrides[LEVEL_TIMEOUT_KEY], `in-app setting ${LEVEL_TIMEOUT_KEY}`);
  }
  if (!isFinal) {
    // 0 asks for the provider's own timeout; an invalid value is ignored
    // (with a warning) as if unset.
    const fromEnv = levelTimeoutFromEnv(env);
    if (fromEnv != null) return fromEnv === 0 ? null : fromEnv;
  }
  return levelTimeoutFromConfigValue(cfg[LEVEL_TIMEOUT_KEY], `config ${LEVEL_TIMEOUT_KEY}`);
}

/**
 * Resolve and keep the level timeout for this process. Called by
 * applyConfigOverrides().
 * @param {Object} config - Effective config
 * @param {Object} [env=process.env]
 * @returns {number|null}
 */
function applyLevelTimeoutConfig(config, env = process.env) {
  levelTimeoutMs = resolveLevelTimeoutMs(config, env);
  if (levelTimeoutMs !== null) {
    logger.debug(`Level timeout: ${levelTimeoutMs}ms for each call of a single-model analysis`);
  }
  return levelTimeoutMs;
}

/**
 * @returns {number|null} The level timeout in ms, or null for the provider's default
 */
function getLevelTimeoutMs() {
  return levelTimeoutMs;
}

module.exports = {
  LEVEL_TIMEOUT_KEY,
  LEVEL_TIMEOUT_ENV,
  MAX_LEVEL_TIMEOUT_MS,
  parseLevelTimeoutEnv,
  parseLevelTimeoutConfigValue,
  levelTimeoutFromEnv,
  resolveLevelTimeoutMs,
  applyLevelTimeoutConfig,
  getLevelTimeoutMs
};
