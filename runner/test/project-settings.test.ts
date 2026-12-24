// What a package's contract declares: the shared rules of its settings (rules/project-settings.ts) and
// of the commands it offers the assistant (rules/project-commands.ts), the helper's reading of the file
// as data (runner/exec/board-project, op contract, here as the developer: the container test runs it as
// the project's user), and what the runner keeps and shows of it (project-contract.ts). A contract of
// today of a real package's size and manner (fixtures/package-contract.toml, a made-up package's) is
// read as it is.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hiddenCharacterIn } from '@tilee/rules/project-request';
import {
  COMMANDS_MAX,
  commandDigestText,
  readCommands,
  type CommandsContext,
} from '@tilee/rules/project-commands';
import {
  SETTING_RESERVED_NAMES,
  SETTING_RESERVED_PREFIXES,
  SETTINGS_MAX,
  checkValue,
  readSettings,
  settingNameProblem,
  type DeclaredSetting,
} from '@tilee/rules/project-settings';
import { SECRET_RESERVED_NAMES, SECRET_RESERVED_PREFIXES } from '../../shell/src/shared/types.ts';
import { commandsText, readContract, settingsText, storedReading } from '../src/project-contract.ts';
import { secretNameProblem } from '../src/secrets.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir } from './helpers.ts';

afterEach(cleanupTmp);

const HELPER = path.join(RUNNER_DIR, 'exec', 'board-project');
const PACKAGE_CONTRACT = fs.readFileSync(path.join(RUNNER_DIR, 'test', 'fixtures', 'package-contract.toml'), 'utf8');
const problemOf = (raw: unknown, names?: Map<string, string>) => {
  const r = readSettings(raw, names);
  return 'problem' in r ? r.problem : null;
};
const one = (entry: Record<string, unknown>) => problemOf({ optional: [entry] });
const read = (entry: Record<string, unknown>): DeclaredSetting => {
  const r = readSettings({ optional: [entry] });
  if ('problem' in r) throw new Error(r.problem);
  return r.settings.optional[0]!;
};

