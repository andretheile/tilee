// The window of Tilee Server for the films: its real page (crates/installer/page), and a stand-in for the program behind
// it. Nothing is installed: a film writes what the program says, in the words that crates/ready and crates/installer have
// for it.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import type { Browser, Page } from '@playwright/test';

const ROOT = new URL('../../', import.meta.url);
const FILES: Record<string, [type: string, file: string]> = {
  '/': ['text/html; charset=utf-8', 'crates/installer/page/index.html'],
  '/style.css': ['text/css; charset=utf-8', 'crates/installer/page/style.css'],
  '/icon.svg': ['image/svg+xml', 'shell/public/favicon.svg'],
  '/rubik.woff2': ['font/woff2', 'shell/src/looks/fonts/rubik-tilee.woff2'],
  '/rubik-ext.woff2': ['font/woff2', 'shell/src/looks/fonts/rubik-tilee-ext.woff2'],
  ...Object.fromEntries(['page', 'conversation', 'setup', 'panels', 'kit'].map((name) => [`/${name}.js`, ['text/javascript; charset=utf-8', `crates/installer/page/${name}.js`]])),
};

/** What the program says; docs/test-vectors/setup.json has each form once. */
export type Said = { type: string; [more: string]: unknown };

export const asks = (text: string, answers: string[]): Said => ({ type: 'question', kind: 'choose', text, default: '1', answers, back: true });

/** A link, with the picture of it for the camera of a phone, as the program draws it. */
export function link(url: string): Said {
  const { stdout, status } = spawnSync('qrencode', ['-t', 'SVG', '-m', '2', '-o', '-', '--', url], { encoding: 'utf8' });
  if (status !== 0) throw new Error('the picture of a link needs qrencode');
  return { type: 'link', url, picture: stdout };
}

export interface TileeServer {
  page: Page;
  /** What the program says next. */
  says: (...events: Said[]) => void;
}

/** The window on a computer without a Tilee. Each answer, the press that begins it too, gets the next of `replies`. */
export async function tileeServer(browser: Browser, size: { width: number; height: number }, replies: Said[][]): Promise<TileeServer> {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce', locale: 'en' });
  const page = await context.newPage();
  const events: Said[] = [];
  let round = 0;
  let wakes: (() => void)[] = [];
  const says = (...more: Said[]) => {
    events.push(...more);
    for (const wake of wakes) wake();
    wakes = [];
  };
  const changed = () => new Promise<void>((resolve) => wakes.push(resolve));
  const calls: Record<string, (body: { seen: number; to: number; text: string }) => Promise<unknown>> = {
    async state({ seen }) {
      // It is asked again and again, and nothing changes: the films need only the setting up.
      if (seen > 0) await new Promise<never>(() => {});
      return { number: 1, program: '0.7.0', bringsAi: true, dockerStarts: true, desktop: null, canLeaveDesktop: false, hasLeftOne: false, known: { docker: 'ready', hasTilee: false, state: null, cannotSay: false } };
    },
    async news({ seen }) {
      if (events.length <= seen) await changed();
      return { round, seen, does: '', with: [], running: round > 0, events: events.slice(seen) };
    },
    async begin() {
      round = 1;
      says(...replies.shift()!);
      return {};
    },
    async answer({ to, text }) {
      says({ type: 'answer', to, text }, ...replies.shift()!);
      return {};
    },
    backups: async () => ({ files: [] }),
  };
  await page.route('http://127.0.0.1:44100/**', async (route) => {
    const at = new URL(route.request().url()).pathname;
    const file = FILES[at];
    if (file) return route.fulfill({ contentType: file[0], body: fs.readFileSync(new URL(file[1], ROOT)) });
    const answer = await calls[at.replace('/api/', '')]?.(route.request().postDataJSON() as never);
    // The film may have ended meanwhile.
    await route.fulfill(answer ? { json: answer } : { status: 204 }).catch(() => {});
  });
  await page.goto('http://127.0.0.1:44100/#film');
  await page.getByRole('heading', { name: 'Set up Tilee' }).waitFor();
  return { page, says };
}
