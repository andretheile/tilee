// Above the picture of the opened tile: the field that finds a page, and whose notes are shown.

import { useId, useState } from 'react';
import { Facts } from '../components/Facts.tsx';
import { SearchIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { byWeight, type KnownPage, type Pages, type SetKey } from './pages.ts';
import { useSurroundings } from './surroundings.ts';
import { nameOfAssistant, pageKind } from './words.ts';

/** Found pages shown under the search field. */
const FOUND_MOST = 8;
/** Assistants up to this number stand side by side, more of them in a list to choose from. */
const SIDE_BY_SIDE = 3;

/** The notes of the person's own as a choice among whose notes are shown; no set has such a key. */
export const NOTEBOOK = '#notebook';

/** Whose notes the picture shows; nothing where only one has written any. */
export function Whose({ sets, own = false, chosen, onChoose }: { sets: readonly SetKey[]; own?: boolean; chosen: SetKey | undefined; onChoose: (set: SetKey | undefined) => void }) {
  const around = useSurroundings();
  const name = useId();
  const choices: { key: string; set: SetKey | undefined; label: string }[] = [{ key: '*', set: undefined, label: t('Everything#notes') }, ...(own ? [{ key: NOTEBOOK, set: NOTEBOOK, label: t('Your notes') }] : []), ...sets.map((set) => ({ key: set ?? '', set, label: own && set === null && sets.length === 1 ? t('Your assistant') : nameOfAssistant(around, set) }))];
  if (choices.length < 3) return null;
  if (choices.length > SIDE_BY_SIDE + 1) {
    return (
      <select className="input memory-whose" aria-label={t('Whose notes')} value={choices.find((choice) => choice.set === chosen)?.key} onChange={(event) => onChoose(choices.find((choice) => choice.key === event.target.value)?.set)}>
        {choices.map((choice) => (
          <option key={choice.key} value={choice.key}>
            {choice.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <div className="segmented segmented-wrap memory-whose" role="radiogroup" aria-label={t('Whose notes')}>
      {choices.map((choice) => (
        <label key={choice.key}>
          <input type="radio" name={name} checked={choice.set === chosen} onChange={() => onChoose(choice.set)} />
          <span dir="auto">{choice.label}</span>
        </label>
      ))}
    </div>
  );
}

/** The field that finds a page by its name or its first words. */
export function Find({ pages, hint, several, onGo }: { pages: Pages; hint: string; several: boolean; onGo: (key: string) => void }) {
  const around = useSurroundings();
  const [query, setQuery] = useState('');
  const list = useId();
  const wanted = query.trim().toLocaleLowerCase();
  const found = wanted ? [...pages.values()].filter((page) => page.kind !== 'tile' && `${page.title}\n${page.about}\n${page.note?.text ?? ''}`.toLocaleLowerCase().includes(wanted)).sort((a, b) => Number(b.title.toLocaleLowerCase().startsWith(wanted)) - Number(a.title.toLocaleLowerCase().startsWith(wanted)) || byWeight(a, b)) : [];
  const open = (page: KnownPage) => {
    setQuery('');
    onGo(page.key);
  };
  return (
    <form
      className="memory-find"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        if (found[0]) open(found[0]);
      }}
      onKeyDown={(event) => {
        // Escape leaves the search first, and the tile only with the next press.
        if (event.key !== 'Escape' || !query) return;
        event.preventDefault();
        event.stopPropagation();
        setQuery('');
        event.currentTarget.querySelector('input')?.focus();
      }}
    >
      <SearchIcon size={14} />
      <input className="input" type="search" value={query} placeholder={hint} aria-label={hint} aria-controls={wanted ? list : undefined} onChange={(event) => setQuery(event.target.value)} />
      {wanted && (
        <div className="memory-found" id={list}>
          <p className="sr-only" role="status">
            {t('{n} page|{n} pages', { n: found.length })}
          </p>
          {found.length === 0 ? (
            <p className="field-hint">{t('No page has these words.')}</p>
          ) : (
            <ul className="knows-list">
              {found.slice(0, FOUND_MOST).map((page) => (
                <li key={page.key}>
                  <button type="button" className="knows-entry" onClick={() => open(page)}>
                    <span className="knows-entry-title" dir="auto">
                      {page.title}
                    </span>
                    <Facts className="knows-entry-meta" of={[pageKind(page.kind), page.of ? t('Notes of {name}', { name: page.of.name }) : several && nameOfAssistant(around, page.set)]} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}