describe('a setting: its types, the older names, its fields', () => {
  it('seven types, four of them under the names contracts of today use; a default as the environment gets it; no default: required', () => {
    expect(read({ env: 'X_NAME', type: 'text', default: 'Kai' })).toEqual({ env: 'X_NAME', type: 'text', default: 'Kai', max_length: 120 });
    expect(read({ env: 'X_NAME', type: 'string', default: '' })).toEqual({ env: 'X_NAME', type: 'text', default: '', max_length: 120 });
    expect(read({ env: 'X_N', type: 'number', default: 10, min: 0, max: 50 })).toEqual({ env: 'X_N', type: 'number', default: '10', min: 0, max: 50 });
    expect(read({ env: 'X_N', type: 'int', default: '10' })).toEqual({ env: 'X_N', type: 'number', default: '10' });
    expect(read({ env: 'X_ON', type: 'switch', default: false })).toEqual({ env: 'X_ON', type: 'switch', default: 'false' });
    expect(read({ env: 'X_ON', type: 'bool', default: 'true' })).toEqual({ env: 'X_ON', type: 'switch', default: 'true' });
    const choices = [{ value: 'f', label: { en: 'Female', de: 'Weiblich' } }, { value: 'm', label: 'Male' }];
    expect(read({ env: 'X_SEX', type: 'choice', default: '', choices })).toEqual({ env: 'X_SEX', type: 'choice', default: '', choices: [choices[0], { value: 'm', label: { en: 'Male' } }] });
    const sports = [{ value: 'run' }, { value: 'ride' }, { value: 'swim' }];
    expect(read({ env: 'X_SPORTS', type: 'choices', default: 'swim,run', choices: sports }).default).toBe('run,swim');
    expect(read({ env: 'X_SPORTS', type: 'choices', default: ['ride'], choices: sports }).default).toBe('ride');
    expect(read({ env: 'X_TZ', type: 'time_zone', default: 'Europe/Berlin' })).toEqual({ env: 'X_TZ', type: 'time_zone', default: 'Europe/Berlin' });
    expect(read({ env: 'X_TZ', type: 'iana_timezone', default: 'UTC' }).type).toBe('time_zone');
    expect(read({ env: 'X_LANGUAGE', type: 'language', default: 'en' })).toEqual({ env: 'X_LANGUAGE', type: 'language', default: 'en' });
    expect(read({ env: 'X_NAME', type: 'text' })).not.toHaveProperty('default');
    expect(one({ env: 'X_A', type: 'date' })).toContain('"type" is "date"; it must be one of text, number, switch, choice, choices, time_zone, language');
    expect(one({ env: 'X_A', type: 'text', default: 'x', colour: 'red' })).toContain('has "colour", which a setting of the type text does not have');
    expect(one({ env: 'X_A', type: 'text', min: 1 })).toContain('has "min"');
    expect(one({ env: 'X_A', type: 'number', choices: [] })).toContain('has "choices"');
    expect(one({ env: 'X_A', type: 'text', consent: 'health' })).toContain('has "consent"');
  });

  it('label and help: a text or a table by language with English in it; description is the English help; never both', () => {
    expect(read({ env: 'X_A', type: 'text', label: 'Name', description: 'The name.' })).toMatchObject({ label: { en: 'Name' }, help: { en: 'The name.' } });
    expect(read({ env: 'X_A', type: 'text', help: { de: 'Der Name.', en: 'The name.' } }).help).toEqual({ de: 'Der Name.', en: 'The name.' });
    expect(one({ env: 'X_A', type: 'text', label: { de: 'Name' } })).toContain('must have the English text');
    expect(one({ env: 'X_A', type: 'text', label: { en: 'Name', english: 'x' } })).toContain('"english", which is not a language');
    expect(one({ env: 'X_A', type: 'text', help: 'a', description: 'b' })).toContain('has both "help" and "description"');
  });

  it('a consent switch defaults to off; advanced is a flag', () => {
    expect(read({ env: 'X_CYCLE', type: 'bool', default: 'false', consent: 'health', advanced: true })).toEqual({ env: 'X_CYCLE', type: 'switch', default: 'false', consent: 'health', advanced: true });
    expect(one({ env: 'X_CYCLE', type: 'switch', default: 'true', consent: 'health' })).toContain('must have default = false');
    expect(one({ env: 'X_CYCLE', type: 'switch', consent: 'health' })).toContain('must have default = false');
    expect(one({ env: 'X_CYCLE', type: 'switch', default: false, consent: 'yes' })).toContain('"consent" must be "health"');
    expect(one({ env: 'X_A', type: 'text', advanced: 'yes' })).toContain('"advanced" must be true or false');
  });

  it('what is read is the form it reads: read again, the same (the hub\'s second check)', () => {
    const r = readSettings({ no_dotenv_env: 'X_NO_DOTENV', optional: [{ env: 'X_A', type: 'string', default: 'a', description: 'b' }, { env: 'X_B', type: 'int', default: 3 }, { env: 'X_C', type: 'choices', default: 'b,a', choices: [{ value: 'a' }, { value: 'b', label: 'B' }] }] });
    if ('problem' in r) throw new Error(r.problem);
    const again = readSettings(JSON.parse(JSON.stringify(r.settings)));
    expect(again).toEqual({ settings: r.settings, notes: [] });
  });
});

