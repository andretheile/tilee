// A menu of commands over the page, as a tile's "…" opens it: groups of entries, with lines above them that are no
// entries. Which commands there are is for whoever opens it.

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { BackIcon, CheckIcon, MoreIcon } from '../components/icons.tsx';
import { useDismiss, useOnScreen } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import type { PublishedFrom } from '../server/index.ts';

/** A command of the tile's menu: its words, its sign, and what it does. */
export interface TileMenuEntry {
  key: string;
  label: string;
  icon: React.ReactNode;
  /** It opens a dialog. */
  dialog?: boolean;
  /** A switch: on or off. */
  checked?: boolean;
  /** It cannot be used now; `title` says why. */
  disabled?: boolean;
  title?: string;
  /** Seldom needed: in a long menu it is behind "More…". */
  rare?: boolean;
  /** A link, opened in a new tab. */
  href?: string;
  run: () => void;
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

interface PopoverProps {
  ref: React.RefObject<HTMLDivElement | null>;
  at: { top: number; above: number; right: number };
  title: string;
  onClose: () => void;
  /** Escape: closed, and the focus back on the menu's button. */
  onEscape: () => void;
  notes: readonly string[];
  /** The source that published this widget or site, and its word. */
  published: PublishedFrom | null;
  /** Its entries, in groups with a hairline between them; none is empty. */
  groups: readonly (readonly TileMenuEntry[])[];
  /** The menu's button, as a selector: a press on it is its own to close the menu. */
  button?: string;
}

/** A menu of more entries than this has the seldom needed ones behind "More…": nine of a finger's height are what a phone shows at once. */
const MENU_MOST = 9;

/** The groups with only the entries `keep` says; a group left empty goes. */
const only = (groups: PopoverProps['groups'], keep: (entry: TileMenuEntry) => boolean) => groups.map((group) => group.filter(keep)).filter((group) => group.length > 0);

export function TileMenuPopover({ ref, at, title, onClose, onEscape, notes, published, groups, button = '.tile-menu-button' }: PopoverProps) {
  const count = groups.flat().length;
  const folded = count > MENU_MOST && only(groups, (entry) => entry.rare === true).flat().length > 1;
  /** "More…" was pressed: the seldom needed entries stand in place of the others. */
  const [more, setMore] = useState(false);
  const shown = !folded ? groups : only(groups, (entry) => (entry.rare === true) === more);
  // Its height changes with what it shows, and so does where it finds room.
  const placed = useMemo(() => ({ ...at }), [at, more]);
  useDismiss(ref, onClose, button, onEscape);
  useOnScreen(ref, placed);
  const turned = useRef(false);
  useEffect(() => {
    const entries = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
    // Back from "More…", the focus is on it again; there, it is on the first entry after "Back".
    (turned.current ? (more ? (entries[1] ?? entries[0]) : entries.at(-1)) : entries[0])?.focus();
  }, [ref, more]);
  const turn = (to: boolean) => {
    turned.current = true;
    setMore(to);
  };
  useEffect(() => {
    // The page scrolling under the menu closes it; a menu higher than a low screen scrolls inside. On a
    // phone the page also scrolls by itself, to hold its place while a tile further up changes its
    // height (fit.ts): then the menu's button stands where it stood, and the menu stays.
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      const opener = document.querySelector(`${button}[aria-expanded="true"]`);
      if (opener && Math.abs(opener.getBoundingClientRect().top - at.above) < 2) return;
      onClose();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [ref, onClose, button, at]);
  return (
    <div className="menu tile-menu-popover" role="menu" aria-label={t('More for {title}', { title })} ref={ref} style={{ top: at.top, right: at.right }} data-more={more ? '' : undefined}>
      {more && (
        <button type="button" role="menuitem" className="menu-item" data-entry="back" onClick={() => turn(false)}>
          <BackIcon size={14} />
          {t('Back')}
        </button>
      )}
      {/* Lines, not items: how current the tile is and who sees it. */}
      {!more &&
        notes.map((note) => (
          <p key={note} className="menu-note" role="none" data-testid="tile-note">
            {note}
          </p>
        ))}
      {!more && published && (
        // A line, not an item: it says where this comes from, and the history holds each publish.
        <p className="menu-note" role="none" data-testid="tile-published">
          {t('Published by {source}, {version}', { source: published.source, version: published.version })}
        </p>
      )}
      {shown.map((group, index) => (
        <Fragment key={group[0]!.key}>
          {(index > 0 || more) && <hr className="menu-divider" role="separator" />}
          {group.map((entry) => (
            <TileMenuItem key={entry.key} entry={entry} onClose={onClose} />
          ))}
        </Fragment>
      ))}
      {folded && !more && (
        <>
          <hr className="menu-divider" role="separator" />
          <button type="button" role="menuitem" className="menu-item" data-entry="more" onClick={() => turn(true)}>
            <MoreIcon size={14} />
            {t('More…')}
          </button>
        </>
      )}
    </div>
  );
}

function TileMenuItem({ entry, onClose }: { entry: TileMenuEntry; onClose: () => void }) {
  if (entry.href)
    return (
      <a role="menuitem" className="menu-item" data-entry={entry.key} href={entry.href} target="_blank" rel="noopener noreferrer" title={entry.title} onClick={onClose}>
        {entry.icon}
        {entry.label}
      </a>
    );
  return (
    <button
      type="button"
      role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={entry.checked}
      className="menu-item"
      data-entry={entry.key}
      aria-haspopup={entry.dialog ? 'dialog' : undefined}
      disabled={entry.disabled}
      title={entry.title}
      onClick={() => {
        onClose();
        entry.run();
      }}
    >
      {entry.icon}
      {entry.label}
      {entry.checked && (
        <span className="menu-item-check">
          <CheckIcon size={14} />
        </span>
      )}
    </button>
  );
}
