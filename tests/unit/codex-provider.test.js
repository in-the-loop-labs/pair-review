// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

/**
 * Unit tests for CodexProvider
 *
 * These tests focus on static methods, constructor behavior, and response parsing
 * without requiring actual CLI processes.
 */

// Mock logger to suppress output during tests
// Use actual implementation for state tracking, but mock output methods
// Note: Logger exports directly via CommonJS (module.exports = new AILogger()),
// so mock must export methods at top level, not under 'default'
vi.mock('../../src/utils/logger', () => {
  let streamDebugEnabled = false;
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    debug: vi.fn(),
    streamDebug: vi.fn(),
    section: vi.fn(),
    isStreamDebugEnabled: () => streamDebugEnabled,
    setStreamDebugEnabled: (enabled) => { streamDebugEnabled = enabled; }
  };
});

// Spy on child_process.spawn BEFORE the provider is required, so the provider's
// destructured `spawn` reference resolves to the spy. vi.mock does not intercept
// CJS requires of Node built-in modules in vitest (see executable-provider.test.js).
// Default behaviour delegates to the real spawn, so only tests that arm it with
// mockReturnValue get a fake child.
const childProcess = require('child_process');
const realSpawn = childProcess.spawn;
const mockSpawn = vi.fn((...args) => realSpawn(...args));
childProcess.spawn = mockSpawn;

// Import after mocks are set up
const CodexProvider = require('../../src/ai/codex-provider');
const { resolveDefaultModel } = require('../../src/ai/provider');

