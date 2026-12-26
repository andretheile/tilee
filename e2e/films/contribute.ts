// What the film for contributors shows beside the board: an idea, a file in an editor, the test that ran,
// a pull request and the ideas that are open. They are drawn here, so that the film has no other program's
// window in it. What stands in them is real: the change is one that Tilee has (Today shows what is overdue
// first), taken out of a copy of the page's code and typed in again while `pnpm dev` runs on that copy; the
// test is run before the film; and the open ideas come from GitHub.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { built } from '../api/support/trial.ts';
import { freePorts, ROOT } from '../support/hub.ts';
import { tempFolder, untilWorkerEnd } from '../support/temp.ts';
import { OUT } from './film.ts';

const REPOSITORY = 'andretheile/tilee';

/** The change, as it once came into Tilee: where it is, the test that holds it, and its lines. */
export const CHANGE = {
  file: 'shell/src/day/today-lines.ts',
  test: { file: 'e2e/tests/today.spec.ts', name: 'Today shows what is overdue first' },
  before: ['    .sort((a, b) => Date.parse(a.line.until) - Date.parse(b.line.until))'],
  after: [
    '    // The longest overdue first; else the soonest to end.',
    '    .sort((a, b) => a.rank - b.rank || (a.rank === 0 ? a.line.due!.localeCompare(b.line.due!) : 0) || Date.parse(a.line.until) - Date.parse(b.line.until))',
  ],
} as const;

/** The file as it is and as it was before the change, and the lines of it that the film shows, before the change. */
export function code(): { before: string; after: string; from: number; shown: readonly string[]; changed: number } {
  const after = fs.readFileSync(path.join(ROOT, CHANGE.file), 'utf8');
  const [now, then] = [CHANGE.after, CHANGE.before].map((lines) => `\n${lines.join('\n')}\n`) as [string, string];
  if (after.split(now).length !== 2) throw new Error(`${CHANGE.file} no longer has these lines, so the film "contribute" needs another change:${now}`);
  const before = after.replace(now, () => then);
  const lines = before.split('\n');
  const at = lines.indexOf(CHANGE.before[0]);
  return { before, after, from: at - 3, shown: lines.slice(at - 3, at + 8), changed: 3 };
}

