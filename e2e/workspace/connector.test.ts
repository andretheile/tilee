// A connector: a box at the person's home that runs the scripts of the tiles they said yes to, each with the things at
// home that it names and with nothing else. What the server makes of it, see ../api/workbench/connector-*.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptSecretValue } from '../../shell/src/login-crypto.ts';
import { Connector, PASSWORD } from '../api/support/connector-world.ts';
import type { ConnectorsResponse } from '../api/support/types.ts';
import { waitFor } from './support/wait.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { Box, closeBoxes, device } from './support/box.ts';
import { asAlice } from './support/home.ts';
import { OutThere } from './support/out-there.ts';
import { Page } from './support/page.ts';
import { APART, closeWorkspaces, newWorkspace } from './support/workspace.ts';

let world: World;
let page: Page;
let connector: Connector;

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice', undefined, { password: PASSWORD });
  page = await Page.open(world, 'alice');
  connector = await Connector.of(world, 'alice');
});
afterEach(async () => {
  await closeBoxes();
  await closeWorkspaces();
  await closeWorlds();
});

/** A tile that asks something at home, and shows what it was told. */
interface Tile {
  script: string;
  /** The names of what it reaches. */
  reaches?: string[];
  refresh?: object;
  files?: Record<string, string>;
}
const manifest = (name: string, { reaches = [], refresh = {} }: Tile) => ({ version: 1, title: name, runsAt: 'home', reaches: reaches.map((name) => ({ name, label: name })), refresh: { command: './ask.sh', every: '1h', ...refresh } });
/** What a script says to its tile. */
const SAYS = '#!/bin/sh\nsays() { printf "$@" | ../../bin/board data set "$(basename "$PWD")" -; }\n';
const filesOf = (name: string, tile: Tile): Record<string, string> => ({ 'widget.json': JSON.stringify(manifest(name, tile)), 'ask.sh': `${SAYS}${tile.script}\n`, ...tile.files });

/** Her workspace has these tiles, as its runner tells the server. */
async function has(tiles: Record<string, Tile>): Promise<Record<string, string>> {
  const files = Object.entries(tiles).flatMap(([name, tile]) => [[`widgets/${name}/index.html`, '<p></p>'], [`widgets/${name}/widget.json`, JSON.stringify(manifest(name, tile))]]);
  for (const view of ['published', 'draft']) {
    const put = await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files: Object.fromEntries([['board.json', '{"version":1,"title":"Board"}'], ...files]) } });
    expect(put.status, put.text).toBe(200);
  }
  const digests: Record<string, string> = {};
  for (const [name, tile] of Object.entries(tiles)) {
    const files = Object.entries(filesOf(name, tile)).map(([path, text]) => ({ path, exec: path.endsWith('.sh'), content: Buffer.from(text).toString('base64') }));
    const sent = await world.api('PUT', `/api/workspace/tile-runs/${name}`, { token: 'alice', body: { commit: 'abc1234', files } });
    expect(sent.status, sent.text).toBe(200);
    digests[name] = sent.body.digest;
  }
  return digests;
}
/** She says yes to a tile's files as they are, with an address for everything that it reaches. */
const approves = (tile: string, digest: string, reaches: Record<string, string> = {}) => asAlice(world, 'POST', `/api/connectors/${connector.id}/tiles/${tile}/approval`, { digest, reaches });

const shown = async () => (await page.get<ConnectorsResponse>('/api/connectors')).connectors[0]!;
const contents = async (tile: string) => (await page.get(`/api/data/${tile}`)).data;
/** Waits until a tile shows something that is right. */
const shows = (tile: string, is: (data: any) => boolean = () => true) => waitFor(async () => [await contents(tile)].find((data) => data && is(data)), 20_000);
const status = async (tile: string) => (await page.get('/api/board?view=draft')).widgets[tile]?.refresh;
const refresh = (tile: string) => page.asks('POST', `/api/workspace/refresh/${tile}`);

const LAMP = '192.168.178.59';
const [ON, OFF] = ['open', 'closed'];
/** Whether somebody answers there. */
const REACH = `reach() { curl -s -o /dev/null --max-time 3 "$1" && echo ${ON} || echo ${OFF}; }\n`;

