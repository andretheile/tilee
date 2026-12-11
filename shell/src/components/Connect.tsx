// Server mode: "Connect" on a tile whose widget has a connect script, and its dialog. It follows the
// sign-in dialog (Agents.tsx), with one difference that the page
// must say plainly: the link comes from a script of the user's own widget, which an agent wrote, and
// not from the board or a vendor the board knows. So the dialog shows the link's host in large type
// before anything else, says where the link comes from, opens it only in a new tab without an
// opener, and shows nothing but an https address. What the user pastes back is encrypted here for
// the runner's one-time key, as a sign-in code is.

import { useEffect, useRef, useState } from 'react';
import type { BoardClient, ConnectView } from '../client.ts';
import { t } from '../i18n/index.ts';
import { AlertIcon, CheckIcon, CloseIcon, ExternalIcon, LockIcon, PlugIcon, SpinnerIcon } from './icons.tsx';
import { saidText, toldText } from '../i18n/said.ts';
import { useWaking, waitingWord } from './Waking.tsx';
import { settingsPlace } from '../settings-place.ts';

/** The host of an https link without a user name, or null: anything else is never shown or opened. */
function connectHost(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.hostname ? parsed.host : null;
  } catch {
    return null;
  }
}

/** The tile's button. */
export function ConnectButton({ name, title, widgetTitle, online, client }: { name: string; title: string; widgetTitle: string; online: boolean; client: BoardClient }) {
  return (
    <button
      type="button"
      className="tile-action tile-connect"
      aria-label={`${title}: ${widgetTitle}`}
      title={online ? t("{title}: runs the tile's connect script", { title }) : t('Your workspace is offline')}
      disabled={!online}
      onClick={() => void client.startConnect(name)}
    >
      <PlugIcon size={13} />
      <span className="tile-connect-label">{t('Connect')}</span>
    </button>
  );
}

