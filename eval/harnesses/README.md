# One model, three harnesses

A harness is the program between Tilee and a model: it gives the model its tools, runs them and keeps the conversation. This folder measures what the harness adds, with everything else the same: OpenCode 1.19 (the one a workspace has today), OpenCode 2 and Hermes Agent, each with the same local model on the 21 [daily tasks](../README.md#what-one-person-asks-for-in-daily-use) of the benchmark.

One command does it, on the computer with the graphics card:

```sh
node eval/harnesses/compare.mjs --reps 3 -- --look
```

For every repetition of a harness it starts a hub and a workspace of their own in Docker, makes the account `evaltester` on that hub, runs `eval/bench.mjs` there, and takes all of it away again. So no run finds the tiles or the assistant's notes of another, no real account and no server is involved, and nobody signs in anywhere. The harnesses take turns, each repetition beginning with another one: a comparison that is stopped after a repetition is still a fair one.

## What it needs

- **Docker** with Compose 2.26 or later, **Node** 22.22 or later and **pnpm**, and about 25 GB of free disk for the images.
- **llama.cpp's server** with the model, on the computer itself. Below is the model of [20 December](../REPORT-2026-12-20.md), whose file is [`Muse-Glimmer-1.5-30B-IQ3_XS.gguf`](https://huggingface.co/bartowski/Muse-Glimmer-1.5-30B-GGUF) (12.3 GB). It fits a card with 16 GB. For a card with more, see [below](#a-card-with-20-gb).
- Two free ports, 4410 and 4411, which only this computer reaches.

On Windows, everything here but the model's server belongs in a WSL terminal, the repository in WSL's own file system: the images take scripts from it, which Git for Windows would rewrite. The server may stay a Windows program. What else is different there is said [below](#on-windows).

## Step by step

1. **Get the repository** and what the look at the tiles needs:

   ```sh
   git clone --branch dev https://github.com/andretheile/tilee.git && cd tilee
   pnpm install --frozen-lockfile
   pnpm exec playwright install --with-deps chromium
   ```

   `--with-deps` asks for the password of the computer, for the libraries that the browser needs. The tiles are written in the font Inter, so install that as well (`fonts-inter-variable` on Debian and Ubuntu): with a wider one in its place, the look finds words cut off that a workspace shows whole.

2. **Start the model**, in a terminal of its own that stays open:

   ```sh
   llama-server --model <the model's file>.gguf --alias muse-glimmer-1.5-30b --ctx-size 131072 --parallel 1 --n-gpu-layers all --host 0.0.0.0 --port 8080
   ```

   - `--ctx-size 131072`: how much the model reads at once. When a conversation comes near that, each harness has the model write a summary and goes on from it, and Hermes does so early: with 65,536 tokens it wrote two for one small tile, which took half of its time. With 131,072 it wrote none. On a card with 16 GB, everything on it together then took 14.4 GB, and the model read about 1,200 tokens a second and wrote 37. See that it fits before the night: if the card runs full, the server says so as it starts, or the answers come at a fraction of that. Then take 98304. Hermes refuses a model that reads less than 64,000.
   - `--alias`: a short name. The table has it.
   - `--host 0.0.0.0`: the harnesses run in containers, which do not reach a server that listens for `127.0.0.1` alone. Then others in the same network reach it as well, so stop it after the comparison.

3. **Try it** with two tasks. The first time builds the images, which takes a good quarter of an hour; the tasks take a few minutes for each harness.

   ```sh
   node eval/harnesses/compare.mjs --reps 1 -- --look --task kurz-hintereinander --task loeschen-fehlt
   ```

   It says which model it found and how much that reads at once, or what is in the way.

4. **Run it for the night**: the command at the top. Three repetitions of the 21 tasks with three harnesses take about eight hours. The computer must not go to sleep, or start again for an update.

5. **Read the result.** The last thing it prints is the table, and everything is in `eval/results/harnesses-<time>/`: the table (`RESULTS.md`), what it was made with (`setup.txt`), a result file with every answer and every check for each repetition, the pictures of the tiles, and what each workspace logged.

Ctrl-C stops it, and takes the hub and the workspace away; the repetition that it was in leaves no result. If it could not, because the computer went off, the next start takes them away. The images stay, for the next time: `docker image rm $(docker image ls --quiet 'tilee-harnesses-*')` removes them.

`--harness hermes` (or `opencode-1`, `opencode-2`; repeatable) runs one alone, `--model-url` says where else the model answers (as a container sees it), `--model` which one it is where the server has several, `--out` where the results go, and `--no-build` takes the images as they are. What follows `--` goes to `bench.mjs run`: its tasks, levels and `--look`, and `--tasks eval/tasks` for the other 25 tasks.

## A card with 20 GB

What do 4 GB more give? Room for the same model with 4 bits to a weight in place of 3: [`Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf`](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF) (15.7 GB), from Meta itself, which trained the model for these 4 bits. Meta says that it loses 2 % against the whole model on average, so a still larger file has little left to give.

- **It should fit**, which nobody has tried yet. Files are counted in billions of bytes and a card's memory in units 7 % larger, so the file takes 14.6 of the card's 20 GB. On the card with 16 GB, everything else (the context, the server's own room and the desktop) came to about 3 GB. That makes about 18 GB. The usual 4-bit files of others, such as `Q4_K_M` (17.3 GB), would leave nothing free.
- **The maker of the card does not matter.** llama.cpp has a build with Vulkan, which runs on cards of AMD, Nvidia and Intel. A build made for one maker's cards may be faster, but it is one more difference.

**For a fair comparison, change the file and nothing else.** The other side is the 3-bit file on the 16 GB card, and `setup.txt` beside its results says what they were made with. Take the same revision of Tilee (`git checkout <revision>`), the same build of llama.cpp (`b13526` on 20 December), the same context of 131,072 tokens and the same options of the server. Two things must differ: `--model`, and the name in `--alias`, for example `muse-glimmer-1.5-30b-4bit`, as the table adds up what has the same name.

1. **Run the comparison** as above with the 4-bit file, all three harnesses for the night, or one of them in a third of the time (`--harness opencode-1`).
2. **Run one harness with the 3-bit file too**, on the same computer, if there is time. It should pass about as many tasks as on the other card. If it does not, something else differs. And only two files on one card can be compared in their time: between two cards, the time says more about the cards.
3. **Give more repetitions to the builder's tasks**: `node eval/harnesses/compare.mjs --harness opencode-1 --reps 6 -- --look --job builder`. The 3-bit file did 44 of 45 of the assistant's tasks on 20 December, so the builder has more room to get better. The 54 runs of each file show a difference of about 15 in 100, and no smaller one.
4. **Put both together.** The folder `eval/results/harnesses-<time>/` holds the answers to made-up tasks on a made-up account, so it can be sent to the other person. One table over both, and a page that shows two tiles for the same task without saying which file made which:

   ```sh
   node eval/bench.mjs table --out both.md <one folder>/*.json <other folder>/*.json
   node eval/bench.mjs compare <result files of one label> <result files of the other label>
   ```

## On Windows

- **Start the server with `--load-mode none`** as well. Otherwise Windows keeps the whole file in the computer's memory too, beside WSL and Docker.
- **With Docker Desktop**, a container reaches a Windows program that listens for `127.0.0.1` alone, so `--host 0.0.0.0` can stay out.
- **With Docker installed in WSL itself**, `host.docker.internal` is WSL and not Windows. Where WSL's network is mirrored (`wslinfo --networking-mode`), WSL reaches the server at `127.0.0.1`, and a small relay there takes the harnesses to it. Its port must be another than the server's, as Windows and WSL share them. With the server at `--host 127.0.0.1 --port 8081`, and `172.17.0.1` the address of Docker's bridge (`ip address show docker0`):

  ```sh
  socat TCP-LISTEN:8080,bind=172.17.0.1,fork,reuseaddr TCP:127.0.0.1:8081
  ```

- **WSL stops when nothing of it is open**, and the comparison with it, so keep its window open for the night.

## How a harness gets into a workspace

A workspace runs OpenCode by one program, `/opt/opencode/opencode`. Each image here is Tilee's own workspace with something else in that place, which takes the options that Tilee gives OpenCode 1.19 and answers in its lines. Tilee, its manual, its users kept apart and its checks do not change, and Tilee's page would call each of them OpenCode.

| | Program | What is in OpenCode's place |
| --- | --- | --- |
| `opencode-1` | OpenCode 1.19.6, the workspace's own | [`opencode.mjs`](opencode.mjs): the program as it is, told where the model is, and given a title |
| `opencode-2` | OpenCode 2.6.7, from npm | [`opencode.mjs`](opencode.mjs): puts Tilee's options and rules into the words of version 2, and its lines back |
| `hermes` | Hermes Agent 1.1.2, from its image on Docker Hub | [`hermes.py`](hermes.py): runs Hermes as a library, within the run |

The versions are in the [`Dockerfile`](Dockerfile), with their checksums. The run itself is described in [`compose.yaml`](compose.yaml), on top of the repository's file for a workspace on one's own computer.

## What it does not say

- **Hermes without what sets it apart.** Its memory, its skills, its helpers and its tools for files are off, and so are those of OpenCode: a Tilee workspace lets an agent act only by commands, which run as another user than the agent. This measures Hermes as Tilee would have it today, not Hermes at its best.
- **Time holds each harness's habits.** Tilee starts a new process for every message, and Hermes takes some seconds to start. One habit is left out: by themselves, both OpenCodes first ask the model for a title of every new conversation, for which it reads the whole first message, the manual among it. Nobody sees that title in Tilee, so they get one here. A workspace of today does not give OpenCode 1.19 any, so it takes longer to its first words than here.
- **Two settings of Hermes are not its own.** It would put the less usual of its tools behind a search for tools. Here it has five at most, and shows them all: with the search, a small model called little else. And it would ask the model for a medium effort. Here the model thinks as hard as its server lets it by default, as with both OpenCodes.
- **All three search the web with Exa**, where a task may use the internet. It asks for no key, but answers only so often in a row. By themselves the three differ: OpenCode 1.19 offers a local model no search, and so a workspace of today has none with OpenCode, while the other two take one of several. What is searched for goes to that service, and its answers change from day to day.
- **One model.** Another may get on better with another harness.
- **Three repetitions show large differences, not small ones.** 21 tasks three times are 63 runs for each harness: a lead of two or three passed runs may well be chance.