/** Tilee as its author has it open (`pnpm dev`), on a copy of the page's code: a board without accounts, and `save` changes the file. */
export async function dev(files: Record<string, string>): Promise<{ url: string; save: (text: string) => void; stop: () => Promise<void> }> {
  const tree = path.join(OUT, `tree-${process.pid}`);
  const skipped = new Set(['node_modules', 'dist'].map((name) => path.join(ROOT, 'shell', name)));
  fs.rmSync(tree, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'shell'), path.join(tree, 'shell'), { recursive: true, filter: (from) => !skipped.has(from) });
  fs.cpSync(path.join(ROOT, 'tools', 'dev'), path.join(tree, 'tools', 'dev'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tsconfig.base.json'), path.join(tree, 'tsconfig.base.json'));
  fs.symlinkSync(path.join(ROOT, 'shell', 'node_modules'), path.join(tree, 'shell', 'node_modules'));
  const save = (text: string) => fs.writeFileSync(path.join(tree, CHANGE.file), text);
  save(code().before);

  const temp = tempFolder('films-dev-');
  const workspace = path.join(temp, 'workspace');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(workspace, name)), { recursive: true });
    fs.writeFileSync(path.join(workspace, name), content);
  }
  spawnSync('git', ['init', '--quiet'], { cwd: workspace });
  const [port, widgetPort, hubPort] = await freePorts(3);
  const [reloadPort] = await freePorts(1);
  const url = `http://localhost:${port}`;
  let output = '';
  const { PATH, HOME, TZ } = process.env;
  const child = spawn(process.execPath, [path.join(tree, 'tools', 'dev', 'start.mjs')], {
    cwd: tree,
    env: { PATH, HOME, TZ, PORT: String(port), WIDGET_PORT: String(widgetPort), HUB_PORT: String(hubPort), RELOAD_PORT: String(reloadPort), WORKSPACE_DIR: workspace, DATA_DIR: path.join(temp, 'data'), TILEE_HUB: built('tilee-hub') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const from of [child.stdout, child.stderr]) from.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const stop = async () => {
    forget();
    if (child.exitCode === null) {
      const ended = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await ended;
    }
    fs.rmSync(tree, { recursive: true, force: true });
  };
  const forget = untilWorkerEnd(stop);
  for (const deadline = Date.now() + 30_000; ; ) {
    if ((await fetch(`${url}/api/health`).catch(() => null))?.ok) break;
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`pnpm dev did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return { url, save, stop };
}

/** What the test of the change prints when it runs, here and now. */
export function tested(): { command: string; output: string } {
  const { file, name } = CHANGE.test;
  const args = ['exec', 'playwright', 'test', '-c', 'e2e/playwright.config.ts', path.basename(file)];
  const { status, stdout, stderr } = spawnSync('pnpm', args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0', CI: '' } });
  if (status !== 0 || !stdout.includes(name)) throw new Error(`the test of the change did not pass:\n${stdout}\n${stderr}`);
  return { command: `pnpm ${args.join(' ')}`, output: stdout };
}

export interface Idea {
  number: number;
  title: string;
  labels: { name: string }[];
}
/** The ideas on GitHub that are good to begin with, the newest first. */
export async function openIdeas(): Promise<Idea[]> {
  const res = await fetch(`https://api.github.com/repos/${REPOSITORY}/issues?labels=good%20first%20issue&state=open&per_page=50`);
  if (!res.ok) throw new Error(`GitHub does not say which ideas are open: ${res.status}`);
  return (await res.json()) as Idea[];
}

// ------------------------------------------------------------------ The pages

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const MONO = fs.readFileSync(path.join(ROOT, 'shell/src/fonts/jetbrains-mono-latin.woff2')).toString('base64');
const TICK = '<svg class="tick" viewBox="0 0 20 20"><circle cx="10" cy="10" r="10"/><path d="m5.6 10.4 3 3 5.8-6.4"/></svg>';

const STYLE = `
  @font-face { font-family: Mono; src: url(data:font/woff2;base64,${MONO}); font-weight: 100 800; }
  * { box-sizing: border-box; margin: 0; }
  body { height: 100vh; overflow: hidden; font: 15px/1.45 system-ui, sans-serif; color: #0b0d11; background: #fff; }
  code, pre, .mono { font-family: Mono, monospace; font-variant-ligatures: none; }
  .tick { width: 1.25em; height: 1.25em; flex: none; } .tick circle { fill: #1d7044; } .tick path { fill: none; stroke: #fff; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
  .quiet { color: #55606f; }
  .pill { padding: 3px 11px; border-radius: 99px; border: 1px solid #d6dbe2; font-size: 13px; font-weight: 600; white-space: nowrap; }

  .idea { display: grid; align-content: center; gap: 26px; padding: 0 52px; background: radial-gradient(90% 80% at 10% 0%, #e3eaf6, transparent), #fff; }
  .idea h1 { font-size: 46px; line-height: 1.12; letter-spacing: -.025em; font-weight: 650; text-wrap: balance; }
  .kind { font-size: 17px; font-weight: 600; color: #55606f; }
  .idea p { font-size: 20px; color: #39424e; text-wrap: balance; }
  .idea dl { display: grid; grid-template-columns: auto 1fr; gap: 8px 18px; font-size: 16px; } .idea dt { color: #55606f; } .idea dd code { font-size: 15px; }

  .dark { background: #151b23; color: #d7dee8; }
  .head { display: flex; align-items: center; gap: 10px; height: 46px; padding: 0 18px; border-bottom: 1px solid #2a333f; font-size: 14px; color: #9fabba; }
  .head b { color: #eef2f7; font-weight: 600; } .head i { width: 9px; height: 9px; border-radius: 50%; background: #f2b04a; visibility: hidden; } .head i.on { visibility: visible; }
  .code { padding: 18px 0; font-size: 16px; line-height: 1.78; }
  .code div { display: grid; grid-template-columns: 58px 1fr; padding-right: 14px; } .code div > span:first-child { padding-right: 16px; text-align: right; color: #56616f; }
  .code div > span:last-child { white-space: pre-wrap; overflow-wrap: anywhere; padding-left: 4ch; text-indent: -4ch; }
  .code .changed { background: #1d3a2c; } .code .changed > span:first-child { color: #7fc79c; }
  .caret { display: inline-block; width: 2px; height: 1.25em; margin: 0 -1px; vertical-align: -0.24em; background: #fff; }
  .c { color: #7d8a9a; } .k { color: #d6a5f0; } .s { color: #a5d6a7; } .n { color: #f0b27a; } .f { color: #8ec5ff; }
  .shell { padding: 20px 24px; font-size: 15px; line-height: 1.8; white-space: pre; } .shell p { overflow: hidden; text-overflow: ellipsis; } .shell .ok { color: #7fd6a0; } .shell .cmd { color: #fff; }

  .pull { padding: 0 60px; display: grid; align-content: center; gap: 24px; background: radial-gradient(70% 80% at 0% 0%, #e3eaf6, transparent), #fff; }
  .pull h1 { font-size: 38px; letter-spacing: -.02em; line-height: 1.2; }
  .pull .diff { border: 1px solid #dfe3e9; border-radius: 12px; overflow: hidden; background: #fff; font-size: 14.6px; line-height: 1.8; } .diff p { padding: 1px 16px; white-space: pre-wrap; overflow-wrap: anywhere; } .diff .name { padding: 8px 16px; background: #f4f6f9; border-bottom: 1px solid #dfe3e9; }
  .diff .out { background: #fdeceb; } .diff .in { background: #e6f5ec; }
  .checks { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px 26px; font-size: 18px; } .checks span { display: flex; align-items: center; gap: 10px; } .wait { width: 1.25em; height: 1.25em; flex: none; border-radius: 50%; border: 2.5px solid #cdd3db; }
  .merge { justify-self: start; display: flex; align-items: center; gap: 10px; padding: 11px 22px; border-radius: 99px; background: #26303d; color: #fff; font-size: 17px; font-weight: 600; } .merge[data-done] { background: #6b46b8; }

  .ideas { padding: 40px 60px; display: grid; align-content: center; gap: 22px; background: radial-gradient(70% 80% at 0% 0%, #e3eaf6, transparent), radial-gradient(60% 70% at 100% 100%, #ebe4f5, transparent), #fff; }
  .ideas h1 { font-size: 36px; letter-spacing: -.022em; }
  .ideas ul { padding: 0; list-style: none; display: grid; gap: 9px; } .ideas li { display: flex; align-items: center; gap: 14px; padding: 11px 18px; border-radius: 14px; background: #fff; border: 1px solid #dfe3e9; font-size: 18px; font-weight: 550; } .ideas li > :first-child { width: 36px; font-weight: 500; } .ideas li .pill { margin-left: auto; }
  .ideas .where { font-size: 21px; font-weight: 600; }`;

/** A page that is no part of Tilee, as large as `size` and sharp enough to film. */
export async function prop(browser: Browser, size: { width: number; height: number }, body: string, cls: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: size, deviceScaleFactor: 2.5 })).newPage();
  await page.setContent(`<!doctype html><style>${STYLE}</style><body class="${cls}">${body}</body>`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

export const idea = () => `
  <p class="kind">An idea</p>
  <h1>Today should show what is overdue first.</h1>
  <p>Now it stands below what is due today, and is easy to miss.</p>
  <dl><dt>Where to start</dt><dd><code>${CHANGE.file}</code></dd><dt>Its test</dt><dd><code>${CHANGE.test.file}</code></dd></dl>`;

/** The words of a line of TypeScript, each kind in a colour of its own. */
function coloured(line: string): string {
  const kinds: [string, RegExp][] = [
    ['c', /^\/\/.*/],
    ['s', /^'[^']*'/],
    ['k', /^(?:const|return|null|true|false)\b/],
    ['n', /^\d+/],
    ['f', /^[A-Za-z_]\w*(?=\()/],
    ['', /^(?:[A-Za-z_]\w*|\s+|.)/],
  ];
  let out = '';
  for (let rest = line; rest; ) {
    const [cls, found] = kinds.map(([cls, kind]) => [cls, kind.exec(rest)?.[0]] as const).find(([, found]) => found)!;
    out += cls ? `<span class="${cls}">${escape(found!)}</span>` : escape(found!);
    rest = rest.slice(found!.length);
  }
  return out;
}

export interface Edit {
  lines: readonly string[];
  from: number;
  /** Which of the lines were changed. */
  changed?: readonly number[];
  /** Where the cursor stands. */
  caret?: { line: number; column: number };
  unsaved?: boolean;
}
export function editor({ lines, from, changed = [], caret, unsaved = false }: Edit): string {
  // The part shown keeps its indent, less what all its lines have.
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => line.search(/\S/)));
  const rows = lines.map((line, n) => {
    const at = caret?.line === n ? caret.column : null;
    const text = at === null ? coloured(line.slice(indent)) : `${coloured(line.slice(indent, at))}<span class="caret"></span>${coloured(line.slice(at))}`;
    const lead = /^ */.exec(line.slice(indent))![0].length;
    return `<div${changed.includes(n) ? ' class="changed"' : ''}><span>${from + n + 1}</span><span style="margin-left:${lead}ch">${text.replace(/^ +/, '')}</span></div>`;
  });
  return `<div class="head mono"><b>${path.basename(CHANGE.file)}</b><span>${path.dirname(CHANGE.file)}</span><i class="${unsaved ? 'on' : ''}"></i></div><div class="code mono">${rows.join('')}</div>`;
}

