// Server mode: a tile's menu, and in it "Push address": an address
// with which another system puts data into this one widget. The dialog makes the address, copies
// it, revokes it, and says when it was last used. Anyone who has the address can replace the
// widget's data, also what the people it is shared with see; the dialog says so before it makes one.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { PublishedFrom } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { fullTime, relativeTime, useDismiss, useNoHover, useNow, useOnScreen } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { updateLabel } from './TileUpdate.tsx';
import { CheckIcon, CloseIcon, CopyIcon, DownloadIcon, ExpandIcon, HistoryIcon, MoreIcon, OfferIcon, PlugIcon, PushIcon, RefreshIcon, ShareIcon, SpinnerIcon, WrenchIcon } from './icons.tsx';

/**
 * The "…" button of a tile and its menu. The menu is drawn over the page, not inside the tile,
 * which clips what is outside it; it closes on a scroll or a resize, which would move the button.
 */
/**
 * `notes`: what the tile's bar shows only on hover or focus (how current it is, who sees it), as lines;
 * `onRefresh` and `onShare`: the bar's own actions, here only on a screen without hover,
 * where the bar shows this menu alone; `onHistory`: the widget's own history, where its push address
 * is too;
 * `onSetup`: brings the tile's set-up card back, while one of its steps is open; `onHome`: what of
 * a tile runs at the person's connector, and their yes to it; `onUpdate`: the update of a taken tile
 * whose source has a newer version, only then; `places`: where the tile stands, its folder's commands
 * ("Put into folder…", "Take out of …", "Show on the cover"), wherever the board can be arranged.
 */
export function TileMenu({
  title,
  places = [],
  notes = [],
  onFull,
  onRefresh,
  onShare,
  onHistory,
  onOffer,
  onSetup,
  onHome,
  onUpdate,
  published,
}: {
  title: string;
  places?: readonly TileMenuEntry[];
  notes?: readonly string[];
  /** Opens the tile as large as the window: here only on a screen without hover, as the bar's other actions. */
  onFull?: () => void;
  onRefresh?: TileRefresh;
  onShare?: () => void;
  onHistory?: () => void;
  onOffer?: () => void;
  onSetup?: () => void;
  onHome?: () => void;
  /** The tile's source has a newer version: its number (null for a starter), and the update's dialog. */
  onUpdate?: { to: number | null; open: () => void };
  published?: PublishedFrom | null;
}) {
  const [at, setAt] = useState<{ top: number; above: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setAt(null), []);
  const noHover = useNoHover();
  const toggle = () => {
    if (at) return close();
    const rect = button.current?.getBoundingClientRect();
    if (rect) setAt({ top: rect.bottom + 6, above: rect.top, right: Math.max(8, window.innerWidth - rect.right) });
  };
  return (
    <div className="tile-menu" data-open={at ? '' : undefined}>
      <button
        ref={button}
        type="button"
        className="tile-action tile-menu-button"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={t('More for {title}', { title })}
        title={t('More')}
        onClick={toggle}
      >
        <MoreIcon size={14} />
      </button>
      {at &&
        createPortal(
          <TileMenuPopover
            ref={ref}
            at={at}
            title={title}
            onClose={close}
            onEscape={() => (close(), button.current?.focus())}
            notes={notes}
            // Each opens a dialog or changes the board: the focus goes back to this button first.
            places={places.map((entry) => ({ ...entry, run: () => (button.current?.focus(), entry.run()) }))}
            onFull={noHover ? onFull : undefined}
            onRefresh={noHover ? onRefresh : undefined}
            // The dialog it opens gives the focus back to what had it: this button, not the menu that is gone.
            onShare={noHover && onShare ? () => (button.current?.focus(), onShare()) : undefined}
            // The dialog it opens gives the focus back to what had it: this button, not the menu that is gone.
            onHistory={onHistory && (() => (button.current?.focus(), onHistory()))}
            onOffer={onOffer && (() => (button.current?.focus(), onOffer()))}
            onSetup={onSetup}
            onHome={onHome && (() => (button.current?.focus(), onHome()))}
            onUpdate={onUpdate && { to: onUpdate.to, open: () => (button.current?.focus(), onUpdate.open()) }}
            published={published ?? null}
          />,
          // Over the page, or, in an opened tile's sheet, in the sheet, outside which the page is inert.
          button.current?.closest('dialog') ?? document.body,
        )}
    </div>
  );
}

/** A command of the tile's menu about where it stands: its words, its sign, and what it does. */
export interface TileMenuEntry {
  key: string;
  label: string;
  icon: React.ReactNode;
  /** It opens a dialog. */
  dialog?: boolean;
  run: () => void;
}

/** Runs the tile's script or routine now, from its menu. */
export interface TileRefresh {
  label: string;
  disabled: boolean;
  run: () => void;
}

interface PopoverProps {
  ref: React.RefObject<HTMLDivElement | null>;
  at: { top: number; above: number; right: number };
  title: string;
  onClose: () => void;
  /** Escape: closed, and the focus back on the menu's button. */
  onEscape: () => void;
  notes: readonly string[];
  places: readonly TileMenuEntry[];
  onFull?: () => void;
  onRefresh?: TileRefresh;
  onShare?: () => void;
  onHistory?: () => void;
  onOffer?: () => void;
  onSetup?: () => void;
  onHome?: () => void;
  onUpdate?: { to: number | null; open: () => void };
  /** The source that published this widget or site, and its word. */
  published: PublishedFrom | null;
}

