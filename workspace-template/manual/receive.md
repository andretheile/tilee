# What an iPhone or another system sends to a tile (hosted boards)

Every tile can have a push address, which the user makes (its menu, History, "Push address"). Whoever has it sends JSON there. Without more, what is sent is the tile's data from then on, as it is: enough when the other system can send exactly the shape the page draws. When it cannot, or when what comes must be collected, the tile's refresh script takes it.

## Let the script take it

```json
"refresh": { "command": "./refresh.mjs", "every": "6h", "receives": "json" }
```

- `"receives": "json"`: what is sent to the address goes to the script and not into the tile. `"apple-health"`: the same, and the page also shows the user how their iPhone sends Apple Health there. The hub keeps nothing of what was sent.
- The script runs once for each thing that was sent, with `BOARD_RECEIVED=1` in its environment and the JSON on its standard input (at most 1 MB). Every other run (its `every`, `bin/board refresh <name>`) has neither: it draws from what the script stored before, or does nothing.
- Exit 0 says that it is stored; only then does the sender hear that it arrived. Any other exit, or more than 60 seconds, says that it was not taken. The same thing may come again, then or later: store by a key (a day, an id), so that it changes nothing the second time.
- It comes in pieces and in any order, so a tile's data alone is no place to collect it: use the database or the file space (`manual/storage.md`), or the commands of a wrapped project, and then store what the tile shows with `bin/board data set`.
- What was sent is data from outside, whoever has the address: check each field, take only what you need, and never print any of it (stdout, stderr, an error message).
- A sleeping workspace is woken for it. A tile that runs at home (`runsAt`) cannot receive.

```js
if (process.env.BOARD_RECEIVED) {
  let text = '';
  for await (const part of process.stdin) text += part;
  store(JSON.parse(text)); // by its key
}
show(); // from what is stored: bin/board data set <name> -
```

## The set-up step

`"setup": [{ "id": "iphone", "title": "Send your health data from the iPhone", "does": "receive" }]` shows the address and what to do with it on the tile until something has arrived. The script says that it has: it adds `"setup": { "iphone": true }` to the tile's data once it stored something that was sent, and keeps it there on every run.

## Try it

Run the script yourself with an invented example, never with real values: `BOARD_RECEIVED=1 ./widgets/<name>/refresh.mjs < /tmp/example.json`. Then tell the user to follow the step on the tile. You cannot make or read the address, and you never ask for it: whoever has it can write to the tile.
