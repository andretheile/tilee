// Several people with several boards open at once, each kept up to date by a live connection that the web
// front holds (crates/front): what changes reaches every one of them, and all of them come back by
// themselves, with what they missed, after the front crashed and after the hub was restarted.

import type { BrowserContext, Page } from '@playwright/test';
import { FakeRunner } from '../support/fake-runner.ts';
import { startRestartableHub } from '../support/hub.ts';
import { boardFiles, createAccount, expect, frame, isSamePage, markPage, signIn, test } from '../support/server.ts';

type Hub = Awaited<ReturnType<typeof startRestartableHub>>;

/** Ada's board on three devices, Ben's on one, and a stranger on the public link of Ada's tile. */
interface Open {
  hub: Hub;
  ada: FakeRunner;
  ben: FakeRunner;
  adas: Page[];
  bens: Page;
  stranger: Page;
}

async function withBoardsOpen(newContext: (hub: Hub) => Promise<BrowserContext>, run: (open: Open) => Promise<void>): Promise<void> {
  const hub = await startRestartableHub();
  const contexts: BrowserContext[] = [];
  const runners: FakeRunner[] = [];
  const context = async (handle?: string) => {
    const made = await newContext(hub);
    contexts.push(made);
    if (handle) await signIn(made, hub, handle);
    return made;
  };
  const account = async (handle: string, name: string) => {
    await createAccount(hub, handle, name);
    const runner = new FakeRunner(hub.direct, hub.admin('workspace-token', handle));
    runners.push(runner);
    await runner.commit('Initial board', boardFiles(1));
    await runner.connect();
    await runner.putData('echo', { text: `${handle}, first` });
    return runner;
  };
  try {
    const [ada, ben] = [await account('ada', 'Ada Example'), await account('ben', 'Ben Example')];
    const devices = [await context('ada'), await context('ada'), await context('ada')];
    const link = ((await (await devices[0]!.request.post('/api/shares/echo/public-link', { headers: { origin: hub.url } })).json()) as { url: string }).url;
    const open = async (from: BrowserContext, path = '/') => {
      const page = await from.newPage();
      await page.goto(path);
      await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
      await markPage(page);
      return page;
    };
    const adas = await Promise.all(devices.map((device) => open(device)));
    const bens = await open(await context('ben'));
    const stranger = await open(await context(), new URL(link).pathname);
    await run({ hub, ada, ben, adas, bens, stranger });
  } finally {
    for (const runner of runners) await runner.disconnect();
    for (const made of contexts) await made.close();
    await hub.stop();
  }
}

/** Every page of Ada's tile shows `text`, and Ben's board shows `bens`: each within `timeout`. */
async function shown({ adas, bens, stranger }: Open, text: string, bensText: string, timeout = 5000): Promise<void> {
  await Promise.all([
    ...adas.map((page) => expect(frame(page, 'echo').locator('#value')).toHaveText(text, { timeout })),
    expect(stranger.frameLocator('.tile-public iframe').locator('#value')).toHaveText(text, { timeout }),
    expect(frame(bens, 'echo').locator('#value')).toHaveText(bensText, { timeout }),
  ]);
}

/** All of them are live again, and no page was loaded anew for it. */
async function allBack({ adas, bens, stranger }: Open): Promise<void> {
  for (const page of [...adas, bens, stranger]) {
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live', { timeout: 30_000 });
    expect(await isSamePage(page)).toBe(true);
  }
}

test('a change reaches every open board of the person and the public link, and nobody else', async ({ browser }) => {
  test.setTimeout(60_000);
  await withBoardsOpen((hub) => browser.newContext({ baseURL: hub.url }), async (open) => {
    await shown(open, 'ada, first', 'ben, first');
    for (let round = 1; round <= 5; round++) {
      await open.ada.putData('echo', { text: `ada, round ${round}` });
      await shown(open, `ada, round ${round}`, 'ben, first');
    }
    await open.ben.putData('echo', { text: 'ben, second' });
    await shown(open, 'ada, round 5', 'ben, second');
    // A commit moves every board of hers to the new version.
    await open.ada.commit('Second version', boardFiles(2));
    for (const page of open.adas) await expect(frame(page, 'version').locator('#version')).toHaveText('version 2');
    await expect(frame(open.bens, 'version').locator('#version')).toHaveText('version 1');
  });
});

test('after a crash of the web front the hub starts it again, and every open board comes back with what it missed', async ({ browser }) => {
  test.setTimeout(90_000);
  await withBoardsOpen((hub) => browser.newContext({ baseURL: hub.url }), async (open) => {
    const { hub, ada, ben } = open;
    await shown(open, 'ada, first', 'ben, first');
    hub.killFront();
    await expect.poll(() => hub.output()).toContain('front.ended');
    // The hub itself went on: its answers are back in a moment, and the workspaces connect again.
    await expect.poll(() => fetch(`${hub.direct}/api/health`).then((res) => res.ok, () => false)).toBe(true);
    for (const runner of [ada, ben]) {
      await runner.disconnect();
      await runner.connect();
    }
    await ada.putData('echo', { text: 'ada, after the crash' });
    await ben.putData('echo', { text: 'ben, after the crash' });
    await shown(open, 'ada, after the crash', 'ben, after the crash', 30_000);
    await allBack(open);
    await ada.putData('echo', { text: 'ada, live again' });
    await shown(open, 'ada, live again', 'ben, after the crash');
  });
});

test('after a restart of the hub every open board comes back by itself with what it missed', async ({ browser }) => {
  test.setTimeout(120_000);
  await withBoardsOpen((hub) => browser.newContext({ baseURL: hub.url }), async (open) => {
    const { hub, ada, ben } = open;
    await shown(open, 'ada, first', 'ben, first');
    hub.down();
    await hub.kill();
    for (const page of open.adas) await expect(page.locator('.conn')).not.toHaveAttribute('data-connection', 'live');
    await hub.restart();
    for (const runner of [ada, ben]) {
      await runner.disconnect();
      await runner.connect();
    }
    await ada.putData('echo', { text: 'ada, after the restart' });
    hub.up();
    await shown(open, 'ada, after the restart', 'ben, first', 40_000);
    await allBack(open);
    await ben.putData('echo', { text: 'ben, live again' });
    await shown(open, 'ada, after the restart', 'ben, live again');
  });
});
