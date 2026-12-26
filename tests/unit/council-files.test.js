// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Shared councils from files: loading, changes without a restart, broken files,
 * and the places that look councils up.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { createTestDatabase } from '../utils/schema.js';

const logger = require('../../src/utils/logger.js');
const { CouncilRepository } = require('../../src/database.js');
const { resolveCouncilHandle } = require('../../src/councils/resolve-council.js');
const { resolveReviewConfig } = require('../../src/review-config.js');
const { buildCouncilDocument, councilFilename } = require('../../public/js/utils/council-document.js');

const config = { voices: [{ provider: 'claude', model: 'opus' }], levels: { 1: true } };
const doc = (name, extra = {}) => ({ ...buildCouncilDocument({ name, type: 'council', config }), ...extra });

let dir;
let db;
let councils;
const previousDir = process.env.PAIR_REVIEW_COUNCILS_DIR;
const write = (filename, content) => fs.writeFileSync(path.join(dir, filename), typeof content === 'string' ? content : JSON.stringify(content));
const ids = async () => (await councils.list()).map(c => c.id);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-files-'));
  process.env.PAIR_REVIEW_COUNCILS_DIR = dir;
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
  db = await createTestDatabase();
  councils = new CouncilRepository(db);
});

afterEach(() => {
  process.env.PAIR_REVIEW_COUNCILS_DIR = previousDir;
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('council files', () => {
  it('are listed after the saved councils, by name', async () => {
    await councils.create({ id: 'saved-1', name: 'Zed', type: 'council', config });
    write('b.council.json', doc('Beta'));
    write('a.council.json', doc('Alpha'));
    expect(await councils.list()).toMatchObject([
      { id: 'saved-1' },
      { id: 'file:a', name: 'Alpha', type: 'council', config, source: 'file' },
      { id: 'file:b', name: 'Beta' }
    ]);
    expect(await councils.getById('file:a')).toMatchObject({ name: 'Alpha', config });
    expect(await councils.getById('file:missing')).toBeNull();
  });

  it('apply at once when a file is added, changed or removed', async () => {
    expect(await ids()).toEqual([]);
    write('a.council.json', doc('Alpha'));
    expect(await ids()).toEqual(['file:a']);
    write('a.council.json', doc('Renamed'));
    expect((await councils.getById('file:a')).name).toBe('Renamed');
    fs.unlinkSync(path.join(dir, 'a.council.json'));
    expect(await ids()).toEqual([]);
  });

  it('are found under the file name that Export gives them, in any script', async () => {
    write(councilFilename('審査'), doc('審査'));
    write('cafe\u0301.council.json', doc('Café'));
    expect(await ids()).toEqual(expect.arrayContaining(['file:審査', 'file:caf\u00e9']));
  });

  it('may use the older level form, as saved councils may', async () => {
    const levels = { 1: { enabled: true, voices: config.voices } };
    write('old.council.json', doc('Old', { config: { levels } }));
    expect((await councils.getById('file:old')).config).toEqual({ levels });
  });

  it('do not break anything when the folder is missing', async () => {
    fs.rmSync(dir, { recursive: true });
    expect(await ids()).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['is not JSON', '{oops', 'JSON'],
    ['is null', 'null', 'pair_review_council'],
    ['has another version', doc('X', { pair_review_council: 2 }), 'pair_review_council'],
    ['has no name', doc('X', { name: ' ' }), 'name'],
    ['has a name that would control a terminal', doc('X', { name: 'X\u001b[2J' }), 'name'],
    ['has an unknown type', doc('X', { type: 'banana' }), 'type'],
    ['has a broken reviewer', doc('X', { config: { voices: [null], levels: { 1: true } } }), 'voices[0]'],
    ['has no config', doc('X', { config: undefined }), 'config'],
    ['is too large', doc('X', { note: 'x'.repeat(1024 * 1024) }), '1 MB']
  ])('are skipped with one warning when a file %s', async (_name, content, reason) => {
    write('bad.council.json', content);
    write('good.council.json', doc('Good'));
    expect(await ids()).toEqual(['file:good']);
    expect(await ids()).toEqual(['file:good']);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(logger.warn.mock.calls[0][0]).toContain('bad.council.json');
    expect(logger.warn.mock.calls[0][0]).toContain(reason);
  });

  it('never read a device or a folder', async () => {
    fs.symlinkSync('/dev/zero', path.join(dir, 'zero.council.json'));
    fs.mkdirSync(path.join(dir, 'folder.council.json'));
    execFileSync('mkfifo', [path.join(dir, 'pipe.council.json')]);
    write('notes.json', doc('Not a council file'));
    expect(await ids()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });

  it('are skipped with a warning when a link leads nowhere', async () => {
    fs.symlinkSync(path.join(dir, 'gone.json'), path.join(dir, 'linked.council.json'));
    expect(await ids()).toEqual([]);
    expect(await ids()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(logger.warn.mock.calls[0][0]).toMatch(/linked\.council\.json.*missing file/);
    write('gone.json', doc('Linked'));
    expect(await ids()).toEqual(['file:linked']);
  });

  it.skipIf(process.getuid?.() === 0)('are skipped with a warning when unreadable', async () => {
    write('secret.council.json', doc('Secret'));
    fs.chmodSync(path.join(dir, 'secret.council.json'), 0);
    expect(await ids()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it('never send control characters to the terminal', async () => {
    write('x\u001b[31m\nred.council.json', doc('Red'));
    write('broken.council.json', '\u001b[2J');
    expect(await ids()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    for (const [message] of logger.warn.mock.calls) expect(message).not.toMatch(/\p{Cc}/u);
  });

  it('warn again when a removed broken file comes back', async () => {
    for (let i = 1; i <= 2; i++) {
      write('bad.council.json', '{oops');
      await ids();
      expect(logger.warn).toHaveBeenCalledTimes(i);
      fs.unlinkSync(path.join(dir, 'bad.council.json'));
      await ids();
    }
  });

  it('keep one of two file names that differ only in how accents are encoded', async () => {
    write('caf\u00e9.council.json', doc('Café'));
    vi.spyOn(fs.promises, 'readdir').mockResolvedValue(['cafe\u0301.council.json', 'caf\u00e9.council.json']);
    if (!fs.existsSync(path.join(dir, 'cafe\u0301.council.json'))) write('cafe\u0301.council.json', doc('Café'));
    expect(await ids()).toEqual(['file:caf\u00e9']);
    expect(await ids()).toEqual(['file:caf\u00e9']);
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});

describe('looking up a council file', () => {
  it('works by name, slug and id', async () => {
    write('team.council.json', doc('Dream Team'));
    for (const handle of ['Dream Team', 'dream-team', 'file:team']) {
      expect((await resolveCouncilHandle(db, handle)).id).toBe('file:team');
    }
  });

  it('works however the accents in the id are encoded', async () => {
    write('caf\u00e9.council.json', doc('Bravo'));
    expect((await councils.getById('file:cafe\u0301')).id).toBe('file:caf\u00e9');
    expect((await resolveCouncilHandle(db, 'file:cafe\u0301')).id).toBe('file:caf\u00e9');
  });

  it('asks which one when a saved council has the same name', async () => {
    await councils.create({ id: 'saved-1', name: 'Dream Team', type: 'council', config });
    write('team.council.json', doc('Dream Team'));
    await expect(resolveCouncilHandle(db, 'Dream Team')).rejects.toThrow(/Ambiguous[^]*saved-1[^]*file:team/);
  });

  it('never takes a file id for part of a name', async () => {
    await councils.create({ id: 'saved-1', name: 'Profile Team', type: 'council', config });
    write('team-b.council.json', doc('Bravo'));
    for (const handle of ['file:team', 'File:team']) {
      await expect(resolveCouncilHandle(db, handle)).rejects.toThrow(/No council matches/);
    }
  });

  it('works for the global and the repository default council', async () => {
    write('team.council.json', doc('Dream Team'));
    expect((await resolveReviewConfig(db, 'o/r', {}, { default_council_id: 'file:team' })).council.id).toBe('file:team');
    db.prepare("INSERT INTO repo_settings (repository, default_council_id) VALUES ('o/r', 'file:team')").run();
    expect((await resolveReviewConfig(db, 'o/r', {}, {})).council.id).toBe('file:team');
  });
});
