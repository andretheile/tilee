// `noisy`: one account floods, and the others are to feel nothing of it. Three stages of the load
// benchmark's active stage: first quiet, as the baseline; then again while one account floods
// through its page session (reads, writes, visits, queries, searches and chat messages, each at a
// hundred times a page's usual rate, over several sessions); then again while one workspace floods
// with its workspace token (tile-data writes, board uploads, histories and reports, back to back
// over several connections, as a tile's script in a loop sends them). The flooder's requests are
// recorded apart from everyone else's.

import { Recorder } from '../../load/stats.mjs';
import { addressOf } from '../../load/seed.mjs';
import { HubError } from '../../lib/hub.mjs';
import { againstBaseline, failuresBy, total, verdict } from '../verdicts.mjs';
import { BASELINE_FACTOR, BASELINE_FLOOR_MS, LOOP_P99_MS } from './bounds.mjs';
import { sleep } from '../world.mjs';

/** A hundred times a page's usual rate, as the scenario is defined. */
const FLOOD_FACTOR = 100;
/** The flooder's sessions (pages of its account, from one address) and its workspace's connections. */
const FLOOD_CONNECTIONS = 4;
/** A page's usual chat messages a minute: the load benchmark's (one page in ten, one a minute). */
const CHATS_PER_PAGE_MINUTE = 0.1;

/**
 * The page session's kinds the hub limits per account, and the limit a minute (or, for a chat, the
 * messages that may wait): a flood beyond it is to be refused.
 */
const PAGE_LIMITS = {
  // SEARCHES_PER_MINUTE, hub/src/embed-api.ts
  'page.search': { perMinute: 30 },
  // OWNER_PER_MINUTE, hub/src/queries.ts (answers kept for 10 s are not counted)
  'page.query': { perMinute: 300 },
  // QUEUE_MAX, hub/src/chat.ts: five messages wait per mode, one run goes
  'page.chat-send': { waiting: 5 },
};
/** The page session's kinds the hub does not limit (hub/src/api.ts, sharing-api.ts: a person's own reads and writes are not). */
const PAGE_UNLIMITED = ['page.data-get', 'page.data-put', 'page.shared-list', 'page.shared-data', 'page.tile-doc'];

/** The workspace token's kinds the flood sends, with the hub's limit a minute per account. */
const WORKSPACE_LIMITS = {
  // WORKSPACE_DATA_WRITES_PER_MINUTE, hub/src/api.ts
  'workspace.data-put': { perMinute: 120 },
  // SNAPSHOTS_PER_MINUTE, hub/src/workspace-api.ts
  'workspace.snapshot': { perMinute: 30 },
  // HISTORIES_PER_MINUTE, hub/src/workspace-api.ts
  'workspace.history': { perMinute: 10 },
  // REFRESH_REPORTS_PER_MINUTE, hub/src/workspace-api.ts
  'workspace.refresh-status': { perMinute: 30 },
  // USAGE_REPORTS_PER_MINUTE, hub/src/db-api.ts
  'workspace.usage': { perMinute: 30 },
};

const REFUSED = /^(429|503) /;

