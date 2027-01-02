# Journeys

End-to-end tests of a whole Tilee, set up as [`docs/running-a-server.md`](../../docs/running-a-server.md) tells an operator to and used as people use it. Nothing in between is replaced: a journey's Tilee has the real hub, proxy, certificates, provisioner and a real workspace in a container for each person, on a server of its own, and people come to it with a browser.

The browser tests in `e2e/tests/` cover every corner of the page in seconds, with a fake runner. A journey is for what those cannot show: that the parts work together, that a server survives what happens to servers, and that several servers get along. So there are few of them, and each tells a story from a person's side. An edge case of one part belongs in that part's own tests.

## Running them

```sh
pnpm journeys                     # all of them; the first run builds the images, which takes a while
pnpm journeys together            # one file
pnpm journeys -g "power cut"      # by title
```

They need Docker with the right to start privileged containers, about 3 GB of memory and 6 GB of disk for each worker (`--workers=1` for a small computer) and `pnpm exec playwright install chromium` once. Runs do not disturb each other, nor a Tilee on the same computer; everything a run made goes with it. Only `official.spec.ts` needs the internet, for GitHub's registry and Sigstore's keys. A run that was killed leaves containers and a network with the label `tilee.journeys=<run>`.

On a Linux computer, switch IPv6 off for new network interfaces first: `sudo sysctl net.ipv6.conf.default.disable_ipv6=1`, until the next restart. Otherwise each container that starts gives the computer an address, and Chromium then breaks off every request that is running, also those of a person in another journey: their page says that the server cannot be reached. The run says so when it happened.

A failed journey prints what each page showed and the end of every container's log, and keeps a trace of each page and the whole logs in `e2e/journeys/test-results/`.

| Variable | What it does |
|---|---|
| `JOURNEYS_HUB`, `JOURNEYS_LINK`, `JOURNEYS_PROVISIONER`, `JOURNEYS_SERVER`, `JOURNEYS_WORKSPACE` | An image to use for that part instead of building it from this checkout, such as a published release's |
| `JOURNEYS_AGENTS` | A workspace image with the agents' programs, as `docs/running-a-server.md` has you build it: `agents.spec.ts` runs only then. It has the real programs, each but Claude Code, pass their checks and work, with a stand-in for their vendors' models ([`e2e/fixtures/real-cli`](../fixtures/real-cli/start.mjs)) |
| `JOURNEYS_OFFICIAL` | The version of an official build of this very commit, such as `0.6.0`: the journey in `official.spec.ts` that brings a server over to it runs only then, as `release.yml` does with what it has just published. `JOURNEYS_OFFICIAL_SIGNER` names who signed it when that is no release |

## Writing a journey

A file in `tests/` for each theme, with a line at its top that says it. `../support/journey.ts` gives the test what it needs:

```ts
import { devices } from '@playwright/test';
import { expect, test } from '../support/journey.ts';

test('a person gets a list from their AI and finds it on their phone', async ({ journey }) => {
  const mira = await journey.arrives('Mira');
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  const phone = await journey.alsoOn(mira, devices['Pixel 7']);
  await expect(phone.inside('todo').getByText('What must not be forgotten?')).toBeVisible();
});
```

- **`journey`** brings people and servers. `arrives` is the whole way from an invitation to a board with an AI; `invited`, `alsoOn` and `stranger` are for the rest. People come to a Tilee that the tests of a worker share, each with an account of their own, so leave that one running and as it is.
- **`journey.anotherTilee(name, { compose, env })`** is a Tilee for this test alone, for a second server or for one the test updates, breaks or sets up differently. `compose` names further compose files, `env` lines of its `.env`. It takes about 15 seconds. Servers find each other by name, `https://<name>.internal`, on a network whose addresses count as public.
- **A `Person`** (`support/person.ts`) does everything through the page, with what a person sees and presses. A journey never calls the API and never looks into the data. When several journeys need the same steps, they become a method there.
- **`person.line`** is their connection: `cut()` and `mend()`. **A `Tilee`** (`support/tilee.ts`) has what happens to its server (`powerCut()`, `unplug()`, `plugIn()`) and what its operator does (`update()`, `admin()`, `runChanged()` for a changed build), and `tilee.machine.run()` is for anything else an operator types, in the folder of the checkout. `Machine.rent(name)` (`support/machine.ts`) is one more server with Docker, the images and no Tilee, and `tilee.withMachine(name)` is one that runs workspaces for that Tilee.
- **The AI** is a stand-in (`e2e/fixtures/fake-cli`). The third argument of `ask` names a script in `agent/`, which it runs in the workspace as its own command. What such a script does, an agent does.
- **Problems nobody looked at** fail a journey as well: an error in a page, or a request to a host that is none of the servers.

`support/tilee.ts` is the only file that knows how Tilee is installed and what its parts are called. A part that moves to another program changes that file, and the journeys stay as they are: they say what must not change. A new part with an image of its own gets a line in `IMAGES` in `support/run.ts`.

Two things to know about tiles, which run in frames of their own. A tile may not take the keyboard by itself, and Playwright's `fill()` looks like that to the page, so type with `person.type(field, text)`. Another person's tile takes presses only after "Press to use" (`putToUse` in `../support/press.ts`). And use Playwright's own headless Chromium: in the full one, the page takes the test's mouse for a tile that grabs the keyboard, which a real mouse does not cause.
