#!/bin/sh
# The builder is asked for a list: it takes its manual's to-do tile (examples/todo) and puts it on the
# board, both in the files of the workspace, as every builder does.
set -e
mkdir -p widgets
cp -R examples/todo widgets/todo
node -e '
  const fs = require("node:fs");
  const board = JSON.parse(fs.readFileSync("board.json", "utf8"));
  board.pinned.push({ widget: "todo", x: 0, y: 0, w: 4, h: 4 });
  fs.writeFileSync("board.json", `${JSON.stringify(board, null, 2)}\n`);
'
echo 'Your list is on the board.'
