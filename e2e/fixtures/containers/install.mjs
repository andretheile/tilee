// Copies the named widgets from /opt/board-e2e/widgets into the workspace (the working folder) and
// pins each in the first free row below the board, as a builder would. Run by install.sh as a
// command of the agent. A name `examples/<name>` is the workspace's own reference tile of that name
// (examples/todo), copied as widgets/<name> (examples.sh).
import fs from 'node:fs';
import path from 'node:path';

const asked = process.argv.slice(2);
const names = asked.map((name) => path.basename(name));
for (const [i, name] of names.entries()) {
  const from = asked[i].startsWith('examples/') ? 'examples' : '/opt/board-e2e/widgets';
  const dir = path.join('widgets', name);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(path.join(from, name))) {
    fs.copyFileSync(path.join(from, name, file), path.join(dir, file));
    if (/\.(mjs|sh)$/.test(file)) fs.chmodSync(path.join(dir, file), 0o775);
  }
}
const board = JSON.parse(fs.readFileSync('board.json', 'utf8'));
const pinned = board.pinned ?? [];
let y = pinned.reduce((bottom, tile) => Math.max(bottom, tile.y + tile.h), 0);
let x = 0;
for (const name of names) {
  if (pinned.some((tile) => tile.widget === name)) continue;
  if (x + 3 > 12) {
    x = 0;
    y += 3;
  }
  pinned.push({ widget: name, x, y, w: 3, h: 3 });
  x += 3;
}
board.pinned = pinned;
fs.writeFileSync('board.json', `${JSON.stringify(board, null, 2)}\n`);
console.log(`installed ${names.join(', ')}`);
