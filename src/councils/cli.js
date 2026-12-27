// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * `pair-review council <command>`: manage councils from the terminal.
 */

const fs = require('fs').promises;
const path = require('path');
const readline = require('readline');
const { v4: uuidv4 } = require('uuid');

const { loadConfig, resolveDbName } = require('../config');
const { initializeDatabase, CouncilRepository } = require('../database');
// From the index, which registers the built-in providers.
const { getAllProvidersInfo, applyConfigOverrides, modelMatches } = require('../ai');
const { quoteShellArgs } = require('../ai/provider');
const { GlobalSettingsService } = require('../settings/global-settings-service');
const { resolveSingleProviderModel } = require('../review-config');
const { redirectConsoleToStderr } = require('../mcp-stdio');
const logger = require('../utils/logger');
const { foldName, slugifyCouncilName, buildCouncilDocument, councilFilename } = require('../../public/js/utils/council-document');
const { COUNCIL_TYPES, normalizeCouncilConfig } = require('./council-validation');
const { isFileCouncilId, councilFileName, councilsDir, parseCouncilDocument } = require('./council-files');
const { resolveCouncilHandle, shortId } = require('./resolve-council');

const USAGE = `Usage: pair-review council <command>

  list                                   List councils and their handles
  show <council>                         Print a council document
  init <name> [file] [--type <type>]     Write a starter document (council or advanced)
  export <council> [file]                Write a council's document to a file
  import <file> [--replace <council>]    Save a document as a new council, or over one
  rename <council> <new-name>
  duplicate <council> <new-name>         Also makes an editable copy of a shared council
  delete <council> [--yes]

<council> is a name or an id. rename, delete and --replace take only the exact
name or id; show, export and duplicate also take a part of a name.
Shared councils (file:...) are read-only. Files are never overwritten.
`;

// Operands in brackets are optional. Flags that are `true` take a value.
const COMMANDS = {
  list: { operands: [] },
  show: { operands: ['council'] },
  init: { operands: ['name', '[file]'], flags: { type: true } },
  export: { operands: ['council', '[file]'] },
  import: { operands: ['file'], flags: { replace: true } },
  rename: { operands: ['council', 'new-name'] },
  duplicate: { operands: ['council', 'new-name'] },
  delete: { operands: ['council'], flags: { yes: false } }
};

/**
 * @param {string[]} argv - What follows `council`
 * @returns {{help: true}|{command: string, operands: string[], flags: Object}}
 */
function parseCouncilArgs(argv) {
  const operands = [];
  const given = [];
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      operands.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '--help') help = true;
    else if (arg.length > 1 && arg.startsWith('-')) {
      const [, flag, value] = /^([^=]*)(?:=(.*))?$/s.exec(arg);
      // Whether the next argument is this flag's value depends on the flag alone.
      const takesNext = value === undefined && (flag === '--type' || flag === '--replace') &&
        argv[i + 1] !== undefined && !argv[i + 1].startsWith('-');
      given.push({ flag, value: takesNext ? argv[++i] : value });
    } else operands.push(arg);
  }
  if (help) return { help };

  const command = operands.shift();
  if (!command) throw new Error(`A command is required.\n\n${USAGE}`);
  if (!Object.hasOwn(COMMANDS, command)) throw new Error(`Unknown council command "${command}".\n\n${USAGE}`);
  const spec = COMMANDS[command];

  const flags = {};
  for (const { flag, value } of given) {
    const name = flag.slice(2);
    if (!flag.startsWith('--') || !Object.hasOwn(spec.flags || {}, name)) {
      throw new Error(`Unknown flag for council ${command}: ${flag}`);
    }
    if (Object.hasOwn(flags, name)) throw new Error(`${flag} is given twice`);
    if (spec.flags[name] && !value) throw new Error(`${flag} requires a value`);
    if (!spec.flags[name] && value !== undefined) throw new Error(`${flag} takes no value`);
    flags[name] = spec.flags[name] ? value : true;
  }

  const required = spec.operands.filter(o => !o.startsWith('['));
  if (operands.length < required.length) throw new Error(`council ${command} requires <${required[operands.length]}>`);
  if (operands.length > spec.operands.length) {
    throw new Error(`Too many arguments for council ${command}: ${operands.slice(spec.operands.length).join(' ')}`);
  }
  return { command, operands, flags };
}

