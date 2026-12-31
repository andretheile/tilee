// The example of a tile with buttons that change something at a service (workspace-template/examples/remote/): its
// widget.json passes the server's check and bin/board check, and its scripts, run as the runner runs them and against a
// stand-in for the service, sign in, act, and renew the sign-in, while no secret reaches what they print.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, describe, expect, it } from 'vitest';
import { readManifest } from '../api/support/files.ts';
import { newFolder, ofTemplate, Repository, TEMPLATE } from './support/repository.ts';

const MANIFEST = JSON.parse(ofTemplate('examples/remote/widget.json'));

function withRemote(): Repository {
  const repository = Repository.of({ notes: {} });
  fs.cpSync(path.join(TEMPLATE, 'examples', 'remote'), path.join(repository.dir, 'widgets', 'remote'), { recursive: true });
  return repository;
}

describe('the example remote', () => {
  it('passes the server\'s check and bin/board check', async () => {
    const { manifest, problems } = readManifest(MANIFEST, 'widgets/remote/widget.json');
    expect(problems).toEqual([]);
    expect(Object.entries(manifest!.actions!.can).filter(([, action]) => action.reads).map(([name]) => name)).toEqual(['now', 'speakers']);
    expect(await withRemote().checked('widgets/remote/')).toEqual([]);
  });

  it('is told of what is wrong with its actions by both', async () => {
    const wrong: [part: Record<string, unknown>, here: RegExp][] = [
      [{ command: './gone.mjs' }, /action script \.\/gone\.mjs does not exist/],
      [{ hosts: [] }, /"actions\.hosts" must be the host names/],
      [{ secrets: 'KEY' }, /"actions\.secrets" must be a list/],
      [{ limit: '10s' }, /"actions\.limit" is not a field of actions/],
      [{ can: {} }, /"actions\.can" must name 1 to 20 actions/],
      [{ can: { Play: { title: 'Play' } } }, /"Play" is not the name of an action/],
      [{ can: { play: {} } }, /"actions\.can\.play\.title" must say/],
      [{ can: { play: { title: 'Play', reads: 'yes' } } }, /"actions\.can\.play\.reads" is true/],
      [{ can: { play: { title: 'Play', input: { what: 'choice' } } } }, /"actions\.can\.play\.input" must name/],
    ];
    const repository = withRemote();
    for (const [part, here] of wrong) {
      const manifest = { ...MANIFEST, actions: { ...MANIFEST.actions, ...part } };
      repository.write('widgets/remote/widget.json', JSON.stringify(manifest));
      const lines = await repository.checked('widgets/remote/');
      expect(lines.length, JSON.stringify(part)).toBe(1);
      expect(lines[0]).toMatch(here);
      // A script that is not there is for the command alone to see.
      if (!('command' in part)) expect(readManifest(manifest, 'widgets/remote/widget.json').problems.length, JSON.stringify(part)).toBeGreaterThan(0);
    }
    repository.write('widgets/remote/widget.json', JSON.stringify({ ...MANIFEST, connect: undefined, runsAt: 'home', refresh: { command: './action.mjs', every: '1h' } }));
    expect((await repository.checked('widgets/remote/')).join('\n')).toContain('a tile that runs at a connector has no actions');
  });
});

/** Example Music: one refresh token and one access token are good at a time, and it hears what it is asked. */
class Music {
  asked: string[] = [];
  bodies: unknown[] = [];
  access = 'access-1';
  refresh = 'refresh-1';
  /** What it answers in the place of the player. */
  player: [status: number, body: unknown, headers?: Record<string, string>] = [200, { playing: true, track: { title: 'Blue', artist: 'Ada' }, volume: 30, speaker: { id: 's1', name: 'Kitchen' }, tokens: 'not for the page' }];
  challenge = '';