describe('a setting: its bounds', () => {
  it('at most 32 settings; a label 60, a help 300 characters; a text up to 200; a whole number within a billion and its own bounds', () => {
    const many = (n: number) => ({ optional: Array.from({ length: n }, (_, i) => ({ env: `X_S${i}`, type: 'text', default: '' })) });
    expect(problemOf(many(SETTINGS_MAX))).toBeNull();
    expect(problemOf(many(SETTINGS_MAX + 1))).toContain(`at most ${SETTINGS_MAX} settings`);
    expect(one({ env: 'X_A', type: 'text', label: 'x'.repeat(60) })).toBeNull();
    expect(one({ env: 'X_A', type: 'text', label: 'x'.repeat(61) })).toContain('"label" must be at most 60 characters');
    expect(one({ env: 'X_A', type: 'text', help: { en: 'x'.repeat(300), de: 'y'.repeat(301) } })).toContain('"help".de must be at most 300 characters');
    expect(one({ env: 'X_A', type: 'text', max_length: 200, default: 'x'.repeat(200) })).toBeNull();
    expect(one({ env: 'X_A', type: 'text', max_length: 201 })).toContain('"max_length" must be a whole number from 1 to 200');
    expect(one({ env: 'X_A', type: 'text', default: 'x'.repeat(121) })).toContain('"default" must be at most 120 characters');
    expect(one({ env: 'X_A', type: 'text', max_length: 10, default: 'x'.repeat(11) })).toContain('at most 10 characters');
    expect(one({ env: 'X_N', type: 'number', default: 1_000_000_000 })).toContain('must be a whole number');
    expect(one({ env: 'X_N', type: 'number', default: '1.5' })).toContain('must be a whole number');
    expect(one({ env: 'X_N', type: 'number', min: 5, max: 1 })).toContain('"min" must not be more than "max"');
    expect(one({ env: 'X_N', type: 'number', default: 51, max: 50 })).toContain('must be at most 50');
    expect(one({ env: 'X_N', type: 'number', min: 1.5 })).toContain('"min" must be a whole number');
    expect(one({ env: 'X_ON', type: 'switch', default: '1' })).toContain('must be true or false');
  });

  it('2 to 24 choices, each value of A-Z a-z 0-9 . _ - and once; a default among them', () => {
    const values = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `v${i}` }));
    expect(one({ env: 'X_C', type: 'choice', choices: values(1) })).toContain('"choices" must be 2 to 24 choices');
    expect(one({ env: 'X_C', type: 'choice', choices: values(24) })).toBeNull();
    expect(one({ env: 'X_C', type: 'choices', choices: values(25) })).toContain('2 to 24');
    expect(one({ env: 'X_C', type: 'choice', choices: [{ value: 'a b' }, { value: 'c' }] })).toContain('"value" must be 1 to 64 letters');
    expect(one({ env: 'X_C', type: 'choice', choices: [{ value: 'a' }, { value: 'a' }] })).toContain('"a" a second time');
    expect(one({ env: 'X_C', type: 'choice', default: 'z', choices: values(2) })).toContain('must be one of the choices\' values');
    expect(one({ env: 'X_C', type: 'choices', default: 'v0,v0', choices: values(2) })).toContain('has "v0" twice');
    expect(one({ env: 'X_C', type: 'choices', default: 'v0,x', choices: values(2) })).toContain('has "x", which is none of the choices');
  });

  it('all values of a project together at most 4 KB, the declared list at most 64 KB', () => {
    const big = (n: number) => ({ optional: Array.from({ length: n }, (_, i) => ({ env: `X_S${i}`, type: 'text', max_length: 200, default: 'x'.repeat(200) })) });
    expect(problemOf(big(20))).toBeNull();
    expect(problemOf(big(21))).toContain('the values together are 4200 bytes, more than the 4096');
    const words = (c: string) => Object.fromEntries(['en', 'de', 'fr', 'it', 'es', 'nl', 'pt', 'sv'].map((l) => [l, c.repeat(300)]));
    const wide = { optional: Array.from({ length: 32 }, (_, i) => ({ env: `X_S${i}`, type: 'text', help: words('h') })) };
    expect(problemOf(wide)).toContain('more than the 64 KB');
  });
});

describe('names no setting has', () => {
  it('the secrets\' reserved prefixes and names are among them, as the hub and the runner keep those', () => {
    for (const p of SECRET_RESERVED_PREFIXES) expect(SETTING_RESERVED_PREFIXES).toContain(p);
    for (const n of SECRET_RESERVED_NAMES) expect(SETTING_RESERVED_NAMES).toContain(n);
    for (const p of SECRET_RESERVED_PREFIXES) expect(secretNameProblem(`${p}X`)).not.toBeNull();
  });

  it('the workspace\'s variables, the database\'s, Python\'s, the locale\'s, the project\'s, the proxy and the certificates', () => {
    for (const name of ['BOARD_TIME_ZONE', 'PATH', 'HOME', 'LANG', 'TZ', 'PGHOST', 'PGOPTIONS', 'PYTHONPATH', 'PYTHONSTARTUP', 'LC_ALL', 'PROJECT_SCHEMA', 'NO_PROXY', 'HTTPS_PROXY', 'MY_PROXY_URL', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'SSL_CERT_FILE', 'LD_PRELOAD', 'NODE_OPTIONS', 'GIT_DIR', 'CLAUDE_X']) {
      expect(settingNameProblem(name), name).not.toBeNull();
      expect(one({ env: name, type: 'text' }), name).toContain(name);
    }
    for (const name of ['lower', 'X', '1X', 'X-Y', `X${'Y'.repeat(64)}`]) expect(settingNameProblem(name)).toContain('is not a name of an environment variable');
    expect(settingNameProblem('COACH_TZ')).toBeNull();
    expect(problemOf({ no_dotenv_env: 'PATH' })).toContain('[settings].no_dotenv_env: PATH is a variable');
  });

  it('every name the same contract uses elsewhere; the .env switch among the entries is left out with a note', () => {
    const names = new Map([['X_PASSWORD', '[secrets].env'], ['X_DATABASE_URL', '[database].env'], ['X_TOKEN_DIR', '[disk].token_dir_env']]);
    for (const [name, where] of names) expect(problemOf({ optional: [{ env: name, type: 'text' }] }, names)).toContain(`${name} is named in ${where} of the same contract`);
    expect(problemOf({ no_dotenv_env: 'X_PASSWORD' }, names)).toContain('is named in [secrets].env');
    const r = readSettings({ no_dotenv_env: 'X_NO_DOTENV', optional: [{ env: 'X_NO_DOTENV', type: 'bool', default: '0' }, { env: 'X_A', type: 'text' }] }, names);
    expect(r).toEqual({ settings: { no_dotenv_env: 'X_NO_DOTENV', optional: [{ env: 'X_A', type: 'text', max_length: 120 }] }, notes: [expect.stringContaining('X_NO_DOTENV is the contract\'s no_dotenv_env')] });
    expect(problemOf({ optional: [{ env: 'X_A', type: 'text' }, { env: 'X_A', type: 'int' }] })).toContain('X_A is declared a second time');
  });
});

