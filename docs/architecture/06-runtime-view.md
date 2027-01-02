# 6. Runtime view

Ten scenes that show how the parts work together.

1. [Somebody changes a tile](#1-somebody-changes-a-tile)
2. [A message to the builder, and to the assistant](#2-a-message-to-the-builder-and-to-the-assistant)
3. [A script fetches what a tile shows](#3-a-script-fetches-what-a-tile-shows)
4. [A tile reads a file](#4-a-tile-reads-a-file)
5. [A button of a tile does something](#5-a-button-of-a-tile-does-something)
6. [A rule of what must fit](#6-a-rule-of-what-must-fit)
7. [What the assistant noted](#7-what-the-assistant-noted)
8. [A workspace falls asleep and wakes](#8-a-workspace-falls-asleep-and-wakes)
9. [A tile goes to somebody on another server](#9-a-tile-goes-to-somebody-on-another-server)
10. [The hub starts again](#10-the-hub-starts-again)

## 1. Somebody changes a tile

Theo ticks an item in a tile that Mira shares with him. Two things must hold: the change is there whole or not at all, and once Mira has stopped sharing, no change of Theo's gets through any more.

```mermaid
sequenceDiagram
    actor Theo as Theo's page
    participant Boards as Hub, area boards
    participant Dir as Directory's thread
    participant Own as Thread with Mira's file
    participant Web as Hub, live connections
    actor Mira as Mira's page

    Theo->>Boards: PUT the tile's data, and the version it was made from
    Boards->>Dir: function: may Theo change this tile?
    Dir->>Own: yes: hands on the write itself
    Note over Dir: "Stop sharing" comes before this function or after it, never in between
    Own->>Own: one transaction: is it still that version? write it, keep the one before
    Own-->>Boards: the new version
    Own->>Web: after the transaction: this tile changed
    Boards-->>Theo: 200 and the new version
    Web-->>Mira: event, written once for everybody who sees the tile
    Mira->>Boards: reads the data
```

If somebody else was quicker, the version no longer fits, and the answer is a refusal with what is there now. The tile then makes its change again on that (`board.update`). Nobody's change is overwritten unseen.

## 2. A message to the builder, and to the assistant

```mermaid
sequenceDiagram
    actor Owner as Owner's page
    participant Hub
    participant Runner
    participant Agent as Agent's program
    actor Viewer as Somebody the tile is shared with

    Owner->>Hub: POST a message to the builder
    Hub-->>Runner: request on the stream, with a run token
    Runner->>Agent: starts it as its own user, with the message and the manual
    loop while the agent works
        Agent->>Agent: edits the tile's files
        Runner->>Hub: PUT the draft
        Hub-->>Owner: event: the board changed (the draft, for its owner alone)
        Runner->>Hub: POST what the agent is doing
    end
    Runner->>Runner: git commit
    Runner->>Hub: PUT what is published, and the history
    Hub-->>Owner: the answer, and the new entry in the history
    Hub-->>Viewer: event: the shared tile changed (only now)
```

What is said is kept first and shown after that. So every page hears it in the order in which it is kept, and a restart takes nothing away that somebody has already read. Only the words of an answer that is still being written are nowhere else.

**A wish of somebody else's** goes the same way once the tile's owner has it built, except for the end: the viewer has the version before, also after the commit, until the owner gives the new one to everybody.

**The assistant** goes the same way, with less. It works with the person's data and never changes a tile. Its commands run without a network, as the user `quiet`; the command of a project runs as that project's own user. It may change tiles' data, Today, routines and the notes of its own chat, and the runner puts back any other file it changed.

**A routine** is a run of the assistant that the hub starts on a schedule, each time in a new conversation with the agent. So that the person can answer it, a chat is told what routines have written there since the agent last answered, and a routine what was written since its last report. Both get it as a quotation, never as an instruction. A routine that an agent proposed runs only after the person's yes.

## 3. A script fetches what a tile shows

No AI model has a part in this.

```mermaid
sequenceDiagram
    participant Runner
    participant Script as Script, as user "script"
    participant Out as Weather service
    participant Hub
    actor Page as Every page that sees the tile

    Runner->>Script: starts it on the tile's schedule, with the secrets that tile declares
    Script->>Out: fetches
    Script->>Runner: bin/board: the tile's new data
    Runner->>Hub: PUT, with the workspace's token
    Hub-->>Page: event
```

The workspace's token never leaves the runner. The runner also counts how often in a row a script failed and since when. From that and the script's error the page says what is probably wrong and what helps first, and after a few failures it offers a message to the builder, which only the person sends.

**Without internet** every such script fails, and none of them is the reason. So when one fails, the runner sees whether it reaches `cdn.jsdelivr.net` or `github.com`, to which it sends nothing. If it reaches neither, the failure doesn't count, the tile says that there is no internet connection, and the notices say it once for all tiles. A script that succeeds, one of a device at home for example, is never asked about. With a proxy in the workspace's environment the runner can't tell, and takes the script at its word.

**A script of the person's own.** Without any agent, a person can write such a script on the page, in a tile of the kind `script`, which shows the end of what it printed. The hub checks it, hands it to the workspace and keeps nothing of it. The runner makes one commit of it, and from then on it is a script like any other. The values of its secrets are taken out of what it printed. Such a tile is for its owner alone.

**A script at home** runs in a [connector](05-building-blocks.md#the-programs), when the tile says so and the person allowed it.

## 4. A tile reads a file

A tile can name a script that reads its kind of file (`intake` in its `widget.json`), such as a duty roster.

```mermaid
sequenceDiagram
    actor Owner as Owner's page
    participant Hub
    participant Runner
    participant Reader as Tile's reader, as user "intake"

    Owner->>Hub: adds a file to the tile
    Hub-->>Runner: request: read this file for that tile
    Runner->>Reader: the file and what the tile holds now
    Note over Reader: no AI, network, secrets or database. 60 seconds and 1 MB at most
    Reader-->>Runner: new contents and what it is unsure of, or why it is no such file
    Runner->>Hub: proposes the contents
    Hub-->>Owner: this would change
    Owner->>Hub: yes
    Hub->>Hub: writes the tile's data
```

When the tile changed in the meantime, the file is read again against what it holds then. A run of the assistant can ask for the same with `bin/board data propose <tile> --file <path>`, and it waits for the same yes.

## 5. A button of a tile does something

A tile can have buttons that change something at a service on the internet, such as the volume of the kitchen's speaker (`actions` in its `widget.json`).

```mermaid
sequenceDiagram
    actor Owner as Owner's page
    participant Tile
    participant Hub
    participant Runner
    participant Script as Tile's script, as user "action1"
    participant Out as Music service

    Note over Owner,Hub: once: the owner sees which actions, hosts and keys, and allows them
    Owner->>Tile: presses a button
    Tile->>Owner: board.run("volume", { percent: 40 })
    Owner->>Hub: POST, with the session: only after a press in that tile
    Hub->>Hub: the owner? allowed? the values as declared? not too often?
    Hub-->>Runner: request: this action, and what was allowed
    Runner->>Script: starts it, with the keys that were allowed
    Script->>Out: through a proxy that knows the allowed hosts alone
    Script-->>Runner: prints the answer
    Runner->>Hub: the answer, without a value of a key in it
    Hub-->>Owner: to the tile that asked, and nowhere else
```

**The yes** is asked for once. It holds as long as the tile asks for no more: another action, host or key, or an action that only read before and now changes something, is asked for again. The runner compares what it is about to run with the same yes, so a script changed between the two gets nothing more. One press in the tile's menu switches all of it off.

**What only reads** (`"reads": true`) the tile may ask for without a press, while its owner looks at it. Out of view, or while the workspace is away, it waits. What changes something goes on only within seconds of a press in the tile.

**Nothing happens later.** An action that cannot run now is refused, and an answer is stored nowhere. Whoever the tile is shared with has neither the buttons nor what they tell, and no agent, routine or app reaches those routes.

## 6. A rule of what must fit

A person tells the assistant "every match has four cars". It makes a rule of that, a small piece of data in a fixed form (`bin/board rule add`). The hub checks it once, and the page shows the sentence, what the rule reads in the page's own words, and what it finds. It counts from the person's "Watch this".

From then on the hub hears every change of the tiles the rule reads and checks it a few seconds later, and at midnight. No agent and no workspace runs for it. What does not fit is a line in Today. A rule that can no longer be checked, because a share ended for example, says so in a notice instead. A rule is about the entries of a list. With `every` it is about days as well, each of which must have one, so that a day nobody has entered is found too.

## 7. What the assistant noted

Notes are Markdown pages in the workspace's `memory/`, a folder for each chat: a title, a kind, facts with where each comes from, and links. The assistant writes them with `bin/board notes`, which gives every fact a lasting mark. The hub keeps none of them, but for copies of what the person shows to others.

**The owner reads and corrects them.** The page asks the hub, the hub asks the runner, and the runner reads the files and answers. A change goes the same way, between two runs, and names a note by the hash of what was shown, so that nobody corrects something they have not seen.

**What only the owner can decide** comes with the list as "To check": two facts that disagree, one that is over, two pages about the same thing, and what somebody else wrote and nobody has confirmed. The first three are suggestions of an assistant. They lie beside the pages under the hash of what they are about, so that one goes by itself when its note has changed. One routine may be marked to look for them, and gets the notes only to look at: what it changed there is put back.

**Notes and tiles.** A fact's source, or a link, can be a tile (`tile:shifts`, or `tile:@mira/plan` for somebody else's), one thing in it by its id, and a stamp of what that thing held then (`tile:shifts#w2~0f3a9c1e`). When a page of notes is shown, the browser compares each such fact with the data it has anyway, and says beside it when the tile says something else by now. The person's answer goes to the assistant and names the fact, and nothing of what the tile says.

**The picture.** The page draws the notes for the board's owner alone, from the same answers, and forgets them when the picture is out of view. It stands in two places. A tile that holds notes, such as the starter Notebook, asks for it (`board.openGraph`), and the page draws it over the opened tile, with the notes in that tile's data linked in. The tile learns nothing of the assistant's notes: it is only told which of its own notes to open. Everybody is to have that tile: a new board is suggested it first, and the hub puts it on a board from before once, when its person next opens it. The tile Memory, which older boards have, shows the assistant's notes by themselves and holds nothing. Where each page stands follows from a rule, so the same notes always give the same picture. How far a kind of tile may go is said in one place, which hub, runner, `bin/board check` and page all read. The kind of the tile Memory reaches its owner only, so every way of sharing refuses it.

**Showing a note to somebody.** Two things apart from the notes say who sees what: a right in `hub.sqlite` (owner, entry, person, the hash of the words) and a copy of exactly those words in the owner's file, which can be read while the owner's workspace sleeps. Nothing in a note says who sees it, and nothing an assistant writes makes a right.

```mermaid
sequenceDiagram
    actor Owner as Owner's page
    participant Hub
    participant Runner
    actor Other as The other person's page

    Owner->>Hub: show these entries, from a page with this hash
    Hub-->>Runner: that page, please
    Runner->>Hub: the page as it is now
    Hub->>Hub: still that hash? then copies the words and makes the right
    Other->>Hub: reads the copies: each fact and link only with a right to it
```

When the owner corrects such a note on the page, the copy follows. What an assistant changed is found by its hash, and the page asks. After each run, and when a workspace is back, the hub looks whether what is shown still exists, and takes away what does not. What the other person links to it is a line in their own notes. [More for operators](../operator-guide.md#notes-shown-to-others).

## 8. A workspace falls asleep and wakes

Most of a server's memory is workspaces that are awake, so one stops when nothing needs it.

```mermaid
sequenceDiagram
    participant Hub
    participant Runner
    participant Provisioner
    actor Owner as Owner's page

    Note over Hub: no page open, nothing running, nothing due for a while
    Hub-->>Runner: get ready to sleep
    Runner->>Hub: ready: schedules ended, everything uploaded
    Hub-->>Provisioner: stop it
    Provisioner->>Runner: docker stop
    Owner->>Hub: opens the board, which is there at once
    Hub-->>Provisioner: start it
    Runner->>Hub: connects, and gets what waited
```

A page, a message, a routine or a refresh that is due, something sent to a tile whose script takes it, or a question of a viewer's that the hub cannot answer from what it holds starts it again. If the memory for workspaces is used up, the one that has been without an open page the longest is stopped first. A workspace on its person's own computer never sleeps.

## 9. A tile goes to somebody on another server

```mermaid
sequenceDiagram
    actor Owner as Owner at tilee.app
    participant A as tilee.app
    participant B as mira.example
    actor Mira as Mira at mira.example

    Owner->>A: share Budget with mira@mira.example
    A->>B: GET its card: key and build
    A-->>Owner: this tile, this person, this server: is that right?
    Owner->>A: yes (a code that works once, for exactly this)
    A->>B: offer, signed
    B-->>Mira: somebody offers you a tile
    Mira->>B: takes it
    B->>A: accept, signed
    Mira->>B: looks at it
    B->>A: read, signed
    A->>A: may that server read this share now?
    A-->>B: page and data, signed
```

The owner's server decides at every `read`. When the owner stops, it answers `gone` from that moment. [Between servers](../between-servers.md) has every message and every check.

## 10. The hub starts again

After an update, a crash or a power cut:

1. **Databases are whole.** SQLite takes back what was not finished.
2. **Files are whole.** A folder that was being replaced is the old one or the new one. If the cut came between the two, the old one is brought back.
3. **Long work goes on.** What takes many steps, such as deleting an account, begins with a mark in the database. Whoever finds the mark goes on where it stopped.
4. **Runs are known.** The hub reads from the accounts' files which runs wait and which were going. The runners come back by themselves and tell on. A run of which nothing was heard for five minutes has failed, and its person is told so.
5. **Nobody comes back at the same moment.** A hub that stops tells every page a time of its own to connect again, the further apart the more pages there are. Runners draw a time of their own and heed the hub's `Retry-After`.
