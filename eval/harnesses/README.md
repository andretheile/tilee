# One model, three harnesses

A harness is the program between Tilee and a model: it gives the model its tools, runs them and keeps the conversation. This folder measures what the harness adds, with everything else the same: OpenCode 1.19 (the one a workspace has today), OpenCode 2 and Hermes Agent, each with the same local model on the tasks of [the benchmark](../README.md).

One command does it, on the computer with the graphics card:

```sh
node eval/harnesses/compare.mjs --reps 3 -- --look
```

For every repetition of a harness it starts a hub and a workspace of their own in Docker, makes the account `evaltester` on that hub, runs `eval/bench.mjs` there, and takes all of it away again. So no run finds the tiles or the assistant's notes of another, no real account and no server is involved, and nobody signs in anywhere. The harnesses take turns, each repetition beginning with another one: a comparison that is stopped after a repetition is still a fair one.

## What it needs

- **Docker** with Compose 2.26 or later, **Node** 22.22 or later and **pnpm**, and about 25 GB of free disk for the images.
- **llama.cpp's server** with the model, on the computer itself. Below is the model of [20 December](../REPORT-2026-12-20.md).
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
   llama-server --model <the model's file>.gguf --alias muse-glimmer-1.5-30b --ctx-size 65536 --parallel 1 --n-gpu-layers all --host 0.0.0.0 --port 8080
   ```

   - `--ctx-size 65536`: Hermes refuses a model that reads less than 64,000 tokens at once, so all three get this much, more than the 49,152 of 20 December. With those the model took 13.3 GB of the card, and this should take a little more. See that it fits before the night: if the card runs full, the server says so as it starts, or the answers come at a fraction of the 35 tokens a second.
   - `--alias`: a short name. The table has it.
   - `--host 0.0.0.0`: the harnesses run in containers, which do not reach a server that listens for `127.0.0.1` alone. Then others in the same network reach it as well, so stop it after the comparison.

3. **Try it** with two tasks. The first time builds the images, which takes a good quarter of an hour; the tasks take a few minutes for each harness.

   ```sh
   node eval/harnesses/compare.mjs --reps 1 -- --look --task shopping-delete --task countdown-build
   ```

   It says which model it found and how much that reads at once, or what is in the way.

4. **Run it for the night**: the command at the top. On 20 December the model took about two and a quarter hours for three repetitions of 23 tasks. There are 25 now and three harnesses, so expect about eight hours. The computer must not go to sleep, or start again for an update.

5. **Read the result.** The last thing it prints is the table, and everything is in `eval/results/harnesses-<time>/`: the table (`RESULTS.md`), what it was made with (`setup.txt`), a result file with every answer and every check for each repetition, the pictures of the tiles, and what each workspace logged.

Ctrl-C stops it, and takes the hub and the workspace away; the repetition that it was in leaves no result. If it could not, because the computer went off, the next start takes them away. The images stay, for the next time: `docker image rm $(docker image ls --quiet 'tilee-harnesses-*')` removes them.

`--harness hermes` (or `opencode-1`, `opencode-2`; repeatable) runs one alone, `--model-url` says where else the model answers (as a container sees it), `--model` which one it is where the server has several, `--out` where the results go, and `--no-build` takes the images as they are. What follows `--` goes to `bench.mjs run`: its tasks, levels and `--look`.

## On Windows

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
- **One model.** Another may get on better with another harness.
- **Three repetitions show large differences, not small ones.** 25 tasks three times are 75 runs for each harness: a lead of two or three passed runs may well be chance.
