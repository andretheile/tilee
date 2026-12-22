// workspace-template/bin/board: check of the extended theme, and routines that keep a widget
// current and ask to write a shared one, against the mock hub; and the mock hub's side of a routine
// that writes a shared widget.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MANY_PROCESSES_MS, TEMPLATE_DIR, cleanupTmp, runBoard, templateWithTiles, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

let hub: MockHub;
let token: string;
let dir: string;

beforeAll(async () => {
  hub = new MockHub({ routineTickMs: 0 });
  await hub.listen();
  token = hub.issueToken('ann');
  dir = tmpDir('cli-theme-routines-');
  templateWithTiles(dir);
  write(dir, 'widgets/agenda/widget.json', JSON.stringify({ version: 1, title: 'Agenda' }));
  write(dir, 'widgets/agenda/index.html', '<p>agenda</p>');
  const files: Record<string, string> = { 'board.json': fs.readFileSync(path.join(dir, 'board.json'), 'utf8') };
  for (const w of ['todo', 'weather', 'welcome', 'agenda']) files[`widgets/${w}/widget.json`] = JSON.stringify({ title: w });
  hub.user('ann').snapshots.draft = { commit: '', files, at: new Date().toISOString() };
});
afterAll(async () => {
  await hub.close();
  cleanupTmp();
});

