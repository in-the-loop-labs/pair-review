// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * The "Councils" section of the settings page, with the real council tabs and
 * dialogs, against a small fake of the councils API.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

require('../../public/js/components/TimeoutSelect.js');
global.TimeoutSelect = window.TimeoutSelect;
window.CouncilDocument = require('../../public/js/utils/council-document.js');
const { ConfirmDialog } = require('../../public/js/components/ConfirmDialog.js');
require('../../public/js/components/TextInputDialog.js');
const TextInputDialog = window.textInputDialog.constructor;
window.CouncilConfigTab = require('../../public/js/components/CouncilConfigTab.js').CouncilConfigTab;
window.VoiceCentricConfigTab = require('../../public/js/components/VoiceCentricConfigTab.js').VoiceCentricConfigTab;
window.AdvancedConfigTab = require('../../public/js/components/AdvancedConfigTab.js').AdvancedConfigTab;
window.CouncilDropdown = require('../../public/js/components/CouncilDropdown.js').CouncilDropdown;
window.CouncilCard = require('../../public/js/components/CouncilCard.js').CouncilCard;
const { CouncilManager } = require('../../public/js/components/CouncilManager.js');
const { SettingsPage } = require('../../public/js/settings.js');

const PROVIDERS = [{ id: 'claude', name: 'Claude', models: [
  { id: 'opus-x', name: 'opus-x', tier: 'balanced', default: true }, { id: 'sonnet-x', name: 'sonnet-x', tier: 'balanced' }
] }];
const voice = { provider: 'claude', model: 'opus-x', tier: 'balanced' };
const council = (name, extra = {}) => ({
  id: `id-${name}`, name, type: 'council',
  config: { voices: [voice], levels: { 1: true, 2: true, 3: true }, consolidation: voice }, ...extra
});
const advanced = name => council(name, {
  type: 'advanced',
  config: { levels: { 1: { enabled: true, voices: [voice] }, 2: { enabled: false, voices: [] }, 3: { enabled: false, voices: [] } }, consolidation: voice }
});
const clone = value => JSON.parse(JSON.stringify(value));

let db;
let writes;
let fail;    // (method, url) => whether the server answers 500
let hold;    // a promise that writes wait for
let page;
let manager;

beforeEach(() => {
  document.body.innerHTML = '<div id="mount"></div>';
  db = [];
  writes = [];
  fail = () => false;
  hold = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.toast = { showWarning: vi.fn(), showError: vi.fn(), showSuccess: vi.fn() };
  window.confirmDialog = new ConfirmDialog();
  window.textInputDialog = new TextInputDialog();
  page = {
    getProviders: () => PROVIDERS,
    getDefaultModel: () => ({ provider: 'claude', model: 'opus-x' }),
    isDefault: () => false,
    resolveModelDisplay: (provider, model) => ({ providerName: provider, modelName: model }),
    onCouncils: vi.fn()
  };
  global.fetch = vi.fn(async (url, { method = 'GET', body } = {}) => {
    const respond = (status, data) => ({ ok: status < 400, status, json: async () => clone(data) });
    const data = body && JSON.parse(body);
    if (method !== 'GET') {
      writes.push({ method, url, data });
      await hold;
    }
    if (fail(method, url)) return respond(500, { error: 'disk full' });
    const id = decodeURIComponent(url.split('/').pop());
    const index = db.findIndex(c => c.id === id);
    if (method === 'GET') return id === 'councils' ? respond(200, { councils: db }) : respond(index < 0 ? 404 : 200, { council: db[index] ?? null });
    if (method === 'POST') {
      db.push({ id: `id-${data.name}`, ...data });
      return respond(201, { council: db.at(-1) });
    }
    if (index < 0) return respond(404, { error: 'Council not found' });
    if (method === 'DELETE') return respond(200, db.splice(index, 1));
    Object.assign(db[index], data);
    return respond(200, { council: db[index] });
  });
});

afterEach(() => {
  manager?.destroy();
  manager = null;
  vi.restoreAllMocks();
});

const $ = selector => document.querySelector(selector);
const text = () => $('.council-manager').textContent;
const names = () => [...document.querySelectorAll('.council-manager__name')].map(el => el.textContent);
const button = label => $(`.council-manager [aria-label="${label}"]`);
const idle = () => vi.waitFor(() => expect($('.council-manager').inert).toBeFalsy());
const editor = () => $('.council-manager__editor');

