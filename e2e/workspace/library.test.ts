// Tiles that come onto a board by the page: from the library, whose tiles other people's workspaces offered, from
// a form in which the person writes a script, and as what the assistant knows. Each comes into the repository as a
// commit of its own, beside whatever somebody works on there.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { BoardResponse, PlaybooksResponse } from '../api/support/types.ts';
import { waitFor } from './support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { Page } from './support/page.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

async function person(handle: string): Promise<{ workspace: Workspace; page: Page }> {
  await world.addUser(handle);
  const workspace = await newWorkspace(world, handle);
  await workspace.start();
  return { workspace, page: await Page.open(world, handle) };
}

const latest = async (workspace: Workspace) => (await workspace.sh('git log -1 --format=%s')).trim();
const changed = async (workspace: Workspace) => (await workspace.sh('git show --format= --name-only')).trim().split('\n');
const onBoard = async (page: Page, view = 'draft') => (await page.get<BoardResponse>(`/api/board?view=${view}`)).board.pinned.map((entry) => ('widget' in entry ? entry.widget : entry.folder));

describe('a tile of the library', () => {
  const PLAYBOOK = '# Clock\n\nThe tile shows the time. Say it when somebody asks for it.\n';
  const SCRIPT = '#!/bin/sh\necho hello\n';
  let alice: Awaited<ReturnType<typeof person>>;
  let bob: Awaited<ReturnType<typeof person>>;

  beforeEach(async () => {
    [alice, bob] = await Promise.all([person('alice'), person('bob')]);
  });

  /** A copy of a tile that Alice's builder prepared, once her page has it. */
  async function prepared(title: string, more = ''): Promise<any> {
    const manifest = { version: 1, title, description: 'What time it is', size: { w: 5, h: 2 }, refresh: { command: './refresh.sh', every: '1h' } };
    const files = { 'widget.json': JSON.stringify(manifest), 'index.html': `<!doctype html><p>${title}</p>`, 'refresh.sh': SCRIPT, 'example.json': '{"now":"12:00"}' };
    const write = Object.entries(files).map(([name, text]) => `cat > offers/clock/${name} <<'END'\n${text}\nEND`);
    await alice.workspace.sh(`mkdir -p widgets/clock offers/clock; echo '{"version":1,"title":"Clock"}' > widgets/clock/widget.json; echo '<p>' > widgets/clock/index.html\n${write.join('\n')}\n${more}\ngit add --all && git commit --quiet -m 'Prepare ${title}'`);
    return waitFor(async () => [await alice.page.get('/api/library/prepared/clock')].find((copy) => copy.title === title), 15_000);
  }

  /** Alice offers it on her page as it is shown there. */
  async function offer({ shown }: { shown: string }): Promise<{ id: string; version: number }> {
    const ask = (consent: string) => world.api('POST', '/api/library', { as: 'alice', body: { widget: 'clock', consent, shown } });
    const { version } = (await ask('none')).body.consent;
    const { status, body, text } = await ask(version);
    expect(status, text).toBe(201);
    return body.entry ?? body;
  }

  test('is prepared in one repository, taken into another, and brought up to date there', async () => {
    const copy = await prepared('Clock');
    expect([copy.files.map(({ path }: { path: string }) => path).sort(), copy.example, copy.problems]).toEqual([['example.json', 'index.html', 'refresh.sh', 'widget.json'], { now: '12:00' }, []]);
    const { id } = await offer(copy);

    // Somebody works in Bob's repository, on a tile of the same name.
    await bob.workspace.sh('mkdir -p widgets/clock; echo mine > widgets/clock/index.html');
    const taken = await bob.page.asks('POST', `/api/library/${id}/take`, { version: 1, place: true, script: 'seen' });
    expect(taken).toMatchObject({ type: 'library-take', ok: true, widget: 'clock-2' });
    expect([await latest(bob.workspace), await changed(bob.workspace)]).toEqual(['Add widgets/clock-2/ from the library', ['board.json', 'widgets/clock-2/index.html', 'widgets/clock-2/refresh.sh', 'widgets/clock-2/widget.json']]);
    expect(await onBoard(bob.page)).toContain('clock-2');
    expect(await bob.workspace.sh('cat widgets/clock/index.html; widgets/clock-2/refresh.sh; git status --porcelain')).toBe('mine\nhello\n?? widgets/clock/\n');

    await offer(await prepared('Better clock', `rm offers/clock/refresh.sh; printf '%s' '{"version":1,"title":"Better clock"}' > offers/clock/widget.json`));
    await bob.workspace.sh('echo "my own words" > widgets/clock-2/notes.txt');
    const update = await bob.page.get('/api/library/updates/clock-2');
    expect(update).toMatchObject({ from: 1, to: 2, edited: false });
    const yes = { hash: update.hash, base: update.base };
    // What somebody changed after the page showed it is not written over.
    await bob.workspace.sh('echo changed > widgets/clock-2/index.html');
    expect(await bob.page.asks('POST', '/api/library/updates/clock-2', yes)).toMatchObject({ type: 'library-update', ok: false });
    expect([await latest(bob.workspace), await bob.workspace.sh('cat widgets/clock-2/index.html')]).toEqual(['Save changes before update', 'changed\n']);
    const again = await bob.page.get('/api/library/updates/clock-2');
    expect(again.edited).toBe(true);
    expect(await bob.page.asks('POST', '/api/library/updates/clock-2', { hash: again.hash, base: again.base })).toMatchObject({ ok: true, widget: 'clock-2' });
    expect(await latest(bob.workspace)).toBe('Update widgets/clock-2/ from the library to version 2');
    expect(await bob.workspace.sh('ls widgets/clock-2; cat widgets/clock-2/notes.txt')).toBe('index.html\nnotes.txt\nwidget.json\nmy own words\n');
  });

  test('keeps what its person changed when it is brought up to date, and has the builder combine what both changed', async () => {
    const page = (top: string, bottom: string) => `<!doctype html>\n<h1>${top}</h1>\n<p>\n<p>\n<p>\n<footer>${bottom}</footer>\n`;
    const offers = async (title: string, html: string) => offer(await prepared(title, `cat > offers/clock/index.html <<'END'\n${html}END`));
    const { id } = await offers('Clock', page('Now', 'one'));
    expect(await bob.page.asks('POST', `/api/library/${id}/take`, { version: 1, place: true, script: 'seen' })).toMatchObject({ ok: true, widget: 'clock' });
    await bob.workspace.sh(`sed -i 's/Now/My time/' widgets/clock/index.html; sed -i 's/"title": *"Clock"/"title": "My clock"/' widgets/clock/widget.json; git commit --quiet --all -m Mine`);
    const files = () => bob.workspace.sh(`cat widgets/clock/index.html; grep -o '"title": *"[^"]*"' widgets/clock/widget.json`);

    // Each changed another place: the page shows both together, and the person takes that.
    await offers('Better clock', page('Now', 'two'));
    const shown = await bob.page.get('/api/library/updates/clock');
    expect(shown).toMatchObject({ to: 2, edited: true, merge: { byBuilder: false, both: [], tile: { changes: { page: true, scripts: [] } } } });
    const preview = await world.widget(shown.merge.tile.preview, { headers: { 'sec-fetch-dest': 'iframe' } });
    expect(await preview.text()).toContain(page('My time', 'two').slice(16));
    expect(await bob.page.asks('POST', '/api/library/updates/clock', { hash: shown.hash, base: shown.base, script: 'seen', merged: shown.merge.tile.hash })).toMatchObject({ ok: true, widget: 'clock' });
    expect(await files()).toBe(`${page('My time', 'two')}"title": "My clock"\n`);
    expect(await bob.workspace.sh('git log -3 --format=%s')).toBe('Keep what was changed in widgets/clock/ in version 2\nUpdate widgets/clock/ from the library to version 2\nMine\n');

    // Both changed the same line.
    await offers('Best clock', page('Now and here', 'three'));
    const open = await bob.page.get('/api/library/updates/clock');
    expect(open.merge).toEqual({ tile: null, byBuilder: false, both: ['index.html'], unknown: false, laidOut: false });
    const both = { hash: open.hash, base: open.base };
    expect((await world.api('POST', '/api/library/updates/clock/merge', { as: 'bob', body: both })).status).toBe(200);
    expect(await bob.workspace.sh('ls updates/clock; cat updates/clock/merged/index.html')).toMatch(/^merged\nnew\nopen\.md\ntaken\nupdate\.json\n[^]*My time[^]*Now and here[^]*three/);
    // As a builder does it.
    await bob.workspace.sh(`cat > updates/clock/merged/index.html <<'END'\n${page('My time and here', 'three')}END\nrm updates/clock/open.md; git add --all; git commit --quiet -m Combine`);
    const { merge } = await bob.page.get('/api/library/updates/clock');
    expect(merge).toMatchObject({ byBuilder: true, laidOut: true, tile: { changes: { page: true } } });
    expect(await bob.page.asks('POST', '/api/library/updates/clock', { ...both, script: 'seen', merged: merge.tile.hash })).toMatchObject({ ok: true });
    expect(await files()).toBe(`${page('My time and here', 'three')}"title": "My clock"\n`);
    expect(await bob.workspace.sh('ls updates 2> /dev/null || true; git status --porcelain')).toBe('');
  });

  test('is offered without what may not go along, and says what that is', async () => {
    const copy = await prepared('Clock', `echo no > offers/clock/notes.txt; ln -s /etc/passwd offers/clock/connect.sh; mkdir -p "offers/Not a tile"; echo no > "offers/Not a tile/index.html"`);
    expect(copy.files.map(({ path }: { path: string }) => path).sort()).toEqual(['example.json', 'index.html', 'refresh.sh', 'widget.json']);
    expect(copy.problems.map(({ file }: { file: string }) => file)).toEqual(expect.arrayContaining(['notes.txt', 'connect.sh']));
    expect(JSON.stringify(copy)).not.toContain('root:');
    await alice.workspace.sh('git rm --quiet -r offers/clock && git commit --quiet -m "Not any more"');
    await waitFor(async () => (await alice.page.get('/api/library/prepared/clock')).error?.code === 'not_prepared', 15_000);
  });

  test('has its instructions for the assistant switched off and on', async () => {
    await alice.workspace.sh(`mkdir -p widgets/clock playbooks; echo '{"version":1,"title":"Clock"}' > widgets/clock/widget.json; echo '<p>' > widgets/clock/index.html\ncat > playbooks/clock.md <<'END'\n${PLAYBOOK}END\ngit add --all && git commit --quiet -m Clock`);
    const playbook = () => alice.page.get<PlaybooksResponse>('/api/playbooks').then(({ playbooks }) => playbooks[0]);
    const { sha256 } = (await waitFor(async () => (await playbook()) ?? undefined, 15_000))!;
    expect((await playbook())!.text).toBe(PLAYBOOK);
    expect(await alice.page.asks('PUT', '/api/playbooks/clock', { on: false })).toMatchObject({ type: 'playbook-set', ok: true });
    expect([await latest(alice.workspace), await alice.workspace.sh('ls playbooks 2>/dev/null || true')]).toEqual(["Switch off the assistant's instructions for widgets/clock/", '']);
    expect(await alice.page.asks('PUT', '/api/playbooks/clock', { on: true, sha: sha256 })).toMatchObject({ ok: true });
    expect([await latest(alice.workspace), await alice.workspace.sh('cat playbooks/clock.md; git status --porcelain')]).toEqual(["Switch on the assistant's instructions for widgets/clock/", PLAYBOOK]);
  });
});

