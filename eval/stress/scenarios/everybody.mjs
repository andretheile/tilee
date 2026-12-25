// `everybody`: a server where most are away and all share. Every workspace sleeps, and the hub looks after them
// at each of its rounds; a thousand tiles are shared with everybody here; and two thousand pages are open. A
// hundred people open their board, and one of the shared tiles is saved again and again, which every open page
// is told of.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addressOf, eachLimited } from '../../load/seed.mjs';
import { spread } from '../../load/stats.mjs';
import { RawStream } from '../raw-stream.mjs';
import { verdict } from '../verdicts.mjs';
import { sleep } from '../world.mjs';
import { WAIT_P99_MS } from './bounds.mjs';

/** So many of them the stand-in provisioner names as its own: what it says at once may have 256 KB (INVENTORY in crates/workspaces/src/socket.rs). */
const ON_THIS_MACHINE = 1000;
/** So many tiles are shared with everybody, one of an account, as far as there are accounts. */
const SHARED = 1000;
/** So many pages are open, of as many accounts as there are, and at most ten of each (a person may have 12, STREAMS in crates/boards/src/routes.rs). */
const ONLINE = 2000;
const PAGES_EACH = 10;
/** After its start the hub looks at every account once; this long after it that is over. */
const SETTLED_MS = 30_000;
const OPENINGS = 100;
const SAVES = 50;
/** Within a tenth of a second something counts as at once. */
const AT_ONCE_MS = 100;

/** Every workspace sleeps, as the hub stores it. */
function putToSleep(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
  db.prepare("INSERT OR REPLACE INTO workspace_sleep (user_id, state, since) SELECT id, 'asleep', ? FROM users").run(new Date().toISOString());
  db.close();
}

/** A request of a person's page, with the seeded session; the milliseconds until its whole answer was there. */
async function ask(world, i, method, route, body) {
  const started = performance.now();
  const answer = await fetch(`${world.hub.origin}${route}`, {
    method,
    headers: { cookie: `board_session=${world.accounts[i].session}`, origin: world.hub.origin, 'x-forwarded-for': addressOf(i, 'page'), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${method} ${route}: ${answer.status} ${text.slice(0, 200)}`);
  return { ms: performance.now() - started, json: text ? JSON.parse(text) : null };
}

export default {
  name: 'everybody',
  summary: 'every workspace asleep, 1,000 tiles shared with everybody and 2,000 open pages: a hundred boards opened, one shared tile saved again and again',
  minutes: (o) => (o.seconds + 90) / 60,
  key: ({ numbers: n }) =>
    `${n.asleep} workspaces asleep take ${n.restCpu} of a core, wait 99th ${n.restWait} ms; with ${n.shared} tiles shared with everybody a board opens in ${n.board.median} ms (99th ${n.board.p99}) and the list of them in ${n.list.median} ms (99th ${n.list.p99}); with ${n.online} pages open one is saved in ${n.save.median} ms (99th ${n.save.p99})`,
  async run(world, o) {
    await world.start({ prepare: putToSleep });
    const count = world.accounts.length;
    const handles = new Map(world.accounts.slice(0, ON_THIS_MACHINE).map(({ handle }) => [handle, null]));
    await world.provisioner(handles, { asleep: true });

    await sleep(SETTLED_MS);
    const resting = world.meter('asleep');
    await sleep(o.seconds * 1000);
    const atRest = await resting.finish();

    const sharers = [...Array(Math.min(SHARED, count)).keys()];
    await eachLimited(sharers, 8, (i) => ask(world, i, 'PUT', `/api/shares/${world.accounts[i].tiles[1]}`, { lists: [], instance: 'view' }));
    const pages = Math.min(ONLINE, count * PAGES_EACH);
    const streams = Array.from({ length: pages }, (_, n) => {
      const i = n % count;
      return new RawStream({ port: world.hub.port, cookie: `board_session=${world.accounts[i].session}`, address: addressOf(i, 'page') });
    });
    world.onEnd(() => streams.forEach((stream) => stream.close()));
    await eachLimited(streams, 50, (stream) => stream.open());
    const online = streams.filter((stream) => stream.status === 200).length;
    world.log(`  ${sharers.length} tiles shared with everybody, ${online} of ${pages} pages open`);
    await sleep(2000);

    const using = world.meter('boards and saves');
    const [boards, lists, saves] = [[], [], []];
    let offered = count;
    for (let n = 0; n < OPENINGS; n += 1) {
      boards.push((await ask(world, n % count, 'GET', '/api/board')).ms);
      const list = await ask(world, n % count, 'GET', '/api/shared');
      lists.push(list.ms);
      offered = Math.min(offered, list.json.widgets.length);
    }
    for (let n = 0; n < SAVES; n += 1) {
      saves.push((await ask(world, 0, 'PUT', `/api/data/${world.accounts[0].tiles[1]}`, { items: [], saved: n })).ms);
      await sleep(100);
    }
    const used = await using.finish();

    const [board, list, save] = [boards, lists, saves].map(spread);
    const restWait = atRest.wait?.p99 ?? null;
    const quick = (what, times) => verdict(`${what} is there within ${AT_ONCE_MS} ms, 99 of 100 times`, times.p99 <= AT_ONCE_MS, times, { ms: AT_ONCE_MS });
    return {
      verdicts: [
        verdict(`1 of 100 questions that need nothing waits under ${WAIT_P99_MS} ms while every workspace sleeps`, restWait !== null && restWait < WAIT_P99_MS, { p99: restWait, cpu: atRest.cpu }, { ms: WAIT_P99_MS }),
        verdict('everybody is offered every tile that others share with everybody', offered >= sharers.length - 1, { offered }, { offered: sharers.length - 1 }),
        verdict('every page asked for is open', online === pages, { online }, { online: pages }),
        quick('a board', board),
        quick('the list of shared tiles', list),
        quick('the answer to a save that every page is told of', save),
      ],
      stages: [atRest, used],
      numbers: { asleep: count, restCpu: atRest.cpu, restWait, shared: sharers.length, online, board, list, save },
    };
  },
};
