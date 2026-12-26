import { useEffect, useState } from 'react';
import { HubError } from '../request.ts';
import { t } from '../i18n/index.ts';
import type { LibraryEntryFull, LibraryProblem, PreparedOffer } from '../server/index.ts';
import { LIBRARY_CONSENT_VERSION } from '../shared/index.ts';
import { offerCopy } from './copies.ts';
import { judgedErrorText, type ShownCopy } from './use-copy.ts';

export interface Offer {
  /** The person's yes to the text; it goes each time the copy changed while it was shown. */
  agreed: boolean;
  setAgreed: (agreed: boolean) => void;
  /** Why it did not go, where the copy is not shown again. */
  error: string | null;
  /** The text that the hub asks for, when it is a newer one than the page has. */
  consent: { version: string; text: string } | null;
  /** Offers the copy and answers the new version of the entry; null when it did not go. */
  offer: (copy: PreparedOffer) => Promise<LibraryEntryFull | null>;
}

/** Offering a tile's copy to this server's gallery, with its consent. */
export function useOffer(tile: string, { changed, replace, reload }: ShownCopy): Offer {
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consent, setConsent] = useState<Offer['consent']>(null);
  useEffect(() => setAgreed(false), [changed]);

  const refused = (copy: PreparedOffer, failure: unknown) => {
    const { code, details } = failure instanceof HubError ? failure : { code: '', details: {} as HubError['details'] };
    if (code === 'changed' && details.prepared) {
      // The copy is another one by now; this is it.
      replace(details.prepared as PreparedOffer);
    } else if (code === 'not_offerable' && Array.isArray(details.problems)) {
      replace({ ...copy, problems: details.problems as LibraryProblem[] });
    } else if (code === 'consent_outdated' && details.consent && typeof details.consent === 'object') {
      const { version, text } = details.consent as { version?: unknown; text?: unknown };
      if (typeof version === 'string' && typeof text === 'string') setConsent({ version, text });
      setAgreed(false);
    } else if (code === 'not_prepared' || code === 'entry_removed') {
      reload();
    } else {
      setError(offerErrorText(failure));
    }
  };

  const offer = async (copy: PreparedOffer) => {
    setError(null);
    try {
      const made = await offerCopy(tile, copy.shown, consent?.version ?? LIBRARY_CONSENT_VERSION);
      setAgreed(false);
      return made;
    } catch (failure) {
      refused(copy, failure);
      return null;
    }
  };
  return { agreed, setAgreed, error, consent, offer };
}

function offerErrorText(failure: unknown): string {
  const code = failure instanceof HubError ? failure.code : '';
  if (code === 'too_many_entries') return t('You have 50 entries in the gallery, the most an account may have. Withdraw one first.');
  if (code === 'too_many_offers') return t('You made 10 offers in the last hour, the most there may be. Try again later.');
  return judgedErrorText(failure);
}
