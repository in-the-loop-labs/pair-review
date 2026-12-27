// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for `pair-review council` (src/councils/cli.js).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTestDatabase } from '../utils/schema.js';

const logger = require('../../src/utils/logger.js');
const Database = require('better-sqlite3');
const { CouncilRepository, GlobalSettingsRepository } = require('../../src/database.js');
const { applyConfigOverrides } = require('../../src/ai');
const { printCouncilList } = require('../../src/main');
const { runCouncilCommand } = require('../../src/councils/cli.js');
const { buildCouncilDocument } = require('../../public/js/utils/council-document.js');

const config = {
  voices: [{ provider: 'claude', model: 'opus' }],
  levels: { 1: true },
  consolidation: { provider: 'claude', model: 'opus' }
};
const documentOf = (name, extra = {}) => ({ ...buildCouncilDocument({ name, type: 'council', config }), ...extra });

let dir;
let sharedDir;
let db;
let councils;
let appConfig;
let stdout;
let stderr;
let terminal;
let answer;
const previousDir = process.env.PAIR_REVIEW_COUNCILS_DIR;
const previousCwd = process.cwd();

const run = (...argv) => runCouncilCommand(argv, {
  printCouncilList,
  openDatabase: async () => ({ db, config: appConfig, close: () => {} }),
  redirectLogs: () => {},
  write: text => { stdout += text; },
  isTerminal: () => terminal,
  ask: async () => answer
});
const add = (id, name, type = 'council') => councils.create({ id, name, type, config });
const names = async () => (await councils.list()).map(c => c.name).sort();
const writeDocument = (file, content) => fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
const share = name => writeDocument(path.join(sharedDir, 'team.council.json'), documentOf(name));

/** Run the real command, with `dir` as its home. */
const spawnCouncil = (...argv) => spawnSync(process.execPath, [path.join(__dirname, '../../bin/pair-review.js'), 'council', ...argv], {
  cwd: dir,
  env: { ...process.env, HOME: dir, PAIR_REVIEW_DB_NAME: '', PAIR_REVIEW_COUNCILS_DIR: '' },
  input: '',
  encoding: 'utf8',
  timeout: 20000
});

const ID_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const ID_B = 'bbbbbbbb-0000-4000-8000-000000000002';

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-cli-'));
  sharedDir = path.join(dir, 'shared');
  fs.mkdirSync(sharedDir);
  process.env.PAIR_REVIEW_COUNCILS_DIR = sharedDir;
  process.chdir(dir);
  db = await createTestDatabase();
  councils = new CouncilRepository(db);
  appConfig = {};
  applyConfigOverrides(appConfig);
  stdout = '';
  stderr = '';
  terminal = false;
  answer = '';
  vi.spyOn(console, 'log').mockImplementation((...a) => { stdout += a.join(' ') + '\n'; });
  vi.spyOn(console, 'error').mockImplementation((...a) => { stderr += a.join(' ') + '\n'; });
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  process.chdir(previousCwd);
  process.env.PAIR_REVIEW_COUNCILS_DIR = previousDir;
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  db.close();
});

