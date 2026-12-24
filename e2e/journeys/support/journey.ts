// What a journey's test is given: a Tilee, and people who come to it. README.md, "Writing a journey".

import { chromium, expect, test as base, type BrowserContextOptions } from '@playwright/test';
import { Person, Visitor } from './person.ts';
import { Tilee, trustedKey, type Setup } from './tilee.ts';

/** Where a person comes to, and the handle they choose there: one of their own, when left out. */
type Arrival = BrowserContextOptions & { at?: Tilee; handle?: string };

interface Journey {
  /** A new person, from the invitation to their own board with their AI connected. */
  arrives(name: string, options?: Arrival): Promise<Person>;
  /** A new person who has only opened their invitation. */
  invited(name: string, options?: Arrival): Promise<Person>;
  /** A person already here, on one more device, signed in there with `as` (their handle, when left out). */
  alsoOn(person: Person, options?: BrowserContextOptions & { as?: string }): Promise<Person>;
  /** Somebody without an account. */
  stranger(options?: BrowserContextOptions): Promise<Visitor>;
  /**
   * Another Tilee, for this test alone: for a second server, or for one the test stops, breaks or sets
   * up differently.
   */
  anotherTilee(name: string, setup?: Setup): Promise<Tilee>;
}

let people = 0;

export const test = base.extend<{ journey: Journey; tilee: Tilee }, { shared: () => Promise<Tilee> }>({
  browser: [
    async ({ launchOptions, headless, channel }, use) => {
      // The run's certificate authority stands for the public ones, so nothing here ignores certificates.
      const browser = await chromium.launch({ ...launchOptions, headless, channel, args: [`--ignore-certificate-errors-spki-list=${await trustedKey()}`] });
      await use(browser);
      await browser.close();
    },
    { scope: 'worker' },
  ],

  /** One Tilee for all tests of a worker that need no server of their own, set up for the first of them. */
  shared: [
    async ({}, use, worker) => {
      let tilee: Promise<Tilee> | undefined;
      await use(() => (tilee ??= Tilee.setUp(`home${worker.workerIndex}`)));
      await (await tilee)?.close();
    },
    { scope: 'worker', timeout: 5 * 60_000 },
  ],

  /** The Tilee that this test shares with others: leave it running and as it was set up. */
  tilee: async ({ shared }, use) => use(await shared()),

  journey: async ({ browser, shared }, use, test) => {
    const visitors: Visitor[] = [];
    const tilees = new Set<Tilee>();
    const own: Tilee[] = [];
    const come = <V extends Visitor>(visitor: V): V => {
      visitors.push(visitor);
      return visitor;
    };
    const journey: Journey = {
      async arrives(name, options) {
        const person = await journey.invited(name, options);
        await person.arrive();
        return person;
      },
      async invited(name, { at, handle, ...options } = {}) {
        const tilee = at ?? (await shared());
        tilees.add(tilee);
        people += 1;
        return come(await Person.invited(browser, tilee, name, handle ?? `${name.toLowerCase()}${people}`, options));
      },
      async alsoOn(person, { as, ...options } = {}) {
        return come(await person.onAnotherDevice(options, as));
      },
      async stranger(options) {
        return come(await Visitor.stranger(browser, options));
      },
      async anotherTilee(name, setup) {
        const another = await Tilee.setUp(`${name}${test.workerIndex}`, setup);
        tilees.add(another);
        own.push(another);
        return another;
      },
    };
    await use(journey);

    if (test.status !== test.expectedStatus) {
      for (const visitor of visitors) console.log(await visitor.sees());
      for (const each of tilees) {
        for (const [part, log] of Object.entries(await each.logs())) {
          const name = `${each.name}, ${part}`;
          console.log(`\n--- ${name}, the end of its log ---\n${log.split('\n').slice(-200).join('\n')}`);
          await test.attach(name, { body: log || '(nothing)', contentType: 'text/plain' });
        }
      }
    }
    const brokenOff = visitors.flatMap((visitor) => visitor.brokenOff);
    if (brokenOff.length > 0) console.log(`${test.title}: this computer got a new network address, and the browser broke off ${brokenOff.join(', ')} (e2e/journeys/README.md, "Running them")`);
    for (const visitor of visitors) await visitor.leave();
    for (const another of own) await another.close();
    expect(visitors.flatMap((visitor) => visitor.problems), 'what went wrong in the pages unseen').toEqual([]);
  },
});

export { expect };
