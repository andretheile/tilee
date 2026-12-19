// `big`: one account at the largest the hub allows of everything: as many tiles as a board may have,
// each tile's document as large as a board's size allows, tile data at the size limit and the
// account's data near its limit, the longest history the hub keeps, a chat as long as the hub
// keeps, and a board upload at its limit. Then, while the other pages are active, its page and its
// runner do the ordinary things with it: load the board, read and write the big data, upload the
// board again, open the chat, search. First the others alone, as the baseline.

import { Recorder } from '../../load/stats.mjs';
import { addressOf } from '../../load/seed.mjs';
import { HubError } from '../../lib/hub.mjs';
import { againstBaseline, verdict } from '../verdicts.mjs';
import { BASELINE_FACTOR, BASELINE_FLOOR_MS } from './bounds.mjs';
import { sleep } from '../world.mjs';

/** The tiles a board may have (BOARD_MAX_WIDGETS in rules/board-rules.ts). */
const BOARD_MAX_WIDGETS = 200;
/** A board's files together, and one file (SNAPSHOT_MAX_BYTES, SNAPSHOT_MAX_FILE_BYTES in rules/snapshot.ts). */
const SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;
/** One tile's data (MAX_DATA_BYTES in hub/src/http.ts). */
const MAX_DATA_BYTES = 1024 * 1024;
/** An account's data together (DATA_LIMIT_MB, 200 by default, hub/src/config.ts), of which this fills three quarters. */
const DATA_LIMIT_BYTES = 200 * 1024 * 1024;
const DATA_SHARE = 0.75;
/** The history the hub keeps (MAX_HISTORY_COMMITS, MAX_WIDGET_COMMITS in hub/src/history.ts). */
const MAX_HISTORY_COMMITS = 200;
const MAX_WIDGET_COMMITS = 50;
/** The messages the hub keeps of a conversation (MESSAGES_KEPT in hub/src/chat.ts): half the person's, half the answers. */
const MESSAGES_KEPT = 500;
/** The big account's runs are short: the chat is filled, not measured. */
const FILL_RUN_MS = 200;
/** No single action may hold the main loop longer than the pause the hub itself calls slow (SLOW_PAUSE_MS in hub/src/load.ts). */
const SLOW_PAUSE_MS = 200;

const sha = (n) => n.toString(16).padStart(40, '0');

/** The error code of an answer's text, or `error`. */
function codeOf(text) {
  try {
    return JSON.parse(text).error.code ?? 'error';
  } catch {
    return 'error';
  }
}

/** A tile's document of about `bytes`, and its widget.json. */
function tileFiles(name, bytes) {
  const words = 'Monday groceries reading list birthday money week habit chores contract garden '.repeat(Math.ceil(bytes / 80)).slice(0, bytes);
  const html = `<!doctype html>\n<html><head><meta charset="utf-8"><title>${name}</title></head>\n<body><main id="list"></main>\n<p hidden>${words}</p>\n<script>window.board.onData((d) => { document.getElementById('list').textContent = JSON.stringify(d).slice(0, 200); });</script></body></html>\n`;
  const json = `${JSON.stringify({ version: 1, title: name, description: 'One of many tiles of a full board.', size: { w: 3, h: 3 } }, null, 2)}\n`;
  return { html, json };
}