/** The first so many letters of a command, and then the first so many lines of what it printed. */
export function terminal(command: string, letters: number, output: readonly string[] = []): string {
  const line = (text: string) => `<p${/^\s*(?:✓|ok|\d+ passed)/.test(text) ? ' class="ok"' : ''}>${escape(text) || ' '}</p>`;
  return `<div class="head mono"><b>Terminal</b><span>tilee</span></div><div class="shell mono"><p class="cmd">$ ${escape(command.slice(0, letters))}${output.length ? '' : '<span class="caret"></span>'}</p>${output.map(line).join('')}</div>`;
}

const CHECKS = ['Types and build', 'Rust', 'Hub suite', 'Runner suite', 'Browser suite', 'Journeys'];
/** A pull request with so many of its checks passed. */
export function pull(passed: number, merged = false): string {
  const diff = [...CHANGE.before.map((line) => `<p class="out">- ${escape(line.trim())}</p>`), ...CHANGE.after.map((line) => `<p class="in">+ ${escape(line.trim())}</p>`)];
  return `
    <p class="quiet kind">Your pull request</p>
    <h1>Today shows what is overdue first</h1>
    <div class="diff mono"><p class="name">${CHANGE.file}</p>${diff.join('')}</div>
    <div class="checks">${CHECKS.map((name, n) => `<span>${n < passed ? TICK : '<i class="wait"></i>'}${name}</span>`).join('')}</div>
    <span class="merge"${merged ? ' data-done' : ''}>${merged ? 'Merged into dev' : passed < CHECKS.length ? 'Checking…' : 'All checks passed'}</span>`;
}
export const CHECKED = CHECKS.length;

export function ideas(open: readonly Idea[]): string {
  const area = (one: Idea) => one.labels.map(({ name }) => name).find((name) => name.startsWith('area: '))?.slice(6);
  return `
    <h1>Good ones to begin with</h1>
    <ul>${open.slice(0, 7).map((one) => `<li><span class="quiet">#${one.number}</span>${escape(one.title)}<span class="pill quiet">${escape(area(one) ?? 'idea')}</span></li>`).join('')}</ul>
    <p class="where">github.com/${REPOSITORY}</p>`;
}
