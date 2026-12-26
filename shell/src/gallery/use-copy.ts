import { useEffect, useRef, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import type { OwnEntryState, PreparedOffer } from '../server/index.ts';
import { preparedCopy } from './copies.ts';
import { useCopyNews } from './news.ts';

/** What is known of a tile's copy. */
export type Copy =
  | { kind: 'loading' }
  /** There is none now; `entry`: what is in the gallery of one before. */
  | { kind: 'none'; entry: OwnEntryState | null; tileChangedAt: string | null }
  | { kind: 'error'; message: string }
  | { kind: 'prepared'; offer: PreparedOffer };

export interface ShownCopy {
  copy: Copy;
  /** Counts how often the copy changed while it was shown: each time it is shown again, and what was agreed to it no longer counts. */
  changed: number;
  reload: () => void;
  /** Loads it again after a failure. */
  again: () => void;
  /** The hub said on the way that the copy is another one by now: this one. */
  replace: (offer: PreparedOffer) => void;
}

function withoutCopy(failure: unknown): Copy {
  if (!(failure instanceof HubError) || failure.code !== 'not_prepared') return { kind: 'error', message: judgedErrorText(failure) };
  const { entry, tileChangedAt } = failure.details;
  return { kind: 'none', entry: (entry as OwnEntryState | null | undefined) ?? null, tileChangedAt: typeof tileChangedAt === 'string' ? tileChangedAt : null };
}

/** A tile's copy, again whenever its workspace brings a new one, when the builder's run for it ended (`ended`), and on `reload`. */
export function useCopy(tile: string, ended: boolean): ShownCopy {
  const lang = useLanguage();
  const news = useCopyNews(tile);
  const [copy, setCopy] = useState<Copy>({ kind: 'loading' });
  const [changed, setChanged] = useState(0);
  const [loads, setLoads] = useState(0);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    let current = true;
    preparedCopy(tile).then(
      (offer) => {
        if (!current) return;
        setCopy({ kind: 'prepared', offer });
        if (shown.current !== null && shown.current !== offer.shown) setChanged((n) => n + 1);
        shown.current = offer.shown;
      },
      (failure: unknown) => {
        if (current) setCopy(withoutCopy(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [tile, lang, news, loads, ended]);
  const reload = () => setLoads((n) => n + 1);
  return {
    copy,
    changed,
    reload,
    again: () => {
      setCopy({ kind: 'loading' });
      reload();
    },
    replace: (offer) => {
      shown.current = offer.shown;
      setCopy({ kind: 'prepared', offer });
      setChanged((n) => n + 1);
    },
  };
}

/** The hub judges copies of an account at most 20 times a minute; any other refusal in its words. */
export function judgedErrorText(failure: unknown): string {
  if (failure instanceof HubError && failure.status === 429 && failure.code !== 'too_many_offers') {
    return t('Your copies were checked many times in the last minute. Wait a moment, then try again.');
  }
  return errorSentence(failure);
}
