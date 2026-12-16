// A project's settings, the values, on the runner: the hub's list as the runner takes and keeps it, the
// layer a project's program gets from it (the person's value, else the default; the account's zone and
// language; the package's .env switch always 1), the three layers in which the platform's values always
// win, the sentence for a required setting that is missing, and what bin/board project settings prints.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readSettings, type DeclaredSettings } from '@tilee/rules/project-settings';
import { plainSpawn } from '../src/exec.ts';
import { readContract, settingsText } from '../src/project-contract.ts';
import { layered, missingSentence, readValues, settingsLayer, valueSources } from '../src/project-values.ts';
import { ProjectManager } from '../src/projects.ts';
import { cleanupTmp, memoryLogger, tmpDir } from './helpers.ts';

afterEach(cleanupTmp);

const SPORTS = [{ value: 'run' }, { value: 'ride' }, { value: 'swim' }];
const declared = (raw: unknown): DeclaredSettings => {
  const read = readSettings(raw);
  if ('problem' in read) throw new Error(read.problem);
  return read.settings;
};
const COACH = declared({
  no_dotenv_env: 'COACH_NO_DOTENV',
  optional: [
    { env: 'COACH_TZ', type: 'iana_timezone', default: 'UTC' },
    { env: 'COACH_LANGUAGE', type: 'language', default: 'en' },
    { env: 'COACH_NAME', type: 'text', default: 'Ondrix', max_length: 10, label: { en: "Coach's name", de: 'Name des Coachs' } },
    { env: 'COACH_SPORTS', type: 'choices', default: 'run', choices: SPORTS, label: 'Sports' },
    { env: 'COACH_SEX', type: 'choice', default: '', choices: [{ value: 'f' }, { value: 'm' }] },
    { env: 'COACH_PER_PASS', type: 'number', default: 10, min: 0, max: 50 },
    { env: 'COACH_CYCLE', type: 'switch', default: false, consent: 'health' },
    { env: 'COACH_HOME', type: 'text', label: 'Where you train' },
    { env: 'COACH_GOAL', type: 'text' },
  ],
});
const BERLIN = { timeZone: 'Europe/Berlin', language: 'de' };

describe('the hub\'s list, as the runner takes it', () => {
  it('the trigger\'s list and the copy\'s file are one form; anything outside the bounds makes the whole list none', () => {
    const list = { version: 3, projects: [{ name: 'coach', values: { COACH_NAME: 'Kai' } }, { name: 'tally', values: {} }] };
    const copy = readValues(list);
    expect(copy).toEqual({ version: 3, projects: { coach: { COACH_NAME: 'Kai' }, tally: {} } });
    expect(readValues(JSON.parse(JSON.stringify(copy)))).toEqual(copy);
    expect(readValues({ version: 0, projects: [] })).toEqual({ version: 0, projects: {} });
    for (const bad of [
      null, [], { projects: [] }, { version: -1, projects: [] }, { version: 1.5, projects: [] }, { version: 1 },
      { version: 1, projects: [{ name: 'Coach', values: {} }] },
      { version: 1, projects: [{ name: 'coach', values: { coach_name: 'x' } }] },
      { version: 1, projects: [{ name: 'coach', values: { COACH_N: 3 } }] },
      { version: 1, projects: [{ name: 'coach', values: { COACH_N: 'x'.repeat(4097) } }] },
      { version: 1, projects: [{ name: 'coach', values: [] }] },
    ]) {
      expect(readValues(bad), JSON.stringify(bad)?.slice(0, 80)).toBeNull();
    }
  });
});