describe('council commands', () => {
  beforeEach(() => add(ID_A, 'Security Review'));

  it('lists and shows', async () => {
    expect(await run('list')).toBe(0);
    expect(stdout).toContain('Security Review');

    stdout = '';
    expect(await run('show', 'Security')).toBe(0);
    expect(JSON.parse(stdout)).toEqual(documentOf('Security Review'));
  });

  it('exports to the default file name and does not overwrite', async () => {
    expect(await run('export', 'Security')).toBe(0);
    expect(JSON.parse(fs.readFileSync('security-review.council.json', 'utf8'))).toEqual(documentOf('Security Review'));

    writeDocument('security-review.council.json', 'mine');
    expect(await run('export', 'Security')).toBe(1);
    expect(fs.readFileSync('security-review.council.json', 'utf8')).toBe('mine');
  });

  it('imports a new council and replaces one, which keeps its id', async () => {
    writeDocument('new.json', documentOf('Docs'));
    expect(await run('import', 'new.json')).toBe(0);
    expect(await names()).toEqual(['Docs', 'Security Review']);

    writeDocument('other.json', documentOf('Security 2'));
    expect(await run('import', 'other.json', '--replace', 'security review')).toBe(0);
    expect((await councils.getById(ID_A)).name).toBe('Security 2');
  });

  it('exports an old council without a type as an advanced one', async () => {
    const levels = { levels: { 1: { enabled: true, voices: [{ provider: 'claude', model: 'opus' }] } } };
    await councils.create({ id: ID_B, name: 'Old', type: 'advanced', config: levels });
    db.prepare('UPDATE councils SET type = NULL WHERE id = ?').run(ID_B);

    expect(await run('export', 'Old')).toBe(0);
    expect(await run('import', 'old.council.json', '--replace', 'Old')).toBe(0);
    expect(await councils.getById(ID_B)).toMatchObject({ type: 'advanced', config: levels });
  });

  it('refuses an empty --replace instead of importing a new council', async () => {
    writeDocument('new.json', documentOf('Docs'));
    expect(await run('import', 'new.json', '--replace=')).toBe(1);
    expect(stderr).toContain('--replace requires a value');
    expect(await names()).toEqual(['Security Review']);
  });

  it('writes nothing for a broken file', async () => {
    writeDocument('broken.json', documentOf('Broken', { config: { voices: [] } }));
    writeDocument('not-json.json', '{');
    expect(await run('import', 'broken.json')).toBe(1);
    expect(await run('import', 'not-json.json', '--replace', ID_A)).toBe(1);
    expect(stderr).toContain('Cannot import broken.json');
    expect(await names()).toEqual(['Security Review']);
  });

  it('renames and duplicates', async () => {
    expect(await run('rename', 'aaaaaaaa', ' security review! ')).toBe(0);
    expect(await names()).toEqual(['security review!']);
    expect(await run('duplicate', 'security', 'Copy')).toBe(0);
    expect(await names()).toEqual(['Copy', 'security review!']);
  });

  it('refuses names that clash', async () => {
    await add(ID_B, 'Docs');
    share('Team Choice');
    writeDocument('clash.json', documentOf('team-choice'));

    expect(await run('rename', 'Docs', 'security_review')).toBe(1);
    expect(await run('duplicate', 'Docs', 'DOCS')).toBe(1);
    expect(await run('import', 'clash.json')).toBe(1);
    expect(await run('import', 'clash.json', '--replace', 'Docs')).toBe(1);
    expect(await names()).toEqual(['Docs', 'Security Review', 'Team Choice']);
  });

  it('deletes by exact name after a yes, and never by a fragment', async () => {
    expect(await run('delete', 'Security', '--yes')).toBe(1);
    expect(await run('delete', 'security-review', '--yes')).toBe(1);
    terminal = true;
    answer = 'n';
    expect(await run('delete', 'Security Review')).toBe(1);
    expect(await names()).toEqual(['Security Review']);

    answer = 'y';
    expect(await run('delete', 'SECURITY REVIEW')).toBe(0);
    expect(await names()).toEqual([]);
  });

  it('deletes nothing without a terminal and without --yes', async () => {
    expect(await run('delete', 'Security Review')).toBe(1);
    expect(stderr).toContain('--yes');
    expect(await names()).toEqual(['Security Review']);
  });

  it('asks for the full id when a name matches two councils', async () => {
    await add(ID_B, 'security review');
    expect(await run('delete', 'Security Review', '--yes')).toBe(1);
    expect(stderr).toContain(ID_A);
    expect(stderr).toContain(ID_B);
    expect(await names()).toHaveLength(2);
  });

  it('fails when the council is gone by the time of the write', async () => {
    vi.spyOn(CouncilRepository.prototype, 'delete').mockResolvedValue(false);
    expect(await run('delete', ID_A, '--yes')).toBe(1);
    expect(stderr).toContain('no longer exists');
  });

  it('keeps shared councils read-only, but duplicates them', async () => {
    share('Team Choice');
    writeDocument('mine.json', documentOf('Mine'));
    for (const argv of [
      ['delete', 'Team Choice', '--yes'],
      ['rename', 'file:team', 'Mine'],
      ['import', 'mine.json', '--replace', 'Team Choice']
    ]) {
      stderr = '';
      expect(await run(...argv)).toBe(1);
      expect(stderr).toContain(path.join(sharedDir, 'team.council.json'));
    }
    expect(await run('duplicate', 'file:team', 'My Team')).toBe(0);
    expect(await names()).toEqual(['My Team', 'Security Review', 'Team Choice']);
  });
});

