// Reads a workspace repo into a snapshot. Missing or broken files never throw: they fall back to
// defaults and show up in `problems`.

import { plain, problemOf, say } from './said.ts';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, readInside, realRoot, type ReadResult } from './files.ts';
import { DEFAULT_THEME } from './shared/theme.ts';
import { renderTolerant } from '../../gallery/render.mjs';
import {
  WIDGET_NAME_PATTERN,
  type BoardFile,
  DEFAULT_BOARD_TITLE,
  type Problem,
  type ThemeFile,
  type WidgetManifest,
} from './shared/types.ts';
import { capProblems, parseJson, validateBoard, validateManifest, validateTheme } from './validate.ts';
import { windowsOverLimit } from '@tilee/rules/refresh-window';
import { PLAYBOOK_LIMITS, playbookSha } from '@tilee/rules/playbook';

export interface WidgetSnapshot {
  manifest: WidgetManifest;
  revision: string;
}

export interface WorkspaceSnapshot {
  board: BoardFile;
  theme: ThemeFile;
  /** Widgets that can be shown: valid manifest and an index.html. */
  widgets: Record<string, WidgetSnapshot>;
  /** Every directory under widgets/ with a valid name, shown or not. */
  widgetDirs: string[];
  /**
   * The tiles' playbooks (`playbooks/<widget>.md`), by the tile, of the tiles in `widgetDirs`: only a
   * draft has them, and only the owner is ever given their text (playbooks-api.ts).
   */
  playbooks: Record<string, PlaybookFile>;
  problems: Problem[];
}

/** A tile's playbook as the workspace has it: its text and that text's SHA-256. */
interface PlaybookFile {
  text: string;
  sha256: string;
}

export function revisionOf(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 12);
}

export function emptySnapshot(problems: Problem[]): WorkspaceSnapshot {
  return {
    board: { version: 1, title: DEFAULT_BOARD_TITLE, now: [], pinned: [] },
    theme: { ...DEFAULT_THEME },
    widgets: {},
    widgetDirs: [],
    playbooks: {},
    problems,
  };
}

/**
 * Where a workspace's files are read from: a folder (the workspace, or a snapshot as the hub stored
 * it), or the files of an upload in memory, before they are stored (validated
 * beside the main loop). Both give the loader below the same answers for the same files.
 */
export interface WorkspaceReader {
  /** The entries of `widgets/`, each with whether it is a folder; throws when there is no such folder. */
  widgetEntries(): Promise<{ name: string; isDirectory: boolean }[]>;
  read(rel: string): Promise<ReadResult>;
}

/** The files of an upload, as a folder holding exactly them would be read. */
export function memoryReader(files: Readonly<Record<string, string>>): WorkspaceReader {
  const names = new Set<string>();
  for (const rel of Object.keys(files)) {
    const parts = rel.split('/');
    if (parts.length === 3 && parts[0] === 'widgets' && parts[1]) names.add(parts[1]);
  }
  return {
    async widgetEntries() {
      return [...names].map((name) => ({ name, isDirectory: true }));
    },
    async read(rel) {
      return Object.hasOwn(files, rel) ? { ok: true, text: files[rel]! } : { ok: false, reason: 'missing', message: 'file not found' };
    },
  };
}

function folderReader(root: string): WorkspaceReader {
  return {
    async widgetEntries() {
      const entries = await fs.readdir(path.join(root, 'widgets'), { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }));
    },
    read: (rel) => readInside(root, rel),
  };
}

export async function loadWorkspace(dir: string): Promise<WorkspaceSnapshot> {
  try {
    const root = await realRoot(dir);
    if (!root) {
      return emptySnapshot([
        { level: 'error', file: '.', message: `workspace directory not found: ${dir} (run "pnpm dev:init" to create one)` },
      ]);
    }
    return await loadWorkspaceUnsafe(folderReader(root));
  } catch (error) {
    // Defensive: nothing below should throw, but a broken workspace must never break the board.
    return emptySnapshot([{ level: 'error', file: '.', message: `could not read the workspace: ${errorMessage(error)}` }]);
  }
}

/** The same as loadWorkspace, for files given by a reader (an upload in memory). */
export async function loadWorkspaceFrom(reader: WorkspaceReader): Promise<WorkspaceSnapshot> {
  try {
    return await loadWorkspaceUnsafe(reader);
  } catch (error) {
    return emptySnapshot([{ level: 'error', file: '.', message: `could not read the workspace: ${errorMessage(error)}` }]);
  }
}