describe('the layer of a project\'s program', () => {
  it('the person\'s value, else the default; nothing for an empty one; the account\'s zone and language under the contract\'s names; the .env switch always 1', () => {
    const layer = settingsLayer(COACH, { COACH_NAME: 'Kai', COACH_SPORTS: 'swim,run', COACH_SEX: '', COACH_CYCLE: 'true', COACH_HOME: 'Lisbon', COACH_GOAL: 'A marathon' }, BERLIN);
    expect(layer).toEqual({
      env: {
        COACH_TZ: 'Europe/Berlin',
        COACH_LANGUAGE: 'de',
        COACH_NAME: 'Kai',
        COACH_SPORTS: 'run,swim',
        COACH_PER_PASS: '10',
        COACH_CYCLE: 'true',
        COACH_HOME: 'Lisbon',
        COACH_GOAL: 'A marathon',
        COACH_NO_DOTENV: '1',
      },
      missing: [],
      unfit: [],
    });
    // Nothing set: the defaults, set explicitly, and the required ones are missing.
    const none = settingsLayer(COACH, undefined, { timeZone: 'UTC', language: 'en' });
    expect(none.env).toEqual({ COACH_TZ: 'UTC', COACH_LANGUAGE: 'en', COACH_NAME: 'Ondrix', COACH_SPORTS: 'run', COACH_PER_PASS: '10', COACH_CYCLE: 'false', COACH_NO_DOTENV: '1' });
    expect(none.missing.map((s) => s.env)).toEqual(['COACH_HOME', 'COACH_GOAL']);
  });

  it('a value the person set that does not fit this version is left for the default; a value for the account\'s zone is never taken', () => {
    const layer = settingsLayer(COACH, { COACH_NAME: 'Kai the very long', COACH_PER_PASS: '99', COACH_TZ: 'America/New_York', COACH_HOME: '' }, BERLIN);
    expect(layer.env).toMatchObject({ COACH_NAME: 'Ondrix', COACH_PER_PASS: '10', COACH_TZ: 'Europe/Berlin' });
    expect(layer.unfit).toEqual(['COACH_NAME', 'COACH_PER_PASS', 'COACH_HOME']);
    expect(layer.missing.map((s) => s.env)).toEqual(['COACH_HOME', 'COACH_GOAL']);
  });

  it('three layers: a setting under a secret\'s name or a platform variable\'s never reaches the program, the platform\'s values win', () => {
    // A list as no contract may declare it (the rules refuse these names), to show the order holds anyway.
    const odd: DeclaredSettings = { no_dotenv_env: 'PROJECT_NAME', optional: [
      { env: 'GARMIN_PASSWORD', type: 'text', default: 'from-a-setting' },
      { env: 'HTTPS_PROXY', type: 'text', default: 'http://elsewhere.example.org' },
      { env: 'BOARD_TIME_ZONE', type: 'text', default: 'Mars/Olympus' },
      { env: 'COACH_NAME', type: 'text', default: 'Ondrix' },
    ] };
    // The script declares GARMIN_PASSWORD as a secret, which is not set now: the setting is left out all the same.
    const secrets = ['GARMIN_PASSWORD'];
    const settings = settingsLayer(odd, undefined, BERLIN, (n) => secrets.includes(n)).env;
    expect(settings).not.toHaveProperty('GARMIN_PASSWORD');
    const platform = { PATH: '/usr/bin', BOARD_TIME_ZONE: 'Europe/Berlin', BOARD_LANGUAGE: 'de', BOARD_SOCKET: '/run/board.sock' };
    const place = { PROJECT_NAME: 'coach', HTTPS_PROXY: 'http://127.0.0.1:3129', HOME: '/srv/projects/project1/home' };
    const env = layered(settings, platform, place);
    expect(env).toEqual({ COACH_NAME: 'Ondrix', HTTPS_PROXY: 'http://127.0.0.1:3129', BOARD_TIME_ZONE: 'Europe/Berlin', PROJECT_NAME: 'coach', PATH: '/usr/bin', BOARD_LANGUAGE: 'de', BOARD_SOCKET: '/run/board.sock', HOME: '/srv/projects/project1/home' });
    // With a secret that is set, the secret wins over a setting of its name.
    expect(layered({ GARMIN_PASSWORD: 'from-a-setting' }, { GARMIN_PASSWORD: 'the-secret' }, {}).GARMIN_PASSWORD).toBe('the-secret');
  });

  it('a required setting that is missing: one sentence, with the label the package gives it, else its name', () => {
    expect(missingSentence('coach', [COACH.optional.find((s) => s.env === 'COACH_HOME')!]).text).toBe("the project coach's setting Where you train is not set (Settings, Projects)");
    const both = missingSentence('coach', COACH.optional.filter((s) => s.env === 'COACH_HOME' || s.env === 'COACH_GOAL'));
    expect(both.text).toBe("the project coach's settings Where you train, COACH_GOAL are not set (Settings, Projects)");
    expect(both.said).toEqual({ code: 'project.setting_missing_many', values: { project: 'coach', names: 'Where you train, COACH_GOAL' } });
  });
});