async function mount(councils) {
  db = councils;
  manager = new CouncilManager($('#mount'), page);
  await manager.ready;
}
async function press(element) {
  element.click();
  await idle();
}
/** Answer the open name dialog. */
async function answerName(name) {
  await vi.waitFor(() => expect(window.textInputDialog.isVisible).toBe(true));
  $('#text-input-dialog-input').value = name;
  window.textInputDialog.handleConfirm();
}
async function answerQuestion(yes) {
  await vi.waitFor(() => expect(window.confirmDialog.isVisible).toBe(true));
  const message = $('#confirm-dialog-message').textContent;
  $(yes ? '#confirm-dialog-btn' : '#confirm-dialog .modal-footer [data-action="cancel"]').click();
  return message;
}
const edit = (value = 'mine') => {
  const input = editor().querySelector('.voice-instructions-input');
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const leavingWarns = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

describe('the list', () => {
  it('shows every council with its type, by name', async () => {
    await mount([council('Beta'), advanced('alpha')]);
    expect(names()).toEqual(['alpha', 'Beta']);
    expect([...document.querySelectorAll('.council-type-badge')].map(b => b.textContent)).toEqual(['Advanced', 'Standard']);
    expect($('.council-manager__card').textContent).toContain('opus-x');
  });

  it('says that there are no councils', async () => {
    await mount([]);
    expect(text()).toContain('No councils yet');
    expect($('.council-manager__new').open).toBe(true);
  });

  it('says that loading failed, and tries again', async () => {
    fail = () => true;
    await mount([council('A')]);
    expect(text()).toContain('could not be loaded');
    expect(text()).not.toContain('No councils yet');
    fail = () => false;
    await press($('.council-manager__retry'));
    expect(names()).toEqual(['A']);
  });

  it('offers only Duplicate and Export for a shared council', async () => {
    await mount([council('Team', { id: 'file:team', source: 'file' })]);
    expect($('.badge-shared')).not.toBeNull();
    expect([...document.querySelectorAll('.council-manager__actions button')].map(b => b.textContent)).toEqual(['Duplicate', 'Export']);
  });

  it('shows a name with HTML as text, everywhere', async () => {
    const name = '<img src=x onerror=alert(1)>';
    await mount([council(name)]);
    expect(names()).toEqual([name]);
    $('.council-manager [data-action="delete"]').click();
    expect(await answerQuestion(false)).toContain(name);
    await idle();
    await press($('.council-manager [data-action="edit"]'));
    expect($('.council-manager__heading').textContent).toBe(name);
    expect(document.querySelector('img')).toBeNull();
  });

  it('exports the saved council', async () => {
    const exported = vi.spyOn(window.CouncilConfigTab, 'exportCouncil').mockResolvedValue();
    await mount([council('A')]);
    await press(button('Export A'));
    expect(exported.mock.calls[0][0]).toMatchObject(council('A'));
  });
});

describe('rename, duplicate and delete', () => {
  it('renames, sending only the name', async () => {
    await mount([council('A')]);
    button('Rename A').click();
    await answerName('B');
    await idle();
    expect(writes).toEqual([{ method: 'PUT', url: '/api/councils/id-A', data: { name: 'B' } }]);
    expect(names()).toEqual(['B']);
    expect(document.activeElement).toBe(button('Rename B'));
  });

  it('lets a council change the case of its own name', async () => {
    await mount([council('A')]);
    button('Rename A').click();
    await answerName('a');
    await idle();
    expect(names()).toEqual(['a']);
  });

  it.each(['Rename', 'Duplicate'])('%s refuses a name another council has', async (action) => {
    await mount([council('A'), council('Caf\u00e9')]);
    button(`${action} A`).click();
    await answerName('CAFE\u0301');
    await vi.waitFor(() => expect(window.toast.showWarning).toHaveBeenCalledWith(expect.stringContaining('already named')));
    await vi.waitFor(() => expect(window.textInputDialog.isVisible).toBe(true));
    window.textInputDialog.handleCancel();
    await idle();
    expect(writes).toEqual([]);
  });

  it('duplicates a shared council', async () => {
    const shared = council('Team', { id: 'file:team', source: 'file' });
    await mount([shared]);
    button('Duplicate Team').click();
    await vi.waitFor(() => expect($('#text-input-dialog-input').value).toBe('Team (copy)'));
    await answerName('Mine');
    await idle();
    expect(writes).toEqual([{ method: 'POST', url: '/api/councils', data: { name: 'Mine', type: 'council', config: shared.config } }]);
    expect(names()).toEqual(['Mine', 'Team']);
  });

  it('treats an old council without a type as an advanced one', async () => {
    await mount([{ ...advanced('Old'), type: null }]);
    button('Duplicate Old').click();
    await answerName('New');
    await idle();
    expect(writes[0].data).toMatchObject({ name: 'New', type: 'advanced' });
  });

  it('shows and duplicates a Standard council in the older shape', async () => {
    const old = council('Old', { source: 'file', config: {
      levels: { 1: { enabled: true, voices: [voice] }, 2: { enabled: false, voices: [] } }, orchestration: voice
    } });
    await mount([old]);
    expect($('.council-card-summary').textContent).toBe('Levels 1');
    expect($('.council-card-reviewers').textContent).toContain('opus-x');
    button('Duplicate Old').click();
    await answerName('New');
    await idle();
    expect(writes[0].data).toEqual({
      name: 'New', type: 'council', config: { voices: [voice], levels: { 1: true, 2: false }, consolidation: voice }
    });
  });

  it('leaves Enter to the focused button of the name dialog, and ignores a held one', async () => {
    await mount([council('A')]);
    button('Duplicate A').click();
    await vi.waitFor(() => expect(window.textInputDialog.isVisible).toBe(true));
    const enter = (target, repeat = false) => target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }));
    enter($('#text-input-dialog .modal-footer [data-action="cancel"]'));
    enter($('#text-input-dialog-input'), true);
    expect(window.textInputDialog.isVisible).toBe(true);
    enter($('#text-input-dialog-input'));
    await idle();
    expect(writes).toHaveLength(1);
  });

  it('deletes only when the user agrees', async () => {
    await mount([council('A')]);
    button('Delete A').click();
    expect(await answerQuestion(false)).not.toContain('default');
    await idle();
    expect(writes).toEqual([]);
    button('Delete A').click();
    await answerQuestion(true);
    await idle();
    expect(text()).toContain('No councils yet');
    expect(document.activeElement).toBe($('.council-manager__new > summary'));
  });

  it('says in the question that the council is the default', async () => {
    page.isDefault = id => id === 'id-A';
    await mount([council('A')]);
    button('Delete A').click();
    expect(await answerQuestion(false)).toContain('your default for analysis');
  });

  it('says why a change failed, and keeps the council', async () => {
    await mount([council('A')]);
    fail = method => method === 'DELETE';
    button('Delete A').click();
    await answerQuestion(true);
    await idle();
    expect(window.toast.showError).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    expect(names()).toEqual(['A']);
  });

  it('notices a council that was deleted elsewhere', async () => {
    await mount([council('A')]);
    db = [];
    await press(button('Edit A'));
    expect(editor()).toBeNull();
    expect(window.toast.showWarning).toHaveBeenCalledWith('"A" no longer exists.');
  });
});

