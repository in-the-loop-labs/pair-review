// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * Export: the council document format, its file name, and the Export button of
 * both council tabs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

require('../../public/js/components/TimeoutSelect.js');
global.TimeoutSelect = window.TimeoutSelect;
const { buildCouncilDocument, councilFilename } = require('../../public/js/utils/council-document.js');
const { VoiceCentricConfigTab } = require('../../public/js/components/VoiceCentricConfigTab.js');
const { AdvancedConfigTab } = require('../../public/js/components/AdvancedConfigTab.js');

const voice = { provider: 'claude', model: 'opus-x', tier: 'balanced', timeout: 600000 };
const gone = { provider: 'gone', model: 'g1', note: 'kept' };

describe('council documents', () => {
  it('carry the format version, name, type and config', () => {
    const config = { voices: [voice], levels: { 1: true } };
    expect(buildCouncilDocument({ name: ' Dream Team ', type: 'council', config }))
      .toEqual({ pair_review_council: 1, name: 'Dream Team', type: 'council', config });
  });

  it.each([
    ['Dream Team!', 'dream-team.council.json'],
    ['審査', '審査.council.json'],
    ['Обзор Кода', 'обзор-кода.council.json'],
    ['../../etc/passwd', 'etc-passwd.council.json'],
    ['🚀', 'council.council.json'],
    // Windows reserves these names, whatever follows the first dot.
    ['Con', 'con-council.council.json'],
    ['LPT1!', 'lpt1-council.council.json'],
    ['Console', 'console.council.json']
  ])('name the file of %s %s', (name, filename) => {
    expect(councilFilename(name)).toBe(filename);
  });

  it('keep the file name of a very long name within 255 bytes', () => {
    for (const letter of ['審', '𠀀']) {
      expect(Buffer.byteLength(councilFilename(letter.repeat(200)))).toBeLessThanOrEqual(255);
    }
  });
});

describe.each([
  ['council', VoiceCentricConfigTab, { voices: [voice, gone], levels: { 1: true, 2: false, 3: false } }],
  ['advanced', AdvancedConfigTab, { levels: { 1: { enabled: true, voices: [voice, gone] }, 2: { enabled: false, voices: [] }, 3: { enabled: false, voices: [] } }, orchestration: voice }]
])('Export on the %s tab', (type, TabClass, config) => {
  let tab;
  let files;

  beforeEach(() => {
    files = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.toast = { showSuccess: vi.fn(), showWarning: vi.fn(), showError: vi.fn() };
    URL.createObjectURL = vi.fn(blob => { files.push({ blob }); return 'blob:x'; });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { files.at(-1).name = this.download; });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => {}) } });
    document.body.innerHTML = `<div id="modal"><div id="${TabClass.TIMEOUT_DOM.panelId}"></div></div>`;
    const modal = document.getElementById('modal');
    tab = new TabClass(modal);
    tab.inject(modal.firstElementChild);
    tab.setProviders({ claude: { id: 'claude', name: 'Claude', models: [{ id: 'opus-x', name: 'opus-x', tier: 'balanced', default: true }] } });
    tab.setDefaultOrchestration('claude', 'opus-x');
    tab.reset();
    tab.councils = [{ id: 'A', name: 'Dream Team', type, config }];
    tab._selectCouncil('A');
  });

  afterEach(() => {
    delete navigator.clipboard;
    vi.restoreAllMocks();
  });

  const exported = async () => JSON.parse(await new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(files[0].blob);
  }));

  it('downloads the saved council as it is stored, and copies it', async () => {
    // The form would add or rename the consolidation.
    expect(tab._readConfigFromUI()).not.toEqual(config);
    await tab._exportCouncil();
    expect(files[0].name).toBe('dream-team.council.json');
    expect(await exported()).toEqual({ pair_review_council: 1, name: 'Dream Team', type, config });
    expect(JSON.parse(navigator.clipboard.writeText.mock.calls[0][0])).toEqual(await exported());
    expect(window.toast.showSuccess).toHaveBeenCalledWith('Council exported and copied to clipboard');
  });

  it('exports unsaved edits', async () => {
    const input = tab._panel().querySelector('.voice-instructions-input:not([id])');
    input.value = 'mine';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await tab._exportCouncil();
    const doc = await exported();
    expect((doc.config.voices || doc.config.levels[1].voices)[0].customInstructions).toBe('mine');
  });

  it('downloads even when the clipboard is refused', async () => {
    navigator.clipboard.writeText.mockRejectedValue(new Error('denied'));
    await tab._exportCouncil();
    expect(files).toHaveLength(1);
    expect(window.toast.showSuccess).toHaveBeenCalledWith('Council exported');
  });

  it('refuses a new council when no provider can be chosen', async () => {
    tab.setProviders({});
    tab.reset();
    await tab._exportCouncil();
    expect(files).toHaveLength(0);
    expect(window.toast.showWarning).toHaveBeenCalledWith(expect.stringContaining('available provider'));
    expect(tab.validate()).toBe(false);
  });

  it('enables Save As once a provider becomes available', () => {
    const { providers } = tab;
    const saveAs = tab._panel().querySelector(tab._id('actions', 'save-as-btn'));
    tab.setProviders({});
    tab.reset();
    expect(saveAs.disabled).toBe(true);
    tab.setProviders(providers);
    expect(saveAs.disabled).toBe(false);
  });

  it('refuses an edited council that could not be saved', async () => {
    tab._panel().querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = false; });
    tab._markDirty();
    await tab._exportCouncil();
    expect(files).toHaveLength(0);
    expect(window.toast.showWarning).toHaveBeenCalledOnce();
  });
});