function TileMenuPopover({ ref, at, title, onClose, onEscape, notes, places, onFull, onRefresh, onShare, onHistory, onOffer, onSetup, onHome, onUpdate, published }: PopoverProps) {
  useDismiss(ref, onClose, '.tile-menu-button', onEscape);
  useOnScreen(ref, at);
  useEffect(() => ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus(), [ref]);
  useEffect(() => {
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  return (
    <div className="menu tile-menu-popover" role="menu" aria-label={t('More for {title}', { title })} ref={ref} style={{ top: at.top, right: at.right }}>
      {/* Lines, not items: how current the tile is and who sees it. */}
      {notes.map((note) => (
        <p key={note} className="menu-note" role="none" data-testid="tile-note">
          {note}
        </p>
      ))}
      {published && (
        // A line, not an item: it says where this comes from, and the history holds each publish.
        <p className="menu-note" role="none" data-testid="tile-published">
          {t('Published by {source}, {version}', { source: published.source, version: published.version })}
        </p>
      )}
      {places.map((entry) => (
        <button
          key={entry.key}
          type="button"
          role="menuitem"
          className="menu-item"
          data-place={entry.key}
          aria-haspopup={entry.dialog ? 'dialog' : undefined}
          onClick={() => {
            onClose();
            entry.run();
          }}
        >
          {entry.icon}
          {entry.label}
        </button>
      ))}
      {onFull && (
        // On a phone an opened tile is the whole screen anyway: there this entry does not show (styles.css).
        <button
          type="button"
          role="menuitem"
          className="menu-item menu-item-full"
          onClick={() => {
            onClose();
            onFull();
          }}
        >
          <ExpandIcon size={14} />
          {t('Open in full screen')}
        </button>
      )}
      {onRefresh && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          disabled={onRefresh.disabled}
          onClick={() => {
            onClose();
            onRefresh.run();
          }}
        >
          <RefreshIcon size={14} />
          {onRefresh.label}
        </button>
      )}
      {onShare && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => {
            onClose();
            onShare();
          }}
        >
          <ShareIcon size={14} />
          {t('Share')}
        </button>
      )}
      {onSetup && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => {
            onClose();
            onSetup();
          }}
        >
          <WrenchIcon size={14} />
          {t('Set-up')}
        </button>
      )}
      {onHome && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => {
            onClose();
            onHome();
          }}
        >
          <PlugIcon size={14} />
          {t('At home')}
        </button>
      )}
      {onUpdate && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          data-testid="tile-update-item"
          onClick={() => {
            onClose();
            onUpdate.open();
          }}
        >
          <DownloadIcon size={14} />
          {updateLabel(onUpdate.to)}
        </button>
      )}
      {onHistory && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => {
            onClose();
            onHistory();
          }}
        >
          <HistoryIcon size={14} />
          {t('History')}
        </button>
      )}
      {onOffer && (
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => {
            onClose();
            onOffer();
          }}
        >
          <OfferIcon size={14} />
          {t('Offer to the gallery')}
        </button>
      )}
    </div>
  );
}

/** What a push is not. */
function dataNote(): string {
  return t('What arrives is data and nothing else: it never starts your agent, and your agent reads it as text from outside, never as instructions.');
}

export function PushAddressDialog({ name, title, client, onClose }: { name: string; title: string; client: BoardClient; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [busy, setBusy] = useState<'create' | 'replace' | 'revoke' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const now = useNow(30_000);
  const loaded = state.pushAddresses;
  const address = loaded?.widgets[name] ?? null;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    void client.loadPushAddresses();
  }, [client]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const run = async (key: 'create' | 'replace' | 'revoke', action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
      setConfirmRevoke(false);
    } catch (failure) {
      setError(
        failure instanceof HubError && failure.code === 'not_published'
          ? t('“{title}” is not in your published board yet. A push address can be made once your agent has committed the tile.', { title })
          : errorSentence(failure),
      );
    } finally {
      setBusy(null);
    }
  };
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
            <h2 id="push-title">{t('Push address of “{title}”', { title })}</h2>
            <p className="dialog-lead">
              {t('Another system, such as a server that makes your training plan, can send this tile its data: it posts JSON to the address, and the tile shows it at once.')}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>

        {!loaded ? (
          <p className="share-hint">{t('Loading…')}</p>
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
                <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void run('revoke', () => client.revokePushAddress(name))}>
                  {busy === 'revoke' && <SpinnerIcon size={12} />} {t('Revoke')}
                </button>
                <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setConfirmRevoke(false)}>
                  {t('Keep it')}
                </button>
              </div>
            ) : (
              <div className="push-actions">
                <button type="button" className="button" disabled={busy !== null} onClick={() => void run('replace', () => client.createPushAddress(name))}>
                  {busy === 'replace' ? <SpinnerIcon size={13} /> : <RefreshIcon size={13} />}
                  {t('New address')}
                </button>
                <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => setConfirmRevoke(true)}>
                  {t('Revoke')}
                </button>
              </div>
            )}
            <p className="share-hint">
              {t('Anyone who has the address can replace this tile’s data, also what the people you share it with see: keep it like a password. A new address stops the old one at once. At most 60 pushes a minute, 1 MB each.')}
            </p>
            <p className="share-hint">{dataNote()}</p>
          </section>
        ) : (
          <section className="share-section">
            <p className="share-hint">
              {t('This tile has no push address. Anyone who has one can replace the tile’s data, also what the people you share it with see, so make one only for a system you trust.')}
            </p>
            <p className="share-hint">{dataNote()}</p>
            <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => void run('create', () => client.createPushAddress(name))}>
              {busy === 'create' ? <SpinnerIcon size={13} /> : <PushIcon size={13} />}
              {t('Make a push address')}
            </button>
          </section>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <span />
          <button type="button" className="button button-primary" onClick={() => ref.current?.close()}>
            {t('Done')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
