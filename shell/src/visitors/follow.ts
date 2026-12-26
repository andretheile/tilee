// How a page that anyone may open is kept up to date: a public link's, and an account's.

import type { Connection } from '../parts/Connection.tsx';
import { heardPageBuild } from '../parts/page-build.ts';
import { reconnectPause } from '../server/index.ts';

/** What loading it found: it is there, there is none any more, or the hub did not say (too many requests, an error). */
export type Found = 'there' | 'gone' | 'unsaid';

export interface Followed {
  /** Where its live stream is. */
  address: string;
  load: () => Promise<Found>;
  /** Asks again for what `load` does not bring, such as the data of its tiles. */
  catchUp?: () => void;
  /** Adds what the stream says of it. */
  listen: (stream: EventSource) => void;
  setConnection: (connection: Connection) => void;
}

/** Document addresses are valid 12 hours; a fresh page is fetched well before. */
const REFRESH_MS = 60 * 60 * 1000;

/**
 * Loads the page and opens its live stream once it is there. Each time the stream is up, the page is loaded again: what
 * changed before (while it was first loaded, or while the stream was down: the hub restarted, or closed one that fell
 * behind) was not heard.
 *
 * The stream ends when the page is switched off or the link revoked. So an error has the page loaded at once, and only
 * where there is none any more it is over. Otherwise the browser connects again by itself, or, where it gave the stream up
 * (the hub refuses one more when too many have the page open), a new one is opened after a while, a longer one each time;
 * till then the visitor gets what is new with each try. Returns what ends all this.
 */
export function follow({ address, load, catchUp, listen, setConnection }: Followed): () => void {
  let stopped = false;
  let following = false;
  let events: EventSource | null = null;
  let retry: number | undefined;
  /** How many streams in a row did not come up. */
  let refused = 0;
  const connect = (): void => {
    const stream = new EventSource(address);
    events = stream;
    stream.onopen = () => {
      refused = 0;
      setConnection('live');
      void load();
      catchUp?.();
    };
    listen(stream);
    stream.addEventListener('build', (event) => heardPageBuild((JSON.parse((event as MessageEvent<string>).data) as { id: string }).id));
    stream.onerror = () => {
      setConnection('reconnecting');
      void load().then((found) => {
        if (stopped || events !== stream) return;
        if (found === 'gone') {
          stream.close();
          events = null;
          following = false;
          setConnection('offline');
        } else if (stream.readyState === EventSource.CLOSED) {
          events = null;
          if (refused > 0) catchUp?.();
          retry = window.setTimeout(connect, reconnectPause(refused++));
        }
      });
    };
  };
  const look = (): void =>
    void load().then((found) => {
      if (stopped || following || found !== 'there') return;
      following = true;
      connect();
    });
  look();
  const refresh = window.setInterval(look, REFRESH_MS);
  return () => {
    stopped = true;
    events?.close();
    window.clearTimeout(retry);
    window.clearInterval(refresh);
  };
}
