// The rules of a board's files are one text, which the hub and the runner both use; this holds the
// two together.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as hubRules from '../src/shared/board-rules.ts';
import { WIDGET_NAME_PATTERN, GRID_COLUMNS } from '../src/shared/types.ts';
import * as runnerRules from '../../runner/src/board-rules.ts';
import { formatJson as runnerFormat, mergePinned as runnerMerge } from '../../runner/src/board-edit.ts';
import { withTile as runnerWithTile } from '../../runner/src/restore.ts';
import { candidate as runnerCandidate, entryShapeProblem as runnerShape, parseTake } from '../../runner/src/take.ts';
import { WIDGET_NAME } from '../../runner/src/limits.ts';

const HUB_FILE = path.join(import.meta.dirname, '..', 'src', 'shared', 'board-rules.ts');
const RUNNER_FILE = path.join(import.meta.dirname, '..', '..', 'runner', 'src', 'board-rules.ts');

describe('one text in two places', () => {
  it('hub/src/shared/board-rules.ts and runner/src/board-rules.ts are the same, byte for byte', () => {
    expect(fs.readFileSync(RUNNER_FILE, 'utf8')).toBe(fs.readFileSync(HUB_FILE, 'utf8'));
    // It imports nothing, so that the runner's image, built from runner/ alone, has all of it.
    expect(fs.readFileSync(HUB_FILE, 'utf8')).not.toMatch(/^import /m);
  });

  it('the runner uses it where it applied its own copies before', () => {
    expect(runnerFormat).toBe(runnerRules.formatJson);
    expect(runnerMerge).toBe(runnerRules.mergePinned);
    expect(runnerWithTile).toBe(runnerRules.withTile);
    expect(runnerCandidate).toBe(runnerRules.candidate);
    expect(runnerShape).toBe(runnerRules.entryShapeProblem);
  });

  it('its widget names and grid columns are the shared types\' on both sides', () => {
    expect(hubRules.RULES_WIDGET_NAME.source).toBe(WIDGET_NAME_PATTERN.source);
    expect(hubRules.RULES_WIDGET_NAME.source).toBe(WIDGET_NAME.source);
    expect(hubRules.RULES_GRID_COLUMNS).toBe(GRID_COLUMNS);
  });
});

