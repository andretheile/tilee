// bin/board on a board without accounts, in a folder on its person's own machine: what works there, and
// what it says of the rest.

import { beforeEach, expect, it } from 'vitest';
import { localBoard } from './support/at-work.ts';
import type { Repository } from './support/repository.ts';

let repository: Repository;
beforeEach(async () => {
  repository = await localBoard();
});

const LOCAL = 'This board is local';
const IN_RUN = { BOARD_RUN: 'run_1' };

it('has data, Today and the check', async () => {
  expect((await repository.run(['data', 'set', 'todo', '-'], { input: '{"items":[]}' })).status).toBe(0);
  expect(JSON.parse((await repository.run(['data', 'get', 'todo'])).stdout)).toEqual({ items: [] });
  const set = await repository.run(['now', 'set', 'todo', '--reason', 'Due', '--until', '+1h']);
  expect(set.status, set.stderr).toBe(0);
  expect((await repository.run(['now'])).stdout).toMatch(/todo\s+"Due"\s+until .*, set by the builder/);
  const said = await repository.run(['now', 'say', 'weather', '-'], { input: JSON.stringify([{ text: 'Rain from 15:00', until: new Date(Date.now() + 3600_000).toISOString() }]) });
  expect(said.stdout, said.stderr).toContain('"weather" says in Today');
  const widgets = (await repository.run(['widgets'])).stdout;
  expect(widgets).toContain('This board is local: nobody else sees its widgets.');
  expect(widgets).not.toContain('only you');
  expect((await repository.run(['check'])).stdout).toContain('No problems.');
});

it('has nobody else, no chat and no routines, and says so', async () => {
  // Where nothing is left undone that is no failure.
  const cases: [string[], number, string][] = [
    [['shares'], 0, 'sharing does not exist here'],
    [['shared'], 0, 'sharing does not exist here'],
    [['data', 'get', '@alex/shopping'], 1, LOCAL],
    [['routine', 'list'], 0, 'routines need a hosted board'],
    [['routine', 'add', '--title', 'X', '--every', '60', '--prompt', 'Do it'], 1, 'routines need a hosted board'],
    [['suggest-build', 'Add a clock'], 1, 'it has no chat'],
    [['suggest', 'Show me more'], 0, 'it has no chat to show buttons in'],
    [['tell', 'Hello'], 1, 'it has no channels'],
    [['arrange'], 0, 'it does not arrange itself'],
    [['data', 'undo', 'todo'], 1, 'it has no chat'],
    [['data', 'propose', 'todo', '-', '--base', 'none', '--from', 'x'], 1, 'it has no chat'],
    [['rule', 'list'], 0, 'rules of what must fit need a hosted board'],
    [['ask', 'list'], 0, 'it has nobody else to ask'],
  ];
  for (const [args, status, says] of cases) {
    const out = await repository.run(args, { input: '{}', env: IN_RUN });
    expect(out.status, `${args.join(' ')}: ${out.stderr}`).toBe(status);
    expect(out.stdout + out.stderr, args.join(' ')).toContain(LOCAL);
    expect(out.stdout + out.stderr, args.join(' ')).toContain(says);
  }
});
