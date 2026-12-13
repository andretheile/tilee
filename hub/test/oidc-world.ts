// A hub with mail set up and the stand-in provider (oidc-stand-in.ts) as its provider `example`, for
// the tests of accounts without a password: browsers that keep their cookies and follow the
// provider's redirect back to the callback by hand.

import { createMailWorld, type Browser, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import { OidcStandIn } from './oidc-stand-in.ts';

export interface OidcWorld {
  world: MailWorld;
  standIn: OidcStandIn;
}

export interface Answer {
  status: number;
  location: string | null;
  cookies: string[];
}

/**
 * A hub whose OIDC_FILE names the stand-in as `example` (Example ID), with `mailProven` as given, and
 * further stand-ins as `others` ask. The stand-ins' clocks follow the hub's.
 */
export async function createOidcWorld(options: { mailProven?: boolean; others?: number; world?: MailWorldOptions } = {}): Promise<OidcWorld & { others: OidcStandIn[]; close(): Promise<void> }> {
  const standIn = await OidcStandIn.start();
  const others: OidcStandIn[] = [];
  for (let i = 0; i < (options.others ?? 0); i++) others.push(await OidcStandIn.start());
  const providers = [{ ...standIn.provider(), mailProven: options.mailProven ?? false }, ...others.map((other, i) => other.provider(`other${i + 1}`, `Other ID ${i + 1}`))];
  const world = await createMailWorld({
    ...options.world,
    config: { oidc: { providers }, ...options.world?.config },
    hub: { oidcLimits: { requestMs: 500 }, ...options.world?.hub } as never,
  });
  for (const each of [standIn, ...others]) each.now = () => world.clock.now;
  return {
    world,
    standIn,
    others,
    async close() {
      await world.close();
      for (const each of [standIn, ...others]) await each.close();
    },
  };
}

/** The browser at the callback, as the provider's redirect sends it there. */
export async function callback(browser: Browser, pathAndQuery: string): Promise<Answer> {
  const res = await browser.request('GET', pathAndQuery);
  await res.body?.cancel();
  return { status: res.status, location: res.headers.get('location'), cookies: res.headers.getSetCookie() };
}

/** Signs in through `standIn` (as `provider`) in `browser`, with `body` at the start; the callback's answer. */
export async function signInWith(standIn: OidcStandIn, browser: Browser, subject: string, body: Record<string, unknown> = { purpose: 'signin' }, provider = 'example'): Promise<Answer> {
  standIn.subject = subject;
  const started = await browser.api('POST', `/api/signin/oidc/${provider}`, body);
  if (started.status !== 200) throw new Error(`the start answered ${started.status} ${JSON.stringify(started.body)}`);
  return callback(browser, await standIn.visit(started.body.url));
}

/** The ID tokens of the stand-in carry these address claims from now on. */
export function sayAddress(standIn: OidcStandIn, claims: Record<string, unknown>): void {
  standIn.claims = (given) => ({ ...given, ...claims });
}

export const failed = (code: string) => ({ status: 302, location: `/?signin=${code}` });
export const where = (answer: Answer) => ({ status: answer.status, location: answer.location });
export const PENDING_COOKIE = 'board_oidc_pending';
