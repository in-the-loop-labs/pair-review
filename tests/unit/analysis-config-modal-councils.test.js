// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * The council tabs inside the real analysis dialog, which is reused: opening it
 * again, closing it while a request runs, and the prompts on top of it. The
 * tabs on their own are covered by council-config-tab.test.js.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

window.escapeHtmlAttribute = window.escapeHtml = String;
window.getTierIcon = () => '';
require('../../public/js/components/TimeoutSelect.js');
global.TimeoutSelect = window.TimeoutSelect;
const { ConfirmDialog } = require('../../public/js/components/ConfirmDialog.js');
require('../../public/js/components/TextInputDialog.js');
const TextInputDialog = window.textInputDialog.constructor;
global.VoiceCentricConfigTab = require('../../public/js/components/VoiceCentricConfigTab.js').VoiceCentricConfigTab;
global.AdvancedConfigTab = require('../../public/js/components/AdvancedConfigTab.js').AdvancedConfigTab;
const { CouncilConfigTab } = require('../../public/js/components/CouncilConfigTab.js');
const { AnalysisConfigModal } = require('../../public/js/components/AnalysisConfigModal.js');

const voice = (provider, model, extra = {}) => ({ provider, model, tier: 'balanced', timeout: 600000, ...extra });
const providers = (geminiAvailable = true) => [
  { id: 'claude', name: 'Claude', models: [{ id: 'opus-x', name: 'opus-x', tier: 'balanced', aliases: ['opus'], default: true }, { id: 'sonnet-x', name: 'sonnet-x', tier: 'balanced' }] },
  { id: 'gemini', name: 'Gemini', models: [{ id: 'flash', name: 'flash', tier: 'balanced', default: true }], availability: { available: geminiAvailable } }
];
const TYPES = [
  { type: 'council', tabName: 'councilTab', selector: '#vc-council-selector', config: voices => ({ voices, levels: { 1: true, 2: true, 3: true }, consolidation: voice('claude', 'opus-x') }), voices: c => c.voices },
  { type: 'advanced', tabName: 'advancedTab', selector: '#council-selector', config: voices => ({ levels: { 1: { enabled: true, voices }, 2: { enabled: false, voices: [] }, 3: { enabled: false, voices: [] } }, consolidation: voice('claude', 'opus-x') }), voices: c => c.levels[1].voices }
];
const clone = value => JSON.parse(JSON.stringify(value));
const requestTimeout = CouncilConfigTab.REQUEST_TIMEOUT;

let db;
let log;
let hold;
let modal;

beforeEach(() => {
  document.body.innerHTML = '';
  log = [];
  hold = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.toast = { showWarning: vi.fn(), showError: vi.fn(), showSuccess: vi.fn() };
  window.confirmDialog = new ConfirmDialog();
  window.textInputDialog = new TextInputDialog();
  global.fetch = vi.fn(async (url, { method = 'GET', body, signal } = {}) => {
    const respond = (status, data) => ({ ok: status < 400, status, json: async () => clone(data) });
    if (url.includes('providers')) return respond(200, { providers: providers() });
    log.push(`${method} ${url}`);
    if (hold?.match(method, url)) {
      await Promise.race([hold.released, new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))]);
    }
    const id = url.split('/').pop();
    const index = db.findIndex(c => c.id === id);
    if (method === 'GET') return id === 'councils' ? respond(200, { councils: db }) : respond(index < 0 ? 404 : 200, { council: db[index] ?? null });
    if (method === 'POST') {
      const council = { id: `new${log.length}`, ...JSON.parse(body) };
      db.push(council);
      return respond(201, { council });
    }
    if (index < 0) return respond(404, {});
    if (method === 'DELETE') return respond(200, db.splice(index, 1));
    Object.assign(db[index], JSON.parse(body));
    return respond(200, { council: db[index] });
  });
  modal = new AnalysisConfigModal();
});

afterEach(() => {
  modal.hide();
  CouncilConfigTab.REQUEST_TIMEOUT = requestTimeout;
  vi.restoreAllMocks();
});

