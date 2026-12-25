// A builder sees the tile that it makes: `bin/board see` has a browser in the workspace draw it, as its files are in the
// folder and with what the hub has in it. How it is drawn: ../../crates/workspace/tests/machine/see.rs.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { readPng } from '../support/png.ts';
import { at, CHART, codeHosts } from '../api/support/code-hosts.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import type { Chat } from './support/chat.ts';
import { asAlice, atHomeOn } from './support/home.ts';
import type { Page } from './support/page.ts';
import { waitFor } from './support/wait.ts';
import { closeWorkspaces, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;
let chat: Chat;

/** Fills its frame with the colour in its data. */
const PAINT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>body { margin: 0; } div { height: 100vh; }</style></head>
<body><div></div><script>board.onData((data) => { if (data) document.querySelector('div').style.background = data.colour; });</script></body></html>`;

const manifest = (more: object = {}) => JSON.stringify({ version: 1, title: 'Paint', size: { w: 3, h: 2 }, ...more });
const writes = (name: string, text: string) => workspace.sh(`mkdir -p widgets/paint; cat > widgets/paint/${name} <<'END'\n${text}\nEND`);

/** What a run hears from a command. */
async function hears(command: string, conversation: 'builder' | 'assistant' = 'builder'): Promise<string> {
  await workspace.sh(`touch /files/said; chmod a+w /files/said; echo '(${command}; echo "exit $?") > /files/said 2>&1' > /files/do.sh`);
  await (await chat.says('Look at it [fake:run /files/do.sh]', conversation)).answer();
  return workspace.asRoot('cat /files/said');
}

/** The picture of the last look, and how large it is. */
async function picture() {
  const drawn = readPng(Buffer.from(await workspace.sh('base64 -w0 /tmp/board/builder/see/paint.png'), 'base64'));
  // The sheet has the tile on a phone first: its edge, a line of words, the tile's bar, and then what the tile draws.
  return { ...drawn, tile: drawn.at(16 + 160, 100) };
}

describe("a builder's look at its tile", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    ({ world, workspace, page, chat } = await atHomeOn(await createWorld({ reach: (await codeHosts()).reach }), 'claude'));
    await writes('index.html', PAINT);
    await writes('widget.json', manifest());
    await waitFor(async () => (await page.get('/api/board?view=draft')).widgets.paint, 15_000);
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
  });

  test('shows the tile with the data of now and the files of now', async () => {
    const empty = await hears('bin/board see paint');
    expect(empty).toContain('/tmp/board/builder/see/paint.png shows "paint" on a phone and on a computer, on the board and opened. It has no data yet');
    expect(empty).toContain('exit 0');
    const { tile, width } = await picture();
    expect(tile).toEqual([255, 255, 255]);
    expect(width).toBeGreaterThan(1500);

    await asAlice(world, 'PUT', '/api/data/paint', { colour: '#2060c0' });
    expect(await hears('bin/board see paint')).toContain('with its data of now');
    expect((await picture()).tile).toEqual([0x20, 0x60, 0xc0]);
    // Its agent opens the file as a user of its own.
    expect(await workspace.asRoot('setpriv --reuid=claude --regid=claude --init-groups head -c 4 /tmp/board/builder/see/paint.png | tail -c 3')).toBe('PNG');

    await writes('index.html', PAINT.replace('data.colour', '"#00a000"'));
    await hears('bin/board see paint');
    expect((await picture()).tile).toEqual([0, 0xa0, 0]);
  });

  test('has the libraries and the pictures of the tile', async () => {
    await workspace.sh(`echo iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoYGAAAAGEAIH5/mWIAAAAAElFTkSuQmCC | base64 -d > /files/dot.png`);
    expect(await hears('bin/board file give /files/dot.png --widget paint --as dot')).toContain('exit 0');
    const paints = `if (window.Chart) { const dot = new Image(); dot.style.cssText = 'width: 100%; height: 100vh; display: block'; dot.src = board.picture('dot'); document.querySelector('div').append(dot); }`;
    await writes('index.html', PAINT.replace('<script>', `<script src="${at(CHART)}"></script><script>${paints}`));
    expect(await hears('bin/board see paint')).toContain('exit 0');
    expect((await picture()).tile).toEqual([0x80, 0, 0]);
  });

  test('says what went wrong in the tile, and what it did not get', async () => {
    await writes('index.html', '<!doctype html><script src="https://cdn.jsdelivr.net/npm/none@1.0.0/none.js"></script><img src="https://elsewhere.example/x.png"><script>board.onData(() => { nowhere.at = 1; });</script>');
    const said = await hears('bin/board see paint');
    expect(said).toMatch(/reported errors while it was drawn[^]*"[^"]*nowhere is not defined/);
    expect(said).toContain('Blocked by the widget sandbox: img-src https://elsewhere.example/x.png');
    expect(said).toMatch(/did not get it:\n +"\/npm\/none@1\.0\.0\/none\.js": "the hub has no such file/);
    expect(said).toContain('exit 1');
    await writes('widget.json', manifest({ kind: 'embed', embed: { url: 'https://example.org' } }));
    expect(await hears('bin/board see paint')).toContain('"paint" was not drawn: paint has no page of its own');
    expect(await hears('bin/board see nothing')).toContain('there is no widgets/nothing/widget.json');
  });

  test('is for whoever builds', async () => {
    expect(await hears('bin/board see paint', 'assistant')).toContain('see works in a builder run only');
    const asked = `curl -s --unix-socket $BOARD_SOCKET -d "{\\"widget\\":\\"paint\\"}" http://board/runner/see`;
    expect(await hears(asked, 'assistant')).toContain('token_not_allowed');
  });
});
