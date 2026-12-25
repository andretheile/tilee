// What a workspace gives away beside its tiles: whole sites, the files of a tile that runs at a person's own
// machines, and everything as an archive; and what a repository elsewhere publishes into it.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Connector, PASSWORD, PLUG, SCRIPT } from '../api/support/connector-world.ts';
import { readZip } from '../api/support/read-zip.ts';
import type { BoardResponse, BoardView } from '../api/support/types.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../api/support/world.ts';
import { Page } from './support/page.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice', undefined, { password: PASSWORD });
  workspace = await newWorkspace(world, 'alice');
  await workspace.start();
  page = await Page.open(world, 'alice');
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

const board = (view: BoardView = 'draft') => page.get<BoardResponse>(`/api/board?view=${view}`);
const problemsOf = async (file: string) => (await board()).problems.filter((problem) => problem.file === file).map(({ message }) => message);
const latest = async () => (await workspace.sh('git log -1 --format=%s')).trim();

/** What the site's page says in this view, as its tile frames it; '' while there is none. */
async function siteSays(view: BoardView, file = ''): Promise<string> {
  const { url } = (await board(view)).widgets.blog ?? {};
  return url ? (await world.widget(`${url}${file}`, { headers: { 'sec-fetch-dest': 'iframe' } })).text() : '';
}
const saysSoon = (view: BoardView, words: string) => waitFor(async () => (await siteSays(view)).includes(words), 15_000);

describe('a site', () => {
  const SITE = `
    mkdir -p sites/blog/pictures widgets/blog
    printf '%s' '{"version":1,"title":"Blog","entry":"index.html"}' > sites/blog/site.json
    printf '%s' '{"version":1,"title":"Blog","kind":"site","site":"blog","size":{"w":12,"h":8}}' > widgets/blog/widget.json
    printf '\\211PNG\\r\\n\\000\\377' > sites/blog/pictures/dot.png`;
  const says = (words: string) => `echo '<h1>${words}</h1>' > sites/blog/index.html`;
  const commit = (message: string) => `git add --all && git commit --quiet -m '${message}'`;

  test('is shown to its owner as it is written, and to others as it is committed', async () => {
    await workspace.sh(`${SITE}; ${says('First')}; ${commit('A blog')}`);
    await saysSoon('published', 'First');
    // What the owner sees comes up by itself, before the commit or after it.
    await saysSoon('draft', 'First');
    const picture = (await board()).widgets.blog!.url + 'pictures/dot.png';
    expect(Buffer.from(await (await world.widget(picture)).arrayBuffer()).toString('hex')).toBe('89504e470d0a00ff');

    await workspace.sh(says('Second'));
    await saysSoon('draft', 'Second');
    expect(await siteSays('published')).toContain('First');
    await workspace.sh(commit('A second page'));
    await saysSoon('published', 'Second');

    await workspace.sh('git rm --quiet -r sites/blog && git commit --quiet -m "No blog"');
    for (const view of ['draft', 'published'] as const) await waitFor(async () => !(await siteSays(view)).includes('Second'), 15_000);
  });

  test('with a file that no site has is not shown, and the last good one stays for others', async () => {
    await workspace.sh(`${SITE}; ${says('Good')}; ${commit('A blog')}`);
    await saysSoon('published', 'Good');
    await workspace.sh(`${says('Bad')}; echo secret > sites/blog/.env; ln -s /etc sites/etc; ${commit('Too much')}`);
    const [now, before] = await waitFor(async () => [await problemsOf('sites/blog/.env')].find((said) => said.length === 2), 15_000);
    expect(now).toBe('Not uploaded: its name, or a folder on its way, starts with a dot, and a site has no such file');
    expect(before).toMatch(/^Commit [0-9a-f]{7} was not published for this site because of this file \(.*\); visitors still see its last published version$/);
    expect(await problemsOf('sites/etc')).toEqual(['Not uploaded: a site is a folder, not a symbolic link']);
    expect(await siteSays('published')).toContain('Good');
    await workspace.sh(`rm sites/blog/.env sites/etc; ${commit('Just right')}`);
    await saysSoon('published', 'Bad');
    await waitFor(async () => (await board()).problems.length === 0, 15_000);
  });
});

