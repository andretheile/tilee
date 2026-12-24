// Other Tilee servers: what the hub does so that a tile can be shared with somebody there
// (docs/between-servers.md). What servers say to each other, whom this one believes and what stands in
// its records is the Rust part's (native.ts, crates/servers); it never touches the network or the board.
// This is the other half:
//
// - It carries. What is due goes to the other server's address, and how that went is told; what comes
//   in is handed over, and what the Rust part does not know, a person or a tile as its owner has it
//   published, is looked up.
// - It tells people's open pages what news there is, and the monitoring program what happened (events-out.ts).
// - It shows a received tile: its manifest is checked like any that comes from outside, and only a tile
//   with a page of its own is shown.
//
// It exists only while the administrator has SERVERS=on.

import { personAddress, parsePersonAddress, tileAddress } from '@tilee/rules/addresses';
import { hasOwnPage, tileReach } from '@tilee/rules/tile-kinds';
import { serverName } from './config.ts';
import type { HubContext, ServerParts } from './context.ts';
import { FetchFailure, requestBounded, type Net } from './net-request.ts';
import {
  native,
  type Decided,
  type GivenShare,
  type KnownServer,
  type ReceivedShare,
  type ServerAbout,
  type ServerAnswer,
  type ServerFact,
  type ServerNews,
  type ServerPerson,
  type Servers,
  type ServerSending,
  type ShareProposal,
} from './native.ts';
import { repeat, type Repeated } from './repeat.ts';
import { notifyShared, notifyShares, notifySharedNotices, titleOnly, viewerManifest } from './shares.ts';
import { SOURCE_REPOSITORY_URL, type AccountUser, type DataResponse, type FarShare, type GivenAway, type SharedTitle, type ServerStanding, type TakenIn, type WidgetManifest } from './shared/types.ts';
import { validateManifest } from './validate.ts';

/** The two addresses other servers use (docs/between-servers.md). */
export const CARD_PATH = '/.well-known/tilee-server';
export const INBOX_PATH = '/api/servers/inbox';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** What is due is looked at this often besides when something comes up; what was put off comes at its time. */
const SEND_EVERY_MS = MINUTE_MS;
/** The longest a request to another server may take, and one for its card, for which a person may be waiting. */
const ANSWER_WITHIN_MS = 20_000;
const CARD_WITHIN_MS = 10_000;
/** The most a card may have, and any other answer, a tile's page and data among them (CARD_MOST and MESSAGE_MOST, crates/servers). */
const CARD_MAX_BYTES = 64 * 1024;
const ANSWER_MAX_BYTES = 5 * 1024 * 1024;
const RELEASES_URL = `${SOURCE_REPOSITORY_URL}/releases/latest/download/releases.json`;
const RELEASES_MAX_BYTES = 4 * 1024 * 1024;
const RELEASES_EVERY_MS = 24 * HOUR_MS;
/** What a tile's data is called that holds nothing yet. */
const NO_DATA = 'none';

export interface OtherServersOptions {
  /** How the hub reaches other servers. */
  net: Net;
  now?: () => number;
  log: (line: string) => void;
  /** How often it looks at what is due (tests shorten it). */
  sendEveryMs?: number;
  /** Tests only: no list of official releases is fetched. */
  releases?: false;
}

/** A tile of somebody on another server, as somebody here sees it. */
export interface ReceivedTile {
  share: ReceivedShare;
  /** `@andi@tilee.app/budget`. */
  ref: string;
  /** Its owner by their full address. */
  owner: AccountUser;
  manifest: WidgetManifest;
  /** The version of its page. */
  revision: string;
}

/** What somebody took from another server and cannot be shown at the moment, or was taken back. */
export interface AbsentTile {
  owner: AccountUser;
  title: SharedTitle;
  /** Still shared: its page has yet to come, or its server has not been heard for days. */
  waits?: true;
}

/** Whether a tile can go to another server at all: one with a page of its own that may be shown to anyone. */
export function travels(manifest: WidgetManifest | undefined): manifest is WidgetManifest {
  return manifest !== undefined && hasOwnPage(manifest) && tileReach(manifest) === 'anyone';
}

/** The owner of a received tile as the page names them. */
export const farOwner = (share: ReceivedShare): AccountUser => ({ handle: personAddress(share.owner.handle, share.server), name: share.owner.name });

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

