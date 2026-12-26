// `rush`: a server that is open to anybody is named where many read it. First with the limits that it has when nobody
// set any, to see whom they let in and what the others are told. Then with those limits raised: strangers come at a
// growing pace, each looks at the front page, some try its tiles or the gallery, and one of twenty makes an account
// and takes a first tile. At last more people than there is room for press "Create my board" at the same moment.
//
// How fast people come from such a place: a page that stood at the top of Hacker News counted 55,000 to 75,000
// visits in some days (https://ounapuu.ee/posts/2022/02/09/hn-stats-analytics/), so its best hour brought a few a
// second at the most. The first pace is that; the others show how far it is from there to where the hub gives way.

import { spread } from '../../load/stats.mjs';
import { Stranger, openDoor } from '../strangers.mjs';
import { failuresBy, total, verdict } from '../verdicts.mjs';
import { sleep } from '../world.mjs';
import { WAIT_P99_MS } from './bounds.mjs';

/** Strangers a second, one pace after the other, and how long each lasts at the most. */
const PACES = [5, 20, 80, 160];
const PACE_S = 15;
/** Up to this pace nothing may fail and nobody may wait. */
const MUST_HOLD = 80;
/** Of so many, one makes an account; one of two tries the tiles and one of four opens the gallery. */
const NEWCOMER = 20;
/** Who asks for an account on the server without limits of its operator's, and who comes when it is nearly full. */
const FIRST = 40;
const [ROOM, TOO_MANY] = [100, 50];
/** A person looks into their mailbox by then. */
const MAIL_MS = 5000;
/** How long a stage is given to end what began in it. */
const REST_MS = 60_000;

/** What became of each of `people`, counted by the refusal's status and code; the refusals that came without a time are in `silent`. */
async function outcomes(people, attempt) {
  const all = { in: 0, refused: {}, silent: 0 };
  await Promise.all(
    people.map(async (person) => {
      try {
        await attempt(person);
        all.in += 1;
      } catch (error) {
        const key = `${error.status ?? 0} ${error.code ?? error.message}`;
        all.refused[key] = (all.refused[key] ?? 0) + 1;
        if (error.retryAfterS === null || error.retryAfterS === undefined) all.silent += 1;
      }
    }),
  );
  return all;
}

