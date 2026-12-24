#!/bin/sh
# The assistant is asked to add milk: it reads the list, adds an entry and stores it, and says so in Today.
set -e
node bin/board data get todo | node -e '
  const list = JSON.parse(require("node:fs").readFileSync(0, "utf8")) ?? { items: [] };
  list.items.push({ id: "milk", text: "Milk", done: false });
  process.stdout.write(JSON.stringify(list));
' > "${TMPDIR:-/tmp}/list.json"
node bin/board data set todo "${TMPDIR:-/tmp}/list.json"
node bin/board now set todo --reason 'Milk is out' --until +2h
echo 'Milk is on your list.'
