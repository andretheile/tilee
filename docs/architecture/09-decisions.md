# 9. Decisions

What was decided, against what, and why, so that nobody has to guess and nobody has to have the same discussion twice. A new decision goes to the end. One that no longer holds stays, and names the one that replaced it.

| | Decision | Since |
|---|---|---|
| [1](#1-one-code-for-the-small-server-and-the-very-large-one) | One code for the small server and the very large one | 23 December 2026 |
| [2](#2-the-backend-is-written-in-rust) | The backend is written in Rust | 23 December 2026 |
| [3](#3-one-program-and-workspaces-apart-from-it) | One program, and workspaces apart from it | 23 December 2026 |
| [4](#4-agents-and-scripts-never-run-on-the-hub) | Agents and scripts never run on the hub | from the beginning |
| [5](#5-a-tile-runs-on-an-origin-of-its-own) | A tile runs on an origin of its own | from the beginning |
| [6](#6-sqlite-one-file-for-each-account-and-one-for-what-is-between-them) | SQLite: one file for each account, and one for what is between them | 23 December 2026 |
| [7](#7-no-redis) | No Redis | 23 December 2026 |
| [8](#8-what-is-stored-is-changed-by-a-function-on-the-thread-that-has-the-file) | What is stored is changed by a function on the thread that has the file | 24 December 2026 |
| [9](#9-an-account-is-a-number-and-a-handle-only-its-name) | An account is a number, and a handle only its name | 23 December 2026 |
| [10](#10-a-route-says-who-may-use-it) | A route says who may use it | 24 December 2026 |
| [11](#11-a-hub-without-accounts-is-a-server-with-one) | A hub without accounts is a server with one | 24 December 2026 |
| [12](#12-a-live-connection-belongs-to-whoever-opened-it) | A live connection belongs to whoever opened it | 24 December 2026 |
| [13](#13-tests-from-outside-are-the-measure) | Tests from outside are the measure | 23 December 2026 |
| [14](#14-one-library-for-all-cryptography) | One library for all cryptography | 23 December 2026 |
| [15](#15-servers-trust-signatures-and-not-each-others-build) | Servers trust signatures, and not each other's build | 23 December 2026 |
| [16](#16-sharing-with-another-server-is-confirmed-like-a-payment) | Sharing with another server is confirmed like a payment | 23 December 2026 |
| [17](#17-watching-a-large-server-is-a-program-beside-tilee) | Watching a large server is a program beside Tilee | 23 December 2026 |
| [18](#18-the-architecture-is-written-down-with-arc42) | The architecture is written down with arc42 | 24 December 2026 |

[Put off](#put-off) has what we did not do, and when to look at it again.

## 1. One code for the small server and the very large one

**Question.** Should there be a fork: one Tilee for people's own servers, and one for a hub with very many people?

**Decided.** One code. A small server uses the simple parts that are built in. A large one gets others behind the same interfaces, once it needs them.

**Why.** With a fork every fault is mended twice and every feature built twice, and the two soon stop understanding each other. Servers that are to share tiles have to speak the same language anyway.

**It costs** that each interface has to be drawn so that something larger fits behind it, before that exists.

## 2. The backend is written in Rust

**Question.** Which language carries a small server at home as well as one with very many people?

**Decided.** Hub, runner and provisioner are written in Rust. The page and the tests in a browser are TypeScript, and what runs inside a tile is JavaScript.

**Why.** Work goes to many threads instead of one loop, storage holds nobody up, and little memory is taken, so that a small computer is enough. The compiler refuses two threads that change the same thing, and an answer that nobody looked at. It checks what coding agents write, of whom many work here at once.

**Against C++.** Both are about as fast. In C++ a small mistake with memory brings the server down or opens it to somebody, and Tilee stands on the internet, takes strangers' files and talks to strangers' servers. Rust's compiler refuses most such mistakes. C++ would win where a large C++ library is needed, and none is.

**It costs** slow builds, a second toolchain, and fewer people who know the language.

## 3. One program, and workspaces apart from it

**Question.** Should Tilee become a set of services?

**Decided.** One split: workspaces, which can run on machines of their own. The hub stays one program, divided inside.

**Why.** An awake workspace is planned with about 1.5 GB of memory, while a busy hub used a quarter of one processor core. So workspaces are what fills a server, and they run other people's code, which belongs elsewhere anyway. Cutting up the hub would turn calls inside one program into calls over a network that can fail, for a part that is not full. Many small services are shallow modules with a network in between.

**Follows.** The hub's inner borders have to be held by crates and their interfaces, as no network does it.

## 4. Agents and scripts never run on the hub

**Decided.** The hub starts no agent, no git and no script. Each person has a workspace for that, a container of their own, and it calls the hub, never the other way round.

**Why.** An agent reads mails and web pages and can be talked into things. It must not stand next to other people's boards. And a workspace that calls out can stand behind a home router, on another machine or on the person's own computer, without anything being opened there.

**It costs** memory for each person who builds, and a stream on which the hub has to ask for what it wants. A board can also live on the hub alone, for people who need neither agent nor scripts.

## 5. A tile runs on an origin of its own

**Decided.** Tiles are served from a second host name, in a sandboxed frame without network and storage. They talk to the page alone, by `postMessage`.

**Why.** A tile is a program from an agent or a stranger, shown beside somebody's session. On the page's origin, one faulty tile would be enough to act as that person. A policy on an origin of its own is enforced by the browser and not by our care.

**It costs** a second host name for every operator, and that a tile can fetch nothing by itself: a script in a workspace does it. [One gap stays](11-risks.md#what-a-tile-can-send-out).

## 6. SQLite: one file for each account, and one for what is between them

**Question.** Does SQLite carry a hub with very many people, or should it be PostgreSQL?

**Decided.** SQLite, behind a small interface that answers asynchronously. What belongs to one account is in a file of its own. Accounts, sessions and shares are together in `hub.sqlite`.

**Why.** On a small server a database is then a file, with nothing to run. With a file for each account, accounts can be spread over threads now and over machines later, and nobody waits for somebody else's. Only what everybody needs at once does not split, and that is small.

**Later.** When a hub runs on more than one machine, `hub.sqlite` moves to PostgreSQL behind the same interface. The accounts' files stay SQLite there too.

## 7. No Redis

**Question.** Does asynchronous storage need Redis?

**Decided.** No.

**Why.** Asynchronous means that the server does not stand still while it waits. It needs nothing in between. Redis would help once several hubs run side by side and have to tell each other that a tile changed. Until then it is one more thing to run, which a family's server should never need.

**Follows.** Telling pages goes through one place, so that something like Redis can go behind it then.

## 8. What is stored is changed by a function on the thread that has the file

**Question.** Between a check and the change it allows, nothing else may happen. What gives that to a program with many threads?

**Decided.** `look` and `change` take a function and run it on the thread that has the file. A change is one transaction. What it leaves for `after` happens once it is kept.

**Against** locks, which are forgotten or held too long; against records copied to memory and written back, which need a version for each; and against a list of named questions, with which storage would grow with every area.

**It costs** that such a function must not wait for anything, and that a slow one holds up the accounts of its thread. The three rules are in [Order](08-concepts.md#order).

## 9. An account is a number, and a handle only its name

**Decided.** Every account has a number drawn at random, under which everything is kept. The handle is held once. To others, a person's address names their server.

**Why.** A handle that is the key could not be changed, nor given to somebody else without them inheriting something, and two servers can both have an "anna".

**It costs** a look-up at the edge for everything that comes in, and an operator has to ask whose folder it is.

## 10. A route says who may use it

**Decided.** Who may use a route is said with the route. One without that cannot be made. Only the table of what an agent's run may stays apart, in the rules crate, because the runner applies it too.

**Against** a central list of paths. It has to be kept in step with over 400 routes, and what is missing in it is found by whoever looks for gaps.

## 11. A hub without accounts is a server with one

**Decided.** The hub on a developer's computer has the same directory as a server, in a file of its own and with one account.

**Why.** Two modes would be a question in every area. This way none knows of them.

## 12. A live connection belongs to whoever opened it

**Decided.** Pages, workspaces and connectors keep their streams by one mechanism. A stream ends when the session or token that opened it does.

**Why.** Otherwise each way to end a session has to remember every kind of stream, and one that is forgotten goes on telling somebody who may no longer hear it.

## 13. Tests from outside are the measure

**Decided.** Beside the tests of each crate there are tests that know only what goes over the wire (`e2e/api/`), only what a person sees (`e2e/tests/`), and whole Tilees with real containers (`e2e/journeys/`). They come first and not last.

**Why.** A test that knows the inside has to change with it, and so cannot say whether the behaviour held. These can, whatever is written anew behind them.

**It costs** time on every pull request, and care that they do not depend on how fast a machine is.

## 14. One library for all cryptography

**Decided.** `aws-lc-rs`, for signatures and for TLS.

**Against `ring`**, which has no key exchange that a later quantum computer cannot undo, and whose provider `rustls` calls deprecated since 0.23.48 for that reason.

**One exception:** `scrypt` for passwords comes from a crate of its own, as `aws-lc-rs` does not offer it. **And one loss:** identity providers that sign with Ed448 are not understood. We know of none.

## 15. Servers trust signatures, and not each other's build

**Question.** May only servers with an official Tilee share tiles? And can they prove that they have one?

**Decided.** Every server has a key and signs everything it says. Every official release is signed, and its signature is in a public log. A server says what it runs, and is **official**, **unproven** or **changed**. Official and unproven ones may take part, unproven ones may say less and are marked. Changed ones work for their own people, and their changes come into the network by a pull request.

**Why not a proof.** A changed server can name the checksum of an official one. No secret check, no blockchain and no program at the hub changes that, because the answer always comes from the server that is asked. Hardware that measures what was started could prove it, but few people have it at home. So nothing depends on the mark but how much a server may say.

**What protects people instead:** a server only ever gets what was shared with one of its own people, the owner's server decides at every read, and an administrator can shut any server out. [The protocol](../between-servers.md).

## 16. Sharing with another server is confirmed like a payment

**Decided.** As a bank confirms a payment, and not by believing the other side's software: a person confirms on their own server; they see exactly which tile goes to whom; the confirmation counts once and for that alone; and it can be taken back at any time, with a record on both sides.

## 17. Watching a large server is a program beside Tilee

**Decided.** Charts, alarms and rules against misuse for a large server belong to a closed program of its operator's. Tilee gives out [events](../events.md) for it, and everything that can be in them is public.

**Why.** Rules against misuse work better when they are not known. What is recorded about people has to be known. So the border goes between the two, and an event has no field that could hold a text. The rule of who may join stays open, because nobody can follow a rule they cannot read.

## 18. The architecture is written down with arc42

**Decided.** These chapters, in the repository beside the code. Not on the documentation page in Tilee, which is for people who use it, and which has a link.

**Why.** Many work here at once, most of them coding agents that begin without knowing anything. A structure that is the same everywhere is one less thing to learn, and text beside the code changes with it in one pull request.

## 19. A builder looks at its tile in a browser of the workspace

**Question.** An agent writes a tile without seeing it. Where is it drawn so that it can?

**Decided.** In the person's workspace, by Chromium without a window, as a user of its own who reaches no network and no file. The workspace's program speaks to it through a pair of pipes and brings it what the tile asks for. What the agent gets is a picture and, in words, what can be measured on the page: what is cut, too small or too pale. So an agent that sees no pictures is helped too. The browser keeps nothing of the tile.

**Why not at the hub.** A tile's script can be a stranger's, and [agents and scripts never run on the hub](#4-agents-and-scripts-never-run-on-the-hub).

**Why not in the person's own browser.** It would work only while they have the page open, and show what is theirs to the agent.

**Its own sandbox is off**, as it needs namespaces, which a workspace's container may not make. The Unix user, the packet filter and Landlock are in its place, and they hold for the whole browser, not only for the part that draws.

**It costs** about 350 MB of the image, about 150 MB of memory for two or three seconds at each look, and about nine seconds of a run. One person who compared 30 pairs of tiles preferred the one made with looking 16 times and the other one 9 times ([report](../../eval/REPORT-2026-12-25.md)).

## 20. One image sets a server up, and needs no domain

**Question.** How does somebody who has a computer and a family, but no domain and no idea of DNS, get a Tilee of their own that the family can open?

**Decided.** An image that is published with every release and does what the guide says: it asks, writes `.env`, starts the same compose files with the same scripts, and looks whether people get in. It offers several ways to be reached and recommends one for each place. All of them end the encryption on the person's own machine, and none of them needs tilee.app.

**Why not one container with everything in it.** The hub, each workspace and the provisioner are kept apart by being containers of their own ([3](#3-one-program-and-workspaces-apart-from-it), [4](#4-agents-and-scripts-never-run-on-the-hub)). One container for all would be easier to start and would take that away.

**Why not a way in through a server of ours.** A name below tilee.app, or a tunnel through it, would be the shortest list of questions. But then every such server would hang on ours, and we would see who calls which.

**Two origins on one name.** A tile runs on [an origin of its own](#5-a-tile-runs-on-an-origin-of-its-own). Another port is another origin, so one name is enough, or a bare address. It keeps tiles less far apart than a second domain does, which stays the advice for a server with strangers on it.

**Only OpenCode is in the published workspace.** Its licence lets anyone pass it on. The other vendors' programs each person can have installed ([23](#23-each-person-has-their-ai-installed-in-their-own-workspace)).

**Without a terminal it is the same program again.** For somebody who has none, a small program for each system, Tilee Server, starts the image and draws its questions as a page. The questions stay in one place. On a Mac and on Windows the page stands in a window of its own, drawn by the browser engine that the system brings; on Linux, where not every system brings one, it opens in the browser.

**Looking after it is that page too, and no program of its own.** Later the same page has tabs: how the server is, its people, the AI, backups, logs, settings. A toolkit such as Qt would bring a second set of controls for the three systems, a much larger download, and the questions a second time. As it is, whatever a tab does is a command of the server's program, which works over a terminal just the same, and what has a page on the board already is a link to it.

**It is not signed yet.** Apple and Microsoft let a program pass without a warning only with a certificate that costs money every year. Until there is one, the page says what to press.

**It costs** a program with every sentence in two languages, one more image, and a Docker socket in the hands of whoever starts it, who has it already.

**That program is Rust, and was Bash at first.** In January 2027 it had two thousand lines of Bash, and the page of Tilee Server had begun to ask it for more than questions. In Rust the compiler checks that each sentence is there in both languages and that no fault is passed over, and both ends of the talk with the page are built from one description (`crates/setup`). The scripts it starts stay Bash: they are short, and a person starts them too.

## 21. A server's own model is asked through the hub

**Question.** Whoever runs a server wants a model on it, for all of its workspaces or some of them. How do the agents reach it?

**Decided.** Through the hub, which stands before the program that has the model. Each run gets a key of its own from the hub, good for as long as the run goes. On the page it is one more AI beside those that people bring, called "Server AI", without a sign-in. It can have several models, and an administrator says for each whether everyone may use it, or whom.

**Why not straight from the workspace to the program.** The workspaces and the program would have to be on one network, where they could reach each other; the program knows nobody and would let everyone ask without end; and taking the model from one person would mean changing networks. Through the hub, who may ask is one question at one place, accounts take turns, and the model may be on any machine that the hub reaches.

**Why not a setting in OpenCode's own configuration.** That file belongs to the person, who may have providers and keys of their own in it. An agent of its own keeps the two apart: the same program, and what each is told is told for the run alone.

**A model is somebody else's program.** llama.cpp's server is in the compose files because it is one program that runs on every card and without one. The hub knows only the address and OpenAI's chat completions, so vLLM or Ollama do as well. Agents that ask in another form, such as Codex, would need that form added here.

**Several models are one AI to a person,** who chooses a model of it as they do with Claude or ChatGPT. A list of AIs that has one entry for each computer would ask people about machines. A model's own name is how it is known everywhere: in what somebody chose, in a conversation, to a run. So no two of a server have the same name, and one that is gone and comes back is the same one. The name that an administrator gives it stands beside that and is for people alone, so a new one changes nobody's choice.

**A model that somebody chose is never replaced by another.** Where it was taken away, or its money is spent, the person hears so and chooses again. Models differ in who reads what is written to them, so going on with the next one would send words where nobody meant them to go.

**Paid models go through one provider,** OpenRouter. It has the models of nearly all companies behind one address and one key, says with each answer what it cost, and its terms allow that a program of one's own serves one's people. With each company's own interface the hub would need to know several forms of question and a list of prices that is never right.

**A limit is money, for each person, model and month,** and not a number of questions, since one question of an agent can cost a hundred times what another does. The hub works out before each answer how long it may be for what is left, and counts what it cost afterwards. One answer at a time for each account and model keeps that true without locking anything. A paid model belongs to nobody until it is given to somebody, as whoever runs the server pays for all of them.

**It is better at one of the two jobs.** The assistant's. As the builder it was not dependable at first ([measured on 20 December](../../eval/REPORT-2026-12-20.md)); since [25](#25-opencode-2-works-with-the-open-models) it is, on a card with 16 GB, but it takes minutes for what other AIs do in one. The help says so, and people can connect another AI beside it.

## 22. A computer at home asks the hub for its questions

**Question.** The graphics card that a model wants is mostly in a PC at home, and the server is somewhere else. How do the two come together without anybody setting up a tunnel, a VPN or a port of their router?

**Decided.** With a program of ours for that computer, `tilee-ai` (`crates/ai`), and one line for its terminal that the page shows. It connects outwards: it holds a request at the hub that is answered once somebody asks something, and brings the answer in pieces, each with a request of its own. It also does what people would otherwise have to know: which model fits the card, where to get it, how to start it.

**Why requests, and not a WebSocket or one long answer.** They pass through every proxy that a hub stands behind and every network that a home has, and none of them has to be told anything. A piece that got lost is sent again. It costs up to a dozen small requests a second while an answer is written, from one computer.

**Why the program is ours.** llama.cpp has all that is hard, and the program fetches it as it was released and changes nothing. What is ours is the choice and the connection. Ollama or LM Studio would have to be installed first and told how much context to give, and would still need a way to the server.

**Whoever has one of them already keeps it.** With `--mine` the program passes on to Ollama, LM Studio, vLLM or llama.cpp, and leaves them as they are. It finds them only at the address that each has by itself, so that nothing has to be typed. Whether an agent can work with the model is tried and not believed: the first question has a tool, and the context is what the program really gives, as most of them drop without a word what does not fit.

**Why its models are a list in the code.** Each is a file at a fixed commit with its checksum and with how much memory it needs, so that what was tried here is what people get. "The newest" would be another one tomorrow.

**Why a line for a terminal, and not a file to click.** What a browser downloads is stopped by Windows and macOS unless its maker pays both of them for a signature. What a terminal fetches is not. Where the server itself runs on such a computer, Tilee Server has the program already and starts it without a terminal.

**Nobody is asked about an AI where the server has one for them.** It is there without a sign-in, so the first visit goes on with it, and an AI of one's own is a choice for later, in the settings. In place of the question stands one line on whose computer answers and who could read along.

**The connection says nothing of language models but in one place.** A computer says what it does and answers questions whose body the hub passes on. Pictures and speech can take the same way, with a word for what kind of model it has.

**Whoever has the computer reads the conversations.** The page and the guide say so to the administrator who connects one. It is why only an administrator connects one and says for whom, why the page names the computer beside its model, and why there is no pool of computers that anybody adds.

## 23. Each person has their AI installed in their own workspace

**Question.** The published workspace has only OpenCode. How does somebody with a subscription get Claude Code, Codex, GitHub Copilot CLI, Grok Build or the Antigravity CLI without building an image?

**Decided.** At the page they press "Install". Their runner fetches the vendor's own package, checks its size and checksum against those of the version that we tested, and unpacks it unchanged, for this one workspace. Then they sign in with their own account, as ever.

**Why not in the server's installer.** An AI belongs to one person, with their account and their vendor's terms. Whoever sets the server up decides that for nobody else, and a workspace without one carries nothing of it.

**Why not the vendor's install script.** It brings whatever version is newest, and changes a home that updates keep. What the runner relies on in these programs is tried with one version ([risks](11-risks.md#vendors-change-their-agents)).

**Two programs unpack most of themselves at their first start.** Whoever could write where they do that would decide what they run, with the person's sign-in at hand. In the image that is done once while it is built. Here the program does it as its own user, and the runner takes over only what has the checksum that it had when we tried it.

**It costs** a download of 105 to 325 MB for each program after every update, as the container that has it is a new one then. A volume of its own would save that, and would be one more thing to clear when a workspace goes, or when a new image wants another version.

## 24. The plain chat is a page of its own

**Question.** The assistant reads its manual, the board and the person's notes before it answers. A family with a model on their own server also wants what other chat apps are: open it, ask, read. Where does that go?

**Decided.** At `/chat`, with the same account, as an app of its own on a phone's home screen. The hub asks the model itself, with the conversation and a few lines before it, and no agent runs. Whoever may use the server's model has it, and a new account is shown both addresses.

**Why not a third tab in the board's chat.** That chat is a workspace's: it waits for one to wake, its answers are runs, and its page loads the board first. Without all of that, the first word is there as soon as the model has it, also for a person whose workspace sleeps or who has none.

**The board knows of the chat, and the chat nothing of the board.** The assistant may look into the conversations when its person asks it to, because "what did the chat say about that?" is a question to an assistant. The other way round, the model would need tools, and the page would be the board's chat once more. Only a run that answers the person on their board may look there, no routine and nobody else's, and its manual says when: what it reads there goes to the vendor of the person's AI, which the chat itself never does.

**Only the server's own models.** Subscriptions are signed in to in a workspace, and their vendors have chat apps of their own. Whoever may use several of the server's chooses one for each conversation, and each question says which.

**It costs** a place in the queue for a model, where a long conversation and a run of the same account take turns ([28](#28-a-short-question-does-not-wait-for-a-tile)).

## 25. OpenCode 2 works with the open models

**Question.** An open model needs a program that gives it its tools, runs them and keeps the conversation. Until now that was OpenCode 1.19. Is it the best one for what people do with Tilee?

**Decided.** OpenCode 2. One local model did 21 tasks from daily use three times each in OpenCode 1.19, in OpenCode 2 and in Hermes Agent ([measured on 30 December 2026](../../eval/REPORT-2026-12-30.md)). OpenCode 2 passed all 63 runs, Hermes 62 and OpenCode 1.19 58. Between the first two the numbers show no difference. OpenCode 2 is a single program that a workspace starts as it started the old one, goes on with the keys and the conversations that people have, and is the version that is still developed.

**Its version is fixed,** as that of every agent program. The one in the image is the one that was measured. [`eval/local/`](../../eval/local/README.md) measures the next one.

**It costs** time: a tile takes about half as long again as with OpenCode 1.19. And it takes the old conversations over by itself in the background, for as long as it runs. A run begins only once its own is there, which took some seconds with a thousand of them.

**It searches the web with Exa,** where a run may use the internet. That asks for no key and no account, so it works with every model. The words that it searches for go to that service, and the page and the [operator guide](../operator-guide.md#how-much-internet-a-run-has) say so.

## 26. A tile's buttons reach a service through a script of the tile

**Question.** People want a tile that does something: play the next song, dim a lamp. A tile has no network, and that is most of what keeps a board safe. How does a press get out?

**Decided.** The tile asks for an action by its name, and a script of the tile does it in its person's workspace. `widget.json` says which actions there are, in words, and which hosts and keys the script gets. The person agrees to that once, and is asked again when it becomes more.

**Why not open the network for the tile's page.** Then its page would hold the key, and could send what it shows to any host it was given, for everyone who looks at it. A script gets the key, and the page never does.

**Why not calls that the hub makes.** A service's calls could be described in `widget.json`, with the key put in by the hub. Then the hub would hold keys that it cannot read today, and would call strangers' addresses with them. And most services need more than one call for one press: a sign-in renewed, a device looked for first.

**Why a script anew for each press.** Nothing has to be kept alive, restarted or watched, and nothing of one press is left for the next. A program that waited for presses would save 50 milliseconds of about half a second, which the service's own answer takes.

**Why users of their own, and why two.** A press must not wait behind a refresh, which may take a minute, and what it reaches is narrower: the hosts that were agreed to. Two of them let two tiles go at once. A third would cost memory in every workspace for a moment that hardly comes.

**A press, and not a promise of the tile's.** The browser tells the page that somebody pressed inside the tile's frame, not what. So the page can hold back what a tile does by itself, and cannot tell a press on "Next" from one on "Buy". That is said where the person agrees, and it is why a tile with buttons can be neither shared with its buttons nor offered in a gallery yet.

**Not done yet:** buttons for people the owner names, tiles from a gallery with buttons, the actions of a project (its own contract would name them), and devices at home through the connector.

## 27. Copies of the backups go wherever the operator likes

**Question.** A backup on the server's own disk is lost with it. Where should a copy go, and who may read it there?

**Decided.** Wherever whoever runs the server likes. [rclone](https://rclone.org) knows a folder, a Nextcloud, storage with an access key and some seventy other services, so Tilee has code for none of them. A copy is encrypted before it leaves, with [age](https://age-encryption.org), which the workspaces' image has anyway. The place is therefore only a matter of price and trust in its reliability, not of who can read it.

**The key is made by the server and shown once a place is set.** A password that somebody thinks up is weaker, and they would type it once and forget it. A key that only the server has would be lost with the server. So it asks the person to keep it somewhere else, and shows it again at any time, also before Tilee is removed.

**Each server has a mark of its own in the names,** and clears up only its own copies. After a disaster the new server is often given the same place, and must not push out the copies it is about to need.

**It costs** the whole copy every night, as an encrypted file has nothing in common with the one before it. A program such as restic sends only what changed, but its copies open only with that program, and a broken part can take several of them with it. At the size of a household's Tilee the whole copy is cheap enough.

## 28. A short question does not wait for a tile

**Question.** A family has one model on one graphics card. A tile takes it minutes, in a dozen answers one after the other, and the longest of them writes the whole tile. Somebody else opens the plain chat in between and asks what to cook. How long may they wait?

**Decided.** Not at all, if their conversation is short. The program with the model has one more place for such a question and writes two answers at the same time, each somewhat slower. And where somebody does wait, those who sit there and read go before what an agent does by itself, and each is told how many people are before them.

**Measured** with one build and three people who chat, on a card with 16 GB ([report](../../eval/REPORT-2027-01-01.md)): the longest that one of them waited for a first word fell from 183 seconds to 22, and the tile was done no later. A second place beside the build gave most people their first word within a second or two, but the build took a fifth longer and every answer came at a third of its speed, so there is one.

**Why both answers share one memory.** What a model remembers of a conversation is most of what it takes on a card beside its own size. Two places with a memory each would halve how much a build can read, for a second answer that is seldom there. llama.cpp lets all places take from one.

**Both have to fit into it.** When that memory was full, llama.cpp stopped one answer, went on with the other and read the first one anew, again and again: nothing broke off, but one answer of a build took seven minutes. So the hub guesses how long each is, and a question goes beside a build only where there is room for both. Otherwise it waits for the build's next pause, as it did before.

**Why only short ones.** A long conversation takes the card for itself while it is read, and a build beside it would stand still. What is short is guessed from its length before anything is asked, since the model's own count would come too late.

**Why an agent is not passed by for ever.** On a busy evening there is always one more question. So a step that has waited for two minutes goes before whatever came after it.

**Why people and not questions are counted.** One person's agent can have several requests waiting, and "6 before you" would be wrong as soon as one account has one turn. It is said of nobody who they are, only how many.

**It costs** the computer at home a newer `tilee-ai`, which says that it has the place. With an older one, or with a program of one's own that cannot say how many it has, answers follow one another as before, and the order and the count are there all the same.

## 29. A server can be just the chat

**Question.** A family that wants a chat of its own and no board had to set up both. Each person took a workspace, with its memory and its image, for something they did not open. How does a server begin with the chat alone, and get boards later?

**Decided.** With one setting, `BOARDS=off`, which is the first question of the ready server. The same hub and the same page run, and everything of a board is out of reach: its addresses lead to the chat, and nothing speaks of it. The images for workspaces are not fetched. "Add boards" takes the setting away again, fetches them, and starts the server with them.

**Why not a program of its own.** Accounts, invitations, signing in, the models and who may use them are the same, and so is the way from one to the other: nothing has to be moved.

**Why a workspace only when somebody opens their board.** After "Add boards", a workspace for everyone at once would take a place and memory for people who only chat. So the first visit of an account that came before is put off, and begins with the board itself. If there is no place left then, the board is kept by the hub, as on a server where people bring their own workspace, and each later visit tries again.

**Why not back.** Boards hold what people made. The setting deletes nothing, so an operator can hide them by hand, but no button offers it.

**It costs** a second wording where a sentence speaks of the board, such as on the sign-in page. Where it only meant the account, it now says so on every server.

## 30. On Windows Tilee Server brings its own Linux

**Question.** On a Windows computer the server ran in Docker Desktop. That only runs while somebody is signed in, opens its window when it likes, has terms of its own, and a person who knows nothing of Docker has to look after it. How does a Tilee run there without it?

**Decided.** Tilee Server makes a small Linux for Tilee alone in WSL 2, the part of Windows that has a place for one: an Alpine as it is published, known by its checksum, with Docker from Alpine's packages. A scheduled task of Windows starts it with the computer, and looks every five minutes whether it is still there. All else is as it was: the same image of the server's program, the same questions, only that Docker is called through `wsl.exe`.

**Why Alpine and its packages.** It is 4 MB and brings Docker, Compose and their corrections itself, so nothing of it is built or published by us. It starts nothing but `dockerd` and `pasta`, and brings itself up to date each time before that.

**Why Docker runs in a Linux within that one.** Updates in place pile up, and what breaks in there nobody at home can repair. So the outer Linux only holds Docker's volumes and one script (`tilee-docker.sh`), and Docker runs in a whole system of its own beside them, a folder with namespaces of its own. "Renew the Linux" makes a second one from fresh packages while the first one runs, gives it the images, and lets it have the volumes once the first has ended. Tilee then [tries itself](#32-an-update-that-fails-goes-back-with-the-data), and if something does not work that worked before, or nobody says for half an hour that it does, the first one runs again. Nobody can open Tilee for about a minute.

**Why a folder and not a second system of WSL's, or a disk.** Those would need an administrator again, or a place where Windows shows one's files to the other. And when a system ends whose first program has its own namespace, everything in it has ended: nothing of it can still write into the volumes that the other has by then.

**Why a task and not a service.** Windows gives each person WSL systems of their own, and a service would be another person. A task can run as its person before they sign in, and whoever is an administrator sets that up for themselves without typing a password.

**One that is in Docker Desktop moves only when somebody says so.** Two Dockers at once cannot both have the ports, so Tilee stands still while the last of it is copied. Images and volumes go from one Docker into the other, as they are. The old one is deleted later, by a button, once somebody has seen that everything arrived; until then it is what brings a failed move back.

**A Mac keeps Docker Desktop.** It has no such place for a Linux. We would have to bring and care for a virtual machine.

**It costs** a Linux that we answer for. Alpine corrects each of its versions for two years, and only a renewal goes on to the next one: done in place that could not be taken back, and a renewal that fails would find the old system changed too. So before this is there for everybody, a renewal has to come by itself. And Windows leads other devices into it only with rules that an administrator has to allow.

**Not for everybody yet.** Until it has run long enough on more than one Windows, it is there only with `TILEE_OWN_LINUX=on`, and without that Tilee Server takes Docker Desktop as before. Whoever has their Tilee in there keeps it, without that too. With 0.7 Docker ran in the outer Linux itself. The next Tilee Server moves its folder into the first system and the volumes beside it, so every container is there as before.

## 31. A new standard look comes to every board once

**Question.** "Coloured tiles" became the standard look. A new board has it from the start, but one that was there names its look in its `theme.json`, also where nobody chose it. Who gets the new one?

**Decided.** Every board, once, whatever it had. The step of the database that comes with the update notes all accounts that are there (`looks_before`). The hub changes the boards that it keeps itself as it starts, and asks a workspace for its board's change as soon as that is there, as if the person had chosen the look. An account that is made later is never in that list, so nobody's own choice is undone.

**What stays.** Light or dark, the size of the text, the spacing, the tiles' colours and a picture of one's own, as when somebody chooses a look. The looks that a person made stay in `looks/`. What the board had is kept with all that was adjusted of it, and as long as the board has the standard look, a button in the settings brings it back.

**Why the hub and not the workspace.** A workspace on somebody's own computer is as old as its last update. The change of a look is something that each of them has always been able to make.

**It costs** a table, and that somebody who liked their look has to press once to have it again.

## 32. An update that fails goes back, with the data

**Question.** Somebody at home presses "Update", and the new version does not start. A new version takes the databases forward when it opens them, and the one before refuses them then. What does a person do who knows nothing of any of this?

**Decided.** Nothing. Just before the switch, the new release's program keeps what the version before starts from: the names of its images, its files with `.env`, and the server's own data. When the new version does not start, or finds that something does not work, all of that comes back at once and the version before runs again.

**The data always goes back too**, and not only after a step of the database. Each account has a file of its own, which is taken forward when somebody first opens it, so the version of one file says nothing of the others.

**The copy lies in the volumes themselves.** To put it back is to rename files. That takes no time, needs no room on a disk that is perhaps full, and can be taken up again after a power cut. The backup before the update stays what it was, for everything else.

**The server stands still while it is copied**, after both containers have stopped, so nothing that somebody does falls between the copy and the switch.

**Only while hardly anybody can have used the new version.** Once it has tried itself, seconds after it started, the copy goes. After an update that was broken off, nobody knows how long the new version ran, and going back could lose days; so it does not go back then.

**A hub that starts is not enough.** That it answers says nothing of a person whose data it cannot read, or of a page that stays empty. So the new version tries itself from inside (`tilee-hub admin try-itself`): it reads what is stored of every account, and loads the page and the board of an administrator with a sign-in of its own that ends right after. Nobody outside is asked, and it says whose data or what it was. The version before is asked first, so that something that was broken already holds no update up. A person who signs in would be a better witness, but at night none comes, and that none came says nothing of the version.

**The workspaces come last.** They are not touched before the new server runs, and an older workspace gets along with a newer server.

**It costs** the room for the server's data a second time during an update, and about a second more in which nobody reaches it.

## 33. A backup comes back with one command, whole or not at all

**Question.** Every server makes backups, but bringing one back took a list of commands that changes with what is broken. Somebody at home whose computer has died cannot do that, and then the backup is worth nothing to them.

**Decided.** One command brings all of it back (`scripts/restore`, and `restore` in the ready server): the server's data and every workspace, on the same computer or on one that was just set up. It asks only which backup.

**What is there is moved aside, not deleted,** in its own volume, and the archive is unpacked beside it first. So the two change places by renaming, and it does not matter at which moment the power goes: what is there is either whole or can be put back. The server then tries itself, as after an update ([32](#32-an-update-that-fails-goes-back-with-the-data)), and only then the old data goes.

**What was there becomes a backup too.** People bring back the wrong one, or find that they need something from yesterday after all. The ready server backs up first, and offers that one at the top the next time.

**What was forbidden stays forbidden.** Who was suspended or deleted since the backup stays so, by the records that lie beside the database, and every session of that day is ended.

**The workspaces are not all or nothing.** Each comes back by itself. One that cannot keeps what it had and is named, as it would help nobody if one person's broken database kept the others from their boards.

**Left out:** choosing single people or tiles out of a backup. A tile has its own history for that, and one workspace can be brought back by hand.

## 34. At home a server signs for itself

**Question.** In a home network Tilee was not encrypted, because no public authority signs for a name or address there. So whoever is in the same Wi-Fi could read along, and browsers refuse the microphone, notifications and passkeys. How does it get a certificate that works with the internet cut off?

**Decided.** The server makes an authority of its own (`scripts/own-authority`), and each device is told once to trust it. Caddy signs with it (`compose/own-authority.yaml`). Where people open Tilee first, at `http://<name>`, they get a page that shows their device how, and that leads on as soon as it works (`docker/own-authority/`).

**What somebody trusts there must do no harm elsewhere.** An authority on a phone can usually sign for every site, a bank's too. This one names in its certificate the one name it is good for, which browsers and systems check. Its key is used once and never written down; the one that stays on the server was signed with the same limit.

**Why not a name of ours with real certificates,** as some makers of devices have it. The names of every home would lead through a service of ours that has to answer forever, and that has to be reached every few weeks for the next certificate.

**Why the page is not encrypted.** It cannot be, before a device trusts the server. It holds nothing secret. An invitation stands behind the `#` of its address, which a browser keeps to itself until the page there is encrypted. Somebody who can change what passes in the same network could put another certificate in place of ours, which is why the page says to load it only at home.

**It costs** two minutes on each device. And what has no screen of its own for that, such as a connector or a workspace on another computer, does not know the authority yet.

## Put off

| What | Why not now | Look again when |
|---|---|---|
| **Certificates for Tilee Server**, so that no system warns of it | About 100 dollars a year at Apple alone, and Microsoft's service takes no individuals in Europe | Enough people download it, or a foundation signs it for free |
| **PostgreSQL for accounts and sharing** | One more thing to run, for nothing | A hub has to run on two machines |
| **Redis, or something like it, between hubs** | There is one hub | The same |
| **A queue with workers of their own** | What takes long has its own threads in the hub | One machine is no longer enough for it |
| **Terraform** | With one server it saves nothing | The second server that we run ourselves |
| **Proof of what another server runs**, by hardware | Few have it, and it was broken with the machine in hand | Servers with many people want it from each other |
| **Changing a tile across servers**, lists, whole boards | Looking has to prove itself first | People ask for it |
