// The list of the settings' entries, each under its heading, with the search over them.

import { useId, useRef, useState } from 'react';
import { ChevronIcon, LeaveIcon, SearchIcon } from '../parts/icons.tsx';
import { isOfInputMethod } from '../parts/shortcut.ts';
import { useAccount } from '../entry/index.ts';
import { searchWords } from '../rules/fold.ts';
import { LANGUAGE_NAMES, t, useLanguage } from '../i18n/index.ts';
import { zoneLabel } from '../i18n/zones.ts';
import { entryName, isLeaving, settingsPath, type SettingsEntry, type ShownEntry } from '../words/settings-place.ts';
import { entryHeading, entryIcon, HEADING_NAMES, HEADING_ORDER, matchingEntries, type SettingsHeading } from './entries.ts';
import { offeredEntries, type Here } from './offered.ts';
import { StorageNote } from './StorageNote.tsx';

/** What the window and its list share: what the search finds, and where the list's one tab stop is. `asked`: the entry the address names. */
export function useEntryList(here: Here, asked: ShownEntry | null) {
  const nav = useRef<HTMLElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  // The entry the tab stop is on, once the arrow keys moved it.
  const [moved, moveTo] = useState<SettingsEntry | null>(null);
  const words = searchWords(query);
  const offered = offeredEntries(here, asked, words.length > 0);
  const found = matchingEntries(offered, words, here);
  return {
    nav,
    box,
    query,
    searching: words.length > 0,
    found,
    /** Every entry with something to show in the window, whatever is searched for. */
    shown: offered.filter((entry): entry is ShownEntry => !isLeaving(entry)),
    search: (text: string) => {
      setQuery(text);
      moveTo(null);
    },
    moveTo,
    stopWith: (chosen: ShownEntry | null): SettingsEntry | null => [moved, chosen].find((entry) => entry !== null && found.includes(entry)) ?? found[0] ?? null,
    linkOf: (entry: SettingsEntry | null) => (entry ? (nav.current?.querySelector<HTMLElement>(`[data-entry="${entry}"]`) ?? null) : null),
  };
}

export type EntriesListed = ReturnType<typeof useEntryList>;

interface EntryListProps {
  list: EntriesListed;
  here: Here;
  /** The handle of the board shown, for "Your page". */
  user: string;
  /** The entry on the right, or the first of all. */
  chosen: ShownEntry | null;
  /** The entry on the right shows, also at a phone's width. */
  marked: boolean;
  onOpen: (entry: SettingsEntry, keyboard: boolean) => void;
}

export function EntryList({ list, here, user, chosen, marked, onOpen }: EntryListProps) {
  const id = useId();
  // "Advanced" opened by hand; a search and an entry in it open it too.
  const [advanced, setAdvanced] = useState(false);
  const unfolded = advanced || list.searching || (chosen !== null && entryHeading(chosen) === 'advanced');
  const stop = list.stopWith(chosen);
  return (
    <>
      <Search list={list} controls={id} onFirst={() => list.found[0] && onOpen(list.found[0], true)} onDown={() => list.linkOf(stop)?.focus()} />
      <nav className="settings-nav" id={id} aria-label={t('Settings')} ref={list.nav} onKeyDown={walk}>
        {HEADING_ORDER.map((heading) => {
          const under = list.found.filter((each) => entryHeading(each) === heading);
          return (
            under.length > 0 && (
              <Group key={heading} heading={heading} id={`${id}-${heading}`} unfolded={unfolded} onUnfold={() => setAdvanced(!unfolded)} note={heading === 'data' && !list.searching && <StorageNote />}>
                {under.map((each) => (
                  <li key={each}>
                    <EntryLink
                      entry={each}
                      here={here}
                      user={user}
                      current={each === chosen && marked}
                      tabStop={each === stop}
                      onFocus={() => list.moveTo(each)}
                      onOpen={(keyboard) => onOpen(each, keyboard)}
                    />
                  </li>
                ))}
              </Group>
            )
          );
        })}
      </nav>
      {list.found.length === 0 && (
        <p className="settings-none" role="status">
          {t('No setting matches “{text}”.', { text: list.query.trim() })}
        </p>
      )}
    </>
  );
}

