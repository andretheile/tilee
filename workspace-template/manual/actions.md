# Buttons that do something outside the tile

A tile may have buttons that change something at a service on the internet: play the next song, dim a lamp, start the vacuum. The page has no network, so it asks for an **action** by name, and a script of the tile does it in the workspace, with the tile's keys, and answers the page. Hosted boards only.

Use it for what the user does on the tile and sees at once. For anything else there is something better:

| The user wants | Take |
|---|---|
| Data that is shown, from time to time | A refresh script |
| "Sync now", "Import again" | `board.start` (below): no action, no new script |
| To change what is stored in Tilee | `board.update` |
| Something at a set time, or without them | A routine, or a refresh script. An action never runs by itself |
| A device at home, only reachable there | Not possible yet: `runsAt` and a project have no actions. Say so |

Copy `examples/remote/`: a music remote with its page, its action script and its sign-in.

## widget.json

```json
"actions": {
  "command": "./action.mjs",
  "hosts": ["api.example.com", "auth.example.com"],
  "secrets": ["EXAMPLE_CLIENT_ID", "EXAMPLE_REFRESH_TOKEN", "EXAMPLE_ACCESS_TOKEN"],
  "can": {
    "now": { "title": "See what is playing", "reads": true },
    "volume": { "title": "Change the volume", "input": { "percent": "number" } }
  }
}
```

- `hosts`: every host the script calls over https, 1 to 20, and no other: it reaches nothing else, not even through a redirect. `*.example.com` stands for all names below that one; take it only when the service has many.
- `can`: 1 to 20 actions. `title`, at most 60 characters in the user's language, is what the user agrees to: say what it does to them ("Change the volume"), not how. `input` names at most 10 values and what each is: `text`, `number`, `date` or `boolean`.
- `"reads": true` is for an action that changes nothing at the service. Only such a one runs without a press. Never mark one that changes something: a tile that lies here does things the user did not ask for.
- Ask for as little as the buttons need, also at the service (its scopes). The user reads all of it on one card.

**The user's yes.** The tile shows "The buttons of this tile wait for your yes", and the card lists the titles, hosts and keys. You cannot press it, and never ask for it in words more than once: say that the buttons work after "Look and allow" on the tile. They are asked again when an action, a host or a key is added, or a reading action begins to change something; a repaired script or a new look asks nothing. So declare at once what you will need, and nothing for later.

Only the tile's owner has the buttons, on their own board, a tablet on the wall included. Whoever the tile is shared with, and everyone on a public page or link, sees the tile without them. Neither the assistant, a routine nor you can press one. A tile with actions cannot go into the library yet.

## The script

It starts anew for each action and gets one line of JSON on stdin, `{ "action": "volume", "input": { "percent": 40 } }`. All values of `input` are there, `null` where the page gave none, each of its kind. It prints one JSON value on stdout, at most 1 MB, or nothing (`null`): that is what `board.run` gives the page. The answer goes to the tile that asked and is stored nowhere.

- It has 10 seconds, the start included. Give each call a time limit under that (`AbortSignal.timeout(4000)`), so that you say what was slow.
- Actions of one tile run one after the other, in the order of the presses, at most 60 a minute. What cannot run now is refused, never done later.
- Exit non-zero with a short line on stderr for a fault: `bin/board check` shows it to you ("Action “volume” failed: ..."), and the page gets the same line as the `message` of `action_failed`, with the values of its secrets taken out. For what the user can mend, exit 0 with an answer the page understands: `{ "signIn": true }`, `{ "asleep": true }`.
- It has no database, no `/files`, no `bin/board data`, and nothing it writes stays. What must last, a refresh script or `board.update` stores.
- Check every value before it goes into a call, and put it into a body or through `encodeURIComponent`, never into an address, a header or a command as it is.
- Answer with the few fields the page shows, at most 20 to 50 entries of a list. Never print a secret or an answer of the service in an error.
- Several things at once are one action: `Promise.all` in one script is faster than two runs. What the page shows after a press it can often tell by itself; ask the service again a moment later, since many say the old state for a second.

