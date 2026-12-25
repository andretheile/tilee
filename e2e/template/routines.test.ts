// bin/board routine: what an agent adds and changes waits for Ann's yes on her page.

import { beforeEach, describe, expect, it } from 'vitest';
import type { Routine, RoutinesResponse } from '../api/support/types.ts';
import { Sharing } from '../api/support/shares.ts';
import { AtWork } from './support/at-work.ts';
import { Repository } from './support/repository.ts';

let ann: AtWork;

beforeEach(async () => {
  const repository = Repository.withTiles();
  repository.tile('agenda');
  ann = await AtWork.with(repository);
});

const routines = async (): Promise<Routine[]> => (await ann.page<RoutinesResponse>('GET', '/api/routines')).routines;
const listed = async () => (await ann.board(['routine', 'list'])).stdout;
/** She allows it on her page, or changes it there. */
const patch = (id: string, change: Record<string, unknown>) => ann.page('PATCH', `/api/routines/${id}`, change);

async function add(title: string, ...more: string[]): Promise<{ stdout: string; routine: Routine }> {
  const { status, stdout, stderr } = await ann.board(['routine', 'add', '--title', title, ...(more.includes('--prompt') ? [] : ['--prompt', 'Do it.']), ...more]);
  expect(status, stderr).toBe(0);
  return { stdout, routine: (await routines()).find((one) => one.title === title)! };
}