const farShare = (share: GivenShare | ReceivedShare): FarShare => ({
  share: share.share,
  title: share.titles,
  state: share.state,
  why: share.why,
  offeredAt: new Date(share.offeredAt).toISOString(),
  answeredAt: iso(share.answeredAt),
  endedAt: iso(share.endedAt),
});

/** What somebody here gave to a person on another server, as the page shows it. */
export const givenAway = (share: GivenShare): GivenAway => ({ ...farShare(share), widget: share.widget, person: personAddress(share.handle, share.server), name: share.name, onItsWay: share.onItsWay });

export class OtherServers {
  /** This server's name. */
  readonly name: string;
  readonly #ctx: HubContext;
  readonly #server: ServerParts;
  readonly #servers: Servers;
  readonly #options: OtherServersOptions;
  readonly #now: () => number;
  readonly #sending: Repeated;
  #hourly: Repeated | null = null;
  /** Ends what is on its way when the hub closes. */
  readonly #closing = new AbortController();
  /** When something is due that was put off. */
  #later: NodeJS.Timeout | null = null;
  #releasesAt = -Infinity;

  constructor(ctx: HubContext, options: OtherServersOptions) {
    if (!ctx.server) throw new Error('other servers need server mode');
    this.#ctx = ctx;
    this.#server = ctx.server;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.name = serverName(ctx.config);
    this.#servers = native.Servers.open(ctx.config.dataDir, this.name, ctx.config.ownBuild ?? null);
    this.#sending = repeat({ name: 'servers.send', everyMs: 0, work: () => this.#send(), log: options.log });
  }

  /** From the hub's start until close(). */
  start(): void {
    this.#hourly = repeat({ name: 'servers.hourly', everyMs: HOUR_MS, work: () => this.#everyHour(), log: this.#options.log });
    void this.#hourly.now();
    void this.#sending.now();
  }