/** A request with a workspace token, recorded under `kind`. */
async function tokenCall(recorder, origin, headers, kind, method, route, body) {
  await recorder.time(kind, async () => {
    const res = await fetch(`${origin}${route}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let code = 'error';
      try {
        code = JSON.parse(text).error.code;
      } catch {
        // Not JSON.
      }
      throw new HubError(res.status, code, '');
    }
  });
}

/** What the others did in a stage, compared with the baseline's. */
function judgeOthers(name, baseline, stage, flood, limits, unlimited, seconds, runMs) {
  const verdicts = [];
  const notes = [];
  // Refused on every kind the hub limits, where the flood went past the limit.
  const notRefused = [];
  const below = [];
  for (const [kind, limit] of Object.entries(limits)) {
    const k = flood[kind];
    if (!k) continue;
    const perMinute = (k.count / seconds) * 60;
    const refused = total(Object.fromEntries(Object.entries(k.failures).filter(([f]) => REFUSED.test(f))));
    // Past a limit a minute: more than it in some minute (the hub's windows slide); past the
    // waiting messages: more sent than can wait and run in the stage.
    const over = limit.perMinute !== undefined ? k.count > limit.perMinute * Math.max(1, seconds / 60) : k.count > limit.waiting + 1 + (seconds * 1000) / runMs;
    if (!over) below.push(`${kind} (${k.count} in ${Math.round(seconds)} s, limit ${limit.perMinute !== undefined ? `${limit.perMinute} a minute` : `${limit.waiting} waiting`})`);
    else if (refused === 0) notRefused.push(`${kind} (${Math.round(perMinute)} a minute)`);
  }
  if (below.length > 0) notes.push(`${name}: the flood did not go past the hub's limit of ${below.join(', ')}`);
  const unlimitedSeen = unlimited.filter((kind) => flood[kind]);
  if (unlimitedSeen.length > 0) notes.push(`${name}: the hub does not limit ${unlimitedSeen.map((k) => `${k} (${Math.round((flood[k].count / seconds) * 60)} a minute, ${flood[k].failed} failed)`).join(', ')}`);
  verdicts.push(verdict(`${name}: the flooder is refused on every kind the hub limits, once past the limit`, notRefused.length === 0, { notRefused }, { limits }));
  const othersRefused = failuresBy(stage.requests);
  const refusedOthers = Object.fromEntries(Object.entries(othersRefused).filter(([f]) => REFUSED.test(f)));
  verdicts.push(verdict(`${name}: nobody else is refused`, total(refusedOthers) === 0, { refused: refusedOthers, failed: othersRefused }, { refused: 0 }));
  const compared = againstBaseline(baseline.requests, stage.requests, { factor: BASELINE_FACTOR, floorMs: BASELINE_FLOOR_MS, minCount: 10, kinds: /^(page|runner)\./ });
  const worse = compared.filter((c) => !c.ok);
  if (compared.length === 0) notes.push(`${name}: too few requests per kind to compare with the baseline (at least 10 answers of a kind in each)`);
  verdicts.push(
    verdict(
      `${name}: the others' 99th of 100 per kind of request stays within ${BASELINE_FACTOR} times the baseline's or ${BASELINE_FLOOR_MS} ms above it`,
      compared.length > 0 && worse.length === 0,
      { worse, compared: compared.length },
      { factor: BASELINE_FACTOR, floorMs: BASELINE_FLOOR_MS },
    ),
  );
  verdicts.push(verdict(`${name}: the main loop's 99th of 100 stays under ${LOOP_P99_MS} ms`, (stage.loop?.p99 ?? Infinity) < LOOP_P99_MS, { p99: stage.loop?.p99 ?? null }, { ms: LOOP_P99_MS }));
  return { verdicts, notes };
}

export default {
  name: 'noisy',
  summary: 'one account floods through its page, then one workspace with its token; the others are to feel nothing',
  minutes: (o) => (3 * o.seconds + 60) / 60,
  key: (entry) => {
    const n = entry.numbers;
    return `loop 99th ${n.loop.baseline} / ${n.loop.page} / ${n.loop.workspace} ms (baseline / page flood / workspace flood); flood requests ${n.flood.page} and ${n.flood.workspace}`;
  },
  async run(world, o) {
    await world.start();
    const flood = new Recorder();
    // Account 0 floods; its runner's requests are the flooder's too.
    const runnerIndices = [...Array(Math.min(o.runners, world.accounts.length)).keys()];
    await world.addRunners(runnerIndices.slice(1));
    await world.addRunners([0], { recorder: flood });
    const pageCount = Math.min(o.pages, world.accounts.length - 1);
    const withRunner = Math.min(runnerIndices.length - 1, Math.ceil(pageCount / 2));
    const indices = [...runnerIndices.slice(1, 1 + withRunner), ...Array.from({ length: pageCount - withRunner }, (_, i) => runnerIndices.length + i)].filter((i) => i < world.accounts.length);
    const pages = (await world.addPages(indices)).filter((p) => p.board);
    world.log(`  ${world.runners.size} runners, ${pages.length} pages; account 0 floods`);
    const stages = [];
    const notes = [];
    const verdicts = [];

    const quietStage = async (name, during) => {
      flood.reset();
      const meter = world.meter(name);
      const activity = world.activity(pages, { rate: o.rate, chatsPerPageMinute: CHATS_PER_PAGE_MINUTE });
      const stopFlood = await during();
      await sleep(o.seconds * 1000);
      await stopFlood();
      await world.stopActivity(activity);
      const stage = meter.finish({ flood: flood.summary() });
      stages.push(stage);
      return stage;
    };

    // --- the baseline ---
    world.log(`  baseline: ${o.seconds} s`);
    const baseline = await quietStage('baseline', async () => async () => {});

    // --- one account floods through its page session ---
    world.log(`  one account floods through ${FLOOD_CONNECTIONS} page sessions: ${o.seconds} s`);
    const floodPages = [];
    for (let n = 0; n < FLOOD_CONNECTIONS; n++) floodPages.push(world.pageOf(0, { address: addressOf(0, 'page'), recorder: flood }));
    world.pages.push(...floodPages);
    for (const page of floodPages) if (await page.signIn()) await page.load();
    const pageFlood = await quietStage('page flood', async () => {
      const activity = world.activity(floodPages.filter((p) => p.board), { rate: (o.rate * FLOOD_FACTOR) / FLOOD_CONNECTIONS, chatsPerPageMinute: 0 });
      // Chat messages at a hundred times the usual rate, without waiting for a run's end.
      const chatEveryMs = 60_000 / (CHATS_PER_PAGE_MINUTE * FLOOD_FACTOR);
      let n = 0;
      const timer = setInterval(() => void floodPages[n++ % floodPages.length].sendChat(), chatEveryMs);
      return async () => {
        clearInterval(timer);
        await world.stopActivity(activity);
      };
    });
    for (const page of floodPages) page.close();
    const judgedPage = judgeOthers('page flood', baseline, pageFlood, pageFlood.flood, PAGE_LIMITS, PAGE_UNLIMITED, pageFlood.seconds, o.runMs);
    verdicts.push(...judgedPage.verdicts);
    notes.push(...judgedPage.notes);

    // --- one workspace floods with its token ---
    world.log(`  one workspace floods over ${FLOOD_CONNECTIONS} connections: ${o.seconds} s`);
    const account = world.accounts[0];
    const headers = { authorization: `Bearer ${account.token}`, 'x-forwarded-for': addressOf(0, 'runner') };
    const board = world.runnerOf(0).options.account;
    const workspaceFlood = await quietStage('workspace flood', async () => {
      let stopped = false;
      const lane = async (kind, method, route, body) => {
        while (!stopped) await tokenCall(flood, world.hub.origin, headers, kind, method, route, typeof body === 'function' ? body() : body);
      };
      let seq = 0;
      const lanes = [
        ...Array.from({ length: FLOOD_CONNECTIONS }, () => lane('workspace.data-put', 'PUT', `/api/data/${account.tiles[0]}`, () => ({ looped: ++seq }))),
        lane('workspace.snapshot', 'PUT', '/api/workspace/snapshot/draft', { commit: board.commit, files: board.files }),
        lane('workspace.history', 'PUT', '/api/workspace/history', board.history),
        lane('workspace.refresh-status', 'PUT', '/api/workspace/refresh-status', { widgets: {} }),
        lane('workspace.usage', 'PUT', '/api/workspace/usage', { files: 2_000_000, database: 8_000_000, limit: 1_073_741_824, over: false }),
      ];
      return async () => {
        stopped = true;
        await Promise.all(lanes);
      };
    });
    const judgedWorkspace = judgeOthers('workspace flood', baseline, workspaceFlood, workspaceFlood.flood, WORKSPACE_LIMITS, [], workspaceFlood.seconds, o.runMs);
    verdicts.push(...judgedWorkspace.verdicts);
    notes.push(...judgedWorkspace.notes);
    notes.push('workspace flood: run events (POST /api/workspace/runs/<run>/events) are not limited per minute by the hub; the flood does not send them, as it has no run of its own going');

    const count = (stage) => Object.values(stage.flood).reduce((sum, k) => sum + k.count, 0);
    return {
      verdicts,
      notes,
      stages,
      numbers: {
        loop: { baseline: baseline.loop?.p99 ?? null, page: pageFlood.loop?.p99 ?? null, workspace: workspaceFlood.loop?.p99 ?? null },
        flood: { page: count(pageFlood), workspace: count(workspaceFlood) },
      },
    };
  },
};
