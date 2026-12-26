// What comes from other servers (docs/between-servers.md): taking a tile is the person's own press, and either side ends
// it with one press.

import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { SpinnerIcon, UsersIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { useKept, type TakenIn } from '../server/index.ts';
import { sharedTitle } from '../tile/index.ts';
import { leaveFar, otherServers, takeFar } from './other-servers.ts';
import { shared } from './shares.ts';
import { UnprovenMark } from '../parts/UnprovenMark.tsx';

/**
 * On "Shared with me": the tiles offered from other servers, to take or to decline, and the taken ones
 * that cannot be shown at the moment. Those that can are among everybody else's tiles.
 */
export function Offers() {
  const received = useKept(otherServers).value?.received ?? [];
  const tiles = useKept(shared).value?.widgets;
  const offers = received.filter((share) => share.state === 'offered');
  const here = new Set(tiles?.map((tile) => tile.ref));
  const away = tiles ? received.filter((share) => share.state === 'accepted' && !here.has(share.ref)) : [];
  return (
    <>
      {offers.length > 0 && (
        <section className="sub-section" aria-labelledby="far-offers">
          <h2 id="far-offers" className="sub-heading">
            {t('Offered from other servers')}
          </h2>
          <p className="sub-text">
            {t('Anybody may offer you a tile and choose any name, so look at the address. If you take it, your server fetches it from theirs, and they learn that you took it.')}
          </p>
          <ul className="rows">
            {offers.map((offer) => (
              <OfferRow key={`${offer.server.name}/${offer.share}`} offer={offer} />
            ))}
          </ul>
        </section>
      )}
      {away.length > 0 && (
        <section className="sub-section" aria-labelledby="far-away">
          <h2 id="far-away" className="sub-heading">
            {t('Not here at the moment')}
          </h2>
          <p className="sub-text">{t('You took these tiles, and their servers have not sent them. They come back by themselves.')}</p>
          <ul className="rows">
            {away.map((share) => (
              <ReceivedRow key={`${share.server.name}/${share.share}`} share={share} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function OfferRow({ offer }: { offer: TakenIn }) {
  const { busy, error, run } = useAction();
  const title = sharedTitle(offer.title);
  return (
    <li className="row far-row" data-offer={offer.ref}>
      <FarRowText share={offer} />
      <span className="row-actions">
        <button type="button" className="button button-small button-primary" aria-label={t('Take “{title}”', { title })} disabled={busy !== null} onClick={() => void run(() => takeFar(offer), 'take')}>
          {busy === 'take' && <SpinnerIcon size={12} />}
          {t('Take it')}
        </button>
        <button type="button" className="button button-small" aria-label={t('Decline “{title}”', { title })} disabled={busy !== null} onClick={() => void run(() => leaveFar(offer), 'no')}>
          {busy === 'no' && <SpinnerIcon size={12} />}
          {t('No, thanks')}
        </button>
      </span>
      {error && (
        <p className="form-error row-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function ReceivedRow({ share }: { share: TakenIn }) {
  return (
    <li className="row far-row" data-taken={share.ref}>
      <FarRowText share={share} />
      <GiveBack share={share} />
    </li>
  );
}

function FarRowText({ share }: { share: TakenIn }) {
  return (
    <>
      <span className="row-icon" aria-hidden="true">
        <UsersIcon size={14} />
      </span>
      <span className="row-text">
        <span className="row-title">{sharedTitle(share.title)}</span>
        <span className="row-meta">
          {share.owner.name} <span className="row-handle far-address">@{share.owner.handle}</span> <UnprovenMark server={share.server} />
        </span>
      </span>
    </>
  );
}

/** Ends what the person took, after a second press: only its owner can offer it again. */
export function GiveBack({ share }: { share: TakenIn }) {
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  const title = sharedTitle(share.title);
  return (
    <span className="row-actions">
      {confirming ? (
        <>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void run(() => leaveFar(share))}>
            {busy && <SpinnerIcon size={12} />}
            {t('Give it back')}
          </button>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setConfirming(false)}>
            {t('Keep it')}
          </button>
        </>
      ) : (
        <button type="button" className="button button-small" aria-label={t('Give “{title}” back to {name}', { title, name: share.owner.name })} onClick={() => setConfirming(true)}>
          {t('Give back')}
        </button>
      )}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
