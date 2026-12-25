// workspace-template/bin/board and the user's settings: an agent proposes a change, asks for a key by its
// name and hands over a page, all of which stands under its answer; and it proposes a change of a routine
// that goes on as it is. The hub's side is crates/chat/src/settings/proposal.rs and crates/day/src/routines;
// here a small one says what those say.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MANY_PROCESSES_MS, TEMPLATE_DIR, cleanupTmp, runBoard, tmpDir } from './helpers.ts';

interface Asked { method: string; path: string; body: unknown }
type Says = (asked: Asked) => { status: number; body: unknown };

let dir: string;
let url: string;
let asked: Asked[] = [];
let says: Says;
const server = http.createServer((req, res) => {
  let text = '';
  req.on('data', (chunk: Buffer) => { text += chunk.toString('utf8'); });
  req.on('end', () => {
    const one = { method: req.method!, path: req.url!, body: text ? JSON.parse(text) : null };
    asked.push(one);
    const { status, body } = says(one);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
});
const refusal = (status: number, code: string, message = 'no') => () => ({ status, body: { error: { code, message } } });
const board = (args: string[], env: Record<string, string> = { BOARD_RUN: 'run_1' }) => runBoard(dir, args, { BOARD_HUB_URL: url, BOARD_TOKEN: 'br_x', ...env });

beforeAll(async () => {
  dir = tmpDir('cli-settings-');
  fs.cpSync(TEMPLATE_DIR, dir, { recursive: true });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  cleanupTmp();
});
beforeEach(() => { asked = []; });

describe('bin/board settings', () => {
  it('lists what can be proposed as it stands, and the pages', async () => {
    says = () => ({
      status: 200,
      body: {
        agent: 'claude',
        settings: [
          { name: 'language', now: 'en', choices: ['en', 'de'] },
          { name: 'timezone', now: 'Europe/Berlin' },
          { name: 'model.assistant', now: 'default', default: 'opus', choices: ['opus', 'haiku'] },
          { name: 'mail.on', not: 'the user has confirmed no e-mail address', choices: ['on', 'off'] },
        ],
        pages: [{ page: 'messages', what: 'notifications' }],
      },
    });
    const { status, stdout } = await board(['settings']);
    expect(status).toBe(0);
    expect(stdout).toMatch(/^ {2}language +en {2}one of en, de$/m);
    expect(stdout).toMatch(/^ {2}timezone +Europe\/Berlin {2}such as Europe\/Berlin$/m);
    expect(stdout).toMatch(/^ {2}model\.assistant +default \(opus\) {2}one of default, opus, haiku$/m);
    expect(stdout).toMatch(/^ {2}mail\.on +cannot be changed: the user has confirmed no e-mail address$/m);
    expect(stdout).toMatch(/^ {2}messages +notifications$/m);
    expect(asked).toEqual([{ method: 'GET', path: '/api/workspace/settings', body: null }]);
  });

  it('proposes changes of its own run together, and says that nothing has changed yet', async () => {
    says = () => ({
      status: 201,
      body: { shown: true, channel: 'telegram', unlisted: ['opus-next'], changes: [{ name: 'language', now: 'en', value: 'de' }, { name: 'model.assistant', now: 'default', value: 'opus-next', agent: 'claude' }] },
    });
    const { status, stdout } = await board(['settings', 'set', 'language=de', 'model.assistant=opus-next']);
    expect(status).toBe(0);
    expect(stdout).toContain('Proposed under your answer: language en -> de, model.assistant default -> opus-next.');
    expect(stdout).toContain('Nothing has changed yet');
    expect(stdout).toContain('No list has the model opus-next');
    expect(stdout).toContain('say that it waits in the chat on their board');
    expect(asked).toEqual([{ method: 'POST', path: '/api/workspace/runs/run_1/settings', body: { set: { language: 'de', 'model.assistant': 'opus-next' } } }]);
  });

  it('asks for a key by its name alone, and never repeats what else is there', { timeout: MANY_PROCESSES_MS }, async () => {
    says = () => ({ status: 201, body: { shown: true, tiles: ['weather'] } });
    const { status, stdout } = await board(['settings', 'key', 'WEATHER_KEY']);
    expect(status).toBe(0);
    expect(stdout).toContain('Under your answer the user gets a field for WEATHER_KEY, which "weather" uses. You never see the value.');
    expect(asked[0]!.body).toEqual({ key: 'WEATHER_KEY' });

    asked = [];
    for (const args of [['WEATHER_KEY', 'sk-s3cret'], ['WEATHER_KEY=sk-s3cret'], ['sk-s3cret']]) {
      const { status, stdout, stderr } = await board(['settings', 'key', ...args]);
      expect(status, args.join(' ')).toBe(2);
      expect(stderr).toContain('takes the name of one key and nothing else, never its value');
      expect(stdout + stderr).not.toContain('s3cret');
    }
    expect(asked).toEqual([]);

    says = refusal(404, 'unknown_key', 'no tile of the user\'s names the key BANK_PASSWORD');
    const refused = await board(['settings', 'key', 'BANK_PASSWORD']);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('A key is for a script of a widget');
  });

  it('hands over a page', async () => {
    says = () => ({ status: 201, body: { shown: true } });
    const { status, stdout } = await board(['settings', 'open', 'models-and-internet']);
    expect(status).toBe(0);
    expect(stdout).toContain('a button that opens this page of the settings (models-and-internet)');
    expect(asked[0]!.body).toEqual({ open: 'models-and-internet' });
  });

  it('says what to do where it cannot', { timeout: MANY_PROCESSES_MS }, async () => {
    says = refusal(403, 'token_not_allowed');
    expect((await board(['settings', 'set', 'language=de'])).stderr).toContain('a routine\'s run has nobody to ask');
    says = refusal(404, 'not_found');
    expect((await board(['settings'])).stderr).toContain('This hub cannot take a proposal for the settings yet');
    says = refusal(409, 'not_possible', 'mail.on cannot be changed');
    expect((await board(['settings', 'set', 'mail.on=on'])).stderr).toContain('the pages to hand over');
    asked = [];
    expect((await board(['settings', 'set', 'language=de'], {})).stderr).toContain('BOARD_RUN is not set');
    for (const args of [['set'], ['set', 'language'], ['set', 'language=de', 'language=en'], ['open'], ['open', 'look', 'messages'], ['change']]) {
      expect((await board(['settings', ...args])).status, args.join(' ')).toBe(2);
    }
    expect(asked).toEqual([]);
    const how = await board(['settings', 'how']);
    expect(how.stdout).toContain('Never ask for one in words');
  });
});

describe('bin/board routine change', () => {
  const does = { title: 'Morning', prompt: 'Look at the day.', schedule: { kind: 'daily', times: ['07:00'] }, quiet: true, widget: null, internet: null };
  const routine = { id: 'r_1', ...does, enabled: true, approved: true, nextRun: null };

  it('proposes another time and text, while the routine goes on', async () => {
    const change = { run: 'run_1', at: '2026-12-24T08:00:00.000Z', does: { ...does, schedule: { kind: 'daily', times: ['06:30'], days: ['mon', 'fri'] }, prompt: 'Look at the week.' } };
    says = ({ method }) => ({ status: 200, body: method === 'GET' ? { routines: [{ ...routine, change }] } : { ...routine, change } });
    const { status, stdout } = await board(['routine', 'change', 'r_1', '--daily', '06:30', '--days', 'fri,mon', '--prompt', 'Look at the week.']);
    expect(status).toBe(0);
    expect(stdout).toContain('Proposed for routine r_1 "Morning": daily at 06:30 on mon,fri, another prompt.');
    expect(stdout).toContain('it goes on as it is until the user says yes');
    expect(asked).toEqual([{ method: 'POST', path: '/api/routines/r_1/change', body: { prompt: 'Look at the week.', schedule: { kind: 'daily', times: ['06:30'], days: ['mon', 'fri'] } } }]);
    expect((await board(['routine', 'list'])).stdout).toContain('a change waits for the user to say yes on the board page: daily at 06:30 on mon,fri, another prompt');
  });

  it('changes one that nobody allowed yet as it stands, and names what is wrong', { timeout: MANY_PROCESSES_MS }, async () => {
    says = () => ({ status: 200, body: { ...routine, title: 'Evening', approved: false } });
    const { stdout } = await board(['routine', 'change', 'r_1', '--title', 'Evening', '--not-quiet']);
    expect(stdout).toContain('Routine r_1 "Evening" is changed: daily at 07:00.');
    expect(stdout).toContain('It is a proposal');
    expect(asked[0]!.body).toEqual({ title: 'Evening', quiet: false });
    asked = [];
    for (const args of [[], ['r_1'], ['r_1', '--days', 'mon'], ['r_1', '--every', '5'], ['r_1', '--daily', '7'], ['r_1', '--daily', '07:00', '--every', '60'], ['../me', '--title', 'x']]) {
      expect((await board(['routine', 'change', ...args])).status, args.join(' ')).toBe(2);
    }
    expect(asked).toEqual([]);
    says = refusal(403, 'token_not_allowed');
    expect((await board(['routine', 'change', 'r_1', '--title', 'x'])).stderr).toContain('a routine\'s own run does not');
  });
});
