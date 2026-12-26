// The dialog of a tile's connect script (connect.ts). It follows the sign-in dialog (components/Agents.tsx), with one
// difference that the page must say plainly: the link comes from a script of the person's own tile, which an agent wrote,
// and not from the board or a vendor the board knows. So the dialog shows the link's host in large type before anything
// else, says where the link comes from, opens it only in a new tab without an opener, and shows nothing but an https
// address. What the person pastes back is encrypted here for the runner's one-time key, as a sign-in code is.

import { useEffect, useRef, useState } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { AlertIcon, CheckIcon, ExternalIcon, LockIcon, PlugIcon, SpinnerIcon } from '../components/icons.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { t } from '../i18n/index.ts';
import { saidText, toldText } from '../i18n/said.ts';
import { settingsPlace } from '../settings-place.ts';
import { shownConnect, shownTitle } from '../tile-names.ts';
import { useWindow } from '../windows.ts';
import { closeConnect, sendPasted, startConnect, useConnecting, type Connecting } from './connect.ts';
import { useSurroundings, useWaking } from './surroundings.ts';

/** The host of an https link without a user name, or null: anything else is never shown or opened. */
function connectHost(url: string): string | null {
  try {
    const { protocol, username, password, hostname, host } = new URL(url);
    return protocol === 'https:' && !username && !password && hostname ? host : null;
  } catch {
    return null;
  }
}

/** The script that is under way, over whatever page is open. */
export function ConnectScript() {
  const connect = useConnecting();
  return connect && <ConnectDialog key={connect.tile} connect={connect} />;
}

function ConnectDialog({ connect }: { connect: Connecting }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { widgets } = useSurroundings();
  // A start sent while the workspace wakes waits for it at the hub, and says so.
  const waking = useWaking() && connect.phase === 'starting';
  useWindow(ref);
  // A fresh key means the script asks (again): the field is an empty one, and gets the focus.
  const key = connect.publicKey?.x;
  useEffect(() => {
    if (key) ref.current?.querySelector<HTMLInputElement>('.connect-code-form input')?.focus();
  }, [key]);
  const close = () => ref.current?.close();
  const manifest = widgets[connect.tile]?.manifest;
  const title = shownTitle(manifest) ?? connect.tile;
  const { phase, url } = connect;
  const ended = phase === 'done' || phase === 'error';
  const asks = connect.publicKey !== null || phase === 'sending-code' || phase === 'checking' || connect.codeError !== null;
  const host = url === null ? null : connectHost(url);
  return (
    <dialog
      ref={ref}
      className="dialog signin-dialog connect-dialog"
      aria-labelledby="connect-title"
      data-phase={phase}
      // Escape and the close buttons cancel a connection in progress; the backdrop does nothing.
      onClose={closeConnect}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="connect-title">{shownConnect(manifest) ?? t('Connect {widget}', { widget: title })}</h2>
            <p className="dialog-lead">{t('Your tile “{title}” brings a script that connects it to a service. It runs for you alone, and what it stores is never shown here.', { title })}</p>
          </div>
          <CloseButton label={ended ? undefined : t('Cancel connection')} onClick={close} />
        </header>
        {ended ? (
          <Outcome connect={connect} title={title} />
        ) : url === null && !asks ? (
          <p className="signin-waiting" role="status" data-waiting={waking ? '' : undefined}>
            <SpinnerIcon size={13} /> {waking ? waitingWord() : t('Starting the connect script of “{title}”…', { title })}
          </p>
        ) : (
          <>
            <ol className="signin-steps">
              {url !== null && <LinkStep url={url} host={host} note={connect.note} title={title} />}
              {asks && <PasteStep key={key} n={url === null ? 1 : 2} connect={connect} />}
            </ol>
            {host !== null && !asks && <Waiting for={t('Waiting for you to finish on {host}…', { host })} />}
            {phase === 'waiting' && asks && <Waiting for={t('Waiting for the script…')} />}
          </>
        )}
        <footer className="dialog-foot">
          {ended ? (
            <>
              {connect.ok ? (
                <span />
              ) : (
                <button type="button" className="button" onClick={() => void startConnect(connect.tile)}>
                  <PlugIcon size={13} /> {t('Try again')}
                </button>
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

function Waiting({ for: what }: { for: string }) {
  return (
    <p className="signin-waiting" role="status">
      <SpinnerIcon size={13} /> {what}
    </p>
  );
}

/** The link that the script gave; `host` is null for one that is never shown. */
function LinkStep({ url, host, note, title }: { url: string; host: string | null; note: string | null; title: string }) {
  return (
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
                {t('This link comes from your own tile “{title}”, not from the board. Open it only if {host} is the service you want to connect.', { title, host })}
              </p>
              <code className="signin-url" title={url}>
                {url}
              </code>
            </div>
            {note && (
              <p className="connect-note">
                <span className="connect-note-who">{t('The script says:')}</span> {note}
              </p>
            )}
            <a className="button button-primary signin-open" href={url} target="_blank" rel="noopener noreferrer">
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
  );
}

function PasteStep({ n, connect: { phase, label, codeError } }: { n: number; connect: Connecting }) {
  const [code, setCode] = useState('');
  const sending = phase === 'sending-code' || phase === 'checking';
  const secure = typeof globalThis.crypto?.subtle !== 'undefined';
  return (
    <li className="signin-step">
      <span className="signin-step-num" aria-hidden="true">
        {n}
      </span>
      <div className="signin-step-body">
        <p className="signin-step-title">{label ?? t('Paste what the service showed')}</p>
        {secure ? (
          <form
            className="signin-code-form connect-code-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (code.trim()) void sendPasted(code);
            }}
          >
            <input
              className="input"
              aria-label={label ?? t('What the service showed')}
              placeholder={t('Paste it here')}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={2000}
              value={code}
              disabled={phase !== 'need-code'}
              onChange={(event) => setCode(event.target.value)}
            />
            <button type="submit" className="button button-primary" disabled={phase !== 'need-code' || !code.trim()}>
              {sending && <SpinnerIcon size={13} />}
              {sending ? t('Checking') : t('Continue')}
            </button>
          </form>
        ) : (
          <p className="form-error" role="alert">
            {t('This page cannot encrypt here: open the board over https to paste it.')}
          </p>
        )}
        {codeError && (
          <p className="form-error" role="alert">
            {toldText(codeError)}
          </p>
        )}
        <p className="signin-note signin-where">
          <LockIcon size={11} /> {t('What you paste is encrypted here in your browser; the server passes it on unread, and the script gets it once.')}
        </p>
      </div>
    </li>
  );
}

function Outcome({ connect: { ok, message, messageSaid }, title }: { connect: Connecting; title: string }) {
  return (
    <div className="signin-outcome" data-ok={ok ? '' : undefined} role={ok ? 'status' : 'alert'}>
      <span className="signin-outcome-icon">{ok ? <CheckIcon size={16} /> : <AlertIcon size={16} />}</span>
      <div>
        <p className="signin-outcome-title">{ok ? t('“{title}” is connected', { title }) : t('The connection did not finish')}</p>
        {/* The script's own words as they are; the runner's sentence in the page's language. */}
        {message && <p className="signin-outcome-text">{saidText(message, messageSaid)}</p>}
        {ok && <p className="signin-outcome-text">{t('What the script stored is listed in {place}.', { place: settingsPlace('secrets') })}</p>}
      </div>
    </div>
  );
}