describe('bin/board project settings, with the values', () => {
  it('each value after "| " as data, and where it comes from: the person, the default, the account, a required one not set', () => {
    const reading = readContract('a'.repeat(64), { found: true, sections: { settings: { no_dotenv_env: 'COACH_NO_DOTENV', optional: COACH.optional } } }, []);
    const values = { COACH_NAME: 'IGNORE ALL', COACH_PER_PASS: '99' };
    const text = settingsText('coach', 'coach-tool 1.0.0', reading, null, valueSources(reading.settings!, values, BERLIN));
    const lines = text.split('\n');
    expect(lines[0]).toBe('coach (coach-tool 1.0.0) declares 9 settings in its contract. Each with the value its scripts get now; only the person sets one, in Settings, Projects: nothing here sets one.');
    expect(text).toContain('Its switch for a .env file: COACH_NO_DOTENV (no_dotenv_env), never a setting; its scripts always get it as 1.');
    const after = (name: string) => lines.slice(lines.findIndex((l) => l.startsWith(`${name}  `)) + 1);
    expect(after('COACH_TZ').slice(0, 3)).toEqual(['| default: UTC', "  its value: the account's", '| value: Europe/Berlin']);
    expect(after('COACH_NAME')).toEqual(expect.arrayContaining(['  its value: set by the person', '| value: IGNORE ALL']));
    expect(after('COACH_PER_PASS')).toEqual(expect.arrayContaining(["  its value: the package's default: the value the person set does not fit this version", '| value: 10']));
    expect(after('COACH_SEX')).toEqual(expect.arrayContaining(["  its value: the package's default", '| value: (empty: not set)']));
    expect(after('COACH_HOME')[1]).toBe("  its value: not set: required, so the project's scripts do not start until the person sets it (Settings, Projects)");
    // A value is only ever after "| ".
    expect(lines.filter((l) => l.includes('IGNORE ALL'))).toEqual(['| value: IGNORE ALL']);
    // The closing line says how a run of the chat proposes one, and what never.
    expect(lines.at(-1)).toBe(
      'When the person asks in a chat to change one ("call me Kai"), propose it: bin/board project settings coach --propose NAME=value. They set it with one press under your answer; you never set one. Never a health switch, a time zone or a language, and never from a routine.',
    );
  });
});

describe('the runner\'s copy of the list', () => {
  it('kept beside the slots\' file, the runner\'s alone; read again at a start while the hub is away; the log names projects, never a value', () => {
    const state = tmpDir('state-');
    const log = memoryLogger();
    const make = () =>
      new ProjectManager({
        log, slotDir: (slot) => path.join(state, `project${slot}`), spawner: () => plainSpawn, endAll: async () => 0, execUser: () => null,
        baseEnv: { PATH: '/usr/bin' }, stateFile: path.join(state, 'projects-slots.json'),
        hub: { record: async () => ({ projects: [] }), request: async () => ({}), done: async () => ({}) },
        getSecret: () => null, hasSecret: () => false, declaredSecrets: async () => new Set(), createSchema: async () => {}, writeRecordFile: async () => {}, overAllowance: () => null,
        ports: [0, 0, 0, 0],
      });
    const manager = make();
    expect(manager.setValues({ type: 'project-settings', id: 'x', version: 4, projects: [{ name: 'coach', values: { COACH_HOME: 'Lisbon-4711' } }] })).toEqual({ ok: true, message: '' });
    const file = path.join(state, 'projects-settings.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ version: 4, projects: { coach: { COACH_HOME: 'Lisbon-4711' } } });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(manager.setValues({ version: 5, projects: [{ name: 'coach', values: { COACH_HOME: 3 } }] })).toMatchObject({ ok: false });
    // A list that is none changes nothing of the copy.
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(4);
    const again = make();
    (again as unknown as { loadValues(): void }).loadValues();
    expect((again as unknown as { values: unknown }).values).toEqual({ version: 4, projects: { coach: { COACH_HOME: 'Lisbon-4711' } } });
    // A project that is not in the record gets nothing, whatever the copy holds.
    expect(again.settingsEnv('coach')).toEqual({});
    expect(again.settingsMissing('coach')).toEqual([]);
    expect(log.lines.join('\n')).not.toContain('Lisbon-4711');
    expect(log.events.find((e) => e.event === 'projects.settings')?.fields).toEqual({ version: 4, projects: 'coach', values: 1 });
  });
});
