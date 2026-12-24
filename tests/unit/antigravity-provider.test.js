// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

/**
 * Unit tests for AntigravityProvider (the `agy` CLI, Gemini CLI's successor).
 *
 * Key differences from the old Gemini adapter these tests lock in:
 *   - a fixed directive and the prompt go together on STDIN, with no `-p`;
 *   - analysis output is stream-json, whose `result` event carries the answer as
 *     text parsed via extractJSON; extraction output is plain text;
 *   - execute() enables the agentic tool loop with
 *     `--dangerously-skip-permissions`; extraction does NOT.
 *
 * These tests focus on static metadata, constructor behavior, argument
 * composition, and the spawn-driven execute()/testAvailability() paths
 * without requiring the real `agy` binary.
 */

// Mock logger to suppress output during tests
// Note: Logger exports directly via CommonJS (module.exports = new AILogger()),
// so the mock must export methods at the top level, not under 'default'.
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
// CJS requires of Node built-in modules in vitest (see gemini/executable tests).
const { EventEmitter } = require('events');
const mockSpawn = vi.spyOn(require('child_process'), 'spawn');

// Import after mocks are set up
const AntigravityProvider = require('../../src/ai/antigravity-provider');
const { LLM_EXTRACTION_TIMEOUT_MS } = require('../../src/ai/provider');
// Real cancellation primitives: the provider captured these at require time, so
// driving the actual activeAnalyses map (as shared.test.js does) exercises the
// same code path rather than a mock. CancellationError identity must match too.
const { CancellationError, activeAnalyses } = require('../../src/routes/shared');

/**
 * Build a minimal mock child process that mirrors the surface execute() and
 * testAvailability() touch: stdout/stderr emitters, a writable stdin, kill, pid.
 */
function createMockChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 4242;
  child.kill = vi.fn();

  const stdin = new EventEmitter();
  stdin.written = '';
  stdin.write = vi.fn((data, cb) => {
    stdin.written += data;
    if (typeof cb === 'function') cb();
    return true;
  });
  stdin.end = vi.fn();
  child.stdin = stdin;

  return child;
}