export function ConnectDialog({ connect, client }: { connect: ConnectView; client: BoardClient }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState('');
  const host = connectHost(connect.url);
  const ended = connect.phase === 'done' || connect.phase === 'error';
  const wantsCode = connect.publicKey !== null || connect.phase === 'sending-code' || connect.phase === 'checking' || (connect.codeError !== null && !ended);
  const sending = connect.phase === 'sending-code' || connect.phase === 'checking';
  const secure = typeof globalThis.crypto?.subtle !== 'undefined';
  // A start sent while the workspace wakes waits for it at the hub, and says so.
  const waking = useWaking(client);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // A fresh key means the script asks (again): the field starts empty and gets the focus.
  const key = connect.publicKey?.x;
  useEffect(() => {
    if (!key) return;
    setCode('');
    ref.current?.querySelector<HTMLInputElement>('.connect-code-form input')?.focus();
  }, [key]);

  const close = () => ref.current?.close();

  return (
    <dialog
      ref={ref}
      className="dialog signin-dialog connect-dialog"
      aria-labelledby="connect-title"
      data-phase={connect.phase}
      // Escape and the close buttons cancel a connection in progress; the backdrop does nothing.
      onClose={() => client.closeConnect()}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="connect-title">{connect.title}</h2>
            <p className="dialog-lead">
              {t('Your tile “{title}” brings a script that connects it to a service. It runs in your workspace, and what it stores stays there.', {
                title: connect.widgetTitle,
              })}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label={ended ? t('Close') : t('Cancel connection')} onClick={close}>
            <CloseIcon size={14} />
          </button>
        </header>

        {!ended && !connect.url && !wantsCode && (
          <p className="signin-waiting" role="status" data-waiting={connect.phase === 'starting' && waking ? '' : undefined}>
            <SpinnerIcon size={13} />{' '}
            {connect.phase === 'starting' && waking ? waitingWord() : t('Starting the connect script of “{title}” in your workspace…', { title: connect.widgetTitle })}
          </p>
        )}

        {!ended && (connect.url || wantsCode) && (
          <ol className="signin-steps">
            {connect.url && (
              <li className="signin-step">
                <span className="signin-step-num" aria-hidden="true">
                  1
                </span>
                <div className="signin-step-body">
                  <p className="signin-step-title">{t('Open the page of the service')}</p>
                  {host ? (
                    <>
                      <div className="connect-link">
                        <p className="connect-host" data-testid="connect-host">
                          {host}
                        </p>
                        <p className="connect-origin">
                          <AlertIcon size={12} />{' '}
                          {t('This link comes from your own tile “{title}”, not from the board. Open it only if {host} is the service you want to connect.', {
                            title: connect.widgetTitle,
                            host,
                          })}
                        </p>
                        <code className="signin-url" title={connect.url}>
                          {connect.url}
                        </code>
                      </div>
                      {connect.note && (
                        <p className="connect-note">
                          <span className="connect-note-who">{t('The script says:')}</span> {connect.note}
                        </p>
                      )}
                      <a className="button button-primary signin-open" href={connect.url} target="_blank" rel="noopener noreferrer">
                        {t('Open {host}', { host })}
                        <ExternalIcon size={13} />
                      </a>
                    </>
                  ) : (
                    <p className="form-error" role="alert">
                      {t('The script showed a link that is not an https address, so it is not shown.')}
                    </p>
                  )}
                </div>
              </li>
            )}
            {wantsCode && (
              <li className="signin-step">
                <span className="signin-step-num" aria-hidden="true">
                  {connect.url ? 2 : 1}
                </span>
                <div className="signin-step-body">
                  <p className="signin-step-title">{connect.label ?? t('Paste what the service showed')}</p>
                  {secure ? (
                    <form
                      className="signin-code-form connect-code-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (code.trim() && connect.phase === 'need-code') void client.submitConnectCode(code);
                      }}
                    >
                      <input
                        className="input"
                        aria-label={connect.label ?? t('What the service showed')}
                        placeholder={t('Paste it here')}
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        maxLength={2000}
                        value={code}
                        disabled={connect.phase !== 'need-code'}
                        onChange={(e) => setCode(e.target.value)}
                      />
                      <button type="submit" className="button button-primary" disabled={connect.phase !== 'need-code' || !code.trim()}>
                        {sending && <SpinnerIcon size={13} />}
                        {sending ? t('Checking') : t('Continue')}
                      </button>
                    </form>
                  ) : (
                    <p className="form-error" role="alert">
                      {t('This page cannot encrypt here: open the board over https to paste it.')}
                    </p>
                  )}
                  {connect.codeError && (
                    <p className="form-error" role="alert">
                      {toldText(connect.codeError)}
                    </p>
                  )}
                  <p className="signin-note signin-where">
                    <LockIcon size={11} />{' '}
                    {t('What you paste is encrypted here in your browser so that only your workspace can read it; the hub passes it on unread, and the script gets it once.')}
                  </p>
                </div>
              </li>
            )}
          </ol>
        )}

        {!ended && connect.url && !wantsCode && host && (
          <p className="signin-waiting" role="status">
            <SpinnerIcon size={13} /> {t('Waiting for you to finish on {host}…', { host })}
          </p>
        )}
        {!ended && connect.phase === 'waiting' && wantsCode && (
          <p className="signin-waiting" role="status">
            <SpinnerIcon size={13} /> {t('Waiting for the script…')}
          </p>
        )}

        {ended && (
          <div className="signin-outcome" data-ok={connect.ok ? '' : undefined} role={connect.ok ? 'status' : 'alert'}>
            <span className="signin-outcome-icon">{connect.ok ? <CheckIcon size={16} /> : <AlertIcon size={16} />}</span>
            <div>
              <p className="signin-outcome-title">{connect.ok ? t('“{title}” is connected', { title: connect.widgetTitle }) : t('The connection did not finish')}</p>
              {/* The script's own words as they are; the runner's sentence in the page's language. */}
              {connect.message && <p className="signin-outcome-text">{saidText(connect.message, connect.messageSaid)}</p>}
              {connect.ok && <p className="signin-outcome-text">{t('What the script stored is listed in {place}.', { place: settingsPlace('secrets') })}</p>}
            </div>
          </div>
        )}

        <footer className="dialog-foot">
          {ended ? (
            <>
              {!connect.ok ? (
                <button type="button" className="button" onClick={() => void client.startConnect(connect.widget)}>
                  <PlugIcon size={13} /> {t('Try again')}
                </button>
              ) : (
                <span />
              )}
              <button type="button" className="button button-primary" onClick={close}>
                {t('Done')}
              </button>
            </>
          ) : (
            <>
              <span className="dialog-link">{t('The connection stops by itself after 10 minutes.')}</span>
              <button type="button" className="button" onClick={close}>
                {t('Cancel')}
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

