// Server mode: the menu of a tile or a folder, with everything there is to do with it.

import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PublishedFrom } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { TILE_COMMANDS, type TileCommand } from '../parts/tile-additions.ts';
import { TileMenuPopover, type TileMenuEntry, type TilePhone, type TileRefresh, type TileSwitch } from '../parts/TileMenuPopover.tsx';
import { ChatIcon, DownloadIcon, ExternalIcon, HelpIcon, HistoryIcon, MoreIcon, PaperclipIcon, PencilIcon, PhoneIcon, RefreshIcon, ShareIcon, TermsIcon, UsersIcon } from './icons.tsx';

/** What is in the tile, in the menu's order, whoever added it. */
const inOrder = (entries: readonly (TileMenuEntry & Pick<TileCommand, 'key'>)[]) => [...entries].sort((a, b) => TILE_COMMANDS.indexOf(a.key) - TILE_COMMANDS.indexOf(b.key));

/**
 * The "…" button of a tile and its menu, which holds everything there is to do with the tile; its bar
 * keeps only this button and full screen. The menu is drawn over the page, not inside the tile, which
 * clips what is outside it; it closes on a scroll or a resize, which would move the button.
 *
 * `notes`: how current the tile is and who sees it, as lines; `site`: a site's public address, opened
 * as a page; `onRefresh`: runs its script or routine now; `onChat`: opens the chat about the tile (or
 * the folder, in a folder's menu), where it can have one; `onFile`: chooses a file whose contents the
 * assistant reads for the tile; `onChange`: the builder's chat with a request for this tile begun;
 * `onAsk`: the window that asks the people who have the tile, for whoever may;
 * `onUpdate`: the update of a taken tile whose source has a newer version, only then; `onKnows`:
 * what the tile's assistant knows, by the name of its tile or folder, on the person's own board; `onHistory`: the
 * widget's own history, where its push address is too; `commands`: what other areas add (parts/tile-additions.ts), each
 * at its place; `phone`: the person's switch that sends the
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
  onShare,
  onAsk,
  phone,
  news,
  onUpdate,
  onKnows,
  onHistory,
  commands = [],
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
  onShare?: () => void;
  onAsk?: () => void;
  phone?: TilePhone;
  news?: TileSwitch;
  /** The tile's source has a newer version: the entry's words, and the update's dialog. */
  onUpdate?: { label: string; open: () => void };
  /** What the assistant of the tile, or of its folder, or the board's knows: the entry's words, and the window. */
  onKnows?: { label: string; open: () => void };
  onHistory?: () => void;
  commands?: readonly TileCommand[];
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
  const inside: TileMenuEntry[] = inOrder([
    ...(site ? [{ key: 'site' as const, label: t('Open as a page'), icon: <ExternalIcon size={14} />, href: site, title: site.replace(/^https?:\/\//, ''), run: () => {} }] : []),
    ...(onRefresh ? [{ key: 'refresh' as const, label: onRefresh.label, icon: <RefreshIcon size={14} />, disabled: onRefresh.disabled, title: onRefresh.title, run: onRefresh.run }] : []),
    ...(onUpdate ? [{ key: 'update' as const, label: onUpdate.label, icon: <DownloadIcon size={14} />, dialog: true, run: back(onUpdate.open) }] : []),
    ...(onChat ? [{ key: 'chat' as const, label: t('Chat about {title}', { title }), icon: <ChatIcon size={14} />, run: back(onChat) }] : []),
    // The device's own window for files, none of the page's.
    ...(onFile ? [{ key: 'file' as const, label: t('Add from a file…'), icon: <PaperclipIcon size={14} />, run: back(onFile) }] : []),
    ...(onChange ? [{ key: 'change' as const, label: t('Change this tile…'), icon: <PencilIcon size={14} />, title: t('Tell the builder in the chat what should be different'), run: back(onChange) }] : []),
    ...(onKnows ? [{ key: 'knows' as const, label: onKnows.label, icon: <TermsIcon size={14} />, dialog: true, rare: true, run: back(onKnows.open) }] : []),
    ...(onHistory ? [{ key: 'history' as const, label: t('History'), icon: <HistoryIcon size={14} />, dialog: true, rare: true, run: back(onHistory) }] : []),
    ...commands.map((command) => ({ ...command, run: () => button.current && command.run(button.current) })),
  ]);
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
