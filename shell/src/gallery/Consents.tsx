// The two ticks on the way of a tile's copy, or of a look, to others: each with its full text and that text's version.

import { useId } from 'react';
import { t } from '../i18n/index.ts';
import type { EntryProjectView } from '../server/index.ts';
import { GALLERY_PROPOSAL_CONSENT_VERSION, LIBRARY_CONSENT_VERSION } from '../shared/index.ts';
import { consentText, galleryProjectConsentText, galleryProposalConsentText } from './consents.ts';
import type { Offer } from './use-offer.ts';

interface ChoiceProps {
  which: 'server' | 'everyone';
  agreed: boolean;
  setAgreed: (agreed: boolean) => void;
  blocked?: boolean;
  /** What stands below: which version the text has, or why there is nothing to say yes to yet. */
  hint: string;
  /** The text. */
  children: React.ReactNode;
}

export function ConsentChoice({ which, agreed, setAgreed, blocked = false, hint, children }: ChoiceProps) {
  const id = useId();
  return (
    <>
      <label className="offer-consent-choice" data-testid={`${which}-consent`}>
        <input type="checkbox" checked={agreed} disabled={blocked} aria-describedby={id} onChange={(event) => setAgreed(event.target.checked)} />
        <span>{children}</span>
      </label>
      <p id={id} className="share-hint">
        {hint}
      </p>
    </>
  );
}

/** That the server has a newer text than the page, which then shows that one. */
export const NewerConsent = () => <p className="dialog-notice">{t('The text of the consent changed on the server. Read it again before you offer:')}</p>;

/** Which text goes with it, by its version. */
export const consentHint = (which: ChoiceProps['which'], version: string): string =>
  which === 'server' ? t('Consent text, version {version}. It is kept with your offer.', { version }) : t('Consent text, version {version}. It is kept with the proposal.', { version });

/** To this server's gallery. `problems`: something of the copy has to change first; `blocked`: it cannot be offered now, for that or another reason. */
export function ServerConsent({ offer: { consent, agreed, setAgreed }, blocked, problems }: { offer: Offer; blocked: boolean; problems: boolean }) {
  const hint = problems ? t('It can be offered once nothing has to change any more.') : consentHint('server', consent?.version ?? LIBRARY_CONSENT_VERSION);
  return (
    <>
      {consent && <NewerConsent />}
      <ConsentChoice which="server" agreed={agreed} setAgreed={setAgreed} blocked={blocked} hint={hint}>
        {consent ? consent.text : consentText()}
      </ConsentChoice>
    </>
  );
}

/** To the gallery for everyone. `project`: the one that goes with the tile, which the text then names. */
export function EveryoneConsent({ project, agreed, setAgreed, blocked = false }: { project: EntryProjectView | null | undefined; agreed: boolean; setAgreed: (agreed: boolean) => void; blocked?: boolean }) {
  return (
    <ConsentChoice which="everyone" agreed={agreed} setAgreed={setAgreed} blocked={blocked} hint={consentHint('everyone', GALLERY_PROPOSAL_CONSENT_VERSION)}>
      {galleryProposalConsentText()}
      {project && <span data-testid="consent-project"> {galleryProjectConsentText(project)}</span>}
    </ConsentChoice>
  );
}
