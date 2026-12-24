// `streams`: many pages only hold their event stream open, five per account (a person has at most
// 12 at once, MAX_STREAMS_PER_USER in hub/src/session-streams.ts; the 13th closes the oldest). First
// the streams at rest; then a fan-out: one tile, shared through lists with every account, gets one
// write to its data, and every stream of an account it is shared with is to hear of it (the
// `shared-data` event, hub/src/shares.ts; the owner's own streams get `data`).
//
// Each stream holds a socket in the hub and one in the benchmark: the process's limit of open files
// is checked first, and a limit too low for the number asked is said plainly before anything starts.

import { randomUUID } from 'node:crypto';
import { addressOf, eachLimited } from '../../load/seed.mjs';
import { spread } from '../../load/stats.mjs';
import { verdict } from '../verdicts.mjs';
import { LOOP_P99_MS } from './bounds.mjs';
import { RawStream, canOpen } from '../raw-stream.mjs';
import { sleep, until } from '../world.mjs';

/** Five streams per account: a person with a phone, a laptop and three tabs, inside the hub's 12. */
const STREAMS_PER_ACCOUNT = 5;
/**
 * Every stream is to hear of the write within 2 seconds: a change another person makes shows on a
 * board as at once when it comes within the time the page itself takes to load a tile's data.
 */
const FANOUT_MS = 2000;
/** Open files a process needs beside the streams (the hub keeps up to 256 accounts' databases open, store.ts). */
const OTHER_FILES = 1024;
/** How often the hub's heap is read after a collection, for the memory per stream. */
const GC_SECONDS = 5;
/** A list holds at most 50 people and an account has at most 20 lists (LIST_MAX_MEMBERS, LISTS_PER_USER in hub/src/sharing.ts). */
const LIST_MAX_MEMBERS = 50;
const LISTS_PER_USER = 20;

