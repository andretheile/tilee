# 5. Building blocks

From the outside in: [the programs](#the-programs), then [what the hub is made of](#inside-the-hub), [the workspace](#inside-a-workspace) and [the page](#the-page), and last [how storage works inside](#inside-storage), because everything stands on it. [What is built](#what-is-built) says how far the move to Rust is.

A section says what a part is for, what it offers and what it hides. How it does it is told by its code.

## The programs

```mermaid
flowchart LR
    Page["<b>Page</b> and <b>tiles</b><br/>in the browser"]
    subgraph Server["A server"]
        Hub["<b>Hub</b>"]
        Picture["<b>Picture</b> program,<br/>one for each picture"]
        Embed["<b>Embedding service</b>"]
        Provisioner["<b>Provisioner</b>"]
        Gate["<b>Link</b>"]
        subgraph Workspace["A workspace, one for each person"]
            Runner["<b>Runner</b>"]
            Helpers["<b>Workspace</b> program:<br/>start, services, helpers"]
            Agents["Agents, scripts,<br/>PostgreSQL"]
        end
    end
    Connector["<b>Connector</b> at home"]

    Page --> Hub
    Hub --> Picture
    Hub --> Embed
    Provisioner --> Hub
    Runner --> Hub
    Runner --> Helpers --> Agents
    Provisioner -.->|"makes, stops, starts"| Workspace
    Gate --> Hub
    Connector --> Hub
```

| Program | What it is for | Where |
|---|---|---|
| **Hub** | Accounts, boards, tiles and their data, sharing, chat, routines, galleries, messages. It answers for the page and, on a second port, for the tiles. It runs no agent and no git | `crates/hub` and the crates below |
| **Page** | The board as people see it | `shell/` |
| **Runner** | A workspace's side of the hub: uploads the board, runs agents, scripts and jobs | `crates/runner` |
| **Workspace** | What a workspace's container is made of: its start, and the only way from one of its Unix users to another | `crates/workspace` |
| **Connector** | The runner on a computer at home. It runs the scripts of the tiles its person allowed, each reaching only the addresses given for it, so that a tile can read a device there. No repository, agent or database | `crates/runner` |
| **Provisioner** | Makes, stops and starts workspaces for the hub. The only part that holds Docker's socket | `crates/provisioner` |
| **Ready server** | Sets all of this up on a computer that has only Docker, and looks after it | `crates/ready` |
| **Installer** | Tilee Server, a program for a Mac, a Windows or a Linux computer at home: sees to Docker there and shows the ready server's questions in a window, on Linux in the browser, to set it up, and tabs to look after it | `crates/installer` |
| **Link** | Lets a further machine's provisioner and workspaces reach the hub as if they stood beside it | `crates/link` |
| **Picture** | Draws one picture from a stranger anew and ends, so that a file made to harm a decoder meets nothing of the hub's | `crates/pictures` |
| **Embedding service** | Turns texts into vectors, for search by meaning, with a small model | `crates/embed`; the model is named in `embed/` |
| **AI at home** | `tilee-ai`, for a computer with a graphics card: fetches llama.cpp and a model that fits, starts it, and answers what the hub asks. Everything it fetched stays on that computer, so the next start needs no internet. It runs on Windows, macOS and Linux and calls the hub, never the other way round | `crates/ai` |
| **Speech service** | Turns what somebody said into words, for speaking to the assistant and the builder. Python, with a small model | `speech/` |

Beside the programs:

| Folder | What is in it |
|---|---|
| `workspace-template/` | What a new workspace's repository starts from: the agents' manuals, `bin/board` with which agents and scripts talk to the runner, example tiles |
| `gallery/` | The starters, ideas in words, the copy of the shared gallery |
| `docs/test-vectors/` | Cases of the rules that exist in two languages, which both are held to |
| `docker/`, `compose*.yaml`, `scripts/` | Images, how they are put together, an operator's commands |
| `tools/` | Publishing from another repository, the deployer of a stage, checks by hand |
| `e2e/` | Tests from outside: the API, the browser, whole Tilees, the operator's scripts |
| `eval/` | The benchmark for agents, and the hub under load |

The hub runs as a server with accounts, or on a developer's computer without any (`pnpm dev`). The second is a server with exactly one account ([decision 11](09-decisions.md#11-a-hub-without-accounts-is-a-server-with-one)), whose board is a folder on that computer.

## Inside the hub

```mermaid
flowchart TB
    Hub["<b>hub</b><br/>the program and its admin commands"]
    Areas["<b>Areas</b><br/>entry, sharing, day, tiles, gallery,<br/>chat, talk, workbench, meaning, speech, model, boards,<br/>workspaces, channels, scripts"]
    Common["<b>What every area uses</b><br/>kit, web, mail, net, storage"]
    Parts["<b>Parts that know one thing</b><br/>views, sites, history, search,<br/>servers, events, document,<br/>check, zip, pictures"]
    Ground["<b>Ground</b><br/>rules, clock, disk, sqlite, log"]
    Hub --> Areas
    Areas --> Common --> Ground
    Areas --> Parts --> Ground
```

**An area knows the ones below it directly, and tells those above it only that something happened** (`tell` in the [kit](#kit)). There are no cycles, and no area has another one's tables.

### Hub

`crates/hub` is the program. `areas.rs` puts the areas together and is the one place that knows them all; `page.rs` fills the page's document for whoever opens it, and lets search engines show the hub's own pages where the operator wants that. `tilee-hub admin` is the operator's command line, a process of its own that works beside the running hub and also while that is stopped. An account's archive is written and read here, but what of an account is in one, what is left out of it and what an import brings back says each area for its own part.

| Offers | Hides |
|---|---|
| `Hub::start`, `Hub::stop` | In which order the parts begin and end, and what is still said to who is connected |
| `admin`: a command of an operator's | The commands, which each area gives as it gives its routes |
| An account's archive, for the scripts that move or keep a workspace | How far an archive is believed: only what this server signed for the same account brings everything back as it was |

**The trial** (`crates/trial`) is the same hub as a program for the [tests from outside](08-concepts.md#tests): it holds many hubs in one process, with a clock that can be set and rounds that can be asked for. No image has it.

### Areas

Each is one crate with a subject whole: its service, its SQL, its timers and its routes. This is their order, from the top; one of them uses those further down.

| Area | What it is for |
|---|---|
| **apps** | The AI apps of other makers that a person let use their board: how one is let in, and the tools it then calls |
| **entry** | Who somebody is: signing in by password, passkey, identity provider or code; accounts from the first visit to their deletion, page accounts, administrators |
| **sharing** | Who sees what of whom: lists, links, pages, notes shown to others, questions to the people a tile is shared with and their wishes, tiles between servers |
| **day** | Today, routines, and the rules of what must fit |
| **tiles** | All that is served at the tiles' origin: their documents, the scripts they load, the picture behind a board, sites, the files and pictures that a workspace gives, and what somebody sees of a tile before they have it |
| **gallery** | The library of tiles, ideas, copies, galleries elsewhere, and the searches in it |
| **chat** | Agents, conversations, runs, their sign-ins and models, playbooks |
| **talk** | The plain chat: what a person talks about with a model of the server, without an agent and without their board |
| **workbench** | What a workspace does at its person's wish: secrets, connectors, scripts, queries, jobs, actions, projects, mailbox, publishing |
| **meaning** | Search by meaning: which of a person's tiles and which things of the library answer what somebody asks for in their own words |
| **speech** | The words of what a person says to the page |
| **model** | The models that the server has itself, open ones and paid ones, for the agents of its workspaces and for the plain chat |
| **boards** | What is on a board and what a tile holds. Its `write` is the only way a tile's contents change, whoever writes. Whether a board lives on the hub or in a workspace is known here alone |
| **workspaces** | The connection to a workspace: asking it for something, whether it is there, sleeping and waking, making one, on which machine, connecting one of a person's own, and removing the one of an account that is deleted |
| **channels** | Telling a person something outside the page. Whoever wants to does not know whether it goes by mail, Telegram or notification, nor of queues and second tries. What a person writes to their assistant in Telegram comes in here too |
| **scripts** | The scripts that tiles load from the two code hosts, which the hub fetches once, keeps and serves itself |

Who may see or change a tile is asked of [storage](#storage) and not of another area.

### Scripts

`crates/scripts` has the scripts that tiles load from jsDelivr and cdnjs. A tile names a script by its address there, and the hub gives it to the tile from its own origin, under the same path. So the code hosts never hear who looks at a tile, and a tile goes on working whatever becomes of them. Chart.js and its adapter for dates are in the hub itself (`carried/`), and the builder is told to take those: so a tile with a chart can be built on a server without internet.

| Offers | Hides |
|---|---|
| `board`: these are the pages of an account's board; what are they missing? | What pages name, which of it is there, the queue in which accounts take turns, what a script loads in turn, when something is tried again |
| `shown`: somebody is shown this page of somebody else's | That it counts for bounds of its own, and never for the person's own tiles |
| `find`: the script at a path | That one which is being fetched is waited for. Nothing is ever fetched because of a request, as anybody can make one |
| `block`, `unblock`, `report`: for an administrator | That the same bytes are blocked under every path, also one that is fetched later |
| `Unread`: news that nobody ever said what a board names | The round every hour, in which what nobody names any more goes |

### Gallery

`crates/gallery` has what tiles are made from. One gallery comes with the product, in the folder `gallery/`; an operator may name others by their addresses.

| Offers | Hides |
|---|---|
| `routes`: the library for the page, for a builder's run and for a workspace that brings a copy of a tile | What is in the list and what is not at this moment, that the list is made once for everybody and made anew when something changed, that a copy is offered only as its owner was shown it, and how often an account may have one looked through |
| Nothing for a newer version of something taken: a tile on a board says it itself, and so does the list of notices | What a version changes, and whom a change concerns |
| Nothing for a take or an update: a person asks for both through the routes | That nothing comes on a board that its person did not see as it is now: the version, a stranger's script, the project, what their assistant is to follow. That an idea is judged once more just before, and that an account takes one thing at a time. That the workspace has the project of packages before the tile that runs it, and that a project does not stay without its tile. That a tile somebody changed keeps it when they say so, and that they see it so before |
| Nothing for the chat: the gallery fills in what that asks of it | Which ideas are gone, so that no assistant follows their instructions any more, and which tiles others get too |
| `routes`, for looks: those of the galleries and those that people share here, for the page | That taking one is one change of the board, which writes the look's file and puts it on. That whoever takes one was shown the very version, and is asked before a look they changed is replaced. That what a person shares is written from the values of their look and from the words they typed, and never copied from its file, and that a look with CSS stays with its person |
| `previewed`: the page at the address of a preview | For whom the address was made, and that it shows nothing once they signed out or there is another version |
| `visited`: the page of a starter or an idea at the address that visitors without an account get | That only a server where anybody may make an account shows them anything, and that nothing of the people here is among it |
| Nothing for the galleries that the hub follows: they are there once a `Gallery` is made | When each is asked and for what, that a stranger's files are judged before anything of them is kept, that an idea or a look stays when its newer version is not taken, and that a gallery without looks is none that failed |
| Nothing for the proposals to the product's gallery, which a server with the gallery's app at GitHub has: people make them and administrators send them through the routes | That its person says yes to a folder, or for a look to one file, with nothing in it but what they saw, by its hash, and that it leaves the server only when an administrator sends it. That its version there is the gallery's own, which the gallery says when somebody proposes, because others put versions there too. How a send that broke off is gone on with, what is asked at GitHub and when, and that no key and no token is ever told |
| `take_down`, `lift`: an administrator takes something from everybody, or gives it back. A `Subject` is an account, a script, a gallery or anything the library shows | In which table that stands. That it is noted beside the database too, and is taken down again when the database comes back from a backup that does not know of it |
| `forget`: an account is deleted, in the change that deletes it | What still named it |
| `commands`: `library`, `mirror` and `galleries` for an operator | That what strangers wrote does nothing to a terminal |

### Tiles

`crates/tiles` answers at the tiles' origin. That origin is another site than the page's, so that a tile, which may be made by anybody, is never a part of the page for a browser. Nobody is signed in there. An address says what it leads to and for whom it was made, and whether they may still see it is asked every time.

| Offers | Hides |
|---|---|
| `serve`: everything at the tiles' origin, with what other areas have there | What a browser may do with an answer, whoever gives it: a refusal, or an answer that forgot to say it, has the sandbox of a tile. Nothing is opened as a page of its own |
| `routes`: what a person and their workspace ask for at the page's origin | How the picture behind a board is checked, kept and shown to those who see the board. How a site comes in whole, that a new version takes the place of the old one in one step, and how much there may be of them. How a file is given to the person or a picture to a tile, and what becomes of it |
| `is_host_of_a_site`: whether a name is the host of a site | Which site an operator gave a host of its own (`commands`), and that such a host has this site and nothing else |
| `to_others` and `backdrop`: what a board, a page or a link shows of somebody else's tiles, and the news `ShownAnew` | That a tile looks different when its pictures or its site are others, and that a site has an address for everybody only while everybody sees it |

What it does by itself: a tile's document is made from the board as it stands for the one who looks, in the look of the place where it is shown, and a browser that has it already is only told so. Whoever asks too often waits, by account or, for strangers, by where they come from.

A **site** is a folder of files that a workspace publishes, with a page of its own for a beginning. Its owner sees it on their board at an address made for them. Everybody sees it for as long as a tile on its owner's page shows it, which is asked at every request. It runs in a sandbox without an origin, under a host of its own too, so that it reaches neither the page nor another site. How its files are kept is in `crates/sites`, which the old hub uses as well.

A **given file** is for the person, whom an assistant names it to in the chat, or it is a picture of a tile, which the tile's page knows by a key and which is kept for 30 days when the tile is removed, so that a restored tile has it again. Nothing is believed that a workspace says of it. What can be refused is refused before any of it is read, and it goes to the disk as it comes. What begins like a picture is drawn anew by a program of its own (`crates/pictures`), in turns between the accounts, and only what that drew is ever shown. Everything else is something to be saved, which no browser shows. Its address is made for the one who looks, and stays the same for an hour, so that a browser can keep the picture and the document that names it.

A **preview** is a tile that somebody sees before they have it. The gallery says what is at such an address and for whom it was made, and the page around the frame answers the tile with its example, so there is nothing in it of whoever looks. A person sees it in the look of their own board, and nobody keeps it. Visitors, who are shown some where anybody may make an account, all see the same, so anybody may keep it for a day.

### Apps

`crates/apps` stands above all other areas. An app gets in by OAuth, and then calls tools by the Model Context Protocol at the one address `/api/mcp`; its token opens nothing else.

| Offers | Hides |
|---|---|
| `routes`: everything there is for apps, or nothing on a server that lets none in | How an app says who it is, what its maker's document may cost to read, codes, tokens and how each of them ends, both ages of the protocol, and the tools |
| `Assistant`: what the apps need of the chat, which answers for an app as for its person | Which app may read which answer, and how long a call is held |

A tool asks the board's own routes, inside the program. So whatever holds there holds for an app, and an area says with each route whether apps may use it (`Who::READING_APP`, `Who::WRITING_APP`). What an app may do besides is never more than what goes on: while a run of an agent works for the person, their apps do only what that run may do, because an app may be the very one that the agent uses.

### Entry

`crates/entry` knows who somebody is and what an account is, from the first visit to its deletion.

| Offers | Hides |
|---|---|
| `routes`: every way in, one's own account, page accounts, and what administrators do about all of them | Which ways in there are. Each ends in the same function, which begins the session, so what holds for a sign-in holds for all of them. How a password, a passkey, a provider's word or a code is checked; that a wrong one costs the same time and gets the same answer whether there is such an account or not; and how often one may try |
| `commands`: the same for an operator on the server itself, who may do more | That the page and the command refuse the same in the same words, as both ask one place |
| `add_person`: a person's account in one step, for a server that a test runs | That it comes from an invitation, and how its number is drawn |

Everything else it tells as news of the kit, or as a change of what the kit has: that an account is suspended, that it is being deleted, that it is gone. An operator's command is a process of its own, so the hub looks every few seconds whom one suspended or marked, and tells it then.

What is decided between accounts is decided in one change of what is between them: that an invitation is used once, that a handle is one account's alone, who manages a page account, how many more people a server takes.

A **deletion** is one row, written in the change in which it is decided. From then on nobody can sign in to the account and nobody sees it. All the rest goes on by itself, one step after the other, also after the hub ended in between: agents are signed out, the workspace is given up, tiles and files go, and the name is taken out of what others have. At last the files of the database are written anew, so that nothing of it is left in their bytes. The handle stays nobody's for a year, which also holds when the database comes back from a backup.

A **page account** has no way in of its own. Those who manage it act for it from their own session, and it is asked at every request whether they still may.

### Sharing

`crates/sharing` has who sees what of whom, and what follows from it. Whether somebody may see a tile is not asked here but of [storage](#storage), by every area alike.

| Offers | Hides |
|---|---|
| `routes`: lists and whom a tile is shared with, links, an account's page, notes shown to others, the people of a tile, questions, wishes, and tiles between servers | What ends with a change. When a share, a list or a tile goes, so do the answers, the marks, the open pages and the questions that hung on it, in the same step. Who is told what, and that a guest is told nothing that names somebody |
| `page_document`: what the page's document needs to know of whoever opens a page or a link | Which sites its frames may come from, and that a page that is not there looks like one that nobody may see |
| `commands`: the other servers, for an operator | Keys, signed messages, second tries, and what an official build is |

All of it is decided between the accounts, in one function on the directory's thread with the owner's published board at hand. One way changes something there: it makes the change, looks at what follows from it, and tells pages and phones once all of it is kept. So nobody sees a tile for a moment longer than its share lasts.

A tile can know its people: their names, what each of them marked, and who changed it last. The owner switches that on for one page, by whoever made that page. It ends by itself when the page is somebody else's. Whose page it is the hub knows from its own record of what was taken and published, and never from what the tile says. As long as that record is on its way, the switch waits.

A question to a tile's people is settled here too. It goes to their bell and their phones, is reminded of by each one's own clock, and enters what was agreed into the tile with the right that its asker has at that moment. One that an assistant prepared goes to nobody until its person sends it.

The other way round, whoever has a tile can wish for a change of it. The wish goes to the tile's owner alone and starts nothing. When the owner has it built, the area boards withholds the tile: it keeps what the others had of it, and the page hands the wish to their builder. It is in the tile once the owner gives the new version to everybody.

### Day

`crates/day` has what a person's day brings. All of it is on the board that a page gets, or at routes of its own, so that other areas ask it for next to nothing.

| Offers | Hides |
|---|---|
| `routes`: Today for the page, an assistant's run, a workspace's scripts and an app; routines; the rules of what must fit; and the order in which a board stands for a day | What is over by the person's own clock, what of several lines is one, and that nobody reads a line of a tile that they see no longer. Which lines go to a phone, when, that each goes once, and how many go in a day. When a routine is due and whose turn it is, why one is skipped, and how often a tile may ask for its own |
| `zone_changed`: a person's days begin at another time | What goes by their days |

A rule of what must fit ("Every match has four cars") is data that an assistant writes once and the hub checks alone, with neither an agent nor the person's workspace. It is looked at a few seconds after something that it reads was changed, and when a day begins. Which tiles whose rules read is in memory, by tile, so a write to a tile that no rule reads costs one look into a table. The rules read each tile with the right that their person has at that moment. When one can no longer be checked, the person is told, as its silence would read as if all fitted.

A routine is something that the person has their assistant do by itself, at its times or when its tile asks for it. What one does and may do is the person's to say: what an agent makes or changes of it waits for their yes, and anybody may take something away. One run of a routine goes at a time. One that comes due meanwhile waits for its turn, and the chat then has its run as it has any other. The day says to the workspaces when the next one is due, so that one that sleeps is awake by then.

One routine of a person may put their board in order for the day. Its run reads what the hub knows of each tile, never what a tile holds, and sends the tiles in an order. What waits for the person stands first, whatever the run would have. The order is a text of Today and ends with the day: it changes nothing of the board as its person laid it out.

### Meaning

`crates/meaning` finds what somebody asks for in their own words among their published tiles and in the library. A server without the embedding service (`EMBED_URL`) has none of it, and searches go by the words.

| Offers | Hides |
|---|---|
| `near`: what answers this request, the best first, or that this cannot be said by meaning now | The service and its model, how close is close enough, and that a search waits 2.5 seconds at most |
| `Library`: what whoever has the library tells of it, and `library_changed` | When something is read again, and that nobody is shown what is gone in the meantime |

What it does by itself: it keeps a vector for every published tile and everything in the library. One text after the other goes to the service, behind all else, and only when it is another one than before. After the start of the hub, and when the service has another model, it looks at one account after the other. While the service is away it asks again after 5 seconds and then after longer and longer, up to 10 minutes. The tiles of an account are compared for that account alone, and no request and no text goes into the log.

### Speech

`crates/speech` gives the page the words of a sound (`POST /api/speech/words`). A server without the speech service (`SPEECH_URL`) has none of it, and the page then shows no microphone.

A conversation by voice is the page's. It opens the microphone in the person's turn alone, cuts what it hears into phrases at the pauses, and sends each phrase to the hub as soon as it is over. What comes back is a message like any other, with a mark that it was spoken, by which the agent knows that a word may be misheard and that its answer is read aloud. The device's own voice reads the answer, and none that speaks on somebody's servers. The hub holds a sound only while the service listens to it: it is never stored, and neither it nor its words go into the log.

### Model

`crates/model` lets the agents in the workspaces, and the plain chat, ask the models of this server. Each is in one of three places: in a program that whoever runs the server chose (`MODEL_URL`), on a computer that an administrator connected on the page, mostly one at home, or at the company that made it, paid through OpenRouter. What it speaks to agents is what most programs for models speak, so no agent is tied to it.

| Offers | Hides |
|---|---|
| `Models::offers`: the models that an account may use, the first of which it has until it chooses; `Models::offered` and `Offers::wanted`: the one that it chose, or why it cannot have that. Each says its own name, what people here call it (`Offer::called`), where it is and how it stands. `OfferChanged` names the accounts for which something of it is not as it was | Who may use which model, that computers come and go, and what somebody has spent. No other area works this out |
| `Offer::with`: what a run needs to ask the model | How much of a conversation fits, how long an answer may be, and what the model is called where it runs |
| `Models::speaks`: goes on with a conversation, and says the answer piece by piece as it comes | What of a long conversation still fits, how a model is told to think or not, and how each program for models says that it thinks |
| For administrators: `shown`, `expects` (the code for a computer), `priced`, `finds` and `adds` (a paid model), `limits`, `calls` (another name for a model), `takes_key` and `keeps_key` (the provider's, kept only once it said that it is one), `keeps_to_chosen`, `gives`, `removes`, and `ModelsChanged` | How a question gets to a computer that nobody can call, how its answer comes back in order, and when it counts as away. Which models of the provider an agent can work with, and how the key is kept |
| Its routes, which ask the chat for whom a run acts by the key it brings | The program and its key, whose turn it is ([decision 28](09-decisions.md#28-a-short-question-does-not-wait-for-a-tile)), that a line now and then keeps a long wait alive, what an answer cost, and what the program says when something is wrong |

To the chat it is an agent of its own, `server`, beside the ones that people sign in to. The runner says whether the program for it is in the workspace, and this area which models the account may use. The chat, the plain chat and the first visit each hear `OfferChanged` and tell their own pages, so an administrator's change reaches every open page at once. That somebody waits is said the same way: the plain chat hears it from the answer that it asked for, and the chat as `RunWaits`. The hub keeps nothing of what is asked and answered, but for a paid model what it cost, and the log says only that something failed and with which code.

### Plain chat

`crates/talk` is a person's plain chat with the server's model ([decision 24](09-decisions.md#24-the-plain-chat-is-a-page-of-its-own)): their conversations, and the answers as they are written. No agent and no workspace has a part in it.

| Offers | Hides |
|---|---|
| Its routes and an event stream of its own, for the page at `/chat` | That an answer goes on without anybody looking and reaches each of a person's devices whole, also one that comes in the middle; that a conversation has one answer at a time; how a conversation gets its title; how many there may be and how long |
| Conversations for the assistant in the chat of the board, which alone may look for one and read it (`bin/board chats`). Which runs are its is told as the area is made | |
| What of it is in an account's archive | |

The conversations are the person's who signed in, also while they act for a page account. They are in the account's own database, and nothing of what is said is in the log.

With `BOARDS=off` a server is this chat and nothing else ([decision 29](09-decisions.md#29-a-server-can-be-just-the-chat)). It is one setting that a few places ask. The hub sends every address of a board to `/chat`, and its document says `<meta name="boards">`, by which the page knows which words, settings and ways to leave out. New accounts get no workspace, and their first visit is put off (`later` in `onboarding`). Once there are boards, both begin when the person opens their own.

### Workspaces

`crates/workspaces` is the hub's side of the workspaces. A workspace's runner connects to the hub, never the other way round, and the hub asks on that connection. The provisioners of the server's machines connect the same way, on a socket of their own that no network reaches.

| Offers | Hides |
|---|---|
| `ask`: has a workspace do something, and hears how it went; `ask_for`: a question with an answer of its own form | Which connection it is, that a runner connects anew in the middle of it, how long an answer may take, and what a runner may say |
| `Trigger`: what is asked, in the form that the [rules](#parts-that-know-one-thing) have for its kind and that the runner reads | That nothing a trigger carries is kept |
| `Trigger::known_as`, `gives_up`: the page is told of something before the workspace is asked, or though it never is | That the page hears how it went under the same id in any case |
| `is_there`, `can`, `status`; `takes_what_waits`: whether what waits for a workspace is done some time | What is remembered of a workspace, and since when |
| `keeps_awake`: an area says what an account needs its workspace for, now or soon | Whether a workspace sleeps, and when it is stopped or started for that. No area is asked by its name |
| `Trigger::wakes`, `wake`, `is_awake_for`, `page`: something needs a workspace that may sleep, and waits for it or not | That it wakes, who else waits for it, a stop that is taken back, another one that makes room for it on a full machine, who hears that it did not wake, and when it is tried again for what came due |
| `Arrived`, `Left`: news that a workspace came or went | That these come in their order, whatever two connections do at the same moment |
| `make`, `setup`, `SetupChanged`: has the server make a workspace, and says where that is | Jobs, provisioners and machines: which machine has room, what is tried once more, what a restart left half done, and the token that each try brings |
| `making`: whether the server makes workspaces for those who join, and how many places are left | The settings, and who takes a place: an account with a workspace, an open invitation, a workspace that is being taken away |
| `pairing`, `Paired`: what a person chose for their board, a workspace of their own or one that they ask the server for, and that theirs was connected | The token of their own one, that whoever has only their session makes none, the mail when it is first used, how long somebody waits for one of the server's, and what is taken back when it does not come |
| `MovedToHub`, `RequestEnded`: news that an account has no workspace any more, or gets none after all | Which of the many ways it came to that |
| `leave`, `left`: removes the workspace of an account that is being deleted, and says in how many days nothing is left of it | What is still done to it, which machine has it, how long that keeps the files, and that an administrator is asked where no machine does it |
| `removals`, `removed_by_hand`, `RemovalsChanged`: what waits for an administrator, who says when it is done | That nobody can say so while a machine still lists it, and that a machine may have done it after all |
| `notices`: what there is to say of workspaces in the list behind the bell | That one that sleeps is no trouble, and which try to make one still counts |
| `believed_since`, `Trusted`: whether a workspace is believed when it says that it runs with separate users | Who says so, and that this begins anew with each token |
| `listen`: the socket for the provisioners of the server's machines, with what answers there | What a provisioner may say, and which of an operator's commands a machine's scripts may use |
| `commands`: what an operator does about workspaces on the server itself | That the running hub is another process, and notices it |
| `Lines`: the same connections for another kind of runner, such as a connector | |

A job for a machine is a row in the database and nothing else: one function looks at all of them and does whatever is due, after everything that happens and every few seconds. So it makes no difference whether the hub was restarted meanwhile.

What becomes of a workspace that sleeps or wakes is decided in one place too, on the directory's thread. A page that opens, a runner's yes, a machine's answer and a time that is over so come one after the other, and each finds what the one before left. A test throws dice over all of these, and looks whether anybody is left waiting.

The commands `sleep`, `wake` and `busy` need what only the running hub knows. They ask it on a socket in its data folder, `running.sock`, which nobody can open but the user that the hub runs as.

### Channels

`crates/channels` tells a person something outside the page. Whoever has something for them says it once, in the step in which it happened, and says what it is and not how it gets there.

| Offers | Hides |
|---|---|
| `tell`: a message to a person, on the ways chosen for it or wherever they let their assistant write | What each way makes of Markdown and of a long text, the day's limit by the person's own clock, queues and second tries, a device that is gone |
| `lists`: an area says what waits for a person, what is broken and what is new for them | What a person has read and put away, how long that is kept, the order. What waits longer than two minutes is told on their devices, several things as one |
| `hears`: the chat takes what people write to their assistants in Telegram, and answers what they are told at once | Whose chat it is, a message that comes too late or while the workspace starts, that none is passed on twice, and why one was not, in the person's language |
| `ask`: a question to a person in Telegram, with a button for each answer; `asks`: the area that has the questions says what one says, and does what a press is for | That its words are made when it goes, whose press it is, that two of one person come in their order, and somebody who presses without end |
| `files`: the area that has the files that assistants give says what one is called, and brings it. `Message::with_files` takes them along | What becomes of a file on each way, that a file never holds up a text nor makes one go twice, and turns between accounts |
| `show_line`, `reaches_phone`: a tile's line for today on a phone | How the hub frames it, and that nobody puts a link into it |
| `TileChat`, `tile_chat_removed`, `address_of_topic`: a chat about a tile, and its topic in Telegram | That a person is asked before one is made, when it is made, renamed or made anew, and what becomes of it when an archive replaces the chats (`archive`) |
| `Remark`: news that there is something to read on the board, such as why a message did not arrive | |
| The routes of Settings, Notifications, and of the bell | Whose browser a device was before, how a code pairs a chat, and what strangers are told |

### Chat

`crates/chat` has an account's agents do what a person writes or a routine wants, and keeps what comes of it. An account has one run of the assistant and one of the builder at a time; what comes meanwhile waits. Everything that a run is stands in the account's own database, so a hub that starts anew goes on with the runs that went. Two things are known in memory alone, as they live for minutes: a sign-in, whose code is encrypted for the person's workspace and kept nowhere, and a check of an agent.

An agent remembers its conversation, and nothing that happened beside it. So a run is told with its prompt what routines wrote there since its agent last answered, what other people decided meanwhile, and, once in an agent session, which tile the conversation is about; a routine is told what was said to its last report. An assistant hears each time how its person wishes it to be, which the workbench keeps. All of that is looked up when the run goes, not when it is asked for.

A playbook is what the builder wrote for the assistant about a tile. One that is on is only in the workspace. One that its person switched off is kept by the hub as they read it, and the workspace deletes it. Until it did, the assistant begins nothing, so that no run follows what is off.

A check finds out whether an agent can get at the login of its own program. The workspace tries it with two short runs, one like the builder's and one like the assistant's, and reports what came of them. Whether the assistant's got out to the internet the hub sees for itself, by an address that only this check knows. What was found counts for as long as the agent is run in the same way.

What happens to a person's workspace, their connectors and their board stands in the conversation with their assistant, although nobody asked. Behind their bell the chat has the sign-ins that ended or will within three days, new contents of tiles that wait for their yes, and the playbooks that went off because their idea is gone.

What a run changed in tiles, and what it proposed for them, stands under its answer. The boards tell both as news on the thread of the change, and there the chat asks at once for its own change of the run. So it is kept before anything that the run does next, and an answer never lacks what came just before it. Whether a change can still be undone is asked when a page reads the answer, and is kept nowhere. What a tile's own script read in a file for a run is proposed the same way, but by the workspace and not by the run, so that no agent can say that a script read something.

An agent can propose a change of its person's settings, ask for a key by its name, and hand over a page of the settings (`settings/proposal.rs`). The chat checks such a proposal and keeps it, and changes nothing: a person's yes is their page setting exactly what it showed, by the routes that the settings themselves use, and then telling the chat. So a proposal can never do more than the person could, and each setting has one way to be changed. Of several proposals about one setting only the newest waits.

| Offers | Hides |
|---|---|
| `start`: has the assistant do a routine, or says why no agent can now | Whose turn it is, which agent and with which model and how much internet, in which chat it answers, a run's token, a workspace that is away |
| `takes`, `answering`: what a person says to their assistant from elsewhere than their page, such as through an app, and the run that answers it | That it is taken once, that a workspace sleeps, what is a command of the hub's own |
| `underway`, `at_work`, `stop`, `withdraw`: what waits and goes, and its end | That a workspace may not answer, and that a run of which nothing is heard is given up |
| `stands`, `report`, `writers`, `is_for_the_board`: what is known of a run by its id | How runs, messages and answers are kept |
| `notice`, `notice_of`, `welcomes`: a line of the hub's own in a conversation | |
| `offers`: ideas of the gallery under an answer of the builder | |
| `signs_out`: has an account's workspace sign all agents out, if it is there | Which are signed in, and waiting until it did |
| `keeps_from`: where apps from outside find the server's tools, which are not for the agents here | How an agent could come by them, and that every run says it to its workspace |
| `lets_build`: lets a person's agent build for them, or no longer | In which accounts it does, and that what it still builds ends |
| `playbook_came`, `playbook_of`, `asks_ideas`, `ideas_changed`: the playbooks that come with an idea of the gallery | What their person said to one, which are off, and that one goes off when its idea is gone or hidden |
| `asks_offered`: where the gallery says whether a tile is in it | Which tiles the builder changed, and how many of them an answer names |
| `shows_files`: where the tiles say which files an answer names, and where a session finds them | Where such an answer is shown, and that each page hears the addresses of its own session |
| `was_led_here`: whether somebody who came to the tiles' origin was sent there by a check | Which checks go, and what each found |
| `asks_routines`, `asks_settled`: where a later area says how a routine stands and on which ways it tells its person what came of it, and what came of questions to others | What an agent was told already, how much of it there is room for, and that nobody hears what another tile's routine wrote |
| `Ended`: news that a run is over, with its answer or why there is none, and on which ways its person was told | What its agent said on the way, and what is told a person of a run that was not started as they chose |
| `SignedIn`, `Wrote`: news that an agent is signed in, and that a person wrote to one | |
| `commands`: how an account's agents stand, for the scripts of whoever runs the server | |
| `archive`: what an account's archive has of the chat and of its agents | What of a message only this server knows, that an agent's session goes with its login alone, and what an agent may reach in a copy |

### Kit

`crates/kit` is what every area uses, so that none has an answer of its own to the same question. An area is made with the `Kit` and gives its `Routes`; the example at the top of `crates/kit/src/lib.rs` is a whole one.

| Offers | Hides |
|---|---|
| `Routes::at`: a route, and who may use it | How a cookie or a token becomes a `Caller`, and what is refused before an area hears of it |
| `change`, `look`; `change_if`: a change of one account that depends on something between accounts | The [three rules of order](08-concepts.md#order) |
| `typed`: a route that says what it takes and what it answers, by Rust types, and what an area adds to the answer of another, such as to the board's, or its kinds of entries to the list behind the bell | The page's TypeScript written from them (`pnpm api:types`), and a test that fails while it is not up to date. How the tests of an area hold every answer they get against its type |
| `Refusal`: why something is not done | The form of every error, and that what broke is in the log and not in the answer |
| `Sent`: the body of a request, up to a size | Bytes counted as they arrive, and slow senders |
| `live`: telling pages, workspaces and connectors something as it happens, the same to all or to each what is for them alone | Who hears it, slow readers, and that a stream ends with its session or token |
| `makes`: the areas, one after the other | That what one of them does or tells of itself waits until all are there |
| `tell` and `on`: news from one area to others | Who listens. The area that tells it does not know |
| `Work`: tasks beside a request, and rounds that come again | Never two rounds at once, a fault that ends only its round, stopping |
| `confirm`: a person shows again that it is them, before something that adds a way in or cannot be undone | Password or a sign-in at a service of theirs, which only the area knows that signs people in |
| `limits`: how often something may be tried, and `Wait` for "not now, but after this long" | What a full table does, and that no network may fill it alone |
| `secrets`: random secrets, their hashes, keys drawn from the server's one secret for each purpose | The secret's file, comparing in constant time |
| `Commands` and `Order`: what an operator can have an area do on the server itself | Reading what was given, the help, the exit codes |
| `log`, in which an area names an account by its number | That whoever reads it sees the handle |
| `Cookie`: a value that a browser keeps for the server alone | Its name on `https` and without, its attributes, how it is forgotten |
| `Settings` | Reading them, and that a wrong one stops the start and is named |

### Web

`crates/web` is how browsers reach the hub, and everything that is sent to them as files. It decides nothing about who may have what: the area does whose route it is.

| Offers | Hides |
|---|---|
| `Ports`: the two ports, one for the page and one for the tiles | Under which names each answers, whom a request is counted as behind a proxy, connections that go nowhere, stopping without breaking off what is under way |
| `Build`: the files of the page, and its document | Which of them a browser may keep and for how long, the compressed ones beside them, films in pieces |
| `Compressed`: a tile's document on its way | That a version is compressed once, however many get it, and what of it is kept |
| `send`, `ForAnybody`: a file from the disk | That one who loads slowly holds up nobody |
| `unless_held`: something in memory that browsers keep | How a browser says what it holds |

### Net

`crates/net` is the only place that opens a connection to another machine. The tests of all areas reach stand-ins on their own machine instead (`crates/stand-ins`), which no program has.

| Offers | Hides |
|---|---|
| `ask`: a request to an address that somebody else chose | That the host is looked up once, that all its addresses must be public, and that the connection goes to one of these |
| `ask_configured`: a request to an address the operator set, wherever it is | One time for the whole request, bytes counted as they arrive, no redirect |
| `file`: one file of a gallery or a library | |
| `Repository`: one at GitHub on which an app of the operator is installed: what is on its main branch, one pull request with whole folders, and how that stands | The app's key and its tokens, and that a change that broke off is gone on with and is never made twice |
| `Relay`: a mail through the operator's relay; `Bot`: the server's Telegram bot; `Pushes`: a notification on a person's device | How each of the three is spoken to, and what their refusals mean |

### Mail

`crates/mail` is the one that writes the hub's mails. Whoever has something to say hands it to the `Post` in the very step that it tells of, so it goes out exactly when that step is kept.

| Offers | Hides |
|---|---|
| `tell`: a mail to a person | Their address and language, and that a suspended account hears only what concerns the ways into it |
| `answer`: a code, or the mail or the silence instead of one | That nobody can tell the three apart: not by the answer, the hour's limit, the log or how long others' mails take |
| `send`, `report`: to an address that is not the account's, and to whoever runs the server | |
| What became of it at once: goes out, no address, not now | The queue in the database, three tries, the hour's limit and its quarters, looking whether the relay is there, a server without mail, never sending twice |

### Storage

`crates/storage` has what is stored in databases: a file for each account (`Store`) and one for the accounts themselves and what is between them (`Directory`).

What a single area keeps there, that area reads and writes itself: the chat its messages and runs (`crates/chat/src/store`), the entry its invitations, passwords and the steps of a deletion (`crates/entry/src/store`). Storage answers what every area asks: who an account is and whether it is served, whom a session or a token stands for, who may see a tile, and what is in it.

| Offers | Hides |
|---|---|
| `look`: a function that reads | Which thread has the file, how many files are open, when one is made |
| `change`: a function that changes something, whole or not at all | The transaction |
| `after`, inside a change: what happens once it is kept | That it does not happen when the change failed |
| `Record`: a small thing of an account, with its kind, id and when it is due | Its table. A new kind needs no change to the file's form |
| `due_now`: whose records are due | That no file has to be opened to know it |
| `state`, `signed_in`, `token`: whether an account is served, and whom a session or a token stands for | What suspending, deleting and managing a page account have to do with it |
| `sharing`: who may see a tile, for one person or for all of them at once | The ways in which it can be shared |
| `tiles`: what a tile holds, what it held before, and what is proposed for it | What of it is kept, and for how long |
| `Clock` | Real time, or that of a test |

[Inside storage](#inside-storage) shows how.

### Parts that know one thing

| Crate | What it is for | What it hides |
|---|---|---|
| **views** | The files of every board: the draft, and what is published | That a view is old or new and never half, that a file which changed on the disk is left out, and that what boards have in common is there once |
| **sites** | The files of published sites | The same for a site; and that an address never gives other bytes than before |
| **history** | The last 20 states of a board that has no workspace | One copy of each content, however many states hold it |
| **search** | Finding a tile by meaning: the text that gets a vector, and comparing vectors | How texts are prepared, and that the model may be another one |
| **servers** | What this server is to others: its key, the servers it knows, what is shared with whom, what is still to be said | [The whole protocol](../between-servers.md). It never touches the network: the hub carries its messages |
| **events** | [What happens here](../events.md), for a monitoring program | That an account stands in it under a name only this server can lead back. A text cannot be in an event, because there is no field for one |
| **document** | The document that shows a tile: its page in the language of whoever looks, with the tile SDK in it | How strings, the SDK and the hub's address for scripts get into a page somebody else wrote, the policy the document is sent with, and that it is made once and sent many times |
| **check** | What is wrong with a tile before others get it: a copy that its owner offers, what a program publishes from outside, and the ideas and projects of a gallery with its index | How an address, a key or the owner's own words are found, also where the text hides them; what a tile that others get may hold; the hash of what its owner was shown, and of the project that a yes is to. It reads hostile texts and never fails on one, in a time that grows with their length only |
| **zip** | An archive, sent while it is made | The format |
| **pictures** | A picture drawn anew from its pixels | Every decoder, and that nothing else of the file goes on |

### Ground

| Crate | What it is for |
|---|---|
| **rules** | What Tilee decides by rule alone: no file, no clock, no network. The hub, the runner and the provisioner ask the same crate. Types that hold only what is valid, so that nobody has to remember a check |
| **setup** | What the ready server's program, the installer and `tilee-ai` say to each other while somebody sets up a server of their own. No part of the hub |
| **clock** | A moment, as every program counts and writes it, and a clock that a test can set |
| **disk** | Files that are never reached through a link, and folders replaced as a whole |
| **sqlite** | Opens a part's own database and takes it, step by step, to the form the part knows |
| **log** | One line for each event. What anybody on the internet can cause is written once a minute with a count |

What the page decides too stands in TypeScript in `shell/src/rules/` as well, and both are held to the cases in `docs/test-vectors/`.

## Inside a workspace

A workspace is one person's Linux container: their board as a git repository, their agents with the sign-ins, a PostgreSQL database and a file space. Agents, scripts, jobs, the database and each project run as Unix users of their own ([who runs as whom](../operator-guide.md#who-runs-as-whom)).

```mermaid
flowchart LR
    Hub["Hub"]
    subgraph Container
        Runner["<b>runner</b>"]
        Services["<b>workspace</b>:<br/>one service for each user"]
        Agent["Agent's program"]
        Commands["Its commands"]
        Script["Scripts and jobs"]
        Db["PostgreSQL"]
        Repo[("Repository")]
    end
    Runner -->|"HTTPS"| Hub
    Runner --> Services
    Services --> Agent
    Services --> Commands
    Services --> Script
    Services --> Db
    Agent --> Repo
    Commands --> Repo
    Script -->|"bin/board"| Runner
```

**Runner.** `crates/runner` holds the stream on which the hub asks for something and answers it; watches the board and uploads it; runs agents, scripts on their schedules and jobs. A run of any agent looks the same to the rest of it, and what is peculiar to one agent is known in one file for it alone. It has the workspace's token and passes it to nobody.

| Part of the runner | What it is for | What it hides |
|---|---|---|
| **hub** | Asking the hub for something, and the line on which the hub asks | The token, a hub that is away or busy, a line that ended without a word |
| **triggers** | What the hub asks for. Each part of the runner says which kinds it answers | That each is done once, however often it arrives, and that the answer gets there |
| **reports** | What the hub keeps a copy of. A part of the runner says that its own has changed | When it goes up and in which order, what the hub has already, what is sent again |
| **repo** | The repository: what is in it, commits, the agents' tools, a board that comes from the hub | That everything there is done as the user whose it is, and that nothing in it can have git start a program |
| **board** | What the hub shows is what the repository holds: the draft, the published board, sites, history and the tiles for elsewhere. Carries out each change the page asks for, and answers with a sentence once the page can see it | When something changed and what of it goes up, that an edit of the page waits a minute for the next one, that a change is one commit or none, that nothing with a secret's value in it leaves |
| **secrets** | The keys and tokens of tiles' scripts. A run is given those it declares, and what it renewed is kept | How the page seals a value, where it is kept, and in how many forms one may stand in what a script says |
| **scripts** | Tiles' scripts: each runs when its time has come, when a secret it waited for is entered or when its person asks, one that connects its tile to a service does so while its person looks on, and a job works for hours beside all the others | Which one is next, the hours of a day in which one runs more often, what a failure changes, how it was before this start, that they run one after another, each with its own tile's folder, words and secrets, that a job is the one that its person was shown, and that its end is told whatever happens to the workspace |
| **scripts: actions** | What a tile's buttons do at a service, and what the tile looks up there while its person looks on: the tile's script, started anew for each, whose answer goes back to the tile that asked | That one runs only while the tile asks for no more than its person agreed to, as a user that nothing else runs as, that it reaches the agreed hosts through a proxy of its own, and that what finds no place now is refused and never done later |
| **scripts: readers** | A tile's own reader of a file: the person hands one to the tile or a run names one, and what the script makes of it is proposed to the person | That it runs behind a fence as a user of its own, one after another, against what is in the tile now and once more when that has changed, and why nothing came of a file |
| **see** | A builder's look at the tile that it makes: the tile as its files are now, with what the hub has in it, drawn in the board's look on a phone and on a computer, and what a person could not read or reach on it, also in the dark and in the other language | How large a tile's frame is in each look, what the page around it tells it, that a fault is told once however often it is there, that the browser gets the tile's pictures, libraries and answers from the hub one at a time, and that its picture is drawn anew before an agent opens it |
| **mail** | The mailbox that a person connects: an assistant's question of it, or a file out of a mail | How the sign-in was sealed and where it is, which address the server is at and that it is a public one, that one thing is asked at a time, when nothing may be asked any more, what a file is whatever it is called, and that nobody hears a word of the server's |
| **database** | The workspace's own database: made when something needs it, asked what a tile's page or the hub wants to know, and open to the assistant in the tables that the person chose | What supervises it, how a value of PostgreSQL's becomes JSON, how long a question may take and how much it may answer, that nobody's session outlives them, and when the assistant's tables have to be opened anew |
| **allowance** | What the files and the database take of the room that they have together, and why nothing more comes in when it is used up | When it is measured, that what came in counts at once, that what cannot be looked into counts as too much, and when the hub hears of it |
| **kept** | The originals that a tile's script has kept: files that stay as they came until their person removes them | That a script has nothing kept that it could not read itself, that a copy is whole or not there and never replaces one, what is written down of each and when it is compared with that, and that the tiles take turns |
| **projects** | The programs of others that a workspace has beside its tiles: asking the person for one that they named, having it there once they said yes, with an environment, tables and commands of its own, and running a tile's script or an assistant's command in it | Which user and folder each has, what the hub has on record and that the workspace follows it after a restore or a new container, that nothing of a project runs while it is changed, which hosts each reaches through its proxy, how what a repository or a package says is shown as somebody else's words, and what the person set for it |
| **socket** | What a script or a run of an agent may have the hub do with `bin/board`, in a workspace and at a connector | How a program without a token is known as the script or the run that it belongs to, and what each kind may not ask for |
| **runs** | What the hub asks an agent for: a message of the person's, or a routine. One of the builder's and one of the assistant's go at a time | That the builder's work is committed and what the assistant may not change is put back, whose commands they are and that none outlives its run, which notes are open, the files that came with a message, and that the hub hears of everything without a secret in it, however long it was away |
| **notes** | What the assistant noted, for its owner at the page | That they change between runs only, each fact as the page showed it, and that nobody but its owner hears a word of them |
| **check** | Whether an agent can get at the login of its own CLI, tried by the agent itself | What each of them is asked to do, what the runner looks at instead of believing it, that it is asked again for what it left out, and that nothing stays of it |
| **agents** | Which agents there are and how each is; signing in to one at the page and out of it, and out by itself when the time that the person chose is up; having one do a task and hearing what it says and does | How each CLI is started and asked, what each of its lines means, its session, what it is told not to touch, that it is started again without what its version does not know, why it failed, what of its screen is for the person, that no link goes to the page but its vendor's, a clock that is set, a hub that is away, a record that cannot be read, a sign-out that does not work |
| **connector** | The runner at a person's home: it has the tiles there that the hub names, and runs their scripts beside each other. It takes the scripts' schedules, the secrets, the reports and the socket from the parts above, and none of the others | That a tile's files are the ones its person said yes to, that they and its Python packages are whole or not there, as whom each tile runs, and that the program ends for the box to start anew whenever a tile is to reach something else |
| **guided** | What is done step by step while the person looks on and is asked for a code: connecting a tile, signing in to an agent | That there is one at a time, that each step is on the page before the next, how the code is sealed, how often it may be wrong, how long it all may take, and that it can be called off |
| **tidy** | Nothing piles up: what a run left goes with it, and once a day what the agents wrote down of chats that are over, the Python environments of tiles that are gone, and what is old | What of it goes and when, that no run goes meanwhile, that each thing is removed as the user whose it is, and that a chat that goes on keeps its session |
| **sleep** | Whether this is a moment to stop the workspace | All that would be cut off or not be sent, and that nothing begins once it said yes |
| **users** | Starting a program as another user, also one that wants a terminal | The services |

**Workspace.** `crates/workspace` is one small program with many names: the start program, which gives up every right before anything else runs; one service for each Unix user, the only way from one user to another; the supervisor, which makes the database at its first need and holds every session to its limits; and the helpers that act as one user each: for the files of the repository and of the file space, for what may go of what a user left, a project's programs, its repository and its packages, a tile's reader of a file, a look at a tile in a browser without a window, and the person's mailbox. What a stranger wrote is taken apart by them, never by the runner. Before a container is made, the same program prepares its volumes in a container of its own. Its library is the way to a service, which the runner uses. A service acts as its user but belongs to an id that nothing else has, so that no program of the user's can end it. Before Linux 6.16 a process with two ids like that loses the user when it starts a program, so whatever a service needs another process for, it splits off from itself (`step.rs`). No `unsafe` in it, and no program that is root once the container has started.

**Provisioner.** `crates/provisioner` takes jobs from the hub and makes them so with Docker, whatever state it finds. From the hub it takes a job's kind, a handle and a token and nothing else: the image, limits, mounts and commands are its own settings, so that a hub in the wrong hands cannot start what it likes.

**Ready server.** `crates/ready` is the program of [the ready server's](07-deployment-view.md) image. What changes a server is the release's scripts, which a person in a copy of the repository starts as well; this program asks the questions, starts the scripts in the right order, puts the settings back when that ends early, and says at the end whether people get in. It calls the same programs that a person would (`docker`, `curl`) and holds no connection to Docker of its own. Every sentence stands in English and German side by side where it is said (`words!` in `talk.rs`), and is said either to a terminal or, as lines of JSON, to the installer. Each subject has a file with its name, and `main.rs` lists them. For as long as somebody looks at how the server is (`watch.rs`), it asks Docker every few seconds which containers there are, and everything else only when one of them changed or half a minute has gone by, so that a small computer does not feel it.

**Installer.** `crates/installer` is for somebody without a terminal, who knows it as Tilee Server. It finds Docker or has it installed, on Windows with `TILEE_OWN_LINUX=on` in a small Linux that it makes, starts and keeps (`own_linux.rs`), fetches the image of [the ready server's](07-deployment-view.md) program, starts it only if our release signed it (`official.rs`), and draws what that says and asks as a page, in a window of its own on a Mac and on Windows (`window.rs`) and in the browser on Linux. Without internet it goes on with the release of that program, and with the `tilee-ai`, that it fetched before, and says so. It decides nothing about a server: every question and sentence that is not about Docker itself is the program's, so there is one of each. It tells the program what a container cannot know of the computer: its address in the home network, and the name that the router has for it (`computer.rs`). Once the server is set up, the page has tabs beside that. What they show is said by the same program (`watch.rs` in `crates/ready`), which goes on for as long as somebody looks, and is kept in `look.rs`; what they do is one of its commands, begun as a conversation in the tab where somebody pressed the button, one at a time. Only the logs are read from Docker directly, and the backups from their folder. The page can begin the commands that `page.rs` lists and no others, so the way into its address is no shell. A server's program from before 0.6.16 cannot say how the server is, and then its menu stands in for the tabs. How the two and `tilee-ai` talk to each other is `crates/setup`. The page is on an address that only this computer has, and whoever asks needs the token from the address that was opened. Where the browser shows it, which is on Linux, only the person's own account on the computer gets an answer at all (`own_account.rs`). What needs an administrator is a short script, for which the system itself asks. The code for the three systems is compiled and tested on each.

**Link.** `crates/link` is one program for both ends. `machine` stands in for the hub on another computer: the provisioner finds its socket and the workspaces find `hub:4400` there. `gate` beside the hub lets in the machines the operator added and nobody else. What it carries it does not read.

**AI at home.** `crates/ai` is one program without a window of its own, for somebody who does nothing but paste a line. `models` is the list it chooses from, `fetch` brings a file whole and unchanged or not at all, `engine` starts llama.cpp and asks a model for its answers, `own` finds the models that somebody has there already, in Ollama, LM Studio, vLLM or a llama.cpp of their own, and leaves those programs as they are, `hub` holds the connection, and `computer` is what differs between the three systems. What it and the hub say to each other is in `crates/rules` (`computer`), with a number that both name, so that an old program is told that it is one.

## The page

`shell/` is React and TypeScript, built with Vite. It stays TypeScript.

- **It loads in parts** (`App.tsx`, `BoardApp.tsx`, `SignedIn.tsx`), so that a visitor of a public tile does without the code of the board. What only an open chat or an open window shows comes soon after the board, before anybody opens it (`useSoon` in `hooks.ts`): the conversation with the cards of all areas under its answers (`page/answers.tsx`), the settings with what each area shows there (`page/settings.tsx`), and the windows of an area (`windows.ts`, whose contents are in `opened.ts`; the notes' are `page/notes-opened.tsx`). `parts/Late.tsx` shows what stands there until then, or that it did not come.
- **It hears of changes on one stream** (`GET /api/events`, and `GET /api/talks/events` for the plain chat, which is a page of its own) and never talks to a workspace.
- **It stands between a tile and everything else.** A tile has `window.board`, a small script the hub puts into every tile's document, which talks to the page by `postMessage`. The page reads and writes the tile's data at the hub. The tile never sees the session, nor who is looking.
- **Every look** is a set of values and one style sheet ([`DESIGN.md`](../../DESIGN.md)); **every text** is there in English and German (`shell/src/i18n/`).
- **Its styles** are a file for each part, in the part's folder. `shell/src/styles.css` lists them in the order of the parts, because of two equally strong rules the later one wins; what changes the parts afterwards (the older styles, narrow and touch screens, the looks) comes after them.

**Its parts** know what lies below them, and an area never knows the area beside it: `shell/test/modules.test.ts` has the parts in their order and holds this, and that no file brings itself along. An area is one folder with one door, its `index.ts`; a part of the page that loads on its own brings of an area only the files behind the names it takes there. The pages for visitors without an account (`shell/src/visitors`) are a part of their own, so that they load without the board. Each part keeps what it knows in small stores of its own (`shell/src/parts/store.ts`), and nothing holds the state of the whole page.

| Part | Offers | Hides |
|---|---|---|
| **server** | `ask`: one call by its route. `kept`: an answer that stays current by itself, once for the whole page. `hear`: one kind of live news | Waiting while the hub is away, the stream and its gaps, answers that come too late, and that everything is forgotten when the person is signed out. Which routes there are, what they take and what they answer is written from the hub's own routes (`api.ts`, by `pnpm api:types`) |
| **parts** | `held`: something of the person's that the page holds while they are signed in. `offers`: a place in one area that others fill, such as the cards under an answer in the chat. `place`: the same for one thing alone, such as the graph in the place of a notebook. `toChat`: what another area can have the chat do, from a text in its input to a message that a button sends. `notice`: what an entry behind the bell says and offers | Who fills it: the area that has the place does not know, and whoever asks something of the chat does not know the chat |
| **workspace** | Where the person's programs run: whether it can be reached now, why there is none, and waking it | How a workspace that sleeps comes back, and that everything which waits for it goes on then |
| **look** | What the person's board wears, and the ways to choose it: the settings' Look, the question about it on a new board, a look of one's own that one tries first. The background, and the pattern of a look that has one | Which theme the page shows: the board's own, one that is on its way there, one that is only looked at. That CSS of the person's own is on no page but their board, and that it goes where it hides the way to the settings. The looks themselves are the values in `shell/src/shared/looks` and the styles in `shell/src/looks` |
| **agents** | Which AIs a person has, which of them answers and what it can do now; connecting one, and the settings of all of them. Every area may ask it | How far a sign-in is, also after the page was loaded again or missed a step of it, and how the code that a person pastes gets to their workspace unread |
| **tile** | A tile as it stands on the page, with its bar and its menu, and what is in it, wherever it is drawn: its frame, its data and the marks in it, its earlier contents, what is proposed for it, and its name. Other areas put their strips, their cards and their commands at it | The way of a change to the hub, which waits while the hub is away and is never lost without a word; when a frame far out of view is left out; how a file becomes a proposal. What the tiles need of the page, they are given once (`shell/src/page/tile.ts`) |
| **board** | The board as a page: its bar, the grid of tiles and folders or its list, a folder's page, the opened tile, arranging, and what the board was before (History). The bar and what is said below it also for the other pages of a signed-in person, and "Put on my board" | Which answer of the hub is the newest while a change is on its way, and that a change that failed is taken back without what came after it. Where a tile goes, on the wide grid and in the phone's order, where the others go for it (the wide grid has no gaps), and how one that was taken off or moved comes back to its place. Which tiles are new to the person |
| **entry** | Who is signed in. The pages without a session, the menu of the account, its entries in the settings, the First steps card, and `usePasswordAgain`: a form that has the person show again that it is them | Codes, passkeys, sign-ins through other services and the way there and back; what a new session loads and an ended one forgets; where a first visit is, also on another device |
| **day** | Today, the panels of the routines and of the rules, and their cards. The bell, for whoever says what each entry means. The panels of the notifications and of the instructions for the assistant | What was hidden or finished a moment ago and can still be taken back, and when the hub learns of it. When something new counts as seen, and how a browser becomes a device that is told |
| **chat** | The dock, and the panel with every conversation: the assistant's, the builder's and those about tiles, and speaking with them. `underAnswer`: the places under an answer, from its text down, which other areas fill | What a conversation holds while messages come late, twice or not at all, and what stands in a message that waits for the hub, the workspace or an AI. Which conversation has something new, and where the person was reading |
| **talk** | The page of the plain chat: the conversations, and the open one | What comes on the stream while the page still loads the same answer, and that a piece which got lost has it loaded again |
| **notes** | The window with what an assistant knows, the tile Memory and its graph, and the notes that people show each other | How the notes of all assistants become one picture, when they are read again, and what is done to one: put right, forgotten, shown or taken back |
| **sharing** | The dialog of a tile and that of a folder that share them, lists, what others share, tiles from other servers, the questions about a tile and the wishes for one | With whom each tile is shared, how far a question or a wish is, and which of the hub's answers a step of the person changes |
| **gallery** | The page of tiles to take, for visitors too, the window in which one is tried first, and the first tiles for a new board. The cards under the builder's answers: what it found there instead of building, and a tile's copy for others. The window of a tile's update, the copies in a tile's Share window, and the administrators' proposals | How a take or an update goes step by step, that there is one at a time, and that the hub hears back by its hash exactly what the person was shown |
| **workbench** | What a tile of the person's own has besides its page (its set-up, jobs, script, the yes to run at home, the yes to what its buttons do), the cards for keys, jobs and projects under an answer, and the settings of all of it: keys, projects, connectors, the mailbox, the database, sources, where the AI runs | Where a value goes and what it is encrypted for, how a script that connects a service goes step by step, and which answers of the hub are kept, for how long |
| **settings** | The window with every entry a person is offered, each part of an entry under its own name and at its own address (`Part.tsx`), and the search over both. What stands in an entry is another area's: the page gives the window all of it as one table (`page/settings.tsx`), when the window loads | Which entries there are for whom, and that nothing typed is lost without a question |
| **visitors** | A public link, the page of an account, and Explore | How such a page stays live without a session, and what it says when there is nothing to show |
| **help** | The help at `/help` and the documentation below it, loaded only there | What this server offers and so what the text says, the search, and going to a place in a text that is still on its way |
| **page** | The page, put together: it opens the session (`shell/src/page/session.ts`), fills the places, and gives an area what it has to know of the others. For each kind of entry behind the bell its words and its buttons, which lead into every area (`shell/src/page/notices`) | |

Below all of these lie `rules/`, what the page works out without the hub (a few of them are the hub's too, with the same test cases), and `words/`, the names and sentences that more than one area says. **parts** also has what every area is built of: the dialog, the buttons, the icons, the shown text, and the fonts.

## Inside storage

```mermaid
flowchart TB
    Areas["Areas, on many threads"]
    subgraph storage
        Store["<b>Store</b>"]
        Directory["<b>Directory</b>"]
        T1["Thread 1"]
        T2["Threads 2 to 4"]
        T0["The directory's thread"]
    end
    A[("users/&lt;number&gt;/data.sqlite<br/>of some accounts")]
    B[("those of the others")]
    H[("hub.sqlite")]
    Areas -->|"look, change"| Store
    Areas -->|"look, change"| Directory
    Store --> T1 --> A
    Store --> T2 --> B
    Directory --> T0 --> H
```

- **An account belongs to one of at most four threads.** Everything about it is done there, one after the other, so no two changes of it ever meet. A file that takes long holds up only the accounts of its thread.
- **The directory has one thread and one file**, because much of it changes for several accounts at once: who there is, who is signed in, who shares what with whom.
- **A question comes as a function** and not as a message with a name. So an area keeps its SQL to itself, and storage does not grow with every area. A table that only one area uses is that area's, with every rule about it; storage makes it, as the form of a file is one.
- **At most 1,000 files are open**, and fewer where the machine lets the hub open few. The one used longest ago is closed first. To open one costs more than most questions to it, so that a hub with more accounts at work than files open spends half of its time on that.
- **Old goes by itself.** Of a conversation the newest 500 messages stay, and what a tile held before for 30 days; each has a budget, and what is over it goes, the oldest first, without making a write fail.

What is in which file is in [chapter 8](08-concepts.md#where-the-data-is).

## What is built

Everything on this page.
