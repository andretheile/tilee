// An answer of the hub that stays current by itself. There is one of each route for the whole page, whoever asks
// for it: an area reads there what another one changes, and neither knows the other.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { alike } from '../rules/alike.ts';
import { ask, type Answer, type Route, type Sends } from './ask.ts';
import { whenSignedOut } from './session.ts';
import { hear, whenFirstUp, whenMissed } from './stream.ts';

/** The routes that only read and need nothing besides their address. */
type Read = { [R in Route]: R extends `GET ${string}` ? (Sends<R> extends [] ? R : never) : never }[Route];

/** When an answer that somebody asked for is asked for again, besides after every gap in the stream. */
interface Again {
  /** The events by which the hub says that it is another one now. */
  on: readonly string[];
  /** It must not be older than the stream: what the hub said between the page's first requests and that went past it. */
  sinceStream?: true;
  /**
   * Every page has it, whether the person looks at it or not. After a gap it waits a random moment: many pages come
   * back together after a restart, and what somebody looks at should not wait behind it.
   */
  onEveryPage?: true;
  /**
   * The page has it only while something shows it (useLoaded): nobody asks for it in between, and it is forgotten when the
   * last one that showed it is gone.
   */
  whileShown?: true;
  /**
   * It may be another one for many people at the same moment, and takes the hub a while to make: each page waits a
   * random time of up to so many ms, after an event too, and what comes in that time is one more ask, not many.
   */
  within?: number;
  /** One of the events that brings the new answer itself: then nobody asks for it. */
  brings?: string;
}

/** The answers that are kept, each with the event that says it is another one now, or with more about that. */
const AGAIN = {
  // Whether they can be done at all is the workspace's to say.
  'GET /api/actions': { on: ['actions', 'workspace'], onEveryPage: true },
  'GET /api/admin/accounts': 'invitations',
  'GET /api/admin/models': 'server-models',
  'GET /api/admin/new-accounts': 'invitations',
  'GET /api/agents': 'agents',
  'GET /api/agents/models': 'models',
  'GET /api/asks': { on: ['asks'], onEveryPage: true },
  'GET /api/channels': 'channels',
  'GET /api/chat/settings': 'asked-settings',
  'GET /api/chat/tiles': 'tile-chats',
  'GET /api/assets': { on: ['assets'], onEveryPage: true },
  'GET /api/connectors': { on: ['connectors'], whileShown: true },
  'GET /api/files': 'given-files',
  'GET /api/history': 'history',
  'GET /api/jobs': { on: ['jobs'], onEveryPage: true },
  'GET /api/lists': { on: ['shares'], sinceStream: true },
  // The key it is sealed for comes with the workspace's report of its keys.
  'GET /api/mailbox': { on: ['mailbox', 'secrets'], whileShown: true },
  // An administrator switched the person's builder, or the server's AI for them; or that came, or went.
  'GET /api/me': { on: ['builder', 'server-ai'], onEveryPage: true },
  // Nobody but the person changes these, in the window that shows them.
  'GET /api/me/ask-stops': { on: [] },
  'GET /api/me/identities': { on: [] },
  'GET /api/oauth/grants': { on: [] },
  'GET /api/page-accounts': { on: [] },
  'GET /api/passkeys': { on: [] },
  'GET /api/me/page': 'page',
  // Some of the event `people` as well, for this one and the tiles of others (sharing/shares.ts).
  'GET /api/me/people': { on: [] },
  'GET /api/me/storage': 'storage',
  // Another tab, or the hub, may have changed how the account's workspace runs.
  'GET /api/me/workspace': 'workspace',
  'GET /api/notices': { on: ['notices'], within: 3000 },
  // The first visit goes on, or the workspace is made: the event says how both are now.
  'GET /api/onboarding': { on: [], brings: 'onboarding', onEveryPage: true },
  'GET /api/other-servers': { on: ['shares', 'shared'], sinceStream: true },
  // They are of the tiles on the board.
  'GET /api/playbooks': { on: ['playbooks', 'board'] },
  'GET /api/projects': 'projects',
  'GET /api/proposed': { on: ['proposed'], onEveryPage: true },
  'GET /api/push-addresses': 'push-addresses',
  'GET /api/routines': 'routines',
  'GET /api/rules': 'rules',
  // What the tiles want follows the draft, and the key they are sealed for belongs to the runner that is connected.
  'GET /api/secrets': { on: ['secrets', 'board', 'workspace'], whileShown: true },
  'GET /api/shared': 'shared',
  'GET /api/shares': { on: ['shares'], sinceStream: true, onEveryPage: true },
  'GET /api/sources': 'sources',
  'GET /api/talks': { on: ['talks'], onEveryPage: true },
  'GET /api/wishes': { on: ['wishes'], onEveryPage: true },
} as const satisfies Partial<Record<Read, string | Again>>;

type Keeps = keyof typeof AGAIN;

/** The most that an answer on every page waits after a gap. */
const MOMENT_MS = 2000;

export interface Seen<T> {
  /** The last answer; null until there is one. */
  readonly value: T | null;
  /** Why the last try brought none, for errorSentence; null when it did. */
  readonly error: unknown;
}

