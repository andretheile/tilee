// Stage 2 of a copy's way to others: offering it to this server's gallery, or what is there of it.

import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { AlertIcon, SpinnerIcon } from '../parts/icons.tsx';
import { navigate, relativeTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { OwnEntryState, PreparedOffer } from '../server/index.ts';
import { showWhenThere } from '../parts/show-place.ts';
import { ServerConsent } from './Consents.tsx';
import { withdrawEntry } from './library.ts';
import { Failed, Stage } from './Stage.tsx';
import type { ShownCopy } from './use-copy.ts';
import { useOffer } from './use-offer.ts';

interface Props {
  tile: string;
  state: 'later' | 'open' | 'done';
  prepared: PreparedOffer | null;
  entry: OwnEntryState | null;
  shown: ShownCopy;
  now: number;
}

export function ServerStage({ tile, state, prepared, entry, shown, now }: Props) {
  const title = t('In this server’s gallery');
  if (state === 'done' && entry) {
    return (
      <Stage n={2} stage="server" state="done" title={title} at={relativeTime(entry.offeredAt ?? '', now)}>
        <p className="share-hint">{t('Version {version}. People here can take it.', { version: entry.version })}</p>
        <Offered card={`.gallery-card[data-entry="${CSS.escape(entry.id)}"]`} withdraw={() => withdrawEntry(entry.id)} onWithdrawn={shown.reload} />
      </Stage>
    );
  }
  if (state === 'open' && prepared) {
    return (
      <Stage n={2} stage="server" state="open" title={title}>
        <OfferHere tile={tile} prepared={prepared} removed={entry?.removed ? entry : null} shown={shown} />
      </Stage>
    );
  }
  return (
    <Stage n={2} stage="server" state="later" title={title}>
      <p className="share-hint">{t('For the people with an account here.')}</p>
    </Stage>
  );
}

interface OfferedProps {
  /** Its card on the gallery's page. */
  card: string;
  withdraw: () => Promise<unknown>;
  onWithdrawn: () => void;
  /** What else the person can do with it. */
  children?: React.ReactNode;
}

/** The way to its card, and to withdraw it. */
export function Offered({ card, withdraw, onWithdrawn, children }: OfferedProps) {
  const { busy, error, run } = useAction();
  const [asking, setAsking] = useState(false);
  const yes = async () => {
    if (!(await run(withdraw))) return;
    setAsking(false);
    onWithdrawn();
  };
  return (
    <>
      {asking ? (
        <div className="secret-confirm" role="group" aria-label={t('Withdraw it?')}>
          <p>{t('Withdraw it from this server’s gallery? Copies others took stay with them.')}</p>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} autoFocus onClick={() => void yes()}>
            {busy && <SpinnerIcon size={12} />} {t('Withdraw')}
          </button>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setAsking(false)}>
            {t('Keep it')}
          </button>
        </div>
      ) : (
        <p className="copy-links">
          <button
            type="button"
            className="link-button"
            onClick={(event) => {
              event.currentTarget.closest('dialog')?.close();
              navigate('/gallery');
              showWhenThere(card);
            }}
          >
            {t('Show its card')}
          </button>
          {children}
          <button type="button" className="link-button" onClick={() => setAsking(true)}>
            {t('Withdraw')}
          </button>
        </p>
      )}
      <Failed>{error}</Failed>
    </>
  );
}

/** `removed`: the entry of this tile that an administrator took down. */
function OfferHere({ tile, prepared, removed, shown }: { tile: string; prepared: PreparedOffer; removed: OwnEntryState | null; shown: ShownCopy }) {
  const server = useOffer(tile, shown);
  const sending = useAction();
  const withdrawing = useAction();
  const problems = prepared.problems.length > 0;
  const blocked = problems || removed !== null;
  const offer = () =>
    sending.run(async () => {
      withdrawing.clear();
      if (await server.offer(prepared)) shown.reload();
    });
  const withdraw = async (id: string) => {
    if (await withdrawing.run(() => withdrawEntry(id))) shown.reload();
  };
  return (
    <>
      {removed && (
        <div className="panel-notice" data-tone="danger" role="alert">
          <AlertIcon size={14} />
          <p>{t('An administrator removed your entry of this tile from the gallery, so it gets no new version. Withdraw it first; your next offer is then a new entry.')}</p>
          <button type="button" className="button button-small" disabled={withdrawing.busy !== null} onClick={() => void withdraw(removed.id)}>
            {withdrawing.busy && <SpinnerIcon size={12} />} {t('Withdraw it')}
          </button>
        </div>
      )}
      <ServerConsent offer={server} blocked={blocked} problems={problems} />
      <button type="button" className="button button-primary copy-commit" disabled={!server.agreed || sending.busy !== null || blocked} onClick={() => void offer()}>
        {sending.busy && <SpinnerIcon size={13} />}
        {t('Offer it here')}
      </button>
      <Failed>{withdrawing.error ?? server.error}</Failed>
    </>
  );
}
