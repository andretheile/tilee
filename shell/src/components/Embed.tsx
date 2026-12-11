// Embed tiles: a page of another site in a frame. The shell frames it only
// when the widget's owner allowed its host, and only when this load's policy lists that host (the
// hub makes the policy per page, static.ts); otherwise the tile says why, and what to do.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EmbedInfo } from '@tilee/hub/shared';
import { errorSentence, loadedFrameHosts } from '../client.ts';
import { guardFrame } from '../focus-guard.ts';
import { t, tx } from '../i18n/index.ts';
import { CloseIcon, FrameIcon, ReloadIcon, SpinnerIcon } from './icons.tsx';
import { FrameStopped, useInUse } from './WidgetFrame.tsx';

/** Whether this load's policy lets the frame in; true where no policy says (dev mode). */
function frameAllowed(host: string): boolean {
  const hosts = loadedFrameHosts();
  return hosts === null || hosts.has(host);
}

/**
 * The frame. Scripts, the embedded site's own origin, forms and popups are allowed; it gets no
 * referrer, no camera or microphone, and no way to reach the board: it is another origin. Like a
 * widget, it has the keyboard only after the person's own action:
 * another site could otherwise read what is typed into the page.
 */
function EmbedFrame({ embed, title, foreign = false }: { embed: EmbedInfo; title: string; foreign?: boolean }) {
  const [stopped, setStopped] = useState(false);
  const [shown, setShown] = useState(0);
  if (stopped) return <FrameStopped onShowAgain={() => (setStopped(false), setShown((n) => n + 1))} />;
  // "Show it again" is no pass: the frame comes back and gets the keyboard only as any frame does.
  return <EmbedDocument key={shown} embed={embed} title={title} foreign={foreign} onTookKeyboard={() => setStopped(true)} />;
}

function EmbedDocument({ embed, title, foreign, onTookKeyboard }: { embed: EmbedInfo; title: string; foreign: boolean; onTookKeyboard: () => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [isForeign] = useState(foreign);
  const use = useInUse(isForeign, title, box, ref);
  const decideRef = useRef(use.decide);
  const took = useRef(onTookKeyboard);
  took.current = onTookKeyboard;
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    return guardFrame(frame, { decide: decideRef.current(), onStopped: () => took.current() });
  }, []);
  const frameElement = (
    <iframe
      ref={ref}
      inert={use.inert}
      className="widget-frame embed-frame"
      src={embed.url}
      title={title}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
      referrerPolicy="no-referrer"
      allow=""
      loading="lazy"
      data-embed-frame={embed.host}
    />
  );
  if (!isForeign) return frameElement;
  return (
    <div ref={box} className="frame-box" data-in-use={use.open ? '' : undefined}>
      {use.cover}
      {frameElement}
    </div>
  );
}

/** An embed tile's body: the frame, or why there is none. */
export function EmbedBody({
  embed,
  title,
  owner,
  onAllow,
  foreign = !owner,
}: {
  embed: EmbedInfo;
  title: string;
  owner: boolean;
  onAllow?: () => void;
  /** Another account's: used only after a press on its tile. */
  foreign?: boolean;
}) {
  if (!embed.allowed) {
    return (
      <div className="tile-notice embed-waiting" role="status">
        <span className="tile-notice-icon">
          <FrameIcon size={15} />
        </span>
        <p className="tile-notice-heading">{owner ? t('Waiting for your consent') : t('Not shown')}</p>
        <p className="tile-notice-text">
          {owner
            ? tx('This tile shows a page of {host}. It appears once you allow that site.', { host: <strong className="embed-host">{embed.host}</strong> })
            : tx('This tile shows a page of {host}. Its owner has not allowed that site.', { host: <strong className="embed-host">{embed.host}</strong> })}
        </p>
        {owner && onAllow && (
          <button type="button" className="button button-small" onClick={onAllow}>
            {t('Allow {host}…', { host: embed.host })}
          </button>
        )}
      </div>
    );
  }
  if (!frameAllowed(embed.host)) {
    // The host was allowed after this page loaded: the policy of this load does not list it yet.
    return (
      <div className="tile-notice" role="status">
        <span className="tile-notice-icon">
          <FrameIcon size={15} />
        </span>
        <p className="tile-notice-heading">{t('Reload to show it')}</p>
        <p className="tile-notice-text">{tx('{host} was allowed after this page opened.', { host: <strong className="embed-host">{embed.host}</strong> })}</p>
        <button type="button" className="button button-small" onClick={() => window.location.reload()}>
          <ReloadIcon size={13} /> {t('Reload')}
        </button>
      </div>
    );
  }
  return <EmbedFrame embed={embed} title={title} foreign={foreign} />;
}

/** The note in an embed's tile bar: where it comes from, and why it may stay empty. */
export function EmbedNote({ embed }: { embed: EmbedInfo }) {
  const text = t('Shows {url}. If this tile stays empty, {host} does not allow being shown inside another page; the board cannot tell.', { url: embed.url, host: embed.host });
  return (
    <span className="tile-embed-note" title={text} aria-label={text} role="note">
      <FrameIcon size={13} />
      <span className="tile-embed-host">{embed.host}</span>
    </span>
  );
}

/** Asks before an account allows a host: the site sees everyone who sees the tile. */
export function EmbedConsentDialog({ embed, allow, onClose }: { embed: EmbedInfo; allow: (host: string) => Promise<void>; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await allow(embed.host);
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className="dialog embed-dialog"
      aria-labelledby="embed-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="embed-title">{t('Show {host} on your board?', { host: embed.host })}</h2>
            <p className="dialog-lead">{t('A tile of yours shows a page of another site.')}</p>
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        <p className="embed-address">
          <FrameIcon size={14} />
          <span>{embed.url}</span>
        </p>
        <ul className="embed-facts">
          <li>
            {tx('{host} sees the address of everyone who sees this tile: you, the people you share it with, and the visitors of your page when it is on your page.', {
              host: <strong>{embed.host}</strong>,
            })}
          </li>
          <li>{t('It runs its own scripts inside the tile and can keep its own cookies there. It cannot reach your board, your data or your other tiles.')}</li>
          <li>{t('Your agent can add embeds, but only you can allow a site. You can take it back in the same way.')}</li>
        </ul>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('Cancel')}
          </button>
          <button type="button" className="button button-primary" disabled={busy} onClick={() => void confirm()}>
            {busy && <SpinnerIcon size={13} />}
            {t('Allow {host}', { host: embed.host })}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