/**
 * The council that a command may change. Unlike resolveCouncilHandle, parts of a
 * name never match: the wrong council would be lost.
 */
async function findWritableCouncil(councils, handle) {
  const matches = (await councils.list()).filter(c =>
    c.id === handle.normalize('NFC') ||
    foldName(c.name) === foldName(handle) ||
    (!isFileCouncilId(c.id) && shortId(c.id) === handle));
  if (matches.length === 0) {
    throw new Error(`No council has exactly the name or id "${handle}". See \`pair-review council list\`.`);
  }
  if (matches.length > 1) {
    throw new Error(`"${handle}" matches ${matches.length} councils. Use the full id:\n` +
      matches.map(c => `  ${c.name}  (${c.id})`).join('\n'));
  }
  const [council] = matches;
  if (isFileCouncilId(council.id)) {
    throw new Error(`"${council.name}" is a shared council and read-only here. It comes from ` +
      path.join(councilsDir(), councilFileName(council.id)));
  }
  return council;
}

function cleanName(name) {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('A council name must not be empty');
  if (/\p{Cc}/u.test(trimmed)) throw new Error('A council name must not contain control characters');
  return trimmed;
}

/** Refuse a name that would make a handle ambiguous between two councils. */
async function assertNameIsFree(councils, name, ownId) {
  const slug = slugifyCouncilName(name);
  const clash = (await councils.list()).find(c => c.id !== ownId &&
    (foldName(c.name.trim()) === foldName(name) || (slug !== '' && slugifyCouncilName(c.name) === slug)));
  if (clash) throw new Error(`The name "${name}" clashes with the council "${clash.name}" (${clash.id})`);
}

function templateConfig(type, config) {
  const wanted = resolveSingleProviderModel({}, null, config);
  // An external tool cannot run a single level or consolidate, whatever it claims.
  const usable = getAllProvidersInfo().filter(p =>
    p.models.length > 0 && !p.isExecutable && p.capabilities.consolidation !== false);
  const provider = usable.find(p => p.id === wanted.provider) || usable[0];
  if (!provider) throw new Error('No configured provider has models and can consolidate');
  // The wanted model may be an alias, or belong to the provider that was passed over.
  const model = (provider.id === wanted.provider && provider.models.find(m => modelMatches(m, wanted.model))?.id) ||
    provider.defaultModel;

  const voice = () => ({ provider: provider.id, model, tier: 'balanced' });
  if (type === 'council') {
    return { voices: [voice()], levels: { 1: true, 2: true, 3: true }, consolidation: voice() };
  }
  const level = () => ({ enabled: true, voices: [voice()] });
  return { levels: { 1: level(), 2: level(), 3: level() }, consolidation: voice() };
}

const toJson = council => JSON.stringify(buildCouncilDocument({ ...council, type: council.type || 'advanced' }), null, 2) + '\n';

