// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

/**
 * Unit tests for OpenCodeProvider
 *
 * These tests focus on static methods, constructor behavior, response parsing,
 * and streaming line logging without requiring actual CLI processes.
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
const mockSpawn = vi.spyOn(require('child_process'), 'spawn');

// Import after mocks are set up
const OpenCodeProvider = require('../../src/ai/opencode-provider');

describe('OpenCodeProvider', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset environment for each test
    delete process.env.PAIR_REVIEW_OPENCODE_CMD;
    // CLI versions are recorded per command for the process lifetime.
    OpenCodeProvider._resetCliVersions();
  });

  afterEach(() => {
    // Restore original environment
    process.env = { ...originalEnv };
  });

  describe('testAvailability', () => {
    it('kills the child and resolves false when the probe exceeds timeoutMs', async () => {
      const { EventEmitter } = require('events');
      vi.useFakeTimers();
      try {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        // A hung CLI has a real pid; killChildSafely skips pidless children.
        child.pid = 4242;
        child.kill = vi.fn();
        mockSpawn.mockReturnValue(child);

        const provider = new OpenCodeProvider('anthropic/claude-sonnet-4');
        const p = provider.testAvailability(5000);

        let settled = false;
        p.then(() => { settled = true; });

        // Before the configured timeout the probe is still pending.
        vi.advanceTimersByTime(4999);
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(child.kill).not.toHaveBeenCalled();

        // Crossing the timeout kills the child and resolves false.
        vi.advanceTimersByTime(2);
        expect(await p).toBe(false);
        expect(child.kill).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('clears the timeout when the probe succeeds', async () => {
      const { EventEmitter } = require('events');
      vi.useFakeTimers();
      try {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        // pid set so "kill not called" proves the timer was cleared rather
        // than passing vacuously via killChildSafely's pidless guard.
        child.pid = 4242;
        child.kill = vi.fn();
        mockSpawn.mockReturnValue(child);

        const provider = new OpenCodeProvider('anthropic/claude-sonnet-4');
        const p = provider.testAvailability(5000);

        child.emit('close', 0);
        expect(await p).toBe(true);

        // The timer was cleared, so advancing past it does not kill anything.
        vi.advanceTimersByTime(10000);
        expect(child.kill).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('static methods', () => {
    it('should return correct provider name', () => {
      expect(OpenCodeProvider.getProviderName()).toBe('OpenCode');
    });

    it('should return correct provider ID', () => {
      expect(OpenCodeProvider.getProviderId()).toBe('opencode');
    });

    it('should return null as default model (requires config)', () => {
      expect(OpenCodeProvider.getDefaultModel()).toBe(null);
    });

    it('should return empty models array (requires config)', () => {
      const models = OpenCodeProvider.getModels();
      expect(Array.isArray(models)).toBe(true);
      expect(models).toHaveLength(0);
    });

    it('should return install instructions with opencode.ai', () => {
      const instructions = OpenCodeProvider.getInstallInstructions();
      expect(instructions).toContain('opencode.ai');
      expect(instructions).toContain('curl');
    });
  });

  describe('constructor', () => {
    it('should throw error when no model provided', () => {
      expect(() => new OpenCodeProvider()).toThrow('OpenCode requires a model');
    });

    it('should throw error with null model', () => {
      expect(() => new OpenCodeProvider(null)).toThrow('OpenCode requires a model');
    });

    it('should create instance with specified model', () => {
      const provider = new OpenCodeProvider('anthropic/claude-sonnet-4');
      expect(provider.model).toBe('anthropic/claude-sonnet-4');
    });

    it('should use default opencode command', () => {
      const provider = new OpenCodeProvider('test-model');
      expect(provider.opencodeCmd).toBe('opencode');
      expect(provider.useShell).toBe(false);
    });

    it('should respect PAIR_REVIEW_OPENCODE_CMD environment variable', () => {
      process.env.PAIR_REVIEW_OPENCODE_CMD = '/custom/opencode';
      const provider = new OpenCodeProvider('test-model');
      expect(provider.opencodeCmd).toBe('/custom/opencode');
    });

    it('should use shell mode for multi-word commands', () => {
      process.env.PAIR_REVIEW_OPENCODE_CMD = 'npx opencode';
      const provider = new OpenCodeProvider('test-model');
      expect(provider.opencodeCmd).toBe('npx opencode');
      expect(provider.useShell).toBe(true);
    });

    it('should quote shell-sensitive extra_args in getExtractionConfig shell mode command', () => {
      process.env.PAIR_REVIEW_OPENCODE_CMD = 'devx opencode --';
      const provider = new OpenCodeProvider('test-model', {
        extra_args: ['--flag', 'value(test)']
      });
      // OpenCode builds the full command in getExtractionConfig(), so test via that method
      const config = provider.getExtractionConfig('test-model');
      expect(config.useShell).toBe(true);
      // The extra arg with parentheses should be single-quoted
      expect(config.command).toContain("'value(test)'");
    });

    it('should configure base args correctly', () => {
      const provider = new OpenCodeProvider('anthropic/claude-sonnet-4');
      expect(provider.baseArgs).toContain('run');
      expect(provider.baseArgs).toContain('--model');
      expect(provider.baseArgs).toContain('anthropic/claude-sonnet-4');
      expect(provider.baseArgs).toContain('--format');
      expect(provider.baseArgs).toContain('json');
    });

    it('should merge provider extra_args from config', () => {
      const provider = new OpenCodeProvider('test-model', {
        extra_args: ['--verbose', '--timeout', '60']
      });
      expect(provider.baseArgs).toContain('--verbose');
      expect(provider.baseArgs).toContain('--timeout');
      expect(provider.baseArgs).toContain('60');
    });

    it('should merge model-specific extra_args from config', () => {
      const provider = new OpenCodeProvider('special-model', {
        models: [
          { id: 'special-model', extra_args: ['--special-flag'] }
        ]
      });
      expect(provider.baseArgs).toContain('--special-flag');
    });

    it('should use config command over default', () => {
      const provider = new OpenCodeProvider('test-model', {
        command: '/path/to/opencode'
      });
      expect(provider.opencodeCmd).toBe('/path/to/opencode');
    });

    it('should prefer ENV command over config command', () => {
      process.env.PAIR_REVIEW_OPENCODE_CMD = '/env/opencode';
      const provider = new OpenCodeProvider('test-model', {
        command: '/config/opencode'
      });
      expect(provider.opencodeCmd).toBe('/env/opencode');
    });

    it('should merge env from provider config', () => {
      const provider = new OpenCodeProvider('test-model', {
        env: { CUSTOM_VAR: 'value' }
      });
      expect(provider.extraEnv).toEqual({ CUSTOM_VAR: 'value' });
    });

    it('should merge model-specific env over provider env', () => {
      const provider = new OpenCodeProvider('special-model', {
        env: { VAR1: 'provider' },
        models: [
          { id: 'special-model', env: { VAR1: 'model', VAR2: 'extra' } }
        ]
      });
      expect(provider.extraEnv.VAR1).toBe('model');
      expect(provider.extraEnv.VAR2).toBe('extra');
    });
  });

  describe('parseOpenCodeResponse', () => {
    it('should parse text parts from JSONL', () => {
      const provider = new OpenCodeProvider('test-model');
      const stdout = [
        '{"type":"step_start","timestamp":1234}',
        '{"type":"text","part":{"type":"text","text":"{\\"findings\\":[]}"}}'
      ].join('\n');

      const result = provider.parseOpenCodeResponse(stdout, 1);
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ findings: [] });
    });

    it('should accumulate text from multiple text events', () => {
      const provider = new OpenCodeProvider('test-model');
      const stdout = [
        '{"type":"text","part":{"type":"text","text":"{\\"findi"}}',
        '{"type":"text","part":{"type":"text","text":"ngs\\":[]}"}}',
      ].join('\n');

      const result = provider.parseOpenCodeResponse(stdout, 1);
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ findings: [] });
    });

    it('should handle parts array format', () => {
      const provider = new OpenCodeProvider('test-model');
      const stdout = '{"parts":[{"type":"text","text":"{\\"key\\":\\"value\\"}"}]}';

      const result = provider.parseOpenCodeResponse(stdout, 1);
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ key: 'value' });
    });

    it('should handle content array format', () => {
      const provider = new OpenCodeProvider('test-model');
      const stdout = '{"content":[{"type":"text","text":"{\\"items\\":[1,2,3]}"}]}';

      const result = provider.parseOpenCodeResponse(stdout, 1);
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ items: [1, 2, 3] });
    });

    it('should skip malformed JSONL lines gracefully', () => {
      const provider = new OpenCodeProvider('test-model');
      const stdout = [
        '{"type":"text","part":{"type":"text","text":"{\\"valid\\":true}"}}',
        'not valid json at all',
        '{"type":"step_finish"}'
      ].join('\n');

      const result = provider.parseOpenCodeResponse(stdout, 1);
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ valid: true });
    });

    it('should return failure when no valid JSON in text', () => {
      const provider = new OpenCodeProvider('test-model');
      const stdout = '{"type":"text","part":{"type":"text","text":"Just plain text, no JSON"}}';

      const result = provider.parseOpenCodeResponse(stdout, 1);
      expect(result.success).toBe(false);
    });

    it('should handle empty stdout', () => {
      const provider = new OpenCodeProvider('test-model');
      const result = provider.parseOpenCodeResponse('', 1);
      expect(result.success).toBe(false);
    });

    it('should extract JSON from markdown code blocks', () => {
      const provider = new OpenCodeProvider('test-model');
      const stdout = '{"type":"text","part":{"type":"text","text":"```json\\n{\\"wrapped\\":true}\\n```"}}';

      const result = provider.parseOpenCodeResponse(stdout, 1);
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ wrapped: true });
    });
  });

  describe('logStreamLine', () => {
    let provider;
    const logger = require('../../src/utils/logger');

    beforeEach(() => {
      provider = new OpenCodeProvider('test-model');
      // Reset stream debug state before each test
      logger.setStreamDebugEnabled(false);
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
      const line = '{"type":"step_start","timestamp":1234}';
      // Should complete without throwing
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should not throw when stream debug is enabled', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type":"step_start","timestamp":1234}';
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle step_start events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = '{"type":"step_start","timestamp":1234}';
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle step_finish events with token counts without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'step_finish',
        part: {
          reason: 'stop',
          tokens: { input: 100, output: 50, cache: { read: 25 } }
        }
      });
      expect(() => provider.logStreamLine(line, 2, '[Level 1]')).not.toThrow();
    });

    it('should handle step_finish events without tokens without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'step_finish',
        part: { reason: 'stop' }
      });
      expect(() => provider.logStreamLine(line, 2, '[Level 1]')).not.toThrow();
    });

    it('should handle text events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'text',
        part: { text: 'Some text content here' }
      });
      expect(() => provider.logStreamLine(line, 3, '[Level 2]')).not.toThrow();
    });

    it('should handle long text without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const longText = 'A'.repeat(100);
      const line = JSON.stringify({
        type: 'text',
        part: { text: longText }
      });
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle text with newlines without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'text',
        part: { text: 'Line1\nLine2\nLine3' }
      });
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle empty text events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'text',
        part: { text: '   ' }
      });
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_call events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_call',
        part: { name: 'read_file' }
      });
      expect(() => provider.logStreamLine(line, 5, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_use events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_use',
        part: { name: 'read_file', id: 'toolu_12345678' }
      });
      expect(() => provider.logStreamLine(line, 5, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_call with input arguments without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_call',
        part: {
          name: 'read_file',
          id: 'toolu_abc123',
          input: { file_path: '/path/to/file.js' }
        }
      });
      expect(() => provider.logStreamLine(line, 5, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_call with command input without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_call',
        part: {
          name: 'bash',
          input: { command: 'git diff HEAD~1' }
        }
      });
      expect(() => provider.logStreamLine(line, 5, '[Level 1]')).not.toThrow();
    });

    // OpenCode-specific format tests (part.tool, part.callID, part.state.input)
    it('should handle OpenCode tool_use format with tool field', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_use',
        timestamp: 1234567890,
        sessionID: 'sess_123',
        part: {
          type: 'tool',
          tool: 'read',
          callID: 'call_abc123',
          state: {
            status: 'completed',
            input: { file_path: '/path/to/file.js' }
          }
        }
      });
      // Should not throw and should log with correct tool name
      expect(() => provider.logStreamLine(line, 5, '[Level 1]')).not.toThrow();
    });

    it('should handle OpenCode tool_use format with bash command', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_use',
        timestamp: 1234567890,
        sessionID: 'sess_123',
        part: {
          type: 'tool',
          tool: 'bash',
          callID: 'call_xyz789',
          state: {
            status: 'running',
            input: { command: 'git diff HEAD~1' }
          }
        }
      });
      // Should not throw and should log with correct tool name and command preview
      expect(() => provider.logStreamLine(line, 6, '[Level 1]')).not.toThrow();
    });

    it('should handle OpenCode tool_use format with part.tool precedence', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_use',
        part: {
          tool: 'actual_tool',
          name: 'wrong_name',
          callID: 'call_123'
        }
      });
      // Should not throw - part.tool takes precedence over part.name
      expect(() => provider.logStreamLine(line, 7, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_result events without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_result',
        part: { output: 'some result' }
      });
      expect(() => provider.logStreamLine(line, 6, '[Level 1]')).not.toThrow();
    });

    it('should handle tool_result with error flag without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'tool_result',
        part: {
          tool_use_id: 'toolu_abc123',
          is_error: true,
          output: 'File not found'
        }
      });
      expect(() => provider.logStreamLine(line, 6, '[Level 1]')).not.toThrow();
    });

    it('should handle unknown event types without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({
        type: 'custom_event',
        data: 'something'
      });
      expect(() => provider.logStreamLine(line, 7, '[Level 1]')).not.toThrow();
    });

    it('should handle malformed JSON gracefully without throwing', () => {
      logger.setStreamDebugEnabled(true);
      expect(() => provider.logStreamLine('not json', 1, '[Level 1]')).not.toThrow();
    });

    it('should handle empty line without throwing', () => {
      logger.setStreamDebugEnabled(true);
      expect(() => provider.logStreamLine('', 1, '[Level 1]')).not.toThrow();
    });

    it('should handle event with missing part field without throwing', () => {
      logger.setStreamDebugEnabled(true);
      const line = JSON.stringify({ type: 'text' });
      expect(() => provider.logStreamLine(line, 1, '[Level 1]')).not.toThrow();
    });
  });

  // When the model answers in prose the LLM-extraction fallback runs. A cancel
  // arriving while it is in flight must reject, not be laundered into a normal
  // "unparsed response" result.
  describe('LLM-extraction fallback cancellation', () => {
    const { EventEmitter } = require('events');
    const PROSE = 'I could not analyse this diff.';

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

    beforeEach(() => {
      // These tests are about the run, not the version probe.
      vi.spyOn(OpenCodeProvider.prototype, 'resolveCliVersion').mockResolvedValue({ major: 1, raw: '1.19.5' });
    });

    afterEach(() => {
      OpenCodeProvider.prototype.resolveCliVersion.mockRestore();
    });

    /**
     * Drive execute() to the extraction fallback: opencode exits 0 having
     * emitted assistant text that is not JSON.
     *
     * @param {EventEmitter} child - Fake child returned by the spawn spy
     */
    async function reachExtractionFallback(child) {
      // execute() resolves the CLI version before it spawns.
      await vi.waitFor(() => expect(mockSpawn).toHaveBeenCalled());
      child.stdout.emit('data', JSON.stringify({
        type: 'text',
        part: { type: 'text', text: PROSE }
      }) + '\n');
      child.emit('close', 0);
    }

    it('forwards the abort signal so the extraction spawn can be killed, not merely abandoned', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new OpenCodeProvider('test-model');
      const spy = vi.spyOn(provider, 'extractJSONWithLLM')
        .mockResolvedValue({ success: true, data: { suggestions: [] } });
      const controller = new AbortController();

      const promise = provider.execute('prompt', { abortSignal: controller.signal });
      await reachExtractionFallback(child);

      expect(await promise).toEqual({ suggestions: [] });
      // Without the signal the extraction child survives a cancel until its own
      // 60s timeout.
      expect(spy).toHaveBeenCalledWith(PROSE, expect.objectContaining({ abortSignal: controller.signal }));
    });

    it('reports a cancel that lands while the fallback is still running', async () => {
      // opencode has already exited by this point, so the abort wiring only
      // kills something already dead. Without the post-await re-check a
      // cancelled analysis would settle with a normal result.
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new OpenCodeProvider('test-model');
      const controller = new AbortController();
      vi.spyOn(provider, 'extractJSONWithLLM').mockImplementation(async () => {
        controller.abort();
        return { success: true, data: { suggestions: [{ id: 1 }] } };
      });

      const promise = provider.execute('prompt', { abortSignal: controller.signal });
      const failure = promise.then(() => null, (err) => err);
      await reachExtractionFallback(child);

      const error = await failure;
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('AbortError');
      expect(error.isCancellation).toBe(true);
      expect(error.message).toMatch(/Cancelled by user/);
    });

    it('treats an abort that kills the extraction spawn as a cancel, not a parse failure', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new OpenCodeProvider('test-model');
      const controller = new AbortController();
      vi.spyOn(provider, 'extractJSONWithLLM').mockImplementation(async () => {
        controller.abort();
        throw new Error('spawn terminated by SIGTERM');
      });

      const promise = provider.execute('prompt', { abortSignal: controller.signal });
      const failure = promise.then(() => null, (err) => err);
      await reachExtractionFallback(child);

      const error = await failure;
      expect(error.name).toBe('AbortError');
      expect(error.isCancellation).toBe(true);
    });

    it('degrades to raw text when the extraction fallback throws without a cancel', async () => {
      const child = createMockChild();
      mockSpawn.mockReturnValue(child);

      const provider = new OpenCodeProvider('test-model');
      vi.spyOn(provider, 'extractJSONWithLLM').mockRejectedValue(new Error('extractor blew up'));

      const promise = provider.execute('prompt', {});
      await reachExtractionFallback(child);

      expect(await promise).toEqual({ raw: PROSE, parsed: false });
    });
  });

  describe('buildArgsForModel', () => {
    it('should include base args for the given model', () => {
      const provider = new OpenCodeProvider('test-model');
      const args = provider.buildArgsForModel('other-model');

      expect(args).toContain('run');
      expect(args).toContain('--model');
      expect(args).toContain('other-model');
      expect(args).toContain('--format');
      expect(args).toContain('json');
    });

    it('should include provider-level extra_args', () => {
      const provider = new OpenCodeProvider('test-model', {
        extra_args: ['--verbose', '--timeout', '120']
      });
      const args = provider.buildArgsForModel('any-model');

      expect(args).toContain('--verbose');
      expect(args).toContain('--timeout');
      expect(args).toContain('120');
    });

    it('should include model-specific extra_args for matching model', () => {
      const provider = new OpenCodeProvider('test-model', {
        models: [
          { id: 'fast-model', extra_args: ['--fast-flag'] },
          { id: 'slow-model', extra_args: ['--slow-flag'] }
        ]
      });

      const fastArgs = provider.buildArgsForModel('fast-model');
      expect(fastArgs).toContain('--fast-flag');
      expect(fastArgs).not.toContain('--slow-flag');

      const slowArgs = provider.buildArgsForModel('slow-model');
      expect(slowArgs).toContain('--slow-flag');
      expect(slowArgs).not.toContain('--fast-flag');
    });

    it('should combine provider and model extra_args', () => {
      const provider = new OpenCodeProvider('test-model', {
        extra_args: ['--provider-arg'],
        models: [
          { id: 'special-model', extra_args: ['--model-arg'] }
        ]
      });
      const args = provider.buildArgsForModel('special-model');

      expect(args).toContain('--provider-arg');
      expect(args).toContain('--model-arg');
    });

    it('should not include model-specific args for non-matching model', () => {
      const provider = new OpenCodeProvider('test-model', {
        models: [
          { id: 'special-model', extra_args: ['--special-flag'] }
        ]
      });
      const args = provider.buildArgsForModel('other-model');

      expect(args).not.toContain('--special-flag');
    });

    it('should handle missing configOverrides gracefully', () => {
      const provider = new OpenCodeProvider('test-model');
      // Manually unset configOverrides to simulate edge case
      provider.configOverrides = undefined;
      const args = provider.buildArgsForModel('any-model');

      // Should still have base args
      expect(args).toContain('run');
      expect(args).toContain('--model');
      expect(args).toContain('any-model');
    });
  });

  describe('getExtractionConfig', () => {
    afterEach(() => {
      delete process.env.PAIR_REVIEW_OPENCODE_CMD;
    });

    it('should return correct structure for non-shell mode', () => {
      const provider = new OpenCodeProvider('test-model');
      const config = provider.getExtractionConfig('extraction-model');

      expect(config).toHaveProperty('command', 'opencode');
      expect(config).toHaveProperty('args');
      expect(config).toHaveProperty('useShell', false);
      expect(config).toHaveProperty('promptViaStdin', true);
    });

    it('should include base args for the extraction model', () => {
      const provider = new OpenCodeProvider('test-model');
      const config = provider.getExtractionConfig('fast-model');

      expect(config.args).toContain('run');
      expect(config.args).toContain('--model');
      expect(config.args).toContain('fast-model');
      expect(config.args).toContain('--format');
      expect(config.args).toContain('json');
    });

    it('should include provider-level extra_args in extraction config', () => {
      const provider = new OpenCodeProvider('main-model', {
        extra_args: ['--verbose', '--debug']
      });
      const config = provider.getExtractionConfig('extraction-model');

      expect(config.args).toContain('--verbose');
      expect(config.args).toContain('--debug');
    });

    it('should include model-specific extra_args for extraction model', () => {
      const provider = new OpenCodeProvider('main-model', {
        models: [
          { id: 'extraction-model', extra_args: ['--extraction-flag'] },
          { id: 'main-model', extra_args: ['--main-flag'] }
        ]
      });
      const config = provider.getExtractionConfig('extraction-model');

      expect(config.args).toContain('--extraction-flag');
      expect(config.args).not.toContain('--main-flag');
    });

    it('should use shell mode for multi-word commands', () => {
      process.env.PAIR_REVIEW_OPENCODE_CMD = 'npx opencode';
      const provider = new OpenCodeProvider('test-model', {
        extra_args: ['--verbose']
      });
      const config = provider.getExtractionConfig('extraction-model');

      expect(config.useShell).toBe(true);
      expect(config.command).toContain('npx opencode');
      expect(config.command).toContain('--verbose');
      expect(config.args).toEqual([]);
    });

    it('should use configured command in shell mode', () => {
      const provider = new OpenCodeProvider('test-model', {
        command: 'docker run opencode'
      });
      const config = provider.getExtractionConfig('extraction-model');

      expect(config.useShell).toBe(true);
      expect(config.command).toContain('docker run opencode');
      expect(config.command).toContain('run');
      expect(config.command).toContain('--model');
      expect(config.command).toContain('extraction-model');
    });

    it('should include all args in command string for shell mode', () => {
      process.env.PAIR_REVIEW_OPENCODE_CMD = 'npx opencode';
      const provider = new OpenCodeProvider('test-model', {
        extra_args: ['--timeout', '60'],
        models: [
          { id: 'fast-model', extra_args: ['--fast'] }
        ]
      });
      const config = provider.getExtractionConfig('fast-model');

      expect(config.useShell).toBe(true);
      expect(config.command).toContain('--timeout');
      expect(config.command).toContain('60');
      expect(config.command).toContain('--fast');
      expect(config.command).toContain('fast-model');
    });

    it('should return merged provider + model env for the extraction model', () => {
      const provider = new OpenCodeProvider('test-model', {
        env: { PROVIDER_VAR: 'p', SHARED: 'provider' },
        models: [
          { id: 'test-model', env: { ANALYSIS_VAR: 'a' } },
          { id: 'fast-model', env: { MODEL_VAR: 'm', SHARED: 'model' } }
        ]
      });
      const config = provider.getExtractionConfig('fast-model');

      // Extraction model's own env, not the analysis model's; model wins over provider
      expect(config.env).toEqual({ PROVIDER_VAR: 'p', SHARED: 'model', MODEL_VAR: 'm' });
    });

    it('should include env in shell mode', () => {
      process.env.PAIR_REVIEW_OPENCODE_CMD = 'npx opencode';
      const provider = new OpenCodeProvider('test-model', { env: { PROVIDER_VAR: 'p' } });
      const config = provider.getExtractionConfig('test-model');

      expect(config.useShell).toBe(true);
      expect(config.env).toEqual({ PROVIDER_VAR: 'p' });
    });

    it('should return empty env when none is configured', () => {
      const provider = new OpenCodeProvider('test-model');
      expect(provider.getExtractionConfig('test-model').env).toEqual({});
    });
  });

  describe('CLI version detection (OpenCode 1 and 2)', () => {
    const fs = require('fs');
    const path = require('path');
    const { EventEmitter } = require('events');
    // Recorded from a live `opencode run --model anthropic/claude-opus-4-8#high
    // --standalone --archived --format json` on OpenCode 2.4.3, prompt on stdin.
    const V2_RUN = fs.readFileSync(
      path.join(__dirname, '..', 'fixtures', 'opencode', 'v2.4.3-run-text.jsonl'), 'utf8'
    );

    function createChild({ pid = 4242 } = {}) {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = pid;
      child.kill = vi.fn();
      const stdin = new EventEmitter();
      stdin.write = vi.fn((data, cb) => { if (typeof cb === 'function') cb(); return true; });
      stdin.end = vi.fn();
      child.stdin = stdin;
      return child;
    }

    /** A `--version` child that prints `output` and exits with `code`. */
    function versionChild(output, code = 0) {
      const child = createChild();
      process.nextTick(() => {
        if (output) child.stdout.emit('data', output);
        child.emit('close', code);
      });
      return child;
    }

    const isVersionCall = (call) => call[1]?.[0] === '--version';
    const runCalls = () => mockSpawn.mock.calls.filter(call => !isVersionCall(call));

    describe('parseOpenCodeVersion', () => {
      it('reads OpenCode 1 output', () => {
        expect(OpenCodeProvider.parseOpenCodeVersion('1.19.5\n')).toEqual({ major: 1, raw: '1.19.5' });
      });

      it('reads OpenCode 2 output', () => {
        expect(OpenCodeProvider.parseOpenCodeVersion('opencode v2.4.3\n')).toEqual({ major: 2, raw: '2.4.3' });
      });

      it('returns null for empty or versionless output', () => {
        expect(OpenCodeProvider.parseOpenCodeVersion('')).toBeNull();
        expect(OpenCodeProvider.parseOpenCodeVersion(undefined)).toBeNull();
        expect(OpenCodeProvider.parseOpenCodeVersion('command not found')).toBeNull();
      });
    });

    describe('buildOpenCodeArgs', () => {
      const build = OpenCodeProvider.buildOpenCodeArgs;

      it('OpenCode 2: moves --variant into the model string and adds --standalone --archived', () => {
        expect(build({ model: 'anthropic/claude-opus-4-8', extraArgs: ['--variant', 'high'], major: 2 }))
          .toEqual(['run', '--model', 'anthropic/claude-opus-4-8#high', '--format', 'json', '--standalone', '--archived']);
      });

      it('OpenCode 2: accepts --variant=<level>', () => {
        expect(build({ model: 'openai/gpt-5', extraArgs: ['--variant=max', '--agent', 'plan'], major: 2 }))
          .toEqual(['run', '--model', 'openai/gpt-5#max', '--format', 'json', '--standalone', '--archived', '--agent', 'plan']);
      });

      it('OpenCode 2: a model id with #variant keeps it and drops --variant', () => {
        expect(build({ model: 'anthropic/claude-opus-4-8#high', extraArgs: ['--variant', 'low'], major: 2 }))
          .toEqual(['run', '--model', 'anthropic/claude-opus-4-8#high', '--format', 'json', '--standalone', '--archived']);
      });

      it('OpenCode 2: does not repeat --standalone or --archived from extra_args', () => {
        expect(build({ model: 'a/b#high', extraArgs: ['--standalone', '--archived'], major: 2 }))
          .toEqual(['run', '--model', 'a/b#high', '--format', 'json', '--standalone', '--archived']);
      });

      it('OpenCode 2: --server in extra_args suppresses --standalone (they cannot be combined)', () => {
        expect(build({ model: 'a/b', extraArgs: ['--server', 'http://127.0.0.1:4096'], major: 2 }))
          .toEqual(['run', '--model', 'a/b', '--format', 'json', '--archived', '--server', 'http://127.0.0.1:4096']);
        expect(build({ model: 'a/b', extraArgs: ['--server=http://127.0.0.1:4096'], major: 2 }))
          .not.toContain('--standalone');
      });

      it('OpenCode 1: sends a #variant model id as --model plus --variant', () => {
        expect(build({ model: 'anthropic/claude-opus-4-8#high', extraArgs: [], major: 1 }))
          .toEqual(['run', '--model', 'anthropic/claude-opus-4-8', '--format', 'json', '--variant', 'high']);
      });

      it('OpenCode 1: an explicit --variant wins over the #variant suffix', () => {
        expect(build({ model: 'a/b#high', extraArgs: ['--variant', 'max'], major: 1 }))
          .toEqual(['run', '--model', 'a/b', '--format', 'json', '--variant', 'max']);
      });

      it('OpenCode 1: leaves configured args alone and adds no OpenCode 2 flags', () => {
        expect(build({ model: 'a/b', extraArgs: ['--variant', 'high'], major: 1 }))
          .toEqual(['run', '--model', 'a/b', '--format', 'json', '--variant', 'high']);
      });

      it('unknown version: sends the args exactly as configured', () => {
        expect(build({ model: 'a/b#high', extraArgs: ['--variant', 'low'], major: null }))
          .toEqual(['run', '--model', 'a/b#high', '--format', 'json', '--variant', 'low']);
      });
    });

    describe('extractOpenCodeErrors', () => {
      it('reads an OpenCode 2 error event', () => {
        const line = JSON.stringify({ type: 'error', timestamp: 1, sessionID: '', error: { type: 'unknown', message: 'Model not found: x/y' } });
        expect(OpenCodeProvider.extractOpenCodeErrors(`${line}\n`)).toBe('Model not found: x/y');
      });

      it('reads an OpenCode 1 error event', () => {
        const line = JSON.stringify({ type: 'error', error: { name: 'APIError', data: { message: 'rate limited' } } });
        expect(OpenCodeProvider.extractOpenCodeErrors(line)).toBe('rate limited');
      });

      it('returns an empty string when there are no error events', () => {
        expect(OpenCodeProvider.extractOpenCodeErrors(V2_RUN)).toBe('');
        expect(OpenCodeProvider.extractOpenCodeErrors('not json "error"')).toBe('');
      });
    });

    it('parses the recorded OpenCode 2 run', () => {
      const provider = new OpenCodeProvider('anthropic/claude-opus-4-8#high');
      expect(provider.parseOpenCodeResponse(V2_RUN, 1)).toEqual({ success: true, data: { ok: true } });
    });

    it('execute() on OpenCode 2: probes the version, sends v2 args, parses the recorded stream', async () => {
      const run = createChild();
      mockSpawn
        .mockImplementationOnce(() => versionChild('opencode v2.4.3\n'))
        .mockImplementationOnce(() => run);

      const provider = new OpenCodeProvider('anthropic/claude-opus-4-8', {
        models: [{ id: 'anthropic/claude-opus-4-8', extra_args: ['--variant', 'high'] }]
      });
      const promise = provider.execute('prompt', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(1));

      expect(runCalls()[0][1]).toEqual([
        'run', '--model', 'anthropic/claude-opus-4-8#high', '--format', 'json', '--standalone', '--archived'
      ]);
      // Prompt goes on stdin, not argv.
      expect(run.stdin.write).toHaveBeenCalledWith('prompt', expect.any(Function));

      run.stdout.emit('data', V2_RUN);
      run.emit('close', 0);
      expect(await promise).toEqual({ ok: true });
    });

    it('execute() on OpenCode 1: probes the version and keeps v1 args', async () => {
      const run = createChild();
      mockSpawn
        .mockImplementationOnce(() => versionChild('1.19.5\n'))
        .mockImplementationOnce(() => run);

      const provider = new OpenCodeProvider('anthropic/claude-opus-4-8#high');
      const promise = provider.execute('prompt', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(1));

      expect(runCalls()[0][1]).toEqual([
        'run', '--model', 'anthropic/claude-opus-4-8', '--format', 'json', '--variant', 'high'
      ]);
      run.stdout.emit('data', V2_RUN);
      run.emit('close', 0);
      expect(await promise).toEqual({ ok: true });
    });

    it('execute() names the error event when OpenCode 2 exits 1 with nothing on stderr', async () => {
      const run = createChild();
      mockSpawn
        .mockImplementationOnce(() => versionChild('opencode v2.4.3\n'))
        .mockImplementationOnce(() => run);

      const provider = new OpenCodeProvider('x/unknown');
      const failure = provider.execute('prompt', {}).then(() => null, (err) => err);
      await vi.waitFor(() => expect(runCalls()).toHaveLength(1));

      run.stdout.emit('data', JSON.stringify({
        type: 'error', timestamp: 1, sessionID: '', error: { type: 'unknown', message: 'Model not found: x/unknown' }
      }) + '\n');
      run.emit('close', 1);

      const error = await failure;
      expect(error.message).toMatch(/exited with code 1: Model not found: x\/unknown/);
    });

    it('concurrent runs share one version probe, and later runs reuse its result', async () => {
      const runs = [createChild(), createChild(), createChild()];
      let next = 0;
      mockSpawn.mockImplementation((cmd, args) =>
        args?.[0] === '--version' ? versionChild('opencode v2.4.3\n') : runs[next++]
      );

      const provider = new OpenCodeProvider('a/b#high');
      const first = provider.execute('one', {});
      const second = provider.execute('two', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(2));
      const third = provider.execute('three', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(3));

      expect(mockSpawn.mock.calls.filter(isVersionCall)).toHaveLength(1);
      for (const run of runs) {
        run.stdout.emit('data', V2_RUN);
        run.emit('close', 0);
      }
      await Promise.all([first, second, third]);
    });

    it('a failed version probe sends args as configured and is retried on the next run', async () => {
      const runs = [createChild(), createChild()];
      mockSpawn
        .mockImplementationOnce(() => versionChild('', 127))
        .mockImplementationOnce(() => runs[0])
        .mockImplementationOnce(() => versionChild('opencode v2.4.3\n'))
        .mockImplementationOnce(() => runs[1]);

      const provider = new OpenCodeProvider('a/b', { extra_args: ['--variant', 'high'] });
      const first = provider.execute('one', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(1));
      expect(runCalls()[0][1]).toEqual(['run', '--model', 'a/b', '--format', 'json', '--variant', 'high']);
      runs[0].stdout.emit('data', V2_RUN);
      runs[0].emit('close', 0);
      await first;

      const second = provider.execute('two', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(2));
      expect(runCalls()[1][1]).toEqual(['run', '--model', 'a/b#high', '--format', 'json', '--standalone', '--archived']);
      runs[1].stdout.emit('data', V2_RUN);
      runs[1].emit('close', 0);
      await second;
    });

    it('a cancel that lands during the version probe spawns no run', async () => {
      const controller = new AbortController();
      mockSpawn.mockImplementationOnce(() => {
        const child = versionChild('opencode v2.4.3\n');
        controller.abort();
        return child;
      });

      const provider = new OpenCodeProvider('a/b');
      const error = await provider.execute('prompt', { abortSignal: controller.signal }).then(() => null, (err) => err);

      expect(error.name).toBe('AbortError');
      expect(error.isCancellation).toBe(true);
      expect(runCalls()).toHaveLength(0);
    });

    it('an analysis cancelled during the version probe spawns no run', async () => {
      const { activeAnalyses } = require('../../src/routes/shared');
      activeAnalyses.set('analysis-oc2', { status: 'running' });
      try {
        mockSpawn.mockImplementationOnce(() => {
          const child = versionChild('opencode v2.4.3\n');
          activeAnalyses.get('analysis-oc2').status = 'cancelled';
          return child;
        });

        const provider = new OpenCodeProvider('a/b');
        const registerProcess = vi.fn();
        const error = await provider.execute('prompt', { analysisId: 'analysis-oc2', registerProcess })
          .then(() => null, (err) => err);

        expect(error.name).toBe('CancellationError');
        expect(registerProcess).not.toHaveBeenCalled();
        expect(runCalls()).toHaveLength(0);
      } finally {
        activeAnalyses.delete('analysis-oc2');
      }
    });

    it('testAvailability records the version, so extraction uses the matching args', async () => {
      mockSpawn.mockImplementationOnce(() => versionChild('opencode v2.4.3\n'));
      const provider = new OpenCodeProvider('a/b', { extra_args: ['--variant', 'high'] });

      expect(await provider.testAvailability(5000)).toBe(true);
      expect(provider.getKnownCliVersion()).toEqual({ major: 2, raw: '2.4.3' });
      expect(provider.getExtractionConfig('a/b').args)
        .toEqual(['run', '--model', 'a/b#high', '--format', 'json', '--standalone', '--archived']);
    });

    it('testAvailability replaces the recorded version on each check', async () => {
      mockSpawn
        .mockImplementationOnce(() => versionChild('opencode v2.4.3\n'))
        .mockImplementationOnce(() => versionChild('wrapper says hi\n'));
      const provider = new OpenCodeProvider('a/b', { extra_args: ['--variant', 'high'] });

      await provider.testAvailability(5000);
      expect(provider.getKnownCliVersion()?.major).toBe(2);
      expect(await provider.testAvailability(5000)).toBe(true);
      expect(provider.getKnownCliVersion()).toEqual({ major: null, raw: null });
      expect(provider.buildArgsForModel('a/b')).toEqual(['run', '--model', 'a/b', '--format', 'json', '--variant', 'high']);
    });

    it('a failed run forgets the version, so an upgrade under a running server is picked up', async () => {
      const runs = [createChild(), createChild()];
      mockSpawn
        .mockImplementationOnce(() => versionChild('1.19.5\n'))
        .mockImplementationOnce(() => runs[0])
        .mockImplementationOnce(() => versionChild('opencode v2.4.3\n'))
        .mockImplementationOnce(() => runs[1]);

      const provider = new OpenCodeProvider('a/b#high');
      const first = provider.execute('one', {}).then(() => null, (err) => err);
      await vi.waitFor(() => expect(runCalls()).toHaveLength(1));
      expect(runCalls()[0][1]).toEqual(['run', '--model', 'a/b', '--format', 'json', '--variant', 'high']);
      // OpenCode was upgraded meanwhile and refuses the v1 args.
      runs[0].stdout.emit('data', JSON.stringify({ type: 'error', error: { type: 'unknown', message: 'Unknown argument: variant' } }) + '\n');
      runs[0].emit('close', 1);
      expect((await first).message).toMatch(/Unknown argument: variant/);
      expect(provider.getKnownCliVersion()).toBeNull();

      const second = provider.execute('two', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(2));
      expect(runCalls()[1][1]).toEqual(['run', '--model', 'a/b#high', '--format', 'json', '--standalone', '--archived']);
      runs[1].stdout.emit('data', V2_RUN);
      runs[1].emit('close', 0);
      expect(await second).toEqual({ ok: true });
    });

    it("another level's failed run does not change this run's extraction args", async () => {
      const runA = createChild();
      const runB = createChild();
      mockSpawn
        .mockImplementationOnce(() => versionChild('opencode v2.4.3\n'))
        .mockImplementationOnce(() => runA)
        .mockImplementationOnce(() => runB);

      const config = { extra_args: ['--variant', 'high'] };
      const levelA = new OpenCodeProvider('a/b', config);
      const levelB = new OpenCodeProvider('a/b', config);
      let extractionArgs = null;
      vi.spyOn(levelA, 'extractJSONWithLLM').mockImplementation(async () => {
        extractionArgs = levelA.getExtractionConfig('a/b').args;
        return { success: true, data: { suggestions: [] } };
      });

      const a = levelA.execute('one', {});
      await vi.waitFor(() => expect(runCalls()).toHaveLength(1));
      const b = levelB.execute('two', {}).then(() => null, (err) => err);
      await vi.waitFor(() => expect(runCalls()).toHaveLength(2));

      // Level B fails first: the process-wide version record is dropped.
      runB.emit('close', 1);
      await b;
      expect(levelA.getKnownCliVersion()).toBeNull();

      // Level A answers in prose, so it falls back to LLM extraction.
      runA.stdout.emit('data', JSON.stringify({ type: 'text', part: { type: 'text', text: 'not json' } }) + '\n');
      runA.emit('close', 0);
      await a;

      expect(extractionArgs).toEqual(['run', '--model', 'a/b#high', '--format', 'json', '--standalone', '--archived']);
    });

    it('the version probe runs with the provider env', async () => {
      mockSpawn.mockImplementationOnce(() => versionChild('opencode v2.4.3\n'));
      const provider = new OpenCodeProvider('a/b', { env: { OPENCODE_WRAPPER_TOKEN: 'x' } });

      await provider.testAvailability(5000);

      const [, args, options] = mockSpawn.mock.calls[0];
      expect(args).toEqual(['--version']);
      expect(options.env.OPENCODE_WRAPPER_TOKEN).toBe('x');
    });

    it('a command that prints no version is not re-probed on every run', async () => {
      const runs = [createChild(), createChild()];
      mockSpawn
        .mockImplementationOnce(() => versionChild('wrapper says hi\n'))
        .mockImplementationOnce(() => runs[0])
        .mockImplementationOnce(() => runs[1]);

      const provider = new OpenCodeProvider('a/b#high');
      for (const run of runs) {
        const promise = provider.execute('prompt', {});
        await vi.waitFor(() => expect(run.stdin.write).toHaveBeenCalled());
        run.stdout.emit('data', V2_RUN);
        run.emit('close', 0);
        await promise;
      }

      expect(mockSpawn.mock.calls.filter(isVersionCall)).toHaveLength(1);
      expect(runCalls().map(call => call[1])).toEqual([
        ['run', '--model', 'a/b#high', '--format', 'json'],
        ['run', '--model', 'a/b#high', '--format', 'json']
      ]);
    });
  });

  describe('provider registration', () => {
    it('should be registered with the correct ID', () => {
      const { getProviderClass } = require('../../src/ai/provider');
      const RegisteredProvider = getProviderClass('opencode');
      expect(RegisteredProvider).toBe(OpenCodeProvider);
    });

    it('should be listed in registered providers', () => {
      const { getRegisteredProviderIds } = require('../../src/ai/provider');
      const ids = getRegisteredProviderIds();
      expect(ids).toContain('opencode');
    });
  });
});