describe.each([['council', council], ['advanced', advanced]])('the editor of type %s', (type, make) => {
  it('has nothing that switches or manages councils', async () => {
    await mount([make('A')]);
    await press(button('Edit A'));
    expect(document.activeElement.textContent).toBe('A');
    for (const part of ['selector', 'save-btn', 'save-as-btn', 'export-btn', 'delete-btn', 'custom-instructions', 'repo-instructions']) {
      expect(editor().querySelector(`[id$="${part}"]`), part).toBeNull();
    }
  });

  it('still has them in the analysis dialog', () => {
    const TabClass = type === 'council' ? window.VoiceCentricConfigTab : window.AdvancedConfigTab;
    $('#mount').innerHTML = `<div id="${TabClass.TIMEOUT_DOM.panelId}"></div>`;
    new TabClass($('#mount')).inject($('#mount').firstElementChild);
    for (const part of ['selector', 'save-btn', 'save-as-btn', 'export-btn', 'delete-btn', 'custom-instructions']) {
      expect($(`#mount [id$="${part}"]`), part).not.toBeNull();
    }
  });

  it('closes once the council is saved', async () => {
    await mount([make('A')]);
    await press(button('Edit A'));
    expect(button('Save A').disabled).toBe(true);
    edit();
    await press(button('Save A'));
    expect(editor()).toBeNull();
    expect(JSON.stringify(db[0].config)).toContain('mine');
    expect(document.activeElement).toBe(button('Edit A'));
  });

  it('stays open with the edits when saving fails', async () => {
    await mount([make('A')]);
    await press(button('Edit A'));
    edit();
    fail = method => method === 'PUT';
    await press(button('Save A'));
    expect(window.toast.showError).toHaveBeenCalled();
    expect(editor().querySelector('.voice-instructions-input').value).toBe('mine');
    expect(leavingWarns()).toBe(true);
    fail = () => false;
    await press(button('Save A'));
    expect(JSON.stringify(db[0].config)).toContain('mine');
  });

  it('stays open when the council is not valid', async () => {
    await mount([make('A')]);
    await press(button('Edit A'));
    editor().querySelectorAll('input[type="checkbox"]').forEach((box) => { if (box.checked) box.click(); });
    await press(button('Save A'));
    expect(writes).toEqual([]);
    expect(editor()).not.toBeNull();
  });

  it('stays open when the user does not overwrite a newer version', async () => {
    await mount([make('A')]);
    await press(button('Edit A'));
    edit();
    db[0].config.consolidation = { ...voice, model: 'sonnet-x' };
    button('Save A').click();
    await answerQuestion(false);
    await idle();
    expect(writes).toEqual([]);
    expect(editor().querySelector('.voice-instructions-input').value).toBe('mine');
  });

  it('asks before Back drops edits, and only then', async () => {
    await mount([make('A')]);
    await press(button('Edit A'));
    expect(leavingWarns()).toBe(false);
    await press(button('Back to the list from A'));
    expect(editor()).toBeNull();

    await press(button('Edit A'));
    edit();
    expect(leavingWarns()).toBe(true);
    button('Back to the list from A').click();
    await answerQuestion(false);
    await idle();
    expect(editor().querySelector('.voice-instructions-input').value).toBe('mine');
    button('Back to the list from A').click();
    await answerQuestion(true);
    await idle();
    expect(editor()).toBeNull();
    expect(leavingWarns()).toBe(false);
    expect(writes).toEqual([]);
  });

  it('creates a council with the default model, under a free name', async () => {
    await mount([make('A')]);
    await press(document.querySelectorAll('.council-manager__type')[type === 'council' ? 0 : 1]);
    const save = editor().querySelector('.council-manager__btn--primary');
    save.click();
    await answerName('a');
    await vi.waitFor(() => expect(window.toast.showWarning).toHaveBeenCalled());
    await answerName('B');
    await idle();
    expect(writes).toHaveLength(1);
    expect(writes[0].data).toMatchObject({ name: 'B', type });
    expect(JSON.stringify(writes[0].data.config)).toContain('opus-x');
    expect(names()).toEqual(['A', 'B']);
    expect(document.activeElement).toBe(button('Edit B'));
  });

  it('stays open when the name dialog is cancelled', async () => {
    await mount([]);
    await press(document.querySelectorAll('.council-manager__type')[type === 'council' ? 0 : 1]);
    edit();
    editor().querySelector('.council-manager__btn--primary').click();
    await vi.waitFor(() => expect(window.textInputDialog.isVisible).toBe(true));
    window.textInputDialog.handleCancel();
    await idle();
    expect(editor().querySelector('.voice-instructions-input').value).toBe('mine');
  });

  it('a save that ends after the section was removed changes nothing', async () => {
    await mount([make('A')]);
    await press(button('Edit A'));
    edit();
    let release;
    hold = new Promise((resolve) => { release = resolve; });
    button('Save A').click();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    const root = $('.council-manager');
    manager.destroy();
    page.onCouncils.mockClear();
    release();
    await vi.waitFor(() => expect(root.inert).toBe(false));
    expect(window.toast.showSuccess).not.toHaveBeenCalled();
    expect(page.onCouncils).not.toHaveBeenCalled();
    expect(leavingWarns()).toBe(false);
  });
});

describe('on the settings page', () => {
  it('a change refreshes the "Default for Analysis" control', async () => {
    window.CouncilManager = CouncilManager;
    window.resolveProviderModelPair = () => ({ provider: 'claude', model: 'opus-x' });
    $('#mount').innerHTML = '<div id="settings-sections"></div><div id="councils-manager"></div>';
    db = [council('A')];
    const settings = Object.create(SettingsPage.prototype);
    Object.assign(settings, {
      providers: PROVIDERS, councils: clone(db), settingsByKey: { default_council_id: { value: 'id-A' } }, _councilManager: null
    });
    settings.mountCouncilDropdowns = vi.fn();
    settings.mountCouncils();
    manager = settings._councilManager;
    await manager.ready;
    expect(settings.mountCouncilDropdowns).not.toHaveBeenCalled();

    button('Delete A').click();
    expect(await answerQuestion(true)).toContain('your default for analysis');
    await idle();
    expect(settings.councils).toEqual([]);
    expect(settings.mountCouncilDropdowns).toHaveBeenCalledOnce();
  });
});
