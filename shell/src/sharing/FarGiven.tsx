// Giving a tile to somebody on another server (docs/between-servers.md) takes two steps, like a payment: the page shows
// exactly what would be shared, with whom and on which server (FarConfirm), and only the press under it shares that.

import { useEffect, useRef, useState } from 'react';
import { useAction } from '../action.ts';
import { CloseIcon, SpinnerIcon } from '../components/icons.tsx';
import { initials } from '../components/people.ts';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import type { GivenAway, ShareProposal } from '../server/index.ts';
import { sharedTitle } from '../tile/index.ts';
import { confirmFar, farPerson, proposeFar, stopFar } from './other-servers.ts';
import { UnprovenMark } from '../parts/UnprovenMark.tsx';

/**
 * The second step of sharing with another server: what the code in `proposal` confirms, in words, and the
 * press that does it. Whatever changed since is shown anew and has to be confirmed anew.
 */
export function FarConfirm({ proposal, onAgain, onDone, onBack }: { proposal: ShareProposal; onAgain: (next: ShareProposal) => void; onDone: (share: GivenAway) => void; onBack: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { busy, error, run } = useAction();
  const [moved, setMoved] = useState<string | null>(null);
  useEffect(() => heading.current?.focus(), []);
  const { server, standing } = proposal;
  const confirm = async () => {
    try {
      onDone(await confirmFar(proposal.code));
    } catch (failure) {
      if (!(failure instanceof HubError) || (failure.code !== 'confirm_late' && failure.code !== 'confirm_changed')) throw failure;
      onAgain(await proposeFar(proposal.widget, proposal.person));
      setMoved(errorSentence(failure));
    }
  };
  return (
    <div className="far-confirm" role="group" aria-labelledby="far-confirm-title" data-testid="far-confirm">
      <h4 id="far-confirm-title" className="far-confirm-title" tabIndex={-1} ref={heading}>
        {t('Share with somebody on another server?')}
      </h4>
      {moved && (
        <p className="form-error" role="alert">
          {moved}
        </p>
      )}
      <dl className="far-facts">
        <dt>{t('Tile')}</dt>
        <dd>{sharedTitle(proposal.title)}</dd>
        <dt>{t('With')}</dt>
        <dd className="far-address">@{proposal.person}</dd>
        <dt>{t('They may')}</dt>
        <dd>{t('look, and change nothing')}</dd>
        <dt>{t('Their server')}</dt>
        <dd>
          <span className="far-address">{server}</span>{' '}
          {standing === 'official' ? <span className="far-official">{t('official Tilee')}</span> : <UnprovenMark server={{ name: server, standing }} />}
        </dd>
      </dl>
      <p className="share-hint">
        {t('Whoever runs {server} can read what is in this tile too. You can stop at any time, but what they saw until then they have seen.', { server })}
        {standing === 'unproven' && ` ${t('This server cannot prove that it runs an unchanged Tilee, so share only what you would tell the person who runs it.')}`}
      </p>
      <p className="share-hint">{t('This counts for this tile and this person only. You are only ever asked for it here, on your own server.')}</p>
      <div className="confirm-actions">
        <button type="button" className="button button-primary" aria-busy={busy !== null || undefined} onClick={() => busy === null && void run(confirm)}>
          {busy && <SpinnerIcon size={13} />}
          {t('Yes, share it')}
        </button>
        <button type="button" className="button" disabled={busy !== null} onClick={onBack}>
          {t('No')}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The people on other servers a tile is shared with or offered to, each with how it stands and a way to stop. */
export function FarRows({ shares, onStopped }: { shares: GivenAway[]; onStopped: (share: GivenAway) => void }) {
  const { busy, error, run } = useAction();
  if (shares.length === 0) return null;
  return (
    <>
      <ul className="share-options share-persons" aria-label={t('On other servers')}>
        {shares.map((share) => (
          <li key={share.share} className="share-row share-person-row" data-handle={share.person} data-state={share.state}>
            <span className="avatar avatar-sm" aria-hidden="true">
              {initials(share.name ?? share.person)}
            </span>
            <span className="member-names">
              {share.name !== null && <span className="member-name">{share.name}</span>}
              <span className={share.name === null ? 'member-name far-address' : 'member-handle far-address'}>@{share.person}</span>
              {share.name === null && <span className="share-far-state">{stands(share)}</span>}
            </span>
            {share.name !== null && <span className="share-far-state">{stands(share)}</span>}
            <button
              type="button"
              className="icon-button"
              aria-label={t('Stop sharing with {name}', { name: farPerson(share) })}
              title={t('Stop sharing')}
              disabled={busy !== null}
              onClick={() =>
                void run(async () => {
                  await stopFar(share.share);
                  onStopped(share);
                }, share.share)
              }
            >
              {busy === share.share ? <SpinnerIcon size={13} /> : <CloseIcon size={13} />}
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function stands(share: GivenAway): string {
  if (share.state === 'accepted') return t('Can look');
  return share.onItsWay ? t('Their server has yet to hear of it') : t('Has not answered yet');
}