async function writeNewFile(file, text) {
  try {
    await fs.writeFile(file, text, { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`${file} already exists and is not overwritten`);
    throw error;
  }
}

async function readDocument(file) {
  try {
    const { name, type, config } = parseCouncilDocument(await fs.readFile(file, 'utf8'));
    return { name, type, config: normalizeCouncilConfig(config, type) };
  } catch (error) {
    // A JSON error quotes the file, which may hold terminal control characters.
    throw new Error(`Cannot import ${file}: ${error.message.replace(/\p{Cc}+/gu, ' ')}`);
  }
}

function assertChanged(changed, council) {
  if (!changed) throw new Error(`Nothing changed: the council "${council.name}" no longer exists`);
}

const RUN = {
  async list({ io, db }) {
    await io.printCouncilList(db);
  },

  async show({ io, db, operands: [handle] }) {
    io.write(toJson(await resolveCouncilHandle(db, handle)));
  },

  async init({ config, operands: [rawName, file], flags }) {
    const type = flags.type || 'council';
    const name = cleanName(rawName);
    const target = file ?? councilFilename(name);
    await writeNewFile(target, toJson({ name, type, config: templateConfig(type, config) }));
    const args = quoteShellArgs([...(target.startsWith('-') ? ['--'] : []), target]).join(' ');
    console.log(`Wrote ${target}\nEdit it, then run: pair-review council import ${args}`);
  },

  async export({ db, operands: [handle, file] }) {
    const council = await resolveCouncilHandle(db, handle);
    const target = file ?? councilFilename(council.name);
    await writeNewFile(target, toJson(council));
    console.log(`Wrote ${target}`);
  },

  async import({ councils, operands: [file], flags }) {
    const document = await readDocument(file);
    const replaced = flags.replace === undefined ? null : await findWritableCouncil(councils, flags.replace);
    await assertNameIsFree(councils, document.name, replaced?.id);
    if (replaced) {
      assertChanged(await councils.update(replaced.id, document), replaced);
      console.log(`Replaced "${replaced.name}" with "${document.name}" (${shortId(replaced.id)})`);
    } else {
      const { id } = await councils.create({ id: uuidv4(), ...document });
      console.log(`Imported "${document.name}" (${shortId(id)})`);
    }
  },

  async rename({ councils, operands: [handle, rawName] }) {
    const council = await findWritableCouncil(councils, handle);
    const name = cleanName(rawName);
    await assertNameIsFree(councils, name, council.id);
    assertChanged(await councils.update(council.id, { name }), council);
    console.log(`Renamed "${council.name}" to "${name}"`);
  },

  async duplicate({ db, councils, operands: [handle, rawName] }) {
    const source = await resolveCouncilHandle(db, handle);
    const name = cleanName(rawName);
    await assertNameIsFree(councils, name);
    const { id } = await councils.create({ id: uuidv4(), name, type: source.type || 'advanced', config: source.config });
    console.log(`Copied "${source.name}" to "${name}" (${shortId(id)})`);
  },

  async delete({ io, councils, operands: [handle], flags }) {
    const council = await findWritableCouncil(councils, handle);
    const label = `"${council.name}" (${shortId(council.id)})`;
    if (!flags.yes) {
      if (!io.isTerminal()) throw new Error(`Not deleted: there is no terminal to confirm on. Pass --yes to delete ${label}.`);
      if (!/^y(es)?$/i.test((await io.ask(`Delete the council ${label}? [y/N] `)).trim())) {
        throw new Error('Not deleted.');
      }
    }
    assertChanged(await councils.delete(council.id), council);
    console.log(`Deleted ${label}`);
  }
};

/** The database and the effective config, set up in the same order as main(). */
async function openDatabase() {
  const { config, layers } = await loadConfig();
  const db = await initializeDatabase(resolveDbName(config));
  try {
    Object.assign(config, new GlobalSettingsService({ db, baseConfig: config, layers }).buildEffectiveConfig());
  } catch (error) {
    logger.warn(`Could not apply global-settings overrides: ${error.message}`);
  }
  applyConfigOverrides(config);
  return { db, config, close: () => db.close() };
}

/** Resolves with '' when the input ends without an answer (Ctrl-D, Ctrl-C). */
function ask(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.on('close', () => resolve(''));
    rl.question(question, answer => {
      resolve(answer);
      rl.close();
    });
  });
}

/** A reader that stops early, such as `head`, is not an error. */
function ignoreBrokenPipe(error) {
  if (error.code !== 'EPIPE') throw error;
}

/**
 * @param {string[]} argv - What follows `council`
 * @param {Object} deps - `printCouncilList` from main.js; tests replace the rest
 * @returns {Promise<number>} The exit code
 */
async function runCouncilCommand(argv, deps) {
  const io = {
    openDatabase,
    ask,
    isTerminal: () => !!process.stdin.isTTY,
    write: text => process.stdout.write(text),
    redirectLogs: redirectConsoleToStderr,
    ...deps
  };
  for (const stream of [process.stdout, process.stderr]) {
    if (!stream.listeners('error').includes(ignoreBrokenPipe)) stream.on('error', ignoreBrokenPipe);
  }

  let connection;
  try {
    const { help, command, operands, flags } = parseCouncilArgs(argv);
    if (help) {
      io.write(USAGE);
      return 0;
    }
    if (flags.type && !COUNCIL_TYPES.includes(flags.type)) throw new Error('--type must be "council" or "advanced"');
    // The document is all that may reach stdout.
    if (command === 'show') io.redirectLogs();
    connection = await io.openDatabase();
    const { db, config } = connection;
    await RUN[command]({ io, db, config, councils: new CouncilRepository(db), operands, flags });
    return 0;
  } catch (error) {
    console.error(`\n❌ Error: ${error.message}\n`);
    return 1;
  } finally {
    connection?.close();
  }
}

module.exports = { runCouncilCommand };
