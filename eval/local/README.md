# The benchmark on your own computer

How well does Tilee work with a model on your own graphics card? This runs the 21 [daily tasks](../README.md#what-one-person-asks-for-in-daily-use) of the benchmark with one, as Tilee uses it: a hub with a model of its own, and a workspace in which OpenCode works with it.

```sh
node eval/local/run.mjs --reps 3
```

For every repetition it starts a hub and a workspace of their own in Docker, makes the account `evaltester` on that hub, runs `eval/bench.mjs` there, and takes all of it away again. So no run finds the tiles or the assistant's notes of another, no real account and no server is involved, and nobody signs in anywhere.

What it gave on a card with 16 GB is in the [report of 30 December 2026](../REPORT-2026-12-30.md): 63 of 63 runs passed, and 21 of 21 the night after, through Tilee's own hub.

## What it needs

- **Docker** with Compose 2.26 or later, **Node** 22.22 or later and **pnpm**, and about 15 GB of free disk for the images.
- **llama.cpp's server** with a model, on the computer itself. The one measured here is [`Muse-Glimmer-1.5-30B-IQ3_XS.gguf`](https://huggingface.co/bartowski/Muse-Glimmer-1.5-30B-GGUF) (12.3 GB), for a card with 16 GB. For a card with more, see [below](#a-card-with-20-gb).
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
   llama-server --model <the model's file>.gguf --alias muse-glimmer-1.5-30b --ctx-size 131072 --parallel 1 --n-gpu-layers all --cache-ram 4096 --host 0.0.0.0 --port 8080
   ```

   - `--ctx-size 131072`: how much the model reads at once. When a conversation comes near that, OpenCode has the model write a summary and goes on from it, which takes time. On a card with 16 GB, everything on it together took 14.4 GB with this. See that it fits before the night: if the card runs full, the server says so as it starts, or the answers come at a fraction of the speed. Then take 98304. Tilee needs 32768 at least.
   - `--cache-ram 4096`: how many MiB of the computer's memory the server may fill with conversations that it has read, so that it need not read them again. By itself it takes up to 8192.
   - `--alias`: a short name. The table has it.
   - `--host 0.0.0.0`: the hub runs in a container, which does not reach a server that listens for `127.0.0.1` alone. Then others in the same network reach it as well, so stop it after the benchmark.

3. **Try it** with two tasks. The first time builds the images, which takes a good quarter of an hour; the tasks take a few minutes.

   ```sh
   node eval/local/run.mjs --reps 1 -- --task kurz-hintereinander --task loeschen-fehlt
   ```

   It says which model it found and how much that reads at once, or what is in the way.

4. **Run it for the night**: the command at the top. Three repetitions of the 21 tasks took about five hours on the card with 16 GB. The computer must not go to sleep, or start again for an update.

5. **Read the result.** The last thing it prints is the table, and everything is in `eval/results/local-<time>/`: the table (`RESULTS.md`), what it was made with (`setup.txt`), a result file with every answer and every check for each repetition, the pictures of the tiles, and what each workspace logged.

Ctrl-C stops it, and takes the hub and the workspace away; the repetition that it was in leaves no result. If it could not, because the computer went off, the next start takes them away. The images stay, for the next time: `docker image rm tilee-eval-hub:local tilee-eval-workspace:local` removes them.

`--model-url` says where else the model answers (as a container sees it), `--model` which one it is where the server has several, `--out` where the results go, `--no-build` takes the images as they are, and `--no-look` leaves out the look at the tiles in a browser. What follows `--` goes to `bench.mjs run`: its tasks and levels, and `--tasks eval/tasks` for the other 25 tasks.

## A card with 20 GB

What do 4 GB more give? Room for the same model with 4 bits to a weight in place of 3: [`Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf`](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF) (15.7 GB), from Meta itself, which trained the model for these 4 bits. Meta says that it loses 2 % against the whole model on average, so a still larger file has little left to give.

- **It should fit**, which nobody has tried yet. Files are counted in billions of bytes and a card's memory in units 7 % larger, so the file takes 14.6 of the card's 20 GB. On the card with 16 GB, everything else (the context, the server's own room and the desktop) came to about 3 GB. That makes about 18 GB. The usual 4-bit files of others, such as `Q4_K_M` (17.3 GB), would leave nothing free.
- **The maker of the card does not matter.** llama.cpp has a build with Vulkan, which runs on cards of AMD, Nvidia and Intel. A build made for one maker's cards may be faster, but it is one more difference.

**For a fair comparison, change the file and nothing else.** The other side is the 3-bit file, and `setup.txt` beside its results says what they were made with. Take the same revision of Tilee (`git checkout <revision>`), the same build of llama.cpp (`b13526` in December), the same context of 131,072 tokens and the same options of the server. Two things must differ: `--model`, and the name in `--alias`, for example `muse-glimmer-1.5-30b-4bit`, as the table adds up what has the same name.

1. **Run the 4-bit file** for a night, as above.
2. **Run the 3-bit file** too, on the same computer. Only two files on one card can be compared in their time: between two cards, the time says more about the cards.
3. **Look at the time and at the pictures, not only at what passed.** The 3-bit file passed all 63 runs on 30 December, so these tasks leave a better file nothing to win. It can still be quicker, need fewer attempts, or make nicer tiles. The 25 tasks in `eval/tasks` are others to try, with `-- --tasks eval/tasks`.
4. **Put both together.** The folder `eval/results/local-<time>/` holds the answers to made-up tasks on a made-up account, so it can be sent to the other person. One table over both, and a page that shows two tiles for the same task without saying which file made which:

   ```sh
   node eval/bench.mjs table --out both.md <one folder>/*.json <other folder>/*.json
   node eval/bench.mjs compare <result files of one label> <result files of the other label>
   ```

## On Windows

- **Start the server with `--load-mode none`** as well. Otherwise Windows keeps the whole file in the computer's memory too, beside WSL and Docker.
- **Leave Windows some memory.** On a PC with 32 GB, of which WSL may take 24, Windows had less than 0.2 GB left for some seconds: Docker Desktop, a Tilee Server and `--cache-ram 4096` were too much together. Close what the benchmark does not need. Less for `--cache-ram`, such as 1024, should help too, which nobody has measured yet.
- **With Docker Desktop**, a container reaches a Windows program that listens for `127.0.0.1` alone, so `--host 0.0.0.0` can stay out.
- **With Docker installed in WSL itself**, `host.docker.internal` is WSL and not Windows. Where WSL's network is mirrored (`wslinfo --networking-mode`), WSL reaches the server at `127.0.0.1`, and a small relay there takes the hub to it. Its port must be another than the server's, as Windows and WSL share them. With the server at `--host 127.0.0.1 --port 8081`, and `172.17.0.1` the address of Docker's bridge (`ip address show docker0`):

  ```sh
  socat TCP-LISTEN:8080,bind=172.17.0.1,fork,reuseaddr TCP:127.0.0.1:8081
  ```

- **WSL stops when nothing of it is open**, and the benchmark with it, so keep its window open for the night.

## What it does not say

- **One model with one program.** Which program stands between Tilee and the model was settled [on 30 December](../REPORT-2026-12-30.md): OpenCode 2.
- **Three repetitions show large differences, not small ones.** 21 tasks three times are 63 runs: a lead of two or three passed runs may well be chance.
- **A tile that passed can still look wrong.** The checks find words that are cut off, but not everything that a person sees at once ([what they missed](../REPORT-2026-12-30.md#once-more-through-tilees-own-hub)). So look at the pictures.
- **The web is not the same every day.** One task searches it, with Exa, which asks for no key but answers only so often in a row. What is searched for goes to that service.
