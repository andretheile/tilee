// Server mode: a tile's menu, and in it "Push address": an address
// with which another system puts data into this one widget. The dialog makes the address, copies
// it, revokes it, and says when it was last used. Anyone who has the address can replace the
// widget's data, also what the people it is shared with see; the dialog says so before it makes one.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { PublishedFrom } from '../shared/index.ts';
import { useAction } from '../action.ts';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { TileMenuPopover, type TileMenuEntry } from '../parts/TileMenuPopover.tsx';
import { useWindow } from '../windows.ts';
import { CloseButton } from './CloseButton.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { updateLabel } from './TileUpdate.tsx';
import { WithHint } from './Hint.tsx';
import { ChatIcon, CheckIcon, CopyIcon, DownloadIcon, ExternalIcon, HelpIcon, HistoryIcon, JobIcon, MoreIcon, PaperclipIcon, PencilIcon, PhoneIcon, PlugIcon, PushIcon, RefreshIcon, SettingsIcon, ShareIcon, SpinnerIcon, TermsIcon, UsersIcon, WrenchIcon } from './icons.tsx';

/**
 * The "…" button of a tile and its menu, which holds everything there is to do with the tile; its bar
 * keeps only this button and full screen. The menu is drawn over the page, not inside the tile, which
 * clips what is outside it; it closes on a scroll or a resize, which would move the button.
 *
 * `notes`: how current the tile is and who sees it, as lines; `site`: a site's public address, opened
 * as a page; `onRefresh`: runs its script or routine now; `onChat`: opens the chat about the tile (or
 * the folder, in a folder's menu), where it can have one; `onFile`: chooses a file whose contents the
 * assistant reads for the tile; `onChange`: the builder's chat with a request for this tile begun;
 * `onScript`: the form of a script of the person's own;
 * `onAsk`: the window that asks the people who have the tile, for whoever may; `onJobs`: its list of jobs, under this
 * button; `connect`: its connect script; `onSetup`: brings the tile's set-up card back, while one of
 * its steps is open; `onProjectSettings`: the settings of the project the tile names, at its card
 * under Settings, Projects, where its package declares some; `onHome`: what of a tile runs at the person's connector, and their yes to it;
 * `onUpdate`: the update of a taken tile whose source has a newer version, only then; `onKnows`:
 * what the tile's assistant knows, by the name of its tile or folder, on the person's own board; `onHistory`: the
 * widget's own history, where its push address is too; `phone`: the person's switch that sends the
 * tile's lines in Today to their phone too, while Telegram is paired; `news`: their switch for the line
 * that says what others changed, where others may change the tile; `places`: where the tile stands (its
 * folder's commands, arranging the page it is on, off the board), wherever the board can be arranged.
 *
 * The entries stand in groups: what is in the tile, who has it, where it stands. A menu of more than
 * MENU_MOST entries keeps the ones seldom needed (`rare`) behind "More…", in place of the others, so
 * that on a phone each of its two halves can be read at once.
 */
