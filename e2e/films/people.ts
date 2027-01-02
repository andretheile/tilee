// The people of the films and their boards. All of it is made up; a stand-in plays the AI
// (e2e/support/fake-runner.ts), so what it answers is written in the films themselves.

import fs from 'node:fs';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { starters } from '../../gallery/starters.mjs';
import { DEFAULT_THEME } from '../../shell/src/shared/theme.ts';
import type { ThemeFile } from '../../shell/src/shared/theme-file.ts';
import type { ServerModels } from '../../shell/src/server/api.ts';
import { ModelStandIn } from '../api/support/model-stand-in.ts';
import type { AgentState, FakeRunner, FakeRunnerOptions, Files, Trigger } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { modelComputer } from '../support/model-computer.ts';
import { api } from '../support/page.ts';
import { createAccount, expect, serverWorld, signIn, type World } from '../support/server.ts';
import { firstStepsKey } from '../../shell/src/entry/first-visit/marks.ts';

export const DESK = { width: 1040, height: 572 };

export const CLAUDE: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
/** OpenCode, with a key for models of many vendors, open ones among them. */
export const OPENCODE: AgentState = { ...CLAUDE, version: '2.6.7', method: 'api-key', internetLevels: ['off', 'open'] };
/** The AI that the server has for everybody, which nobody signs in to. */
export const SERVER_AI: AgentState = { ...CLAUDE, version: '2.6.7', method: null };
/** The programs of a workspace, before anybody signed in to one. */
const PROGRAMS = { claude: '2.1.326', codex: '0.172.0', copilot: '1.0.121', antigravity: '1.11.0' };
export type Run = Trigger & { run: string };

export interface Tile {
  /** The starter of the gallery it is, in German where it says so; or its own page, title and data. */
  starter?: string;
  language?: 'de';
  html?: string;
  title?: string;
  /** Its whole widget.json, for a tile that is more than a page and a title, or a starter that is set up already; without a page for one the board draws itself. */
  manifest?: string;
  data?: unknown;
  at: [x: number, y: number, w: number, h: number];
}

/** The files of a board of these tiles, and what the tiles hold. */
export function board(title: string, tiles: Record<string, Tile>, theme: Partial<ThemeFile> = {}): { files: Files; data: Record<string, unknown> } {
  const files: Files = {
    'theme.json': JSON.stringify({ ...DEFAULT_THEME, mode: 'light', ...theme }),
    'board.json': JSON.stringify({ version: 1, title, pinned: Object.entries(tiles).map(([widget, { at: [x, y, w, h] }]) => ({ widget, x, y, w, h })) }),
  };
  const data: Record<string, unknown> = {};
  for (const [widget, tile] of Object.entries(tiles)) {
    if (tile.starter) {
      const starter = starters()[tile.starter]!;
      for (const file of starter.files) files[`widgets/${widget}/${file.path}`] = file.content;
      if (tile.language) files[`widgets/${widget}/index.html`] = starter.pages[tile.language];
      if (tile.manifest) files[`widgets/${widget}/widget.json`] = tile.manifest;
      data[widget] = tile.data ?? starter.examples[tile.language ?? 'en'];
    } else {
      if (tile.html) files[`widgets/${widget}/index.html`] = tile.html;
      files[`widgets/${widget}/widget.json`] = tile.manifest ?? JSON.stringify({ version: 1, title: tile.title, size: { w: tile.at[2], h: tile.at[3] }, dataVersion: 1 });
      if (tile.data !== undefined) data[widget] = tile.data;
    }
  }
  return { files, data };
}

/** The screens a person is filmed on. */
export type Size = { width: number; height: number; phone?: boolean };

/**
 * Someone with this board, their workspace running and Claude Code signed in, or OpenCode with an
 * open `model`, or the server's own AI (`home`), and their page, sharp enough to film. The films have few people, so a handle is
 * `name` and what tells them apart from film to film.
 */
