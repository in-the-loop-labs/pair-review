// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * What the council tabs must never lose: a saved council's reviewers, the
 * user's unsaved edits, and changes made elsewhere. Both tabs run against a
 * small fake of the councils API.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

require('../../public/js/components/TimeoutSelect.js');
global.TimeoutSelect = window.TimeoutSelect;
const { VoiceCentricConfigTab } = require('../../public/js/components/VoiceCentricConfigTab.js');
const { AdvancedConfigTab } = require('../../public/js/components/AdvancedConfigTab.js');

const model = (id, extra = {}) => ({ id, name: id, tier: 'balanced', ...extra });
const PROVIDERS = {
  claude: { id: 'claude', name: 'Claude', models: [model('opus-x', { aliases: ['opus'], default: true }), model('sonnet-x')] },
  gemini: { id: 'gemini', name: 'Gemini', models: [model('flash')] },
  gone: { id: 'gone', name: 'Gone', models: [model('g1')], availability: { available: false } }
};
const voice = (provider, modelId, extra = {}) => ({ provider, model: modelId, tier: 'balanced', timeout: 600000, ...extra });

const TABS = [
  {
    label: 'VoiceCentricConfigTab', TabClass: VoiceCentricConfigTab, type: 'council', selector: '#vc-council-selector',
    config: (voices, consolidation = voice('claude', 'opus-x')) => ({ voices, levels: { 1: true, 2: true, 3: true }, consolidation }),
    voices: config => config.voices
  },
  {
    label: 'AdvancedConfigTab', TabClass: AdvancedConfigTab, type: 'advanced', selector: '#council-selector',
    config: (voices, consolidation = voice('claude', 'opus-x')) => ({
      levels: { 1: { enabled: true, voices }, 2: { enabled: false, voices: [] }, 3: { enabled: false, voices: [] } }, consolidation
    }),
    voices: config => config.levels[1].voices
  }
];

