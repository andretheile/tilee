// The hub's numbers for Prometheus, on a listener of their own.
//
// - Only with `METRICS_PORT`; at `METRICS_HOST` (default 127.0.0.1). On any other address the hub
//   starts only with a token file, and every request without the token is answered 401 without a
//   body (metrics-settings.ts).
// - Never on the page's origin or the widgets' origin.
// - A scrape reads memory only: counters kept as things happen, the load report's counts that are in
//   memory, and what the load report read of the database on its own 10-second timer. It never asks
//   the database or the disk.
// - Every label's values come from a fixed list in this file (LABEL_VALUES); none names a person, an
//   account, a widget, a path or an address.
// - The numbers are this process's: its two listeners, its worker threads together, its memory.

import http from 'node:http';
import type { EventsOut } from './events-out.ts';
import type { LoadCounts, LoopDelay } from './load.ts';
import { metricsAuthorized } from './metrics-settings.ts';
import { LANE_WAIT_BUCKETS_MS } from './picture-lane.ts';
import { TASK_KINDS, type TaskKind } from './workers.ts';

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

const WORKER_DURATION_BUCKETS_MS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 15000] as const;

type MetricOrigin = 'shell' | 'widget';
type StatusClass = '1xx' | '2xx' | '3xx' | '4xx' | '5xx';

const ORIGINS: readonly MetricOrigin[] = ['shell', 'widget'];
const STATUS_CLASSES: readonly StatusClass[] = ['1xx', '2xx', '3xx', '4xx', '5xx'];
const SSE_BUSES = ['board', 'pages', 'public', 'admin'] as const;
const SLEEP_STATES = ['awake', 'falling_asleep', 'asleep', 'waking'] as const;
/** Why the picture lane refused a picture, and how a drawing ended. */
const LANE_REFUSALS = ['lane_full', 'account'] as const;
const PICTURE_OUTCOMES = ['drawn', 'not_picture', 'timed_out', 'memory', 'failed'] as const;
/** What `/f/` answered. */
const FILE_ANSWERS = ['served', 'not_valid', 'not_found', 'too_many'] as const;

/**
 * Every label the exposition has, with every value it can take: fixed lists, never input
 * (hub/test/metrics.test.ts fails on a label or a value that is not here).
 */
export const LABEL_VALUES: Readonly<Record<string, readonly string[]>> = {
  bus: SSE_BUSES,
  task: TASK_KINDS,
  le: [...new Set([...WORKER_DURATION_BUCKETS_MS, ...LANE_WAIT_BUCKETS_MS])].map(String).concat('+Inf'),
  origin: ORIGINS,
  status_class: STATUS_CLASSES,
  state: SLEEP_STATES,
  reason: LANE_REFUSALS,
  outcome: PICTURE_OUTCOMES,
  answer: FILE_ANSWERS,
};

interface SnapshotMetrics {
  cachedSnapshots: number;
  cachedBytes?: number;
  uniqueBlobs?: number;
  evictions?: number;
}

/** What a scrape reads, all of it from memory. */
interface MetricsSources {
  /** The load report's counts that are in memory, the main loop's delay, and the workspaces' states as the load report last read them (null before its first, or without a provisioner). */
  counts: () => LoadCounts & { loop: LoopDelay };
  snapshots?: () => SnapshotMetrics;
  /** The boards on the hub that the hub keeps in memory after it wrote them, and their characters. */
  hubBoards?: () => { boards: number; chars: number };
}

interface HistogramData {
  /** Non-cumulative counts per bucket index in WORKER_DURATION_BUCKETS_MS. */
  buckets: number[];
  count: number;
  sum: number;
}

function statusClassOf(statusCode: number): StatusClass {
  if (statusCode < 200) return '1xx';
  if (statusCode < 300) return '2xx';
  if (statusCode < 400) return '3xx';
  if (statusCode < 500) return '4xx';
  return '5xx';
}

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