describe('AntigravityProvider', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.PAIR_REVIEW_ANTIGRAVITY_CMD;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('static metadata', () => {
    it('should return correct provider name', () => {
      expect(AntigravityProvider.getProviderName()).toBe('Antigravity');
    });

    it('should return correct provider ID', () => {
      expect(AntigravityProvider.getProviderId()).toBe('antigravity');
    });

    it('should return gemini-4-hydrogen-high as default model', () => {
      expect(AntigravityProvider.getDefaultModel()).toBe('gemini-4-hydrogen-high');
    });

    it('should label Argon as Enterprise only', () => {
      const argon = AntigravityProvider.getModels().find(m => m.id === 'gemini-4-argon-high');
      expect(argon.tier).toBe('thorough');
      expect(argon.badge).toBe('Enterprise Only');
      expect(argon.description).toMatch(/Enterprise plans only/);
    });

    it('should drop the retired 3.1 Pro ids without aliasing them onto another model', () => {
      const models = AntigravityProvider.getModels();
      const allIds = models.flatMap(m => [m.id, ...(m.aliases || [])]);
      for (const retired of ['gemini-3.1-pro-high', 'gemini-3.1-pro-low', 'gemini-3.1-pro']) {
        expect(allIds).not.toContain(retired);
      }
      // Unknown ids pass through verbatim, so agy reports its own unknown-model error.
      expect(new AntigravityProvider()._resolveCliModel('gemini-3.1-pro-low')).toBe('gemini-3.1-pro-low');
    });

    it('should return the 8 built-in models with expected ids', () => {
      const models = AntigravityProvider.getModels();
      expect(Array.isArray(models)).toBe(true);
      expect(models.length).toBe(8);

      const modelIds = models.map(m => m.id);
      // Ordered thorough -> balanced -> fast, matching the other providers.
      expect(modelIds).toEqual([
        'gemini-4-hydrogen-high',
        'gemini-4-neon-xhigh',
        'gemini-4-neon-high',
        'gemini-4-hydrogen-xhigh',
        'gemini-4-argon-high',
        'gemini-4-hydrogen-medium',
        'gemini-4-neon-medium',
        'gemini-4-hydrogen-low'
      ]);
    });

    it('should lead every tier with a Hydrogen model that every plan can run', () => {
      // Provider-switch paths map a selection onto a tier's first entry, and
      // getFastTierModel() takes the first fast entry; landing on a plan-gated
      // or rolling-out model would fail analyses on accounts without access.
      const models = AntigravityProvider.getModels();
      const leader = tier => models.find(m => m.tier === tier).id;
      expect(leader('thorough')).toBe('gemini-4-hydrogen-high');
      expect(leader('balanced')).toBe('gemini-4-hydrogen-medium');
      expect(leader('fast')).toBe('gemini-4-hydrogen-low');
    });

    it('should map each model to the correct tier', () => {
      const models = AntigravityProvider.getModels();
      const tierMap = Object.fromEntries(models.map(m => [m.id, m.tier]));
      expect(tierMap['gemini-4-hydrogen-low']).toBe('fast');
      expect(tierMap['gemini-4-argon-high']).toBe('thorough');
      expect(tierMap['gemini-4-hydrogen-xhigh']).toBe('thorough');
      expect(tierMap['gemini-4-hydrogen-high']).toBe('thorough');
      expect(tierMap['gemini-4-hydrogen-medium']).toBe('balanced');
      expect(tierMap['gemini-4-neon-xhigh']).toBe('thorough');
      expect(tierMap['gemini-4-neon-high']).toBe('thorough');
      expect(tierMap['gemini-4-neon-medium']).toBe('balanced');
    });

    it('should keep gemini-4-hydrogen-low as the only fast-tier (extraction) model', () => {
      const fast = AntigravityProvider.getModels().filter(m => m.tier === 'fast');
      expect(fast.map(m => m.id)).toEqual(['gemini-4-hydrogen-low']);
      expect(new AntigravityProvider().getFastTierModel()).toBe('gemini-4-hydrogen-low');
    });

    it('should pass every built-in to `agy --model` as its own kebab id, never a display label', () => {
      // agy renames display labels, which broke every label we passed; the ids
      // did not change.
      for (const model of AntigravityProvider.getModels()) {
        for (const selector of [model.id, ...(model.aliases || [])]) {
          const { args } = new AntigravityProvider(selector).getAnalysisSpawnConfig();
          expect(args[args.indexOf('--model') + 1]).toBe(model.id);
        }
        expect(model.id).toMatch(/^[a-z0-9.-]+$/);
        expect(model.cliName).toBeUndefined();
        expect(model.cli_model).toBeUndefined();
      }
    });

    it('should resolve the original gemini-4-argon id to Argon at High effort', () => {
      // agy 1.3.5 ran the bare `Gemini 4 Argon` at High; agy 1.5.7 rejects that
      // string, so saved selections naming gemini-4-argon land on the High entry.
      const provider = new AntigravityProvider();
      const argon = AntigravityProvider.getModels().find(m => m.id === 'gemini-4-argon-high');
      expect(argon.aliases).toEqual(['gemini-4-argon']);
      expect(provider._resolveCliModel('gemini-4-argon')).toBe('gemini-4-argon-high');
      expect(AntigravityProvider.getModels().map(m => m.id)).not.toContain('gemini-4-argon');
    });

    it('should resolve the bare gemini-4-neon id to Neon at High effort', () => {
      // Saved selections naming the bare slug have always run High.
      const provider = new AntigravityProvider();
      const neon = AntigravityProvider.getModels().find(m => m.id === 'gemini-4-neon-high');
      expect(neon.aliases).toEqual(['gemini-4-neon']);
      expect(provider._resolveCliModel('gemini-4-neon')).toBe('gemini-4-neon-high');
      expect(AntigravityProvider.getModels().map(m => m.id)).not.toContain('gemini-4-neon');
    });

    it('should not build in the Orchestrator composite entries', () => {
      const allIds = AntigravityProvider.getModels().flatMap(m => [m.id, ...(m.aliases || [])]);
      for (const id of ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-g1-pro']) {
        expect(allIds).not.toContain(id);
      }
    });

    it('should mark exactly one model (gemini-4-hydrogen-high) as default', () => {
      const models = AntigravityProvider.getModels();
      const defaults = models.filter(m => m.default === true);
      expect(defaults.length).toBe(1);
      expect(defaults[0].id).toBe('gemini-4-hydrogen-high');
      expect(defaults[0].tier).toBe('thorough');
      expect(defaults[0].badge).toBe('Recommended');
      expect(defaults[0].badgeClass).toBe('badge-recommended');
    });

    it('should offer Hydrogen and Neon at medium effort in the balanced tier', () => {
      const balanced = AntigravityProvider.getModels().filter(m => m.tier === 'balanced');
      expect(balanced.map(m => m.id)).toEqual(['gemini-4-hydrogen-medium', 'gemini-4-neon-medium']);
      for (const model of balanced) {
        expect(model.badgeClass).toBe('badge-balanced');
      }
    });

    it('should return install instructions with the antigravity install script', () => {
      const instructions = AntigravityProvider.getInstallInstructions();
      expect(instructions).toContain('curl -fsSL https://antigravity.google/cli/install.sh');
    });
  });

  describe('constructor: command precedence and shell mode', () => {
    it('should create instance with default model', () => {
      const provider = new AntigravityProvider();
      expect(provider.model).toBe('gemini-4-hydrogen-high');
    });

    it('should create instance with a specified model', () => {
      const provider = new AntigravityProvider('gemini-4-hydrogen-xhigh');
      expect(provider.model).toBe('gemini-4-hydrogen-xhigh');
    });

    it('should use the default `agy` command with no shell', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      expect(provider.agyCmd).toBe('agy');
      expect(provider.useShell).toBe(false);
    });

    it('should respect the PAIR_REVIEW_ANTIGRAVITY_CMD environment variable', () => {
      process.env.PAIR_REVIEW_ANTIGRAVITY_CMD = '/custom/agy';
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      expect(provider.agyCmd).toBe('/custom/agy');
    });

    it('should use a config command over the default', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        command: '/path/to/agy'
      });
      expect(provider.agyCmd).toBe('/path/to/agy');
    });

    it('should prefer ENV command over config command (ENV > config > default)', () => {
      process.env.PAIR_REVIEW_ANTIGRAVITY_CMD = '/env/agy';
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        command: '/config/agy'
      });
      expect(provider.agyCmd).toBe('/env/agy');
    });

    it('should use shell mode for a multi-word command', () => {
      process.env.PAIR_REVIEW_ANTIGRAVITY_CMD = 'devx agy';
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      expect(provider.useShell).toBe(true);
      expect(provider.agyCmd).toBe('devx agy');
    });

    it('should merge env from provider config', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        env: { CUSTOM_VAR: 'value' }
      });
      expect(provider.extraEnv).toEqual({ CUSTOM_VAR: 'value' });
    });

    it('should merge model-specific env over provider env', () => {
      const provider = new AntigravityProvider('gemini-4-argon-high', {
        env: { VAR1: 'provider' },
        models: [
          { id: 'gemini-4-argon-high', env: { VAR1: 'model', VAR2: 'extra' } }
        ]
      });
      expect(provider.extraEnv.VAR1).toBe('model');
      expect(provider.extraEnv.VAR2).toBe('extra');
    });

    it('should merge model env for a model referenced by a built-in alias', () => {
      // Regression: the constructor once matched by id only, so requesting the
      // model via its alias silently dropped the override's env.
      const provider = new AntigravityProvider('gemini-3.5-flash-high', {
        env: { SHARED: 'provider' },
        models: [
          { id: 'gemini-4-hydrogen-high', env: { SHARED: 'model', MODEL_ONLY: 'yes' } }
        ]
      });
      expect(provider.extraEnv.SHARED).toBe('model');
      expect(provider.extraEnv.MODEL_ONLY).toBe('yes');
    });
  });

  describe('_resolveCliModel', () => {
    it('should resolve every retired Flash id to Hydrogen at the same effort', () => {
      // Saved councils/configs naming a Flash id must keep running.
      const provider = new AntigravityProvider();
      const expected = {
        'gemini-3.8-flash-high': 'gemini-4-hydrogen-high',
        'gemini-3.5-flash-high': 'gemini-4-hydrogen-high',
        'gemini-3.8-flash-medium': 'gemini-4-hydrogen-medium',
        'gemini-3.8-flash-low': 'gemini-4-hydrogen-low',
        'gemini-3.8-flash': 'gemini-4-hydrogen-low',
        'gemini-3.5-flash-low': 'gemini-4-hydrogen-low',
        'gemini-3.5-flash': 'gemini-4-hydrogen-low'
      };
      for (const [retired, id] of Object.entries(expected)) {
        expect(provider._resolveCliModel(retired)).toBe(id);
      }
    });

    it('should keep every alias unique across the built-in models', () => {
      const all = AntigravityProvider.getModels().flatMap(m => [m.id, ...(m.aliases || [])]);
      expect(new Set(all).size).toBe(all.length);
    });

    it('should not expose a retired Flash id as a canonical model', () => {
      const ids = AntigravityProvider.getModels().map(m => m.id);
      expect(ids.some(id => id.includes('flash'))).toBe(false);
    });

    it('should return an unknown id unchanged (agy exits 1 with its model listing)', () => {
      const provider = new AntigravityProvider();
      expect(provider._resolveCliModel('some-unknown-model')).toBe('some-unknown-model');
    });

    it('should prefer a config-provided cliName over the built-in', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        models: [
          { id: 'gemini-3.8-flash-medium', cliName: 'Custom Display Name' }
        ]
      });
      expect(provider._resolveCliModel('gemini-3.8-flash-medium')).toBe('Custom Display Name');
    });

    it('should honor the shared `cli_model` contract for config overrides', () => {
      // Users follow the documented custom-model shape (cli_model), not the
      // internal cliName. That exact string must reach `agy --model`.
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        models: [
          { id: 'gemini-3.8-flash-medium', cli_model: 'gemini-4-carbon-high' }
        ]
      });
      expect(provider._resolveCliModel('gemini-3.8-flash-medium')).toBe('gemini-4-carbon-high');
    });

    it('should prefer `cli_model` over `cliName` when a config override sets both', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        models: [
          { id: 'gemini-3.8-flash-medium', cli_model: 'From cli_model', cliName: 'From cliName' }
        ]
      });
      expect(provider._resolveCliModel('gemini-3.8-flash-medium')).toBe('From cli_model');
    });

    it('should resolve a config override targeted by canonical id when requested via a built-in alias', () => {
      const provider = new AntigravityProvider('gemini-3.5-flash-high', {
        models: [
          { id: 'gemini-4-hydrogen-high', cli_model: 'Overridden Via Alias' }
        ]
      });
      // gemini-3.5-flash-high is an alias of gemini-4-hydrogen-high; the override
      // on the canonical id must still win.
      expect(provider._resolveCliModel('gemini-3.5-flash-high')).toBe('Overridden Via Alias');
    });
  });

  describe('_composeArgs', () => {
    it('should include --print-timeout and --model <id>, and no -p (agy would ignore stdin)', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const args = provider._composeArgs({
        model: 'gemini-3.8-flash-medium',
        printTimeoutSecs: 120
      });

      const timeoutIdx = args.indexOf('--print-timeout');
      expect(timeoutIdx).toBeGreaterThanOrEqual(0);
      expect(args[timeoutIdx + 1]).toBe('120s');

      const modelIdx = args.indexOf('--model');
      expect(modelIdx).toBeGreaterThanOrEqual(0);
      expect(args[modelIdx + 1]).toBe('gemini-4-hydrogen-medium');

      expect(args).not.toContain('-p');
    });

    it('should add --dangerously-skip-permissions when agentic:true', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const args = provider._composeArgs({
        model: 'gemini-3.8-flash-medium',
        printTimeoutSecs: 60,
        agentic: true
      });
      expect(args).toContain('--dangerously-skip-permissions');
      expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
    });

    it('should NOT add --dangerously-skip-permissions when agentic:false (extraction)', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const args = provider._composeArgs({
        model: 'gemini-3.8-flash-medium',
        printTimeoutSecs: 60,
        agentic: false
      });
      expect(args).not.toContain('--dangerously-skip-permissions');
      expect(args).not.toContain('--output-format');
    });

    it('should default agentic to false when omitted', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const args = provider._composeArgs({
        model: 'gemini-3.8-flash-medium',
        printTimeoutSecs: 60
      });
      expect(args).not.toContain('--dangerously-skip-permissions');
    });

    it('should merge provider-level and per-model extra_args (provider before model)', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        extra_args: ['--provider-flag'],
        models: [
          { id: 'gemini-3.8-flash-medium', extra_args: ['--model-flag'] }
        ]
      });
      const args = provider._composeArgs({
        model: 'gemini-3.8-flash-medium',
        printTimeoutSecs: 60
      });
      expect(args).toContain('--provider-flag');
      expect(args).toContain('--model-flag');
      expect(args.indexOf('--provider-flag')).toBeLessThan(args.indexOf('--model-flag'));
    });

    it('should merge per-model extra_args for a model referenced by a built-in alias', () => {
      // Same alias-consistency guarantee as _resolveCliModel: an override keyed
      // on the canonical id must apply when the model is requested via its alias.
      const provider = new AntigravityProvider('gemini-3.5-flash-high', {
        models: [
          { id: 'gemini-4-hydrogen-high', extra_args: ['--model-flag'] }
        ]
      });
      const args = provider._composeArgs({
        model: 'gemini-3.5-flash-high',
        printTimeoutSecs: 60
      });
      expect(args).toContain('--model-flag');
    });
  });

  describe('execute', () => {
    it('should write the directive and the FULL prompt to stdin and resolve the parsed JSON on exit 0', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const registerProcess = vi.fn();
      const promise = provider.execute('THE FULL PROMPT', {
        analysisId: 'a1',
        registerProcess
      });

      child.stdout.emit('data', Buffer.from('{"suggestions":[{"id":1}]}'));
      child.emit('close', 0);

      const result = await promise;
      expect(result).toEqual({ suggestions: [{ id: 1 }] });

      // Prompt travels via stdin, not argv.
      expect(child.stdin.write).toHaveBeenCalledTimes(1);
      const input = child.stdin.write.mock.calls[0][0];
      expect(input).toMatch(/^Perform the code-review task described below\./);
      expect(input.endsWith('\n\nTHE FULL PROMPT')).toBe(true);
      expect(child.stdin.end).toHaveBeenCalled();

      // Process registered for cancellation.
      expect(registerProcess).toHaveBeenCalledWith('a1', child);

      // argv carries the agentic flag but no -p, which would make agy ignore stdin.
      const [command, args] = mockSpawn.mock.calls[0];
      expect(command).toBe('agy');
      expect(args).toContain('--dangerously-skip-permissions');
      expect(args).not.toContain('-p');
      const modelIdx = args.indexOf('--model');
      expect(args[modelIdx + 1]).toBe('gemini-4-hydrogen-medium');
    });

    it('should warn when the input is over the size agy delivers whole, counted in bytes', async () => {
      // Spy on the required instance: vi.mock does not reach the provider's
      // CommonJS require of the logger.
      const warnSpy = vi.spyOn(require('../../src/utils/logger'), 'warn').mockImplementation(() => {});
      const sizeWarnings = async (prompt) => {
        warnSpy.mockClear();
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);
        const promise = new AntigravityProvider().execute(prompt, {});
        child.stdout.emit('data', Buffer.from('{"suggestions":[]}'));
        child.emit('close', 0);
        await promise;
        return warnSpy.mock.calls.filter(([msg]) => String(msg).includes('can cut off messages'));
      };
      try {
        // The limit applies to the whole input, directive included.
        const room = 182000 - Buffer.byteLength(new AntigravityProvider().getAnalysisInput(''));
        expect(await sizeWarnings('x'.repeat(room))).toHaveLength(0);
        expect(await sizeWarnings('x'.repeat(room + 1))).toHaveLength(1);
        // 100,000 characters, 200,000 bytes.
        expect(await sizeWarnings('é'.repeat(100000))).toHaveLength(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('should reject when the CLI exits non-zero', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const promise = provider.execute('prompt', {});
      const assertion = expect(promise).rejects.toThrow(/exited with code 2/);

      child.stderr.emit('data', Buffer.from('boom'));
      child.emit('close', 2);

      await assertion;
    });

    it('should reject with install instructions when the binary is missing (ENOENT)', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const promise = provider.execute('prompt', {});
      const assertion = expect(promise).rejects.toThrow(/antigravity\.google\/cli\/install\.sh/);

      const err = new Error('spawn agy ENOENT');
      err.code = 'ENOENT';
      child.emit('error', err);

      await assertion;
    });

    it('should reject when the process times out', async () => {
      vi.useFakeTimers();
      try {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        const promise = provider.execute('prompt', { timeout: 5000 });
        const assertion = expect(promise).rejects.toThrow(/timed out after 5000ms/);

        // agy owns the 5000ms budget via --print-timeout; the JS backstop fires
        // 15s later (TIMEOUT_BACKSTOP_GRACE_MS). Before the backstop the promise
        // stays pending and the child is alive.
        vi.advanceTimersByTime(5000 + 15000 - 1);
        expect(child.kill).not.toHaveBeenCalled();

        // Crossing the backstop kills the child and rejects.
        vi.advanceTimersByTime(2);
        expect(child.kill).toHaveBeenCalledWith('SIGTERM');

        await assertion;
      } finally {
        vi.useRealTimers();
      }
    });

    it('maps the caller (council/advanced) timeout budget to agy --print-timeout', () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const promise = provider.execute('prompt', { timeout: 120000 });
      promise.catch(() => {}); // settled below; swallow the cleanup rejection

      // spawn() is called synchronously, so the argv is available immediately.
      const [, args] = mockSpawn.mock.calls[0];
      const idx = args.indexOf('--print-timeout');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('120s'); // 120000ms budget -> 120s

      // Settle the promise so no backstop timer is left pending.
      child.emit('error', new Error('cleanup'));
    });

    describe('stream-json output', () => {
      const stepLine = (step_update) => `${JSON.stringify({ event: 'step_update', step_update })}\n`;
      const resultLine = (result) => `${JSON.stringify({ event: 'result', result })}\n`;
      const start = (options = {}) => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);
        return { child, promise: new AntigravityProvider().execute('prompt', options) };
      };

      it('reports progress during the run and resolves the answer of the result event', async () => {
        const events = [];
        const { child, promise } = start({ cwd: '/work', onStreamEvent: (event) => events.push(event) });
        const [, args] = mockSpawn.mock.calls[0];
        expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');

        const toolLine = stepLine({
          step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'view_file',
          tool_info: { name: 'view_file', parameters: { AbsolutePath: '/work/src/a.js' } }
        });
        // A line can arrive in two chunks.
        child.stdout.emit('data', Buffer.from(toolLine.slice(0, 40)));
        expect(events).toEqual([]);
        child.stdout.emit('data', Buffer.from(toolLine.slice(40)));
        expect(events).toMatchObject([{ type: 'tool_use', text: 'view_file: src/a.js' }]);

        const answer = '{"suggestions":[{"id":1,"description":"line\\nbreak"}]}';
        child.stdout.emit('data', Buffer.from(stepLine({ step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: answer })));
        child.stdout.emit('data', Buffer.from(resultLine({ status: 'SUCCESS', response: answer })));
        child.emit('close', 0);

        expect(await promise).toEqual({ suggestions: [{ id: 1, description: 'line\nbreak' }] });
        expect(events.map((event) => event.type)).toEqual(['tool_use', 'assistant_text']);
      });

      it('joins the streamed fragments when no result event arrives', async () => {
        const { child, promise } = start();
        child.stdout.emit('data', Buffer.from(
          stepLine({ step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: '{"sugges' }) +
          stepLine({ step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'tions":[]}' })
        ));
        child.emit('close', 0);
        expect(await promise).toEqual({ suggestions: [] });
      });

      it('gives the LLM fallback the answer text, not the event lines', async () => {
        const spy = vi.spyOn(AntigravityProvider.prototype, 'extractJSONWithLLM')
          .mockResolvedValue({ success: true, data: { suggestions: [] } });
        try {
          const { child, promise } = start();
          child.stdout.emit('data', Buffer.from(resultLine({ status: 'SUCCESS', response: 'I found nothing.' })));
          child.emit('close', 0);
          await promise;
          expect(spy.mock.calls[0][0]).toBe('I found nothing.');
        } finally {
          spy.mockRestore();
        }
      });

      it('uses only the last response step when no result event arrives', async () => {
        const { child, promise } = start();
        child.stdout.emit('data', Buffer.from(
          stepLine({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '```json\n{"example":true}\n```' }) +
          stepLine({ step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '{"suggestions":[]}' })
        ));
        child.emit('close', 0);
        expect(await promise).toEqual({ suggestions: [] });
      });

      it('rejects instead of using an earlier remark when the last response step is blank', async () => {
        const { child, promise } = start();
        const assertion = expect(promise).rejects.toThrow(/returned no answer/);
        child.stdout.emit('data', Buffer.from(
          stepLine({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '{"example":true}' }) +
          stepLine({ step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '\n' }) +
          resultLine({ status: 'SUCCESS', response: '' })
        ));
        child.emit('close', 0);
        await assertion;
      });

      it.each([
        ['no result event', ''],
        ['a SUCCESS result with an empty response', resultLine({ status: 'SUCCESS', response: '' })]
      ])('rejects instead of using a remark made before a tool call, with %s', async (_name, ending) => {
        const { child, promise } = start();
        const assertion = expect(promise).rejects.toThrow(/returned no answer/);
        child.stdout.emit('data', Buffer.from(
          stepLine({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '`handler() {}` is empty, next I will run the tests' }) +
          stepLine({ step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command' }) +
          ending
        ));
        child.emit('close', 0);
        await assertion;
      });

      it('keeps the last answer when an earlier tool step or a checkpoint is reported after it', async () => {
        const { child, promise } = start();
        child.stdout.emit('data', Buffer.from(
          stepLine({ step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' }) +
          stepLine({ step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '{"suggestions":[]}' }) +
          stepLine({ step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command' }) +
          stepLine({ step_index: 4, state: 'DONE', step_type: 'checkpoint' })
        ));
        child.emit('close', 0);
        expect(await promise).toEqual({ suggestions: [] });
      });

      it('keeps a character that is split across two chunks', async () => {
        const { child, promise } = start();
        const bytes = Buffer.from(resultLine({ status: 'SUCCESS', response: '{"summary":"é"}' }));
        const cut = bytes.indexOf(Buffer.from('é')) + 1;
        child.stdout.emit('data', bytes.subarray(0, cut));
        child.stdout.emit('data', bytes.subarray(cut));
        child.emit('close', 0);
        expect(await promise).toEqual({ summary: 'é' });
      });

      it.each([
        ['no answer', { status: 'ERROR', response: '', error: 'quota exceeded' }, /no answer: quota exceeded/],
        ['an unparseable partial answer', { status: 'ERROR', response: 'I was about to', error: 'quota exceeded' }, /failed: quota exceeded/],
        ['a partial answer with braces in it', { status: 'ERROR', response: 'handler() {} is empty, next I will', error: 'quota exceeded' }, /failed: quota exceeded/],
        ['a bare JSON value', { status: 'ERROR', response: '42', error: 'quota exceeded' }, /failed: quota exceeded/],
        ['a bare array', { status: 'ERROR', response: '[]', error: 'quota exceeded' }, /failed: quota exceeded/],
        ['a fenced array', { status: 'ERROR', response: '```json\n[]\n```', error: 'quota exceeded' }, /failed: quota exceeded/],
        ['a status only', { status: 'INTERRUPTED', response: '' }, /no answer: run ended with status INTERRUPTED/],
        ['a response that is not text', { status: 'SUCCESS', response: { odd: true } }, /returned no answer/]
      ])('rejects with the reason, without LLM extraction, when a run exits 0 with %s', async (_name, result, message) => {
        const spy = vi.spyOn(AntigravityProvider.prototype, 'extractJSONWithLLM');
        try {
          const { child, promise } = start();
          const assertion = expect(promise).rejects.toThrow(message);
          child.stdout.emit('data', Buffer.from(resultLine(result)));
          child.emit('close', 0);
          await assertion;
          expect(spy).not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      });

      it.each(['{"suggestions":[]}', '```json\n{"suggestions":[]}\n```\n'])('keeps a complete answer that agy reports with an error: %j', async (response) => {
        const { child, promise } = start();
        child.stdout.emit('data', Buffer.from(resultLine({ status: 'ERROR', response, error: 'first attempt failed' })));
        child.emit('close', 0);
        expect(await promise).toEqual({ suggestions: [] });
      });

      it('reports stderr and the error of the result event when a run fails', async () => {
        const { child, promise } = start();
        const assertion = expect(promise).rejects.toThrow(/exited with code 1: a notice; invalid model selection/);
        child.stderr.emit('data', Buffer.from('a notice\n'));
        child.stdout.emit('data', Buffer.from(resultLine({ status: 'ERROR', response: '', error: 'invalid model selection' })));
        child.emit('close', 1);
        await assertion;
      });
    });

    // The answer is free text, so extractJSON can fail and the LLM-extraction
    // fallback is a COMMON production path — its three
    // resolutions are the graceful-degradation contract analyzer.js relies on.
    describe('LLM-extraction fallback', () => {
      const PLAIN = 'agy says: I reviewed the code and found nothing. No JSON here at all.';

      it('resolves the extracted data when the LLM fallback succeeds', async () => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        const spy = vi.spyOn(provider, 'extractJSONWithLLM')
          .mockResolvedValue({ success: true, data: { suggestions: [{ id: 7 }] } });

        const promise = provider.execute('prompt', {});
        child.stdout.emit('data', Buffer.from(PLAIN));
        child.emit('close', 0);

        expect(await promise).toEqual({ suggestions: [{ id: 7 }] });
        // The fallback receives the raw stdout to reformat.
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toBe(PLAIN);
      });

      it('resolves {raw, parsed:false} when the LLM fallback also fails', async () => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        vi.spyOn(provider, 'extractJSONWithLLM')
          .mockResolvedValue({ success: false, error: 'still no json' });

        const promise = provider.execute('prompt', {});
        child.stdout.emit('data', Buffer.from(PLAIN));
        child.emit('close', 0);

        expect(await promise).toEqual({ raw: PLAIN, parsed: false });
      });

      it('resolves {raw, parsed:false} when the LLM fallback throws', async () => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        vi.spyOn(provider, 'extractJSONWithLLM')
          .mockRejectedValue(new Error('extractor blew up'));

        const promise = provider.execute('prompt', {});
        child.stdout.emit('data', Buffer.from(PLAIN));
        child.emit('close', 0);

        expect(await promise).toEqual({ raw: PLAIN, parsed: false });
      });

      it('disarms the process backstop before the fallback so a slow extraction cannot spuriously reject', async () => {
        vi.useFakeTimers();
        try {
          const child = createMockChild();
          mockSpawn.mockReturnValue(child);

          const provider = new AntigravityProvider('gemini-3.8-flash-medium');
          // A fallback that runs LONGER than the whole agy budget would trip the
          // backstop if it were still armed. It must not.
          let resolveExtraction;
          vi.spyOn(provider, 'extractJSONWithLLM').mockImplementation(
            () => new Promise((res) => { resolveExtraction = res; })
          );

          const promise = provider.execute('prompt', { timeout: 5000 });
          child.stdout.emit('data', Buffer.from(PLAIN));
          child.emit('close', 0); // clean exit -> backstop should be cleared here

          // Advance well past budget + grace; a still-armed backstop would fire.
          vi.advanceTimersByTime(5000 + 15000 + 10000);
          expect(child.kill).not.toHaveBeenCalled();

          resolveExtraction({ success: true, data: { ok: true } });
          expect(await promise).toEqual({ ok: true });
        } finally {
          vi.useRealTimers();
        }
      });

      it('forwards the abort signal so the extraction spawn can be killed, not merely abandoned', async () => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        const spy = vi.spyOn(provider, 'extractJSONWithLLM')
          .mockResolvedValue({ success: true, data: { suggestions: [] } });
        const controller = new AbortController();

        const promise = provider.execute('prompt', { abortSignal: controller.signal });
        child.stdout.emit('data', Buffer.from(PLAIN));
        child.emit('close', 0);

        expect(await promise).toEqual({ suggestions: [] });
        // Without the signal the extraction child outlives a cancel until its
        // own 60s timeout.
        expect(spy).toHaveBeenCalledWith(PLAIN, expect.objectContaining({ abortSignal: controller.signal }));
      });

      it('reports a cancel that lands while the fallback is still running', async () => {
        // agy has already exited by this point, so the abort wiring only kills
        // something already dead. Without the post-await re-check a cancelled
        // analysis would settle with a normal result.
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        const controller = new AbortController();
        vi.spyOn(provider, 'extractJSONWithLLM').mockImplementation(async () => {
          controller.abort();
          return { success: true, data: { suggestions: [{ id: 1 }] } };
        });

        const promise = provider.execute('prompt', { abortSignal: controller.signal });
        const failure = promise.then(() => null, (err) => err);
        child.stdout.emit('data', Buffer.from(PLAIN));
        child.emit('close', 0);

        const error = await failure;
        expect(error).toBeInstanceOf(Error);
        expect(error.name).toBe('AbortError');
        expect(error.isCancellation).toBe(true);
        expect(error.message).toMatch(/Cancelled by user/);
      });

      it('treats an abort that kills the extraction spawn as a cancel, not a parse failure', async () => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        const controller = new AbortController();
        vi.spyOn(provider, 'extractJSONWithLLM').mockImplementation(async () => {
          controller.abort();
          throw new Error('spawn terminated by SIGTERM');
        });

        const promise = provider.execute('prompt', { abortSignal: controller.signal });
        const failure = promise.then(() => null, (err) => err);
        child.stdout.emit('data', Buffer.from(PLAIN));
        child.emit('close', 0);

        const error = await failure;
        expect(error.name).toBe('AbortError');
        expect(error.isCancellation).toBe(true);
      });
    });

    // The two cancellation paths intentionally reject with DIFFERENT error
    // classes; downstream cancel handling branches on the type, so assert the
    // class, not merely that it rejected.
    describe('cancellation', () => {
      it('rejects with an AbortError and detaches the abort listener when the signal aborts', async () => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        const promise = provider.execute('prompt', { abortSignal: controller.signal });

        // Abort mid-flight; the wiring SIGTERMs the child, which then exits 143.
        controller.abort();
        expect(child.kill).toHaveBeenCalledWith('SIGTERM');
        child.emit('close', 143);

        await expect(promise).rejects.toMatchObject({ name: 'AbortError', isCancellation: true });
        // settle() must detach the abort listener so it never outlives the process.
        expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
      });

      it('rejects with a CancellationError when the analysis was cancelled and the CLI is SIGTERMed', async () => {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const analysisId = 'antigravity-cancel-test';
        activeAnalyses.set(analysisId, { status: 'cancelled' });
        try {
          const provider = new AntigravityProvider('gemini-3.8-flash-medium');
          const promise = provider.execute('prompt', { analysisId });

          // SIGTERM exit code (143) + a cancelled analysis => CancellationError.
          child.emit('close', 143);

          await expect(promise).rejects.toBeInstanceOf(CancellationError);
        } finally {
          activeAnalyses.delete(analysisId);
        }
      });
    });
  });

  describe('getExtractionConfig', () => {
    it('should deliver the prompt via stdin, with no -p', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const config = provider.getExtractionConfig('gemini-3.8-flash-low');

      expect(config.command).toBe('agy');
      expect(config.useShell).toBe(false);
      expect(config.promptViaStdin).toBe(true);

      expect(config.args).not.toContain('-p');

      // A saved Flash id resolves to the fast-tier Hydrogen id.
      const modelIdx = config.args.indexOf('--model');
      expect(config.args[modelIdx + 1]).toBe('gemini-4-hydrogen-low');
    });

    it('budgets --print-timeout just under the base-class extraction cap', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const config = provider.getExtractionConfig('gemini-3.5-flash-low');

      const timeoutIdx = config.args.indexOf('--print-timeout');
      expect(timeoutIdx).toBeGreaterThanOrEqual(0);
      // agy must self-terminate (with its own error output) before the base
      // class LLM_EXTRACTION_TIMEOUT_MS (300s) kills it from outside.
      expect(config.args[timeoutIdx + 1]).toBe('295s');
      const capSecs = LLM_EXTRACTION_TIMEOUT_MS / 1000;
      expect(parseInt(config.args[timeoutIdx + 1], 10)).toBeLessThan(capSecs);
    });

    it('should NOT enable tools for extraction (no --dangerously-skip-permissions)', () => {
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const config = provider.getExtractionConfig('gemini-3.8-flash-low');
      expect(config.args).not.toContain('--dangerously-skip-permissions');
    });

    it('should use shell mode for a multi-word command', () => {
      process.env.PAIR_REVIEW_ANTIGRAVITY_CMD = 'docker run agy';
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const config = provider.getExtractionConfig('gemini-3.8-flash-low');

      expect(config.useShell).toBe(true);
      expect(config.command).toContain('docker run agy');
      expect(config.args).toEqual([]);
    });

    it('should return the merged env so the LLM fallback runs with the same environment as analysis', () => {
      // The base class spreads getExtractionConfig().env into the fallback
      // spawn. The answer is free text, so that fallback is a
      // COMMON path — dropping env here would silently run it unconfigured.
      const provider = new AntigravityProvider('gemini-3.8-flash-medium', {
        env: { PROVIDER_VAR: 'p' },
        models: [
          { id: 'gemini-3.8-flash-low', env: { MODEL_VAR: 'm' } }
        ]
      });
      const config = provider.getExtractionConfig('gemini-3.8-flash-low');
      expect(config.env).toBeTruthy();
      expect(config.env.PROVIDER_VAR).toBe('p');
      expect(config.env.MODEL_VAR).toBe('m');
    });

    it('should resolve env for the EXTRACTION model, not the analysis model', () => {
      // getExtractionConfig(model) can receive a different fast-tier model than
      // this.model; env must follow the argument, not the constructor's model.
      const provider = new AntigravityProvider('gemini-4-argon-high', {
        models: [
          { id: 'gemini-4-argon-high', env: { ANALYSIS_ONLY: 'a' } },
          { id: 'gemini-3.8-flash-low', env: { EXTRACT_ONLY: 'e' } }
        ]
      });
      const config = provider.getExtractionConfig('gemini-3.8-flash-low');
      expect(config.env.EXTRACT_ONLY).toBe('e');
      expect(config.env.ANALYSIS_ONLY).toBeUndefined();
    });
  });

  describe('getAnalysisSpawnConfig', () => {
    it('returns a spawnable { command: "agy", args } for the default model', () => {
      const provider = new AntigravityProvider();
      const { command, args } = provider.getAnalysisSpawnConfig();

      // command must be a non-empty string — this is exactly the regression the
      // security verifier crashed on (spawn(undefined, undefined)).
      expect(typeof command).toBe('string');
      expect(command).toBe('agy');

      const timeoutIdx = args.indexOf('--print-timeout');
      expect(timeoutIdx).toBeGreaterThanOrEqual(0);
      expect(args[timeoutIdx + 1]).toBe('60s');

      const modelIdx = args.indexOf('--model');
      expect(modelIdx).toBeGreaterThanOrEqual(0);
      expect(args[modelIdx + 1]).toBe('gemini-4-hydrogen-high');

      // Analysis path enables the agentic tool loop.
      expect(args).toContain('--dangerously-skip-permissions');

      expect(args).not.toContain('-p');

      // The directive goes ahead of the prompt on stdin. It defers access rules to the task instructions rather than
      // stating its own — a hardcoded "never modify" here contradicted the
      // thorough tier's environment-conditional execution policy (2026-08-19).
      const input = provider.getAnalysisInput('TEST PROMPT');
      expect(input).toContain('Follow the access and leave-no-trace rules stated in the task instructions');
      expect(input).not.toContain('Never create, modify, or delete files');
      expect(input.endsWith('TEST PROMPT')).toBe(true);
    });

    it('honors a custom printTimeoutSecs argument', () => {
      const provider = new AntigravityProvider();
      const { args } = provider.getAnalysisSpawnConfig(120);

      const timeoutIdx = args.indexOf('--print-timeout');
      expect(timeoutIdx).toBeGreaterThanOrEqual(0);
      expect(args[timeoutIdx + 1]).toBe('120s');
    });

    it('shell-wraps a multi-word command and returns empty args', () => {
      process.env.PAIR_REVIEW_ANTIGRAVITY_CMD = 'docker run agy';
      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const { command, args } = provider.getAnalysisSpawnConfig();

      expect(command).toContain('docker run agy');
      expect(args).toEqual([]);
      // Even shell-wrapped, command is a non-empty string.
      expect(command.trim()).not.toBe('');
    });
  });

  describe('testAvailability', () => {
    it('should resolve true when `agy --version` exits 0 with a dotted version', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const promise = provider.testAvailability(5000);

      child.stdout.emit('data', Buffer.from('1.0.16\n'));
      child.emit('close', 0);

      expect(await promise).toBe(true);
    });

    it('should resolve false when the version probe errors (ENOENT)', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new AntigravityProvider('gemini-3.8-flash-medium');
      const promise = provider.testAvailability(5000);

      const err = new Error('spawn agy ENOENT');
      err.code = 'ENOENT';
      child.emit('error', err);

      expect(await promise).toBe(false);
    });

    it('should resolve false and kill the child when the probe times out', async () => {
      vi.useFakeTimers();
      try {
        const child = createMockChild();
        mockSpawn.mockReturnValue(child);

        const provider = new AntigravityProvider('gemini-3.8-flash-medium');
        const promise = provider.testAvailability(5000);

        let settled = false;
        promise.then(() => { settled = true; });

        vi.advanceTimersByTime(4999);
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(child.kill).not.toHaveBeenCalled();

        vi.advanceTimersByTime(2);
        expect(await promise).toBe(false);
        expect(child.kill).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('provider registration', () => {
    it('should be registered under the id `antigravity`', () => {
      const { getProviderClass } = require('../../src/ai/provider');
      expect(getProviderClass('antigravity')).toBe(AntigravityProvider);
    });

    it('should be listed in the registered provider ids', () => {
      const { getRegisteredProviderIds } = require('../../src/ai/provider');
      expect(getRegisteredProviderIds()).toContain('antigravity');
    });
  });
});