async function loadWorkspaceUnsafe(root: WorkspaceReader): Promise<WorkspaceSnapshot> {
  const problems: Problem[] = [];
  const widgetProblems: Problem[] = [];
  const { widgets, dirs } = await loadWidgets(root, widgetProblems);

  const boardProblems: Problem[] = [];
  const boardFile = await root.read('board.json');
  let board: BoardFile;
  if (boardFile.ok) {
    const raw = parseJson(boardFile.text, 'board.json', boardProblems);
    board =
      raw === undefined
        ? { version: 1, title: DEFAULT_BOARD_TITLE, now: [], pinned: [] }
        : validateBoard(raw, { dirs: new Set(dirs) }, boardProblems);
  } else {
    boardProblems.push(fileProblem('board.json', boardFile));
    board = { version: 1, title: DEFAULT_BOARD_TITLE, now: [], pinned: [] };
  }

  const themeProblems: Problem[] = [];
  const theme = await loadThemeFrom(root, themeProblems);

  // A file may cause only so many problems, however many fields it was given.
  problems.push(...capProblems([...boardProblems, ...themeProblems, ...widgetProblems]));
  return { board, theme, widgets, widgetDirs: dirs, playbooks: await loadPlaybooks(root, dirs), problems };
}

/** The playbooks of the tiles in `dirs`; one larger than a playbook may be is none. */
async function loadPlaybooks(root: WorkspaceReader, dirs: readonly string[]): Promise<Record<string, PlaybookFile>> {
  const playbooks: Record<string, PlaybookFile> = {};
  for (const name of dirs) {
    const file = await root.read(`playbooks/${name}.md`);
    if (!file.ok || Buffer.byteLength(file.text, 'utf8') > PLAYBOOK_LIMITS.bytes) continue;
    playbooks[name] = { text: file.text, sha256: playbookSha(file.text) };
  }
  return playbooks;
}

/** A file that could not be read, as a problem; by why, never by the words. */
function fileProblem(file: string, read: { reason: string; message: string }): Problem {
  const sentence = read.reason === 'missing' ? say('problem.file_missing') : read.reason === 'not-a-file' ? say('problem.not_a_file') : plain(read.message);
  return problemOf('error', file, sentence);
}

/** Only theme.json, for serving a widget document. */
export async function loadTheme(dir: string): Promise<ThemeFile> {
  const root = await realRoot(dir);
  if (!root) return { ...DEFAULT_THEME };
  return loadThemeFrom(folderReader(root), []);
}

async function loadThemeFrom(root: WorkspaceReader, problems: Problem[]): Promise<ThemeFile> {
  const file = await root.read('theme.json');
  if (!file.ok) {
    if (file.reason === 'missing') {
      problems.push(problemOf('warning', 'theme.json', say('problem.theme_missing')));
    } else {
      problems.push({ level: 'error', file: 'theme.json', message: `${file.message}; using the default theme` });
    }
    return { ...DEFAULT_THEME };
  }
  const raw = parseJson(file.text, 'theme.json', problems);
  return raw === undefined ? { ...DEFAULT_THEME } : validateTheme(raw, problems);
}

/**
 * What of a page's strings block the hub cannot fill when it serves the page, in either language
 * (gallery/render.mjs, renderTolerant): each place once, as a warning. None for a page without one.
 */
function stringsProblems(html: string, file: string): Problem[] {
  const seen = new Map<string, Problem>();
  for (const lang of ['en', 'de'] as const) {
    for (const p of renderTolerant(html, lang).problems) {
      if (!seen.has(p.message)) seen.set(p.message, { level: 'warning', file, message: p.message });
    }
  }
  return [...seen.values()];
}