const user = () => hub.user('ann');
const board = (args: string[], env: NodeJS.ProcessEnv = { BOARD_TOKEN: token }) => runBoard(dir, args, { BOARD_HUB_URL: hub.url, ...env });
const session = () => hub.createSession('ann');
const patch = async (id: string, body: unknown, cookie = session()) =>
  fetch(`${hub.url}/api/routines/${id}`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('bin/board check and the extended theme', () => {
  const check = async (theme: unknown) => {
    const ws = tmpDir('theme-');
    fs.cpSync(TEMPLATE_DIR, ws, { recursive: true });
    write(ws, 'theme.json', JSON.stringify(theme));
    // Without a hub, the file checks are what check reports.
    const out = await runBoard(ws, ['check'], { BOARD_HUB_URL: 'http://127.0.0.1:9' });
    return out.stdout.split('\n').filter((l) => l.includes('theme.json'));
  };

  it('accepts every field of the extended theme', async () => {
    expect(await check({ version: 1, mode: 'dark', style: 'neon', accent: '#ff3d81', radius: 20, font: 'rounded', fontSize: 'xlarge', density: 'compact', background: { kind: 'gradient', preset: 'aurora', dim: 0.2, blur: 0 }, tileOpacity: 0.6 })).toEqual([]);
    expect(await check({ background: { kind: 'image', dim: 0.7, blur: 24 }, style: 'contrast', fontSize: 'small' })).toEqual([]);
    expect(await check({ background: { kind: 'none' } })).toEqual([]);
    expect(await check({ version: 1 })).toEqual([]);
    // The Atelier look: the style, a colour plate, its font and its gradients.
    expect(await check({ version: 1, style: 'atelier', palette: 'sage', font: 'atelier', background: { kind: 'gradient', preset: 'travertine' } })).toEqual([]);
    for (const palette of ['travertine', 'alabaster', 'linen', 'sage', 'slate', 'clay']) expect(await check({ style: 'clean', palette })).toEqual([]);
    // A look adjusted: one of its variants, Today on a card, the chat floating. Without a style it is the standard look's.
    expect(await check({ version: 1, style: 'day', variant: 'paper', today: 'card', chat: 'float' })).toEqual([]);
    expect(await check({ version: 1, variant: 'neon', today: 'headline', chat: 'bar' })).toEqual([]);
    expect(await check({ version: 1, style: 'terminal', variant: 'amber' })).toEqual([]);
    for (const pattern of ['arches', 'leaves', 'diamonds', 'checks', 'none']) expect(await check({ style: 'glaze', pattern })).toEqual([]);
    // A style this workspace does not know yet may have variants it does not know.
    expect((await check({ version: 1, style: 'glitter', variant: 'gold' })).join()).not.toContain('variant');
  });

  it('reports wrong values as errors and fields that do nothing as warnings', { timeout: MANY_PROCESSES_MS }, async () => {
    const cases: Array<[unknown, string]> = [
      // A name the board may know before this workspace does is no mistake; what can be no name is.
      [{ style: 'glitter' }, 'warning  theme.json  "style" is "glitter", which this workspace does not know yet. A style chosen on the board page is right as it stands: leave it.'],
      [{ style: '#c44628' }, 'error    theme.json  "style" must be one of "day", "glaze", "leaf", "lines", "terminal", "calm", "atelier", "clean", "paper", "contrast", "soft", "neon"'],
      // A variant is one of its own look's.
      [{ style: 'lines', variant: 'paper' }, 'error    theme.json  "variant" of the style "lines" must be one of "mint", "butter", "sky", "stone"'],
      [{ style: 'glaze', variant: 'paper' }, 'error    theme.json  "variant" does not go with the style "glaze", which has none'],
      [{ variant: 'constructor' }, '"variant" of the style "day" must be one of "calm", "atelier", "clean", "paper", "soft", "neon"'],
      [{ today: 'left' }, '"today" must be one of "headline", "card"'],
      [{ chat: true }, '"chat" must be one of "bar", "float"'],
      [{ style: 'glaze', pattern: 'stripes' }, 'error    theme.json  "pattern" must be one of "arches", "leaves", "diamonds", "checks", "none"'],
      // A colour plate is a name of the list, never a colour.
      [{ palette: 'marble' }, 'error    theme.json  "palette" must be one of "travertine", "alabaster", "linen", "sage", "slate", "clay"'],
      [{ palette: '#ff0000' }, '"palette" must be one of "travertine", "alabaster", "linen", "sage", "slate", "clay"'],
      [{ palette: 'constructor' }, '"palette" must be one of "travertine", "alabaster", "linen", "sage", "slate", "clay"'],
      [{ font: 'comic' }, '"font" must be one of "atelier", "system", "serif", "mono", "rounded"'],
      [{ fontSize: 'huge' }, '"fontSize" must be one of "small", "medium", "large", "xlarge"'],
      [{ tileOpacity: 0.5 }, '"tileOpacity" must be a number from 0.6 to 1'],
      [{ background: 'aurora' }, '"background" must be { "kind": "none" }'],
      [{ background: { kind: 'gradient' } }, '"background.preset" must be one of "travertine", "terracotta", "moss", "mist", "ember", "meadow", "dusk", "aurora"'],
      [{ background: { kind: 'gradient', preset: 'aurora', dim: 0.8 } }, '"background.dim" must be a number from 0 to 0.7'],
      [{ background: { kind: 'image', blur: 30 } }, '"background.blur" must be a number from 0 to 24'],
      [{ background: { kind: 'none', dim: 0.3 } }, 'warning  theme.json  "background.dim" does not apply to a background of kind "none"'],
      [{ background: { kind: 'image', preset: 'aurora' } }, '"background.preset" does not apply to a background of kind "image"'],
      [{ sparkle: true }, 'warning  theme.json  "sparkle" is not a theme field and is ignored'],
    ];
    for (const [theme, message] of cases) {
      const lines = await check(theme);
      expect(lines.join('\n'), JSON.stringify(theme)).toContain(message);
    }
  });
});

describe('bin/board routine --widget and --wants-write', () => {
  beforeEach(() => {
    user().routines = [];
    user().shares = {};
  });

  it('adds a routine that keeps a widget current and asks to write a shared one; list says whether the user has agreed', async () => {
    user().shares = { agenda: { lists: ['Family'], instance: false, public: false } };
    const add = await board(['routine', 'add', '--title', 'Agenda', '--every', '60', '--widget', 'agenda', '--wants-write', 'agenda', '--prompt', 'Read the calendar; bin/board data set agenda -']);
    expect(add.status, add.stderr).toBe(0);
    expect(add.stdout).toContain('keeps "agenda" current');
    expect(add.stdout).toContain('asks to write "agenda": waiting for the user to agree on the board page');
    const r = user().routines[0]!;
    expect(r).toMatchObject({ widget: 'agenda', writes: [], wantsWrites: ['agenda'], orphaned: false });

    let list = await board(['routine', 'list']);
    expect(list.stdout).toContain(`${r.id}  "Agenda"  every 60 min  WAITING for the user to allow it, enabled, quiet`);
    expect(list.stdout).toContain('      keeps "agenda" current');
    expect(list.stdout).toContain('      asks to write "agenda": waiting for the user');

    // The user allows it and agrees on the page.
    expect((await patch(r.id, { approved: true, writes: ['agenda'] })).status).toBe(200);
    expect(user().routines[0]).toMatchObject({ writes: ['agenda'], wantsWrites: [] });
    list = await board(['routine', 'list']);
    expect(list.stdout).toContain('may write the shared widget "agenda" (the user agreed)');
    expect(list.stdout).toContain(`${r.id}  "Agenda"  every 60 min  enabled, quiet`);
    expect(list.stdout).not.toMatch(/waiting for the user|WAITING/);
  });

  it('says when --widget names a shared widget without --wants-write, and refuses what cannot be', async () => {
    user().shares = { agenda: { lists: [], instance: true, public: false } };
    const add = await board(['routine', 'add', '--title', 'Agenda', '--every', '60', '--widget', 'agenda', '--prompt', 'x']);
    expect(add.status, add.stderr).toBe(0);
    expect(add.stdout).toContain('"agenda" is shared (shared: all users), so the routine\'s runs cannot write its data. Add it again with --wants-write agenda');
    const second = await board(['routine', 'add', '--title', 'Again', '--every', '60', '--widget', 'agenda', '--prompt', 'x']);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain('[widget_has_routine]');
    expect(second.stderr).toContain('A widget has at most one routine of its own');
    const cases: Array<[string[], number, string]> = [
      [['--widget', 'nothere'], 1, 'There is no widget "nothere" in this workspace'],
      [['--widget', '@alex/shopping'], 2, 'takes a widget of this board, not someone else\'s'],
      [['--wants-write', 'Todo'], 2, 'is not a valid widget name'],
      [['--wants-write', ','], 2, '--wants-write needs a widget name'],
    ];
    for (const [extra, code, message] of cases) {
      const out = await board(['routine', 'add', '--title', 'X', '--every', '60', '--prompt', 'x', ...extra]);
      expect(out.status, extra.join(' ')).toBe(code);
      expect(out.stderr, extra.join(' ')).toContain(message);
    }
    // Several at once, repeated or comma-separated.
    const many = await board(['routine', 'add', '--title', 'Many', '--every', '60', '--prompt', 'x', '--wants-write', 'todo,weather', '--wants-write', 'todo']);
    expect(many.status, many.stderr).toBe(0);
    expect(user().routines.at(-1)).toMatchObject({ widget: null, wantsWrites: ['todo', 'weather'] });
  });

  it('names the routine that goes through the notes, and its day of the month', async () => {
    const add = await board(['routine', 'add', '--title', 'Tidy notes', '--every', '60', '--prompt', 'x']);
    expect(add.status, add.stderr).toBe(0);
    // As the person makes it, on the page.
    Object.assign(user().routines[0]!, { schedule: { kind: 'monthly', day: 22, time: '10:00' }, tidies: true });
    const list = (await board(['routine', 'list'])).stdout;
    expect(list).toContain('"Tidy notes"  on day 22 of every month at 10:00');
    expect(list).toContain('goes through the notes (the user chose it)');
  });

  it('shows an orphaned routine', async () => {
    const add = await board(['routine', 'add', '--title', 'Agenda', '--every', '60', '--widget', 'agenda', '--prompt', 'x']);
    expect(add.status, add.stderr).toBe(0);
    const draft = user().snapshots.draft!;
    const files = { ...draft.files };
    delete files['widgets/agenda/widget.json'];
    const put = await fetch(`${hub.url}/api/workspace/snapshot/draft`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ commit: '', files }) });
    expect(put.status).toBe(200);
    expect(user().routines[0]).toMatchObject({ orphaned: true, enabled: false, nextRun: null });
    expect((await board(['routine', 'list'])).stdout).toContain('keeps "agenda" current; ORPHANED');
    user().snapshots.draft = draft;
  });
});

