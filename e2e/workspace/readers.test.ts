// A tile that reads a file by itself, with a script of its own and without an agent: from the file that a person hands to it
// at the page, or that a run names, to what the person is asked to take over. The script runs behind a fence as a user of
// its own, so these tests are for the runner in its container. What the hub makes of it see ../api/boards/tile-readers.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { BoardResponse, IntakeReading, ProposedResponse } from '../api/support/types.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds, type World } from '../api/support/world.ts';
import type { Chat } from './support/chat.ts';
import { asAlice, atHome } from './support/home.ts';
import type { Page } from './support/page.ts';
import { APART, closeWorkspaces, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;
let chat: Chat;

/** Adds the lines of a file to what is in the tile, and does not know the ones that end with a question mark. */
const READER = `#!/usr/bin/python3
import json, os, sys, time
given = json.load(sys.stdin)
lines = open(given["file"]).read().split()
def reach(what):
    try:
        os.listdir(what)
        return "open"
    except OSError:
        return "closed"
if "fail" in lines:
    print("what went wrong", file=sys.stderr)
    sys.exit(3)
if "slow" in lines and not os.path.exists("../../widgets/list/fast"):
    time.sleep(3)
if "roster" in lines:
    print(json.dumps({ "refuse": "This is no list." }))
else:
    before = (given["data"] or {}).get("lines", [])
    known = [line for line in lines if line != "slow"]
    made = { "lines": before + known, "name": given["name"], "sees": [reach("/workspace/widgets"), reach("/files/uploads"), reach(".")], "zone": os.environ.get("BOARD_TIME_ZONE", "") }
    print(json.dumps({ "data": made, "unsure": [line for line in lines if line.endswith("?")] }))
`;

const draft = async () => (await page.get<BoardResponse>('/api/board?view=draft')).widgets;
const contents = async () => (await page.get('/api/data/list')).data;
const proposed = async () => (await page.get<ProposedResponse>('/api/proposed')).proposed;
const take = async (id: number) => asAlice(world, 'POST', `/api/proposed/${id}/take`);

/** She drops a file on the tile; how that ends. */
async function drops(name: string, text: string): Promise<IntakeReading> {
  return page.hears<IntakeReading>('intake', await begins(name, text), 30_000);
}
async function begins(name: string, text: string): Promise<(reading: IntakeReading) => boolean> {
  const headers = { 'x-upload-name': encodeURIComponent(name), 'content-type': 'text/csv' };
  const { id: upload } = (await world.api<{ id: string }>('POST', '/api/chat/uploads', { as: 'alice', raw: Buffer.from(text), headers })).body;
  const { id } = (await asAlice(world, 'POST', '/api/widgets/list/intake', { upload })) as IntakeReading;
  return (reading) => reading.id === id && reading.state !== 'reading';
}

describe.skipIf(!APART)('a tile that reads files', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    ({ world, workspace, page, chat } = await atHome('claude'));
    const manifest = { version: 1, title: 'List', intake: { command: './read.py', files: ['csv'] } };
    await workspace.sh(`mkdir -p widgets/list; cd widgets/list; echo '<p></p>' > index.html\ncat > read.py <<'END'\n${READER}END\nchmod +x read.py; echo '${JSON.stringify(manifest)}' > widget.json`);
    await waitFor(async () => (await draft()).list, 15_000);
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
  });

  test('proposes what it reads in the file that its person drops on it, and what it was not sure of', async () => {
    const reading = await drops('Mine.csv', 'milk eggs?');
    expect(reading).toMatchObject({ tile: 'list', name: 'Mine.csv', state: 'proposed' });
    expect(await contents()).toBeNull();
    expect(await proposed()).toMatchObject([{ id: reading.proposal, from: 'Mine.csv', reader: true, unsure: { names: ['eggs?'], count: 1 } }]);
    await take(reading.proposal!);
    // It sees its own folder, and neither the other tiles nor the other files.
    expect(await contents()).toMatchObject({ lines: ['milk', 'eggs?'], name: 'Mine.csv', sees: ['closed', 'closed', 'open'], zone: expect.stringMatching(/./) });
    expect(workspace.log.join('\n')).not.toMatch(/milk|eggs/);
  });

  test('says why when nothing comes of a file, and reads it once more when the tile changed meanwhile', async () => {
    expect(await drops('Plan.csv', 'roster')).toMatchObject({ state: 'refused', said: 'This is no list.' });
    expect(await drops('Bad.csv', 'fail')).toMatchObject({ state: 'failed', why: 'script' });
    await asAlice(world, 'PUT', '/api/data/list', { lines: ['tea'] });
    const over = await begins('Slow.csv', 'slow bread');
    await waitFor(async () => (await workspace.asRoot('pgrep -u intake -f read.py || true')) !== '');
    await workspace.sh('touch widgets/list/fast');
    await asAlice(world, 'PUT', '/api/data/list', { lines: ['tea', 'cake'] });
    const { state, proposal } = await page.hears<IntakeReading>('intake', over, 30_000);
    expect(state).toBe('proposed');
    await take(proposal!);
    expect(await contents()).toMatchObject({ lines: ['tea', 'cake', 'bread'] });
  });

  test('reads a file for a run that names one, which tells its person what it did not know', async () => {
    const says = async (text: string) => {
      await workspace.sh(`mkdir -p /files/own; echo '${text}' > /files/own/list.csv; echo 'for file in list.csv other.pdf gone.csv; do bin/board data propose list --file /files/own/$file 2>&1; done' > /files/do.sh; touch /files/own/other.pdf`);
      return (await (await chat.says('Read it [fake:run /files/do.sh]', 'assistant')).answer()).text;
    };
    const answer = await says('milk eggs?');
    expect(answer).toMatch(/It did not know 1 thing[^]*eggs\?/);
    expect(answer).toContain('list reads .csv, and the file has another ending');
    expect(answer).toContain('the file is not there');
    expect(await proposed()).toMatchObject([{ from: 'list.csv', reader: true, unsure: { count: 1 } }]);
    expect(await says('fail')).toMatch(/the script ended with 3[^]*what went wrong/);
    expect(await says('roster')).toContain('This is no list.');
  });
});
