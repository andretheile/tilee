// Two servers of Tilee that know nothing of each other: Andi and Ben on tilee.test, Mira and Noah on
// mira.test. Andi shares tiles of his with somebody there, as his page does it, and they take them.

import { publish, startServers, type Servers } from './servers-world.ts';
import type { BoardResponse, GivenAway, OtherServersResponse, ShareProposal, TakenIn } from './types.ts';
import { waitFor } from './wait.ts';
import type { Answer, World, WorldOptions } from './world.ts';

export const BUDGET = {
  manifest: { version: 1, title: 'Budget', de: { title: 'Haushalt' }, description: 'What is left this month', size: { w: 4, h: 3 }, refresh: { command: './secret.mjs', every: '15m' } },
  html: '<!doctype html><p>budget v1</p>',
};
export const PLANS = { manifest: { version: 1, title: 'Plans', size: { w: 4, h: 3 } }, html: '<!doctype html><p>plans</p>' };

/** Andi's tiles as another server names them, which stands at `tilee.test`. */
export class TwoServers {
  readonly servers: Servers;
  readonly tilee: World;
  readonly mira: World;

  private constructor(servers: Servers, tilee: World, mira: World) {
    [this.servers, this.tilee, this.mira] = [servers, tilee, mira];
  }

  /** Andi has the two tiles on his board. More servers can stand at the names in `more`. */
  static async start({ more = [], password, ...options }: WorldOptions & { more?: string[]; password?: string } = {}): Promise<TwoServers> {
    const servers = await startServers(['tilee', 'mira', ...more]);
    const two = new TwoServers(servers, await servers.hub('tilee', options), await servers.hub('mira', options));
    for (const [world, handle, name] of [[two.tilee, 'andi', 'Andi'], [two.tilee, 'ben', 'Ben'], [two.mira, 'mira', 'Mira'], [two.mira, 'noah', 'Noah']] as const) await world.addUser(handle, name, { password });
    await publish(two.tilee, 'andi', { budget: BUDGET, plans: PLANS });
    await two.tilee.api('PUT', '/api/data/budget', { as: 'andi', body: { left: 240 } });
    return two;
  }

  close(): Promise<void> {
    return this.servers.close();
  }

  /** Somebody of Mira's server, as the people of another one write them. */
  at(handle: string, server = 'mira'): string {
    return `${handle}@${this.servers.name(server)}`;
  }

  /** A tile of Andi's on a board of Mira's server. */
  ref(tile = 'budget'): string {
    return `@${this.at('andi', 'tilee')}/${tile}`;
  }

  /** Andi is shown what he would share, with a code to confirm it. */
  propose(body: { widget?: string; person?: string } = {}, as = 'andi'): Promise<Answer<ShareProposal & { error?: { code: string } }>> {
    return this.tilee.api('POST', '/api/other-servers/given', { as, body: { widget: 'budget', person: this.at('mira'), ...body } });
  }

  confirm(code: string, as = 'andi'): Promise<Answer<GivenAway & { error?: { code: string } }>> {
    return this.tilee.api('POST', '/api/other-servers/given/confirm', { as, body: { code } });
  }

  /** Both steps, and the offer has arrived there. */
  async offer(tile = 'budget', to = 'mira'): Promise<TakenIn> {
    const proposed = await this.propose({ widget: tile, person: this.at(to) });
    const confirmed = await this.confirm(proposed.body.code);
    if (confirmed.status !== 201) throw new Error(confirmed.text);
    return waitFor(async () => (await this.received(to)).find(({ ref, state }) => ref === this.ref(tile) && state === 'offered'));
  }

  accept({ server, share }: TakenIn, as = 'mira'): Promise<Answer<any>> {
    return this.mira.api('POST', `/api/other-servers/received/${server.name}/${share}/accept`, { as });
  }

  /** The person there declines an offer, or gives a tile back. */
  leave({ server, share }: TakenIn, as = 'mira'): Promise<Answer<any>> {
    return this.mira.api('DELETE', `/api/other-servers/received/${server.name}/${share}`, { as });
  }

  /** Andi shares it no longer. */
  stop({ share }: Pick<TakenIn, 'share'>, as = 'andi'): Promise<Answer<any>> {
    return this.tilee.api('DELETE', `/api/other-servers/given/${share}`, { as });
  }

  /** Mira took the tile, has it on her board, and its first copy is there. */
  async taken(tile = 'budget'): Promise<TakenIn> {
    const share = await this.offer(tile);
    const accepted = await this.accept(share);
    if (accepted.status !== 200) throw new Error(accepted.text);
    await this.places(tile);
    await waitFor(async () => (await this.board()).widgets[this.ref(tile)]);
    return share;
  }

  /** Mira's board has these tiles of Andi's on it, and none of her own. */
  places(...tiles: string[]): Promise<void> {
    return publish(this.mira, 'mira', {}, tiles.map((tile) => this.ref(tile)));
  }

  async board(as = 'mira'): Promise<BoardResponse> {
    return (await this.mira.api<BoardResponse>('GET', '/api/board', { as })).body;
  }

  /** The contents of a tile of Andi's, as Mira's server gives them. */
  contents(tile = 'budget', as = 'mira'): Promise<Answer<any>> {
    return this.mira.api('GET', `/api/shared/${this.at('andi', 'tilee')}/${tile}/data`, { as });
  }

  /** What Andi shares with people of other servers, and what the others got. */
  async given(as = 'andi'): Promise<GivenAway[]> {
    return (await this.tilee.api<OtherServersResponse>('GET', '/api/other-servers', { as })).body.given;
  }

  async received(as = 'mira'): Promise<TakenIn[]> {
    return (await this.mira.api<OtherServersResponse>('GET', '/api/other-servers', { as })).body.received;
  }

  /** Waits until a share has ended on one side: how it stands there. */
  ended(where: 'given' | 'received', share?: string, as?: string): Promise<GivenAway | TakenIn> {
    return waitFor(async () => (await this[where](as)).find((one) => one.state === 'ended' && (share === undefined || one.share === share)), 15_000);
  }

  /** Waits until nothing that Andi's server has to say to another one is on its way. */
  async said(): Promise<void> {
    await waitFor(async () => (await this.given()).every(({ onItsWay }) => !onItsWay));
  }
}
