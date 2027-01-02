// A tile's push address, with which another system puts data into this one tile. The dialog makes the address, copies it,
// revokes it, and says when it was last used. Anyone who has the address can replace the tile's data, also what the people it
// is shared with see; the dialog says so before it makes one.

import { useId, useRef, useState } from 'react';
import type { Action } from '../parts/action.ts';
import { AskFirst } from '../parts/AskFirst.tsx';
import { CloseButton } from '../parts/CloseButton.tsx';
import { WithHint } from '../parts/Hint.tsx';
import { RefreshIcon, SpinnerIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { fullTime, relativeTime, useNow } from '../parts/hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { ask, useLoaded, type PushAddress, type WidgetReceives } from '../server/index.ts';
import { useWindow } from '../parts/windows.ts';
import { AddressField, addresses, AgreesToHealth, CreateAddress, FromAppleHealth, makeAddress, useAddressAction, whoeverHasIt } from './PushAddress.tsx';

async function revokeAddress(widget: string): Promise<void> {
  await ask('DELETE /api/widgets/{widget}/push-address', { widget });
  await addresses.load();
}

/** What a push is not. */
const dataNote = () => t('What arrives is only data. It never starts your AI and never counts as an instruction.');

interface Of {
  tile: string;
  title: string;
  /** What the tile's script takes of what is sent; none where it goes into the tile as it is. */
  receives?: WidgetReceives;
}

export function PushAddressDialog({ onClose, ...of }: Of & { onClose: () => void }) {
  const { tile, title, receives } = of;
  const ref = useRef<HTMLDialogElement>(null);
  const { value } = useLoaded(addresses);
  const act = useAddressAction(title);
  useWindow(ref);
  return (
    <dialog
      ref={ref}
      className="dialog push-dialog"
      aria-labelledby="push-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <WithHint
              about={t('Push address of “{title}”', { title })}
              hint={
                <>
                  <p>
                    {receives
                      ? t('Another system can send data to this tile. It posts JSON to this address, and the tile’s script works out what to show.')
                      : t('Another system can send this tile its data, such as a server with your training plan. It posts JSON to this address, and the tile shows it at once.')}
                  </p>
                  <p>{t('A new address replaces the old one at once. You can send 60 pushes a minute, 1 MB each.')}</p>
                  <p>{dataNote()}</p>
                </>
              }
            >
              <h2 id="push-title">{t('Push address of “{title}”', { title })}</h2>
            </WithHint>
          </div>
          <CloseButton onClick={() => ref.current?.close()} />
        </header>

        {!value ? (
          <LoadingRows />
        ) : value.widgets[tile] ? (
          <Address {...of} address={value.widgets[tile]} act={act} />
        ) : (
          <section className="dialog-part">
            <p className="share-hint">{whoeverHasIt(receives)}</p>
            <AgreesToHealth receives={receives} />
            <CreateAddress tile={tile} act={act} />
          </section>
        )}
        {act.error && (
          <p className="form-error" role="alert">
            {act.error}
          </p>
        )}
      </div>
    </dialog>
  );
}

function Address({ address: { url, lastUsed, createdAt }, tile, title, receives, act: { busy, run } }: Of & { address: PushAddress; act: Action }) {
  const now = useNow(30_000);
  const id = useId();
  const [asking, setAsking] = useState(false);
  return (
    <section className="dialog-part" aria-labelledby={id}>
      <h3 id={id} className="dialog-part-title">
        {t('Address')}
      </h3>
      <AddressField url={url} />
      <p className="share-hint">{whoeverHasIt(receives)}</p>
      <p className="push-used" data-testid="push-used">
        {lastUsed
          ? tx('Last used {when}.', { when: <span title={fullTime(lastUsed)}>{relativeTime(lastUsed, now)}</span> })
          : t('Not used yet.')}{' '}
        {tx('Made {when}.', { when: <span title={fullTime(createdAt)}>{relativeTime(createdAt, now)}</span> })}
      </p>
      {receives === 'apple-health' ? (
        <FromAppleHealth url={url} title={title} />
      ) : (
        /* i18n-ignore: a command */
        <code className="push-example">curl -X POST -H "Content-Type: application/json" --data @data.json {t('<address>')}</code>
      )}
      <div className="push-actions">
        <button type="button" className="button" disabled={busy !== null} onClick={() => void run(() => makeAddress(tile), 'replace')}>
          {busy === 'replace' ? <SpinnerIcon size={13} /> : <RefreshIcon size={13} />}
          {t('New address')}
        </button>
        <button type="button" className="button button-danger" disabled={busy !== null} aria-expanded={asking} onClick={() => setAsking(true)}>
          {t('Revoke')}
        </button>
      </div>
      {asking && (
        <AskFirst
          about={t('Revoke the push address?')}
          yes={t('Revoke')}
          busy={busy === 'revoke'}
          waits={busy !== null}
          onYes={() => void run(() => revokeAddress(tile).then(() => setAsking(false)), 'revoke')}
          onNo={() => setAsking(false)}
        >
          {t('Revoke the address? Anyone still using it will get an error.')}
        </AskFirst>
      )}
    </section>
  );
}