export async function person(world: World, server: ServerHub, browser: Browser, name: string, made: { files: Files; data: Record<string, unknown> }, { size = DESK, begins = false, handle = name.toLowerCase(), language, model, home = false, ...options }: FakeRunnerOptions & { size?: Size; handle?: string; language?: 'de'; model?: string; home?: boolean; /** Nothing is set up yet: no AI, and the card with the first steps is there. */ begins?: boolean } = {}) {
  await createAccount(server, handle, name);
  const runner = world.runner(handle, options);
  await runner.commit('The board', made.files);
  await runner.connect();
  await runner.reportAgents(begins ? Object.fromEntries(Object.entries(PROGRAMS).map(([name, version]) => [name, { ...CLAUDE, version, signedIn: false, method: null }])) : model ? { opencode: OPENCODE } : home ? { server: SERVER_AI } : { claude: CLAUDE });
  await runner.reportSecrets(true);
  const { width, height, phone = false } = size;
  const context = await browser.newContext({
    baseURL: server.url,
    viewport: { width, height },
    deviceScaleFactor: phone ? 3 : 2,
    isMobile: phone,
    hasTouch: phone,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  // The card with the first steps is put away, as whoever has a board for some weeks did.
  if (!begins) await context.addInitScript(({ origin, key }) => {
    if (location.origin === origin) localStorage.setItem(key, 'hidden');
  }, { origin: new URL(server.url).origin, key: firstStepsKey(handle) });
  await signIn(context, server, handle);
  const page = await context.newPage();
  const call = async (method: string, at: string, body?: unknown) => {
    const res = await api(page, server.url, method, at, body);
    expect(res.status, `${method} ${at}`).toBeLessThan(300);
    return res.body;
  };
  if (!begins) await call('PUT', '/api/agents/active', { agent: model ? 'opencode' : home ? 'server' : 'claude' });
  if (model) await call('PUT', '/api/agents/models', { agent: 'opencode', builder: { model, effort: null } });
  if (language) await call('PUT', '/api/me', { language });
  for (const [widget, data] of Object.entries(made.data)) await runner.putData(widget, data);
  return { handle, runner, page, call };
}

/** The computer at home that is the AI of everybody, and what the family calls its model. */
const COMPUTER = { name: 'PC in the study', title: 'Family AI', model: 'muse-glimmer-1.5-30b-3bit' };

/** A server of its own for a story, with these settings besides those of the tests. */
export async function onServer(browser: Browser, testInfo: TestInfo, settings: Record<string, string>, story: (on: { world: World; server: ServerHub }) => Promise<void>): Promise<void> {
  const { hub, stop } = await startServerHub(settings);
  try {
    await serverWorld(browser, hub, (world) => story({ world, server: hub }), testInfo);
  } finally {
    await stop();
  }
}

/**
 * A server at home for a story, with its own AI: a stand-in plays the computer and answers in the chat what `model.answers`
 * says.
 */
export async function atHome(browser: Browser, testInfo: TestInfo, story: (on: { world: World; server: ServerHub; model: ModelStandIn }) => Promise<void>): Promise<void> {
  const model = await ModelStandIn.start();
  try {
    await onServer(browser, testInfo, { ADMINS: 'chief' }, async ({ world, server }) => {
      await createAccount(server, 'chief', 'Chief');
      const page = await world.page('chief');
      const call = (method: string, at: string, body?: unknown) => api(page, server.url, method, at, body);
      const { code } = (await call('POST', '/api/admin/models/computer')).body as { code: string };
      (await modelComputer(server, code, COMPUTER.name, model.env.MODEL_URL)).does({ is: 'serving', model: COMPUTER.model, context: 65_536 });
      await expect(async () => {
        const { models } = (await call('GET', '/api/admin/models')).body as ServerModels;
        expect((await call('PUT', `/api/admin/models/${models[0]!.id}`, { title: COMPUTER.title, forChosen: false })).status).toBe(200);
      }).toPass({ timeout: 10_000 });
      await story({ world, server, model });
    });
  } finally {
    await model.close();
  }
}

/** Opens the board, or another page, and waits until its tiles have drawn what they hold. */
export async function open(page: Page, at = '/'): Promise<void> {
  await page.goto(at);
  await page.locator('.cell .tile, .first-steps').first().waitFor();
  await rest(page);
}

/** What was just put on the page has loaded and drawn itself. */
export async function rest(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 1_500 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(700);
}

/** A step a stand-in waits at until the film lets it go on. */
export function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

export const doing = (r: FakeRunner, run: Run, label: string) => r.runEvents(run.run, [{ type: 'activity', label }]);
export const answers = (r: FakeRunner, run: Run, text: string, more: { commit?: string; widgets?: string[]; model?: string } = {}) =>
  r.runEvents(run.run, [{ type: 'end', ok: true, text, error: null, commit: more.commit ?? null, ...(more.widgets ? { widgets: more.widgets } : {}), ...(more.model ? { model: more.model } : {}) }]);

/** A tile of the films' own, from tiles/. */
export const tile = (name: string) => fs.readFileSync(new URL(`./tiles/${name}`, import.meta.url), 'utf8');
