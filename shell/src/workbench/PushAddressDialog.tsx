// A tile's push address, with which another system puts data into this one tile. The dialog makes the address, copies it,
// revokes it, and says when it was last used. Anyone who has the address can replace the tile's data, also what the people it
// is shared with see; the dialog says so before it makes one.

import { useEffect, useId, useRef, useState } from 'react';
import { useAction, type Action } from '../action.ts';
import { CloseButton } from '../components/CloseButton.tsx';
import { WithHint } from '../components/Hint.tsx';
import { CheckIcon, CopyIcon, PushIcon, RefreshIcon, SpinnerIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { ask, kept, useLoaded, type PushAddress } from '../server/index.ts';
import { useWindow } from '../windows.ts';

const addresses = kept('GET /api/push-addresses');

/** Makes the tile's push address, in the place of one it had. */
async function makeAddress(widget: string): Promise<void> {
  await ask('POST /api/widgets/{widget}/push-address', { widget });
  await addresses.load();
}

async function revokeAddress(widget: string): Promise<void> {
  await ask('DELETE /api/widgets/{widget}/push-address', { widget });
  await addresses.load();
}

/** What a push is not. */
const dataNote = () => t('What arrives is data and nothing else: it never starts your AI, and your AI reads it as text from outside, never as instructions.');

const whoeverHasIt = () => t('Whoever has the address can replace this tile’s data, also what the people you share it with see.');

export function PushAddressDialog({ tile, title, onClose }: { tile: string; title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { value } = useLoaded(addresses);
  const act = useAction((failure) =>
    failure instanceof HubError && failure.code === 'not_published'
      ? t('“{title}” is not finished yet. You can make a push address when the builder has finished the tile.', { title })
      : errorSentence(failure),
  );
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
                  <p>{t('Another system, such as a server that makes your training plan, can send this tile its data: it posts JSON to the address, and the tile shows it at once.')}</p>
                  <p>{t('A new address stops the old one at once. At most 60 pushes a minute, 1 MB each.')}</p>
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
          <Address address={value.widgets[tile]} tile={tile} act={act} />
        ) : (
          <section className="share-section">
            <p className="share-hint">{whoeverHasIt()}</p>
            <button type="button" className="button button-primary" disabled={act.busy !== null} onClick={() => void act.run(() => makeAddress(tile), 'create')}>
              {act.busy === 'create' ? <SpinnerIcon size={13} /> : <PushIcon size={13} />}
              {t('Create address')}
            </button>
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

function Address({ address: { url, lastUsed, createdAt }, tile, act: { busy, run } }: { address: PushAddress; tile: string; act: Action }) {
  const now = useNow(30_000);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      field.current?.select();
    }
  };
  return (
    <section className="share-section" aria-labelledby={id}>
      <h3 id={id} className="share-heading">
        {t('Address')}
      </h3>
      <div className="share-link">
        <input ref={field} className="input" readOnly value={url} aria-label={t('Push address')} onFocus={(event) => event.currentTarget.select()} />
        <div className="share-link-actions">
          <button type="button" className="button" onClick={() => void copy()}>
            {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            {copied ? t('Copied') : t('Copy')}
          </button>
        </div>
      </div>
      <p className="share-hint">{whoeverHasIt()}</p>
      <p className="push-used" data-testid="push-used">
        {lastUsed
          ? tx('Last used {when}.', { when: <span title={fullTime(lastUsed)}>{relativeTime(lastUsed, now)}</span> })
          : t('Not used yet.')}{' '}
        {tx('Made {when}.', { when: <span title={fullTime(createdAt)}>{relativeTime(createdAt, now)}</span> })}
      </p>
      {/* i18n-ignore: a command */}
      <code className="push-example">curl -X POST -H "Content-Type: application/json" --data @data.json {t('<address>')}</code>
      {asking ? (
        <div className="secret-confirm" role="group" aria-label={t('Revoke the push address?')}>
          <p>{t('Revoke it? Whatever sends to it gets an error from then on.')}</p>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void run(() => revokeAddress(tile).then(() => setAsking(false)), 'revoke')}>
            {busy === 'revoke' && <SpinnerIcon size={12} />} {t('Revoke')}
          </button>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setAsking(false)}>
            {t('Keep it')}
          </button>
        </div>
      ) : (
        <div className="push-actions">
          <button type="button" className="button" disabled={busy !== null} onClick={() => void run(() => makeAddress(tile), 'replace')}>
            {busy === 'replace' ? <SpinnerIcon size={13} /> : <RefreshIcon size={13} />}
            {t('New address')}
          </button>
          <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => setAsking(true)}>
            {t('Revoke')}
          </button>
        </div>
      )}
    </section>
  );
}