  close(): void {
    this.#closing.abort();
    this.#sending.close();
    this.#hourly?.close();
    if (this.#later) clearTimeout(this.#later);
  }

  // --- what other servers ask of this one ---------------------------------------------------------

  card(): Promise<ServerAnswer> {
    return this.#servers.card();
  }

  async receive(headers: Record<string, string>, body: string): Promise<ServerAnswer> {
    let step = await this.#servers.receive(headers, body);
    while (step.step === 'ask') {
      const next = await this.#servers.reply(step.question, await this.#fact(step.about));
      // It waited too long, and whoever asked is gone by now.
      if (!next) return { status: 503, headers: {}, body: '{}' };
      step = next;
    }
    this.#tell(step.news);
    // Hearing from a server may be what something waited for.
    void this.#sending.now();
    return step.answer;
  }

  async #fact(about: ServerAbout): Promise<ServerFact> {
    switch (about.about) {
      case 'card':
        await this.#carry(about.sending);
        return { fact: 'asked' };
      case 'person': {
        const person = this.#server.accounts.byHandle(about.handle);
        return { fact: 'person', id: person?.kind === 'person' && this.#server.accounts.servable(person.id) ? person.id : null };
      }
      case 'tile':
        return this.#tile(about.owner, about.widget, about.have);
    }
  }

  /** A tile as its owner has it published now. */
  async #tile(owner: string, widget: string, have: { page?: string; data?: string }): Promise<ServerFact> {
    const from = this.#person(owner);
    if (!from) return { fact: 'gone' };
    if (!this.#server.accounts.servable(owner)) return { fact: 'not_now' };
    const published = await this.#server.snapshots.get(owner, 'published');
    if (!published) return { fact: 'not_now' };
    const found = published.snapshot.widgets[widget];
    const html = published.html.get(widget);
    if (!travels(found?.manifest) || html === undefined) return { fact: 'gone' };
    const stored = await this.#ctx.store.get(owner, widget);
    const data = stored ? { version: stored.updatedAt, at: stored.updatedAt, value: stored.json } : { version: NO_DATA, at: null, value: 'null' };
    return {
      fact: 'tile',
      from,
      manifest: JSON.stringify(viewerManifest(found!.manifest)),
      page: have.page === found!.revision ? null : { version: found!.revision, html },
      data: have.data === data.version ? null : data,
    };
  }

  // --- sending ------------------------------------------------------------------------------------

  async #send(): Promise<void> {
    if (this.#closing.signal.aborted) return;
    const { sendings, wait } = await this.#servers.due();
    for (const sending of sendings) void this.#carry(sending).then(() => this.#sending.now());
    if (this.#later) clearTimeout(this.#later);
    const every = this.#options.sendEveryMs ?? SEND_EVERY_MS;
    this.#later = setTimeout(() => void this.#sending.now(), Math.min(every, wait ?? every));
    this.#later.unref();
  }

  /** One request to another server, and how it went. Never throws: what fails is a line in the log. */
  async #carry(sending: ServerSending): Promise<void> {
    let answer: ServerAnswer | null = null;
    try {
      answer = await this.#request(sending);
    } catch (error) {
      if (!(error instanceof FetchFailure)) this.#options.log(`servers.request-failed: ${(error as Error).name}`);
    }
    if (this.#closing.signal.aborted) return;
    try {
      this.#tell(await this.#servers.sent(sending.id, answer));
    } catch (error) {
      this.#options.log(`servers.answer-failed: ${(error as Error).message}`);
    }
  }

  async #request({ to, path, message }: ServerSending): Promise<ServerAnswer> {
    const headers = { accept: 'application/json', 'user-agent': 'Tilee', ...(message ? { 'content-type': 'application/json', ...message.headers } : {}) };
    const answer = await requestBounded(
      new URL(path, `https://${to}`),
      message ? { method: 'POST', headers, body: message.body } : { method: 'GET', headers },
      { ...this.#options.net, timeoutMs: message ? ANSWER_WITHIN_MS : CARD_WITHIN_MS, maxBytes: message ? ANSWER_MAX_BYTES : CARD_MAX_BYTES, signal: this.#closing.signal },
    );
    const said = Object.entries(answer.headers).filter((header): header is [string, string] => typeof header[1] === 'string');
    return { status: answer.status, headers: Object.fromEntries(said), body: Buffer.from(answer.body).toString('utf8') };
  }

  async #everyHour(): Promise<void> {
    this.#tell(await this.#servers.sweep());
    if (this.#options.releases !== false && this.#now() - this.#releasesAt >= RELEASES_EVERY_MS) await this.#readReleases();
  }

  /** The list of official releases, which says whose build is one. The last one that could be read stands until the next. */
  async #readReleases(): Promise<void> {
    try {
      await this.#servers.setReleases(await this.#releases());
      this.#releasesAt = this.#now();
    } catch (error) {
      // There is no list before the first signed release.
      if (error instanceof FetchFailure && error.status === 404) return;
      this.#options.log(`servers.releases-failed: ${(error as Error).message}`);
    }
  }

  async #releases(): Promise<string> {
    let url = new URL(RELEASES_URL);
    // A release's file is where the release's address leads: at GitHub, and nowhere else.
    for (let steps = 0; steps < 5; steps++) {
      const { status, headers, body } = await requestBounded(
        url,
        { method: 'GET', headers: { accept: 'application/json, application/octet-stream', 'user-agent': 'Tilee' } },
        { ...this.#options.net, timeoutMs: ANSWER_WITHIN_MS, maxBytes: RELEASES_MAX_BYTES, signal: this.#closing.signal },
      );
      if (status === 200) return Buffer.from(body).toString('utf8');
      if (status < 300 || status >= 400 || !headers.location) throw new FetchFailure('status', `${url.hostname} answered ${status}`, status);
      url = new URL(headers.location, url);
      if (url.protocol !== 'https:' || !(url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com'))) throw new FetchFailure('redirect', `${url.hostname} is not GitHub`);
    }
    throw new FetchFailure('redirect', 'the list of releases is behind too many redirects');
  }

  // --- giving a tile ------------------------------------------------------------------------------

  /** The first step: what would be shared, under a code to confirm it with. */
  async propose(session: string, owner: string, widget: string, manifest: WidgetManifest, to: { handle: string; server: string }): Promise<Decided<ShareProposal>> {
    const card = await this.#servers.meet(to.server);
    if (card) await this.#carry(card);
    const from = this.#person(owner);
    if (!from) return { refused: 'gone' };
    return this.#servers.propose({ session, owner: from, widget, titles: titleOnly(manifest), ...to });
  }

  /** The widget that a code would share, or null for a code that is none in this session. */
  proposed(session: string, owner: string, code: string): Promise<string | null> {
    return this.#servers.proposed(session, owner, code);
  }

  /** The second step. `manifest` is the tile's as it is now. */
  async confirm(session: string, owner: string, code: string, manifest: WidgetManifest): Promise<Decided<GivenShare>> {
    return this.#gave(await this.#servers.confirm(session, owner, code, titleOnly(manifest)));
  }

  given(owner: string): Promise<GivenShare[]> {
    return this.#servers.given(owner);
  }

  async stop(owner: string, share: string): Promise<Decided<GivenShare>> {
    return this.#gave(await this.#servers.stop(owner, share));
  }

  #gave(decided: Decided<GivenShare>): Decided<GivenShare> {
    if ('done' in decided) {
      this.#givenIs(decided.done);
      notifyShares(this.#ctx, decided.done.owner);
      void this.#sending.now();
    }
    return decided;
  }

  /** The tile's page or data changed: the servers of those who have it hear of it. */
  tileChanged(owner: string, widget: string): void {
    this.#record(async () => {
      if (await this.#servers.tileChanged(owner, widget)) void this.#sending.now();
    });
  }

  /** The tile left the published board, or became one that is shared with nobody. */
  tileGone(owner: string, widget: string): void {
    this.#record(async () => {
      const ended = await this.#servers.tileGone(owner, widget);
      if (ended.length === 0) return;
      for (const share of ended) this.#givenIs(share);
      notifyShares(this.#ctx, owner);
      void this.#sending.now();
    });
  }

  // --- tiles from other servers -------------------------------------------------------------------

  received(person: string): Promise<ReceivedShare[]> {
    return this.#servers.received(person);
  }

  standing(server: string): Promise<ServerStanding | null> {
    return this.#servers.standing(server);
  }

  /** A share from another server, as the page shows it. */
  async takenIn(share: ReceivedShare): Promise<TakenIn> {
    return { ...farShare(share), ref: tileAddress(share.owner.handle, share.server, share.widget), owner: farOwner(share), server: { name: share.server, standing: await this.standing(share.server) } };
  }

  /** What waits for somebody's answer. */
  async offers(person: string): Promise<TakenIn[]> {
    return Promise.all((await this.received(person)).filter((share) => share.state === 'offered').map((share) => this.takenIn(share)));
  }

  async accept(person: string, server: string, share: string): Promise<Decided<ReceivedShare>> {
    const who = this.#person(person);
    return who ? this.#took(await this.#servers.accept(who, server, share)) : { refused: 'gone' };
  }

  async leave(person: string, server: string, share: string): Promise<Decided<ReceivedShare>> {
    return this.#took(await this.#servers.leave(person, server, share));
  }

  #took(decided: Decided<ReceivedShare>): Decided<ReceivedShare> {
    if ('done' in decided) {
      this.#receivedIs(decided.done);
      notifySharedNotices(this.#ctx, [decided.done.person]);
      void this.#sending.now();
    }
    return decided;
  }

  /**
   * `owner`'s tile (`andi@tilee.app`) for somebody here who took it. Null for every reason it cannot be
   * shown for. Asking for it is what has a newer copy fetched, which the open pages then hear of.
   */
  async tile(person: string, owner: string, widget: string): Promise<ReceivedTile | null> {
    const share = await this.#look(person, owner, widget);
    return share && this.#shown(share);
  }

  async #look(person: string, owner: string, widget: string): Promise<ReceivedShare | null> {
    const whose = parsePersonAddress(owner, this.name);
    if (!whose?.server || !this.#server.accounts.servable(person)) return null;
    const share = await this.#servers.look(person, whose.server, whose.handle, widget);
    if (share) void this.#sending.now();
    return share;
  }

  #shown(share: ReceivedShare): ReceivedTile | null {
    if (!share.copy) return null;
    // Whether it can be shown is asked before viewerManifest(), which leaves out what kind of tile it is.
    const manifest = validateManifest(JSON.parse(share.copy.manifest), 'widget.json', []) ?? undefined;
    if (!travels(manifest)) return null;
    return { share, ref: tileAddress(share.owner.handle, share.server, share.widget), owner: farOwner(share), manifest: viewerManifest(manifest), revision: share.copy.page };
  }