export function TileMenu({
  title,
  notes = [],
  published,
  site,
  onRefresh,
  onChat,
  onFile,
  onChange,
  onScript,
  onShare,
  onAsk,
  phone,
  news,
  onJobs,
  connect,
  onSetup,
  onProjectSettings,
  onHome,
  onUpdate,
  onKnows,
  onHistory,
  places = [],
  inHead = false,
}: {
  title: string;
  notes?: readonly string[];
  published?: PublishedFrom | null;
  site?: string;
  onRefresh?: TileRefresh;
  onChat?: () => void;
  onFile?: () => void;
  onChange?: () => void;
  onScript?: Omit<TileRefresh, 'label'>;
  onShare?: () => void;
  onAsk?: () => void;
  phone?: TilePhone;
  news?: TileSwitch;
  onJobs?: (button: HTMLElement) => void;
  connect?: TileRefresh;
  onSetup?: () => void;
  onProjectSettings?: () => void;
  onHome?: () => void;
  /** The tile's source has a newer version: its number (null for a starter), and the update's dialog. */
  onUpdate?: { to: number | null; open: () => void };
  /** What the assistant of the tile, or of its folder, or the board's knows: the entry's words, and the window. */
  onKnows?: { label: string; open: () => void };
  onHistory?: () => void;
  places?: readonly TileMenuEntry[];
  /** Beside a folder's name in the page's head, not in a tile's bar: a button that always shows. */
  inHead?: boolean;
}) {
  const [at, setAt] = useState<{ top: number; above: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setAt(null), []);
  const toggle = () => {
    if (at) return close();
    const rect = button.current?.getBoundingClientRect();
    if (rect) setAt({ top: rect.bottom + 6, above: rect.top, right: Math.max(8, window.innerWidth - rect.right) });
  };
  // What opens a dialog or changes the board gives the focus back to this button first: the dialog
  // gives it back to what had it, which is this button, not the menu that is gone.
  const back = (run: () => void) => () => (button.current?.focus(), run());
  const inside: TileMenuEntry[] = [
    ...(site ? [{ key: 'site', label: t('Open as a page'), icon: <ExternalIcon size={14} />, href: site, title: site.replace(/^https?:\/\//, ''), run: () => {} }] : []),
    ...(onRefresh ? [{ key: 'refresh', label: onRefresh.label, icon: <RefreshIcon size={14} />, disabled: onRefresh.disabled, title: onRefresh.title, run: onRefresh.run }] : []),
    // Both only while there is something to do: a newer version, a step of the set-up.
    ...(onUpdate ? [{ key: 'update', label: updateLabel(onUpdate.to), icon: <DownloadIcon size={14} />, dialog: true, run: back(onUpdate.open) }] : []),
    ...(onSetup ? [{ key: 'setup', label: t('Set-up'), icon: <WrenchIcon size={14} />, run: onSetup }] : []),
    ...(onChat ? [{ key: 'chat', label: t('Chat about {title}', { title }), icon: <ChatIcon size={14} />, run: back(onChat) }] : []),
    // The device's own window for files, none of the page's.
    ...(onFile ? [{ key: 'file', label: t('Add from a file…'), icon: <PaperclipIcon size={14} />, run: back(onFile) }] : []),
    ...(onChange ? [{ key: 'change', label: t('Change this tile…'), icon: <PencilIcon size={14} />, title: t('Tell the builder in the chat what should be different'), run: back(onChange) }] : []),
    ...(onScript ? [{ key: 'script', label: t('Change the script…'), icon: <PencilIcon size={14} />, dialog: true, disabled: onScript.disabled, title: onScript.title, run: back(onScript.run) }] : []),
    ...(onJobs ? [{ key: 'jobs', label: t('Jobs'), icon: <JobIcon size={14} />, dialog: true, rare: true, run: () => button.current && onJobs(button.current) }] : []),
    ...(connect ? [{ key: 'connect', label: connect.label, icon: <PlugIcon size={14} />, dialog: true, rare: true, disabled: connect.disabled, title: connect.title, run: back(connect.run) }] : []),
    ...(onProjectSettings ? [{ key: 'project-settings', label: t('Settings of the project'), icon: <SettingsIcon size={14} />, dialog: true, rare: true, run: back(onProjectSettings) }] : []),
    ...(onHome ? [{ key: 'home', label: t('At home'), icon: <PlugIcon size={14} />, dialog: true, rare: true, run: back(onHome) }] : []),
    ...(onKnows ? [{ key: 'knows', label: onKnows.label, icon: <TermsIcon size={14} />, dialog: true, rare: true, run: back(onKnows.open) }] : []),
    ...(onHistory ? [{ key: 'history', label: t('History'), icon: <HistoryIcon size={14} />, dialog: true, rare: true, run: back(onHistory) }] : []),
  ];
  const people: TileMenuEntry[] = [
    ...(onShare ? [{ key: 'share', label: t('Share'), icon: <ShareIcon size={14} />, dialog: true, run: back(onShare) }] : []),
    ...(onAsk ? [{ key: 'ask', label: t('Ask the others…'), icon: <HelpIcon size={14} />, dialog: true, run: back(onAsk) }] : []),
    // Beside Share: who else gets what the tile says. A switch, which the menu shows on or off.
    ...(phone
      ? [
          {
            key: 'phone',
            label: t('Also send its Today lines to my phone'),
            icon: <PhoneIcon size={14} />,
            checked: phone.on,
            rare: true,
            title: t('Each line this tile says in Today comes to your phone when its time begins: to your Telegram chat and as a notification on your devices, wherever you set them up.'),
            run: phone.toggle,
          },
        ]
      : []),
    ...(news
      ? [
          {
            key: 'news',
            label: t('Say what others changed'),
            icon: <UsersIcon size={14} />,
            checked: news.on,
            rare: true,
            title: t('A line under the title says how many things others changed since you last looked. Only you see it.'),
            run: news.toggle,
          },
        ]
      : []),
  ];
  const groups = [inside, people, places.map((entry) => ({ ...entry, run: back(entry.run) }))].filter((group) => group.length > 0);
  // A day's limit held a line of it back: said under its notes.
  const lines = phone?.on && phone.held ? [...notes, t('Phone: today’s limit is reached. Its further lines today stay on the board.')] : notes;
  if (groups.length === 0 && lines.length === 0 && !published) return null;
  return (
    <div className="tile-menu" data-open={at ? '' : undefined}>
      <button
        ref={button}
        type="button"
        className={inHead ? 'icon-button tile-menu-button' : 'tile-action tile-menu-button'}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={t('More for {title}', { title })}
        title={t('More')}
        onClick={toggle}
      >
        <MoreIcon size={inHead ? 16 : 14} />
      </button>
      {at &&
        createPortal(
          <TileMenuPopover
            ref={ref}
            at={at}
            title={title}
            onClose={close}
            onEscape={() => (close(), button.current?.focus())}
            notes={lines}
            published={published ?? null}
            groups={groups}
          />,
          // Over the page, or, in an opened tile's sheet, in the sheet, outside which the page is inert.
          button.current?.closest('dialog') ?? document.body,
        )}
    </div>
  );
}

/** A switch in the menu that is the person's own for the tile. */
export interface TileSwitch {
  on: boolean;
  toggle: () => void;
}

/** The switch that sends a tile's lines in Today to the person's phone too. */
export interface TilePhone extends TileSwitch {
  /** A day's limit held one of its lines back today. */
  held: boolean;
}

/** A command of the tile's own that may not be possible now: its words, and why not in `title`. */
export interface TileRefresh {
  label: string;
  disabled: boolean;
  title?: string;
  run: () => void;
}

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
