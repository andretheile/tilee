// One worker thread of the hub (workers.ts starts and ends it). It does
// one task at a time with the data the main loop handed over, by the functions of the hub's modules
// that do that work (imported below), and answers with what they gave. It has no database handle, no
// token and no secret of the hub's, and keeps nothing from one task to the next.

import { performance } from 'node:perf_hooks';
import { parentPort } from 'node:worker_threads';
import { dot, median } from './embed.ts';
import { prepareWidget } from './embed-text.ts';
import { scanCopy } from './library-check.ts';
import type { BoardView, LibraryFile } from './shared/types.ts';
import { checkSnapshotUpload, loadSnapshotDir, type SnapshotLoad } from './snapshots.ts';
import { checkHistoryUpload, readHistory, type HistoryQuestion } from './history.ts';
import { checkRunEvents } from './run-events.ts';
import { checkPublishedWidgetFile } from './publish-check.ts';
import { compressBytes, type ContentEncoding } from './compress.ts';
import { galleryTask, type GalleryTask } from './gallery-idea.ts';
import { scanFetched, type CodeHost } from './tile-library-rules.ts';
import { zipPart, type ZipEntry } from './zip.ts';

/** The vectors of a search, each row 768 numbers, and which widget or entry each row belongs to. */
export interface VectorRows {
  vectors: Float32Array;
  /** For each row, the index of its widget or entry; a widget with several parts has several rows. */
  group: Int32Array;
  groups: number;
}

export interface SearchTask {
  query: Float32Array;
  own: VectorRows;
  library: VectorRows;
  /** The fixed reference set's vectors (embed-reference.ts). */
  reference: Float32Array;
  floor: number;
  margin: number;
}

export interface SearchResult {
  /** The median of the request's cosines with the reference set: "the rest" of the rule. */
  rest: number;
  /** Per own widget its best part's cosine (-Infinity for one without a row). */
  own: Float64Array;
  /** The entries and starters that match by the rule, with their best score. */
  library: [number, number][];
}

const DIM = 768;

/** Per group the best cosine of its rows with the request. */
function best(query: Float32Array, rows: VectorRows): Float64Array {
  const out = new Float64Array(rows.groups).fill(-Infinity);
  const count = Math.floor(rows.vectors.length / DIM);
  for (let r = 0; r < count; r++) {
    const g = rows.group[r]!;
    const score = dot(query, rows.vectors.subarray(r * DIM, (r + 1) * DIM));
    if (score > out[g]!) out[g] = score;
  }
  return out;
}

function search(task: SearchTask): SearchResult {
  const reference: number[] = [];
  for (let r = 0; r * DIM < task.reference.length; r++) reference.push(dot(task.query, task.reference.subarray(r * DIM, (r + 1) * DIM)));
  const rest = median(reference);
  const own = best(task.query, task.own);
  const scores = best(task.query, task.library);
  const library: [number, number][] = [];
  for (let g = 0; g < scores.length; g++) {
    const score = scores[g]!;
    if (score >= task.floor && score - rest >= task.margin) library.push([g, score]);
  }
  return { rest, own, library };
}

type Handler = (payload: never) => unknown;

const handlers: Record<string, Handler> = {
  // The faults in the text of a copy, with the owner's data as stored.
  judge: (payload: { files: LibraryFile[]; data: string | null }) => {
    let data: unknown = null;
    if (payload.data !== null) {
      try {
        data = JSON.parse(payload.data);
      } catch {
        data = null;
      }
    }
    return scanCopy(payload.files, data);
  },
  search: (payload: SearchTask) => search(payload),
  prepare: (payload: { name: string; title: unknown; description: unknown; html: string | null }) =>
    prepareWidget(payload.name, { title: payload.title, description: payload.description }, payload.html),
  snapshot: (payload: { body: Uint8Array; view: BoardView }) => checkSnapshotUpload(payload.body, payload.view),
  // Every file checked against its recorded hash; with `texts`, the files come back too.
  'snapshot-load': (payload: SnapshotLoad) => loadSnapshotDir(payload.dir, { texts: payload.texts }),
  // The runner's history, up to 8 MB, checked and made into what is stored; or read for a route.
  history: (payload: { upload: Uint8Array } | { read: Uint8Array; question: HistoryQuestion }) =>
    'upload' in payload ? checkHistoryUpload(payload.upload) : readHistory(payload.read, payload.question),
  // A run's events from the runner, read and checked.
  events: (payload: { body: Uint8Array }) => checkRunEvents(payload.body),
  // A widget a source publishes, read from disk and checked as an entry of
  // the library is; what the workspace fetches is written beside it.
  publish: (payload: { body: string; source: string; whole: string; data: string }) => checkPublishedWidgetFile(payload),
  // A widget document of more than 64 KB, at most once at a time per version and encoding.
  compress: (payload: { bytes: Uint8Array; encoding: ContentEncoding }) => compressBytes(payload.bytes, payload.encoding),
  // A gallery's index read, or one idea judged with its files.
  gallery: (payload: GalleryTask) => galleryTask(payload),
  // A file of a tile's library that the hub fetched, hashed and read for its parts.
  library: (payload: { bytes: Uint8Array; path: string; host: CodeHost }) => scanFetched(payload),
  // A part of a person's download of their tiles, its files deflated into zip records.
  archive: (payload: { entries: ZipEntry[]; offset: number; stamp: { time: number; date: number } }) => zipPart(payload.entries, payload.offset, payload.stamp),
};

/** One task, by its kind: what the pool sends a worker, and what a pool that runs on the main loop (tests) calls itself. */
export async function runTask(kind: string, payload: unknown): Promise<unknown> {
  const handler = handlers[kind];
  if (!handler) throw new Error(`no such task: ${kind}`);
  return handler(payload as never);
}

const port = parentPort;
if (port) {
  port.on('message', async (message: { id: number; kind: string; payload: unknown }) => {
    const started = performance.now();
    try {
      const result = await runTask(message.kind, message.payload);
      port.postMessage({ id: message.id, ok: true, result, ms: performance.now() - started });
    } catch (error) {
      port.postMessage({ id: message.id, ok: false, ms: performance.now() - started, error: { name: (error as Error)?.name ?? 'Error', message: String((error as Error)?.message ?? error).slice(0, 500) } });
    }
  });
  port.postMessage({ ready: true });
}