describe('a tile that the page makes', () => {
  test('of a script that somebody wrote is changed there again, and only as it was shown', async () => {
    const { workspace, page } = await person('alice');
    const script = { title: 'Größe der Dateien', language: 'shell', code: 'echo "12 files"\n', every: '1h', whileAsleep: false, secrets: [] };
    expect(await page.asks('POST', '/api/scripts', { script })).toMatchObject({ type: 'script-write', ok: true, widget: 'grosse-der-dateien' });
    expect(await latest(workspace)).toBe('Add widgets/grosse-der-dateien/, a script');
    expect(await onBoard(page)).toContain('grosse-der-dateien');
    expect(await workspace.sh('widgets/grosse-der-dateien/refresh.sh')).toContain('12 files');

    const shown = await page.get('/api/scripts/grosse-der-dateien');
    expect(shown).toEqual({ script, base: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const better = { ...script, title: 'Files', code: 'echo "13 files"\n' };
    expect(await page.asks('PUT', '/api/scripts/grosse-der-dateien', { script: better, base: shown.base })).toMatchObject({ ok: true, widget: 'grosse-der-dateien' });
    expect([await latest(workspace), (await page.get('/api/scripts/grosse-der-dateien')).script]).toEqual(['Change the script widgets/grosse-der-dateien/', better]);
    expect(await page.asks('PUT', '/api/scripts/grosse-der-dateien', { script, base: shown.base })).toMatchObject({ ok: false });

    await workspace.sh('echo "{}" > widgets/grosse-der-dateien/widget.json');
    expect((await page.get('/api/scripts/grosse-der-dateien')).error).toMatchObject({ code: 'refused' });
  });

  test('of what the assistant knows is there once', async () => {
    const { workspace, page } = await person('alice');
    expect(await page.asks('POST', '/api/notes/tile', {})).toMatchObject({ type: 'memory-tile', ok: true, widget: 'memory' });
    expect([await latest(workspace), await changed(workspace)]).toEqual(['Add widgets/memory/, what the assistant knows', ['board.json', 'widgets/memory/widget.json']]);
    expect((await page.get('/api/board')).widgets.memory.manifest.kind).toBe('memory');
    expect(await onBoard(page)).toContain('memory');
  });
});
