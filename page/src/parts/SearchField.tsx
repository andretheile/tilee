// The field of a search over what is on the page already: a sign at its beginning, and its text beside it. What the keys do
// with the hits is the matter of the list that it stands over.

import type { ComponentProps } from 'react';
import { SearchIcon } from './icons.tsx';
import { t } from '../i18n/index.ts';

interface Props extends Pick<ComponentProps<'input'>, 'ref' | 'onKeyDown' | 'aria-controls'> {
  className: string;
  /** What it searches, for a screen reader. */
  label: string;
  placeholder?: string;
  query: string;
  onSearch: (query: string) => void;
}

export function SearchField({ className, label, placeholder = t('Search'), query, onSearch, ...input }: Props) {
  return (
    <label className={`search-field ${className}`}>
      <SearchIcon size={15} />
      {/* No `type="search"`: its own cross and what Escape does to it differ from browser to browser. */}
      <input
        {...input}
        className="input"
        type="text"
        role="searchbox"
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => onSearch(event.target.value)}
      />
    </label>
  );
}