describe('text from the contract: a stranger\'s', () => {
  it('a label, a help sentence, a default, a value with control or direction characters is refused; a refusal quotes none of them', () => {
    for (const bad of ['a\u0000b', 'line\nbreak', 'tab\there', 'right‮left', 'iso⁦late', 'zero​width', 'tag\u{e0041}', 'bell\u0007']) {
      for (const p of [one({ env: 'X_A', type: 'text', label: bad }), one({ env: 'X_A', type: 'text', help: { en: 'ok', de: bad } }), one({ env: 'X_A', type: 'text', default: bad })]) {
        expect(p).toMatch(/plain text|one line/);
        expect(hiddenCharacterIn(p!)).toBe(false);
      }
      expect(checkValue({ env: 'X_A', type: 'text', max_length: 120, default: '' }, bad)).toHaveProperty('problem');
    }
    const quoted = one({ env: 'X_A', type: `evil‮${'x'.repeat(100)}` });
    expect(hiddenCharacterIn(quoted!)).toBe(false);
    expect(quoted).toContain('"type" is "evil x');
    expect(quoted!.length).toBeLessThan(260);
  });

  it('a value checked against its entry (for the person\'s values to come): the account\'s zone and language are never set here', () => {
    const tz: DeclaredSetting = { env: 'X_TZ', type: 'time_zone' };
    expect(checkValue(tz, 'Europe/Berlin')).toEqual({ problem: expect.stringContaining('the account\'s time zone') });
    expect(checkValue({ env: 'X_L', type: 'language' }, 'de')).toEqual({ problem: expect.stringContaining('the account\'s language') });
    expect(checkValue({ env: 'X_A', type: 'text', max_length: 5 }, '')).toEqual({ problem: 'must be set: the package needs a value' });
    expect(checkValue({ env: 'X_A', type: 'text', max_length: 5, default: 'a' }, '')).toEqual({ value: '' });
    expect(checkValue({ env: 'X_N', type: 'number', min: 0 }, '-1')).toEqual({ problem: 'must be at least 0' });
  });

  it('the page\'s check of a value is held to the cases of the server in Rust', () => {
    const file = path.join(RUNNER_DIR, '..', 'docs', 'test-vectors', 'project-settings.json');
    const { settings, values } = JSON.parse(fs.readFileSync(file, 'utf8')) as { settings: Record<string, DeclaredSetting>; values: { setting: string; given: unknown; value?: string; problem?: string }[] };
    expect(readSettings({ optional: Object.values(settings) })).toEqual({ settings: { optional: Object.values(settings) }, notes: [] });
    for (const { setting, given, ...answer } of values) expect(checkValue(settings[setting]!, given), `${setting}: ${JSON.stringify(given)}`).toEqual(answer);
  });
});

