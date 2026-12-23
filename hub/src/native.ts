// The hub's parts written in Rust (crates/node), as TypeScript sees them: the one place that loads
// them, and what each part offers. The file is hub/native/tilee.node, beside src/ and dist/ alike;
// `pnpm native` builds it, and so do `pnpm dev`, `pnpm build` and `pnpm test`.

import { createRequire } from 'node:module';
import type { OwnBuild } from './own-build.ts';
import type { FarShare, ServerStanding, SharedTitle } from './shared/types.ts';

/** Everything the addon offers, part by part. */
export interface Native {
  Servers: { open(folder: string, name: string, build: OwnBuild): Servers };
}

// --- other servers (crates/servers, docs/between-servers.md) --------------------------------------

/** What this server is to other ones: its key, the shares with people there, and what is to be said to whom. */
export interface Servers {
  card(): Promise<ServerAnswer>;
  receive(headers: MessageHeaders, body: string): Promise<ServerStep>;
  /** The answer to a question of receive() or of the reply before; null for one that waited too long. */
  reply(question: string, fact: ServerFact): Promise<ServerStep | null>;
  /** What is to be sent now, and in how many milliseconds there may be more. How each went is said by sent(). */
  due(): Promise<{ sendings: ServerSending[]; wait: number | null }>;
  sent(id: string, answer: ServerAnswer | null): Promise<ServerNews[]>;
  /** The request for a server's card, unless it was read today. */
  meet(server: string): Promise<ServerSending | null>;
  /** How a server stands; null while nothing is exchanged with it. */
  standing(server: string): Promise<ServerStanding | null>;

  propose(wish: { session: string; owner: ServerPerson; widget: string; titles: SharedTitle; handle: string; server: string }): Promise<Decided<ShareProposal>>;
  /** The widget a code of propose() would share; null for a code that is none in this session. */
  proposed(session: string, owner: string, code: string): Promise<string | null>;
  confirm(session: string, owner: string, code: string, titles: SharedTitle): Promise<Decided<GivenShare>>;
  given(owner: string): Promise<GivenShare[]>;
  stop(owner: string, share: string): Promise<Decided<GivenShare>>;
  tileGone(owner: string, widget: string): Promise<GivenShare[]>;
  /** Whether anybody has to hear of it. */
  tileChanged(owner: string, widget: string): Promise<boolean>;

  received(person: string): Promise<ReceivedShare[]>;
  /** The tile somebody took and still has. Looking at it is what has a newer copy fetched. */
  look(person: string, server: string, handle: string, widget: string): Promise<ReceivedShare | null>;
  page(person: string, server: string, share: string): Promise<{ version: string; html: string } | null>;
  data(person: string, server: string, share: string): Promise<{ version: string; at: string | null; value: unknown } | null>;
  accept(person: ServerPerson, server: string, share: string): Promise<Decided<ReceivedShare>>;
  leave(person: string, server: string, share: string): Promise<Decided<ReceivedShare>>;

  forgetAccount(id: string): Promise<void>;
  setReleases(list: string): Promise<void>;
  sweep(): Promise<ServerNews[]>;

  known(): Promise<KnownServer[]>;
  trust(server: string): Promise<boolean>;
  block(server: string): Promise<void>;
  unblock(server: string): Promise<boolean>;
  renewKey(): Promise<string>;
}

type MessageHeaders = Record<string, string>;
export type ServerAnswer = { status: number; headers: MessageHeaders; body: string };
/** A request the hub makes: with a message to the other server's inbox, without one for its card. */
export type ServerSending = { id: string; to: string; path: string; message: { headers: MessageHeaders; body: string } | null };
export type ServerPerson = { id: string; handle: string; name: string };
/** What a person asked for, or why it cannot be done. */
export type Decided<T> = { done: T } | { refused: ShareRefusal };
export type ShareRefusal = { server: 'unknown' | 'doubted' | 'changed' | 'blocked' } | 'already' | 'full' | 'code' | 'different' | 'gone';

export type ServerStep = { step: 'answer'; answer: ServerAnswer; news: ServerNews[] } | { step: 'ask'; question: string; about: ServerAbout };
/** What only the hub knows. */
export type ServerAbout =
  | { about: 'card'; sending: ServerSending }
  | { about: 'person'; handle: string }
  | { about: 'tile'; owner: string; widget: string; have: { page?: string; data?: string } };
/** `manifest` and the data's `value` are JSON as it is written. */
export type ServerFact =
  | { fact: 'asked' }
  | { fact: 'person'; id: string | null }
  | { fact: 'gone' }
  | { fact: 'not_now' }
  | { fact: 'tile'; from: ServerPerson; manifest: string; page: { version: string; html: string } | null; data: { version: string; at: string | null; value: string } | null };

export type ServerNews =
  | { news: 'given'; share: GivenShare }
  | { news: 'offered' | 'outdated' | 'ended'; share: ReceivedShare }
  | { news: 'changed'; share: ReceivedShare; parts: ('page' | 'data' | 'tile')[] };

interface ShareAnywhere extends Pick<FarShare, 'share' | 'state' | 'why'> {
  server: string;
  widget: string;
  titles: SharedTitle;
  offeredAt: number;
  answeredAt: number | null;
  endedAt: number | null;
}
/** A tile of somebody here, shared with a person on another server. */
export interface GivenShare extends ShareAnywhere {
  owner: string;
  handle: string;
  /** What the other person calls themselves, once they took it. */
  name: string | null;
  /** The other server has yet to hear of the offer or of its end. */
  onItsWay: boolean;
}
/** A tile of somebody on another server, shared with a person here. `copy` is null while there is none to show. */
export interface ReceivedShare extends ShareAnywhere {
  person: string;
  owner: ServerPerson;
  copy: { manifest: string; page: string; data: string; readAt: number } | null;
}
export interface ShareProposal {
  code: string;
  until: number;
  widget: string;
  titles: SharedTitle;
  handle: string;
  server: string;
  standing: ServerStanding;
}
export interface KnownServer {
  server: string;
  key: string | null;
  /** Another key that it shows now and that the one it had does not vouch for. */
  doubted: string | null;
  standing: ServerStanding | null;
  metAt: number | null;
  blockedAt: number | null;
  shares: number;
}

// ----------------------------------------------------------------------------------------------------

function load(): Native {
  try {
    return createRequire(import.meta.url)('../native/tilee.node') as Native;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('hub/native/tilee.node is missing, the parts of the hub written in Rust: `pnpm native` builds it (docs/rust.md)', { cause: error });
  }
}

export const native: Native = load();
