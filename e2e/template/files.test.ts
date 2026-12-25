// bin/board file: files that a script or a job gives to Ann, for the chat and as pictures of a tile.

import { truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ENCODED } from '../api/support/pictures.ts';
import { AtWork } from './support/at-work.ts';

const PNG = ENCODED.png;

it('are given, listed with the room they take, and removed', async () => {
  const ann = await AtWork.with();
  ann.repository.write('route.gpx', '<gpx/>\n');
  writeFileSync(path.join(ann.repository.dir, 'chart.png'), PNG);
  const forChat = await ann.board(['file', 'give', 'route.gpx', '--name', 'Sunday ride.gpx']);
  const ref = forChat.stdout.trim();
  expect(ref, forChat.stderr).toMatch(/^file:[0-9a-f]{24}$/);
  const picture = await ann.board(['file', 'give', 'chart.png', '--widget', 'todo', '--as', 'chart']);
  expect(picture.stdout, picture.stderr).toContain('Kept picture "chart" for widget "todo" (image/png, 64 x 48, ');
  expect(picture.stdout).toContain('board.picture("chart")');

  const listed = (await ann.board(['file', 'list'])).stdout;
  expect(listed).toMatch(new RegExp(`^Given files take [\\d.]+ KB; all this workspace keeps on the hub takes [\\d.]+ KB of 100\\.0 MB\\.$`, 'm'));
  expect(listed).toMatch(new RegExp(`^${ref} {2}"Sunday ride\\.gpx" {2}7 bytes {2}download, until \\d{4}-\\d\\d-\\d\\d`, 'm'));
  const [, id] = /^([0-9a-f]{24}) {2}"chart\.png".*picture "chart" of widget todo/m.exec(listed)!;

  expect((await ann.board(['file', 'remove', ref])).stdout).toContain(`Removed ${ref}.`);
  expect((await ann.board(['file', 'remove', id!])).status).toBe(0);
  expect((await ann.board(['file', 'remove', ref])).stderr).toContain(`There is no given file ${ref}.`);
  expect((await ann.board(['file', 'remove', 'chart.png'])).status).toBe(2);
  expect((await ann.board(['file', 'list'])).stdout).toContain('Given files take 0 bytes;');
});

it('are refused with a wrong command or a key that is none, before anything is sent', async () => {
  const ann = await AtWork.with();
  writeFileSync(path.join(ann.repository.dir, 'chart.png'), PNG);
  expect((await ann.board(['file', 'take', 'x'])).stderr).toContain('Unknown file command "take"');
  expect((await ann.board(['file', 'give', 'chart.png', '--widget', 'todo', '--as', 'Bad Key'])).status).toBe(2);
  expect((await ann.board(['file', 'give', 'chart.png', '--widget', 'todo'])).status).toBe(2);
  expect((await ann.board(['file', 'list'])).stdout).toContain('Given files take 0 bytes;');
});

it('are of 20 MB at most, as the server takes them', async () => {
  const ann = await AtWork.with();
  const file = path.join(ann.repository.dir, 'ride.fit');
  writeFileSync(file, '');
  truncateSync(file, 20 * 1024 * 1024);
  expect((await ann.board(['file', 'give', 'ride.fit'])).stdout).toMatch(/^file:/);
  truncateSync(file, 20 * 1024 * 1024 + 1);
  expect((await ann.board(['file', 'give', 'ride.fit'])).stderr).toContain('"ride.fit" is 20.0 MB; at most 20 MB per file.');
});