describe('the commands a package offers the assistant', () => {
  const ctx: CommandsContext = {
    scripts: ['coach'],
    tables: ['planned_workouts', 'races'],
    forbidden: [
      { key: '[database].migrate', argv: ['coach', 'db', 'migrate', '--json'] },
      { key: '[commands].login_code', argv: ['coach', 'sync', 'login', '--code', '-', '--json'] },
      { key: '[commands].backfill', argv: ['coach', 'sync', 'backfill', '--since', '{since}', '--json'] },
    ],
  };
  const entry = (over: Record<string, unknown> = {}) => ({ name: 'plan-add', argv: ['coach', 'plan', 'add'], summary: 'Adds a planned workout', writes: true, tables: ['planned_workouts'], timeout_s: 20, ...over });
  const problem = (list: unknown[], codes?: unknown) => {
    const r = readCommands({ commands: list }, codes, ctx);
    return 'problem' in r ? r.problem : null;
  };

  it('fixed leading arguments, a summary, writes, tables, a time; exit codes go with them; read again, the same; a digest of each entry', () => {
    const r = readCommands({ commands: [entry(), { name: 'plan-show', argv: ['coach', 'plan', 'show'], summary: ' Shows the plan ' }] }, { ok: 0, busy: 5 }, ctx);
    expect(r).toEqual({
      offered: {
        scripts: ['coach'],
        commands: [entry(), { name: 'plan-show', argv: ['coach', 'plan', 'show'], summary: 'Shows the plan', writes: false, tables: [], timeout_s: 30 }],
        exit_codes: { busy: 5, ok: 0 },
      },
    });
    if (!('offered' in r)) throw new Error();
    expect(readCommands({ commands: r.offered.commands }, r.offered.exit_codes, { scripts: r.offered.scripts, tables: ['planned_workouts'], forbidden: [] })).toEqual(r);
    const digest = (c: typeof r.offered.commands[number]) => createHash('sha256').update(commandDigestText(c)).digest('hex');
    expect(digest(r.offered.commands[0]!)).not.toBe(digest({ ...r.offered.commands[0]!, timeout_s: 21 }));
    expect(readCommands({}, undefined, ctx)).toEqual({ offered: { scripts: ['coach'], commands: [], exit_codes: {} } });
  });

  it('never an interpreter or a shell, never a command that runs text it is given, never one of the package\'s that is not its own', () => {
    for (const first of ['python3', 'python', 'sh', 'bash', 'env', 'node', 'perl', 'ruby', 'uv', 'pip', 'git', 'board', 'sudo']) {
      expect(readCommands({ commands: [entry({ argv: [first, 'x'] })] }, undefined, { ...ctx, scripts: [first] }), first).toEqual({ problem: expect.stringContaining('an interpreter, a shell or a program of the workspace\'s') });
    }
    for (const word of ['sql', 'eval', 'exec', 'shell', '--eval', 'repl']) expect(problem([entry({ argv: ['coach', word] })]), word).toContain('never runs a text, a query or a file');
    expect(problem([entry({ argv: ['other', 'x'] })])).toContain('which is none of the package\'s own console scripts (coach)');
    expect(problem([entry({ argv: ['coach', '{day}'] })])).toContain('never a placeholder or a path');
    expect(problem([entry({ argv: ['coach', '../x'] })])).toContain('never a placeholder or a path');
    expect(problem([entry({ argv: ['coach', '-c'] })])).toContain('never a placeholder or a path');
  });

  it('never a command the contract marks as needing the network, secrets or the schema, nor its beginning, nor beyond it', () => {
    for (const argv of [['coach', 'db', 'migrate'], ['coach', 'db'], ['coach', 'sync', 'login'], ['coach', 'sync', 'backfill', 'now'], ['coach']]) {
      expect(problem([entry({ argv })]), argv.join(' ')).toContain('which needs the network or secrets or changes the schema');
    }
    expect(problem([entry({ argv: ['coach', 'sync', 'status'] })])).toBeNull();
  });

  it('its bounds: 24 entries, names once, no entry the start of another, 6 words, a summary of 120, tables of [database].tables and only with writes, 1 to 60 s, 16 exit codes', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => entry({ name: `c${i}`, argv: ['coach', `w${i}`] }));
    expect(problem(many(COMMANDS_MAX))).toBeNull();
    expect(problem(many(COMMANDS_MAX + 1))).toContain('at most 24');
    expect(problem([entry(), entry({ argv: ['coach', 'plan', 'move'] })])).toContain('the name plan-add is there a second time');
    expect(problem([entry(), entry({ name: 'plan', argv: ['coach', 'plan'] })])).toContain('begin alike (coach plan)');
    expect(problem([entry({ argv: ['coach', 'a', 'b', 'c', 'd', 'e', 'f'] })])).toContain('1 to 6 words');
    expect(problem([entry({ name: 'Plan_Add' })])).toContain('"name" must be 1 to 32');
    expect(problem([entry({ summary: 'x'.repeat(121) })])).toContain('at most 120 characters');
    expect(problem([entry({ summary: 'run‮ me' })])).toContain('plain text on one line');
    expect(problem([entry({ tables: ['users'] })])).toContain('names users, which is not in [database].tables');
    expect(problem([entry({ writes: false })])).toContain('one with writes = false changes nothing');
    expect(problem([entry({ timeout_s: 61 })])).toContain('from 1 to 60');
    expect(problem([entry({ timeout_s: 0 })])).toContain('from 1 to 60');
    expect(problem([entry({ run: 'x' })])).toContain('has "run", which a command does not have');
    expect(problem([entry()], Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`c${i}`, i])))).toContain('at most 16');
    expect(problem([entry()], { ok: 256 })).toContain('from 0 to 255');
    expect(problem([entry()], { 'Not-A-Name': 1 })).toContain('is not a name');
  });
});

