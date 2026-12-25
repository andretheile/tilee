// A workspace that starts: what is in its repository then, and that it is there for the server until it stops.

import { afterEach, describe, expect, test } from 'vitest';
import { hubPerson, pair, take } from '../api/support/hub-board.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

const commits = async (workspace: Workspace) => (await workspace.sh('git log --format=%s')).trim().split('\n');

describe('a new workspace', () => {
  test('starts with a board and the tools for its agents, as a first commit', async () => {
    const world = await createWorld();
    await world.addUser('alice');
    const workspace = await newWorkspace(world, 'alice');
    await workspace.start();
    expect(await commits(workspace)).toEqual(['Initial board']);
    expect(await workspace.sh('git status --porcelain')).toBe('');
    expect(await workspace.sh('git log --format="%an <%ae>"')).toBe('Board workspace <workspace@board.invalid>\n');
    const files = (await workspace.sh('git ls-files')).split('\n');
    expect(files).toEqual(expect.arrayContaining(['AGENTS.md', 'board.json', 'theme.json', 'bin/board', 'manual/jobs.md', '.gitignore']));
    expect(files.filter((file) => file.startsWith('.board/') || file.startsWith('memory/'))).toEqual([]);
    expect(await workspace.sh('./bin/board --help')).toContain('bin/board');
    // Somebody who works in it can commit, and has a name for it.
    expect(await workspace.sh('git commit --quiet --allow-empty -m mine && git log -1 --format=%an')).toBe('Board workspace\n');
  });

  test('is there for the server until it stops, and starts again as it was', async () => {
    const world = await createWorld();
    await world.addUser('alice');
    const workspace = await newWorkspace(world, 'alice');
    await workspace.start();
    await workspace.sh('echo "my notes" > notes.md && git add notes.md && git commit --quiet -m "My notes"');
    expect(await workspace.stop()).toBe(0);
    await waitFor(async () => !(await world.online('alice')));
    await workspace.start();
    expect(await commits(workspace)).toEqual(['My notes', 'Initial board']);
    expect(await workspace.sh('git status --porcelain')).toBe('');
  });
});

describe('the way to the server', () => {
  test('is found again after the server was away', async () => {
    const world = await createWorld();
    await world.addUser('alice');
    const workspace = await newWorkspace(world, 'alice');
    await workspace.start();
    await world.restart();
    // The server knows of it before the runner's own word has come here.
    await waitFor(async () => workspace.logged('triggers.connected').length > 1 && world.online('alice'), 20_000);
    expect(workspace.logged('triggers.connected')).toHaveLength(2);
  });

  test('ends with the token, and begins with the new one', async () => {
    const world = await createWorld();
    await world.addUser('alice');
    const workspace = await newWorkspace(world, 'alice');
    await workspace.start();
    const token = await world.newToken('alice');
    await waitFor(() => workspace.logged('triggers.connect-failed').some((line) => line.includes('401')), 20_000);
    expect(await world.online('alice')).toBe(false);
    expect(await workspace.stop()).toBe(0);
    await workspace.start(token);
  });
});

describe('a board that lived on the server', () => {
  const server = () => createWorld({ env: { WORKSPACE_MODE: 'byo' } });

  /** Somebody whose board is on the server with a tile, and who connects a computer of their own now. */
  async function moves(world: World): Promise<Workspace> {
    await hubPerson(world, 'alice');
    await take(world, 'alice', 'st_todo');
    const workspace = await newWorkspace(world, 'alice');
    await workspace.start(await pair(world, 'alice'));
    return workspace;
  }

  test('is what the new workspace starts with', async () => {
    const world = await server();
    const workspace = await moves(world);
    expect(await commits(workspace)).toEqual(['Initial board']);
    const board = JSON.parse(await workspace.sh('git show HEAD:board.json'));
    const [tile] = (await workspace.sh('git ls-files widgets')).trim().split('\n').map((file) => file.split('/')[1]);
    expect(JSON.stringify(board)).toContain(`"${tile}"`);
    expect(JSON.parse(await workspace.sh('cat .board/handover.json'))).toEqual({ id: expect.stringMatching(/^[0-9a-f]{40}$/), commit: (await workspace.sh('git rev-parse HEAD')).trim() });
  });

  test('is taken by a workspace that has another, as a commit on top, and only once', async () => {
    const world = await server();
    await hubPerson(world, 'alice');
    await take(world, 'alice', 'st_todo');
    const workspace = await newWorkspace(world, 'alice');
    // It was somebody's before: with files, and changes that are not committed.
    await workspace.begin('bw_' + 'x'.repeat(43));
    await waitFor(() => workspace.logged('handover.fetch-failed').length > 0, 20_000);
    await workspace.sh('git init --quiet -b main && echo "{}" > board.json && echo mine > notes.md && git add . && git -c user.name=A -c user.email=a@example.org commit --quiet -m before && echo more >> notes.md');
    expect(await workspace.stop()).toBe(0);

    await workspace.start(await pair(world, 'alice'));
    const [latest, ...before] = await commits(workspace);
    expect([latest, before.at(-1)]).toEqual(['The board as it was on the hub', 'before']);
    expect(await workspace.sh('git diff --name-only; cat notes.md')).toBe('notes.md\nmine\nmore\n');
    expect(await workspace.sh('git show HEAD:board.json')).toContain('"version"');
    const count = before.length + 1;
    await workspace.stop();
    await workspace.start();
    expect(await commits(workspace)).toHaveLength(count);
  });
});