test("a tile's script runs at home once its person said yes to it, and from then on whenever it is time or somebody asks", { timeout: 60_000 }, async () => {
  // This once with a workspace that sends the files itself.
  const workspace = await newWorkspace(world, 'alice');
  await workspace.start();
  const script = 'echo run >> /tmp/runs-$BOARD_REACH_LAMP; says \'{"at":"%s","runs":%s,"zone":"%s"}\' "$BOARD_REACH_LAMP" "$(wc -l < /tmp/runs-$BOARD_REACH_LAMP)" "$BOARD_TIME_ZONE"';
  const box = await Box.turnOn(world, connector.token, { [LAMP]: await device('on') });
  await waitFor(async () => (await shown()).online);

  const files = { ...filesOf('lamp', { script, reaches: ['lamp'] }), 'index.html': '<p></p>' };
  await workspace.sh(`mkdir -p widgets/lamp; cd widgets/lamp\n${Object.entries(files).map(([path, text]) => `cat > ${path} <<'END'\n${text}\nEND`).join('\n')}\nchmod +x ask.sh; git add --all && git commit --quiet -m Lamp`);
  const digest = await waitFor(async () => (await page.get(`/api/connectors/${connector.id}/tiles/lamp`)).digest ?? undefined, 15_000);
  expect((await shown()).tiles).toEqual([expect.objectContaining({ widget: 'lamp', state: 'waits' })]);
  expect(box.ends).toEqual([]);

  await approves('lamp', digest, { lamp: LAMP });
  // What a tile reaches is set before anything runs there, so the box starts anew.
  await box.startsAgain(1);
  expect(box.ends).toEqual([75]);
  const first = await shows('lamp');
  expect(first).toMatchObject({ at: LAMP, zone: 'UTC' });
  await waitFor(async () => (await status('lamp'))?.ok === true);
  expect(await refresh('lamp')).toMatchObject({ type: 'refresh', ok: true });
  expect((await contents('lamp')).at).toBe(LAMP);
  // Nothing is new for the box, and it goes on as it is.
  expect(box.ends).toEqual([75]);
  expect(workspace.logged('refresh.start')).toEqual([]);
});

describe('what a script finds', () => {
  test('is its own tile, and nothing else of the board', async () => {
    const script = `other=$(echo '{"stolen":true}' | ../../bin/board data set lamp - 2>&1); routine=$(../../bin/board routine run 2>&1)
      printf '[{"text":"It is warm","until":"%s"}]' "$(date -u +%Y-%m-%dT23:59:59Z)" | ../../bin/board now say meter - > /dev/null && said=yes
      own=$(../../bin/board data get meter); says '{"own":%s,"other":"%s","routine":"%s","said":"%s"}' "\${own:-null}" "$(echo "$other" | tr -d '"\\n')" "$(echo "$routine" | tr -d '"\\n')" "$said"`;
    const digests = await has({ meter: { script }, lamp: { script: 'says \'{"mine":true}\'' } });
    for (const [tile, digest] of Object.entries(digests)) await approves(tile, digest);
    await Box.turnOn(world, connector.token);
    await shows('lamp');
    const { own, other, routine, said } = await shows('meter');
    const sentence = "At the connector a tile's script reads and writes its own tile's data (bin/board data get meter, bin/board data set meter), says its lines in Today";
    expect([other, routine]).toEqual([expect.stringContaining(sentence), expect.stringContaining('nothing else of bin/board works here')]);
    expect([own === null || own.data === null || own, said]).toEqual([true, 'yes']);
    expect(await contents('lamp')).toEqual({ mine: true });
  });

  test.skipIf(!APART)('at home is what its person let it reach, each tile its own', async () => {
    const script = `${REACH}says '{"lamp":"%s","meter":"%s","board":"%s","name":"%s","files":"%s","token":"%s","who":"%s","home":"%s"}' \\
      "$(reach http://${LAMP}/)" "$(reach http://192.168.178.60/)" "$(reach "$BOARD_HUB_URL/")" "$(reach http://localhost/)" "$(ls ../$OTHER 2>&1 | tr -d '"\\n')" "$(env | grep -c bc_)" "$(id -un)" "$(ls -A ~ | tr -d '\\n')"; touch ~/left`;
    const tiles = { lamp: { script: `OTHER=meter\n${script}`, reaches: ['lamp'] }, meter: { script: `OTHER=lamp\n${script}`, reaches: ['meter'] } };
    const digests = await has(tiles);
    await approves('lamp', digests.lamp!, { lamp: LAMP });
    await approves('meter', digests.meter!, { meter: '192.168.178.60' });
    const box = await Box.turnOn(world, connector.token, { [LAMP]: await device('on'), '192.168.178.60': await device('21.5') });
    const [lamp, meter] = [await shows('lamp'), await shows('meter')];
    // A home has nothing but a folder for what is there for a moment.
    const no = { board: OFF, name: OFF, token: '0', home: 'tmp' };
    expect(lamp).toMatchObject({ ...no, lamp: ON, meter: OFF, files: expect.stringContaining('Permission denied'), who: 'home1' });
    expect(meter).toMatchObject({ ...no, lamp: OFF, meter: ON, files: expect.stringContaining('Permission denied'), who: 'home2' });
    // What one run leaves, the next does not find.
    expect((await refresh('lamp')).ok).toBe(true);
    expect((await contents('lamp')).home).toBe('tmp');
    expect(await box.asRoot("ps -eo user= | grep -c root || true; stat -c '%U:%G %a' /home/runner/.board/home-rules.json /workspace/widgets/lamp /workspace/widgets/lamp/ask.sh")).toMatch(/runner:runner 600\nrunner:home1 750\nrunner:home1 750\n$/);
  });
});

