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

/** What a run hears from a command. The picture of the look is there for as long as the run, so the run keeps a copy. */
async function hears(command: string, conversation: 'builder' | 'assistant' = 'builder'): Promise<string> {
  await workspace.sh(`touch /files/said; chmod a+w /files/said; rm -f /files/paint.png
cat > /files/do.sh <<'END'
(${command}; echo "exit $?") > /files/said 2>&1
[ ! -e "$TMPDIR/see/paint.png" ] || cp "$TMPDIR/see/paint.png" /files/paint.png
END`);
  await (await chat.says('Look at it [fake:run /files/do.sh]', conversation)).answer();
  return workspace.asRoot('cat /files/said');
}

/** The picture of the last look, and how large it is. */
async function picture() {
  const drawn = readPng(Buffer.from(await workspace.sh('base64 -w0 /files/paint.png'), 'base64'));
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
    expect(empty).toMatch(/Computer, opened: nothing is drawn\n[^]*exit 1/);
    const { tile, width } = await picture();
    // The colour that a tile of this name has in the standard look.
    expect(tile).toEqual([226, 214, 195]);
    expect(width).toBeGreaterThan(1500);

    await asAlice(world, 'PUT', '/api/data/paint', { colour: '#2060c0' });
    expect(await hears('bin/board see paint')).toMatch(/with its data of now[^]*Nothing on it was found that a person could not read or reach\.\nexit 0/);
    expect((await picture()).tile).toEqual([0x20, 0x60, 0xc0]);
    // Its agent opens the file as a user of its own, while the run goes.
    await workspace.sh(`echo 'bin/board see paint; until [ -e /files/opened ]; do sleep 0.1; done' > /files/do.sh`);
    const run = await chat.says('Look at it [fake:run /files/do.sh]');
    const opens = () => workspace.asRoot('setpriv --reuid=claude --regid=claude --init-groups head -c 4 /tmp/board/builder/see/paint.png | tail -c 3').catch(() => '');
    await waitFor(async () => (await opens()) === 'PNG', 30_000);
    // Not as the user of the run's commands: the end of the run ends whatever that one has running, and this too.
    await workspace.asRoot('touch /files/opened');
    await run.answer();

    await writes('index.html', PAINT.replace('data.colour', '"#00a000"'));
    expect(await hears('bin/board see paint')).toContain('exit 0');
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

  test('shows the tile as it is together with a newer version', async () => {
    expect(await hears('bin/board see paint --update')).toContain('there is no updates/paint/merged/widget.json');
    await asAlice(world, 'PUT', '/api/data/paint', { colour: '#2060c0' });
    const combines = `mkdir -p updates/paint && cp -r widgets/paint updates/paint/merged && sed -i "s/data.colour/'#00a000'/" updates/paint/merged/index.html`;
    expect(await hears(`${combines} && bin/board see paint --update`)).toContain('exit 0');
    expect((await picture()).tile).toEqual([0, 0xa0, 0]);
    // The builder's answer names the tile, for the person to look at.
    expect((await chat.messages()).at(-1)).toMatchObject({ role: 'agent', merged: ['paint'] });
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

  test('names what a person could not read, also in the dark and in the other language', async () => {
    await workspace.sh(`echo '{ "version": 1, "mode": "auto", "style": "day" }' > theme.json`);
    await writes('widget.json', manifest({ en: { title: 'Paint' }, de: { title: 'Farbe' } }));
    await writes('index.html', `<!doctype html><style>.pale { color: #bbb; } .dark { color: #111; } .short { width: 90px; overflow: hidden; white-space: nowrap; } .day { width: 60px; overflow-wrap: anywhere; }</style>
<p class="pale">4 open</p><p class="dark">Bins out</p><p class="short"></p><p class="day">Tue Physiotherapy</p>
<script>board.onData((data) => { document.querySelector('.short').textContent = data?.name ?? (board.lang === 'de' ? 'Donnerstag, Restmüll' : 'Thursday'); });</script>`);
    const said = await hears('bin/board see paint');
    expect(said).toMatch(/could not read or reach, also in the dark and in German/);
    expect(said).toMatch(/ {2}Phone, on the board; Phone, opened; .*: "4 open" has a contrast of 1\.9:1 and needs 4\.5:1 \("p\.pale"\)\n/);
    expect(said).toMatch(/ {2}Phone, on the board, in the dark; .*: "Bins out" has a contrast of [\d.]+:1/);
    expect(said).toMatch(/ {2}Phone, on the board, in German; .*: "Donnerstag, Restmüll" is cut off at its side by \d/);
    expect(said).toMatch(/ {2}Phone, opened; Computer, opened: the word "Physiotherapy" is broken in its middle, where the line ends \("p\.day"\)\n/);
    expect(said).not.toContain('"Thursday"');
    expect(said).toContain('exit 1');

    // Data that nobody stores.
    await workspace.sh(`echo '{ "name": "Wastepaper and cardboard" }' > /files/long.json`);
    const long = await hears('bin/board see paint --with /files/long.json');
    expect(long).toContain('with your data, which is not stored');
    expect(long).toMatch(/Phone, on the board; .*: "Wastepaper and cardboard" is cut off/);
    expect(await hears('bin/board see paint --empty')).toContain('without data, as a new one is');
    expect((await page.get('/api/data/paint')).data).toBeNull();
  });

  test('is asked for by the check until the tile was looked at', async () => {
    const asksFor = 'You have not looked at this widget since you changed it: bin/board see paint';
    expect(await hears('bin/board check; bin/board see paint; bin/board check')).toMatch(new RegExp(`^[^]*${asksFor}[^]*paint\\.png shows(?![^]*${asksFor})`));
    const again = await hears('bin/board see paint > /dev/null; bin/board check');
    expect(again).not.toContain(asksFor);
    await writes('index.html', PAINT.replace('100vh', '50vh'));
    // The next run has a temporary folder of its own.
    expect(await hears('bin/board check')).toContain(asksFor);
    expect(await hears('bin/board check', 'assistant')).not.toContain('You have not looked');
  });

  test('is for whoever builds', async () => {
    expect(await hears('bin/board see paint', 'assistant')).toContain('see works in a builder run only');
    const asked = `curl -s --unix-socket $BOARD_SOCKET -d "{\\"widget\\":\\"paint\\"}" http://board/runner/see`;
    expect(await hears(asked, 'assistant')).toContain('token_not_allowed');
  });
});
