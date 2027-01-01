// Server mode: the menu of a tile or a folder, with everything there is to do with it.

import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChatIcon, ExternalIcon, HelpIcon, HistoryIcon, MoreIcon, PaperclipIcon, PencilIcon, PhoneIcon, RefreshIcon, ShareIcon, TermsIcon, UsersIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { TILE_COMMANDS, withFocus, type TileCommand } from '../../parts/tile-additions.ts';
import { toChat } from '../../parts/to-chat.ts';
import { TileMenuPopover, type TileMenuEntry, type TilePhone, type TileRefresh, type TileSwitch } from '../../parts/TileMenuPopover.tsx';
import type { PublishedFrom } from '../../server/index.ts';

interface TileMenuProps {
  title: string;
  /** How current the tile is and who sees it, as lines. */
  notes?: readonly string[];
  published?: PublishedFrom | null;
  /** A site's public address, opened as a page. */
  site?: string;
  /** Runs its script or routine now. */
  onRefresh?: TileRefresh;
  /** What the chat can be about, by its key: the tile, or the folder in a folder's menu. Not there once the account has the most chats of tiles and this is not among them. */
  chatOf?: string;
  /** Chooses a file whose contents the assistant reads for the tile. */
  onFile?: () => void;
  /** The builder's chat with a request for this tile begun. */
  onChange?: () => void;
  onShare?: () => void;
  /** The window that asks the people who have the tile, for whoever may. */
  onAsk?: () => void;
  /** The window that wishes for a change from its owner, for a tile of somebody else's. */
  onWish?: () => void;
  /** The person's switch that sends the tile's lines in Today to their phone too, while Telegram is paired. */
  phone?: TilePhone;
  /** Their switch for the line that says what others changed, where others may change the tile. */
  news?: TileSwitch;
  /** What the assistant of the tile, or of its folder, or the board's knows: the entry's words, and the window. */
  onKnows?: { label: string; open: () => void };
  /** The widget's own history, where its push address is too. */
  onHistory?: () => void;
  /** What other areas add (parts/tile-additions.ts), each at its place. */
  commands?: readonly TileCommand[];
  /** Where the tile stands (its folder's commands, arranging the page it is on, off the board), wherever the board can be arranged. */
  places?: readonly TileMenuEntry[];
  /** Beside a folder's name in the page's head, not in a tile's bar: a button that always shows. */
  inHead?: boolean;
}

/** A command by what it does; one of another area's is given the menu's button. What opens a window or changes the board gives the focus back to that button first (`withFocus`). */
type Command = Omit<TileCommand, 'key'>;

const command = (label: string, icon: TileCommand['icon'], run: Command['run'], more: Partial<Command> = {}): Command => ({ label, icon, run, ...more });

/** What is in the tile, in the menu's order, whoever added it. */
function insideOf({ title, site, onRefresh, chatOf, onFile, onChange, onKnows, onHistory, commands = [] }: TileMenuProps): TileCommand[] {
  const own: { [key in TileCommand['key']]?: Command | undefined } = {
    site: site ? command(t('Open as a page'), <ExternalIcon size={14} />, () => {}, { href: site, title: site.replace(/^https?:\/\//, '') }) : undefined,
    refresh: onRefresh && command(onRefresh.label, <RefreshIcon size={14} />, onRefresh.run, { disabled: onRefresh.disabled, title: onRefresh.title }),
    chat: chatOf !== undefined && toChat.canBeAbout(chatOf) ? command(t('Chat about {title}', { title }), <ChatIcon size={14} />, withFocus(() => void toChat.about(chatOf, title))) : undefined,
    // The device's own window for files, none of the page's.
    file: onFile && command(t('Add from a file…'), <PaperclipIcon size={14} />, withFocus(onFile)),
    change: onChange && command(t('Change this tile…'), <PencilIcon size={14} />, withFocus(onChange), { title: t('Tell the builder in the chat what should be different') }),
    knows: onKnows && command(onKnows.label, <TermsIcon size={14} />, withFocus(onKnows.open), { dialog: true, rare: true }),
    history: onHistory && command(t('History'), <HistoryIcon size={14} />, withFocus(onHistory), { dialog: true, rare: true }),
  };
  return TILE_COMMANDS.flatMap((key) => [...(own[key] ? [{ ...own[key], key }] : []), ...commands.filter((one) => one.key === key)]);
}

/** Who has it, and what the person hears of them. */
function peopleOf({ onShare, onAsk, onWish, phone, news }: TileMenuProps): (Command & { key: string })[] {
  return [
    onShare && { key: 'share', ...command(t('Share'), <ShareIcon size={14} />, withFocus(onShare), { dialog: true }) },
    onAsk && { key: 'ask', ...command(t('Ask the others…'), <HelpIcon size={14} />, withFocus(onAsk), { dialog: true }) },
    onWish && { key: 'wish', ...command(t('Wish for a change…'), <PencilIcon size={14} />, withFocus(onWish), { dialog: true, title: t('Tell its owner what should be different') }) },
    // Beside Share: who else gets what the tile says. A switch, which the menu shows on or off.
    phone && {
      key: 'phone',
      ...command(t('Also send its Today lines to my phone'), <PhoneIcon size={14} />, phone.toggle, {
        checked: phone.on,
        rare: true,
        title: t('Each line this tile says in Today comes to your phone when its time begins: to your Telegram chat and as a notification on your devices, wherever you set them up.'),
      }),
    },
    news && {
      key: 'news',
      ...command(t('Say what others changed'), <UsersIcon size={14} />, news.toggle, {
        checked: news.on,
        rare: true,
        title: t('A line under the title says how many things others have changed since you last looked. Only you see it.'),
      }),
    },
  ].filter((entry) => entry !== undefined);
}

/** Where the button of the menu is drawn in place of the tile's bar: while the board is arranged, what the tile is dragged by lies over the bar. */
export const MenuPlace = createContext<HTMLElement | null>(null);

/**
 * The "…" button of a tile and its menu, which holds everything there is to do with the tile; its bar
 * keeps only this button and full screen. The menu is drawn over the page, not inside the tile, which
 * clips what is outside it; it closes on a scroll or a resize, which would move the button.
 *
 * The entries stand in groups: what is in the tile, who has it, where it stands. A menu of more than
 * MENU_MOST entries keeps the ones seldom needed (`rare`) behind "More…", in place of the others, so
 * that on a phone each of its two halves can be read at once.
 */
export function TileMenu(props: TileMenuProps) {
  const { title, notes = [], published, phone, places = [], inHead = false } = props;
  const [at, setAt] = useState<{ top: number; above: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const elsewhere = useContext(MenuPlace);
  const close = useCallback(() => setAt(null), []);
  const toggle = () => {
    if (at) return close();
    const rect = button.current?.getBoundingClientRect();
    if (rect) setAt({ top: rect.bottom + 6, above: rect.top, right: Math.max(8, window.innerWidth - rect.right) });
  };
  const groups: TileMenuEntry[][] = [
    ...[insideOf(props), peopleOf(props)].map((commands) => commands.map((one) => ({ ...one, run: () => button.current && one.run(button.current) }))),
    places.map((entry) => ({ ...entry, run: () => button.current && withFocus(entry.run)(button.current) })),
  ].filter((group) => group.length > 0);
  // A day's limit held a line of it back: said under its notes.
  const lines = phone?.on && phone.held ? [...notes, t('The phone has reached today’s limit. Further lines from this tile stay on the board.')] : notes;
  if (groups.length === 0 && lines.length === 0 && !published) return null;
  const menu = (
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
  return elsewhere && !inHead ? createPortal(menu, elsewhere) : menu;
}