/** The full board: 200 tiles whose files fill the snapshot's limit, placed four to a row. */
function fullBoard() {
  const files = {};
  const pinned = [];
  const names = [];
  const perTile = Math.floor((SNAPSHOT_MAX_BYTES * 0.97) / BOARD_MAX_WIDGETS) - 400;
  for (let i = 0; i < BOARD_MAX_WIDGETS; i++) {
    const name = `tile-${String(i).padStart(3, '0')}`;
    names.push(name);
    const { html, json } = tileFiles(name, perTile);
    files[`widgets/${name}/index.html`] = html;
    files[`widgets/${name}/widget.json`] = json;
    pinned.push({ widget: name, x: (i % 4) * 3, y: Math.floor(i / 4) * 3, w: 3, h: 3 });
  }
  files['board.json'] = `${JSON.stringify({ version: 1, title: 'Everything', pinned }, null, 2)}\n`;
  files['theme.json'] = `${JSON.stringify({ version: 1, mode: 'light' }, null, 2)}\n`;
  const at = (n) => new Date(Date.UTC(2026, 0, 1) + n * 3600_000).toISOString();
  const commits = Array.from({ length: MAX_HISTORY_COMMITS }, (_, n) => ({ sha: sha(MAX_HISTORY_COMMITS - n), message: `Change number ${MAX_HISTORY_COMMITS - n} to the tiles`, at: at(MAX_HISTORY_COMMITS - n), author: 'agent', widgets: names.slice(0, 20) }));
  const history = {
    head: commits[0].sha,
    commits,
    widgets: Object.fromEntries(names.map((name) => [name, commits.slice(0, MAX_WIDGET_COMMITS).map((c) => ({ sha: c.sha, message: c.message, at: c.at, author: 'agent', dataVersion: 1 }))])),
    removedWidgets: {},
  };
  return { files, names, commit: commits[0].sha, history };
}

/** Data of about `bytes` of JSON: a list of entries, as a tile that kept a long log has. */
function bigData(bytes, seq) {
  const items = [];
  let size = 40;
  for (let n = 0; size < bytes - 120; n++) {
    const item = { day: `2026-${String((n % 12) + 1).padStart(2, '0')}-${String((n % 28) + 1).padStart(2, '0')}`, note: `entry ${n} of a long log`, value: n * 7 };
    size += JSON.stringify(item).length + 1;
    items.push(item);
  }
  return { seq, items };
}

