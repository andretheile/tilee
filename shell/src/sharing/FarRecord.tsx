// What was shared with other servers, taken from them and ended: both sides keep it for a year.

import { CloseIcon, UsersIcon } from '../parts/icons.tsx';
import { fullTime, relativeTime, useNow } from '../parts/hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { useKept, type GivenAway, type TakenIn } from '../server/index.ts';
import { sharedTitle } from '../tile/index.ts';
import { farPerson, otherServers } from './other-servers.ts';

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
      return t('an administrator ended it');
    case 'refused':
      return t('the other server didn’t accept it');
    case 'replaced':
    case null:
      return t('replaced by a newer offer');
  }
}

/** On "Your lists": every tile that went to another server or came from one, with when and how it stands, those that ended within the last year too. */
export function FarRecord() {
  const now = useNow();
  const { given = [], received = [] } = useKept(otherServers).value ?? {};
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
      <ol className="log">
        {all.map(({ share, given, sentence }) => {
          const [at, what] =
            share.state === 'ended'
              ? [share.endedAt ?? share.offeredAt, endedBy(share, given)]
              : share.state === 'accepted'
                ? [share.answeredAt ?? share.offeredAt, given ? t('they accepted it') : t('you accepted it')]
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
