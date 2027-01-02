// Making workspaces through the provisioner, end to end, with a stand-in
// provisioner on the hub's Unix socket (e2e/api/support/stand-in-provisioner.ts) and the fake runner started
// with the token a create carried, as scripts/add-workspace starts the real one: /welcome follows the
// workspace from being set up to ready; a workspace that could not be made says so to the person,
// the administrator presses "Try again" in the account's row in Accounts, and both pages follow the new try to the end,
// where the sign-in the person started meanwhile starts by itself. One that was made and never comes to the hub says that
// the server can't be reached, and what may stand in between.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test } from '../support/browser.ts';
import { StandInProvisioner, type StandInJob } from '../api/support/stand-in-provisioner.ts';
import { FakeRunner, type FakeRunnerOptions } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { createAccount, expect, PASSWORD, signIn } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

interface ProvisionerHub {
  hub: ServerHub;
  stand: StandInProvisioner;
  /** The administrator "chief", signed in. */
  admin: Page;
  /** A new browser, signed in as nobody. */
  stranger(): Promise<Page>;
  /** Plays the job of `handle` to its end, as the provisioner does, and starts the runner with its token. */
  make(job: StandInJob, options?: FakeRunnerOptions): Promise<FakeRunner>;
  stop(): Promise<void>;
}