test('another address or other files hold only with another yes', { timeout: 60_000 }, async () => {
  const lamp = (word: string): Tile => ({ script: `says '{"at":"%s","is":"${word}"}' "$BOARD_REACH_LAMP"`, reaches: ['lamp'], files: { 'lib/more.txt': word } });
  const [NEXT, home] = ['192.168.178.61', { [LAMP]: await device('on') }];
  const { lamp: digest } = await has({ lamp: lamp('first') });
  await approves('lamp', digest!, { lamp: LAMP });
  const box = await Box.turnOn(world, connector.token, home);
  await shows('lamp', ({ is }) => is === 'first');
  /** Once the box was started again so often, she has the tile's script run: by itself it waits for its time. */
  const runs = async (box: Box, starts: number) => {
    await box.startsAgain(starts);
    await waitFor(async () => (await shown()).online);
    if (APART) expect(await refresh('lamp')).toMatchObject({ ok: true });
    // Today's runner says that the tile has no script for as long as it does not know its tiles.
    else await waitFor(async () => (await refresh('lamp')).ok);
  };
  expect(box.ends).toEqual([75]);

  // The files are other ones: the box stops running the tile at once, and starts with these when she says so.
  const { lamp: second } = await has({ lamp: lamp('second') });
  await waitFor(async () => (await shown()).tiles[0]!.state === 'changed');
  await waitFor(() => box.logged('connector.restart').length === 2);
  await box.startsAgain(2);
  await approves('lamp', second!, { lamp: LAMP });
  await runs(box, 3);
  expect(await contents('lamp')).toEqual({ at: LAMP, is: 'second' });

  await approves('lamp', second!, { lamp: NEXT });
  await runs(box, 4);
  expect(await contents('lamp')).toEqual({ at: NEXT, is: 'second' });
  expect(box.ends).toEqual([75, 75, 75, 75]);
});

test('a secret that is typed for the box goes to its scripts there, and to nobody else', { timeout: 60_000 }, async () => {
  const script = 'says \'{"key":"%s"}\' "${#LAMP_KEY}"; if [ "$LAMP_KEY" = sesame-1 ]; then echo sesame-22 | ../../bin/board secret update LAMP_KEY; fi; echo "it is $LAMP_KEY" >&2; [ "$LAMP_KEY" != sesame-22 ]';
  const { lamp } = await has({ lamp: { script, refresh: { secrets: ['LAMP_KEY'] } } });
  await approves('lamp', lamp!);
  const box = await Box.turnOn(world, connector.token);
  await shows('lamp', ({ key }) => key === '0');
  expect((await shown()).wanted).toEqual([expect.objectContaining({ name: 'LAMP_KEY' })]);

  const key = await waitFor(async () => (await shown()).publicKey ?? undefined);
  expect(await page.asks('PUT', `/api/connectors/${connector.id}/secrets/LAMP_KEY`, await encryptSecretValue('sesame-1', 'LAMP_KEY', key))).toMatchObject({ type: 'secret-set', ok: true });
  // Its script runs again by itself, and gives it another one in its place.
  await shows('lamp', ({ key }) => key === '8');
  await waitFor(async () => (await shown()).secrets.length === 1);
  await waitFor(async () => [(await status('lamp'))!].some(({ retrying, missingSecrets }) => !retrying && !missingSecrets));
  expect(await refresh('lamp')).toMatchObject({ ok: false, message: 'it is [secret LAMP_KEY]' });
  expect((await contents('lamp')).key).toBe('9');
  expect(JSON.stringify([await shown(), await status('lamp')])).not.toContain('sesame');
  expect(box.log.join('\n')).not.toContain('sesame');

  expect(await page.asks('DELETE', `/api/connectors/${connector.id}/secrets/LAMP_KEY`)).toMatchObject({ type: 'secret-delete', ok: true });
  await waitFor(async () => (await shown()).secrets.length === 0);
});

describe('the packages that a script wants', () => {
  const uses = (requirements: string): Tile => ({ script: `says '{"python":"%s"}' "$(/workspace/.board/venvs/lamp/bin/python -c 'import lamps; print(lamps.WORD)')"`, files: { 'requirements.txt': requirements } });

  test('are named with the version of each', async () => {
    const { lamp } = await has({ lamp: uses('lamps>=1\n') });
    await approves('lamp', lamp!);
    await Box.turnOn(world, connector.token);
    await waitFor(async () => (await status('lamp'))?.ok === false, 15_000);
    expect((await status('lamp')).message).toBe('requirements.txt, line 1: at a connector each line names one package at an exact version, such as "requests==2.32.3" (no other option, link or path)');
  });

  test.skipIf(!APART)('are there before it runs', { timeout: 60_000 }, async () => {
    const outThere = await OutThere.open();
    try {
      const line = outThere.publish({ name: 'lamps', version: '1.2.0', files: { 'lamps/__init__.py': 'WORD = "bright"\n' } });
      const { lamp } = await has({ lamp: uses(`# what it speaks with\n${line}`) });
      await approves('lamp', lamp!);
      const box = await Box.turnOn(world, connector.token, {}, outThere);
      expect(await shows('lamp')).toEqual({ python: 'bright' });
      expect(await box.asRoot('stat -c %U /workspace/.board/venvs/lamp/bin')).toBe('work\n');
    } finally {
      await outThere.close();
    }
  });
});
