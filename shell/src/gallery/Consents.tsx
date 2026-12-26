// The two ticks on a copy's way to others, each with its full text and that text's version.

import { useId } from 'react';
import { t } from '../i18n/index.ts';
import type { EntryProjectView } from '../server/index.ts';
import { GALLERY_PROPOSAL_CONSENT_VERSION, LIBRARY_CONSENT_VERSION } from '../shared/index.ts';
import { consentText, galleryProjectConsentText, galleryProposalConsentText } from './consents.ts';
import type { Offer } from './use-offer.ts';

/** To this server's gallery. `problems`: something of the copy has to change first; `blocked`: it cannot be offered now, for that or another reason. */
export function ServerConsent({ offer: { consent, agreed, setAgreed }, blocked, problems }: { offer: Offer; blocked: boolean; problems: boolean }) {
  const id = useId();
  return (
    <>
      {consent && <p className="dialog-notice">{t('The text of the consent changed on the server. Read it again before you offer:')}</p>}
      <label className="offer-consent-choice" data-testid="server-consent">
        <input type="checkbox" checked={agreed} disabled={blocked} aria-describedby={id} onChange={(event) => setAgreed(event.target.checked)} />
        <span>{consent ? consent.text : consentText()}</span>
      </label>
      <p id={id} className="share-hint">
        {problems ? t('It can be offered once nothing has to change any more.') : t('Consent text, version {version}. It is kept with your offer.', { version: consent?.version ?? LIBRARY_CONSENT_VERSION })}
      </p>
    </>
  );
}

/** To the gallery for everyone. `project`: the one that goes with the tile, which the text then names. */
export function EveryoneConsent({ project, agreed, setAgreed, blocked = false }: { project: EntryProjectView | null | undefined; agreed: boolean; setAgreed: (agreed: boolean) => void; blocked?: boolean }) {
  const id = useId();
  return (
    <>
      <label className="offer-consent-choice" data-testid="everyone-consent">
        <input type="checkbox" checked={agreed} disabled={blocked} aria-describedby={id} onChange={(event) => setAgreed(event.target.checked)} />
        <span>
          {galleryProposalConsentText()}
          {project && <span data-testid="consent-project"> {galleryProjectConsentText(project)}</span>}
        </span>
      </label>
      <p id={id} className="share-hint">
        {t('Consent text, version {version}. It is kept with the proposal.', { version: GALLERY_PROPOSAL_CONSENT_VERSION })}
      </p>
    </>
  );
}
