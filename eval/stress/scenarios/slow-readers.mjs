// `slow-readers`: a hundred connections open the event streams of accounts that get many events
// (their chats run without a pause and their pages write data several times a second) and never
// read from their sockets, as a page whose network or tab stalled. First the other pages alone, as
// the baseline. The rule: the web front cuts a stream whose unsent events pass its backlog (BACKLOG in
// crates/front/src/streams.rs, twice the data limit and 64 KiB), so what is held for a reader that does
// not read is bounded by that, per stream. The memory is the hub's and the front's together.

import { addressOf } from '../../load/seed.mjs';
import { Recorder } from '../../load/stats.mjs';
import { againstBaseline, fitLine, verdict } from '../verdicts.mjs';
import { BASELINE_FACTOR, BASELINE_FLOOR_MS } from './bounds.mjs';
import { ChatLoop, DataWriter } from '../drivers.mjs';
import { RawStream } from '../raw-stream.mjs';
import { sleep } from '../world.mjs';

/** Connections that never read. */
const SLOW_STREAMS = 100;
/** The accounts they listen to: each with its chat and its writes; at most 11 slow streams each, beside its page's own (a person holds 12, MAX_STREAMS_PER_USER). */
const LOUD_ACCOUNTS = 10;
/** Each loud page writes about 4 times a second, 64 KB each: events of 256 KB a second per account. */
const WRITE_EVERY_MS = 250;
const WRITE_BYTES = 64 * 1024;
/** What the front keeps at most for one stream that is not read (BACKLOG in crates/front/src/streams.rs). */
const STREAM_BACKLOG_BYTES = 2 * 1024 * 1024 + 64 * 1024;
/** Room above the backlogs for everything else the stage costs: the loud chats and writes themselves. */
const MEMORY_ROOM_BYTES = 100 * 1e6;

export default {
  name: 'slow-readers',
  summary: 'a hundred connections hold the streams of loud accounts open and never read from them',
  minutes: (o) => (2 * o.seconds + 60) / 60,
  key: (entry) => {
    const n = entry.numbers;
    return `hub cut ${n.cut} of ${n.slow} slow streams; RSS ${n.rssBaselineMB} → ${n.rssMaxMB} MB (most); growth in the last half ${n.growthMBPerMinute} MB a minute`;
  },
  async run(world, o) {
    await world.start();
    const loud = Math.min(LOUD_ACCOUNTS, o.runners, world.accounts.length);
    const loudIndices = [...Array(loud).keys()];
    const otherIndices = [...Array(Math.min(o.runners, world.accounts.length)).keys()].slice(loud);
    await world.addRunners([...loudIndices, ...otherIndices]);
    // The loud pages' own requests are kept apart: the others' are compared with the baseline.
    const loudRecorder = new Recorder();
    const loudPages = (await world.addPages(loudIndices, { trackRuns: true, recorder: loudRecorder })).filter((p) => p.board);
    const pageCount = Math.max(0, Math.min(o.pages, world.accounts.length - loud));
    const others = (await world.addPages([...Array(pageCount).keys()].map((i) => i + loud))).filter((p) => p.board);
    world.log(`  ${loudPages.length} loud accounts, ${others.length} other pages`);

    const baselineMeter = world.meter('baseline');
    let activity = world.activity(others, { rate: o.rate });
    await sleep(o.seconds * 1000);
    await world.stopActivity(activity);
    const baseline = baselineMeter.finish();

    // The slow streams, spread over the loud accounts.
    const perAccount = Math.min(11, Math.ceil(SLOW_STREAMS / Math.max(1, loud)));
    const slow = [];
    for (let n = 0; n < SLOW_STREAMS && loud > 0; n++) {
      const i = loudIndices[n % loud];
      if (slow.filter((s) => s.i === i).length >= perAccount) continue;
      slow.push({ i, stream: new RawStream({ port: world.hub.port, cookie: `board_session=${world.accounts[i].session}`, address: addressOf(i, 'page'), read: false }) });
    }
    world.onEnd(() => slow.forEach((s) => s.stream.close()));
    await Promise.all(slow.map((s) => s.stream.open()));
    world.log(`  ${slow.length} slow streams open; the loud accounts chat and write`);
    loudRecorder.reset();
    const meter = world.meter('slow readers');
    activity = world.activity(others, { rate: o.rate });
    const chats = new ChatLoop(loudPages, { pauseMs: 0, waitMs: o.runMs + 60_000 });
    chats.start();
    const writer = new DataWriter(loudPages, { everyMs: WRITE_EVERY_MS / 2, padBytes: WRITE_BYTES });
    writer.start();
    await sleep(o.seconds * 1000);
    await writer.stop();
    await chats.stop();
    await world.stopActivity(activity);
    const stage = meter.finish({ loud: loudRecorder.summary() });
    const hubStreamsAtEnd = world.hub.loadReport()?.streams ?? null;
    const cut = (await Promise.all(slow.map((s) => s.stream.drain()))).filter(Boolean).length;
    const loudWrites = [...writer.state.values()].reduce((sum, st) => sum + st.acked, 0);

    // The hub's memory over the stage, from its observer: the most, and the growth in its last half.
    const lines = world.hub.observed(0).lines.filter((l) => l.at >= Date.now() - stage.seconds * 1000);
    const half = lines.slice(Math.floor(lines.length / 2));
    const line = fitLine(half.map((l) => [l.at / 60_000, l.rss]));
    const growthMBPerMinute = line ? Math.round((line.slope / 1e6) * 10) / 10 : null;
    const rssBaseline = baseline.memory?.rssEnd ?? null;
    const rssMax = stage.memory?.rssMax ?? null;
    const held = rssBaseline !== null && rssMax !== null ? rssMax - rssBaseline : null;
    const bound = slow.length * STREAM_BACKLOG_BYTES + MEMORY_ROOM_BYTES;
    const compared = againstBaseline(baseline.requests, stage.requests, { factor: BASELINE_FACTOR, floorMs: BASELINE_FLOOR_MS, minCount: 10, kinds: /^page\./ });
    const othersWorse = compared.filter((c) => !c.ok);
    const verdicts = [
      verdict(
        `the hub holds at most its backlog per slow stream (${STREAM_BACKLOG_BYTES} bytes) and ${MEMORY_ROOM_BYTES / 1e6} MB more: its memory stops growing, or it cuts the streams`,
        held !== null && held <= bound,
        { heldMB: held === null ? null : Math.round(held / 1e6), cut, of: slow.length, growthMBPerMinute },
        { MB: Math.round(bound / 1e6) },
      ),
      verdict(
        `the other pages' 99th of 100 per kind of request stays within ${BASELINE_FACTOR} times the baseline's or ${BASELINE_FLOOR_MS} ms above it`,
        compared.length > 0 && othersWorse.length === 0,
        { worse: othersWorse, compared: compared.length },
        { factor: BASELINE_FACTOR, floorMs: BASELINE_FLOOR_MS },
      ),
    ];
    return {
      verdicts,
      notes: [],
      stages: [baseline, stage],
      numbers: {
        slow: slow.length,
        cut,
        loudWrites,
        loudEventMB: Math.round((loudWrites * WRITE_BYTES) / 1e6),
        hubStreams: hubStreamsAtEnd,
        rssBaselineMB: rssBaseline === null ? null : Math.round(rssBaseline / 1e6),
        rssMaxMB: rssMax === null ? null : Math.round(rssMax / 1e6),
        growthMBPerMinute,
        rss: lines.map((l) => [l.at, l.rss]),
      },
    };
  },
};