describe('what a take may bring: the hub and the runner judge alike', () => {
  const html = { path: 'index.html', content: '<p>x</p>' };
  const manifest = (m: Record<string, unknown>) => ({ path: 'widget.json', content: JSON.stringify({ version: 1, title: 'X', ...m }) });
  const cases: Array<{ name: string; files: { path: string; content: string }[]; ok: boolean }> = [
    { name: 'a page and a manifest', files: [html, manifest({})], ok: true },
    { name: 'a refresh script it names', files: [html, manifest({ refresh: { command: './refresh.mjs', every: '1h' } }), { path: 'refresh.mjs', content: 'x' }], ok: true },
    { name: 'queries', files: [html, manifest({ queries: { a: { sql: 'select 1' } } })], ok: false },
    { name: 'jobs', files: [html, manifest({ jobs: { a: { command: './x' } } })], ok: false },
    { name: 'an embed', files: [html, manifest({ kind: 'embed', embed: { url: 'https://example.org' } })], ok: false },
    { name: 'a site', files: [html, manifest({ kind: 'site', site: 'x' })], ok: false },
    // A tile around a project is an entry only when the caller vouches for its project, below.
    { name: 'a project', files: [html, manifest({ project: 'coach' })], ok: false },
    { name: 'a script it does not name', files: [html, manifest({}), { path: 'refresh.mjs', content: 'x' }], ok: false },
    { name: 'a script it names but does not bring', files: [html, manifest({ refresh: { command: './refresh.mjs' } })], ok: false },
    { name: 'a page too large', files: [{ path: 'index.html', content: 'x'.repeat(256 * 1024 + 1) }, manifest({})], ok: false },
    { name: 'all too large together', files: [{ path: 'index.html', content: 'x'.repeat(200 * 1024) }, manifest({ refresh: { command: './refresh.mjs' } }), { path: 'refresh.mjs', content: 'y'.repeat(200 * 1024) }, { path: 'connect.mjs', content: 'z'.repeat(200 * 1024) }], ok: false },
    { name: 'a path that is no file of a widget', files: [html, manifest({}), { path: '../x', content: 'x' }], ok: false },
    { name: 'no manifest', files: [html], ok: false },
    { name: 'a manifest that is no JSON', files: [html, { path: 'widget.json', content: '{' }], ok: false },
  ];
  for (const c of cases) {
    it(`${c.name}: ${c.ok ? 'taken' : 'refused'} by both`, () => {
      expect(hubRules.takeFilesProblem(c.files) === null).toBe(c.ok);
      const trigger = parseTake({ name: 'x', entry: 'st_x', version: 1, files: c.files, place: true });
      expect('error' in trigger).toBe(!c.ok);
    });
  }

  describe('a project of packages and its jobs: only as the caller vouches, never from the files', () => {
    const lock = 'c'.repeat(64);
    const job = { path: 'job.py', content: 'print(1)' };
    const withProject = (m: Record<string, unknown>, more: { path: string; content: string }[] = []) => [html, manifest({ project: 'coach', ...m }), ...more];
    const vouchCases: Array<{ name: string; files: { path: string; content: string }[]; ok: boolean }> = [
      { name: 'the project alone', files: withProject({}), ok: true },
      { name: 'the project and jobs that all name the one job script', files: withProject({ jobs: { a: { command: './job.py sync' }, b: { command: 'job.py report', every: '1d' } } }, [job]), ok: true },
      { name: 'the project, a refresh script and a job script', files: withProject({ refresh: { command: './refresh.mjs' }, jobs: { a: { command: './job.py' } } }, [{ path: 'refresh.mjs', content: 'x' }, job]), ok: true },
      { name: 'jobs naming a script it does not bring', files: withProject({ jobs: { a: { command: './job.py' } } }), ok: false },
      { name: 'jobs naming two job scripts', files: withProject({ jobs: { a: { command: './job.py' }, b: { command: './job.sh' } } }, [job, { path: 'job.sh', content: 'x' }]), ok: false },
      { name: 'a job that names a refresh script', files: withProject({ refresh: { command: './refresh.mjs' }, jobs: { a: { command: './refresh.mjs' } } }, [{ path: 'refresh.mjs', content: 'x' }]), ok: false },
      { name: 'a job script no job names', files: withProject({}, [job]), ok: false },
      { name: 'another project than the one vouched for', files: [html, manifest({ project: 'other' })], ok: false },
      { name: 'queries beside the project', files: withProject({ queries: { a: { sql: 'select 1' } } }), ok: false },
    ];
    for (const c of vouchCases) {
      it(`${c.name}: ${c.ok ? 'taken' : 'refused'} by both`, () => {
        expect(hubRules.takeFilesProblem(c.files, (n) => n === 'coach') === null).toBe(c.ok);
        expect(runnerRules.takeFilesProblem(c.files, (n) => n === 'coach') === null).toBe(c.ok);
        const trigger = parseTake({ name: 'x', entry: 'le_abcdefghijkl', version: 1, files: c.files, place: true, project: { name: 'coach', lockSha256: lock } }, (n) => (n === 'coach' ? lock : null));
        expect('error' in trigger).toBe(!c.ok);
      });
    }

    it('without a vouch, or with a runner whose record has another lock or none, a project and jobs are refused', () => {
      const files = withProject({ jobs: { a: { command: './job.py' } } }, [job]);
      expect(hubRules.takeFilesProblem(files)).toContain('project');
      expect(hubRules.takeFilesProblem(withProject({}), () => false)).toContain('project');
      expect(hubRules.entryShapeProblem([html, manifest({ jobs: { a: { command: './job.py' } } }), job], () => true)).toContain('jobs');
      const named = { name: 'x', entry: 'le_abcdefghijkl', version: 1, files, place: true, project: { name: 'coach', lockSha256: lock } };
      expect('error' in parseTake(named)).toBe(true);
      expect('error' in parseTake(named, () => 'd'.repeat(64))).toBe(true);
      expect('error' in parseTake({ ...named, project: { name: 'coach', lockSha256: 'short' } }, () => lock)).toBe(true);
      expect('error' in parseTake({ ...named, project: undefined }, () => lock)).toBe(true);
      expect('error' in parseTake({ ...named, project: { name: 'other', lockSha256: lock } }, () => lock)).toBe(true);
    });
  });

  it('a tile the hub took from someone else is judged as a take at the hand-over; the account\'s own goes as it is, whatever its files and its `from`', () => {
    const from = { entry: 'le_abcdefghijkl', version: 1, by: 'M' };
    expect(hubRules.takenTileProblem('<p/>', JSON.stringify({ version: 1, title: 'T', queries: {}, from }))).toContain('queries');
    expect(hubRules.takenTileProblem('<p/>', JSON.stringify({ version: 1, title: 'T', refresh: { command: './refresh.mjs' }, from }))).toBeNull();
    expect(hubRules.takenTileProblem('x'.repeat(256 * 1024 + 1), JSON.stringify({ version: 1, title: 'T', from }))).toContain('256 KB');
    expect(hubRules.takenTileProblem('<p/>', undefined)).not.toBeNull();
    // One that names a project is not written into the workspace at the hand-over.
    expect(hubRules.takenTileProblem('<p/>', JSON.stringify({ version: 1, title: 'T', project: 'coach', from }))).toContain('names a project');
    const files = {
      'board.json': '{}',
      'widgets/taken/index.html': '<p/>',
      'widgets/taken/widget.json': JSON.stringify({ version: 1, title: 'T', queries: {}, from }),
      'widgets/mine/index.html': '<p/>',
      'widgets/mine/widget.json': JSON.stringify({ version: 1, title: 'Mine', queries: {}, from }),
      'widgets/budget/widget.json': JSON.stringify({ version: 1, title: 'Budget', kind: 'embed', embed: { url: 'https://example.org/' } }),
      'widgets/site/widget.json': JSON.stringify({ version: 1, title: 'Site', kind: 'site', site: 'notes' }),
    };
    const out = hubRules.handoverFiles(files, ['taken']);
    expect(Object.keys(out.left)).toEqual(['taken']);
    expect(Object.keys(out.files).sort()).toEqual(['board.json', 'widgets/budget/widget.json', 'widgets/mine/index.html', 'widgets/mine/widget.json', 'widgets/site/widget.json']);
  });
});