  async answer(req: http.IncomingMessage): Promise<[status: number, body?: unknown, headers?: Record<string, string>]> {
    const body = await text(req);
    this.asked.push(`${req.method} ${req.url}`);
    if (req.url === '/oauth/token') {
      const given = new URLSearchParams(body);
      const isGood = given.get('grant_type') === 'refresh_token' ? given.get('refresh_token') === this.refresh : createHash('sha256').update(given.get('code_verifier') ?? '').digest('base64url') === this.challenge && given.get('code') === '4711';
      if (!isGood) return [400, { error: 'invalid_grant' }];
      [this.access, this.refresh] = [`${this.access}+`, `${this.refresh}+`];
      return [200, { access_token: this.access, refresh_token: this.refresh }];
    }
    if (req.headers.authorization !== `Bearer ${this.access}`) return [401, { error: 'expired' }];
    if (body) this.bodies.push(JSON.parse(body));
    if (req.url === '/v1/speakers') return [200, { speakers: [{ id: 's1', name: 'Kitchen', ip: '10.0.0.7' }, { id: 's2', name: 'Bath' }] }];
    return req.method === 'GET' ? this.player : [204];
  }
}

const open: http.Server[] = [];
afterEach(() => open.splice(0).forEach((server) => server.close()));

async function withMusic() {
  const music = new Music();
  const server = http.createServer((req, res) => {
    void music.answer(req).then(([status, body, headers]) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(body === undefined ? undefined : JSON.stringify(body)));
  });
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const repository = withRemote();
  const kept: Record<string, string> = { EXAMPLE_CLIENT_ID: 'client-1', EXAMPLE_REFRESH_TOKEN: 'refresh-1', EXAMPLE_ACCESS_TOKEN: 'access-1' };
  const out = path.join(newFolder(), 'out');

  /** Runs a script with what is kept, and keeps what it hands back. */
  const runs = async (script: string, talk: (child: ReturnType<typeof spawn>) => void) => {
    fs.writeFileSync(out, '');
    const env = { PATH: process.env.PATH, ...kept, BOARD_SECRETS_OUT: out, EXAMPLE_SERVICE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    const child = spawn(path.join(repository.dir, 'widgets/remote', script), { cwd: path.join(repository.dir, 'widgets/remote'), env, stdio: 'pipe' });
    const said = Promise.all([text(child.stdout!), text(child.stderr!)]);
    const ended = new Promise<number | null>((resolve) => child.on('close', resolve));
    talk(child);
    const [exit, [stdout, stderr]] = [await ended, await said];
    for (const line of fs.readFileSync(out, 'utf8').split('\n').filter(Boolean)) kept[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1);
    expect(stdout + stderr).not.toMatch(/(access|refresh)-1/);
    return { exit, stdout, stderr };
  };
  const acts = (action: string, input: Record<string, unknown> = {}) => runs('action.mjs', (child) => child.stdin!.end(`${JSON.stringify({ action, input })}\n`));
  const answers = async (action: string, input?: Record<string, unknown>) => {
    const { exit, stdout, stderr } = await acts(action, input);
    expect(exit, stderr).toBe(0);
    return JSON.parse(stdout);
  };
  return { music, kept, runs, acts, answers };
}

describe('its action script', () => {
  it('answers with what the page shows, and changes what a button asks for', async () => {
    const { music, answers } = await withMusic();
    expect(await answers('now')).toEqual({ playing: true, title: 'Blue', by: 'Ada', volume: 30, speaker: 's1' });
    expect(await answers('speakers')).toEqual([{ id: 's1', name: 'Kitchen' }, { id: 's2', name: 'Bath' }]);
    expect(await answers('play', { what: 'pause' })).toBeNull();
    await answers('play', { what: 'next' });
    await answers('volume', { percent: 140.4 });
    await answers('speaker', { id: 's2' });
    expect(music.asked).toEqual(['GET /v1/player', 'GET /v1/speakers', 'PUT /v1/player', 'POST /v1/player/next', 'PUT /v1/player', 'PUT /v1/player']);
    expect(music.bodies).toEqual([{ playing: false }, { volume: 100 }, { speaker: 's2' }]);
    // Nothing plays anywhere.
    music.player = [204, undefined];
    expect(await answers('now')).toBeNull();
    music.player = [429, {}, { 'retry-after': '7' }];
    expect(await answers('now')).toEqual({ waitSeconds: 7 });
  });

  it('renews the sign-in when the service wants it, and keeps both tokens for the next one', async () => {
    const { music, kept, answers } = await withMusic();
    music.access = 'access-2';
    expect(await answers('now')).toMatchObject({ title: 'Blue' });
    expect(music.asked).toEqual(['GET /v1/player', 'POST /oauth/token', 'GET /v1/player']);
    expect(kept).toMatchObject({ EXAMPLE_ACCESS_TOKEN: 'access-2+', EXAMPLE_REFRESH_TOKEN: 'refresh-1+' });
    await answers('now');
    expect(music.asked).toHaveLength(4);
    // The person took it back at the service, or never signed in.
    [music.access, music.refresh] = ['access-3', 'refresh-3'];
    expect(await answers('now')).toEqual({ signIn: true });
    delete kept.EXAMPLE_ACCESS_TOKEN;
    delete kept.EXAMPLE_REFRESH_TOKEN;
    expect(await answers('volume', { percent: 5 })).toEqual({ signIn: true });
  });

  it('says what went wrong to whoever repairs it, and nothing else', async () => {
    const { music, acts } = await withMusic();
    music.player = [503, { secret: 'access-1' }];
    expect(await acts('now')).toEqual({ exit: 1, stdout: '', stderr: 'Example Music answered 503 to GET /v1/player\n' });
    expect(await acts('constructor')).toMatchObject({ exit: 1, stderr: 'no action "constructor"\n' });
    expect(await acts('play', { what: 'constructor' })).toMatchObject({ exit: 1, stderr: '"what" is play, pause, next or previous\n' });
  });
});

describe('its sign-in', () => {
  it('takes the address at which the browser ended, and keeps both tokens', async () => {
    const { music, kept, runs, answers } = await withMusic();
    delete kept.EXAMPLE_ACCESS_TOKEN;
    delete kept.EXAMPLE_REFRESH_TOKEN;
    const signsIn = (address: (link: URL) => string) =>
      runs('connect.mjs', (child) => {
        child.stdout!.on('data', (said: Buffer) => {
          const step = JSON.parse(said.toString().split('\n')[0]!);
          if (step.step !== 'link') return;
          const link = new URL(step.url);
          music.challenge = link.searchParams.get('code_challenge')!;
          child.stdin!.end(`${address(link)}\n`);
        });
      });
    const steps = ({ stdout }: { stdout: string }) => stdout.trim().split('\n').map((line) => JSON.parse(line)).map(({ step, ok }) => [step, ok]);
    const back = (link: URL, state = link.searchParams.get('state')) => `${link.searchParams.get('redirect_uri')}?code=4711&state=${state}`;
    for (const wrong of [() => '4711', (link: URL) => back(link, 'other'), (link: URL) => back(link).replace('4711', '4712')]) {
      const ran = await signsIn(wrong);
      expect([ran.exit, steps(ran)]).toEqual([1, [['link', undefined], ['need-code', undefined], ['done', false]]]);
    }
    expect(kept).not.toHaveProperty('EXAMPLE_REFRESH_TOKEN');
    const ran = await signsIn(back);
    expect([ran.exit, steps(ran)]).toEqual([0, [['link', undefined], ['need-code', undefined], ['done', true]]]);
    expect(kept).toMatchObject({ EXAMPLE_REFRESH_TOKEN: 'refresh-1+', EXAMPLE_ACCESS_TOKEN: 'access-1+' });
    expect(await answers('now')).toMatchObject({ title: 'Blue' });
  });
});
