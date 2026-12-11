// Files given to the person, the runner's side: a file given by a script of one widget is never
// reachable as another widget's picture. Tests BoardSocket `POST /runner/files/give` peer placement
// and widget isolation.

import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { BoardSocket, GIVE_FILE_PATH, type Placement } from '../src/board-socket.ts';
import { HubClient, type FetchLike } from '../src/hub.ts';
import { memoryLogger } from './helpers.ts';

function requestSocket(
  socketPath: string,
  method: string,
  route: string,
  headers: Record<string, string>,
  body: Buffer,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        method,
        path: route,
        headers: {
          ...headers,
          'content-length': String(body.length),
          connection: 'close',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

describe('BoardSocket POST /runner/files/give widget isolation', () => {
  let socket: BoardSocket | null = null;

  afterEach(async () => {
    await socket?.stop();
    socket = null;
  });

  it('allows a widget script to give a picture for its own widget and refuses another widget with 403', async () => {
    let placement: Placement = { kind: 'script', script: { widget: 'alpha', kind: 'refresh', pid: process.pid } };
    const seen: Array<{ url: string; auth: string | null; widget: string | null; key: string | null; name: string | null; size: number }> = [];

    const fakeFetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      const bytes = init?.body ? Buffer.from(init.body as Uint8Array) : Buffer.alloc(0);
      seen.push({
        url: String(input),
        auth: headers.get('authorization'),
        widget: headers.get('x-file-widget'),
        key: headers.get('x-file-key'),
        name: headers.get('x-file-name'),
        size: bytes.length,
      });
      return new Response(
        JSON.stringify({
          id: '0123456789abcdef01234567',
          ref: headers.get('x-file-widget') ? null : 'file:0123456789abcdef01234567',
          name: decodeURIComponent(headers.get('x-file-name') ?? 'file'),
          size: bytes.length,
          picture: true,
          type: 'image/png',
          ...(headers.get('x-file-widget') ? { widget: headers.get('x-file-widget'), key: headers.get('x-file-key') } : {}),
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    };

    const hub = new HubClient('http://hub.test', 'bw_workspace_secret', fakeFetch);
    socket = new BoardSocket({
      listen: null,
      inner: null,
      decide: () => placement,
      hub,
      workspaceToken: 'bw_workspace_secret',
      log: memoryLogger(),
    });
    await socket.start();

    const payload = Buffer.from('fake-png-bytes');

    // 1. Script of "alpha" giving picture for "alpha" -> allowed, uses workspace token
    const own = await requestSocket(
      socket.path,
      'POST',
      GIVE_FILE_PATH,
      { 'x-file-name': 'chart.png', 'x-file-widget': 'alpha', 'x-file-key': 'latest' },
      payload,
    );
    expect(own.status).toBe(201);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: 'http://hub.test/api/workspace/files',
      auth: 'Bearer bw_workspace_secret',
      widget: 'alpha',
      key: 'latest',
      size: payload.length,
    });

    // 2. Script of "alpha" trying to write picture for "beta" -> 403 wrong_widget, never reaches hub!
    const other = await requestSocket(
      socket.path,
      'POST',
      GIVE_FILE_PATH,
      { 'x-file-name': 'chart.png', 'x-file-widget': 'beta', 'x-file-key': 'latest' },
      payload,
    );
    expect(other.status).toBe(403);
    expect((other.body.error as { code: string }).code).toBe('wrong_widget');
    expect(seen).toHaveLength(1);

    // 3. Assistant run trying to set a widget picture -> 403 not_for_assistant
    placement = { kind: 'run', run: { run: 'r1', mode: 'assistant', agent: 'claude', pids: [process.pid], token: 'br_run_token' } };
    const asstWidget = await requestSocket(
      socket.path,
      'POST',
      GIVE_FILE_PATH,
      { 'x-file-name': 'chart.png', 'x-file-widget': 'alpha', 'x-file-key': 'latest' },
      payload,
    );
    expect(asstWidget.status).toBe(403);
    expect((asstWidget.body.error as { code: string }).code).toBe('not_for_assistant');
    expect(seen).toHaveLength(1);

    // 4. Assistant run giving a chat file (no --widget) -> allowed (201)
    const asstChat = await requestSocket(socket.path, 'POST', GIVE_FILE_PATH, { 'x-file-name': 'report.csv' }, payload);
    expect(asstChat.status).toBe(201);
    expect(asstChat.body.ref).toBe('file:0123456789abcdef01234567');
    expect(seen).toHaveLength(2);
    expect(seen[1]?.widget).toBeNull();

    // 5. Unplaced caller -> 403 not_placed
    placement = { kind: 'refused', reason: 'not part of a run or script' };
    const stranger = await requestSocket(socket.path, 'POST', GIVE_FILE_PATH, { 'x-file-name': 'x.txt' }, payload);
    expect(stranger.status).toBe(403);
    expect((stranger.body.error as { code: string }).code).toBe('not_placed');
    expect(seen).toHaveLength(2);
  });

  it('holds at most two files on their way to the hub at once; a third is 503 busy and never reaches the hub', async () => {
    const placement: Placement = { kind: 'script', script: { widget: 'alpha', kind: 'refresh', pid: process.pid } };
    let reached = 0;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const fakeFetch: FetchLike = async () => {
      reached++;
      await held;
      return new Response(JSON.stringify({ id: '0123456789abcdef01234567', ref: 'file:0123456789abcdef01234567' }), { status: 201, headers: { 'content-type': 'application/json' } });
    };
    socket = new BoardSocket({ listen: null, inner: null, decide: () => placement, hub: new HubClient('http://hub.test', 'bw_workspace_secret', fakeFetch), workspaceToken: 'bw_workspace_secret', log: memoryLogger() });
    await socket.start();
    const path = socket.path;
    const payload = Buffer.from('a file');
    const first = requestSocket(path, 'POST', GIVE_FILE_PATH, { 'x-file-name': 'a.txt' }, payload);
    const second = requestSocket(path, 'POST', GIVE_FILE_PATH, { 'x-file-name': 'b.txt' }, payload);
    for (let i = 0; i < 100 && reached < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reached).toBe(2);
    const third = await requestSocket(path, 'POST', GIVE_FILE_PATH, { 'x-file-name': 'c.txt' }, payload);
    expect(third.status).toBe(503);
    expect((third.body.error as { code: string }).code).toBe('busy');
    expect(reached).toBe(2);
    release();
    expect([(await first).status, (await second).status]).toEqual([201, 201]);
    expect((await requestSocket(path, 'POST', GIVE_FILE_PATH, { 'x-file-name': 'd.txt' }, payload)).status).toBe(201);
  });
});