describe('council init', () => {
  const externalTool = capabilities => ({
    default_provider: 'cli-tool',
    providers: { 'cli-tool': { type: 'executable', name: 'Tool', command: 'tool', capabilities, models: [{ id: 'v1', tier: 'balanced', default: true }] } }
  });

  it.each([
    ['council', {}],
    ['advanced', {}],
    ['council', externalTool()],
    ['advanced', externalTool()],
    ['advanced', externalTool({ consolidation: true })]
  ])('writes a document of type %s that imports unchanged', async (type, settings) => {
    appConfig = settings;
    applyConfigOverrides(appConfig);

    expect(await run('init', 'Starter', `--type=${type}`)).toBe(0);
    expect(stdout).toContain('pair-review council import starter.council.json');
    const written = JSON.parse(fs.readFileSync('starter.council.json', 'utf8'));
    // A real id, not the alias "opus", and not the external tool
    expect(JSON.stringify(written)).not.toContain('cli-tool');
    expect(written.config.consolidation.provider).toBe('claude');
    expect(written.config.consolidation.model).not.toBe('opus');

    expect(await run('import', 'starter.council.json')).toBe(0);
    const [saved] = await councils.list();
    expect(saved.type).toBe(type);
    expect(saved.config).toEqual(written.config);
  });

  it('uses the database and provider of the config file, and the settings page over it', () => {
    const home = path.join(dir, '.pair-review');
    fs.mkdirSync(home);
    writeDocument(path.join(home, 'config.json'), { db_name: 'other.db', default_provider: 'antigravity' });
    const providerOf = file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).config.voices[0].provider;

    expect(spawnCouncil('init', 'Starter', 'first.json').status).toBe(0);
    expect(providerOf('first.json')).toBe('antigravity');
    expect(fs.readdirSync(home).filter(name => name.endsWith('.db'))).toEqual(['other.db']);

    const other = new Database(path.join(home, 'other.db'));
    new GlobalSettingsRepository(other).set('default_provider', 'codex');
    other.close();
    expect(spawnCouncil('init', 'Starter', 'second.json').status).toBe(0);
    expect(providerOf('second.json')).toBe('codex');
  });

  it('does not overwrite a file', async () => {
    writeDocument('mine.json', 'mine');
    expect(await run('init', 'Starter', 'mine.json')).toBe(1);
    expect(fs.readFileSync('mine.json', 'utf8')).toBe('mine');
  });
});

describe('council arguments', () => {
  it.each([
    [['delete', 'Security Review', '--force']],
    [['delete', 'Security Review', '--type', 'council']],
    [['delete', 'Security Review', '--yes', '--local']],
    [['delete', 'Security Review', 'Docs', '--yes']],
    [['init', 'Starter', '--type=']],
    [['rename', 'Security Review']]
  ])('refuses %j', async argv => {
    await add(ID_A, 'Security Review');
    expect(await run(...argv)).toBe(1);
    expect(await names()).toEqual(['Security Review']);
    expect(fs.readdirSync(dir)).toEqual(['shared']);
  });

  it('prints its own help', async () => {
    expect(await run('--help')).toBe(0);
    expect(stdout).toContain('Usage: pair-review council');
  });

  it('takes a global flag after -- as an operand, not as the MCP mode', () => {
    const result = spawnCouncil('show', '--', '--mcp');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('No council matches "--mcp"');
  });
});
