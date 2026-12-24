// The people of the films and their boards. All of it is made up; a stand-in plays the AI
// (e2e/support/fake-runner.ts), so what it answers is written in the films themselves.

import fs from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { renderStarter, starterExample, starterWidgetJson } from '../../gallery/render.mjs';
import { DEFAULT_THEME } from '../../shell/src/shared/theme.ts';
import type { ThemeFile } from '../../shell/src/shared/types.ts';
import type { AgentState, FakeRunner, FakeRunnerOptions, Files, Trigger } from '../support/fake-runner.ts';
import { api } from '../support/page.ts';
import type { ServerHub } from '../support/hub.ts';
import { createAccount, expect, signIn, type World } from '../support/server.ts';
import { firstStepsKey } from '../../shell/src/first-steps.ts';

export const DESK = { width: 1040, height: 572 };

export const CLAUDE: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
/** The programs of a workspace, before anybody signed in to one. */
const PROGRAMS = { claude: '2.1.326', codex: '0.172.0', copilot: '1.0.121', antigravity: '1.11.0' };
export type Run = Trigger & { run: string };

export interface Tile {
  /** The starter of the gallery it is; or its own page, title and data. */
  starter?: string;
  html?: string;
  title?: string;
  /** Its whole widget.json, for a tile that is more than a page and a title; without a page for one the board draws itself. */
  manifest?: string;
  data?: unknown;
  at: [x: number, y: number, w: number, h: number];
}

/** The files of a board of these tiles, and what the tiles hold. */
export function board(title: string, tiles: Record<string, Tile>, theme: Partial<ThemeFile> = {}): { files: Files; data: Record<string, unknown> } {
  const today = new Date().toLocaleDateString('en-CA');
  const files: Files = {
    'theme.json': JSON.stringify({ ...DEFAULT_THEME, mode: 'light', ...theme }),
    'board.json': JSON.stringify({ version: 1, title, pinned: Object.entries(tiles).map(([widget, { at: [x, y, w, h] }]) => ({ widget, x, y, w, h })) }),
  };
  const data: Record<string, unknown> = {};
  for (const [widget, tile] of Object.entries(tiles)) {
    if (tile.starter) {
      files[`widgets/${widget}/index.html`] = renderStarter(tile.starter, 'en');
      files[`widgets/${widget}/widget.json`] = JSON.stringify(starterWidgetJson(tile.starter));
      data[widget] = tile.data ?? starterExample(tile.starter, 'en', { today });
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
 * Someone with this board, their workspace running and Claude Code signed in, and their page, sharp
 * enough to film. `name` is their handle too, so each name is in one film only.
 */
export async function person(world: World, server: ServerHub, browser: Browser, name: string, made: { files: Files; data: Record<string, unknown> }, { size = DESK, begins = false, ...options }: FakeRunnerOptions & { size?: Size; /** Nothing is set up yet: no AI, and the card with the first steps is there. */ begins?: boolean } = {}) {
  const handle = name.toLowerCase();
  await createAccount(server, handle, name);
  const runner = world.runner(handle, options);
  await runner.commit('The board', made.files);
  await runner.connect();
  await runner.reportAgents(begins ? Object.fromEntries(Object.entries(PROGRAMS).map(([name, version]) => [name, { ...CLAUDE, version, signedIn: false, method: null }])) : { claude: CLAUDE });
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
  if (!begins) await call('PUT', '/api/agents/active', { agent: 'claude' });
  for (const [widget, data] of Object.entries(made.data)) await runner.putData(widget, data);
  return { handle, runner, page, call };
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
export const answers = (r: FakeRunner, run: Run, text: string, more: { commit?: string; widgets?: string[] } = {}) =>
  r.runEvents(run.run, [{ type: 'end', ok: true, text, error: null, commit: more.commit ?? null, ...(more.widgets ? { widgets: more.widgets } : {}) }]);

/** A tile of the films' own, from tiles/. */
export const tile = (name: string) => fs.readFileSync(new URL(`./tiles/${name}`, import.meta.url), 'utf8');