describe.each(TYPES)('the analysis dialog on the $type tab', ({ type, tabName, selector, config, voices }) => {
  const seed = () => { db = ['A', 'B'].map(id => ({ id, name: id, type, config: config([voice('claude', 'opus-x', { customInstructions: id })]) })); };
  const tab = () => modal[tabName];
  const stored = id => voices(db.find(c => c.id === id).config);
  const shown = () => voices(tab()._readConfigFromUI())[0].customInstructions;

  /** Open the dialog; `result` is set once it submits (a config) or closes (null). */
  async function open(options = {}) {
    const opened = { result: undefined };
    modal.show({ currentProvider: 'gemini', currentModel: 'flash', defaultTab: type, ...options }).then(result => { opened.result = result; });
    await vi.waitFor(() => expect(modal.modal.querySelector('.config-loading-overlay').style.display).toBe('none'));
    return opened;
  }
  const openLoaded = async (options) => {
    const opened = await open(options);
    await vi.waitFor(() => expect(tab()._councilsLoaded && !tab()._pending).toBe(true));
    return opened;
  };
  const block = (match) => {
    let release;
    hold = { match, released: new Promise(resolve => { release = resolve; }) };
    return () => { hold = null; release(); };
  };
  const edit = (text, row = 0) => {
    const input = tab()._panel().querySelectorAll('.voice-instructions-input:not([id])')[row];
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const choose = (cls, value, row = 0) => {
    const select = tab()._panel().querySelectorAll(cls)[row];
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const requested = line => vi.waitFor(() => expect(log.some(l => l.startsWith(line))).toBe(true));

  beforeEach(seed);

  it('shows the default council, freshly loaded, every time it opens', async () => {
    for (const text of ['first', 'second', 'third']) {
      db[0].config = config([voice('claude', 'opus-x', { customInstructions: text })]);
      await openLoaded({ defaultCouncilId: 'A' });
      expect(tab().selectedCouncilId).toBe('A');
      expect(document.querySelector(selector).value).toBe('A');
      expect(shown()).toBe(text);
      modal.hide();
    }
  });

  it('keeps the last instructions and the repo instructions of each open', async () => {
    for (const text of ['one', '', 'three']) {
      await openLoaded({ lastInstructions: text, repoInstructions: `repo ${text}` });
      const panel = tab()._panel();
      expect(panel.querySelector(tab()._id('text', 'custom-instructions')).value).toBe(text);
      expect(panel.querySelector(tab()._id('text', 'repo-instructions-text')).textContent).toBe(`repo ${text}`);
      modal._switchTab('single');
      expect(modal.modal.querySelector('#custom-instructions').value).toBe(text);
      modal.hide();
    }
  });

  it('ignores a council list that belongs to an earlier open', async () => {
    const release = block((method, url) => url === '/api/councils');
    await open({ defaultCouncilId: 'A' });
    modal.hide();
    await open({ defaultCouncilId: 'B' });
    release();
    await vi.waitFor(() => expect(tab().selectedCouncilId).toBe('B'));
    expect(log.filter(l => l === 'GET /api/councils')).toHaveLength(2);
  });

  describe('closing it while a request runs', () => {
    it('finishes a save without touching the new form', async () => {
      await openLoaded({ defaultCouncilId: 'A' });
      edit('mine');
      const release = block((method, url) => method === 'GET' && url.endsWith('/A'));
      const saving = tab()._saveCouncil();
      await requested('GET /api/councils/A');
      modal.hide();
      await open();
      release();
      await saving;
      await vi.waitFor(() => expect(tab()._councilsLoaded).toBe(true));
      expect(stored('A')[0].customInstructions).toBe('mine');
      expect(tab().selectedCouncilId).toBeNull();
    });

    it('does not ask about a council that is no longer on screen, and says it was not saved', async () => {
      await openLoaded({ defaultCouncilId: 'A' });
      edit('mine');
      const release = block((method, url) => method === 'GET' && url.endsWith('/A'));
      const saving = tab()._saveCouncil();
      await requested('GET /api/councils/A');
      db.shift();
      modal.hide();
      await open();
      release();
      await saving;
      expect(window.textInputDialog.isVisible).toBe(false);
      expect(window.toast.showWarning).toHaveBeenCalledOnce();
    });

    it.each([
      ['deleted', () => db.shift()],
      ['changed', () => { db[0].config = config([voice('gemini', 'flash')]); }]
    ])('asks nothing once it is closed, when the council was %s elsewhere', async (_name, change) => {
      await openLoaded({ defaultCouncilId: 'A' });
      edit('mine');
      const release = block((method, url) => method === 'GET' && url.endsWith('/A'));
      const saving = tab()._saveCouncil();
      await requested('GET /api/councils/A');
      change();
      modal.hide();
      release();
      await vi.waitFor(() => expect(window.toast.showWarning).toHaveBeenCalledOnce());
      await saving;
      expect(window.textInputDialog.isVisible).toBe(false);
      expect(window.confirmDialog.isVisible).toBe(false);
      await openLoaded({ defaultCouncilId: 'B' });
      expect(tab().selectedCouncilId).toBe('B');
      expect(tab()._panel().inert).toBe(false);
    });

    it('a Save As accepted after it was closed does not enter the next form', async () => {
      await openLoaded({ defaultCouncilId: 'A' });
      edit('mine');
      const saving = tab()._saveCouncilAs();
      modal.hide();
      await open();
      window.textInputDialog.modal.querySelector('#text-input-dialog-input').value = 'Copy';
      window.textInputDialog.handleConfirm();
      await saving;
      await vi.waitFor(() => expect(tab()._councilsLoaded).toBe(true));
      expect(db.map(c => c.name)).toContain('Copy');
      expect(tab().selectedCouncilId).toBeNull();
    });

    it('a discard confirmed after it was closed does not change the next form', async () => {
      await openLoaded({ defaultCouncilId: 'A' });
      edit('mine');
      const picking = tab()._onCouncilPicked('B');
      modal.hide();
      await openLoaded({ defaultCouncilId: 'A' });
      window.confirmDialog.handleConfirm();
      await picking;
      expect(tab().selectedCouncilId).toBe('A');
    });

    it('never submits the next dialog for a cancelled Analyze', async () => {
      const first = await openLoaded({ defaultCouncilId: 'A' });
      edit('mine');
      const release = block(method => method === 'POST');
      const submitting = modal.handleSubmit();
      await requested('POST');
      modal.hide();
      const second = await open({ defaultCouncilId: 'B' });
      release();
      await submitting;
      await vi.waitFor(() => expect(tab().selectedCouncilId).toBe('B'));
      expect(first.result).toBeNull();
      expect(second.result).toBeUndefined();
      expect(modal.isVisible).toBe(true);
    });

    it('lets a single-model analysis start although a council request hangs', async () => {
      await openLoaded({ defaultCouncilId: 'A' });
      edit('mine');
      const release = block(method => method === 'POST');
      const hanging = modal.handleSubmit();
      await requested('POST');
      modal.hide();
      const second = await open({ defaultTab: 'single' });
      await modal.handleSubmit();
      expect(second.result).toMatchObject({ provider: 'gemini', model: 'flash' });
      release();
      await hanging;
    });
  });

  it('gives up on a request that never answers, and unlocks', async () => {
    await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    CouncilConfigTab.REQUEST_TIMEOUT = 20;
    block((method, url) => method === 'GET' && url.endsWith('/A'));
    await tab()._saveCouncil();
    expect(tab()._panel().inert).toBe(false);
    expect(tab().isDirty).toBe(true);
    expect(window.toast.showError).toHaveBeenCalledOnce();
  });

  it('starts a single-model analysis after switching away from a slow auto-save', async () => {
    const opened = await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    const release = block(method => method === 'POST');
    const abandoned = modal.handleSubmit();
    await requested('POST');
    modal._switchTab('single');
    await modal.handleSubmit();
    expect(opened.result).toMatchObject({ provider: 'gemini', model: 'flash' });
    release();
    await abandoned;
  });

  it('does not ask again when a save that timed out had reached the server', async () => {
    await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    db[0].config = clone(tab()._readConfigFromUI());
    await tab()._saveCouncil();
    expect(window.confirmDialog.isVisible).toBe(false);
    expect(tab().isDirty).toBe(false);
  });

  it('keeps the footer of the open tab when the providers are refreshed', async () => {
    const footer = () => modal.modal.querySelector('#council-footer-left').style.display;
    const refresh = () => [modal.councilTab, modal.advancedTab].forEach(t => t.setProviders(modal.providers));
    await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    refresh();
    expect(footer()).toBe('');
    modal._switchTab('single');
    refresh();
    expect(footer()).toBe('none');
  });

  it('starts one analysis for a double click', async () => {
    const opened = await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    await Promise.all([modal.handleSubmit(), modal.handleSubmit()]);
    expect(log.filter(l => l.startsWith('POST'))).toHaveLength(1);
    expect(voices(opened.result.councilConfig)[0].customInstructions).toBe('mine');
    expect(opened.result).toMatchObject({ isCouncil: true, configType: type });
  });

  it('runs the edited council, not the saved one, when the auto-save fails', async () => {
    const opened = await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    const real = global.fetch;
    global.fetch = vi.fn((url, options) => options?.method === 'POST' ? Promise.reject(new Error('offline')) : real(url, options));
    await modal.handleSubmit();
    // The server runs the stored council when it gets an id.
    expect(opened.result.councilId).toBeNull();
    expect(voices(opened.result.councilConfig)[0].customInstructions).toBe('mine');
  });

  it.each([
    ['discard', () => { document.querySelector(selector).value = 'B'; document.querySelector(selector).dispatchEvent(new Event('change', { bubbles: true })); }, () => window.confirmDialog],
    ['overwrite', () => { db[0].config = config([voice('gemini', 'flash')]); tab()._saveCouncil(); }, () => window.confirmDialog],
    ['Save As', () => { tab()._saveCouncilAs(); }, () => window.textInputDialog]
  ])('Escape on the %s prompt closes only the prompt', async (_name, ask, prompt) => {
    await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    ask();
    await vi.waitFor(() => expect(prompt().isVisible).toBe(true));
    const escape = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    escape();
    await vi.waitFor(() => expect(tab()._panel().inert).toBeFalsy());
    expect(prompt().isVisible).toBe(false);
    expect(modal.isVisible).toBe(true);
    expect(tab().selectedCouncilId).toBe('A');
    expect(shown()).toBe('mine');
    escape();
    expect(modal.isVisible).toBe(false);
  });

  it('keeps a reviewer added and saved before its provider went away', async () => {
    await openLoaded({ defaultCouncilId: 'A' });
    type === 'council' ? tab()._addReviewer() : tab()._addVoice('1');
    choose('.voice-provider', 'gemini', 1);
    await tab()._saveCouncil();
    tab().setProviders(Object.fromEntries(providers(false).map(p => [p.id, p])));
    edit('tweak');
    await tab()._saveCouncil();
    expect(stored('A').map(v => v.provider)).toEqual(['claude', 'gemini']);
  });

  it('stores the model that was picked last, also after a save', async () => {
    db[0].config = config([voice('claude', 'opus')]);
    await openLoaded({ defaultCouncilId: 'A' });
    for (const model of ['sonnet-x', 'opus-x']) {
      choose('.voice-model', model);
      await tab()._saveCouncil();
      expect(stored('A')[0].model).toBe(model);
    }
  });

  it('accepts the name of a council that was deleted elsewhere', async () => {
    await openLoaded({ defaultCouncilId: 'A' });
    edit('mine');
    db.shift();
    const saving = tab()._saveCouncil();
    await vi.waitFor(() => expect(window.textInputDialog.isVisible).toBe(true));
    window.textInputDialog.handleConfirm();
    await saving;
    expect(db.map(c => c.name)).toEqual(['B', 'A']);
    expect(voices(db[1].config)[0].customInstructions).toBe('mine');
  });

  it('removes a council that was already deleted elsewhere', async () => {
    await openLoaded({ defaultCouncilId: 'A' });
    db.shift();
    const deleting = tab()._deleteCouncil();
    window.confirmDialog.handleConfirm();
    await deleting;
    expect([...document.querySelectorAll(`${selector} option`)].map(o => o.value)).toEqual(['', 'B']);
    expect(window.toast.showError).not.toHaveBeenCalled();
  });
});