describe('CodexProvider', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset environment for each test
    delete process.env.PAIR_REVIEW_CODEX_CMD;
  });

  afterEach(() => {
    // Restore original environment
    process.env = { ...originalEnv };
  });

  describe('static methods', () => {
    it('should return correct provider name', () => {
      expect(CodexProvider.getProviderName()).toBe('Codex');
    });

    it('should return correct provider ID', () => {
      expect(CodexProvider.getProviderId()).toBe('codex');
    });

    it('should return gpt-5.6-sol-high as default model', () => {
      expect(CodexProvider.getDefaultModel()).toBe('gpt-5.6-sol-high');
      expect(resolveDefaultModel(CodexProvider.getModels())).toBe('gpt-5.6-sol-high');
    });

    it('should return array of models with expected structure', () => {
      const models = CodexProvider.getModels();
      expect(Array.isArray(models)).toBe(true);
      expect(models.length).toBe(20);

      // Check that we have the expected model IDs, ordered thorough → balanced → fast
      const modelIds = models.map(m => m.id);
      expect(modelIds).toEqual([
        'gpt-6.3-astra-high',
        'gpt-6.3-astra-xhigh',
        'gpt-6.2-sol-high',
        'gpt-6.2-sol-xhigh',
        'gpt-6.2-astra-high',
        'gpt-6.2-astra-xhigh',
        'gpt-6.1-sol-high',
        'gpt-6.1-sol-xhigh',
        'gpt-6-astra-high',
        'gpt-6-astra-xhigh',
        'gpt-6-sol-high',
        'gpt-6-sol-xhigh',
        'gpt-5.6-sol-high',
        'gpt-5.6-sol-xhigh',
        'gpt-5.6-terra-xhigh',
        'gpt-6.1-terra-xhigh',
        'gpt-5.6-luna-max',
        'gpt-6-luna-max',
        'gpt-5.6-luna-low',
        'gpt-6-luna-low'
      ]);
      // Bare GPT-6.3 / GPT-6.2 / GPT-6.1 / GPT-6 / GPT-5.6 (unspecified reasoning
      // effort) are not exposed as picker entries — users pick an explicit
      // reasoning variant instead.
      expect(modelIds).not.toContain('gpt-6.3-astra');
      expect(modelIds).not.toContain('gpt-6.2-sol');
      expect(modelIds).not.toContain('gpt-6.2-astra');
      expect(modelIds).not.toContain('gpt-6.1-sol');
      expect(modelIds).not.toContain('gpt-6.1-terra');
      expect(modelIds).not.toContain('gpt-6-astra');
      expect(modelIds).not.toContain('gpt-6-sol');
      expect(modelIds).not.toContain('gpt-6-luna');
      expect(modelIds).not.toContain('gpt-5.6-sol');
      expect(modelIds).not.toContain('gpt-5.6-terra');
      expect(modelIds).not.toContain('gpt-5.6-luna');

      // Retired by OpenAI (Aug 2026) — Codex rejects them with a 400. They must
      // be gone from the picker AND not aliased onto any surviving model, so a
      // saved council fails loudly instead of silently running another model.
      // gpt-5.4-mini followed on 2026-08-31 for ChatGPT sign-in (still valid for
      // API keys); OpenAI names gpt-6-luna as its replacement, but a different
      // model line at a different price is never an alias target.
      // gpt-5.5 followed on 2026-10-14 for ChatGPT sign-in (API keys unaffected);
      // its successor GPT-6.1 Sol is a different line and price, so no alias.
      for (const retired of ['gpt-5.4', 'gpt-5.4-high', 'gpt-5.4-xhigh', 'gpt-5.4-nano', 'gpt-5.3-codex', 'gpt-5.4-mini', 'gpt-5.5', 'gpt-5.5-high', 'gpt-5.5-xhigh']) {
        expect(modelIds, `${retired} should be removed`).not.toContain(retired);
        expect(models.some(m => m.aliases?.includes(retired)), `${retired} should not be aliased`).toBe(false);
      }

      // GPT-6.3 Astra (2026-12-11) leads the thorough tier as an explicit opt-in,
      // even though Codex CLI 0.177.3 makes it Codex's own default.
      expect(models.find(m => m.id === 'gpt-6.3-astra-high')).toMatchObject({
        cli_model: 'gpt-6.3-astra',
        extra_args: ['-c', 'model_reasoning_effort="high"'],
        name: 'GPT-6.3 Astra High',
        tier: 'thorough',
        tagline: 'Most Capable',
        badge: 'Most Capable',
        badgeClass: 'badge-power'
      });
      expect(models.find(m => m.id === 'gpt-6.3-astra-xhigh')).toMatchObject({
        cli_model: 'gpt-6.3-astra',
        extra_args: ['-c', 'model_reasoning_effort="xhigh"'],
        name: 'GPT-6.3 Astra XHigh',
        tier: 'thorough',
        tagline: 'Maximum Depth',
        badge: 'Extra High',
        badgeClass: 'badge-power'
      });
      for (const model of models.filter(m => m.cli_model === 'gpt-6.3-astra')) {
        expect(model.description, model.id).toContain('Requires GPT-6.3 Astra access and Codex CLI 0.177.3 or later');
        expect(model.description, model.id).toContain('Enterprise access depends on workspace administrator controls');
      }

      // GPT-6.2 Sol and Astra (2026-11-17) follow as explicit opt-ins; neither
      // is the default. GPT-6.2 Astra is now the previous generation frontier model.
      expect(models.find(m => m.id === 'gpt-6.2-sol-high')).toMatchObject({
        cli_model: 'gpt-6.2-sol',
        extra_args: ['-c', 'model_reasoning_effort="high"'],
        name: 'GPT-6.2 Sol High',
        tier: 'thorough',
        tagline: 'Latest Workhorse',
        badge: 'Newest',
        badgeClass: 'badge-power'
      });
      expect(models.find(m => m.id === 'gpt-6.2-sol-xhigh')).toMatchObject({
        cli_model: 'gpt-6.2-sol',
        extra_args: ['-c', 'model_reasoning_effort="xhigh"'],
        name: 'GPT-6.2 Sol XHigh',
        tier: 'thorough',
        tagline: 'Latest Workhorse Depth',
        badge: 'Extra High',
        badgeClass: 'badge-power'
      });
      expect(models.find(m => m.id === 'gpt-6.2-astra-high')).toMatchObject({
        cli_model: 'gpt-6.2-astra',
        extra_args: ['-c', 'model_reasoning_effort="high"'],
        name: 'GPT-6.2 Astra High',
        tier: 'thorough',
        tagline: 'Previous Gen',
        badge: 'Previous Gen',
        badgeClass: 'badge-power'
      });
      expect(models.find(m => m.id === 'gpt-6.2-astra-xhigh')).toMatchObject({
        cli_model: 'gpt-6.2-astra',
        extra_args: ['-c', 'model_reasoning_effort="xhigh"'],
        name: 'GPT-6.2 Astra XHigh',
        tier: 'thorough',
        tagline: 'Previous Gen Depth',
        badge: 'Extra High',
        badgeClass: 'badge-power'
      });
      for (const model of models.filter(m => /^gpt-6\.2-(sol|astra)$/.test(m.cli_model))) {
        const line = model.cli_model === 'gpt-6.2-sol' ? 'Sol' : 'Astra';
        expect(model.description, model.id).toContain(`Requires GPT-6.2 ${line} access and Codex CLI 0.170.0 or later`);
        expect(model.description, model.id).toContain('Enterprise and Edu administrators must enable it');
      }
      expect(models.find(m => m.id === 'gpt-6.2-astra-high').description).toContain('Previous generation frontier model');

      // GPT-6 Astra is two generations behind 6.3 Astra, so it is labeled older,
      // matching GPT-6 Sol; "Previous" is reserved for GPT-6.2 Astra.
      const astraHigh = models.find(m => m.id === 'gpt-6-astra-high');
      expect(astraHigh).toMatchObject({
        cli_model: 'gpt-6-astra',
        extra_args: ['-c', 'model_reasoning_effort="high"'],
        name: 'GPT-6 Astra High',
        tier: 'thorough',
        tagline: 'Older Gen',
        badge: 'Older Gen',
        badgeClass: 'badge-power'
      });
      expect(astraHigh.description).toContain('Older generation frontier model');
      expect(astraHigh.default).toBeUndefined();
      const astraXhigh = models.find(m => m.id === 'gpt-6-astra-xhigh');
      expect(astraXhigh).toMatchObject({
        cli_model: 'gpt-6-astra',
        extra_args: ['-c', 'model_reasoning_effort="xhigh"'],
        tier: 'thorough',
        tagline: 'Older Gen Depth',
        badge: 'Extra High'
      });

      // Two fast entries: GPT-5.6 Luna Low (the extraction model, see the
      // fast-tier test below) and GPT-6 Luna Low as a pickable opt-in
      expect(models.find(m => m.id === 'gpt-5.6-luna-low')).toMatchObject({
        cli_model: 'gpt-5.6-luna',
        extra_args: ['-c', 'model_reasoning_effort="low"'],
        name: 'GPT-5.6 Luna Low',
        tier: 'fast',
        tagline: 'Quick Scan',
        badge: 'Previous Gen',
        badgeClass: 'badge-speed'
      });
      expect(models.find(m => m.id === 'gpt-6-luna-low')).toMatchObject({
        cli_model: 'gpt-6-luna',
        extra_args: ['-c', 'model_reasoning_effort="low"'],
        name: 'GPT-6 Luna Low',
        tier: 'fast',
        badge: 'Fast',
        badgeClass: 'badge-speed'
      });
      expect(models.find(m => m.id === 'gpt-6-luna-low').tagline).toBe('Quick Scan');

      // GPT-6 Sol and Luna Max carry the current Codex descriptions
      // GPT-6 Sol is two generations behind 6.2 Sol, so it is labeled older,
      // matching GPT-5.6 Sol; "Previous" is reserved for GPT-6.1 Sol.
      expect(models.find(m => m.id === 'gpt-6-sol-high')).toMatchObject({
        name: 'GPT-6 Sol High',
        tagline: 'Older Workhorse',
        badge: 'Older Gen',
        badgeClass: 'badge-power'
      });
      expect(models.find(m => m.id === 'gpt-6-sol-xhigh')).toMatchObject({
        name: 'GPT-6 Sol XHigh',
        tagline: 'Older Workhorse Depth',
        badge: 'Extra High',
        badgeClass: 'badge-power'
      });
      expect(models.find(m => m.id === 'gpt-6-luna-max')).toMatchObject({
        name: 'GPT-6 Luna Max',
        tagline: 'Affordable Depth',
        badge: 'Affordable',
        badgeClass: 'badge-speed'
      });

      // GPT-5.6 Sol High stays the single recommended default during rollout.
      expect(models.filter(m => m.default)).toHaveLength(1);
      const defaultModel = models.find(m => m.default === true);
      expect(defaultModel).toMatchObject({
        id: 'gpt-5.6-sol-high',
        cli_model: 'gpt-5.6-sol',
        extra_args: ['-c', 'model_reasoning_effort="high"'],
        name: 'GPT-5.6 Sol High',
        tier: 'thorough',
        tagline: 'Older Workhorse',
        badge: 'Recommended',
        badgeClass: 'badge-recommended',
        default: true
      });
      expect(defaultModel.description).toContain('The default while GPT-6, GPT-6.1, GPT-6.2, and GPT-6.3 access rolls out');
      expect(models.find(m => m.id === 'gpt-6.1-sol-high')).toMatchObject({
        name: 'GPT-6.1 Sol High',
        tier: 'thorough',
        tagline: 'Previous Workhorse',
        badge: 'Previous Gen',
        badgeClass: 'badge-power'
      });
      expect(models.find(m => m.id === 'gpt-6.1-sol-high').description).toContain('Previous generation workhorse model');
      expect(models.find(m => m.id === 'gpt-6.1-sol-xhigh')).toMatchObject({
        name: 'GPT-6.1 Sol XHigh',
        tier: 'thorough',
        tagline: 'Previous Workhorse Depth',
        badge: 'Extra High'
      });

      for (const model of models.filter(m => /^gpt-6[.-]/.test(m.cli_model))) {
        expect(model.default, model.id).toBeUndefined();
      }
      for (const model of models.filter(m => /^gpt-6-(sol|luna)$/.test(m.cli_model))) {
        expect(model.description, model.id).toContain('Requires GPT-6 access');
        expect(model.description, model.id).toContain('Enterprise administrators must enable it');
      }
      for (const model of models.filter(m => m.cli_model === 'gpt-6.1-sol')) {
        expect(model.description, model.id).toContain('Requires GPT-6.1 Sol access');
        expect(model.description, model.id).toContain('Enterprise and Edu administrators must enable it');
      }
      expect(models.find(m => m.id === 'gpt-6.1-terra-xhigh')).toMatchObject({
        name: 'GPT-6.1 Terra XHigh',
        tier: 'balanced',
        badge: 'Newest',
        badgeClass: 'badge-balanced'
      });
      expect(models.find(m => m.id === 'gpt-6.1-terra-xhigh').description).toContain('Requires GPT-6.1 Terra access');
      expect(models.find(m => m.id === 'gpt-6-sol-high').description).toContain('Older generation workhorse model');
      expect(models.find(m => m.id === 'gpt-5.6-sol-high').description).toContain('Older generation workhorse model');
    });

    it('the first balanced and fast entries do not need GPT-6, GPT-6.1, GPT-6.2, or GPT-6.3 access', () => {
      // Provider switching, resolver fallback, extraction, and hunk summaries
      // must work for accounts without access to the newer models.
      const models = CodexProvider.getModels();
      const firstBalanced = models.find(m => m.tier === 'balanced');
      const firstFast = models.find(m => m.tier === 'fast');
      expect(firstBalanced.id).toBe('gpt-5.6-terra-xhigh');
      expect(firstFast.id).toBe('gpt-5.6-luna-low');
      expect(firstBalanced.cli_model).not.toMatch(/^gpt-6[.-]/);
      expect(firstFast.cli_model).not.toMatch(/^gpt-6[.-]/);
      expect(resolveDefaultModel(models.filter(m => !m.default))).toBe(firstBalanced.id);
    });

    it('fast tier (the extraction model) is gpt-5.6-luna-low', () => {
      // Kept on GPT-5.6 during rollout for access compatibility. This is the one
      // literal pin of the Codex extraction model; other tests read getFastTierModel().
      const provider = new CodexProvider();
      expect(provider.getFastTierModel()).toBe('gpt-5.6-luna-low');
      // The extraction spawn runs GPT-5.6 Luna at low effort
      const config = provider.getExtractionConfig(provider.getFastTierModel());
      const mIdx = config.args.indexOf('-m');
      expect(config.args[mIdx + 1]).toBe('gpt-5.6-luna');
      expect(config.args).toContain('model_reasoning_effort="low"');
      expect(config.args[config.args.length - 1]).toBe('-');
    });

    it('reasoning-effort variants should declare cli_model and -c reasoning effort', () => {
      const models = CodexProvider.getModels();
      const variants = [
        { id: 'gpt-6.3-astra-high', cliModel: 'gpt-6.3-astra', effort: 'high', tier: 'thorough' },
        { id: 'gpt-6.3-astra-xhigh', cliModel: 'gpt-6.3-astra', effort: 'xhigh', tier: 'thorough' },
        { id: 'gpt-6.2-sol-high', cliModel: 'gpt-6.2-sol', effort: 'high', tier: 'thorough' },
        { id: 'gpt-6.2-sol-xhigh', cliModel: 'gpt-6.2-sol', effort: 'xhigh', tier: 'thorough' },
        { id: 'gpt-6.2-astra-high', cliModel: 'gpt-6.2-astra', effort: 'high', tier: 'thorough' },
        { id: 'gpt-6.2-astra-xhigh', cliModel: 'gpt-6.2-astra', effort: 'xhigh', tier: 'thorough' },
        { id: 'gpt-6.1-sol-high', cliModel: 'gpt-6.1-sol', effort: 'high', tier: 'thorough' },
        { id: 'gpt-6.1-sol-xhigh', cliModel: 'gpt-6.1-sol', effort: 'xhigh', tier: 'thorough' },
        { id: 'gpt-6-sol-high', cliModel: 'gpt-6-sol', effort: 'high', tier: 'thorough' },
        { id: 'gpt-6-sol-xhigh', cliModel: 'gpt-6-sol', effort: 'xhigh', tier: 'thorough' },
        { id: 'gpt-6-luna-max', cliModel: 'gpt-6-luna', effort: 'max', tier: 'balanced' },
        { id: 'gpt-6-luna-low', cliModel: 'gpt-6-luna', effort: 'low', tier: 'fast' },
        { id: 'gpt-5.6-sol-high', cliModel: 'gpt-5.6-sol', effort: 'high', tier: 'thorough' },
        { id: 'gpt-5.6-sol-xhigh', cliModel: 'gpt-5.6-sol', effort: 'xhigh', tier: 'thorough' },
        { id: 'gpt-5.6-terra-xhigh', cliModel: 'gpt-5.6-terra', effort: 'xhigh', tier: 'balanced' },
        { id: 'gpt-5.6-luna-max', cliModel: 'gpt-5.6-luna', effort: 'max', tier: 'balanced' },
        { id: 'gpt-5.6-luna-low', cliModel: 'gpt-5.6-luna', effort: 'low', tier: 'fast' },
        { id: 'gpt-6-astra-high', cliModel: 'gpt-6-astra', effort: 'high', tier: 'thorough' },
        { id: 'gpt-6-astra-xhigh', cliModel: 'gpt-6-astra', effort: 'xhigh', tier: 'thorough' },
        { id: 'gpt-6.1-terra-xhigh', cliModel: 'gpt-6.1-terra', effort: 'xhigh', tier: 'balanced' }
      ];
      for (const v of variants) {
        const model = models.find(m => m.id === v.id);
        expect(model, `missing model ${v.id}`).toBeDefined();
        expect(model.cli_model).toBe(v.cliModel);
        expect(model.extra_args).toEqual(['-c', `model_reasoning_effort="${v.effort}"`]);
        expect(model.tier).toBe(v.tier);
      }
    });

    it('should return install instructions', () => {
      const instructions = CodexProvider.getInstallInstructions();
      expect(instructions).toContain('codex');
      expect(instructions).toContain('npm');
    });
  });

  describe('constructor', () => {
    it('should create instance with default model', () => {
      const provider = new CodexProvider();
      expect(provider.model).toBe('gpt-5.6-sol-high');
      const mIdx = provider.args.indexOf('-m');
      expect(provider.args[mIdx + 1]).toBe('gpt-5.6-sol');
      expect(provider.args).toContain('model_reasoning_effort="high"');
    });

    it('should create instance with specified model', () => {
      const provider = new CodexProvider('gpt-6-luna-low');
      expect(provider.model).toBe('gpt-6-luna-low');
    });

    it('should use default codex command', () => {
      const provider = new CodexProvider();
      expect(provider.command).toBe('codex');
      expect(provider.useShell).toBe(false);
    });

    it('should respect PAIR_REVIEW_CODEX_CMD environment variable', () => {
      process.env.PAIR_REVIEW_CODEX_CMD = '/custom/codex';
      const provider = new CodexProvider();
      expect(provider.command).toBe('/custom/codex');
    });

    it('should use shell mode for multi-word commands', () => {
      process.env.PAIR_REVIEW_CODEX_CMD = 'devx codex';
      const provider = new CodexProvider();
      expect(provider.useShell).toBe(true);
      expect(provider.command).toContain('devx codex');
    });

    it('should quote shell-sensitive extra_args in shell mode command', () => {
      process.env.PAIR_REVIEW_CODEX_CMD = 'devx codex --';
      const provider = new CodexProvider(undefined, {
        extra_args: ['--flag', 'value(test)']
      });
      // In shell mode, the command string should have parentheses-containing args quoted
      expect(provider.useShell).toBe(true);
      expect(provider.command).toContain("'value(test)'");
    });

    it('should configure base args correctly', () => {
      const provider = new CodexProvider();
      expect(provider.args).toContain('exec');
      expect(provider.args).toContain('-m');
      expect(provider.args).toContain('--json');
      expect(provider.args).toContain('--sandbox');
      expect(provider.args).toContain('workspace-write');
      expect(provider.args).not.toContain('--full-auto');
      expect(provider.args).toContain('-');
    });

    it('should merge provider extra_args from config', () => {
      const provider = new CodexProvider(undefined, {
        extra_args: ['--custom-flag', '--timeout', '60']
      });
      expect(provider.args).toContain('--custom-flag');
      expect(provider.args).toContain('--timeout');
      expect(provider.args).toContain('60');
    });

    it('should merge model-specific extra_args from config', () => {
      const provider = new CodexProvider(undefined, {
        models: [
          { id: CodexProvider.getDefaultModel(), extra_args: ['--special-flag'] }
        ]
      });
      expect(provider.args).toContain('--special-flag');
    });

    describe('reasoning-effort variants', () => {
      it('should pass cli_model to -m and append -c model_reasoning_effort for gpt-6-astra-high', () => {
        const provider = new CodexProvider('gpt-6-astra-high');
        // -m should receive the base cli_model, not the variant id
        const mIdx = provider.args.indexOf('-m');
        expect(mIdx).toBeGreaterThanOrEqual(0);
        expect(provider.args[mIdx + 1]).toBe('gpt-6-astra');
        expect(provider.args).not.toContain('gpt-6-astra-high');

        // -c 'model_reasoning_effort="high"' must appear as adjacent args
        const effortIdx = provider.args.indexOf('model_reasoning_effort="high"');
        expect(effortIdx).toBeGreaterThanOrEqual(1);
        expect(provider.args[effortIdx - 1]).toBe('-c');
      });

      it('should use xhigh effort for gpt-6-astra-xhigh', () => {
        const provider = new CodexProvider('gpt-6-astra-xhigh');
        const mIdx = provider.args.indexOf('-m');
        expect(provider.args[mIdx + 1]).toBe('gpt-6-astra');
        const effortIdx = provider.args.indexOf('model_reasoning_effort="xhigh"');
        expect(effortIdx).toBeGreaterThanOrEqual(1);
        expect(provider.args[effortIdx - 1]).toBe('-c');
      });

      it.each([
        ['gpt-6.3-astra-high', 'gpt-6.3-astra', 'high'],
        ['gpt-6.3-astra-xhigh', 'gpt-6.3-astra', 'xhigh'],
        ['gpt-6.2-sol-high', 'gpt-6.2-sol', 'high'],
        ['gpt-6.2-sol-xhigh', 'gpt-6.2-sol', 'xhigh'],
        ['gpt-6.2-astra-high', 'gpt-6.2-astra', 'high'],
        ['gpt-6.2-astra-xhigh', 'gpt-6.2-astra', 'xhigh'],
        ['gpt-6.1-sol-high', 'gpt-6.1-sol', 'high'],
        ['gpt-6.1-sol-xhigh', 'gpt-6.1-sol', 'xhigh'],
        ['gpt-6-sol-high', 'gpt-6-sol', 'high'],
        ['gpt-6-sol-xhigh', 'gpt-6-sol', 'xhigh'],
        ['gpt-6-luna-max', 'gpt-6-luna', 'max'],
        ['gpt-6-luna-low', 'gpt-6-luna', 'low'],
        ['gpt-5.6-sol-high', 'gpt-5.6-sol', 'high'],
        ['gpt-5.6-sol-xhigh', 'gpt-5.6-sol', 'xhigh'],
        ['gpt-5.6-terra-xhigh', 'gpt-5.6-terra', 'xhigh'],
        ['gpt-6.1-terra-xhigh', 'gpt-6.1-terra', 'xhigh'],
        ['gpt-5.6-luna-max', 'gpt-5.6-luna', 'max'],
        ['gpt-5.6-luna-low', 'gpt-5.6-luna', 'low']
      ])('should resolve %s to base model %s with %s reasoning effort', (modelId, cliModel, effort) => {
        const provider = new CodexProvider(modelId);
        const mIdx = provider.args.indexOf('-m');
        expect(provider.args[mIdx + 1]).toBe(cliModel);
        expect(provider.args).not.toContain(modelId);
        expect(provider.args).toContain(`model_reasoning_effort="${effort}"`);
      });

      it('should place stdin marker `-` AFTER reasoning extra_args in non-shell mode', () => {
        // Regression: `-` is the positional stdin marker for `codex exec`.
        // It must appear after `-c model_reasoning_effort="..."` or the
        // reasoning override is silently ignored.
        const provider = new CodexProvider('gpt-6-astra-high');
        const dashIdx = provider.args.lastIndexOf('-');
        const effortIdx = provider.args.indexOf('model_reasoning_effort="high"');
        expect(dashIdx).toBe(provider.args.length - 1);
        expect(effortIdx).toBeLessThan(dashIdx);
      });

      it('should place stdin marker `-` AFTER reasoning extra_args in shell mode', () => {
        process.env.PAIR_REVIEW_CODEX_CMD = 'devx codex';
        const provider = new CodexProvider('gpt-6-astra-high');
        // In shell mode, args are baked into the command string
        expect(provider.useShell).toBe(true);
        const effortPos = provider.command.indexOf('model_reasoning_effort=');
        const stdinPos = provider.command.lastIndexOf(' -');
        expect(effortPos).toBeGreaterThanOrEqual(0);
        expect(stdinPos).toBeGreaterThan(effortPos);
        expect(provider.command.endsWith(' -')).toBe(true);
      });

      it('should NOT alias the retired "gpt-5.4" model ID onto another model', () => {
        // gpt-5.4 was retired by OpenAI (Aug 2026). The former alias onto
        // gpt-6-astra-high is gone on purpose: the id passes through verbatim so
        // Codex returns its explicit unknown-model error rather than a
        // saved council silently running a different model.
        const provider = new CodexProvider('gpt-5.4');
        expect(provider.model).toBe('gpt-5.4');
        const mIdx = provider.args.indexOf('-m');
        expect(provider.args[mIdx + 1]).toBe('gpt-5.4');
        expect(provider.args.some(a => a.startsWith('model_reasoning_effort='))).toBe(false);
      });

      it('getExtractionConfig should also apply cli_model + reasoning effort', () => {
        const provider = new CodexProvider();
        const config = provider.getExtractionConfig('gpt-6-astra-xhigh');
        const mIdx = config.args.indexOf('-m');
        expect(config.args[mIdx + 1]).toBe('gpt-6-astra');
        expect(config.args).toContain('model_reasoning_effort="xhigh"');
        // stdin marker stays at the very end
        expect(config.args[config.args.length - 1]).toBe('-');
      });
    });

    it('should use config command over default', () => {
      const provider = new CodexProvider(undefined, {
        command: '/path/to/codex'
      });
      expect(provider.command).toBe('/path/to/codex');
    });

    it('should prefer ENV command over config command', () => {
      process.env.PAIR_REVIEW_CODEX_CMD = '/env/codex';
      const provider = new CodexProvider(undefined, {
        command: '/config/codex'
      });
      expect(provider.command).toBe('/env/codex');
    });

    it('should merge env from provider config', () => {
      const provider = new CodexProvider(undefined, {
        env: { CUSTOM_VAR: 'value' }
      });
      expect(provider.extraEnv).toEqual({ CUSTOM_VAR: 'value' });
    });

    it('should honor a per-model override matched through its own declared aliases', () => {
      // CODEX_MODELS has no built-in aliases, so the override's own `aliases`
      // is the only way a config keyed under a different name can apply.
      // Regression: the lookup used to be exact-id only.
      const provider = new CodexProvider('gpt-6-astra-high', {
        models: [
          {
            id: 'my-astra',
            aliases: ['gpt-6-astra-high'],
            cli_model: 'gpt-6-astra-custom',
            extra_args: ['--alias-flag'],
            env: { VIA_ALIAS: 'yes' }
          }
        ]
      });
      const mIdx = provider.args.indexOf('-m');
      expect(provider.args[mIdx + 1]).toBe('gpt-6-astra-custom');
      expect(provider.args).toContain('--alias-flag');
      expect(provider.extraEnv.VIA_ALIAS).toBe('yes');
    });

    it('should merge model-specific env over provider env', () => {
      const provider = new CodexProvider(undefined, {
        env: { VAR1: 'provider' },
        models: [
          { id: CodexProvider.getDefaultModel(), env: { VAR1: 'model', VAR2: 'extra' } }
        ]
      });
      expect(provider.extraEnv.VAR1).toBe('model');
      expect(provider.extraEnv.VAR2).toBe('extra');
    });

    describe('yolo mode', () => {
      it('should include sandbox restrictions by default and no dangerously-bypass flag', () => {
        const provider = new CodexProvider();
        expect(provider.args).toContain('--sandbox');
        expect(provider.args).toContain('workspace-write');
        expect(provider.args).not.toContain('--full-auto');
        expect(provider.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
      });

      it('should use --dangerously-bypass-approvals-and-sandbox when yolo is true', () => {
        const provider = new CodexProvider(undefined, { yolo: true });
        expect(provider.args).toContain('--dangerously-bypass-approvals-and-sandbox');
        expect(provider.args).not.toContain('--sandbox');
        expect(provider.args).not.toContain('workspace-write');
        expect(provider.args).not.toContain('--full-auto');
      });

      it('should include sandbox restrictions when yolo is explicitly false', () => {
        const provider = new CodexProvider(undefined, { yolo: false });
        expect(provider.args).toContain('--sandbox');
        expect(provider.args).toContain('workspace-write');
        expect(provider.args).not.toContain('--full-auto');
        expect(provider.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
      });
    });
  });

  describe('parseCodexResponse', () => {
    let provider;

    beforeEach(() => {
      provider = new CodexProvider();
    });

    describe('single agent_message extraction', () => {
      it('should extract JSON from single agent_message item', () => {
        const stdout = [
          '{"type": "thread.started", "session": {"id": "123"}}',
          '{"type": "turn.started"}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"findings\\": []}"}}',
          '{"type": "turn.completed", "usage": {}}'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ findings: [] });
      });

      it('should handle agent_message with embedded JSON in text', () => {
        const stdout = JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'agent_message',
            text: 'Here is the analysis: {"suggestions": [{"id": 1}]}'
          }
        });

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ suggestions: [{ id: 1 }] });
      });
    });

    describe('multiple agent_message accumulation (bug fix)', () => {
      it('should accumulate text from multiple agent_message events', () => {
        // This is the key test for the bug fix: multiple agent_message events
        // should have their text accumulated, not overwritten
        const stdout = [
          '{"type": "thread.started"}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"part1\\":"}}',
          '{"type": "item.completed", "item": {"type": "reasoning", "text": "thinking..."}}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": " \\"value\\", \\"part2\\": 42}"}}',
          '{"type": "turn.completed"}'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ part1: 'value', part2: 42 });
      });

      it('should accumulate text when tool use creates multiple agent_message events', () => {
        // Simulates what happens when Codex uses a tool and produces multiple messages
        const stdout = [
          '{"type": "thread.started", "session": {}}',
          '{"type": "turn.started"}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "Let me analyze..."}}',
          '{"type": "item.completed", "item": {"type": "tool_call", "name": "read_file"}}',
          '{"type": "item.completed", "item": {"type": "tool_result", "content": "file contents"}}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "Based on the file, here is the result: {\\"issues\\": [\\"bug1\\"]}"}}',
          '{"type": "turn.completed"}'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        // The JSON is extracted from the accumulated text
        expect(result.data).toEqual({ issues: ['bug1'] });
      });

      it('should handle three or more agent_message events', () => {
        const stdout = [
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"a\\":"}}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": " 1, \\"b\\":"}}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": " 2, \\"c\\": 3}"}}'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ a: 1, b: 2, c: 3 });
      });
    });

    describe('no agent_message fallback', () => {
      it('should try extractJSON from stdout when no agent_message found', () => {
        // When there's no agent_message, it should fall back to extracting JSON from raw stdout
        const stdout = '{"type": "result", "data": {"extracted": true}}';

        const result = provider.parseCodexResponse(stdout, 1);
        // extractJSON should find the nested object
        expect(result.success).toBe(true);
      });

      it('should return error when no JSON found anywhere', () => {
        // Use text that has no extractable JSON objects (no {...} patterns)
        const stdout = [
          'plain text line 1',
          'plain text line 2',
          'no json here'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(false);
      });
    });

    describe('malformed JSONL handling', () => {
      it('should skip invalid JSON lines gracefully', () => {
        const stdout = [
          '{"type": "thread.started"}',
          'not valid json at all',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"valid\\": true}"}}',
          '{ broken'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ valid: true });
      });

      it('should handle empty lines', () => {
        const stdout = [
          '',
          '{"type": "thread.started"}',
          '',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"data\\": 123}"}}',
          ''
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ data: 123 });
      });

      it('should handle completely malformed input by trying extractJSON', () => {
        const stdout = '{"broken json';

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(false);
      });
    });

    describe('agent_message without JSON', () => {
      it('should return error when agent_message text is not JSON', () => {
        const stdout = JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'agent_message',
            text: 'Just plain text without any JSON structure.'
          }
        });

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(false);
        expect(result.error).toContain('not valid JSON');
      });

      it('should handle agent_message with markdown-wrapped JSON', () => {
        const stdout = JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'agent_message',
            text: '```json\n{"wrapped": true}\n```'
          }
        });

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ wrapped: true });
      });
    });

    describe('edge cases', () => {
      it('should handle empty response string', () => {
        const result = provider.parseCodexResponse('', 1);
        expect(result.success).toBe(false);
      });

      it('should handle whitespace-only response', () => {
        const result = provider.parseCodexResponse('   \n\t\n  ', 1);
        expect(result.success).toBe(false);
      });

      it('should skip non-agent_message items', () => {
        const stdout = [
          '{"type": "item.completed", "item": {"type": "reasoning", "text": "thinking about it..."}}',
          '{"type": "item.completed", "item": {"type": "tool_call", "name": "read"}}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"answer\\": 42}"}}'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ answer: 42 });
      });

      it('should handle item.completed without item property', () => {
        const stdout = [
          '{"type": "item.completed"}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"ok\\": true}"}}'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ ok: true });
      });

      it('should handle agent_message without text property', () => {
        const stdout = [
          '{"type": "item.completed", "item": {"type": "agent_message"}}',
          '{"type": "item.completed", "item": {"type": "agent_message", "text": "{\\"found\\": true}"}}'
        ].join('\n');

        const result = provider.parseCodexResponse(stdout, 1);
        expect(result.success).toBe(true);
        expect(result.data).toEqual({ found: true });
      });
    });
  });

  // When the model answers in prose the LLM-extraction fallback runs. A cancel
  // arriving while it is in flight must reject, not be laundered into a normal
  // "unparsed response" result that makes the job look like it completed.
  describe('LLM-extraction fallback cancellation', () => {
    const { EventEmitter } = require('events');
    const PROSE = 'I could not analyse this diff.';

    afterEach(() => {
      // Leave the spy delegating to the real spawn so an armed fake child
      // cannot leak into a later test.
      mockSpawn.mockImplementation((...args) => realSpawn(...args));
    });

    /**
     * Minimal child mirroring the surface execute() touches: stdout/stderr
     * emitters, a writable stdin, kill, pid.
     *
     * @returns {EventEmitter} Fake child process
     */
    function createMockChild() {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 4242;
      child.kill = vi.fn();

      const stdin = new EventEmitter();
      stdin.write = vi.fn((data, cb) => {
        if (typeof cb === 'function') cb();
        return true;
      });
      stdin.end = vi.fn();
      child.stdin = stdin;

      return child;
    }

    /**
     * Drive execute() to the extraction fallback: codex exits 0 having emitted
     * an agent_message whose text is not JSON.
     *
     * @param {EventEmitter} child - Fake child returned by the spawn spy
     */
    function reachExtractionFallback(child) {
      child.stdout.emit('data', JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: PROSE }
      }) + '\n');
      child.emit('close', 0);
    }

    it('forwards the abort signal so the extraction spawn can be killed, not merely abandoned', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new CodexProvider();
      const spy = vi.spyOn(provider, 'extractJSONWithLLM')
        .mockResolvedValue({ success: true, data: { suggestions: [] } });
      const controller = new AbortController();

      const promise = provider.execute('prompt', { abortSignal: controller.signal });
      reachExtractionFallback(child);

      expect(await promise).toEqual({ suggestions: [] });
      // Without the signal the extraction child survives a cancel until its own
      // 60s timeout.
      expect(spy).toHaveBeenCalledWith(PROSE, expect.objectContaining({ abortSignal: controller.signal }));
    });

    it('reports a cancel that lands while the fallback is still running', async () => {
      // Codex has already exited by this point, so the abort wiring only kills
      // something already dead. Without the post-await re-check a cancelled
      // analysis would settle with a normal result.
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new CodexProvider();
      const controller = new AbortController();
      vi.spyOn(provider, 'extractJSONWithLLM').mockImplementation(async () => {
        controller.abort();
        return { success: true, data: { suggestions: [{ id: 1 }] } };
      });

      const promise = provider.execute('prompt', { abortSignal: controller.signal });
      const failure = promise.then(() => null, (err) => err);
      reachExtractionFallback(child);

      const error = await failure;
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('AbortError');
      expect(error.isCancellation).toBe(true);
      expect(error.message).toMatch(/Cancelled by user/);
    });

    it('treats an abort that kills the extraction spawn as a cancel, not a parse failure', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new CodexProvider();
      const controller = new AbortController();
      vi.spyOn(provider, 'extractJSONWithLLM').mockImplementation(async () => {
        controller.abort();
        throw new Error('spawn terminated by SIGTERM');
      });

      const promise = provider.execute('prompt', { abortSignal: controller.signal });
      const failure = promise.then(() => null, (err) => err);
      reachExtractionFallback(child);

      const error = await failure;
      expect(error.name).toBe('AbortError');
      expect(error.isCancellation).toBe(true);
    });

    it('degrades to raw text when the extraction fallback throws without a cancel', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new CodexProvider();
      vi.spyOn(provider, 'extractJSONWithLLM').mockRejectedValue(new Error('extractor blew up'));

      const promise = provider.execute('prompt', {});
      reachExtractionFallback(child);

      expect(await promise).toEqual({ raw: PROSE, parsed: false });
    });
  });

  describe('createExitError', () => {
    it('should include Codex auth recovery steps for 401 Unauthorized failures', () => {
      const provider = new CodexProvider();
      const stderr = [
        'ERROR codex_api::endpoint::responses_websocket:',
        'failed to connect to websocket: HTTP error: 401 Unauthorized, url: wss://api.openai.com/v1/responses'
      ].join(' ');

      const error = provider.createExitError(1, stderr, '[Level 2]');

      expect(error.message).toContain('[Level 2] Codex CLI authentication failed');
      expect(error.message).toContain('Check Codex CLI authentication and try again');
      expect(error.message).toContain('Original stderr');
      expect(error.message).toContain(stderr);
      expect(error.message).not.toContain('CODEX_API_KEY');
    });

    it('should preserve the generic exit error for non-auth failures', () => {
      const provider = new CodexProvider();
      const error = provider.createExitError(2, 'some other failure', '[Level 1]');

      expect(error.message).toBe('[Level 1] Codex CLI exited with code 2: some other failure');
    });
  });

  describe('buildArgsForModel', () => {
    it('should resolve cli_model for gpt-6-astra-high variant', () => {
      // Reasoning variants pass the base model to `-m` and add effort via
      // `-c model_reasoning_effort="..."`, with the stdin marker `-` last.
      const provider = new CodexProvider();
      const args = provider.buildArgsForModel('gpt-6-astra-high');
      const mIdx = args.indexOf('-m');
      expect(mIdx).toBeGreaterThanOrEqual(0);
      expect(args[mIdx + 1]).toBe('gpt-6-astra');
      const effortIdx = args.indexOf('model_reasoning_effort="high"');
      expect(effortIdx).toBeGreaterThanOrEqual(1);
      expect(args[effortIdx - 1]).toBe('-c');
      expect(args[args.length - 1]).toBe('-');
    });

    it('should pass retired ids (gpt-5.4, gpt-5.4-high, gpt-5.4-nano, gpt-5.3-codex, gpt-5.4-mini, gpt-5.5, gpt-5.5-high, gpt-5.5-xhigh) through unaliased', () => {
      // Retired models are deliberately not aliased: the id goes to `-m`
      // verbatim with no reasoning-effort override, so Codex fails loudly.
      const provider = new CodexProvider();
      for (const retired of ['gpt-5.4', 'gpt-5.4-high', 'gpt-5.4-nano', 'gpt-5.3-codex', 'gpt-5.4-mini', 'gpt-5.5', 'gpt-5.5-high', 'gpt-5.5-xhigh']) {
        const args = provider.buildArgsForModel(retired);
        const mIdx = args.indexOf('-m');
        expect(args[mIdx + 1], retired).toBe(retired);
        expect(args.some(a => a.startsWith('model_reasoning_effort=')), retired).toBe(false);
        expect(args[args.length - 1]).toBe('-');
      }
    });

    it('should use read-only sandbox for extraction (distinct from workspace-write)', () => {
      const provider = new CodexProvider();
      const args = provider.buildArgsForModel(provider.getFastTierModel());
      const sandboxIdx = args.indexOf('--sandbox');
      expect(sandboxIdx).toBeGreaterThanOrEqual(0);
      expect(args[sandboxIdx + 1]).toBe('read-only');
      expect(args).not.toContain('--full-auto');
      // Extraction must not inherit the constructor's workspace-write mode
      expect(args).not.toContain('workspace-write');
    });

    it('should respect config cli_model override (config > built-in > modelId)', () => {
      // Documents the precedence chain in _resolveModelConfig: a per-model
      // config `cli_model` beats the built-in `cli_model` (which is
      // `gpt-6-astra` for the high variant).
      const provider = new CodexProvider('gpt-6-astra-high', {
        models: [
          { id: 'gpt-6-astra-high', cli_model: 'custom-model' }
        ]
      });
      const args = provider.buildArgsForModel('gpt-6-astra-high');
      const mIdx = args.indexOf('-m');
      expect(mIdx).toBeGreaterThanOrEqual(0);
      expect(args[mIdx + 1]).toBe('custom-model');
      expect(args).not.toContain('gpt-6-astra');
    });

    it('should NOT add reasoning effort args for bare gpt-5.5 (no alias by design)', () => {
      // Intentional: `gpt-5.5-high` deliberately has no `aliases: ['gpt-5.5']`
      // because gpt-5.5 is brand new — there is no legacy data recorded under
      // the bare model ID to preserve. Adding an alias later would silently
      // change the meaning of `gpt-5.5` for any consumer that stored it.
      const provider = new CodexProvider();
      const args = provider.buildArgsForModel('gpt-5.5');
      const effortArg = args.find(a => typeof a === 'string' && a.startsWith('model_reasoning_effort='));
      expect(effortArg).toBeUndefined();
    });
  });

  describe('getExtractionConfig', () => {
    it('should return correct config for default command', () => {
      const provider = new CodexProvider();
      const config = provider.getExtractionConfig(provider.getFastTierModel());

      expect(config.command).toBe('codex');
      expect(config.args).toContain('exec');
      expect(config.args).toContain('-m');
      expect(config.args).toContain('--sandbox');
      expect(config.args).toContain('read-only');
      expect(config.useShell).toBe(false);
      expect(config.promptViaStdin).toBe(true);
    });

    it('should use shell mode for multi-word command', () => {
      process.env.PAIR_REVIEW_CODEX_CMD = 'docker run codex';
      const provider = new CodexProvider();
      const config = provider.getExtractionConfig(provider.getFastTierModel());

      expect(config.useShell).toBe(true);
      expect(config.command).toContain('docker run codex');
      expect(config.args).toEqual([]);
    });

    it('should include merged env in return value (matches provider contract)', () => {
      // env is merged built-in → provider → per-model. Extraction spawn
      // must receive it so reasoning/env-driven variants (claude-style
      // effort envs, user config env, etc.) take effect.
      const extractionModel = new CodexProvider().getFastTierModel();
      const provider = new CodexProvider(undefined, {
        env: { PROVIDER_VAR: 'p' },
        models: [
          { id: extractionModel, env: { MODEL_VAR: 'm' } }
        ]
      });
      const config = provider.getExtractionConfig(extractionModel);
      expect(config.env).toEqual({ PROVIDER_VAR: 'p', MODEL_VAR: 'm' });
    });

    it('should include env in shell-mode return value', () => {
      process.env.PAIR_REVIEW_CODEX_CMD = 'docker run codex';
      const provider = new CodexProvider(undefined, {
        env: { FROM_PROVIDER: '1' }
      });
      const config = provider.getExtractionConfig(provider.getFastTierModel());
      expect(config.useShell).toBe(true);
      expect(config.env).toEqual({ FROM_PROVIDER: '1' });
    });
  });

  describe('logStreamLine', () => {
    let provider;
    const logger = require('../../src/utils/logger');

    beforeEach(() => {
      provider = new CodexProvider();
      vi.clearAllMocks();
    });

    afterEach(() => {
      // Ensure stream debug is disabled after tests
      logger.setStreamDebugEnabled(false);
    });

    // Note: These tests verify logStreamLine doesn't throw and handles various event types.
    // The mock uses the real isStreamDebugEnabled/setStreamDebugEnabled for state tracking.
    // We verify behavior by checking that no errors are thrown.

    it('should not throw when stream debug is disabled', () => {
      logger.setStreamDebugEnabled(false);
      const line = '{"type": "thread.started", "thread_id": "abc123"}';
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should not throw when stream debug is enabled', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "thread.started", "thread_id": "abc123"}';
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle thread.started events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "thread.started", "thread_id": "abc123456789"}';
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle turn.started events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "turn.started", "turn_id": "turn123"}';
      expect(() => provider.logStreamLine(line, 2, '[Level 1]')).not.toThrow();
    });

    it('should handle agent_message events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "item.completed", "item": {"type": "agent_message", "text": "This is a test message"}}';
      expect(() => provider.logStreamLine(line, 3, '[Level 1]')).not.toThrow();
    });

    it('should handle long agent_message text without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const longText = 'A'.repeat(100);
      const line = `{"type": "item.completed", "item": {"type": "agent_message", "text": "${longText}"}}`;
      expect(() => provider.logStreamLine(line, 3, '[Level 1]')).not.toThrow();
    });

    it('should handle empty agent_message without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "item.completed", "item": {"type": "agent_message", "text": ""}}';
      expect(() => provider.logStreamLine(line, 3, '[Level 1]')).not.toThrow();
    });

    it('should handle function_call events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const event = {
        type: 'item.completed',
        item: {
          type: 'function_call',
          name: 'run_shell',
          id: 'call_12345678',
          arguments: JSON.stringify({ command: 'git diff HEAD~1' })
        }
      };
      expect(() => provider.logStreamLine(JSON.stringify(event), 4, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_call events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const event = {
        type: 'item.completed',
        item: {
          type: 'tool_call',
          name: 'read_file',
          input: { file_path: '/path/to/file.js' }
        }
      };
      expect(() => provider.logStreamLine(JSON.stringify(event), 5, '[Level 1]')).not.toThrow();
    });

    it('should handle function_call_output events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const event = {
        type: 'item.completed',
        item: {
          type: 'function_call_output',
          call_id: 'call_12345678',
          output: 'File contents here'
        }
      };
      expect(() => provider.logStreamLine(JSON.stringify(event), 5, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_result with error flag without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const event = {
        type: 'item.completed',
        item: {
          type: 'function_call_output',
          is_error: true,
          output: 'Command failed'
        }
      };
      expect(() => provider.logStreamLine(JSON.stringify(event), 5, '[Level 1]')).not.toThrow();
    });

    it('should handle reasoning events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const event = {
        type: 'item.completed',
        item: {
          type: 'reasoning',
          summary: 'Analyzing the code structure'
        }
      };
      expect(() => provider.logStreamLine(JSON.stringify(event), 6, '[Level 1]')).not.toThrow();
    });

    it('should handle unknown item types without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const event = {
        type: 'item.completed',
        item: {
          type: 'new_future_type'
        }
      };
      expect(() => provider.logStreamLine(JSON.stringify(event), 7, '[Level 1]')).not.toThrow();
    });

    it('should handle turn.completed events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "turn.completed", "usage": {"input_tokens": 500, "output_tokens": 200, "total_tokens": 700}}';
      expect(() => provider.logStreamLine(line, 10, '[Level 1]')).not.toThrow();
    });

    it('should handle turn.completed with alternate token field names', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "turn.completed", "usage": {"prompt_tokens": 100, "completion_tokens": 50}}';
      expect(() => provider.logStreamLine(line, 10, '[Level 1]')).not.toThrow();
    });

    it('should handle unknown event types without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "some_new_event_type"}';
      expect(() => provider.logStreamLine(line, 8, '[Level 1]')).not.toThrow();
    });

    it('should handle malformed JSON gracefully without throwing', () => {
      logger.setStreamDebugEnabled(true);
      expect(() => provider.logStreamLine('not valid json {', 9, '[Level 1]')).not.toThrow();
    });

    it('should handle empty line without throwing', () => {
      logger.setStreamDebugEnabled(true);
      expect(() => provider.logStreamLine('', 1, '[Level 1]')).not.toThrow();
    });

    it('should handle item.completed without item property without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "item.completed"}';
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle agent_message without text property without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type": "item.completed", "item": {"type": "agent_message"}}';
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });
  });

  describe('provider registration', () => {
    it('should be registered with the correct ID', () => {
      const { getProviderClass } = require('../../src/ai/provider');
      const RegisteredProvider = getProviderClass('codex');
      expect(RegisteredProvider).toBe(CodexProvider);
    });

    it('should be listed in registered providers', () => {
      const { getRegisteredProviderIds } = require('../../src/ai/provider');
      const ids = getRegisteredProviderIds();
      expect(ids).toContain('codex');
    });
  });
});