function fmtLabels(labels: Readonly<Record<string, string>>): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) return '';
  return `{${entries.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(',')}}`;
}

/** In-memory Prometheus metrics collector and formatter for a single Hub process. */
export class HubMetrics {
  readonly #httpRequests = new Map<string, number>();
  readonly #rateLimitRefusals = new Map<MetricOrigin, number>();
  readonly #workerDurations = new Map<TaskKind, HistogramData>();
  readonly #sources: MetricsSources;

  constructor(sources: MetricsSources) {
    this.#sources = sources;
    for (const origin of ORIGINS) {
      for (const statusClass of STATUS_CLASSES) {
        this.#httpRequests.set(`${origin}:${statusClass}`, 0);
      }
    }
    for (const origin of ORIGINS) this.#rateLimitRefusals.set(origin, 0);
    for (const kind of TASK_KINDS) {
      this.#workerDurations.set(kind, {
        buckets: new Array<number>(WORKER_DURATION_BUCKETS_MS.length).fill(0),
        count: 0,
        sum: 0,
      });
    }
  }

  /** Counts an answer of the page's or the widgets' listener; a 429 is also a refusal for a limit. */
  recordHttpResponse(origin: MetricOrigin, statusCode: number): void {
    const key = `${origin}:${statusClassOf(statusCode)}`;
    this.#httpRequests.set(key, (this.#httpRequests.get(key) ?? 0) + 1);
    if (statusCode === 429) this.#rateLimitRefusals.set(origin, (this.#rateLimitRefusals.get(origin) ?? 0) + 1);
  }

  /** Records a worker task duration in milliseconds into the fixed histogram buckets. */
  recordWorkerTaskDuration(kind: TaskKind, ms: number): void {
    const data = this.#workerDurations.get(kind);
    if (!data) return;
    const clamped = Number.isFinite(ms) && ms >= 0 ? ms : 0;
    data.count += 1;
    data.sum += clamped;
    for (let i = 0; i < WORKER_DURATION_BUCKETS_MS.length; i++) {
      if (clamped <= WORKER_DURATION_BUCKETS_MS[i]!) {
        data.buckets[i] = (data.buckets[i] ?? 0) + 1;
        break;
      }
    }
  }

  /** The exposition (Prometheus text format 0.0.4), from memory only. */
  render(): string {
    const report = this.#sources.counts();
    const lines: string[] = [];

    const metric = (name: string, type: 'gauge' | 'counter' | 'histogram', help: string) => {
      lines.push(`# HELP ${name} ${help}`);
      lines.push(`# TYPE ${name} ${type}`);
    };
    const sample = (name: string, value: number, labels?: Readonly<Record<string, string>>) => {
      lines.push(`${name}${labels ? fmtLabels(labels) : ''} ${fmtNum(value)}`);
    };

    // --- Event loop delay (LoadMonitor) ---
    metric('tilee_event_loop_delay_median_ms', 'gauge', 'Median event loop delay in milliseconds over the load window.');
    sample('tilee_event_loop_delay_median_ms', report.loop.median);
    metric('tilee_event_loop_delay_p99_ms', 'gauge', '99th percentile event loop delay in milliseconds over the load window.');
    sample('tilee_event_loop_delay_p99_ms', report.loop.p99);
    metric('tilee_event_loop_delay_max_ms', 'gauge', 'Maximum event loop delay in milliseconds over the load window.');
    sample('tilee_event_loop_delay_max_ms', report.loop.max);

    // --- Live SSE streams, runners, triggers ---
    metric('tilee_sse_streams_open', 'gauge', 'Currently open Server-Sent Event streams by bus.');
    for (const bus of SSE_BUSES) {
      sample('tilee_sse_streams_open', report.streams[bus], { bus });
    }
    metric('tilee_runners_connected', 'gauge', 'Workspace runners currently connected to the hub.');
    sample('tilee_runners_connected', report.runners);
    metric('tilee_triggers_waiting', 'gauge', 'Workspace triggers currently waiting for an answer.');
    sample('tilee_triggers_waiting', report.triggers);

    if (report.index !== null) {
      metric('tilee_index_accounts_pending', 'gauge', 'Accounts waiting for semantic widget indexing.');
      sample('tilee_index_accounts_pending', report.index.accounts);
    }
    if (report.mail !== null) {
      metric('tilee_mail_waiting', 'gauge', 'Outgoing e-mails waiting to be delivered.');
      sample('tilee_mail_waiting', report.mail);
    }

    // --- Worker pool ---
    metric('tilee_workers_configured', 'gauge', 'Configured worker threads in the hub worker pool.');
    sample('tilee_workers_configured', report.workers);

    metric('tilee_worker_tasks_queued', 'gauge', 'Worker tasks currently waiting in the queue per task kind.');
    for (const kind of TASK_KINDS) sample('tilee_worker_tasks_queued', report.tasks[kind].waiting, { task: kind });

    metric('tilee_worker_tasks_running', 'gauge', 'Worker tasks currently executing per task kind.');
    for (const kind of TASK_KINDS) sample('tilee_worker_tasks_running', report.tasks[kind].running, { task: kind });

    metric('tilee_worker_tasks_done_total', 'counter', 'Total completed worker tasks per task kind.');
    for (const kind of TASK_KINDS) sample('tilee_worker_tasks_done_total', report.tasks[kind].done, { task: kind });

    metric('tilee_worker_tasks_refused_total', 'counter', 'Total worker tasks refused because the queue was full.');
    for (const kind of TASK_KINDS) sample('tilee_worker_tasks_refused_total', report.tasks[kind].refused, { task: kind });

    metric('tilee_worker_tasks_timed_out_total', 'counter', 'Total worker tasks terminated after exceeding their timeout.');
    for (const kind of TASK_KINDS) sample('tilee_worker_tasks_timed_out_total', report.tasks[kind].timedOut, { task: kind });

    metric('tilee_worker_tasks_failed_total', 'counter', 'Total worker tasks that failed with an error.');
    for (const kind of TASK_KINDS) sample('tilee_worker_tasks_failed_total', report.tasks[kind].failed, { task: kind });

    metric('tilee_worker_task_duration_ms', 'histogram', 'Worker task execution duration in milliseconds per task kind.');
    for (const kind of TASK_KINDS) {
      const h = this.#workerDurations.get(kind)!;
      let cumulative = 0;
      for (let i = 0; i < WORKER_DURATION_BUCKETS_MS.length; i++) {
        cumulative += h.buckets[i] ?? 0;
        sample('tilee_worker_task_duration_ms_bucket', cumulative, { task: kind, le: String(WORKER_DURATION_BUCKETS_MS[i]) });
      }
      sample('tilee_worker_task_duration_ms_bucket', h.count, { task: kind, le: '+Inf' });
      sample('tilee_worker_task_duration_ms_sum', h.sum, { task: kind });
      sample('tilee_worker_task_duration_ms_count', h.count, { task: kind });
    }

    // --- Snapshot cache ---
    if (this.#sources.snapshots) {
      const snap = this.#sources.snapshots();
      metric('tilee_snapshot_cache_entries', 'gauge', 'Loaded user snapshot views currently held in the in-memory cache.');
      sample('tilee_snapshot_cache_entries', snap.cachedSnapshots);
      if (snap.cachedBytes !== undefined) {
        metric('tilee_snapshot_cache_bytes', 'gauge', 'Estimated memory bytes held by the snapshot cache.');
        sample('tilee_snapshot_cache_bytes', snap.cachedBytes);
      }
      if (snap.uniqueBlobs !== undefined) {
        metric('tilee_snapshot_cache_unique_blobs', 'gauge', 'Deduplicated widget HTML blobs currently interned in memory.');
        sample('tilee_snapshot_cache_unique_blobs', snap.uniqueBlobs);
      }
      if (snap.evictions !== undefined) {
        metric('tilee_snapshot_cache_evictions_total', 'counter', 'Total snapshot cache LRU evictions.');
        sample('tilee_snapshot_cache_evictions_total', snap.evictions);
      }
    }

    // --- Boards on the hub kept in memory --------------------------
    if (this.#sources.hubBoards) {
      const kept = this.#sources.hubBoards();
      metric('tilee_hub_boards_kept', 'gauge', 'Boards on the hub kept in memory after the hub wrote them.');
      sample('tilee_hub_boards_kept', kept.boards);
      metric('tilee_hub_boards_kept_chars', 'gauge', 'Characters of the boards on the hub kept in memory (about twice as many bytes).');
      sample('tilee_hub_boards_kept_chars', kept.chars);
    }

    // --- HTTP requests & rate-limit refusals ---
    metric('tilee_http_requests_total', 'counter', 'Total HTTP responses served by origin listener and status class.');
    for (const origin of ORIGINS) {
      for (const statusClass of STATUS_CLASSES) {
        sample('tilee_http_requests_total', this.#httpRequests.get(`${origin}:${statusClass}`) ?? 0, { origin, status_class: statusClass });
      }
    }

    metric('tilee_rate_limit_refusals_total', 'counter', 'Total answers 429 (a limit refused the request) by origin listener.');
    for (const origin of ORIGINS) {
      sample('tilee_rate_limit_refusals_total', this.#rateLimitRefusals.get(origin) ?? 0, { origin });
    }

    // --- Pictures drawn anew in the lane of their own, and what /f/ answered ----------------
    const lane = report.pictures;
    if (lane) {
      metric('tilee_picture_lane_waiting', 'gauge', 'Pictures waiting in the lane to be drawn anew.');
      sample('tilee_picture_lane_waiting', lane.waiting);
      metric('tilee_picture_lane_drawing', 'gauge', 'Pictures being drawn anew now (at most one).');
      sample('tilee_picture_lane_drawing', lane.drawing);
      if (lane.available !== null) {
        metric('tilee_picture_lane_available', 'gauge', 'Whether the process that draws pictures could be started (1) or not (0).');
        sample('tilee_picture_lane_available', lane.available ? 1 : 0);
      }
      metric('tilee_picture_lane_refused_total', 'counter', 'Pictures refused before their body was read: the lane was full, or the account had its places in it.');
      sample('tilee_picture_lane_refused_total', lane.busy.lane, { reason: 'lane_full' });
      sample('tilee_picture_lane_refused_total', lane.busy.account, { reason: 'account' });
      metric('tilee_picture_lane_wait_ms', 'histogram', 'How long a picture waited in the lane before its drawing began, in milliseconds.');
      let cumulative = 0;
      for (let i = 0; i < LANE_WAIT_BUCKETS_MS.length; i++) {
        cumulative += lane.waits.buckets[i] ?? 0;
        sample('tilee_picture_lane_wait_ms_bucket', cumulative, { le: String(LANE_WAIT_BUCKETS_MS[i]) });
      }
      sample('tilee_picture_lane_wait_ms_bucket', lane.waits.count, { le: '+Inf' });
      sample('tilee_picture_lane_wait_ms_sum', lane.waits.sum);
      sample('tilee_picture_lane_wait_ms_count', lane.waits.count);
      metric('tilee_pictures_total', 'counter', 'Pictures the lane took, by how their drawing ended.');
      const outcomes: Record<(typeof PICTURE_OUTCOMES)[number], number> = { drawn: lane.done, not_picture: lane.notPictures, timed_out: lane.timedOut, memory: lane.memory, failed: lane.failed };
      for (const outcome of PICTURE_OUTCOMES) sample('tilee_pictures_total', outcomes[outcome], { outcome });
    }
    const files = report.files;
    if (files) {
      metric('tilee_given_file_answers_total', 'counter', 'Answers at the addresses of given files and pictures (/f/): served, refused as not valid (403), as not there (404), or for their limits (429).');
      const answers: Record<(typeof FILE_ANSWERS)[number], number> = { served: files.served, not_valid: files.notValid, not_found: files.notFound, too_many: files.tooMany };
      for (const answer of FILE_ANSWERS) sample('tilee_given_file_answers_total', answers[answer], { answer });
    }

    // --- Workspace sleep states (with a provisioner), as the load report last read them ---
    if (report.sleep) {
      metric('tilee_workspaces_state', 'gauge', 'Managed workspaces in each sleep state, as read at most 10 seconds ago.');
      for (const state of SLEEP_STATES) {
        sample('tilee_workspaces_state', report.sleep[state], { state });
      }
    }

    // --- Process memory & uptime ---
    const mem = process.memoryUsage();
    metric('tilee_process_uptime_seconds', 'gauge', 'Hub process uptime in seconds.');
    sample('tilee_process_uptime_seconds', process.uptime());
    metric('tilee_process_resident_memory_bytes', 'gauge', 'Resident set size of the hub process in bytes.');
    sample('tilee_process_resident_memory_bytes', mem.rss);
    metric('tilee_process_heap_used_bytes', 'gauge', 'V8 heap used by the hub process in bytes.');
    sample('tilee_process_heap_used_bytes', mem.heapUsed);

    return `${lines.join('\n')}\n`;
  }
}

/** What a monitoring program reads at `/events`, with a token of its own. */
export interface EventsDoor {
  events: EventsOut;
  tokenHash: Buffer;
}

/**
 * The listener of its own. Without the token (where there is one) every
 * request is 401 without a body, before its path is looked at; then only `GET` and `HEAD /metrics`,
 * and `GET /events` while there is a door for it.
 */
export function createMetricsServer(metrics: HubMetrics, serverOptions: http.ServerOptions = {}, tokenHash: Buffer | null = null, door: EventsDoor | null = null): http.Server {
  return http.createServer(serverOptions, (req, res) => {
    const [pathname = '/', query] = (req.url ?? '/').split('?', 2);
    const forEvents = door !== null && pathname === '/events';
    if (!metricsAuthorized(req.headers.authorization, forEvents ? door.tokenHash : tokenHash)) {
      res.writeHead(401, { 'Content-Length': '0', 'WWW-Authenticate': 'Bearer', 'Cache-Control': 'no-store' }).end();
      return;
    }
    if (forEvents) return void sendEvents(door.events, req.method, new URLSearchParams(query), res);
    if (pathname !== '/metrics') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Not Found\n');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }).end('Method Not Allowed\n');
      return;
    }
    const body = metrics.render();
    const bytes = Buffer.byteLength(body, 'utf8');
    res.writeHead(200, {
      'Content-Type': PROMETHEUS_CONTENT_TYPE,
      'Content-Length': String(bytes),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(body);
    }
  });
}

/** `GET /events?after=<the last answer's next>` (docs/events.md). */
async function sendEvents(events: EventsOut, method: string | undefined, query: URLSearchParams, res: http.ServerResponse): Promise<void> {
  const send = (status: number, body: unknown, headers: http.OutgoingHttpHeaders = {}) =>
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }).end(JSON.stringify(body));
  if (method !== 'GET') return void send(405, { error: { code: 'method_not_allowed', message: '/events takes GET' } }, { Allow: 'GET' });
  const page = events.after(query.get('after'));
  if (!page) return void send(400, { error: { code: 'invalid_after', message: 'after is the "next" of the answer before' } });
  try {
    send(200, await page);
  } catch {
    send(503, { error: { code: 'not_now', message: 'the events cannot be read now' } });
  }
}