/** A hub with PROVISIONER_SOCKET, a provisioner on it, and an administrator whose own workspace it made. */
async function provisionerHub(browser: Browser): Promise<ProvisionerHub> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-prov-'));
  const socket = path.join(folder, 'hub.sock');
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', MAX_WORKSPACES: '4', PROVISIONER_SOCKET: socket });
  const contexts: BrowserContext[] = [];
  const runners: FakeRunner[] = [];
  const stand = new StandInProvisioner(socket, hub.admin('provisioner-token'));
  const make = async (job: StandInJob, options: FakeRunnerOptions = {}): Promise<FakeRunner> => {
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
    const runner = new FakeRunner(hub.url, job.token!, options);
    runners.push(runner);
    await runner.connect();
    return runner;
  };
  try {
    expect(await stand.connect()).toBe(200);
    await createAccount(hub, 'chief', 'Chief Admin');
    await make(await stand.waitForJob((job) => job.handle === 'chief'));
    const context = await browser.newContext({ baseURL: hub.url });
    contexts.push(context);
    await signIn(context, hub, 'chief');
    return {
      hub,
      stand,
      admin: await context.newPage(),
      async stranger() {
        const other = await browser.newContext({ baseURL: hub.url });
        contexts.push(other);
        return other.newPage();
      },
      make,
      stop: async () => {
        for (const runner of runners) await runner.disconnect();
        for (const c of contexts) await c.close();
        await stand.disconnect();
        await stop();
        fs.rmSync(folder, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await stand.disconnect();
    await stop();
    throw error;
  }
}

/** A person accepts an invitation in the page and lands on /welcome. */
async function accept(page: Page, link: string, handle: string, name: string): Promise<void> {
  await page.goto(link);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('textbox', { name: /^Your username/ }).fill(handle);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create my board' }).click();
  await expect(page).toHaveURL(/\/welcome$/);
}

const workspaceState = async (page: Page): Promise<string> => (await (await page.request.get('/api/onboarding')).json()).workspace.state;

test('the workspace the provisioner makes, from being set up to ready: /welcome says nothing about it, for nothing is wrong', async ({ browser }) => {
  const env = await provisionerHub(browser);
  const { hub, stand } = env;
  try {
    const page = await env.stranger();
    await accept(page, hub.admin('invite'), 'wren', 'Wren Example');
    await expect(page.getByRole('heading', { name: 'Which AI do you use?' })).toBeVisible();
    const strip = page.getByTestId('workspace-strip');
    await expect(strip).toHaveCount(0);
    const job = await stand.waitForJob((j) => j.handle === 'wren');
    expect(job.raw).toEqual({ id: job.id, type: 'create', handle: 'wren', token: expect.stringMatching(/^bw_/) });
    expect(await workspaceState(page)).toBe('queued');
    // Accepted, its steps, its end: still being set up for the person, until the runner is there.
    await stand.steps(job.id);
    await expect.poll(() => workspaceState(page)).toBe('making');
    expect((await stand.done(job.id, true, null, 'made board-ws-wren on main')).status).toBe(200);
    await expect.poll(() => workspaceState(page)).toBe('starting');
    await expect(strip).toHaveCount(0);
    const runner = new FakeRunner(hub.url, job.token!);
    try {
      await runner.connect();
      await expect.poll(() => workspaceState(page)).toBe('ready');
      await expect(strip).toHaveCount(0);
      // The provisioner's own words never reach the page.
      expect(await page.content()).not.toContain('board-ws-wren');
    } finally {
      await runner.disconnect();
    }
  } finally {
    await env.stop();
  }
});

test('a workspace that could not be made: the person is told, the administrator tries again, and both pages follow it to the end', async ({ browser }) => {
  const env = await provisionerHub(browser);
  const { hub, stand, admin } = env;
  try {
    const person = await env.stranger();
    await accept(person, hub.admin('invite', '--note', 'Otto from the choir'), 'otto', 'Otto Example');
    const first = await stand.waitForJob((j) => j.handle === 'otto');
    await stand.step(first.id, 'accepted');
    expect((await stand.done(first.id, false, 'image_missing', 'board-workspace:latest is not on this machine', null)).status).toBe(200);

    // The person: the fixed sentences, never the provisioner's message.
    const strip = person.getByTestId('workspace-strip');
    await expect(strip).toContainText('Your AI couldn’t be set up');
    await expect(strip).toContainText('An admin has to fix this. The admins already know.');
    expect(await person.content()).not.toContain('not on this machine');
    expect(await person.content()).not.toContain('image_missing');
    // The choice is kept; the sign-in cannot start yet.
    await person.getByRole('radiogroup', { name: 'Which AI do you use?' }).getByText('ChatGPT', { exact: true }).click();
    await person.getByRole('button', { name: 'Connect ChatGPT' }).click();
    await expect(person.getByRole('heading', { name: 'Connect ChatGPT' })).toBeVisible();
    await expect(person.getByText('Your AI couldn’t be set up yet. Your choice is saved.')).toBeVisible();
    await expect(person.getByRole('button', { name: 'Start sign-in' })).toBeDisabled();

    // The administrator: the account's row in Accounts, with "Try again".
    await admin.goto('/');
    await openSetting(admin, 'Accounts', { exact: true });
    const dialog = admin.getByRole('dialog', { name: 'Accounts' });
    const row = dialog.locator('.account-row[data-handle="otto"]');
    const chip = row.getByTestId('workspace-chip');
    await expect(chip).toHaveText('The workspace couldn’t be created');
    expect(await admin.content()).not.toContain('not on this machine');
    // On a phone the row stays folded: the chip and "Try again" wrap under its lines, and nothing sticks out.
    await admin.setViewportSize({ width: 390, height: 844 });
    await expect(row.getByRole('button', { name: 'Try again to make the workspace of @otto' })).toBeVisible();
    const fits = await admin.evaluate(() => {
      const box = document.querySelector('dialog[open]')!;
      const wide = [...box.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5);
      return { scroll: document.documentElement.scrollWidth, width: window.innerWidth, wide: wide.map((el) => el.className) };
    });
    expect(fits.scroll).toBeLessThanOrEqual(fits.width);
    expect(fits.wide).toEqual([]);
    await admin.setViewportSize({ width: 1280, height: 720 });
    await row.getByRole('button', { name: 'Try again to make the workspace of @otto' }).click();
    await expect(chip).toHaveText('Waiting to be created…');
    await expect(row.getByRole('button', { name: /^Try again/ })).toHaveCount(0);

    // A new job, with a new token; the person's page is being set up again, and the sign-in can start.
    const second = await stand.waitForJob((j) => j.handle === 'otto' && j.id !== first.id);
    expect(second.token).not.toBe(first.token);
    await expect(person.getByText('Your AI couldn’t be set up yet. Your choice is saved.')).toHaveCount(0);
    await person.getByRole('button', { name: 'Start sign-in' }).click();
    await expect(person.getByRole('button', { name: 'Starting…' })).toBeDisabled();
    await expect(person.getByText('Almost ready. The sign-in starts by itself.')).toBeVisible();

    await stand.step(second.id, 'accepted');
    await expect(chip).toHaveText('Setting up the workspace…');
    await stand.steps(second.id);
    expect((await stand.done(second.id, true)).status).toBe(200);
    await expect(chip).toHaveText('Starting the workspace…');
    const runner = new FakeRunner(hub.url, second.token!, {
      async onLogin(login, r) {
        await r.loginStep(login.id, { step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'OTTO-1234' });
      },
    });
    try {
      await runner.connect();
      await expect(chip).toHaveCount(0);
      await expect(row).toContainText('no AI connected yet');
      // The sign-in the person started meanwhile starts by itself.
      await expect(person.getByLabel('Code to enter')).toHaveText('OTTO-1234');
      expect(runner.received.filter((t) => t.type === 'login-start')).toHaveLength(1);
    } finally {
      await runner.disconnect();
    }
  } finally {
    await env.stop();
  }
});

test('a workspace that never comes to the hub: the person and the administrator read that a firewall may be in between', async ({ browser }) => {
  const env = await provisionerHub(browser);
  const { hub, stand, admin } = env;
  const db = new DatabaseSync(path.join(hub.dataDir, 'hub.sqlite'));
  /** As if the person had come this much earlier. */
  const ago = (minutes: number) => {
    const earlier = (time: string) => `${time} = strftime('%Y-%m-%dT%H:%M:%fZ', ${time}, '-${minutes} minutes')`;
    db.exec(`UPDATE users SET ${earlier('created_at')} WHERE handle = 'mara'`);
    db.exec(`UPDATE workspace_jobs SET ${['created_at', 'updated_at', 'held_until'].map(earlier).join(', ')} WHERE handle = 'mara'`);
  };
  try {
    const person = await env.stranger();
    await accept(person, hub.admin('invite'), 'mara', 'Mara Example');
    const first = await stand.waitForJob((job) => job.handle === 'mara');
    await stand.steps(first.id);
    expect((await stand.done(first.id, true)).status).toBe(200);
    const strip = person.getByTestId('workspace-strip');
    await expect(strip).toHaveCount(0);

    // Three minutes without its runner: the hub makes it once more, and the person knows already what is wrong.
    ago(4);
    await expect(strip).toContainText('This is taking longer than usual', { timeout: 20_000 });
    await expect(strip).toContainText('Your AI can’t reach the server. A firewall there may be blocking Docker.');
    ago(2);
    const second = await stand.waitForJob((job) => job.handle === 'mara' && job.token !== first.token, 20_000);
    await stand.steps(second.id);
    expect((await stand.done(second.id, true)).status).toBe(200);
    await expect(strip).toContainText('Your AI can’t reach the server.');
    ago(4);
    await expect(strip).toContainText('Your AI couldn’t be set up', { timeout: 20_000 });
    await expect(strip).toContainText('Your AI can’t reach the server. A firewall there may be blocking Docker.');
    await expect(strip).toContainText('An admin has to fix this.');

    await admin.goto('/');
    await admin.getByTestId('notices-button').click();
    await expect(admin.getByText('The workspace of @mara couldn’t be set up')).toBeVisible();
    await expect(admin.getByText('It can’t reach the server. A firewall there may be blocking Docker.')).toBeVisible();
  } finally {
    db.close();
    await env.stop();
  }
});
