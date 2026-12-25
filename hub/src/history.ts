// The history a runner reports, read and written beside the main loop. An upload may have 8 MB
// of commits and every widget's own commits; reading, checking and writing it, and reading what the
// page asks of it later, take long for such a size, so the hub does it in a worker (worker.ts) with
// these functions. What crosses is the bytes: the upload's body, and the history as stored; what
// comes back is what the route needs, and the bytes to store. They are in a file of the account's,
// `users/<number>/history.json`.

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { assertAccountStands } from './account-stands.ts';
import { isNotFound, writeFileAtomicAsync } from './files.ts';
import { WIDGET_NAME_PATTERN, type HistoryCommit, type RemovedWidget, type WidgetHistoryCommit } from './shared/types.ts';

interface StoredHistory {
  head: string;
  commits: HistoryCommit[];
  /** Each widget's own commits, and the widgets a reported commit removed. */
  widgets?: Record<string, WidgetHistoryCommit[]>;
  removedWidgets?: Record<string, RemovedWidget>;
}

const MAX_HISTORY_COMMITS = 200;
/** At most 50 commits per widget; the widgets of the latest commit and those removed, 200 each. */
const MAX_WIDGET_COMMITS = 50;
const MAX_HISTORY_WIDGETS = 200;
const SHA = /^[0-9a-f]{4,64}$/;

const isoTime = z.iso.datetime({ offset: true, error: 'must be an ISO 8601 date and time with a time zone' });
const widgetName = z.string().regex(WIDGET_NAME_PATTERN, { error: 'must be a widget name' });
const atMost = (n: number) => (record: Record<string, unknown>) => Object.keys(record).length <= n;

const historySchema = z.object({
  head: z.string().regex(SHA, { error: 'must be a commit sha' }),
  commits: z
    .array(
      z.object({
        sha: z.string().regex(SHA, { error: 'must be a commit sha' }),
        message: z.string().transform((s) => s.slice(0, 4000)),
        at: isoTime,
        author: z.string().transform((s) => s.slice(0, 200)),
        // The widgets whose folder the commit changed.
        widgets: z.array(widgetName).max(MAX_HISTORY_WIDGETS, { error: `at most ${MAX_HISTORY_WIDGETS} widgets per commit` }).optional(),
      }),
    )
    .max(MAX_HISTORY_COMMITS, { error: `at most ${MAX_HISTORY_COMMITS} commits, newest first` }),
  // Each widget's own commits, newest first, and the widgets a reported commit removed.
  widgets: z
    .record(
      widgetName,
      z
        .array(
          z.object({
            sha: z.string().regex(SHA, { error: 'must be a commit sha' }),
            message: z.string().transform((s) => s.slice(0, 500)),
            at: isoTime,
            author: z.string().transform((s) => s.slice(0, 200)),
            dataVersion: z.number().int().min(1).max(1_000_000).nullable().optional().transform((v) => v ?? null),
          }),
        )
        .max(MAX_WIDGET_COMMITS, { error: `at most ${MAX_WIDGET_COMMITS} commits per widget, newest first` }),
    )
    .refine(atMost(MAX_HISTORY_WIDGETS * 2), { error: `at most ${MAX_HISTORY_WIDGETS * 2} widgets` })
    .optional(),
  removedWidgets: z
    .record(widgetName, z.object({ removed: z.string().regex(SHA, { error: 'must be a commit sha' }), title: z.string().transform((s) => s.slice(0, 200)) }))
    .refine(atMost(MAX_HISTORY_WIDGETS), { error: `at most ${MAX_HISTORY_WIDGETS} removed widgets` })
    .optional(),
});

/** A record's own entry: a widget may be called "constructor", which every object has from Object. */
export function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

export type HistoryUpload = { ok: true; stored: Uint8Array } | { ok: false; status: 400; code: string; message: string };

/**
 * `PUT /api/workspace/history`'s body: read and checked as readBody does (400 `invalid_json`, or
 * 400 `invalid_body` with the first schema message), and made into what is stored, as UTF-8: only a
 * removed widget with a history of its own is listed (a widget's history is what "Bring
 * back" restores from).
 */
export function checkHistoryUpload(body: Uint8Array): HistoryUpload {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ok: false, status: 400, code: 'invalid_json', message: 'the body must be JSON' };
  }
  const parsed = historySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
    return { ok: false, status: 400, code: 'invalid_body', message: `${where}${issue?.message ?? 'invalid body'}` };
  }
  const { widgets, removedWidgets, ...board } = parsed.data;
  const stored: StoredHistory = widgets
    ? { ...board, widgets, removedWidgets: Object.fromEntries(Object.entries(removedWidgets ?? {}).filter(([name]) => (own(widgets, name)?.length ?? 0) > 0)) }
    : board;
  return { ok: true, stored: new TextEncoder().encode(JSON.stringify(stored)) };
}

/** What a route asks of a stored history: the board's commits and removed widgets, one widget's commits, or when some widgets changed. */
export type HistoryQuestion = { part: 'board' } | { part: 'widget'; widget: string } | { part: 'times'; widgets: string[] };

export type HistoryAnswer =
  | { part: 'board'; head: string | null; commits: HistoryCommit[]; removedWidgets: Record<string, RemovedWidget> }
  | { part: 'widget'; commits: WidgetHistoryCommit[] | null; removed: RemovedWidget | null }
  /** Of each widget asked for that has a history, its commits' times, newest first. */
  | { part: 'times'; times: Record<string, string[]> };

/** Reads what `question` asks of the history as stored (its UTF-8 bytes; null when there is none, or it is not JSON). */
export function readHistory(bytes: Uint8Array | null, question: HistoryQuestion): HistoryAnswer {
  let history: StoredHistory | null = null;
  if (bytes) {
    try {
      history = JSON.parse(new TextDecoder().decode(bytes)) as StoredHistory;
    } catch {
      history = null;
    }
  }
  if (question.part === 'board') return { part: 'board', head: history?.head ?? null, commits: history?.commits ?? [], removedWidgets: history?.removedWidgets ?? {} };
  if (question.part === 'times') return { part: 'times', times: Object.fromEntries(question.widgets.map((widget) => [widget, (own(history?.widgets, widget) ?? []).map((commit) => commit.at)])) };
  return { part: 'widget', commits: own(history?.widgets, question.widget) ?? null, removed: own(history?.removedWidgets, question.widget) ?? null };
}

const historyFile = (dataDir: string, account: string): string => path.join(dataDir, 'users', account, 'history.json');

/** The history as stored, or null when there is none. */
export async function storedHistory(dataDir: string, account: string): Promise<Uint8Array | null> {
  try {
    return await fs.promises.readFile(historyFile(dataDir, account));
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** Stores the history the runner reported, as checkHistoryUpload made it. Whether it is another than the one before. */
export async function storeHistory(dataDir: string, account: string, history: Uint8Array): Promise<boolean> {
  const before = await storedHistory(dataDir, account);
  if (before && Buffer.compare(before, history) === 0) return false;
  const file = historyFile(dataDir, account);
  assertAccountStands(dataDir, account);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await writeFileAtomicAsync(file, history, { mode: 0o600, beforeRename: async () => assertAccountStands(dataDir, account) });
  return true;
}

/** Its size in bytes. */
export async function historyBytes(dataDir: string, account: string): Promise<number> {
  try {
    return (await fs.promises.stat(historyFile(dataDir, account))).size;
  } catch (error) {
    if (isNotFound(error)) return 0;
    throw error;
  }
}
