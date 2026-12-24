// Tiles between Tilee servers (docs/between-servers.md), where this server takes part.
//
// Giving one to somebody on another server takes two steps, like a payment: the page shows exactly
// what would be shared, with whom and on which server (FarConfirm), and only the press under it
// shares that. Taking one is the person's own press as well (Offers). Both sides keep what was shared,
// taken and ended for a year (FarRecord), and either side ends it with one press.

import { useEffect, useRef, useState } from 'react';
import type { GivenAway, ShareProposal, TakenIn, TileServer } from '../shared/index.ts';
import { useAction } from '../action.ts';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { sharedTitle } from '../tile-names.ts';
import { CloseIcon, SpinnerIcon, UsersIcon } from './icons.tsx';
import { initials } from './people.ts';

/** What the account shares with people on other servers and has not ended, of one tile. */
export function givenOf(state: ClientState, widget: string): GivenAway[] {
  return (state.otherServers?.given ?? []).filter((share) => share.widget === widget && share.state !== 'ended');
}

/** Who somebody on another server is: their name once they took a tile, and their address always, since anybody chooses any name. */
export function farPerson(share: GivenAway): string {
  return share.name === null ? `@${share.person}` : t('{name} (@{handle})', { name: share.name, handle: share.person });
}

/** Says of a server that it cannot prove which Tilee it runs; nothing of one that can. */
export function UnprovenMark({ server }: { server: TileServer }) {
  if (server.standing !== 'unproven') return null;
  const why = t('{server} cannot prove that it runs an unchanged Tilee.', { server: server.name });
  return (
    <span className="unproven" title={why}>
      <span aria-hidden="true">{t('unproven')}</span>
      <span className="sr-only">{why}</span>
    </span>
  );
}

/**
 * The second step of sharing with another server: what the code in `proposal` confirms, in words, and the
 * press that does it. Whatever changed since is shown anew and has to be confirmed anew.
 */
export function FarConfirm({ proposal, client, onAgain, onDone, onBack }: { proposal: ShareProposal; client: BoardClient; onAgain: (next: ShareProposal) => void; onDone: (share: GivenAway) => void; onBack: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { busy, error, run } = useAction();
  const [moved, setMoved] = useState<string | null>(null);
  useEffect(() => heading.current?.focus(), []);
  const { server, standing } = proposal;
  const confirm = async () => {
    try {
      onDone(await client.confirmFar(proposal.code));
    } catch (failure) {
      if (!(failure instanceof HubError) || (failure.code !== 'confirm_late' && failure.code !== 'confirm_changed')) throw failure;
      onAgain(await client.proposeFar(proposal.widget, proposal.person));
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
export function FarRows({ shares, client, onStopped }: { shares: GivenAway[]; client: BoardClient; onStopped: (share: GivenAway) => void }) {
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
                  await client.stopFar(share.share);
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

/**
 * On "Shared with me": the tiles offered from other servers, to take or to decline, and the taken ones
 * that cannot be shown at the moment. Those that can are among everybody else's tiles.
 */
export function Offers({ state, client }: { state: ClientState; client: BoardClient }) {
  const received = state.otherServers?.received ?? [];
  const offers = received.filter((share) => share.state === 'offered');
  const here = new Set(state.shared?.widgets.map((widget) => widget.ref));
  const away = state.shared ? received.filter((share) => share.state === 'accepted' && !here.has(share.ref)) : [];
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
              <OfferRow key={`${offer.server.name}/${offer.share}`} offer={offer} client={client} />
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
              <ReceivedRow key={`${share.server.name}/${share.share}`} share={share} client={client} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function OfferRow({ offer, client }: { offer: TakenIn; client: BoardClient }) {
  const { busy, error, run } = useAction();
  const title = sharedTitle(offer.title);
  return (
    <li className="row far-row" data-offer={offer.ref}>
      <FarRowText share={offer} />
      <span className="row-actions">
        <button type="button" className="button button-small button-primary" aria-label={t('Take “{title}”', { title })} disabled={busy !== null} onClick={() => void run(() => client.takeFar(offer), 'take')}>
          {busy === 'take' && <SpinnerIcon size={12} />}
          {t('Take it')}
        </button>
        <button type="button" className="button button-small" aria-label={t('Decline “{title}”', { title })} disabled={busy !== null} onClick={() => void run(() => client.leaveFar(offer), 'no')}>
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

function ReceivedRow({ share, client }: { share: TakenIn; client: BoardClient }) {
  return (
    <li className="row far-row" data-taken={share.ref}>
      <FarRowText share={share} />
      <GiveBack share={share} client={client} />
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
export function GiveBack({ share, client }: { share: TakenIn; client: BoardClient }) {
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  const title = sharedTitle(share.title);
  return (
    <span className="row-actions">
      {confirming ? (
        <>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void run(() => client.leaveFar(share))}>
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

/** What ended a share, for the side that gave it (`given`) or took it. */
function endedBy(share: GivenAway | TakenIn, given: boolean): string {
  switch (share.why) {
    case 'stopped':
      return given ? t('you stopped it') : t('they stopped it');
    case 'declined':
      return given ? t('they declined it') : t('you declined it');
    case 'left':
      return given ? t('they gave it back') : t('you gave it back');
    case 'tile':
      return t('the tile is gone');
    case 'account':
      return t('the account is gone');
    case 'expired':
      return t('nobody answered in time');
    case 'blocked':
      return t('the administrator ended it');
    case 'refused':
      return t('the other server did not take it');
    case 'replaced':
    case null:
      return t('it was replaced by a newer one');
  }
}

/** On "Your lists": every tile that went to another server or came from one, with when and how it stands, those that ended within the last year too. */
export function FarRecord({ state }: { state: ClientState }) {
  const now = useNow();
  const { given = [], received = [] } = state.otherServers ?? {};
  if (given.length === 0 && received.length === 0) return null;
  const all = [
    ...given.map((share) => ({ share, given: true, sentence: tx('{title} to {person}', { title: <strong>{sharedTitle(share.title)}</strong>, person: farPerson(share) }) })),
    ...received.map((share) => ({
      share,
      given: false,
      sentence: tx('{title} from {person}', { title: <strong>{sharedTitle(share.title)}</strong>, person: t('{name} (@{handle})', { name: share.owner.name, handle: share.owner.handle }) }),
    })),
  ].sort((a, b) => b.share.offeredAt.localeCompare(a.share.offeredAt));
  return (
    <section className="sub-section" aria-labelledby="far-record">
      <h2 id="far-record" className="sub-heading">
        {t('With other servers')}
      </h2>
      <p className="sub-text">{t('Every tile you shared with somebody on another server or were offered from one. The other server keeps the same list.')}</p>
      <ol className="log">
        {all.map(({ share, given, sentence }) => {
          const [at, what] =
            share.state === 'ended'
              ? [share.endedAt ?? share.offeredAt, endedBy(share, given)]
              : share.state === 'accepted'
                ? [share.answeredAt ?? share.offeredAt, given ? t('they took it') : t('you took it')]
                : [share.offeredAt, t('offered')];
          return (
            <li key={`${given}:${'server' in share ? share.server.name : ''}:${share.share}`} className="log-entry" data-state={share.state}>
              <span className="log-icon" aria-hidden="true">
                {share.state === 'ended' ? <CloseIcon size={12} /> : <UsersIcon size={12} />}
              </span>
              <span className="log-text">
                <span className="log-widget">{sentence}</span>
                <span className="log-change">{what}</span>
              </span>
              <time className="log-time" dateTime={at} title={fullTime(at)}>
                {relativeTime(at, now)}
              </time>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