/** A request of the owner's page, with the seeded session. */
async function ownerCall(world, method, route, body) {
  const account = world.accounts[0];
  const res = await fetch(`${world.hub.origin}${route}`, {
    method,
    headers: { cookie: `board_session=${account.session}`, origin: world.hub.origin, 'x-forwarded-for': addressOf(0, 'page'), accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route.replace(/person\d+/g, '<handle>')}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

export default {
  name: 'streams',
  summary: 'five event streams per account held open at rest, then one write to a tile shared with everyone, heard on every stream',
  minutes: (o) => (o.seconds + 90) / 60,
  key: (entry) => {
    const n = entry.numbers;
    return `${n.open} streams open; ${n.bytesPerStream ?? '–'} bytes of heap per stream (resident ${n.rssPerStream ?? '–'}); loop 99th at rest ${n.loopAtRest} ms; fan-out to ${n.fanout.heard}/${n.fanout.of} in ${n.fanout.spread.max ?? '–'} ms at the last`;
  },
  async run(world, o) {
    const accounts = world.accounts.length;
    const count = accounts * STREAMS_PER_ACCOUNT;
    const needed = count + OTHER_FILES;
    const got = await canOpen(needed);
    if (got < needed) {
      throw new Error(`this machine lets a process open ${got} files and sockets, and ${count} streams need about ${needed} in the hub and as many in the benchmark: raise the limit (ulimit -n, and on macOS kern.maxfilesperproc) or ask for fewer accounts`);
    }
    // The heap after a collection every 5 seconds, for the memory a stream costs.
    await world.start({ exposeGc: true, gcSeconds: GC_SECONDS });
    const notes = [`a person may hold 12 streams at once (MAX_STREAMS_PER_USER); this scenario holds ${STREAMS_PER_ACCOUNT} per account`];

    // The tile of account 0, shared through lists that hold every other account, as far as lists go.
    const owner = world.accounts[0];
    const tile = owner.tiles[0];
    const existing = (await ownerCall(world, 'GET', '/api/lists'))?.owned ?? [];
    const already = new Set(existing.flatMap((l) => l.members.map((m) => m.handle)));
    const others = world.accounts.slice(1).map((a) => a.handle).filter((h) => !already.has(h));
    const room = LIST_MAX_MEMBERS * LISTS_PER_USER;
    if (others.length + already.size > room) notes.push(`lists reach at most ${room} people (${LISTS_PER_USER} lists of ${LIST_MAX_MEMBERS}): ${others.length + already.size - room} accounts are left out of the fan-out`);
    const lists = [];
    for (const list of existing) lists.push({ id: list.id, left: LIST_MAX_MEMBERS - list.members.length });
    while (lists.length < LISTS_PER_USER && lists.reduce((sum, l) => sum + l.left, 0) < others.length) {
      const made = await ownerCall(world, 'POST', '/api/lists', { name: `Everyone ${lists.length}` });
      lists.push({ id: made.id, left: LIST_MAX_MEMBERS });
    }
    const audience = new Set();
    let next = 0;
    for (const list of lists) {
      const batch = [];
      while (list.left > 0 && next < others.length) {
        batch.push(others[next++]);
        list.left -= 1;
      }
      await eachLimited(batch, 8, (handle) => ownerCall(world, 'PUT', `/api/lists/${encodeURIComponent(list.id)}/members/${handle}`));
      for (const handle of batch) audience.add(handle);
    }
    // The seeded neighbour is in the first list already.
    for (const list of existing) for (const member of list.members) audience.add(member.handle);
    await ownerCall(world, 'PUT', `/api/shares/${tile}`, { lists: lists.map((l) => ({ id: l.id, access: 'view' })), instance: false });
    world.log(`  the tile is shared with ${audience.size} accounts through ${lists.length} lists`);

    // The hub's memory before the streams: its observer's last line.
    const collected = () => world.hub.observed(0).lines.filter((l) => l.heapAfterGc !== undefined);
    // After the start has settled: its third collection.
    await until(() => collected().length >= 3, GC_SECONDS * 5000, 200);
    const rssBefore = world.hub.observed(0).lines.at(-1)?.rss ?? null;
    const heapBefore = collected().at(-1)?.heapAfterGc ?? null;
    // The streams, 50 being opened at once.
    const before = world.meter('opening');
    const streams = [];
    for (let i = 0; i < accounts; i++) {
      const account = world.accounts[i];
      for (let n = 0; n < STREAMS_PER_ACCOUNT; n++) streams.push({ handle: account.handle, stream: new RawStream({ port: world.hub.port, cookie: `board_session=${account.session}`, address: addressOf(i, 'page') }) });
    }
    world.onEnd(() => streams.forEach((s) => s.stream.close()));
    const opening = performance.now();
    const statuses = {};
    await eachLimited(streams, 50, async ({ stream }) => {
      const status = await stream.open();
      statuses[status] = (statuses[status] ?? 0) + 1;
    });
    const openingS = Math.round((performance.now() - opening) / 100) / 10;
    const opened = before.finish({ statuses, seconds: openingS });
    const open = streams.filter((s) => s.stream.status === 200 && !s.stream.ended).length;
    world.log(`  ${open} of ${streams.length} streams open in ${openingS} s`);

    // At rest.
    await sleep(2000);
    const rest = world.meter('at rest');
    await sleep(o.seconds * 1000);
    const atRest = rest.finish();
    const rssAfter = atRest.memory?.rssEnd ?? null;
    const heapAfter = collected().at(-1)?.heapAfterGc ?? null;
    // The heap after a collection is the stream's own objects; the resident size also holds the
    // sockets' buffers, and macOS compresses memory a process does not touch, so it can even shrink.
    const bytesPerStream = heapBefore !== null && heapAfter !== null && open > 0 ? Math.round((heapAfter - heapBefore) / open) : null;
    const rssPerStream = rssBefore !== null && rssAfter !== null && open > 0 ? Math.round((rssAfter - rssBefore) / open) : null;

    // The fan-out: one write, heard on every stream of an account in the audience (and the owner's).
    const marker = `fanout-${randomUUID()}`;
    const listening = streams.filter((s) => s.stream.status === 200 && !s.stream.ended && (s.handle === owner.handle || audience.has(s.handle)));
    for (const s of listening) s.stream.watch(marker);
    const fan = world.meter('fan-out');
    const sent = performance.now();
    await ownerCall(world, 'PUT', `/api/data/${tile}`, { items: [], note: marker });
    await until(() => listening.every((s) => s.stream.seen.has(marker)), FANOUT_MS * 5, 20);
    const fanned = fan.finish();
    const times = listening.filter((s) => s.stream.seen.has(marker)).map((s) => s.stream.seen.get(marker) - sent);
    const heardInTime = times.filter((t) => t <= FANOUT_MS).length;
    const fanout = { of: listening.length, heard: times.length, inTime: heardInTime, spread: spread(times) };
    world.log(`  fan-out: ${times.length} of ${listening.length} heard of it, the last after ${fanout.spread.max} ms`);
    const loopAtRest = atRest.loop?.p99 ?? null;
    const verdicts = [
      verdict(`every stream asked for is open`, open === count, { open, of: count, statuses }, { open: count }),
      verdict(`every stream that should hear of the write did within ${FANOUT_MS} ms`, listening.length > 0 && heardInTime === listening.length, fanout, { ms: FANOUT_MS }),
      verdict(`the main loop's 99th of 100 stays under ${LOOP_P99_MS} ms with the streams at rest`, loopAtRest !== null && loopAtRest < LOOP_P99_MS, { p99: loopAtRest, fanOutP99: fanned.loop?.p99 ?? null }, { ms: LOOP_P99_MS }),
    ];
    return { verdicts, notes, stages: [opened, atRest, fanned], numbers: { asked: count, open, openingS, bytesPerStream, rssPerStream, loopAtRest, hubStreams: atRest.hubReport?.streams ?? null, fanout } };
  },
};
