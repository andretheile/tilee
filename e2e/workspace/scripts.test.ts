// The scripts of tiles, from the repository they lie in to what the page shows of them: when each runs, what it is
// given, what it may do, and what is said of it.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { BoardResponse, NoticesResponse, RefreshStatus } from '../api/support/types.ts';
import { waitFor } from './support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { Page, type Outcome } from './support/page.ts';
import { closeWorkspaces, newWorkspace, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
  // Where it is noon now, so that the hours of a window can lie around it.
  const zone = 12 - new Date().getUTCHours();
  const timezone = zone === 0 ? 'Etc/GMT' : `Etc/GMT${zone > 0 ? '-' : '+'}${Math.abs(zone)}`;
  expect((await world.api('PUT', '/api/me', { as: 'alice', body: { timezone, language: 'de' } })).status).toBe(200);
  workspace = await newWorkspace(world, 'alice');
  await workspace.start();
  page = await Page.open(world, 'alice');
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

/** A tile with a script, and what else its widget.json has. */
const tile = (name: string, script: string, refresh: object = {}, more: object = {}) => {
  const manifest = { version: 1, title: name, refresh: { command: './refresh.sh', every: '6h', ...refresh }, ...more };
  return `mkdir -p widgets/${name}
cat > widgets/${name}/widget.json <<'END'
${JSON.stringify(manifest)}
END
echo '<p>${name}</p>' > widgets/${name}/index.html
cat > widgets/${name}/refresh.sh.new <<'END'
#!/bin/sh
${script}
END
chmod +x widgets/${name}/refresh.sh.new; mv widgets/${name}/refresh.sh.new widgets/${name}/refresh.sh\n`;
};
/** Gives the tile these data, as a tile's script does. */
const gives = (name: string, json: string) => `printf '%s' "${json.replaceAll('"', '\\"')}" | ../../bin/board data set ${name} -`;

/** Does all this, and gives the tile everything that was said. */
const reports = (name: string, does: string) => `(${does}\n) 2>&1 | node -p 'JSON.stringify(require("node:fs").readFileSync(0, "utf8"))' | ../../bin/board data set ${name} -`;

const draft = () => page.get<BoardResponse>('/api/board?view=draft');
const state = async (name: string): Promise<RefreshStatus | undefined> => (await draft()).widgets[name]?.refresh;
const data = async (name: string) => (await page.get(`/api/data/${name}`)).data;
/** The state of a tile's script once it has run, after this moment if there is one. */
const hasRun = (name: string, after = '') => waitFor(async () => [await state(name)].find((now) => now?.lastRun && now.lastRun > after), 20_000) as Promise<RefreshStatus>;
const asksFor = (name: string): Promise<Outcome> => page.asks('POST', `/api/workspace/refresh/${name}`);

describe('the script of a tile', () => {
  test('runs once it is there, then when its time has come or somebody asks, and gives the tile its data', async () => {
    await workspace.sh(tile('count', gives('count', '{"at":"$(date +%s%N)"}')));
    const first = await hasRun('count');
    expect(first).toMatchObject({ ok: true, message: '' });
    expect([first.lastSuccess, Date.parse(first.nextRun!) - Date.parse(first.lastRun!)]).toEqual([first.lastRun, 6 * 60 * 60_000]);
    const { at } = (await data('count')) as { at: string };
    expect(await asksFor('count')).toMatchObject({ type: 'refresh', ok: true, message: '', widget: 'count' });
    expect(((await data('count')) as { at: string }).at > at).toBe(true);
    // It is not run again by a restart, whose hub knows when it last ran.
    const last = await hasRun('count', first.lastRun!);
    await workspace.stop();
    await workspace.start();
    await workspace.sh(tile('other', 'true'));
    await hasRun('other');
    expect(await state('count')).toEqual(last);
  });

  test('knows its person, and nothing that is a secret of the workspace', async () => {
    const seen = `env | cut -d= -f1 | sort | tr '\\n' ' '`;
    await workspace.sh(tile('look', gives('look', `{"names":"$(${seen})","zone":"$BOARD_TIME_ZONE","language":"$BOARD_LANGUAGE","folder":"$(basename $PWD)","given":"$*"}`), { command: './refresh.sh one two' }));
    await hasRun('look');
    const { names, ...rest } = (await data('look')) as { names: string };
    expect(rest).toEqual({ zone: expect.stringMatching(/^Etc\/GMT/), language: 'de', folder: 'look', given: 'one two' });
    expect(names.split(' ')).toContain('BOARD_SOCKET');
    expect(names).not.toMatch(/TOKEN|HANDOVER|BOARD_HUB_PLAIN|BOARD_DB_FD|BOARD_FRONT_FD|BOARD_EXEC_DIR|UNSEPARATED/);
  });

  test('that fails is said with its own words, how often and since when', async () => {
    await workspace.sh(tile('broken', 'echo "The service said 503" >&2; exit 3'));
    const first = await hasRun('broken');
    expect(first).toMatchObject({ ok: false, lastSuccess: null, message: 'The service said 503', failing: { times: 1, since: first.lastRun } });
    expect(await asksFor('broken')).toMatchObject({ ok: false, message: 'The service said 503' });
    expect((await hasRun('broken', first.lastRun!)).failing).toEqual({ times: 2, since: first.lastRun });
    // One without a word gets the runner's.
    await workspace.sh(tile('broken', 'exit 3'));
    expect(await asksFor('broken')).toMatchObject({ ok: false, message: 'exited with code 3', messageSaid: { code: 'refresh.exit', values: { code: '3' } } });
    await workspace.sh(tile('broken', 'true'));
    expect(await asksFor('broken')).toMatchObject({ ok: true });
    const mended = await waitFor(async () => [await state('broken')].find((now) => now?.ok));
    expect([mended!.failing, mended!.lastSuccess]).toEqual([undefined, mended!.lastRun]);
  });

  test('that fails without internet is not to blame, and goes on counting from before', async () => {
    await workspace.sh(tile('away', 'echo "fetch failed" >&2; exit 1'));
    const first = await hasRun('away');
    expect(first).toMatchObject({ message: 'fetch failed', failing: { times: 1, since: first.lastRun } });
    await workspace.stop();
    workspace.settings.BOARD_INTERNET_TEST_HOSTS = '';
    await workspace.start();
    expect(await asksFor('away')).toMatchObject({ ok: false, messageSaid: { code: 'refresh.no_internet', values: { error: 'fetch failed' } } });
    expect((await hasRun('away', first.lastRun!)).failing).toEqual(first.failing);
    expect((await page.get<NoticesResponse>('/api/notices')).notices).toContainEqual(expect.objectContaining({ kind: 'no-internet', tiles: [{ widget: 'away', title: 'away' }] }));
  });

  test('that cannot be run says what to do, and is run when that is done', async () => {
    const wrong: Array<[string, string, RegExp]> = [
      ['closed', `${tile('closed', 'true')} chmod -x widgets/closed/refresh.sh`, /not executable \(chmod \+x\)/],
      ['absent', `${tile('absent', 'true')} rm widgets/absent/refresh.sh`, /refresh\.sh does not exist/],
      ['outside', tile('outside', 'true', { command: '../../bin/board help' }), /must be inside widgets\/outside\//],
      ['worded', tile('worded', 'true', { secrets: ['lower'] }), /"refresh\.secrets": "lower" is not usable/],
    ];
    // Each comes to the board whole, by one move: a script that is made wrong there has run by chance before.
    const made = wrong.map(([, script]) => script).join('\n');
    await workspace.sh(`mkdir -p widgets; board=$PWD; cd "$(mktemp -d -p .git)"\n${made}\nmv widgets/* "$board/widgets/"`);
    for (const [name, , why] of wrong) {
      const now = await waitFor(async () => [await state(name)].find((now) => now?.message));
      expect(now).toMatchObject({ ok: false, lastRun: null, nextRun: null, message: expect.stringMatching(why) });
      expect(await page.asks('POST', `/api/workspace/refresh/${name}`)).toMatchObject({ ok: false, message: expect.stringMatching(why) });
    }
    await workspace.sh('chmod +x widgets/closed/refresh.sh');
    expect(await hasRun('closed')).toMatchObject({ ok: true });
  });

  test('takes what is sent to its tile, and whoever sent it hears whether it did', async () => {
    const takes = `[ -n "$BOARD_RECEIVED" ] || exit 0
      sent="$(cat)"
      case "$sent" in *litres*) printf '{"meter":%s}' "$sent" | ../../bin/board data set meter - ;; *) echo 'no litres in it' >&2; exit 1 ;; esac`;
    await workspace.sh(`${tile('meter', takes, { receives: 'json' })} git add --all; git commit --quiet -m 'A meter'`);
    await hasRun('meter');
    const { url } = await waitFor(async () => {
      const made = await world.api<{ url: string }>('POST', '/api/widgets/meter/push-address', { as: 'alice' });
      return made.status === 201 && made.body;
    });
    const sends = (body: unknown) => world.api('POST', url.slice(world.origin.length), { noOrigin: true, body });
    expect((await sends({ litres: 12 })).status).toBe(204);
    expect(await data('meter')).toEqual({ meter: { litres: 12 } });
    const refused = await sends({ gallons: 3 });
    expect([refused.status, refused.body.error.code]).toEqual([502, 'not_taken']);
    expect(await waitFor(async () => [await state('meter')].find((now) => now?.message))).toMatchObject({ ok: false, message: 'no litres in it' });
    expect(await data('meter')).toEqual({ meter: { litres: 12 } });
    // A log is no place for what was sent.
    expect(workspace.log.join('\n')).not.toContain('gallons');
  });

  test('of which the tile shows what it prints', async () => {
    await workspace.sh(`${tile('prints', 'echo "Zürich 12°"; echo not this >&2', {}, { kind: 'script' })} rm widgets/prints/index.html`);
    expect(await hasRun('prints')).toMatchObject({ ok: true, output: 'Zürich 12°' });
  });
});

describe('through bin/board a script', () => {
  test('changes what is of its own tile, and nothing else', async () => {
    const does = `
      printf 1 | ../../bin/board data set mine -; echo "own $?"
      printf 1 | ../../bin/board data set yours -; echo "other $?"
      ../../bin/board widgets; echo "list $?"
      printf '[{"text":"Rain at noon","until":"%s"}]' "$(date -u +%Y-%m-%dT23:59:59Z)" | ../../bin/board now say mine -; echo "lines $?"
      printf '[{"text":"Snow"}]' | ../../bin/board now say yours -; echo "others lines $?"
      ../../bin/board window end; echo "window $?"`;
    await workspace.sh(`${tile('mine', reports('mine', does))}${tile('yours', 'true')}`);
    await hasRun('mine');
    const said = await data('mine');
    const codes = Object.fromEntries([...said.matchAll(/^(own|other|list|lines|others lines|window) (\d+)$/gm)].map(([, what, code]) => [what, Number(code)]));
    expect(codes, said).toEqual({ own: 0, other: 1, list: 1, lines: 0, 'others lines': 1, window: 1 });
    expect(said).toContain('may read and write the data of its own widget (mine)');
    expect(said).toContain('has no refresh window');
    expect(await data('yours')).toBe(null);
    // Whoever is neither a script nor an agent's run gets nothing.
    await expect(workspace.sh(`BOARD_SOCKET=${workspace.logged('socket.listening')[0]!.replace(/.*path=/, '')} bin/board data get mine`)).rejects.toThrow('The runner did not pass this on');
  });

  test('ends the hours in which it runs every few minutes, once what it waits for is there', async () => {
    const window = { from: '09:00', until: '14:30', every: '5m' };
    await workspace.sh(tile('paper', 'if [ -e ../../here ]; then ../../bin/board window end; fi', { window }));
    const soon = (now: RefreshStatus) => Date.parse(now.nextRun!) - Date.parse(now.lastRun!);
    const waiting = await hasRun('paper');
    expect([soon(waiting), waiting.windowEnded]).toEqual([5 * 60_000, undefined]);
    await workspace.sh('touch here');
    await asksFor('paper');
    // Its hours have ended already while the script still goes, but the times are of this run only once that is over.
    const ended = await hasRun('paper', waiting.lastRun!);
    expect([soon(ended), ended.windowEnded]).toEqual([6 * 60 * 60_000, expect.any(String)]);
    // For today also after a restart.
    await workspace.stop();
    await workspace.start();
    await workspace.sh('rm here');
    await asksFor('paper');
    expect(soon(await hasRun('paper', ended.lastRun!))).toBe(6 * 60 * 60_000);
  });

  test("gives its tile a picture, and hears why its tile's routine does not run", async () => {
    const does = `
      ../../bin/board file give dot.png --widget photo --as cover; echo "picture $?"
      ../../bin/board file give dot.png --widget other --as cover; echo "other $?"
      ../../bin/board routine run --key 1; echo "first $?"
      ../../bin/board routine run --key 2; echo "second $?"`;
    await workspace.sh(`${tile('photo', reports('photo', does))}${tile('other', 'true')}
      printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' | base64 -d > widgets/photo/dot.png`);
    await hasRun('photo');
    const said = await data('photo');
    // It has no routine; the second time the runner says so by itself.
    expect([...said.matchAll(/^(\w+) (\d)$/gm)].map(([line]) => line), said).toEqual(['picture 0', 'other 1', 'first 1', 'second 1']);
    expect(said).toContain('may only keep pictures for "photo", not for "other"');
    expect(workspace.logged('socket.routine-run')).toHaveLength(1);
  });
});