describe('a repository elsewhere', () => {
  let token = '';
  beforeEach(async () => {
    const made = await world.api('POST', '/api/sources', { as: 'alice', body: { name: 'my-project', widgets: ['balance', 'mine'], sites: ['blog'], place: true, ends: null } });
    expect(made.status, made.text).toBe(201);
    token = made.body.token;
  });

  const publish = (path: string, body: unknown): Promise<Answer<any>> => world.api('PUT', `/api/publish/${path}`, { headers: { authorization: `Bearer ${token}` }, body });
  const tile = (words: string, version: string) => ({ files: { 'index.html': `<!doctype html><p>${words}</p>`, 'widget.json': JSON.stringify({ title: 'Balance', size: { w: 3, h: 2 } }) }, version });

  test('publishes a tile, which gets its place on the board once', async () => {
    const { status, text } = await publish('widgets/balance', tile('One', 'v1'));
    expect(status, text).toBe(200);
    expect(await latest()).toBe('Publish balance from my-project (v1)');
    expect(JSON.parse(await workspace.sh('git show HEAD:widgets/balance/widget.json'))).toEqual({ version: 1, title: 'Balance', size: { w: 3, h: 2 }, dataVersion: 1, from: { source: 'my-project', version: 'v1' } });
    expect((await board('published')).board.pinned).toContainEqual(expect.objectContaining({ widget: 'balance', w: 3, h: 2 }));
    expect((await publish('widgets/balance', tile('Two', 'v2'))).status).toBe(200);
    expect(await workspace.sh('git show --format=%s --name-only')).toBe('Publish balance from my-project (v2)\n\nwidgets/balance/index.html\nwidgets/balance/widget.json\n');
  });

  test('writes over nothing that is not its own', async () => {
    await workspace.sh('mkdir -p widgets/mine; echo mine > widgets/mine/index.html');
    const { status, body } = await publish('widgets/mine', tile('Theirs', 'v1'));
    expect([status, body.error.code]).toEqual([409, 'not_yours']);
    expect((await publish('widgets/balance', tile('One', 'v1'))).status).toBe(200);
    await workspace.sh('echo changed > widgets/balance/index.html');
    const second = await publish('widgets/balance', tile('Two', 'v2'));
    expect([second.status, second.body.error.code]).toEqual([409, 'workspace_changes']);
    expect(await workspace.sh('cat widgets/mine/index.html widgets/balance/index.html')).toBe('mine\nchanged\n');
  });

  test('publishes a site, with a tile for it', async () => {
    const files = Object.entries({ 'index.html': '<h1>From afar</h1>', 'a/style.css': 'h1 { color: red }' });
    const line = { version: 'v1', site: JSON.stringify({ title: 'Blog' }), files: files.map(([path, text]) => ({ path, size: text.length })) };
    const raw = new TextEncoder().encode(`${JSON.stringify(line)}\n${files.map(([, text]) => text).join('')}`);
    const { status, text } = await world.api('PUT', '/api/publish/sites/blog', { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, raw });
    expect(status, text).toBe(200);
    expect(await workspace.sh('git show --format=%s --name-only')).toBe('Publish site blog from my-project (v1)\n\nboard.json\nsites/blog/a/style.css\nsites/blog/index.html\nsites/blog/site.json\nwidgets/blog/widget.json\n');
    await saysSoon('published', 'From afar');
    expect(await siteSays('published', 'a/style.css')).toContain('color: red');
  });
});

test('a tile that runs at a machine of the person is sent there with its files', async () => {
  const connector = await Connector.of(world, 'alice');
  await workspace.sh(`mkdir -p widgets/plug\ncat > widgets/plug/widget.json <<'END'\n${JSON.stringify(PLUG)}\nEND\necho '<p>plug</p>' > widgets/plug/index.html\ncat > widgets/plug/refresh.mjs <<'END'\n${SCRIPT}END\nchmod +x widgets/plug/refresh.mjs\ngit add --all && git commit --quiet -m Plug`);
  const look = async () => (await world.api('GET', `/api/connectors/${connector.id}/tiles/plug`, { as: 'alice' })).body;
  const files = await waitFor(async () => [(await look()).files].find((files) => files?.length > 0), 15_000);
  expect(files.map(({ path, exec }: { path: string; exec: boolean }) => [path, exec])).toEqual([['refresh.mjs', true], ['widget.json', false]]);
  expect(files[0].text).toBe(SCRIPT);
  // A file that may not go along keeps the whole tile back, and is named.
  await workspace.sh('ln -s /etc/passwd widgets/plug/people && git add --all && git commit --quiet -m "A link"');
  await waitFor(async () => (await problemsOf('widgets/plug/people')).length > 0, 15_000);
  expect(await problemsOf('widgets/plug/people')).toEqual([expect.stringMatching(/^Not sent to the connector, so the tile runs nowhere: /)]);
});

test('the archive has the tiles as they are committed, and what the page changed last', async () => {
  await workspace.sh(`mkdir -p widgets/clock/lib; echo '{"version":1,"title":"Clock"}' > widgets/clock/widget.json; echo '<p>' > widgets/clock/index.html
    printf '#!/bin/sh\\n' > widgets/clock/refresh.sh; chmod +x widgets/clock/refresh.sh; echo KEY=1 > widgets/clock/.env; ln -s /etc/passwd widgets/clock/people; echo x > "widgets/clock/lib/Straße.md"
    git add --all && git commit --quiet -m Clock; echo unfinished > widgets/clock/index.html`);
  await waitFor(async () => 'clock' in (await board()).widgets, 15_000);
  const pinned = [{ widget: 'clock', x: 2, y: 0, w: 4, h: 3 }];
  await page.asks('PUT', '/api/layout', { pinned });
  const answer = await world.request('POST', '/api/me/export', { as: 'alice', body: {} });
  expect(answer.status).toBe(200);
  const files = new Map(readZip(new Uint8Array(await answer.arrayBuffer())).map((file) => [file.path, file]));
  const text = (path: string) => Buffer.from([...files].find(([name]) => name.endsWith(path))?.[1].bytes ?? []).toString();
  expect([text('widgets/clock/index.html'), text('widgets/clock/lib/Straße.md'), JSON.parse(text('board.json')).pinned]).toEqual(['<p>\n', 'x\n', pinned]);
  expect([...files.keys()].filter((name) => /\.env|passwd|AGENTS|clock\/people/.test(name))).toEqual([]);
  expect([...files.values()].find(({ path }) => path.endsWith('refresh.sh'))!.mode & 0o111).toBe(0o111);
  expect(text('README.txt')).toContain('widgets/clock/people');
});