  /** Every tile somebody took and that can be shown. */
  async tiles(person: string): Promise<ReceivedTile[]> {
    const taken = (await this.received(person)).filter((share) => share.state === 'accepted');
    const looked = await Promise.all(taken.map((share) => this.tile(person, farOwner(share).handle, share.widget)));
    return looked.filter((tile) => tile !== null);
  }

  /** Why a tile on somebody's board that they took once is not shown; null for one they never took, or gave back themselves. */
  async absent(person: string, owner: string, widget: string): Promise<AbsentTile | null> {
    const whose = parsePersonAddress(owner, this.name);
    if (!whose?.server) return null;
    const last = (await this.received(person)).find((share) => share.server === whose.server && share.owner.handle === whose.handle && share.widget === widget && share.answeredAt !== null);
    if (!last || last.why === 'left') return null;
    return { owner: farOwner(last), title: last.titles, ...(last.state === 'accepted' ? { waits: true as const } : {}) };
  }

  async page(tile: ReceivedTile): Promise<string | null> {
    const { person, server, share } = tile.share;
    return (await this.#servers.page(person, server, share))?.html ?? null;
  }

  async data(tile: ReceivedTile): Promise<DataResponse> {
    const { person, server, share } = tile.share;
    const data = await this.#servers.data(person, server, share);
    return { data: data?.value ?? null, updatedAt: data?.at ?? null, by: null };
  }

  // --- accounts and administrators ----------------------------------------------------------------

  /** Ends everything an account has part in. */
  forgetAccount(id: string): void {
    this.#record(async () => {
      await this.#servers.forgetAccount(id);
      void this.#sending.now();
    });
  }

  known(): Promise<KnownServer[]> {
    return this.#servers.known();
  }

  // ------------------------------------------------------------------------------------------------

  #person(id: string): ServerPerson | null {
    const user = this.#server.accounts.user(id);
    return user && { id: user.id, handle: user.handle, name: user.name };
  }

  /** What nobody waits for: a fault is a line in the log. */
  #record(work: () => Promise<unknown>): void {
    work().catch((error: unknown) => {
      if (!this.#closing.signal.aborted) this.#options.log(`servers.record-failed: ${(error as Error).message}`);
    });
  }

  /** What happened without a person of this server doing it, to the open pages of whom it is about. */
  #tell(news: readonly ServerNews[]): void {
    for (const item of news) {
      switch (item.news) {
        case 'given':
          this.#givenIs(item.share);
          notifyShares(this.#ctx, item.share.owner);
          break;
        case 'heard':
          notifyShares(this.#ctx, item.share.owner);
          break;
        case 'offered':
        case 'ended':
          this.#receivedIs(item.share);
          notifySharedNotices(this.#ctx, [item.share.person]);
          break;
        case 'outdated':
          // Fetched at once for somebody who has their board open; otherwise when they open it.
          if (this.#ctx.bus.count(item.share.person) > 0) this.#record(() => this.#look(item.share.person, farOwner(item.share).handle, item.share.widget));
          break;
        case 'changed':
          this.#record(() => this.#changed(item.share, item.parts));
          break;
        case 'met':
          this.#server.events?.tell('server.met', { server: item.server, standing: item.standing });
          break;
        case 'doubted':
          this.#server.events?.tell('server.doubted', { server: item.server });
          break;
        case 'refused':
          this.#server.events?.tell('server.refused', { server: item.server, why: item.why });
      }
    }
  }

  #givenIs({ owner, server, state }: GivenShare): void {
    this.#server.events?.tell('tile.given', { account: owner, server, now: state });
  }

  #receivedIs({ person, server, state }: ReceivedShare): void {
    this.#server.events?.tell('tile.received', { account: person, server, now: state });
  }

  async #changed(share: ReceivedShare, parts: readonly ('page' | 'data' | 'tile')[]): Promise<void> {
    const tile = this.#shown(share);
    const data = tile && parts.includes('data') ? await this.data(tile) : null;
    // Whether it can be shown at all, its title and its size come with the board and the list.
    if (!tile || parts.includes('tile') || (data && data.updatedAt === null)) return notifyShared(this.#ctx, [share.person]);
    if (parts.includes('page')) this.#ctx.bus.publish(share.person, { event: 'shared-widget', data: { ref: tile.ref, revision: tile.revision } });
    if (data?.updatedAt) this.#ctx.bus.publish(share.person, { event: 'shared-data', data: { ref: tile.ref, data: data.data, updatedAt: data.updatedAt, by: null } });
  }
}