describe('board.json: the same edit, the same text', () => {
  it('a layout edit keeps every other field and tiles that are not whole objects only when the page cannot have shown them', () => {
    const board = { version: 1, title: 'T', now: [], page: { pinned: [] }, pinned: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3 }] };
    const merged = hubRules.mergePinned(board.pinned, [{ widget: 'a', x: 4, y: 0, w: 4, h: 3 }, { widget: 'gone', x: 0, y: 3, w: 4, h: 3 }], () => false, (w) => w === 'a');
    expect(merged.dropped).toEqual(['gone']);
    expect(hubRules.formatJson(hubRules.boardWithLayout(board, merged.pinned))).toBe(
      '{\n  "version": 1,\n  "title": "T",\n  "now": [],\n  "page": {\n    "pinned": []\n  },\n  "pinned": [\n    { "widget": "a", "x": 4, "y": 0, "w": 4, "h": 3 }\n  ]\n}\n',
    );
  });

  it('a board.json that is no JSON, or no object, refuses the edit', () => {
    expect(hubRules.parseBoardText('{ "pinned": [], }')).toMatchObject({ ok: false, reason: 'invalid_json' });
    expect(hubRules.parseBoardText('[]')).toEqual({ ok: false, reason: 'not_object' });
    expect(hubRules.parseBoardText(null)).toEqual({ ok: true, board: { version: 1 } });
  });

  it('a new tile goes into the first free spot, searched far down, and a board that is no board takes none', () => {
    const full = { version: 1, pinned: Array.from({ length: 30 }, (_, i) => ({ widget: `w${i}`, x: 0, y: i * 400, w: 12, h: 48 })) };
    const placed = hubRules.withTile(JSON.stringify(full), 'new', { w: 4, h: 3 });
    expect(typeof placed).toBe('string');
    expect(JSON.parse(placed as string).pinned.at(-1)).toEqual({ widget: 'new', x: 0, y: 48, w: 4, h: 3 });
    expect(hubRules.withTile('{"pinned": 3}', 'new', null)).toBeNull();
    expect(hubRules.withTile(JSON.stringify({ pinned: [{ widget: 'new', x: 0, y: 0, w: 2, h: 1 }] }), 'new', null)).toBe('pinned');
  });

  it('removing a tile takes it off the board and the page, and leaves a board that is no board alone', () => {
    const text = JSON.stringify({ version: 1, pinned: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3 }, { widget: 'b', x: 4, y: 0, w: 4, h: 3 }], page: { pinned: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3 }] } });
    const out = JSON.parse(hubRules.withoutTile(text, 'a') as string);
    expect(out.pinned.map((t: { widget: string }) => t.widget)).toEqual(['b']);
    expect(out.page.pinned).toEqual([]);
    expect(hubRules.withoutTile('{', 'a')).toBeNull();
    expect(hubRules.withoutTile(text, 'c')).toBe(text);
  });
});