export default {
  name: 'rush',
  summary: 'strangers come to an open server, faster and faster; some make accounts, at last more at once than there is room for',
  minutes: (o) => (PACES.length * Math.min(PACE_S, o.seconds) + 45) / 60,
  key: (entry) => {
    const n = entry.numbers;
    const paces = n.paces.map((p) => `${p.pace}/s: wait 99th ${p.waitP99} ms, front page 99th ${p.frontPageP99} ms, ${p.cores} cores, ${p.failed} failed`);
    return `with the limits nobody set ${n.unset.in} of ${n.unset.asked} get a code (${Object.keys(n.unset.refused).join(', ')}); ${paces.join('; ')}; ${n.accounts} accounts made; ${n.atOnce.in} of ${n.atOnce.pressed} at once into ${n.atOnce.room} places in ${n.atOnce.seconds} s`;
  },
  async run(world, o) {
    const door = await openDoor(world.dir);
    world.onEnd(() => door.relay.close());
    const people = world.accounts.length;
    let number = 0;
    const stranger = () => {
      const one = new Stranger({ origin: world.hub.origin, tiles: `http://127.0.0.1:${world.hub.ports.tiles}`, door, recorder: world.recorder, number: number++ });
      world.onEnd(async () => one.leave());
      return one;
    };
    const many = (count) => Array.from({ length: count }, stranger);
    const stages = [];

    await world.start({ env: { ...door.env, MAX_ACCOUNTS: String(people + 1000) } });
    const unset = await outcomes(many(FIRST), (one) => one.askForCode());

    const [seconds, notes] = [Math.min(PACE_S, o.seconds), []];
    const planned = PACES.reduce((sum, pace) => sum + Math.floor((pace * seconds) / NEWCOMER) + 1, 0);
    await world.restart({ ...door.env, MAIL_PER_HOUR: '100000', MAX_SIGNUPS_PER_DAY: '1000', MAX_ACCOUNTS: String(people + 2000), MAX_PEOPLE: String(people + planned + ROOM) });
    const starters = (await (await fetch(`${world.hub.origin}/api/visitors/gallery?lang=en`)).json()).entries.map(({ id }) => id).filter((id) => id.startsWith('st_'));

    const paces = [];
    let accounts = 0;
    for (const pace of PACES) {
      const meter = world.meter(`${pace} a second`);
      const visits = [];
      const began = performance.now();
      for (let i = 0; i < pace * seconds; i++) {
        // Not in step: people come by chance, on average at this pace.
        const wait = began + ((i + Math.random()) * 1000) / pace - performance.now();
        if (wait > 0) await sleep(wait);
        const one = stranger();
        visits.push(
          (async () => {
            await one.arrive();
            if (i % 2 === 0) await one.tryTiles();
            if (i % 4 === 0) await one.browse(starters);
            if (i % NEWCOMER !== 0) return;
            await one.askForCode();
            await one.typeCode();
            await one.makeAccount();
            accounts += 1;
            await one.firstBoard();
          })().catch(() => {}),
        );
      }
      await Promise.race([Promise.all(visits), sleep(REST_MS)]);
      const stage = await meter.finish();
      stages.push(stage);
      const { requests } = stage;
      const failures = failuresBy(requests);
      paces.push({ pace, waitP99: stage.wait?.p99 ?? null, frontPageP99: requests['stranger.front-page']?.p99 ?? null, mailP99: requests['newcomer.mail']?.p99 ?? null, cores: stage.cpu, memoryMB: Math.round((stage.memory?.rssMax ?? 0) / 1e6), failed: total(failures), failures });
      if ((stage.benchmarkLoop.p99 ?? 0) > WAIT_P99_MS) notes.push(`at ${pace} a second the benchmark's own loop was ${stage.benchmarkLoop.p99} ms late (99th): the times of requests are partly its own`);
    }

    const { accountsLeft: room } = await (await fetch(`${world.hub.origin}/api/signin/options`)).json();
    const crowd = many(room + TOO_MANY);
    const meter = world.meter('at once');
    const ready = await outcomes(crowd, async (one) => {
      await one.askForCode();
      await one.typeCode();
    });
    const pressed = performance.now();
    const took = [];
    let again = 0;
    const last = await outcomes(crowd, async (one) => {
      again += await one.makeAccount();
      took.push(performance.now() - pressed);
    });
    stages.push(await meter.finish());
    const atOnce = { pressed: crowd.length, room, ready: ready.in, ...last, again, medianMs: spread(took).median, seconds: Math.round(Math.max(0, ...took) / 100) / 10 };

    const held = paces.filter(({ pace }) => pace <= MUST_HOLD);
    const worst = (of) => Math.max(...held.map((pace) => pace[of] ?? Infinity));
    const verdicts = [
      verdict('with the limits that nobody set, everyone who is turned away is told when to come back', unset.silent === 0, unset, { silent: 0 }),
      verdict(`1 of 100 questions that need nothing waits under ${WAIT_P99_MS} ms while up to ${MUST_HOLD} strangers a second come`, worst('waitP99') < WAIT_P99_MS, { p99: worst('waitP99') }, { ms: WAIT_P99_MS }),
      verdict('until then nothing of what they ask for fails', held.every(({ failed }) => failed === 0), held.map(({ pace, failures }) => ({ pace, failures })), { failed: 0 }),
      verdict(`99 of 100 have their code by mail within ${MAIL_MS / 1000} s`, worst('mailP99') < MAIL_MS, { p99: worst('mailP99') }, { ms: MAIL_MS }),
      verdict('when more press at once than there is room for, exactly as many get in, and the others are told that it is full', last.in === room && last.refused['409 accounts_full'] === TOO_MANY, atOnce, { in: room, full: TOO_MANY }),
    ];
    return { verdicts, notes, stages, numbers: { unset: { asked: FIRST, ...unset }, paces, accounts, atOnce } };
  },
};