export interface Kept<T> {
  readonly get: () => Seen<T>;
  readonly subscribe: (hearer: () => void) => () => void;
  /**
   * Asks for it, the first time or once more. From then on it is asked for again whenever the hub says that it is
   * another one, and after a gap in the stream.
   */
  readonly load: () => Promise<void>;
  /** The same, unless it is here or on its way: for whoever makes sure of it again and again, such as with every board. */
  readonly need: () => Promise<void>;
  /** Asks for it once more where somebody did already, as something changed that the hub's events do not say; else nothing. */
  readonly again: () => Promise<void>;
  /** Changes the answer at hand by what the hub said to a change of the person's; nothing while there is none. */
  readonly change: (to: (value: T) => T) => void;
  /** The answer came with something else that was asked: it counts as the newest one, and what is on its way comes too late. */
  readonly put: (value: T) => void;
}

const NOTHING: Seen<never> = { value: null, error: null };

function keep<R extends Keeps>(route: R): Kept<Answer<R>> {
  let seen: Seen<Answer<R>> = NOTHING;
  let asked = 0;
  /** The newest request that has its answer: an older one's comes too late. */
  let answered = 0;
  /** So many requests are an earlier person's. Somebody wants it once there are more, also where the first one failed. */
  let before = 0;
  const hearers = new Set<() => void>();
  const set = (next: Seen<Answer<R>>) => {
    seen = next;
    for (const hearer of [...hearers]) hearer();
  };
  const load = async () => {
    const turn = ++asked;
    const next = await (ask as (route: R) => Promise<Answer<R>>)(route).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: seen.value, error }),
    );
    if (turn <= answered) return;
    answered = turn;
    set(next);
  };
  const need = () => (seen.value !== null || asked > answered ? Promise.resolve() : load());
  const said: string | Again = AGAIN[route];
  const { on, sinceStream, onEveryPage, within, whileShown, brings }: Again = typeof said === 'string' ? { on: [said] } : said;
  // One that is still on its way may be older than what happened meanwhile.
  const wanted = () => (whileShown ? hearers.size > 0 : asked > before);
  const now = () => (wanted() ? load() : Promise.resolve());
  let soon: Promise<void> | null = null;
  let endWait = (): void => {};
  const again = () => {
    if (within === undefined) return now();
    return (soon ??= new Promise((resolve) => {
      endWait = () => {
        window.clearTimeout(timer);
        soon = null;
        resolve(now());
      };
      const timer = window.setTimeout(endWait, Math.random() * within);
    }));
  };
  const forget = () => {
    answered = before = asked;
    set(NOTHING);
    // Nobody wants it any more: this asks for nothing.
    endWait();
  };
  const put = (value: Answer<R>) => {
    answered = ++asked;
    set({ value, error: null });
  };
  for (const event of on) hear(event, () => void again());
  if (brings) hear<Answer<R>>(brings, put);
  if (sinceStream) whenFirstUp(() => void again());
  whenMissed(() => void (onEveryPage ? window.setTimeout(again, Math.random() * MOMENT_MS) : again()));
  whenSignedOut(forget);
  return {
    get: () => seen,
    subscribe: (hearer) => {
      hearers.add(hearer);
      return () => {
        hearers.delete(hearer);
        if (whileShown && hearers.size === 0) forget();
      };
    },
    load,
    need,
    again,
    change: (to) => {
      if (seen.value !== null) set({ ...seen, value: to(seen.value) });
    },
    put,
  };
}

const all = new Map<Keeps, unknown>();

/** The page's one copy of what a route answers. It is empty until somebody loads it. */
export function kept<R extends Keeps>(route: R): Kept<Answer<R>> {
  if (!all.has(route)) all.set(route, keep(route));
  return all.get(route) as Kept<Answer<R>>;
}

/** What is known of it now, in a component: drawn again when that changes. It loads nothing. */
export const useKept = <T>({ subscribe, get }: Kept<T>, wanted = true): Seen<T> => useSyncExternalStore(wanted ? subscribe : never, wanted ? get : nothing);

/** Only what a component shows of something that is known here, such as one tile's part of an answer about all of them: drawn again when that part is another one. */
export function useOf<T, P>({ subscribe, get }: { subscribe: (hearer: () => void) => () => void; get: () => T }, pick: (all: T) => P): P {
  const [same] = useState(() => {
    let last: P;
    return (now: P): P => (last = alike(last, now) ? last : now);
  });
  return useSyncExternalStore(subscribe, () => same(pick(get())));
}

const never = () => () => {};
const nothing = () => NOTHING;

/** The same for what shows it: it has it loaded when it comes up, and again whenever `wanted` begins. While not wanted, nothing is known of it. */
export function useLoaded<T>({ subscribe, get, load }: Kept<T>, wanted = true): Seen<T> {
  const seen = useSyncExternalStore(wanted ? subscribe : never, wanted ? get : nothing);
  useEffect(() => {
    if (wanted) void load();
  }, [load, wanted]);
  return seen;
}
