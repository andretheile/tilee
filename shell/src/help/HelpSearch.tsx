// The help's search: over the whole text of every part's page, in the page itself (search.ts), since that
// text is there already. What it finds stands under the field, each hit with its part, its heading and
// the words around it, and leads to that place. The arrow keys go through the hits, Enter in the field
// opens the first, and Escape empties the field.

import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { SearchIcon } from '../parts/icons.tsx';
import { linkTo } from '../parts/hooks.ts';
import { isOfInputMethod } from '../parts/shortcut.ts';
import type { HelpPartId } from '../i18n/help/parts.ts';
import type { HelpText } from '../i18n/help/writing.ts';
import { t } from '../i18n/index.ts';
import { helpPlaces, searchHelp, type HelpPlace } from './search.ts';

/** `base` and `part`: where the page stands (`helpAddress`). `onTop`: goes to the top of the page shown now. */
export function HelpSearch({ text, base, part, onTop }: { text: HelpText; base: string; part: HelpPartId | null; onTop: () => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const places = useMemo(() => helpPlaces(text), [text]);
  const found = useMemo(() => searchHelp(places, query), [places, query]);
  const shown = open && query.trim() !== '';
  const hits = useId();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const links = () => [...(box.current?.querySelectorAll<HTMLAnchorElement>('.help-hit') ?? [])];
  const onKeyDown = (event: KeyboardEvent) => {
    if (!shown || isOfInputMethod(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setQuery('');
      field.current?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const stops: HTMLElement[] = [field.current!, ...links()];
      const now = stops.indexOf(document.activeElement as HTMLElement);
      stops[now + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'Enter' && event.target === field.current) {
      event.preventDefault();
      links()[0]?.click();
    }
  };

  /** To a place on the page shown now the browser goes by itself, as it does for every address within a page. */
  const go = (place: HelpPlace, to: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (place.part !== part) linkTo(to)(event);
    else if (!place.id) {
      event.preventDefault();
      onTop();
    }
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) setQuery('');
  };

  return (
    <div
      className="help-search"
      role="search"
      ref={box}
      onKeyDown={onKeyDown}
      onFocus={() => setOpen(true)}
      onBlur={(event) => !box.current?.contains(event.relatedTarget) && setOpen(false)}
      data-testid="help-search"
    >
      <label className="help-search-field">
        <SearchIcon size={15} />
        <input
          ref={field}
          className="input"
          type="text"
          role="searchbox"
          aria-label={t('Search the help')}
          aria-controls={shown ? hits : undefined}
          placeholder={t('Search the help')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
        />
      </label>
      {shown && (
        // A press on a hit keeps the focus in the field until it is one: losing it would close the list under the press.
        <div className="help-hits" id={hits} onMouseDown={(event) => event.preventDefault()}>
          <p className={found.length > 0 ? 'sr-only' : 'help-nothing'} role="status">
            {found.length > 0 ? t('Places found: {count}', { count: found.length }) : t('Nothing in the help has these words.')}
          </p>
          {found.length > 0 && (
            <ul>
              {found.map(({ place, before, match, after }) => {
                const to = `${base}/${place.part}${place.id ? `#${place.id}` : ''}`;
                return (
                  <li key={to}>
                    <a className="help-hit" href={to} onClick={go(place, to)}>
                      <span className="help-hit-title">{place.title ? `${place.topic} › ${place.title}` : place.topic}</span>
                      <span className="help-hit-text">
                        {before}
                        {match && <mark>{match}</mark>}
                        {after}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
