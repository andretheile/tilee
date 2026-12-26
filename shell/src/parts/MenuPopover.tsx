// A menu of entries below the button that opens it: the bar's, the chat's of what it is about, and that of what can be
// added to the board.

import { Fragment, useEffect } from 'react';
import { linkTo, useDismiss } from '../hooks.ts';

/** One entry of the bar's menu, or of the chat's menu of what it is about. */
export interface MoreEntry {
  key: string;
  label: string;
  icon: React.ReactNode;
  /** A link's address; otherwise `onSelect` runs. */
  href?: string;
  /** The link leads out of the page, into a new tab. */
  external?: boolean;
  onSelect?: () => void;
  disabled?: boolean;
  /** What it does, or why it cannot now. */
  title?: string;
  /** A link to the page the person is on. */
  current?: boolean;
  /** One of a choice: whether it is the one chosen. */
  checked?: boolean;
  /** The menu stays open while it runs (it says so by being disabled meanwhile). */
  stays?: boolean;
}

/**
 * A menu of entries in groups with a hairline between them, below a head when there is one. It takes
 * the focus; arrow up and down, Home and End move through the entries; Escape gives it back.
 */
export function MenuPopover({
  ref,
  label,
  className,
  toggle,
  groups,
  children,
  onClose,
  onEscape,
}: {
  ref: React.RefObject<HTMLDivElement | null>;
  label: string;
  className: string;
  /** The selector of the button that opens the menu: a press on it toggles, rather than closes and opens again. */
  toggle: string;
  groups: readonly (readonly MoreEntry[])[];
  /** The menu's head. */
  children?: React.ReactNode;
  onClose: () => void;
  onEscape: () => void;
}) {
  useDismiss(ref, onClose, toggle, onEscape);
  useEffect(() => ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus(), [ref]);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])].filter((el) => !(el instanceof HTMLButtonElement && el.disabled));
    const current = document.activeElement instanceof HTMLElement ? items.indexOf(document.activeElement) : -1;
    const move = (to: number) => {
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(current + 1);
    else if (event.key === 'ArrowUp') move(current < 0 ? -1 : current - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(-1);
  };
  return (
    <div className={`menu ${className}`} role="menu" aria-label={label} ref={ref} onKeyDown={onKeyDown}>
      {children}
      {groups.map((group, index) => (
        <Fragment key={group[0]!.key}>
          {index > 0 && <hr className="menu-divider" role="separator" />}
          {group.map((entry) => (
            <MenuEntry key={entry.key} entry={entry} onClose={onClose} />
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** One entry of a menu: a link inside the page or out of it, or a command. */
function MenuEntry({ entry, onClose }: { entry: MoreEntry; onClose: () => void }) {
  if (entry.href) {
    return (
      <a
        role="menuitem"
        className="menu-item"
        data-entry={entry.key}
        href={entry.href}
        aria-current={entry.current ? 'page' : undefined}
        title={entry.title}
        target={entry.external ? '_blank' : undefined}
        rel={entry.external ? 'noopener noreferrer' : undefined}
        onClick={(event) => {
          // Inside the page, which keeps the account's language.
          if (!entry.external) linkTo(entry.href!)(event);
          onClose();
        }}
      >
        {entry.icon}
        {entry.label}
      </a>
    );
  }
  return (
    <button
      type="button"
      role={entry.checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={entry.checked}
      className="menu-item"
      data-entry={entry.key}
      disabled={entry.disabled}
      title={entry.title}
      onClick={() => {
        if (!entry.stays) onClose();
        entry.onSelect?.();
      }}
    >
      {entry.icon}
      {entry.label}
    </button>
  );
}