function Search({ list, controls, onFirst, onDown }: { list: EntriesListed; controls: string; onFirst: () => void; onDown: () => void }) {
  return (
    <label className="settings-search">
      <SearchIcon size={14} />
      <input
        ref={list.box}
        className="input"
        type="text"
        role="searchbox"
        aria-label={t('Search the settings')}
        aria-controls={controls}
        placeholder={t('Search')}
        autoComplete="off"
        spellCheck={false}
        value={list.query}
        onChange={(event) => list.search(event.target.value)}
        onKeyDown={(event) => {
          const does = event.key === 'Enter' ? onFirst : event.key === 'ArrowDown' ? onDown : null;
          if (!does || isOfInputMethod(event.nativeEvent)) return;
          event.preventDefault();
          does();
        }}
      />
    </label>
  );
}

/** The arrow keys, Home and End go through the entries that show. */
function walk(event: React.KeyboardEvent<HTMLElement>): void {
  const links = [...event.currentTarget.querySelectorAll<HTMLElement>('.settings-entries:not([hidden]) [data-entry]')];
  const at = document.activeElement instanceof HTMLElement ? links.indexOf(document.activeElement) : -1;
  const to = event.key === 'ArrowDown' ? Math.min(at + 1, links.length - 1) : event.key === 'ArrowUp' ? Math.max(at - 1, 0) : event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 : null;
  if (to === null || links.length === 0) return;
  event.preventDefault();
  links[to]?.focus();
}

interface GroupProps {
  heading: SettingsHeading;
  id: string;
  unfolded: boolean;
  onUnfold: () => void;
  note: React.ReactNode;
  children: React.ReactNode;
}

function Group({ heading, id, unfolded, onUnfold, note, children }: GroupProps) {
  const folds = heading === 'advanced';
  return (
    <section className="settings-group" aria-labelledby={id}>
      <h3 className="settings-group-name" id={id}>
        {folds ? (
          <button type="button" className="settings-unfold" aria-expanded={unfolded} onClick={onUnfold}>
            {HEADING_NAMES[heading]()}
            <ChevronIcon size={12} />
          </button>
        ) : (
          HEADING_NAMES[heading]()
        )}
      </h3>
      <ul className="settings-entries" role="list" hidden={folds && !unfolded}>
        {children}
      </ul>
      {note}
    </section>
  );
}

/** A click that the browser should handle itself: a new tab or window, or a download. */
function modified(event: React.MouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

interface EntryLinkProps {
  entry: SettingsEntry;
  here: Here;
  user: string;
  current: boolean;
  tabStop: boolean;
  onFocus: () => void;
  onOpen: (keyboard: boolean) => void;
}

/** An entry of the list: its icon and name, a value for three of them, an arrow for one that leads out. */
function EntryLink({ entry, here, user, current, tabStop, onFocus, onOpen }: EntryLinkProps) {
  const Icon = entryIcon(entry);
  const leaving = isLeaving(entry);
  const language = useLanguage();
  const { address, timezone } = useAccount() ?? {};
  const href = entry === 'your-page' ? `/${user}` : entry === 'lists' ? '/lists' : settingsPath(entry);
  const value = entry === 'address' ? (address ?? t('Not set')) : entry === 'timezone' ? (timezone ? zoneLabel(timezone) : t('Not set')) : entry === 'language' ? LANGUAGE_NAMES[language] : null;
  return (
    <a
      className="settings-entry"
      href={href}
      data-entry={entry}
      aria-current={current ? 'page' : undefined}
      tabIndex={tabStop ? 0 : -1}
      title={entry === 'timezone' ? t('The time zone your routines run in') : undefined}
      onFocus={onFocus}
      onClick={(event) => {
        if (modified(event)) return;
        event.preventDefault();
        // A click from the keyboard (Enter) has no pointer behind it.
        onOpen(event.detail === 0);
      }}
    >
      <Icon size={15} />
      <span className="settings-entry-name">{entryName(entry, here)}</span>
      {value !== null && <span className="settings-entry-value">{value}</span>}
      {leaving && (
        <span className="settings-entry-leaves" title={t('Leaves the settings')}>
          <LeaveIcon size={13} />
          <span className="sr-only">{t('Leaves the settings')}</span>
        </span>
      )}
    </a>
  );
}