**A sign-in** (OAuth): the tile's connect script (`examples/remote/connect.mjs` with PKCE, `examples/connect/` with a client secret) keeps the refresh token and the first access token. The action uses the access token, gets a new one only when the service answers 401, and stores it with `bin/board secret update`, for which every token stands in `actions.secrets`. Getting a new one for each action would double the time of every press. A refresh script that renews the same sign-in needs the same care: where the service gives a new refresh token each time, let only one of the two do it.

**Too many calls** (429): answer with the seconds of `Retry-After`, and let the page wait as long.

You can try the script by hand only with a stand-in for the service: `echo '{"action":"now","input":{}}' | EXAMPLE_SERVICE_URL=http://127.0.0.1:8899 ./widgets/<name>/action.mjs`. You have no keys, and must not look for them. Tell the user that it was not tried with the real service, and what to press first.

## The page

```js
$('volume').onchange = async () => {
  try { await board.run('volume', { percent: Number($('volume').value) }); }
  catch (error) { if (error.code !== 'not_allowed') say('That did not work. Try again.'); }
};
board.onActions((state) => { draw(state); if (state === 'ready') look(); });
```

`board.actions`, and what `board.onActions(fn)` calls `fn` with, now and after every change:

| | Show |
|---|---|
| `null` | Nobody may press here: no buttons, and nothing that only an action would fill. Set `is-empty` on `<body>` when nothing is left |
| `'waiting'` | The user has not said yes. Show the buttons: a press brings up the card. The board says the rest |
| `'ready'` | They work |
| `'off'` | The user switched them off in the tile's menu. No buttons, one short line |
| `'away'` | The workspace is asleep or starting. Disabled buttons; it wakes by itself while the user looks at the board |

`board.run(name, input)` resolves with the script's answer and rejects with an `Error` whose `code` says why. Mostly one sentence for all is enough, near the button. Worth a word of their own: `not_allowed` (say nothing: the board asks), `workspace_away` (nothing was done), `replaced` (a later question took its place: ignore it). Others are `action_failed`, `too_slow`, `busy`, `no_press`, `invalid_input`, `unknown_action`.

- **An action that changes something needs a press.** Call `board.run` in the handler of a `click`, `change` or `submit`, or at most 10 seconds after one. From a timer, `onData` or the page's start it is refused with `no_press`, and so it is in the first 0.6 seconds after the tile was opened.
- Show the change at once, and take it back when the action fails. One takes half a second to a second.
- A slider: `change`, which comes once when the finger lets go, never `input`, which comes for each step. A search field: wait 400 ms after the last key, and ask again with the newest text only.
- Two presses that must not both count (buy, send, delete): disable the button until the answer is there, and ask first in the page. Leave out what cannot be undone unless the user asked for exactly that.

**What a tile looks up by itself.** A `reads` action may run without a press. While nobody looks at the tile, or the workspace is away, `board.run` waits, and goes on when they look again. So ask, and set the next `setTimeout` when the answer is there; never `setInterval`. Every 10 seconds is often, and only while something changes there; once a minute while nothing does. Each question starts a script in the user's workspace, and a tablet that shows the board all day keeps it awake all day: tell the user so when they want it on a wall.

Pictures (covers, thumbnails): the page cannot load an address. The script fetches them small, and answers with `data:` URLs, all together under 1 MB; add their host to `hosts`. Keep them in the page by their address, and let the page say which it has.

## "Sync now", and starting a job

A button can start what the tile's menu starts: `board.start('refresh')`, or `board.start('job:import')`, which opens the board's window with the job's Start. It needs no `actions` and no yes, only a press. Show the button only where `board.canStart('refresh')` is true: the owner's own board, and a tile that has it.

```js
$('sync').hidden = !board.canStart('refresh');           // in onData
$('sync').onclick = () => board.start('refresh').catch((error) => say(error.code === 'not_now' ? 'It cannot run right now.' : 'That did not work.'));
```

It resolves when the run has begun. What it brings comes through `onData`, and a failure is said by the board. The tile's sign-in (`connect`) cannot be started so: name its entry in the tile's menu.

## A service's own terms

Some services forbid what a user may want: use by an AI, commercial use, showing their content without their name or logo. Before you build on a service's API, read its terms for developers, tell the user in one line what matters, and follow what they ask for in the page (a logo, a link back, uncropped pictures).