describe('a routine', () => {
  it('is added as a proposal, listed with what it waits for, and runs once she has allowed it', async () => {
    expect(await listed()).toContain('There are no routines yet.');
    const morning = await add('Morning', '--daily', '07:00', '--days', 'fri,mon,tue,wed,thu', '--prompt', "Look at today's calendar and put what matters into Now.");
    expect(morning.stdout).toMatch(/^Added routine r_\S+ "Morning": daily at 07:00 on mon,tue,wed,thu,fri\.$/m);
    expect(morning.stdout).toContain('It is a proposal');
    expect(morning.stdout).toContain('Quiet:');
    expect(morning.routine).toMatchObject({ schedule: { kind: 'daily', times: ['07:00'], days: ['mon', 'tue', 'wed', 'thu', 'fri'] }, quiet: true, enabled: true, nextRun: null, prompt: "Look at today's calendar and put what matters into Now." });
    const { status } = await ann.board(['routine', 'add', '--title', 'Parcel', '--every', '60', '--prompt', '-', '--not-quiet'], 'Check the parcel.\n');
    expect(status).toBe(0);
    const parcel = (await routines()).find(({ title }) => title === 'Parcel')!;
    expect(parcel).toMatchObject({ schedule: { kind: 'every', minutes: 60 }, quiet: false, prompt: 'Check the parcel.' });

    const list = await listed();
    expect(list).toContain('Routines (0 of 48 routine runs today; times in UTC):');
    expect(list).toContain(`${morning.routine.id}  "Morning"  daily at 07:00 on mon,tue,wed,thu,fri  WAITING for the user to allow it, enabled, quiet`);
    expect(list).toContain(`${parcel.id}  "Parcel"  every 60 min  WAITING for the user to allow it, enabled, always answers`);
    expect(list).toContain('next once the user allows it; never run');
    expect(list).toContain('2 routines wait for the user');
    await patch(morning.routine.id, { approved: true });
    expect(await listed()).toContain(`${morning.routine.id}  "Morning"  daily at 07:00 on mon,tue,wed,thu,fri  enabled, quiet`);
    expect((await routines()).find(({ title }) => title === 'Morning')!.nextRun).not.toBeNull();
  });

  it('runs several times a day, each once and in order', async () => {
    const { stdout, routine } = await add('Today', '--daily', '19:00,07:00, 15:00,11:00,07:00');
    expect(stdout).toMatch(/^Added routine r_\S+ "Today": daily at 07:00, 11:00, 15:00 and 19:00\.$/m);
    expect(routine.schedule).toEqual({ kind: 'daily', times: ['07:00', '11:00', '15:00', '19:00'] });
  });

  it('is switched off and on and removed, also by a run', async () => {
    const { routine } = await add('Morning', '--daily', '07:00');
    await patch(routine.id, { approved: true });
    expect((await ann.board(['routine', 'disable', routine.id])).stdout).toContain(`Routine ${routine.id} is disabled.`);
    expect(await routines()).toMatchObject([{ enabled: false, nextRun: null }]);
    expect((await ann.board(['routine', 'enable', routine.id])).stdout).toContain(`Routine ${routine.id} is enabled.`);
    expect(await routines()).toMatchObject([{ enabled: true }]);
    const unknown = await ann.board(['routine', 'remove', 'r_nothere']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('There is no routine "r_nothere"');
    expect((await (await ann.chat()).board(['routine', 'remove', routine.id])).stdout).toContain(`Removed routine ${routine.id}.`);
    expect(await routines()).toEqual([]);
  });

  it('is not allowed by switching it on', async () => {
    const { routine } = await add('Morning', '--daily', '07:00');
    expect((await ann.board(['routine', 'disable', routine.id])).status).toBe(0);
    const enable = await ann.board(['routine', 'enable', routine.id]);
    expect(enable.status).toBe(1);
    expect(enable.stderr).toContain(`Routine ${routine.id} waits for the user to allow it in the routines panel on the board page`);
    expect(enable.stderr).not.toContain('[approval_needs_user]');
    expect(await routines()).toMatchObject([{ enabled: false, approved: false }]);
  });

  it('is added by the builder and by the assistant alike', async () => {
    for (const [title, run] of [['Agenda (builder)', await ann.builder()], ['Agenda (assistant)', await ann.chat()]] as const) {
      const out = await run.board(['routine', 'add', '--title', title, '--every', '60', '--prompt', 'Read today\'s events from the calendar connector and store { "events": [{ "time", "title" }] } with bin/board data set todo -']);
      expect(out.status, out.stderr).toBe(0);
    }
    expect((await routines()).map(({ title }) => title)).toEqual(['Agenda (builder)', 'Agenda (assistant)']);
  });

  it('is refused with a wrong schedule before the server is asked', async () => {
    const add = ['routine', 'add', '--title', 'X', '--prompt', 'Do it'];
    const cases: [string[], string][] = [
      [add, 'needs either --daily HH:MM[,HH:MM...] or --every <minutes>'],
      [[...add, '--daily', '07:00', '--every', '60'], 'needs either --daily HH:MM[,HH:MM...] or --every <minutes>'],
      [[...add, '--every', '10'], 'at least 15'],
      [[...add, '--daily', '7:00'], '--daily needs times as HH:MM'],
      [[...add, '--daily', '07:00,19:60'], 'Got "19:60"'],
      [[...add, '--daily', '07:00,'], 'Got ""'],
      [[...add, '--daily', Array.from({ length: 13 }, (_, i) => `${String(i + 6).padStart(2, '0')}:00`).join(',')], 'has 13 times; at most 12'],
      [[...add, '--daily', '07:00', '--days', 'mon,someday'], 'not "someday"'],
      [[...add, '--every', '60', '--days', 'mon'], '--days goes with --daily'],
      [['routine', 'add', '--daily', '07:00', '--prompt', 'x'], 'routine add needs --title'],
      [['routine', 'add', '--title', 'x'.repeat(61), '--daily', '07:00', '--prompt', 'x'], 'at most 60'],
    ];
    for (const [args, message] of cases) {
      const out = await ann.board(args);
      expect(out.status, args.join(' ')).toBe(2);
      expect(out.stderr, args.join(' ')).toContain(message);
    }
    expect(await routines()).toEqual([]);
  });
});

describe('a routine for a tile', () => {
  it('keeps it current, and writes one that others see once she has agreed', async () => {
    const sharing = new Sharing(ann.world);
    await sharing.share('ann', { lists: [await sharing.list('ann', 'Family')] }, 'agenda');
    const { stdout, routine } = await add('Agenda', '--every', '60', '--widget', 'agenda', '--wants-write', 'agenda');
    expect(stdout).toContain('keeps "agenda" current');
    expect(stdout).toContain('asks to write "agenda": waiting for the user to agree on the board page');
    expect(routine).toMatchObject({ widget: 'agenda', writes: [], wantsWrites: ['agenda'], orphaned: false });
    const waiting = await listed();
    expect(waiting).toContain('      keeps "agenda" current');
    expect(waiting).toContain('      asks to write "agenda": waiting for the user');

    await patch(routine.id, { approved: true, writes: ['agenda'] });
    const agreed = await listed();
    expect(agreed).toContain('may write the shared widget "agenda" (the user agreed)');
    expect(agreed).not.toMatch(/waiting for the user|WAITING/);
    const run = await ann.routine(routine.id);
    expect((await run.board(['data', 'set', 'agenda', '-'], '{"events":[]}')).status).toBe(0);
  });

  it('is told that others see the tile when it does not ask to write it, and is the tile\'s only one', async () => {
    await new Sharing(ann.world).share('ann', { everyone: 'view' }, 'agenda');
    const { stdout } = await add('Agenda', '--every', '60', '--widget', 'agenda');
    expect(stdout).toContain('"agenda" is shared (shared: all users), so the routine\'s runs cannot write its data. Add it again with --wants-write agenda');
    const second = await ann.board(['routine', 'add', '--title', 'Again', '--every', '60', '--widget', 'agenda', '--prompt', 'x']);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain('[widget_has_routine]');
    expect(second.stderr).toContain('A widget has at most one routine of its own');
  });

  it('names tiles of this board alone; several that it would write stand together or one by one', async () => {
    const cases: [string[], number, string][] = [
      [['--widget', 'nothere'], 1, 'There is no widget "nothere" in this workspace'],
      [['--widget', '@alex/shopping'], 2, 'takes a widget of this board, not someone else\'s'],
      [['--wants-write', 'Todo'], 2, 'is not a valid widget name'],
      [['--wants-write', ','], 2, '--wants-write needs a widget name'],
    ];
    for (const [more, status, message] of cases) {
      const out = await ann.board(['routine', 'add', '--title', 'X', '--every', '60', '--prompt', 'x', ...more]);
      expect(out.status, more.join(' ')).toBe(status);
      expect(out.stderr, more.join(' ')).toContain(message);
    }
    expect((await add('Many', '--every', '60', '--wants-write', 'todo,weather', '--wants-write', 'todo')).routine).toMatchObject({ widget: null, wantsWrites: ['todo', 'weather'] });
  });

  it('is listed without its tile once that is gone', async () => {
    await add('Agenda', '--every', '60', '--widget', 'agenda');
    ann.repository.remove('widgets/agenda');
    await ann.uploads();
    expect(await listed()).toContain('keeps "agenda" current; ORPHANED');
  });
});

it('the routine that goes through her notes is named so, with its day of the month', async () => {
  const { routine } = await add('Tidy notes', '--every', '60');
  await patch(routine.id, { approved: true, schedule: { kind: 'monthly', day: 22, time: '10:00' }, tidies: true });
  const list = await listed();
  expect(list).toContain('"Tidy notes"  on day 22 of every month at 10:00');
  expect(list).toContain('goes through the notes (the user chose it)');
});

describe('a change of a routine', () => {
  it('waits for her yes, while the routine goes on as it is', async () => {
    const { routine } = await add('Morning', '--daily', '07:00');
    await patch(routine.id, { approved: true });
    const run = await ann.chat();
    const { stdout } = await run.board(['routine', 'change', routine.id, '--daily', '06:30', '--days', 'fri,mon', '--prompt', 'Look at the week.']);
    expect(stdout).toContain(`Proposed for routine ${routine.id} "Morning": daily at 06:30 on mon,fri, another prompt.`);
    expect(stdout).toContain('it goes on as it is until the user says yes');
    expect(await listed()).toContain('a change waits for the user to say yes on the board page: daily at 06:30 on mon,fri, another prompt');
    expect((await routines())[0]).toMatchObject({ prompt: 'Do it.', schedule: { kind: 'daily', times: ['07:00'] }, approved: true, change: { run: run.id } });
  });

  it('is made at once where nobody has allowed the routine yet', async () => {
    const { routine } = await add('Morning', '--daily', '07:00');
    const { stdout } = await (await ann.chat()).board(['routine', 'change', routine.id, '--title', 'Evening', '--not-quiet']);
    expect(stdout).toContain(`Routine ${routine.id} "Evening" is changed: daily at 07:00.`);
    expect(stdout).toContain('It is a proposal');
    expect((await routines())[0]).toMatchObject({ title: 'Evening', quiet: false });
  });

  it('names what is wrong with it, and is not for a run of a routine', async () => {
    const run = await ann.chat();
    for (const args of [[], ['r_1'], ['r_1', '--days', 'mon'], ['r_1', '--every', '5'], ['r_1', '--daily', '7'], ['r_1', '--daily', '07:00', '--every', '60'], ['../me', '--title', 'x']]) {
      expect((await run.board(['routine', 'change', ...args])).status, args.join(' ')).toBe(2);
    }
    await run.end();
    const own = await ann.routine();
    const [{ id }] = (await routines()) as [Routine];
    expect((await own.board(['routine', 'change', id, '--title', 'x'])).stderr).toContain("a routine's own run does not");
  });
});