describe('the helper reads the contract of the installed package, as data', () => {
  const MAIN = 'example-sync';
  /** A slot with an environment whose main package (at 1.0.0) has the files given, as pip would have installed them. */
  function slotWith(files: Record<string, string | Buffer>, opts: { record?: (rows: string[]) => string[]; scripts?: string[] } = {}) {
    const slot = tmpDir('slot-');
    const site = path.join(slot, 'env', 'lib', 'python3.13', 'site-packages');
    const info = path.join(site, 'example_sync-1.0.0.dist-info');
    fs.mkdirSync(info, { recursive: true });
    fs.writeFileSync(path.join(slot, 'env', 'pyvenv.cfg'), 'home = /usr/bin\n');
    fs.writeFileSync(path.join(info, 'METADATA'), `Metadata-Version: 2.1\nName: ${MAIN}\nVersion: 1.0.0\n`);
    const scripts = opts.scripts ?? ['example'];
    fs.writeFileSync(path.join(info, 'entry_points.txt'), `[console_scripts]\n${scripts.map((s) => `${s} = example_sync:main`).join('\n')}\n`);
    fs.mkdirSync(path.join(slot, 'env', 'bin'));
    for (const s of scripts) fs.writeFileSync(path.join(slot, 'env', 'bin', s), '#!/bin/false\n', { mode: 0o755 });
    let rows: string[] = [];
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(site, rel)), { recursive: true });
      fs.writeFileSync(path.join(site, rel), content);
      rows.push(`${rel},sha256=${createHash('sha256').update(content).digest('base64url')},${Buffer.byteLength(content)}`);
    }
    if (opts.record) rows = opts.record(rows);
    fs.writeFileSync(path.join(info, 'RECORD'), `${rows.join('\n')}\n`);
    const lock = `${MAIN}==1.0.0 --hash=sha256:${'a'.repeat(64)}\n`;
    const sha = createHash('sha256').update(lock).digest('hex');
    fs.writeFileSync(path.join(slot, 'packages.lock'), lock);
    fs.writeFileSync(path.join(slot, 'packages.sha256'), `${sha}\n`);
    return { slot, site, sha };
  }
  const helper = (slot: string, sha: string, over: Record<string, unknown> = {}) =>
    JSON.parse(execFileSync('python3', ['-I', '-B', HELPER, 'contract'], { input: JSON.stringify({ slot, package: MAIN, sha256: sha, ...over }), encoding: 'utf8' }).trim());
  const contractOf = (text: string | Buffer, opts?: Parameters<typeof slotWith>[1]) => {
    const { slot, sha } = slotWith({ 'example_sync/__init__.py': '', 'example_sync/contract.toml': text }, opts);
    return helper(slot, sha);
  };
  const realSized = PACKAGE_CONTRACT.replace('name = "loanshelf"', `name = "${MAIN}"`).replaceAll('"shelf"', '"example"');

  it('a real-sized contract of today, as a package\'s author writes it: its settings stand under the older names, its .env switch left out, no commands offered; the runner keeps, reports and shows that', () => {
    const answer = contractOf(realSized);
    expect(answer).toMatchObject({ ok: true, scripts: ['example'], contract: { found: true, file: 'example_sync/contract.toml' } });
    const reading = readContract('b'.repeat(64), answer.contract, answer.scripts);
    expect(reading).toMatchObject({ found: true, problem: null, settingsProblem: null, commands: null, commandsProblem: null });
    expect(reading.settings!.no_dotenv_env).toBe('SHELF_NO_DOTENV');
    expect(reading.settings!.optional.map((s) => `${s.env}:${s.type}:${s.default}`)).toEqual([
      'SHELF_TIME_ZONE:time_zone:UTC',
      'SHELF_BRANCHES:text:central',
      'SHELF_REMIND_DAYS:number:3',
      'SHELF_AUTO_RENEW:switch:false',
      'SHELF_READER_NAME:text:',
      'SHELF_HOLDS_SYNC:switch:true',
      'SHELF_FORMATS:text:book,audiobook',
      'SHELF_EXCLUDE_FORMATS:text:',
      'SHELF_PAGES_PER_PASS:number:4',
    ]);
    expect(reading.settingsNotes).toEqual([expect.stringContaining('SHELF_NO_DOTENV is the contract\'s no_dotenv_env')]);
    expect(storedReading(JSON.parse(JSON.stringify(reading)))).toEqual(reading);
    const text = settingsText('loans', 'example-sync 1.0.0', reading, null);
    expect(text).toContain('loans (example-sync 1.0.0) declares 9 settings in its contract');
    expect(text).toContain('SHELF_TIME_ZONE  time zone: always the account\'s');
    expect(text).toContain('SHELF_PAGES_PER_PASS  whole number');
    for (const line of text.split('\n').slice(4)) expect(line).toMatch(/^(\| |[A-Z][A-Z0-9_]+  )/);
    expect(commandsText('loans', 'example-sync 1.0.0', reading, null)).toBe('loans (example-sync 1.0.0) offers no commands in its contract (it has no [assistant] section).');
  });

  it('what its author is to write: the settings and the command list of the designs stand', () => {
    const settings = [
      '[settings]',
      'no_dotenv_env = "COACH_NO_DOTENV"',
      'optional = [',
      '  { env = "COACH_TZ", type = "iana_timezone", default = "UTC", help = "The athlete\'s time zone." },',
      '  { env = "COACH_LANGUAGE", type = "language", default = "en", help = "The language the coach speaks." },',
      '  { env = "COACH_NAME", type = "text", default = "Ondrix", max_length = 40, label = { en = "Coach\'s name", de = "Name des Coachs" } },',
      '  { env = "COACH_SPORTS", type = "choices", default = "run", label = { en = "Sports", de = "Sportarten" }, choices = [ { value = "run", label = { en = "Running", de = "Laufen" } }, { value = "ride", label = { en = "Cycling", de = "Radfahren" } } ] },',
      '  { env = "COACH_ATHLETE_SEX", type = "choice", default = "", choices = [ { value = "f", label = "Female" }, { value = "m", label = "Male" } ] },',
      '  { env = "COACH_CYCLE_TRACKING", type = "switch", default = "false", consent = "health", label = "Cycle and pregnancy data" },',
      '  { env = "COACH_SYNC_FEEDS_PER_PASS", type = "number", default = "10", min = 0, max = 50, advanced = true },',
      ']',
    ].join('\n');
    const commands = [
      '[[assistant.commands]]', 'name = "hold-add"', 'argv = ["example", "hold", "add"]', 'summary = "Places a hold on a title"', 'writes = true', 'tables = ["holds"]', 'timeout_s = 20',
      '[[assistant.commands]]', 'name = "hold-show"', 'argv = ["example", "hold", "show"]', 'summary = "Shows the holds"',
    ].join('\n');
    const text = realSized.replace(/\[settings\][\s\S]*?\n\]\n/, `${settings}\n`).replace('[database]', `${commands}\n\n[database]`);
    const answer = contractOf(text);
    const reading = readContract('b'.repeat(64), answer.contract, answer.scripts);
    expect(reading.settingsProblem).toBeNull();
    expect(reading.commandsProblem).toBeNull();
    expect(reading.settings!.optional.map((s) => s.type)).toEqual(['time_zone', 'language', 'text', 'choices', 'choice', 'switch', 'number']);
    expect(reading.commands!.commands.map((c) => c.name)).toEqual(['hold-add', 'hold-show']);
    expect(reading.commands!.exit_codes).toMatchObject({ locked: 6, throttled: 75 });
    expect(commandsText('loans', 'example-sync 1.0.0', reading, null)).toContain('hold-add: example hold add …  changes its tables holds; at most 20 s\n| Places a hold on a title');
    // A settings section that breaks the rules does not take the commands with it.
    const broken = readContract('b'.repeat(64), contractOf(text.replace('"COACH_NAME"', '"PGHOST"')).contract, answer.scripts);
    expect(broken).toMatchObject({ settings: null, settingsProblem: expect.stringContaining('PGHOST starts with PG'), commandsProblem: null });
    expect(broken.commands!.commands).toHaveLength(2);
    expect(settingsText('loans', 'example-sync 1.0.0', broken, null)).toContain('break the rules and count as not declared');
  });

  it('none, or one that cannot be read: too large (looked at before it is read), not TOML, not UTF-8, not schema 1, another package\'s, not the file RECORD names, two of them, a link', () => {
    const big = `schema_version = 1\n[package]\nname = "${MAIN}"\n# ${'x'.repeat(256 * 1024)}\n`;
    expect(contractOf(big).contract).toEqual({ found: true, problem: expect.stringMatching(/^example_sync\/contract\.toml is 256 KB; a contract is at most 256 KB$/) });
    expect(contractOf('schema_version = 1\n[package\n').contract).toEqual({ found: true, problem: 'example_sync/contract.toml is not TOML (line 2, column 9)' });
    expect(contractOf(Buffer.from([0x73, 0x3d, 0xff, 0xfe])).contract).toEqual({ found: true, problem: 'example_sync/contract.toml is not UTF-8' });
    expect(contractOf(`schema_version = 2\n[package]\nname = "${MAIN}"\n`).contract.problem).toContain('no schema_version = 1');
    expect(contractOf(`schema_version = true\n[package]\nname = "${MAIN}"\n`).contract.problem).toContain('no schema_version = 1');
    expect(contractOf('schema_version = 1\n[package]\nname = "requests"\n').contract.problem).toContain('[package].name of example_sync/contract.toml is not example-sync');
    expect(contractOf(`schema_version = 1\nx = ${'['.repeat(5000)}${']'.repeat(5000)}\n`).contract).toMatchObject({ found: true, problem: expect.stringMatching(/nests its values deeper|is not TOML/) });
    expect(contractOf('schema_version = 1\n', { record: (rows) => rows.map((r) => r.replace(/sha256=[^,]+/, 'sha256=AAAA')) }).contract.problem).toContain('its hash differs');
    const { slot, sha } = slotWith({ 'example_sync/contract.toml': `schema_version = 1\n[package]\nname = "${MAIN}"\n`, 'other/contract.toml': 'x' });
    expect(helper(slot, sha).contract.problem).toContain('names 2 files contract.toml');
    const linked = slotWith({ 'example_sync/__init__.py': '' }, { record: (rows) => [...rows, 'example_sync/contract.toml,,'] });
    fs.symlinkSync('/etc/passwd', path.join(linked.site, 'example_sync', 'contract.toml'));
    expect(helper(linked.slot, linked.sha).contract.problem).toBe('example_sync/contract.toml is not a plain file');
    // None at all, or one deeper than a top-level folder: the package declares nothing.
    expect(slotWith({ 'example_sync/__init__.py': '' }).slot).toBeTruthy();
    const none = slotWith({ 'example_sync/__init__.py': '' });
    expect(helper(none.slot, none.sha)).toEqual({ ok: true, contract: { found: false }, scripts: ['example'] });
    const deep = slotWith({ 'example_sync/data/contract.toml': 'schema_version = 1\n' });
    expect(helper(deep.slot, deep.sha).contract).toEqual({ found: false });
    // Only the environment of the lock the runner names, and only once it is whole.
    expect(helper(none.slot, 'c'.repeat(64))).toMatchObject({ ok: false, code: 'not_installed' });
    // What the runner makes of each: the project works, the reading says why.
    const reading = readContract('b'.repeat(64), contractOf('schema_version = 1\n[package\n').contract, []);
    expect(reading).toEqual({ lock: 'b'.repeat(64), found: true, problem: 'example_sync/contract.toml is not TOML (line 2, column 9)', settings: null, settingsProblem: null, settingsNotes: [], commands: null, commandsProblem: null });
    expect(settingsText('x', 'example-sync 1.0.0', readContract('b'.repeat(64), { found: false }, []), null)).toContain('ships no contract.toml, so it declares no settings');
  });

  it('strings with control and direction characters in the file reach nobody as they are: the section is refused, the sentence clean', () => {
    const text = `schema_version = 1\n[package]\nname = "${MAIN}"\n[settings]\noptional = [ { env = "X_A", type = "text", label = "Name\\u202e\\u0007" } ]\n[[assistant.commands]]\nname = "show"\nargv = ["example", "show"]\nsummary = "Shows\\u2066 it"\n`;
    const answer = contractOf(text);
    const reading = readContract('b'.repeat(64), answer.contract, answer.scripts);
    expect(reading.settings).toBeNull();
    expect(reading.commands).toBeNull();
    expect(reading.settingsProblem).toContain('plain text on one line');
    expect(reading.commandsProblem).toContain('plain text on one line');
    for (const t of [reading.settingsProblem!, reading.commandsProblem!, settingsText('x', 'y', reading, null), commandsText('x', 'y', reading, null)]) expect(hiddenCharacterIn(t)).toBe(false);
  });
});
