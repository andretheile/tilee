// The list of the settings' entries, each under its heading, with the search over them and over what stands in them.

import { useId, useRef, useState } from 'react';
import { ChevronIcon, LeaveIcon, SearchIcon } from '../parts/icons.tsx';
import { isOfInputMethod } from '../parts/shortcut.ts';
import { searchWords } from '../rules/fold.ts';
import { t } from '../i18n/index.ts';
import { entryName, entryOf, isLeaving, isPart, partsOf, settingsPath, type SettingsSpot } from '../words/settings-place.ts';
import { entryHeading, HEADING_NAMES, HEADING_ORDER, matching, spotIcon, type SettingsHeading } from './entries.ts';
import { isOffered, offeredEntries, type Here } from './offered.ts';
import { StorageNote } from './StorageNote.tsx';

/** What the window and its list share: what the search finds, and where the list's one tab stop is. */
export function useEntryList(here: Here) {
  const nav = useRef<HTMLElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  // What the tab stop is on, once the arrow keys moved it.
  const [moved, moveTo] = useState<SettingsSpot | null>(null);
  const words = searchWords(query);
  const searching = words.length > 0;
  const offered = offeredEntries(here);
  // A search finds what stands in an entry by its own name, after the entry.
  const found: SettingsSpot[] = searching ? matching(offered.flatMap((entry) => [entry, ...partsOf(entry).filter((part) => isOffered(part, here))]), words, here) : offered;
  /** What of the list stands for what the window shows: itself, or its entry. */
  const listed = (spot: SettingsSpot | null): SettingsSpot | null => (spot === null || found.includes(spot) ? spot : found.includes(entryOf(spot)) ? entryOf(spot) : null);
  return {
    nav,
    box,
    query,
    searching,
    found,
    listed,
    /** Every entry with something to show in the window, whatever is searched for. */
    shown: offered.filter((entry) => !isLeaving(entry)),
    search: (text: string) => {
      setQuery(text);
      moveTo(null);
    },
    moveTo,
    stopWith: (chosen: SettingsSpot | null): SettingsSpot | null => listed(moved) ?? listed(chosen) ?? found[0] ?? null,
    linkOf: (spot: SettingsSpot | null) => (spot ? (nav.current?.querySelector<HTMLElement>(`[data-entry="${spot}"]`) ?? null) : null),
  };
}

export type EntriesListed = ReturnType<typeof useEntryList>;

interface EntryListProps {
  list: EntriesListed;
  here: Here;
  /** What the right shows: an entry, or the part of it that was asked for. */
  chosen: SettingsSpot | null;
  /** The entry on the right shows, also at a phone's width. */
  marked: boolean;
  onOpen: (spot: SettingsSpot, keyboard: boolean) => void;
  /** Asks the assistant instead, with what was searched for; null for a person without one. */
  onAsk: ((text: string) => void) | null;
}

export function EntryList({ list, here, chosen, marked, onOpen, onAsk }: EntryListProps) {
  const id = useId();
  // "Advanced" opened by hand; a search and an entry in it open it too.
  const [advanced, setAdvanced] = useState(false);
  const unfolded = advanced || list.searching || (chosen !== null && entryHeading(entryOf(chosen)) === 'advanced');
  const stop = list.stopWith(chosen);
  const current = marked ? list.listed(chosen) : null;
  const text = list.query.trim();
  return (
    <>
      <Search list={list} controls={id} onFirst={() => list.found[0] && onOpen(list.found[0], true)} onDown={() => list.linkOf(stop)?.focus()} />
      {list.found.length === 0 && (
        <div className="settings-none">
          <p role="status">{t('No setting matches “{text}”.', { text })}</p>
          {onAsk && (
            <button type="button" className="button" onClick={() => onAsk(text)}>
              {t('Ask the assistant')}
            </button>
          )}
        </div>
      )}
      <nav className="settings-nav" id={id} aria-label={t('Settings')} ref={list.nav} onKeyDown={walk}>
        {HEADING_ORDER.map((heading) => {
          const under = list.found.filter((each) => entryHeading(entryOf(each)) === heading);
          return (
            under.length > 0 && (
              <Group key={heading} heading={heading} id={`${id}-${heading}`} unfolded={unfolded} onUnfold={() => setAdvanced(!unfolded)} note={heading === 'data' && !list.searching && <StorageNote />}>
                {under.map((each) => (
                  <li key={each}>
                    <EntryLink
                      spot={each}
                      here={here}
                      current={each === current}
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
  spot: SettingsSpot;
  here: Here;
  current: boolean;
  tabStop: boolean;
  onFocus: () => void;
  onOpen: (keyboard: boolean) => void;
}

/** An entry of the list: its icon and name, an arrow for one that leads out, and for a part that the search found the entry it is in. */
function EntryLink({ spot, here, current, tabStop, onFocus, onOpen }: EntryLinkProps) {
  const Icon = spotIcon(spot);
  return (
    <a
      className="settings-entry"
      href={settingsPath(spot)}
      data-entry={spot}
      aria-current={current ? 'page' : undefined}
      tabIndex={tabStop ? 0 : -1}
      onFocus={onFocus}
      onClick={(event) => {
        if (modified(event)) return;
        event.preventDefault();
        // A click from the keyboard (Enter) has no pointer behind it.
        onOpen(event.detail === 0);
      }}
    >
      <Icon size={15} />
      <span className="settings-entry-name">{entryName(spot, here)}</span>
      {isPart(spot) && <span className="settings-entry-value">{entryName(entryOf(spot), here)}</span>}
      {isLeaving(entryOf(spot)) && (
        <span className="settings-entry-leaves" title={t('Leaves the settings')}>
          <LeaveIcon size={13} />
          <span className="sr-only">{t('Leaves the settings')}</span>
        </span>
      )}
    </a>
  );
}
