// workspace-template/bin/board against a hub in server mode (the mock): token, 401, viewers.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATE_DIR, cleanupTmp, runBoard, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

let hub: MockHub;
let token: string;
let dir: string;

beforeAll(async () => {
  hub = new MockHub();
  await hub.listen();
  token = hub.issueToken('ann');
  dir = tmpDir('cli-');
  fs.cpSync(TEMPLATE_DIR, dir, { recursive: true });
  // The data API knows the widgets of the draft snapshot.
  const user = hub.user('ann');
  user.snapshots.draft = { commit: '', files: { 'widgets/todo/widget.json': '{"title":"Todo"}' }, at: new Date().toISOString() };
});
afterAll(async () => {
  await hub.close();
  cleanupTmp();
});

function board(args: string[], env: NodeJS.ProcessEnv = {}, input?: string) {
  return runBoard(dir, args, { BOARD_HUB_URL: hub.url, ...env }, input);
}

describe('bin/board on a hosted board', () => {
  it('sends the token from BOARD_TOKEN or from .board/config.json', async () => {
    const set = await board(['data', 'set', 'todo', '-'], { BOARD_TOKEN: token }, '{"items":[]}');
    expect(set.status, set.stderr).toBe(0);
    expect(hub.user('ann').data.get('todo')?.data).toEqual({ items: [] });

    write(dir, '.board/config.json', JSON.stringify({ hubUrl: 'http://unused', token }));
    const get = await board(['data', 'get', 'todo']);
    expect(get.status, get.stderr).toBe(0);
    expect(JSON.parse(get.stdout)).toEqual({ items: [] });
    fs.rmSync(path.join(dir, '.board'), { recursive: true });
  });

  it('explains a 401 clearly, with and without a token', async () => {
    const wrong = await board(['data', 'get', 'todo'], { BOARD_TOKEN: `bw_${'x'.repeat(43)}` });
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain('did not accept the workspace token from BOARD_TOKEN (401 invalid_token)');
    expect(wrong.stderr).toContain('not a problem with your widget files');

    const none = await board(['data', 'get', 'todo']);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('needs a workspace token (401 not_signed_in), and none is set');

    // check still runs the local file checks and says why the hub part is missing.
    const check = await board(['check']);
    expect(check.status).toBe(1);
    expect(check.stdout).toContain('needs a workspace token');
    expect(check.stdout).toContain('Only local file checks ran');
  });

  it('reports how many browsers have the board open', async () => {
    hub.setViewers(0);
    const none = await board(['check'], { BOARD_TOKEN: token });
    expect(none.status, none.stdout + none.stderr).toBe(0);
    expect(none.stdout).toContain('No browser has the board open, so runtime errors cannot be reported.');
    hub.setViewers(2);
    expect((await board(['check'], { BOARD_TOKEN: token })).stdout).toContain('The board is open in 2 browsers.');
    hub.setViewers(1);
    expect((await board(['check'], { BOARD_TOKEN: token })).stdout).toContain('The board is open in 1 browser.');
  });

  it('names both places a new widget can go when it creates one: pinned in board.json, or the Now zone', async () => {
    const out = await board(['new', 'parcel']);
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toContain('"pinned"');
    expect(out.stdout).toContain('bin/board now set parcel --reason');
  });
});
