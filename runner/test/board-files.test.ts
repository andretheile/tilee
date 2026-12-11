// workspace-template/bin/board and files given to the person: `file give` for the chat and for a
// widget, `file list` and `file remove`, against the mock hub, which keeps given files as the hub's
// paths do.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATE_DIR, cleanupTmp, runBoard, tmpDir } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

let hub: MockHub;
let token: string;
let dir: string;

beforeAll(async () => {
  hub = new MockHub();
  await hub.listen();
  token = hub.issueToken('ann');
  dir = tmpDir('files-');
  fs.cpSync(TEMPLATE_DIR, dir, { recursive: true });
});
afterAll(async () => {
  await hub.close();
  cleanupTmp();
});

const board = (args: string[]) => runBoard(dir, args, { BOARD_HUB_URL: hub.url, BOARD_TOKEN: token });
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108020000009077053e0000000c4944415408d763f8ffff3f0005fe02fe0def46b80000000049454e44ae426082', 'hex');

describe('bin/board file', () => {
  it('gives a file for the chat and a picture for a widget, lists them with the room they take, and removes them', async () => {
    fs.writeFileSync(path.join(dir, 'route.gpx'), '<gpx/>\n');
    fs.writeFileSync(path.join(dir, 'chart.png'), PNG);
    const chat = await board(['file', 'give', 'route.gpx', '--name', 'Sunday ride.gpx']);
    expect(chat.status, chat.stderr).toBe(0);
    const ref = chat.stdout.trim();
    expect(ref).toMatch(/^file:[0-9a-f]{24}$/);
    const picture = await board(['file', 'give', 'chart.png', '--widget', 'todo', '--as', 'chart']);
    expect(picture.status, picture.stderr).toBe(0);
    expect(picture.stdout).toContain('Kept picture "chart" for widget "todo" (image/png, 1 x 1, ');
    expect(picture.stdout).toContain('board.picture("chart")');

    const listed = await board(['file', 'list']);
    expect(listed.status, listed.stderr).toBe(0);
    // One limit for all the workspace keeps on the hub, given files among it.
    expect(listed.stdout).toContain(`Given files take ${PNG.length + 7} bytes; all this workspace keeps on the hub takes ${Math.round((PNG.length + 7 + 2048) / 1024)} KB of 100.0 MB.`);
    expect(listed.stdout).toContain(`${ref}  "Sunday ride.gpx"  7 bytes  download, until 2027-01-02`);
    const widgetLine = listed.stdout.split('\n').find((l) => l.includes('picture "chart" of widget todo'))!;
    expect(widgetLine).toMatch(/^[0-9a-f]{24} {2}"chart.png"/);

    expect((await board(['file', 'remove', ref])).stdout).toContain(`Removed ${ref}.`);
    const id = widgetLine.split(' ')[0]!;
    expect((await board(['file', 'remove', id])).status).toBe(0);
    expect((await board(['file', 'remove', ref])).stderr).toContain(`There is no given file ${ref}.`);
    expect((await board(['file', 'remove', 'chart.png'])).status).toBe(2);
    expect((await board(['file', 'list'])).stdout.trim()).toBe('Given files take 0 bytes; all this workspace keeps on the hub takes 2 KB of 100.0 MB.');
  });

  it('refuses what is no file command, and a key that is no key, before anything is sent', async () => {
    expect((await board(['file', 'take', 'x'])).stderr).toContain('Unknown file command "take"');
    expect((await board(['file', 'give', 'chart.png', '--widget', 'todo', '--as', 'Bad Key'])).status).toBe(2);
    expect((await board(['file', 'give', 'chart.png', '--widget', 'todo'])).status).toBe(2);
  });
});