async function loadWidgets(
  root: WorkspaceReader,
  problems: Problem[],
): Promise<{ widgets: Record<string, WidgetSnapshot>; dirs: string[] }> {
  const widgets: Record<string, WidgetSnapshot> = {};
  const dirs: string[] = [];
  let entries: { name: string; isDirectory: boolean }[];
  try {
    entries = await root.widgetEntries();
  } catch {
    return { widgets, dirs };
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory) continue;
    const name = entry.name;
    if (!WIDGET_NAME_PATTERN.test(name)) {
      problems.push(problemOf('error', `widgets/${name}`, say('problem.widget_name')));
      continue;
    }
    dirs.push(name);

    const manifestPath = `widgets/${name}/widget.json`;
    const manifestFile = await root.read(manifestPath);
    let manifest: WidgetManifest | null = null;
    if (!manifestFile.ok) {
      problems.push(fileProblem(manifestPath, manifestFile));
    } else {
      const raw = parseJson(manifestFile.text, manifestPath, problems);
      if (raw !== undefined) manifest = validateManifest(raw, manifestPath, problems);
    }

    const htmlPath = `widgets/${name}/index.html`;
    if (manifest?.kind === 'embed' && manifest.embed) {
      // An embed has no document: its revision follows its address.
      if ((await root.read(htmlPath)).ok) {
        problems.push(problemOf('warning', htmlPath, say('problem.embed_html')));
      }
      widgets[name] = { manifest, revision: revisionOf(`embed\n${manifest.embed.url}`) };
      continue;
    }
    if (manifest?.kind === 'site' && manifest.site) {
      // A site has no document either: the hub serves sites/<site>/, whose
      // own state the board adds to this revision (sites-api.ts).
      if ((await root.read(htmlPath)).ok) problems.push(problemOf('warning', htmlPath, say('problem.site_html', { name: manifest.site })));
      widgets[name] = { manifest, revision: revisionOf(`site\n${manifest.site}`) };
      continue;
    }
    if (manifest?.kind === 'script') {
      // A person's own script: the page draws what it printed, which is in its last run's status.
      if ((await root.read(htmlPath)).ok) problems.push(problemOf('warning', htmlPath, say('problem.script_html')));
      widgets[name] = { manifest, revision: revisionOf('script') };
      continue;
    }
    if (manifest?.kind === 'memory') {
      // What the assistant knows: the page draws it for the owner, and a board has one.
      if ((await root.read(htmlPath)).ok) problems.push(problemOf('warning', htmlPath, say('problem.memory_html')));
      const other = Object.keys(widgets).find((each) => widgets[each]!.manifest.kind === 'memory');
      if (other !== undefined) problems.push(problemOf('error', manifestPath, say('problem.memory_twice', { name: other })));
      else widgets[name] = { manifest, revision: revisionOf('memory') };
      continue;
    }
    const html = await root.read(htmlPath);
    if (!html.ok) problems.push(fileProblem(htmlPath, html));
    else problems.push(...stringsProblems(html.text, htmlPath));

    if (manifest && html.ok) widgets[name] = { manifest, revision: revisionOf(html.text) };
  }
  // The windows beyond the hours a workspace has for them are not used, and the runner leaves out
  // the same (rules/refresh-window.ts). A tile that runs at a connector keeps no workspace awake.
  const windows = Object.entries(widgets).flatMap(([name, w]) => (w.manifest.refresh?.window && !w.manifest.runsAt ? [{ name, window: w.manifest.refresh.window }] : []));
  for (const [name, why] of windowsOverLimit(windows)) {
    delete widgets[name]!.manifest.refresh!.window;
    problems.push({ level: 'error', file: `widgets/${name}/widget.json`, message: why });
  }
  return { widgets, dirs };
}

/** True when `widgets/<name>/` exists in the workspace. The name must already be validated. */
export async function widgetExists(dir: string, name: string): Promise<boolean> {
  if (!WIDGET_NAME_PATTERN.test(name)) return false;
  const root = await realRoot(dir);
  if (!root) return false;
  try {
    // lstat, like the directory listing above: a symlinked widget directory does not count.
    const stat = await fs.lstat(path.join(root, 'widgets', name));
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/** Current revision of a widget's index.html, or null when it cannot be read. */
export async function widgetRevision(dir: string, name: string): Promise<string | null> {
  const html = await readWidgetHtml(dir, name);
  return html === null ? null : revisionOf(html);
}

/** The widget document, read safely. Null when it does not exist. */
export async function readWidgetHtml(dir: string, name: string): Promise<string | null> {
  if (!WIDGET_NAME_PATTERN.test(name)) return null;
  const root = await realRoot(dir);
  if (!root) return null;
  const file = await readInside(root, `widgets/${name}/index.html`);
  return file.ok ? file.text : null;
}
