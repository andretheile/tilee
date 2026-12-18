// Switching a tile's instructions for the assistant off and on: the trigger `playbook-set`, in real
// temporary git repositories. Off removes playbooks/<widget>.md in one commit of its own, whatever the
// folder held there; on writes exactly the text the trigger carries, only when its form and its
// SHA-256 hold, into a tile's place where no other text of that name is; nothing else the folder
// holds goes into either commit. The end takes one through the runner and the mock hub.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { playbookSha } from '@tilee/rules/playbook';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { parsePlaybookSet, setPlaybook } from '../src/playbooks.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const TEXT = '# Notes\n\nThe tile lists notes. Answer with the newest first.\n';
const on = (text = TEXT) => ({ widget: 'notes', on: true as const, text, sha256: playbookSha(text) });

function setup(withPlaybook = true) {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  write(dir, 'board.json', JSON.stringify({ version: 1, title: 'Ann', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }] }));
  write(dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes' }));
  write(dir, 'widgets/notes/index.html', '<p>notes</p>');
  if (withPlaybook) write(dir, 'playbooks/notes.md', TEXT);
  const base = commitAll(dir, env, 'Initial board');
  return { dir, env, g: new Git(dir, env), base };
}

const read = (dir: string, rel: string) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : null);
const changed = (dir: string, env: NodeJS.ProcessEnv, commit: string) => git(dir, env, 'show', '--name-status', '--format=%s', commit).split('\n').filter(Boolean);

describe('the playbook-set trigger is checked whole', () => {
  it('needs a widget name and on; on needs a text of a playbook\'s form and its SHA-256', () => {
    expect(parsePlaybookSet({ widget: 'notes', on: false })).toEqual({ widget: 'notes', on: false });
    expect(parsePlaybookSet({ widget: 'notes', on: true, text: TEXT, sha256: playbookSha(TEXT) })).toEqual(on());
    expect(parsePlaybookSet({ widget: '../notes', on: false })).toEqual({ error: 'playbook-set needs "widget" to be a widget name' });
    expect(parsePlaybookSet({ widget: 'notes', on: 'yes' })).toEqual({ error: 'playbook-set needs "on" to be true or false' });
    expect(parsePlaybookSet({ widget: 'notes', on: true, text: TEXT })).toEqual({ error: 'playbook-set with "on": true needs "text" and its "sha256"' });
    expect(parsePlaybookSet({ widget: 'notes', on: true, text: TEXT, sha256: 'f'.repeat(64) })).toEqual({ error: 'playbook-set: "sha256" is not the SHA-256 of "text"' });
    const html = '# Notes\n\nSee <b>this</b>.\n';
    expect(parsePlaybookSet({ widget: 'notes', on: true, text: html, sha256: playbookSha(html) })).toMatchObject({ error: expect.stringContaining('the text is no playbook') });
  });
});

describe('switching off and on', () => {
  it('off removes the file in one commit of its own; on writes exactly the text again, in one commit', async () => {
    const { dir, env, g } = setup();
    // Something else the folder holds, not committed: it goes into neither commit.
    write(dir, 'widgets/notes/index.html', '<p>notes, edited</p>');
    const off = await setPlaybook(g, { widget: 'notes', on: false });
    expect(off).toMatchObject({ ok: true, commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(changed(dir, env, off.commit!)).toEqual(["Switch off the assistant's instructions for widgets/notes/", 'D\tplaybooks/notes.md']);
    expect(read(dir, 'playbooks/notes.md')).toBeNull();
    expect(read(dir, 'widgets/notes/index.html')).toBe('<p>notes, edited</p>');
    // Already off: nothing to do.
    expect(await setPlaybook(g, { widget: 'notes', on: false })).toEqual({ ok: true, message: '', commit: null });

    const back = await setPlaybook(g, on());
    expect(changed(dir, env, back.commit!)).toEqual(["Switch on the assistant's instructions for widgets/notes/", 'A\tplaybooks/notes.md']);
    expect(read(dir, 'playbooks/notes.md')).toBe(TEXT);
    expect(await setPlaybook(g, on())).toEqual({ ok: true, message: '', commit: null });
  });

  it('off takes whatever is there, also a text never committed; on refuses another text there, and a place with no tile', async () => {
    const { dir, env, g } = setup(false);
    write(dir, 'playbooks/notes.md', '# Notes\n\nA draft of the builder.\n');
    expect(await setPlaybook(g, { widget: 'notes', on: false })).toEqual({ ok: true, message: '', commit: null });
    expect(read(dir, 'playbooks/notes.md')).toBeNull();

    write(dir, 'playbooks/notes.md', '# Notes\n\nAnother text.\n');
    const head = git(dir, env, 'rev-parse', 'HEAD');
    expect(await setPlaybook(g, on())).toMatchObject({ ok: false, messageSaid: { code: 'playbook.changed', values: { name: 'notes' } } });
    expect(await setPlaybook(g, { ...on(), widget: 'garden' })).toMatchObject({ ok: false, messageSaid: { code: 'playbook.no_tile', values: { name: 'garden' } } });
    expect(git(dir, env, 'rev-parse', 'HEAD')).toBe(head);
    expect(read(dir, 'playbooks/notes.md')).toBe('# Notes\n\nAnother text.\n');

    // The same text, not committed: it is committed as it is.
    write(dir, 'playbooks/notes.md', TEXT);
    const same = await setPlaybook(g, on());
    expect(changed(dir, env, same.commit!)).toEqual(["Switch on the assistant's instructions for widgets/notes/", 'A\tplaybooks/notes.md']);
    expect(read(dir, 'playbooks/notes.md')).toBe(TEXT);
  });
});

describe('a switch through the runner and the hub', () => {
  it('commits, and the draft without the playbook goes up before the answer', async () => {
    const { dir, env } = setup();
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const log = memoryLogger();
    const runner = new Runner({ dir, git: new Git(dir, env), hub: new HubClient(hub.url, token), log, launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    await runner.start();
    cleanups.push(() => runner.stop());
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.snapshots.draft?.files['playbooks/notes.md'] === TEXT, 10_000, 'runner ready, the draft with the playbook');
    // The published snapshot never holds it.
    expect(Object.keys(user.snapshots.published?.files ?? {}).some((p) => p.startsWith('playbooks/'))).toBe(false);
    const outcome = await hub.sendTrigger('ann', { type: 'playbook-set', widget: 'notes', on: false } as never).outcome;
    expect(outcome).toMatchObject({ ok: true });
    expect(user.snapshots.draft?.files['playbooks/notes.md']).toBeUndefined();
    expect(git(dir, env, 'log', '-1', '--format=%s')).toBe("Switch off the assistant's instructions for widgets/notes/");
    expect(log.has('playbook.set')).toBe(true);
  });
});
