// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Tests of the level timeout (level_timeout_ms / PAIR_REVIEW_LEVEL_TIMEOUT_MS):
 * its parsing, its precedence (the same as the settings page's attribution),
 * and the timeout analyzeAllLevels gives each level and the consolidation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const Analyzer = require('../../src/ai/analyzer');
const { registerProvider, applyConfigOverrides } = require('../../src/ai/provider');
const {
  MAX_LEVEL_TIMEOUT_MS,
  levelTimeoutFromEnv,
  resolveLevelTimeoutMs,
  applyLevelTimeoutConfig,
  getLevelTimeoutMs
} = require('../../src/ai/level-timeout');
const { GlobalSettingsService } = require('../../src/settings/global-settings-service');
const { GlobalSettingsRepository } = require('../../src/database');
const { getEntry, validateValue } = require('../../src/settings/registry');
const { DEFAULT_CONFIG } = require('../../src/config');
const { createTestDatabase, closeTestDatabase } = require('../utils/schema');
const logger = require('../../src/utils/logger');

const ENV = 'PAIR_REVIEW_LEVEL_TIMEOUT_MS';

let warn;

beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  applyLevelTimeoutConfig({}, {});
});

describe('levelTimeoutFromEnv', () => {
  it('reads a whole number of milliseconds', () => {
    expect(levelTimeoutFromEnv({ [ENV]: '3600000' })).toBe(3600000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads 0, the provider\u2019s own timeout', () => {
    expect(levelTimeoutFromEnv({ [ENV]: '0' })).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads 1 ms and a day', () => {
    expect(MAX_LEVEL_TIMEOUT_MS).toBe(86400000);
    expect(levelTimeoutFromEnv({ [ENV]: '1' })).toBe(1);
    expect(levelTimeoutFromEnv({ [ENV]: '86400000' })).toBe(86400000);
  });

  it('gives undefined, with no warning, when the variable is unset or empty', () => {
    expect(levelTimeoutFromEnv({})).toBeUndefined();
    expect(levelTimeoutFromEnv({ [ENV]: '' })).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  for (const value of ['-60000', '1.5', '0.99999999999999999', '1e6', ' 60000', '60m', 'abc', '86400001', '2147483648']) {
    it(`ignores "${value}" with a warning`, () => {
      expect(levelTimeoutFromEnv({ [ENV]: value })).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain(`${ENV}="${value}"`);
    });
  }
});

describe('resolveLevelTimeoutMs', () => {
  it('reads the config key', () => {
    expect(resolveLevelTimeoutMs({ level_timeout_ms: 1800000 }, {})).toBe(1800000);
  });

  it('gives null, with no warning, for the default 0 or no key', () => {
    expect(DEFAULT_CONFIG.level_timeout_ms).toBe(0);
    expect(resolveLevelTimeoutMs({ level_timeout_ms: 0 }, {})).toBeNull();
    expect(resolveLevelTimeoutMs({}, {})).toBeNull();
    expect(resolveLevelTimeoutMs(null, {})).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  for (const value of ['3600000', -1, 1.5, 86400001]) {
    it(`ignores the config value ${JSON.stringify(value)} with a warning`, () => {
      expect(resolveLevelTimeoutMs({ level_timeout_ms: value }, {})).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('level_timeout_ms');
    });
  }

  it('ranks the environment variable above the config files', () => {
    expect(resolveLevelTimeoutMs({ level_timeout_ms: 1800000 }, { [ENV]: '3600000' })).toBe(3600000);
  });

  it('gives null for an environment 0, over the config files', () => {
    expect(resolveLevelTimeoutMs({ level_timeout_ms: 1800000 }, { [ENV]: '0' })).toBeNull();
  });

  it('falls back to the config files when the environment variable is invalid', () => {
    expect(resolveLevelTimeoutMs({ level_timeout_ms: 1800000 }, { [ENV]: 'abc' })).toBe(1800000);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('ranks an in-app setting above the environment variable', () => {
    const config = { level_timeout_ms: 1200000, _globalOverrides: { level_timeout_ms: 1200000 } };
    expect(resolveLevelTimeoutMs(config, { [ENV]: '3600000' })).toBe(1200000);
  });

  it('gives null for an in-app 0, even with the environment variable set', () => {
    const config = { level_timeout_ms: 0, _globalOverrides: { level_timeout_ms: 0 } };
    expect(resolveLevelTimeoutMs(config, { [ENV]: '3600000' })).toBeNull();
  });

  it('takes only the config files\u2019 value for a final key', () => {
    const config = { level_timeout_ms: 1800000, _globalOverrides: {}, _finalKeys: ['level_timeout_ms'] };
    expect(resolveLevelTimeoutMs(config, { [ENV]: '3600000' })).toBe(1800000);
  });
});

describe('level_timeout_ms setting', () => {
  it('is an AI setting backed by the environment variable, applied on restart', () => {
    const entry = getEntry('level_timeout_ms');
    expect(entry).toMatchObject({ group: 'ai', type: 'integer', default: 0, envVar: ENV, restartRequired: true });
  });

  it('accepts 0 to a day for an in-app write', () => {
    const entry = getEntry('level_timeout_ms');
    expect(validateValue(entry, 0).valid).toBe(true);
    expect(validateValue(entry, MAX_LEVEL_TIMEOUT_MS).valid).toBe(true);
    expect(validateValue(entry, MAX_LEVEL_TIMEOUT_MS + 1).valid).toBe(false);
  });

  // The settings page and the analysis must agree on the value and its source.
  describe('agrees with the settings page', () => {
    let db;

    beforeEach(() => {
      db = createTestDatabase();
      vi.stubEnv(ENV, '');
    });

    afterEach(() => {
      closeTestDatabase(db);
    });

    function layers(cfg) {
      return [
        { name: 'default', data: {} },
        { name: 'managed', data: {} },
        { name: 'config', data: cfg },
        { name: 'config.local', data: {} },
        { name: 'project', data: {} },
        { name: 'project.local', data: {} }
      ];
    }

    function bothViews({ cfg = {}, cfgLocal = {}, app, env } = {}) {
      if (env !== undefined) vi.stubEnv(ENV, env);
      if (app !== undefined) new GlobalSettingsRepository(db).set('level_timeout_ms', app);
      const fileLayers = layers(cfg);
      fileLayers[3].data = cfgLocal;
      const svc = new GlobalSettingsService({
        db,
        // The files merge as loadConfig() merges them: the higher file wins.
        baseConfig: { ...DEFAULT_CONFIG, ...cfg, ...cfgLocal },
        layers: fileLayers
      });
      const shown = svc.resolve('level_timeout_ms');
      const used = resolveLevelTimeoutMs(svc.buildEffectiveConfig(), process.env);
      return { shown, used };
    }

    it('with nothing set', () => {
      const { shown, used } = bothViews();
      expect(shown).toEqual({ value: 0, source: 'default' });
      expect(used).toBeNull();
    });

    it('with the config file', () => {
      const { shown, used } = bothViews({ cfg: { level_timeout_ms: 1800000 } });
      expect(shown).toEqual({ value: 1800000, source: 'config' });
      expect(used).toBe(1800000);
    });

    it('with the environment variable over the config file', () => {
      const { shown, used } = bothViews({ cfg: { level_timeout_ms: 1800000 }, env: '3600000' });
      expect(shown).toEqual({ value: 3600000, source: 'env' });
      expect(used).toBe(3600000);
    });

    for (const env of ['1e6', '-1', '86400001', 'abc']) {
      it(`with a rejected environment value "${env}" over the config file`, () => {
        const { shown, used } = bothViews({ cfg: { level_timeout_ms: 1800000 }, env });
        expect(shown).toEqual({ value: 1800000, source: 'config' });
        expect(used).toBe(1800000);
      });
    }

    it('with an environment 0 over the config file', () => {
      const { shown, used } = bothViews({ cfg: { level_timeout_ms: 1800000 }, env: '0' });
      expect(shown).toEqual({ value: 0, source: 'env' });
      expect(used).toBeNull();
    });

    for (const value of ['3600000', -1, 86400001, null]) {
      it(`with a rejected config-file value ${JSON.stringify(value)}`, () => {
        const { shown, used } = bothViews({ cfg: { level_timeout_ms: value } });
        expect(shown).toEqual({ value: 0, source: 'default' });
        expect(used).toBeNull();
      });
    }

    it('with a rejected value in a higher config file over a valid lower one', () => {
      const { shown, used } = bothViews({ cfg: { level_timeout_ms: 1800000 }, cfgLocal: { level_timeout_ms: '3600000' } });
      expect(shown).toEqual({ value: 0, source: 'default' });
      expect(used).toBeNull();
    });

    it('with a rejected config-file value for a final key', () => {
      const { shown, used } = bothViews({ cfg: { level_timeout_ms: -1, final: ['level_timeout_ms'] }, env: '3600000' });
      expect(shown).toEqual({ value: 0, source: 'default' });
      expect(used).toBeNull();
    });

    it('sends the max to the page', () => {
      const svc = new GlobalSettingsService({ db, baseConfig: { ...DEFAULT_CONFIG }, layers: layers({}) });
      expect(svc.describe().find((d) => d.key === 'level_timeout_ms').max).toBe(MAX_LEVEL_TIMEOUT_MS);
      expect(svc.describe().find((d) => d.key === 'worktree_retention_days').max).toBeNull();
    });

    it('with a rejected environment value and nothing else set', () => {
      const { shown, used } = bothViews({ env: '1e6' });
      expect(shown).toEqual({ value: 0, source: 'default' });
      expect(used).toBeNull();
    });

    it('with an in-app setting over the environment variable', () => {
      const { shown, used } = bothViews({ cfg: { level_timeout_ms: 1800000 }, env: '3600000', app: 1200000 });
      expect(shown).toEqual({ value: 1200000, source: 'app' });
      expect(used).toBe(1200000);
    });

    it('with the key final in the config file', () => {
      const { shown, used } = bothViews({
        cfg: { level_timeout_ms: 1800000, final: ['level_timeout_ms'] }, env: '3600000', app: 1200000
      });
      expect(shown).toEqual({ value: 1800000, source: 'config' });
      expect(used).toBe(1800000);
    });
  });
});

describe('applyConfigOverrides', () => {
  it('resolves the level timeout', () => {
    vi.stubEnv(ENV, '');
    applyConfigOverrides({ level_timeout_ms: 1800000 });
    expect(getLevelTimeoutMs()).toBe(1800000);
    vi.stubEnv(ENV, '3600000');
    applyConfigOverrides({ level_timeout_ms: 1800000 });
    expect(getLevelTimeoutMs()).toBe(3600000);
  });
});

describe('analyzeAllLevels with a level timeout', () => {
  class FakeExecutableProvider {
    static isExecutable = true;
    static defaultTimeout = 120000;
  }
  registerProvider('level-timeout-executable', FakeExecutableProvider);

  function createWiredAnalyzer(provider) {
    const analyzer = new Analyzer({}, 'default', provider);
    analyzer.loadGeneratedFilePatterns = vi.fn().mockResolvedValue([]);
    analyzer.getChangedFilesList = vi.fn().mockResolvedValue(['src/a.js']);
    analyzer.storeSuggestions = vi.fn().mockResolvedValue(undefined);
    analyzer.validateAndFinalizeSuggestions = vi.fn().mockImplementation((s) => s || []);
    analyzer.analyzeLevel1Isolated = vi.fn().mockResolvedValue({ suggestions: [], summary: 'L1' });
    analyzer.analyzeLevel2Isolated = vi.fn().mockResolvedValue({ suggestions: [], summary: 'L2' });
    analyzer.analyzeLevel3Isolated = vi.fn().mockResolvedValue({ suggestions: [], summary: 'L3' });
    analyzer.orchestrateWithAI = vi.fn().mockResolvedValue({ suggestions: [], summary: 'done' });
    return analyzer;
  }

  async function timeoutsOfEachCall({ provider = 'pi', ...options } = {}) {
    const analyzer = createWiredAnalyzer(provider);
    await analyzer.analyzeAllLevels(
      1, '/nonexistent-worktree', { pr_number: 1, reviewType: 'pr', title: 'T' }, null, null, ['src/a.js'],
      { runId: 'run-level-timeout', skipRunCreation: true, ...options }
    );
    return [
      analyzer.analyzeLevel1Isolated.mock.calls[0][8].timeout,
      analyzer.analyzeLevel2Isolated.mock.calls[0][8].timeout,
      analyzer.analyzeLevel3Isolated.mock.calls[0][8].timeout,
      analyzer.orchestrateWithAI.mock.calls[0][4].timeout
    ];
  }

  it('gives each level and the consolidation the value', async () => {
    applyLevelTimeoutConfig({ level_timeout_ms: 3600000 }, {});
    expect(await timeoutsOfEachCall()).toEqual([3600000, 3600000, 3600000, 3600000]);
  });

  it("keeps the provider's timeout when none is set", async () => {
    applyLevelTimeoutConfig({}, {});
    expect(await timeoutsOfEachCall()).toEqual([900000, 900000, 900000, 900000]);
  });

  it("keeps the 10-minute default for a provider with no timeout of its own", async () => {
    applyLevelTimeoutConfig({}, {});
    expect(await timeoutsOfEachCall({ provider: 'claude' })).toEqual([600000, 600000, 600000, 600000]);
  });

  it("yields to the caller's timeout option (a council voice's)", async () => {
    applyLevelTimeoutConfig({ level_timeout_ms: 3600000 }, {});
    expect(await timeoutsOfEachCall({ timeout: 1000 })).toEqual([1000, 1000, 1000, 1000]);
  });

  it('leaves the timeout of an executable provider as it is', async () => {
    applyLevelTimeoutConfig({ level_timeout_ms: 3600000 }, {});
    expect(await timeoutsOfEachCall({ provider: 'level-timeout-executable' })).toEqual([120000, 120000, 120000, 120000]);
  });
});
