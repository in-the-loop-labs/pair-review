// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDatabase, closeTestDatabase, seedTestReview } from '../utils/schema.js';

// analyzer.js takes createProvider from src/ai/index when it is first required,
// so the spy has to be there before that.
const aiIndex = require('../../src/ai/index');
const createProvider = vi.spyOn(aiIndex, 'createProvider');

const Analyzer = require('../../src/ai/analyzer');
const { AnalysisRunRepository } = require('../../src/database');
const { isIncomplete } = require('../../src/utils/level-outcomes');

/**
 * An answer that cannot be read is a failed level or reviewer, not one that
 * found nothing. Each test gives the analyzer a stand-in AI and reads what the
 * run recorded.
 */

const UNREADABLE = { raw: 'I looked at the change and have some thoughts.' };
const NOTHING_FOUND = { suggestions: [], summary: 'Nothing to report' };
const SUMMARY_ONLY = { summary: 'Nothing to report' };
const finding = (title) => ({
  suggestions: [{ file: 'src/a.js', line_start: 1, line_end: 1, type: 'bug', title, description: 'd', confidence: 0.9 }],
  summary: title
});

const prMetadata = { pr_number: 42, reviewType: 'pr', title: 'Test PR' };
const changedFiles = ['src/a.js'];

describe('an answer that cannot be read', () => {
  let db;
  let reviewId;
  let analyzer;
  let progress;

  /** @param {(model: string, level: number|string) => Object} answer */
  function answerWith(answer) {
    createProvider.mockImplementation((_provider, model) => ({
      execute: vi.fn(async (_prompt, { level }) => answer(model, level))
    }));
  }

  /** The last status reported for a level (and council reviewer). */
  const lastStatus = (level, voiceId) => progress.mock.calls
    .map(([update]) => update)
    .filter(u => u.level === level && u.voiceId === voiceId && !u.streamEvent)
    .at(-1)?.status;

  const savedRun = async (id) => {
    const run = await new AnalysisRunRepository(db).getById(id);
    return { status: run.status, outcomes: JSON.parse(run.level_outcomes) };
  };

  beforeEach(() => {
    db = createTestDatabase();
    reviewId = seedTestReview(db);
    analyzer = new Analyzer(db, 'sonnet', 'claude');
    analyzer.validateAndFinalizeSuggestions = (suggestions) => suggestions || [];
    progress = vi.fn();
  });

  afterEach(() => {
    closeTestDatabase(db);
    createProvider.mockReset();
  });

  describe('from a level of a single-model run', () => {
    const analyze = () => analyzer.analyzeAllLevels(
      reviewId, '/nonexistent-worktree', prMetadata, progress, null, changedFiles, { runId: 'run' }
    );

    for (const unreadable of [1, 2, 3]) {
      it(`fails level ${unreadable} and keeps the findings of the others`, async () => {
        answerWith((_model, level) => (level === unreadable ? UNREADABLE : finding(`From ${level}`)));

        const result = await analyze();

        expect(lastStatus(unreadable)).toBe('failed');
        expect(result.suggestions.map(s => s.title)).toEqual(['From orchestration']);
        const { status, outcomes } = await savedRun('run');
        expect(status).toBe('completed');
        for (const level of [1, 2, 3]) {
          expect(outcomes[`level${level}`]).toBe(level === unreadable ? 'failed' : 'success');
        }
      });
    }

    it('leaves the run incomplete when the other levels found nothing', async () => {
      answerWith((_model, level) => (level === 2 ? UNREADABLE : NOTHING_FOUND));

      const result = await analyze();

      expect(result.suggestions).toEqual([]);
      expect(isIncomplete((await savedRun('run')).outcomes)).toBe(true);
    });

    it('fails the run when no level can be read', async () => {
      answerWith(() => UNREADABLE);

      await expect(analyze()).rejects.toThrow('All analysis levels failed');
      expect((await savedRun('run')).status).toBe('failed');
    });

    it('does not fail a level that answers with only a summary', async () => {
      answerWith(() => SUMMARY_ONLY);

      await analyze();

      const { status, outcomes } = await savedRun('run');
      expect(status).toBe('completed');
      expect(isIncomplete(outcomes)).toBe(false);
    });
  });

  describe('from a reviewer of a reviewer-centric council', () => {
    const council = {
      voices: [{ provider: 'claude', model: 'opus' }, { provider: 'claude', model: 'haiku' }],
      levels: { 1: true, 2: true, 3: false },
      consolidation: { provider: 'claude', model: 'sonnet' }
    };
    const reviewContext = () => ({
      reviewId, worktreePath: '/nonexistent-worktree', prMetadata, changedFiles, instructions: null
    });

    const analyze = async (options = {}) => {
      await new AnalysisRunRepository(db).create({
        id: 'parent', reviewId, provider: 'council', model: 'inline-config', configType: 'council'
      });
      return analyzer.runReviewerCentricCouncil(reviewContext(), council, { runId: 'parent', progressCallback: progress, ...options });
    };

    it('leaves the run incomplete and keeps the findings of the other reviewer', async () => {
      answerWith((model, level) => (model === 'haiku' ? UNREADABLE : finding(`${model} ${level}`)));

      const result = await analyze();

      expect(lastStatus(1, 'claude-haiku-1')).toBe('failed');
      expect(lastStatus(1, 'claude-opus')).toBe('completed');
      expect(result.suggestions.map(s => s.title)).toEqual(['opus orchestration']);
      const { status, outcomes } = await savedRun('parent');
      expect(status).toBe('completed');
      expect(outcomes).toMatchObject({ level1: 'success', reviewers: 'failed' });
      expect(result.levelOutcomes).toEqual(outcomes);
      expect(isIncomplete(outcomes)).toBe(true);
    });

    it('leaves the run incomplete when consolidation merges the reviewers that answered', async () => {
      // Excluding earlier comments sends even one reviewer through consolidation
      answerWith((model) => (model === 'haiku' ? UNREADABLE : NOTHING_FOUND));

      await analyze({ excludePrevious: { feedback: true } });

      expect((await savedRun('parent')).outcomes).toEqual({ consolidation: 'success', reviewers: 'failed' });
    });

    it('leaves the run incomplete when consolidation fails too', async () => {
      answerWith((model, level) => {
        if (model === 'sonnet') throw new Error('no consolidation');
        return model === 'haiku' && level === 1 ? UNREADABLE : finding(`${model} ${level}`);
      });

      await analyze();

      expect((await savedRun('parent')).outcomes).toEqual({ consolidation: 'failed', reviewers: 'failed' });
    });

    it('leaves the run incomplete when one level of a reviewer cannot be read', async () => {
      answerWith((model, level) => (model === 'haiku' && level === 2 ? UNREADABLE : NOTHING_FOUND));

      await analyze();

      expect(lastStatus(2, 'claude-haiku-1')).toBe('failed');
      expect((await savedRun('parent')).outcomes).toEqual({ consolidation: 'success', reviewers: 'failed' });
    });

    it('fails the run when no reviewer can be read', async () => {
      answerWith(() => UNREADABLE);

      await expect(analyze()).rejects.toThrow('All council voices failed');
      expect((await savedRun('parent')).status).toBe('failed');
    });

    it('records no failed reviewer when both answer', async () => {
      answerWith(() => NOTHING_FOUND);

      await analyze();

      expect((await savedRun('parent')).outcomes).toEqual({ consolidation: 'success' });
    });
  });

  describe('from a reviewer of a level-centric council', () => {
    const council = (reviewersByLevel) => ({
      levels: Object.fromEntries(Object.entries(reviewersByLevel).map(([level, models]) => [
        level, { enabled: true, voices: models.map(model => ({ provider: 'claude', model })) }
      ])),
      consolidation: { provider: 'claude', model: 'sonnet' }
    });
    const analyze = (config) => analyzer.runCouncilAnalysis(
      { reviewId, worktreePath: '/nonexistent-worktree', prMetadata, changedFiles, instructions: null },
      config, { runId: 'council', progressCallback: progress }
    );

    it('leaves the run incomplete and keeps the findings of the only other reviewer', async () => {
      answerWith((model, level) => (model === 'haiku' ? UNREADABLE : finding(`${model} ${level}`)));

      const result = await analyze(council({ 1: ['opus', 'haiku'] }));

      expect(lastStatus(1, 'L1-claude-haiku-1')).toBe('failed');
      expect(lastStatus(1, 'L1-claude-opus')).toBe('completed');
      expect(result.suggestions.map(s => s.title)).toEqual(['opus 1']);
      expect(result.levelOutcomes).toEqual({ consolidation: 'skipped', reviewers: 'failed' });
    });

    it('leaves the run incomplete when consolidation merges the reviewers that answered', async () => {
      answerWith((model) => (model === 'haiku' ? UNREADABLE : NOTHING_FOUND));

      const result = await analyze(council({ 1: ['opus', 'haiku'], 2: ['opus'] }));

      expect(result.suggestions).toEqual([]);
      expect(result.levelOutcomes).toEqual({ consolidation: 'success', reviewers: 'failed' });
      expect(isIncomplete(result.levelOutcomes)).toBe(true);
    });

    it('fails the run when no reviewer can be read', async () => {
      answerWith(() => UNREADABLE);

      await expect(analyze(council({ 1: ['opus', 'haiku'] }))).rejects.toThrow('All council voices failed');
    });

    it('records no failed reviewer when all answer', async () => {
      answerWith(() => NOTHING_FOUND);

      const result = await analyze(council({ 1: ['opus', 'haiku'] }));

      expect(result.levelOutcomes).toEqual({ consolidation: 'success' });
    });
  });
});

describe('isIncomplete', () => {
  it('is true for a failed level or reviewer only', () => {
    expect(isIncomplete({ level1: 'success', level2: 'failed', level3: 'skipped' })).toBe(true);
    expect(isIncomplete({ consolidation: 'success', reviewers: 'failed' })).toBe(true);
    // The findings of every level are there, only not merged
    expect(isIncomplete({ level1: 'success', consolidation: 'failed' })).toBe(false);
    expect(isIncomplete({ level1: 'success', level3: 'skipped' })).toBe(false);
    expect(isIncomplete(null)).toBe(false);
  });
});
