# A tile whose script runs at home

Some data is reachable only from the user's home network: a smart plug, a solar inverter, a NAS. The workspace cannot reach it. A connector can: a small program the user runs on a computer at home (Settings, Connectors), which runs the refresh scripts of the tiles that name it, and nothing else. Use it only when the data is in the home network; anything on the internet stays a normal refresh script here.

## Mark the tile

```json
{
  "title": "Plug",
  "runsAt": "home",
  "reaches": [{ "name": "plug", "label": "The plug's address in your network" }],
  "refresh": { "command": "./refresh.py", "every": "15m", "secrets": ["PLUG_PASSWORD"] }
}
```

- `runsAt` is the connector's name as the user gave it in Settings, Connectors (ask them; `home` is the usual one). The refresh script then runs there, never in the workspace, also not with `bin/board refresh`.
- `reaches` declares the places the script talks to: at most 8, each with a name (lower-case letters, digits and `_`, starting with a letter, at most 24 characters) and a label of at most 80 characters that tells the user what to enter. Never an address: the user enters each address when they say yes to the tile, and you do not need to know it.
- The script reads each address from the environment variable `BOARD_REACH_<NAME>`, the name in upper case (`BOARD_REACH_PLUG` above), and fails with a clear message when it is missing. That address and nothing else is what it reaches: no other device, no name lookup (use the address, never a host name), no internet.

## What a script at home has

- Its own tile's data: `bin/board data get <name>` and `bin/board data set <name> -`, with the path as here (`../../bin/board`). Nothing else of `bin/board` works there, and another tile's data is refused.
- Its declared secrets, as for any refresh script, and `bin/board secret update` to store a renewed sign-in. The user enters these values for the connector ("At home" in Settings, Keys and passwords): the workspace's secrets are not there, and the connector's are never in the workspace.
- No database, no file space, no project, no jobs and no connect script: `bin/board check` reports each as an error, and the tile does not run anywhere until it goes.
- Node, or Python 3.13 with packages: list them in `widgets/<name>/requirements.txt`, each at its exact version (`requests==2.32.3`), one per line (a `--hash` may follow; no link, path or other option). The connector makes the environment itself, from wheels only: a package without a wheel for the user's computer (often an ARM board) cannot be installed there, so prefer pure-Python packages. The first line of a Python script is `#!/workspace/.board/venvs/<name>/bin/python`, as in `manual/python.md`; `bin/board venv <name>` makes it here, for trying out.

## Every change asks the user again

Nothing of the tile runs at home until the user says yes on the board to exactly its files at the last commit, with an address for each place. Every change of the tile's files (the script, `widget.json`, `requirements.txt`, any file in its folder) stops it there until they say yes again; so does every new place. Commit, then tell the user in your answer that the tile waits for their yes on the board, and what changed.

## Testing

- `bin/board check` says where each such tile stands: waiting for the user's yes, the connector not connected, refused and why, or running.
- `bin/board refresh <name>` runs it at the connector and prints what happened there: the script's error, or that it waits for the user's yes or for the connector.
- You cannot run it here against the device, which the workspace does not reach. Keep the script simple, and let it say plainly what failed (`could not reach the plug at BOARD_REACH_PLUG: timed out`), never a secret.
