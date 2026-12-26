// Server mode: a tile's push address, with which another system puts data into this one widget. The dialog
// makes the address, copies it, revokes it, and says when it was last used. Anyone who has the address can
// replace the widget's data, also what the people it is shared with see; the dialog says so before it makes one.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAction } from '../action.ts';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { useWindow } from '../windows.ts';
import { CloseButton } from './CloseButton.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { WithHint } from './Hint.tsx';
import { CheckIcon, CopyIcon, PushIcon, RefreshIcon, SpinnerIcon } from './icons.tsx';

/** What a push is not. */
function dataNote(): string {
  return t('What arrives is data and nothing else: it never starts your AI, and your AI reads it as text from outside, never as instructions.');
}

export function PushAddressDialog({ name, title, client, onClose }: { name: string; title: string; client: BoardClient; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const { busy, error, run } = useAction((failure) =>
    failure instanceof HubError && failure.code === 'not_published'
      ? t('“{title}” is not finished yet. You can make a push address when the builder has finished the tile.', { title })
      : errorSentence(failure),
  );
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const now = useNow(30_000);
  const loaded = state.pushAddresses;
  const address = loaded?.widgets[name] ?? null;

  useWindow(ref);
  useEffect(() => {
    void client.loadPushAddresses();
  }, [client]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const change = (key: 'create' | 'replace' | 'revoke', action: () => Promise<unknown>) =>
    run(async () => {
      await action();
      setConfirmRevoke(false);
    }, key);
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      ref.current?.querySelector<HTMLInputElement>('.share-link input')?.select();
    }
  };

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

        {!loaded ? (
          <LoadingRows />
        ) : address ? (
          <section className="share-section" aria-labelledby="push-address">
            <h3 id="push-address" className="share-heading">
              {t('Address')}
            </h3>
            <div className="share-link">
              <input className="input" readOnly value={address.url} aria-label={t('Push address')} onFocus={(event) => event.currentTarget.select()} />
              <div className="share-link-actions">
                <button type="button" className="button" onClick={() => void copy(address.url)}>
                  {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  {copied ? t('Copied') : t('Copy')}
                </button>
              </div>
            </div>
            <p className="share-hint">{t('Whoever has the address can replace this tile’s data, also what the people you share it with see.')}</p>
            <p className="push-used" data-testid="push-used">
              {address.lastUsed
                ? tx('Last used {when}.', { when: <span title={fullTime(address.lastUsed)}>{relativeTime(address.lastUsed, now)}</span> })
                : t('Not used yet.')}{' '}
              {tx('Made {when}.', { when: <span title={fullTime(address.createdAt)}>{relativeTime(address.createdAt, now)}</span> })}
            </p>
            {/* i18n-ignore: a command */}
            <code className="push-example">curl -X POST -H "Content-Type: application/json" --data @data.json {t('<address>')}</code>
            {confirmRevoke ? (
              <div className="secret-confirm" role="group" aria-label={t('Revoke the push address?')}>
                <p>{t('Revoke it? Whatever sends to it gets an error from then on.')}</p>
                <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void change('revoke', () => client.revokePushAddress(name))}>
                  {busy === 'revoke' && <SpinnerIcon size={12} />} {t('Revoke')}
                </button>
                <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setConfirmRevoke(false)}>
                  {t('Keep it')}
                </button>
              </div>
            ) : (
              <div className="push-actions">
                <button type="button" className="button" disabled={busy !== null} onClick={() => void change('replace', () => client.createPushAddress(name))}>
                  {busy === 'replace' ? <SpinnerIcon size={13} /> : <RefreshIcon size={13} />}
                  {t('New address')}
                </button>
                <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => setConfirmRevoke(true)}>
                  {t('Revoke')}
                </button>
              </div>
            )}
          </section>
        ) : (
          <section className="share-section">
            <p className="share-hint">{t('Whoever has the address can replace this tile’s data, also what the people you share it with see.')}</p>
            <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => void change('create', () => client.createPushAddress(name))}>
              {busy === 'create' ? <SpinnerIcon size={13} /> : <PushIcon size={13} />}
              {t('Create address')}
            </button>
          </section>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}      </div>
    </dialog>
  );
}
