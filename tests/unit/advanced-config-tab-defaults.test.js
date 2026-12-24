// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for the council tabs' default config and saved model ids.
 *
 * AdvancedConfigTab._defaultConfig() must seed one reviewer voice per enabled
 * level: an empty voices array produces a council the server rejects ("voices
 * must be a non-empty array when enabled").
 */
import { describe, it, expect } from 'vitest';

const { AdvancedConfigTab } = require('../../public/js/components/AdvancedConfigTab.js');
const { VoiceCentricConfigTab } = require('../../public/js/components/VoiceCentricConfigTab.js');

describe('AdvancedConfigTab._defaultConfig', () => {
  function makeCtx(overrides = {}) {
    return {
      _defaultProvider: 'antigravity',
      _defaultModel: 'gemini-3.8-flash-medium',
      _getProviderDefaultTimeout: () => 123456,
      ...overrides
    };
  }

  it('seeds exactly one voice per enabled level using the default provider/model', () => {
    const ctx = makeCtx();
    const config = AdvancedConfigTab.prototype._defaultConfig.call(ctx);

    for (const level of ['1', '2', '3']) {
      expect(config.levels[level].enabled).toBe(true);
      expect(config.levels[level].voices).toHaveLength(1);
      expect(config.levels[level].voices[0]).toEqual({
        provider: 'antigravity',
        model: 'gemini-3.8-flash-medium',
        tier: 'balanced',
        timeout: 123456
      });
    }
  });

  it('produces a consolidation entry matching the default provider/model', () => {
    const ctx = makeCtx();
    const config = AdvancedConfigTab.prototype._defaultConfig.call(ctx);
    expect(config.consolidation).toEqual({
      provider: 'antigravity',
      model: 'gemini-3.8-flash-medium',
      tier: 'balanced',
      timeout: 123456
    });
  });

  it('uses distinct voice objects per level (no shared reference)', () => {
    const ctx = makeCtx();
    const config = AdvancedConfigTab.prototype._defaultConfig.call(ctx);
    expect(config.levels['1'].voices[0]).not.toBe(config.levels['2'].voices[0]);

    // Mutating one level's voice must not bleed into another.
    config.levels['1'].voices[0].model = 'mutated';
    expect(config.levels['2'].voices[0].model).toBe('gemini-3.8-flash-medium');
  });

  it('falls back to claude/sonnet when no default provider/model is set', () => {
    const ctx = makeCtx({ _defaultProvider: undefined, _defaultModel: undefined });
    const config = AdvancedConfigTab.prototype._defaultConfig.call(ctx);
    expect(config.levels['1'].voices[0].provider).toBe('claude');
    expect(config.levels['1'].voices[0].model).toBe('sonnet');
    expect(config.consolidation.provider).toBe('claude');
    expect(config.consolidation.model).toBe('sonnet');
  });
});

describe.each([
  ['AdvancedConfigTab', AdvancedConfigTab],
  ['VoiceCentricConfigTab', VoiceCentricConfigTab]
])('%s._savedModelId', (_name, TabClass) => {
  // A saved council may name an alias (gpt-6-astra-high, kept as an alias of
  // gpt-6.2-astra-high); the dropdown lists only canonical ids, so setting the
  // alias would leave the field blank and drop the voice.
  const ctx = {
    providers: {
      codex: { models: [{ id: 'gpt-6.2-astra-high', aliases: ['gpt-6-astra-high'] }, { id: 'gpt-6.3-astra-high' }] }
    }
  };
  const select = { value: 'codex' };

  it('resolves a saved alias to its canonical model', () => {
    expect(TabClass.prototype._savedModelId.call(ctx, select, 'gpt-6-astra-high')).toBe('gpt-6.2-astra-high');
  });

  it('keeps a canonical id, and passes an unknown id through', () => {
    expect(TabClass.prototype._savedModelId.call(ctx, select, 'gpt-6.3-astra-high')).toBe('gpt-6.3-astra-high');
    expect(TabClass.prototype._savedModelId.call(ctx, select, 'custom')).toBe('custom');
    expect(TabClass.prototype._savedModelId.call(ctx, { value: 'gone' }, 'gpt-6-astra-high')).toBe('gpt-6-astra-high');
  });
});