let db;
let writes;
let gate;
let tab;
const clone = value => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  db = [];
  writes = [];
  gate = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.toast = { showWarning: vi.fn(), showError: vi.fn(), showSuccess: vi.fn() };
  window.confirmDialog = { show: vi.fn(async () => 'confirm') };
  window.textInputDialog = { show: vi.fn(async () => 'New name') };
  const respond = (status, body) => ({ ok: status < 400, status, json: async () => clone(body) });
  global.fetch = vi.fn(async (url, { method = 'GET', body } = {}) => {
    const id = decodeURIComponent(url.split('/').pop());
    const index = db.findIndex(c => c.id === id);
    if (method === 'GET') return id === 'councils' ? respond(200, { councils: db }) : respond(index < 0 ? 404 : 200, { council: db[index] ?? null });
    const data = body && JSON.parse(body);
    writes.push({ method, id, data });
    if (gate) await gate;
    if (method === 'POST') {
      const council = { id: `new${writes.length}`, ...data };
      db.push(council);
      return respond(201, { council });
    }
    if (index < 0) return respond(404, { error: 'Council not found' });
    if (method === 'DELETE') { db.splice(index, 1); return respond(200, {}); }
    Object.assign(db[index], data);
    return respond(200, { council: db[index] });
  });
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function open({ TabClass }, councils, selected) {
  db = clone(councils);
  document.body.innerHTML = `<div id="modal"><div id="${TabClass.TIMEOUT_DOM.panelId}"></div></div>`;
  const modal = document.getElementById('modal');
  tab = new TabClass(modal);
  tab.inject(modal.firstElementChild);
  tab.setProviders(PROVIDERS);
  tab.setDefaultOrchestration('gemini', 'flash');
  tab.reset();
  tab.setDefaultCouncilId(selected);
  await tab.loadCouncils();
}
const editInstructions = (text, index = 0) => {
  const input = document.querySelectorAll('.voice-instructions-input:not([id])')[index];
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const pick = async (spec, id) => {
  const select = document.querySelector(spec.selector);
  select.value = id;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await flush();
};
const saved = id => db.find(c => c.id === id).config;

describe.each(TABS)('$label', (spec) => {
  const council = (id, voices, consolidation) => ({ id, name: id, type: spec.type, config: spec.config(voices, consolidation) });

  describe('saving keeps what the user did not change', () => {
    it.each([
      ['a provider that is unavailable', voice('gone', 'g1', { customInstructions: 'security' })],
      ['a provider that no longer exists', voice('removed', 'r1')],
      ['a model the provider no longer lists', voice('claude', 'opus-9')]
    ])('keeps a reviewer with %s', async (_name, reviewer) => {
      await open(spec, [council('A', [voice('claude', 'opus-x'), reviewer])], 'A');
      editInstructions('tweak');
      await tab._saveCouncil();
      expect(spec.voices(saved('A'))).toEqual([voice('claude', 'opus-x', { customInstructions: 'tweak' }), reviewer]);
    });

    it('keeps a consolidation whose provider is unavailable', async () => {
      await open(spec, [council('A', [voice('claude', 'opus-x')], voice('gone', 'g1'))], 'A');
      editInstructions('tweak');
      await tab._saveCouncil();
      expect(saved('A').consolidation).toEqual(voice('gone', 'g1'));
    });

    it('does not take a missing consolidation from the council shown before', async () => {
      const b = council('B', [voice('claude', 'opus-x')]);
      delete b.config.consolidation;
      await open(spec, [council('A', [voice('claude', 'opus-x')], voice('claude', 'sonnet-x', { customInstructions: 'from A' })), b], 'A');
      await pick(spec, 'B');
      editInstructions('tweak');
      await tab._saveCouncil();
      expect(saved('B').consolidation).toMatchObject({ provider: 'gemini', model: 'flash' });
      expect(saved('B').consolidation.customInstructions).toBeUndefined();
    });

    it('keeps settings the form does not show', async () => {
      const a = council('A', [voice('claude', 'opus-x', { extra: 1 })]);
      a.config.note = 'keep';
      await open(spec, [a], 'A');
      editInstructions('tweak');
      await tab._saveCouncil();
      expect(saved('A').note).toBe('keep');
      expect(spec.voices(saved('A'))[0].extra).toBe(1);
    });

    it('keeps a chosen tier when the dropdowns are filled again', async () => {
      await open(spec, [council('A', [voice('claude', 'opus-x', { tier: 'thorough' })])], 'A');
      tab._updateAllVoiceDropdowns();
      expect(spec.voices(tab.getCouncilConfig())[0].tier).toBe('thorough');
    });

    it('submits a council that was not edited exactly as it is stored', async () => {
      const a = council('A', [voice('claude', 'opus'), voice('gone', 'g1')], voice('gone', 'g1'));
      await open(spec, [a], 'A');
      expect(tab.getCouncilConfig()).toEqual(a.config);
    });
  });

  describe('unsaved edits', () => {
    const two = () => [council('A', [voice('claude', 'opus-x')]), council('B', [voice('gemini', 'flash')])];

    it('stay when the user declines to switch council', async () => {
      await open(spec, two(), 'A');
      window.confirmDialog.show.mockResolvedValue('cancel');
      editInstructions('mine');
      await pick(spec, 'B');
      expect(window.confirmDialog.show).toHaveBeenCalledOnce();
      expect(tab.selectedCouncilId).toBe('A');
      expect(document.querySelector(spec.selector).value).toBe('A');
      expect(spec.voices(tab.getCouncilConfig())[0].customInstructions).toBe('mine');
    });

    it('do not prompt when there are none', async () => {
      await open(spec, two(), 'A');
      await pick(spec, 'B');
      expect(window.confirmDialog.show).not.toHaveBeenCalled();
      expect(tab.selectedCouncilId).toBe('B');
    });
  });

  describe('a council from a file', () => {
    const shared = () => ({ ...council('file:team', [voice('claude', 'opus-x')]), name: 'Team', source: 'file' });
    const button = name => document.querySelector(tab._id('actions', `${name}-btn`));

    it('is marked, and cannot be saved over or deleted', async () => {
      await open(spec, [shared()], 'file:team');
      editInstructions('mine');
      expect(document.querySelector(spec.selector).selectedOptions[0].textContent).toBe('Team (shared)');
      expect(button('save').disabled).toBe(true);
      expect(button('delete').disabled).toBe(true);
      expect(button('save-as').disabled).toBe(false);
    });

    it('is saved as a copy', async () => {
      await open(spec, [shared()], 'file:team');
      window.textInputDialog.show.mockImplementation(async ({ value }) => value);
      editInstructions('mine');
      await tab._saveCouncil();
      expect(writes.map(w => w.method)).toEqual(['POST']);
      expect(writes[0].data.name).toBe('Team (copy)');
    });
  });

  describe('changes made elsewhere', () => {
    it('are shown when the dialog opens again', async () => {
      await open(spec, [council('A', [voice('claude', 'opus-x')])], 'A');
      db[0].config = spec.config([voice('gemini', 'flash')]);
      tab.reset();
      tab.setDefaultCouncilId('A');
      await tab.loadCouncils();
      await flush();
      expect(spec.voices(tab.getCouncilConfig())[0].provider).toBe('gemini');
    });

    it('are not overwritten without asking', async () => {
      await open(spec, [council('A', [voice('claude', 'opus-x')])], 'A');
      const newer = spec.config([voice('gemini', 'flash')]);
      db[0].config = clone(newer);
      window.confirmDialog.show.mockResolvedValue('cancel');
      editInstructions('mine');
      await tab._saveCouncil();
      expect(window.confirmDialog.show).toHaveBeenCalledOnce();
      expect(saved('A')).toEqual(newer);
      expect(tab.isDirty).toBe(true);
    });

    it('offer Save As when the council was deleted', async () => {
      await open(spec, [council('A', [voice('claude', 'opus-x')])], 'A');
      db.length = 0;
      editInstructions('mine');
      await tab._saveCouncil();
      expect(window.textInputDialog.show).toHaveBeenCalledOnce();
      expect(db).toHaveLength(1);
      expect(spec.voices(db[0].config)[0].customInstructions).toBe('mine');
    });
  });

  describe('while a request runs', () => {
    const slow = async (start) => {
      let release;
      gate = new Promise(resolve => { release = resolve; });
      const running = start();
      await flush();
      const during = tab._panel().inert;
      release();
      await running;
      return during;
    };

    it.each(['_saveCouncil', '_saveCouncilAs', '_deleteCouncil', 'autoSaveIfDirty'])('%s locks the panel, and unlocks it afterwards', async (method) => {
      await open(spec, [council('A', [voice('claude', 'opus-x')])], 'A');
      editInstructions('mine');
      expect(await slow(() => tab[method]())).toBe(true);
      expect(tab._panel().inert).toBe(false);
    });

    it.each([['a default council', 'B'], ['no default council', null]])('a save that ends after the dialog was opened again leaves the new form alone, with %s', async (_name, next) => {
      await open(spec, [council('A', [voice('claude', 'opus-x')]), council('B', [voice('gemini', 'flash')])], 'A');
      editInstructions('mine');
      let release;
      gate = new Promise(resolve => { release = resolve; });
      const saving = tab._saveCouncil();
      await flush();
      tab.reset();
      tab.setDefaultCouncilId(next);
      const loading = tab.loadCouncils();
      release();
      await Promise.all([saving, loading]);
      expect(spec.voices(saved('A'))[0].customInstructions).toBe('mine');
      expect(tab.selectedCouncilId).toBe(next);
      expect(document.querySelector(spec.selector).value).toBe(next || '');
    });

    it('a second auto-save does not create a second council', async () => {
      await open(spec, [council('A', [voice('claude', 'opus-x')])], 'A');
      editInstructions('mine');
      await slow(() => Promise.all([tab.autoSaveIfDirty(), tab.autoSaveIfDirty()]));
      expect(writes.filter(w => w.method === 'POST')).toHaveLength(1);
    });

    it('unlocks the panel and keeps the edits when a save fails', async () => {
      await open(spec, [council('A', [voice('claude', 'opus-x')])], 'A');
      editInstructions('mine');
      const real = global.fetch;
      global.fetch = vi.fn((url, options) => options?.method ? Promise.reject(new Error('offline')) : real(url, options));
      await tab._saveCouncil();
      expect(tab._panel().inert).toBe(false);
      expect(tab.isDirty).toBe(true);
      expect(window.toast.showError).toHaveBeenCalledOnce();
    });
  });
});

describe('AdvancedConfigTab levels', () => {
  it('keeps the reviewers of a level that is off', async () => {
    const spec = TABS[1];
    const config = spec.config([voice('claude', 'opus-x')]);
    config.levels[2].voices = [voice('gemini', 'flash')];
    await open(spec, [{ id: 'A', name: 'A', type: 'advanced', config }], 'A');
    editInstructions('tweak');
    await tab._saveCouncil();
    expect(saved('A').levels[2]).toEqual({ enabled: false, voices: [voice('gemini', 'flash')] });
  });
});

describe('VoiceCentricConfigTab with level-shaped councils', () => {
  it('keeps the reviewers of every enabled level, as the server does', async () => {
    const config = {
      levels: {
        1: { enabled: true, voices: [voice('claude', 'opus-x')] },
        2: { enabled: true, voices: [voice('claude', 'opus-x'), voice('gemini', 'flash')] },
        3: { enabled: false, voices: [voice('claude', 'sonnet-x')] }
      },
      consolidation: voice('claude', 'opus-x')
    };
    await open(TABS[0], [{ id: 'A', name: 'A', type: 'council', config }], 'A');
    editInstructions('tweak', 1);
    await tab._saveCouncil();
    expect(saved('A').voices).toEqual([voice('claude', 'opus-x'), voice('gemini', 'flash', { customInstructions: 'tweak' })]);
    expect(saved('A').levels).toEqual({ 1: true, 2: true, 3: false });
  });
});