describe('the mock hub: a routine that writes a shared widget', () => {
  beforeEach(() => {
    user().routines = [];
    user().shares = {};
  });

  it('only a session lets a routine write a shared widget; the assistant in a chat needs no such word', async () => {
    user().shares = { agenda: { lists: ['Family'], instance: false, public: false } };
    const asToken = (method: string, route: string, body: unknown, bearer = token) =>
      fetch(hub.url + route, { method, headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const created = await asToken('POST', '/api/routines', { title: 'Agenda', prompt: 'x', schedule: { kind: 'every', minutes: 60 }, widget: 'agenda', writes: ['agenda'] });
    expect(created.status).toBe(403);
    expect(((await created.json()) as { error: { code: string } }).error.code).toBe('writes_need_user');
    const ok = await asToken('POST', '/api/routines', { title: 'Agenda', prompt: 'x', schedule: { kind: 'every', minutes: 60 }, widget: 'agenda', wantsWrites: ['agenda'] });
    expect(ok.status).toBe(201);
    const routine = (await ok.json()) as { id: string };

    const runOf = (routineId?: string) => hub.issueRunToken('ann', routineId ? 'routine' : 'chat', routineId);
    const writeAs = (bearer: string) => asToken('PUT', '/api/data/agenda', { events: [] }, bearer);
    const before = runOf(routine.id);
    expect((await writeAs(before.token)).status).toBe(403); // asked, not agreed
    hub.endTestRun('ann', before.run);

    expect((await patch(routine.id, { writes: ['agenda'] })).status).toBe(200);
    const mine = runOf(routine.id);
    expect((await writeAs(mine.token)).status).toBe(200);
    hub.endTestRun('ann', mine.run);
    const chat = runOf();
    expect((await writeAs(chat.token)).status).toBe(200); // a chat run of the assistant may, as the user may
    hub.endTestRun('ann', chat.run);

    // The board names the widget's routine.
    const b = await fetch(`${hub.url}/api/board`, { headers: { cookie: session() } }).then((r) => r.json() as Promise<{ widgets: Record<string, { routine?: unknown }> }>);
    expect(b.widgets.agenda!.routine).toMatchObject({ id: routine.id, title: 'Agenda', enabled: true, lastRun: null });
    // A session declines a request by replacing the list.
    const asked = await asToken('PATCH', `/api/routines/${routine.id}`, { wantsWrites: ['todo'] });
    expect(asked.status).toBe(200);
    expect(user().routines[0]!.wantsWrites).toEqual(['todo']);
    expect((await patch(routine.id, { wantsWrites: [] })).status).toBe(200);
    expect(user().routines[0]).toMatchObject({ writes: ['agenda'], wantsWrites: [] });
  });
});