export default {
  name: 'big',
  summary: 'one account at the largest the hub allows of everything does the ordinary things while the others are active',
  minutes: (o) => (2 * o.seconds + 240) / 60,
  key: (entry) => {
    const n = entry.numbers;
    return `longest pause ${n.longestPauseMs} ms; ${Object.entries(n.big).map(([k, v]) => `${k} ${v.median} ms`).join(', ')}`;
  },
  async run(world, o) {
    await world.start();
    const big = new Recorder();
    const others = [...Array(Math.min(o.runners, world.accounts.length)).keys()].slice(1);
    await world.addRunners(others);
    await world.addRunners([0], { recorder: big, runMs: FILL_RUN_MS });
    const pageIndices = others.slice(0, Math.ceil(o.pages / 2)).concat([...Array(Math.max(0, o.pages - Math.ceil(o.pages / 2))).keys()].map((i) => others.length + 1 + i)).filter((i) => i < world.accounts.length);
    const pages = (await world.addPages(pageIndices)).filter((p) => p.board);
    const account = world.accounts[0];
    const token = { authorization: `Bearer ${account.token}`, 'x-forwarded-for': addressOf(0, 'runner') };
    const tokenCall = (kind, method, route, body) =>
      big.time(kind, async () => {
        const res = await fetch(`${world.hub.origin}${route}`, { method, headers: { ...token, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
        const text = await res.text();
        if (!res.ok) throw new HubError(res.status, codeOf(text), text.slice(0, 200));
        return true;
      });

    // --- the big account is made ---
    const notes = [];
    const board = fullBoard();
    const snapshotBody = { commit: board.commit, files: board.files };
    const snapshotBytes = Buffer.byteLength(JSON.stringify(snapshotBody));
    world.log(`  the big account: ${board.names.length} tiles, a board upload of ${(snapshotBytes / 1e6).toFixed(1)} MB`);
    for (const view of ['draft', 'published']) if (!(await tokenCall('fill.snapshot', 'PUT', `/api/workspace/snapshot/${view}`, snapshotBody))) notes.push(`the ${view} board upload was refused: ${JSON.stringify(big.summary()['fill.snapshot']?.failures)}`);
    if (!(await tokenCall('fill.history', 'PUT', '/api/workspace/history', board.history))) notes.push(`the history was refused: ${JSON.stringify(big.summary()['fill.history']?.failures)}`);
    const bigPage = world.pageOf(0, { recorder: big, trackRuns: true });
    world.pages.push(bigPage);
    if (!(await bigPage.signIn()) || !(await bigPage.load())) throw new Error('the big account\'s page did not load');
    const entries = Math.floor((DATA_LIMIT_BYTES * DATA_SHARE) / MAX_DATA_BYTES);
    const dataNames = board.names.slice(0, Math.min(entries, board.names.length));
    let written = 0;
    for (const name of dataNames) {
      const ok = await bigPage.call('fill.data-put', 'PUT', `/api/data/${name}`, bigData(MAX_DATA_BYTES, 0));
      if (!ok) break;
      written += 1;
    }
    if (written < dataNames.length) notes.push(`the big account's data took ${written} of ${dataNames.length} entries of 1 MB: ${JSON.stringify(big.summary()['fill.data-put']?.failures)}`);
    // The chat: as many runs as the hub keeps messages, half of them, one after the other.
    let runs = 0;
    for (let n = 0; n < MESSAGES_KEPT / 2; n++) {
      const run = await bigPage.sendChat(`Question number ${n} about the board`);
      if (!run) {
        await sleep(500);
        continue;
      }
      runs += 1;
      const end = performance.now() + 30_000;
      while (performance.now() < end && !(bigPage.runs.get(run)?.ends > 0)) await sleep(50);
      bigPage.runs.delete(run);
    }
    world.log(`  ${written} data entries of 1 MB, ${runs} runs in its chat`);

    // --- the baseline: the others alone ---
    const baselineMeter = world.meter('baseline');
    let activity = world.activity(pages, { rate: o.rate });
    await sleep(o.seconds * 1000);
    await world.stopActivity(activity);
    const baseline = baselineMeter.finish();

    // --- the big account does the ordinary things, the others as before ---
    big.reset();
    const meter = world.meter('big');
    activity = world.activity(pages, { rate: o.rate });
    const until = performance.now() + o.seconds * 1000;
    let seq = 1;
    while (performance.now() < until) {
      const name = dataNames[seq % Math.max(1, dataNames.length)] ?? board.names[0];
      await bigPage.call('big.board', 'GET', '/api/board');
      await bigPage.call('big.data-get', 'GET', `/api/data/${name}`);
      await bigPage.call('big.data-put', 'PUT', `/api/data/${name}`, bigData(MAX_DATA_BYTES, seq++));
      await bigPage.call('big.chat', 'GET', '/api/chat?conversation=assistant');
      await bigPage.call('big.history', 'GET', '/api/history');
      await bigPage.call('big.search', 'POST', '/api/widgets/search', { q: 'groceries' });
      await tokenCall('big.snapshot', 'PUT', '/api/workspace/snapshot/draft', { ...snapshotBody, commit: sha(10_000 + seq) });
      await sleep(1000);
    }
    await world.stopActivity(activity);
    const stage = meter.finish({ big: big.summary() });
    const longest = stage.loop?.max ?? null;
    const compared = againstBaseline(baseline.requests, stage.requests, { factor: BASELINE_FACTOR, floorMs: BASELINE_FLOOR_MS, minCount: 10, kinds: /^(page|runner)\./ });
    const worse = compared.filter((c) => !c.ok);
    if (compared.length === 0) notes.push('too few requests per kind of the others to compare with the baseline');
    const bigKinds = Object.fromEntries(Object.entries(stage.big).filter(([k]) => k.startsWith('big.')).map(([k, v]) => [k, { count: v.count, failed: v.failed, median: v.median, max: v.max, failures: v.failures }]));
    const verdicts = [
      verdict(`no single action holds the main loop longer than ${SLOW_PAUSE_MS} ms, the pause the hub calls slow`, longest !== null && longest <= SLOW_PAUSE_MS, { longestMs: longest, p99: stage.loop?.p99 ?? null }, { ms: SLOW_PAUSE_MS }),
      verdict(
        `the others' 99th of 100 per kind of request stays within ${BASELINE_FACTOR} times the baseline's or ${BASELINE_FLOOR_MS} ms above it`,
        compared.length > 0 && worse.length === 0,
        { worse, compared: compared.length },
        { factor: BASELINE_FACTOR, floorMs: BASELINE_FLOOR_MS },
      ),
    ];
    return { verdicts, notes, stages: [baseline, stage], numbers: { tiles: board.names.length, snapshotBytes, dataEntries: written, runs, longestPauseMs: longest, baselineLongestMs: baseline.loop?.max ?? null, big: bigKinds } };
  },
};
