// All tiles of the board in one list with a search, those in folders too: behind the board's name and the key "/". The arrow
// keys go through the list, Enter in the field opens the first of it, and Escape empties the field first.

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Head, useModal } from '../parts/Dialog.tsx';
import { FolderIcon, SearchIcon } from '../parts/icons.tsx';
import { linkTo } from '../parts/hooks.ts';
import { openFolder, openFromTile, tileAddress } from '../parts/sheet.ts';
import { isOfInputMethod } from '../parts/shortcut.ts';
import { locale, t, useLanguage } from '../i18n/index.ts';
import { kept, useKept, type BoardResponse } from '../server/index.ts';
import { foundTiles, listedTiles, type Listed } from './find.ts';

const shared = kept('GET /api/shared');

interface TileListProps {
  board: BoardResponse;
  titleOf: (tile: string) => string;
  onClose: () => void;
}

export function TileList({ board, titleOf, onClose }: TileListProps) {
  const modal = useModal(onClose);
  const id = useId();
  const [query, setQuery] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const language = useLanguage();
  const ofOthers = useKept(shared).value;
  const { pinned } = board.board;
  const all = useMemo(
    () => listedTiles(pinned, titleOf, (tile) => ofOthers?.widgets.find(({ ref }) => ref === tile)?.owner.name ?? null, locale()),
    [pinned, titleOf, ofOthers, language],
  );
  const found = foundTiles(all, query);

  // On a touch screen the keyboard would cover the list: there the field waits for a tap.
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) field.current?.focus();
    else list.current?.focus();
  }, []);

  const links = () => [...(list.current?.querySelectorAll('a') ?? [])];
  const onKeyDown = (event: KeyboardEvent) => {
    if (isOfInputMethod(event.nativeEvent)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const stops: (HTMLElement | null)[] = [field.current, ...links()];
      stops[stops.indexOf(document.activeElement as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'Escape' && event.target === field.current && query) {
      // The text first, and the list with the next press.
      event.preventDefault();
      setQuery('');
    } else if (event.key === 'Enter' && event.target === field.current) {
      event.preventDefault();
      links()[0]?.click();
    }
  };
  const open = ({ name, isFolder }: Listed) => {
    onClose();
    if (isFolder) openFolder(name);
    else openFromTile(pinned, name);
  };
  return (
    <dialog {...modal} className="dialog tile-list" aria-labelledby={id} data-testid="tile-list">
      <div className="dialog-body" onKeyDown={onKeyDown}>
        <Head id={id} title={t('All tiles')} onClose={onClose} />
        <label className="tile-list-search">
          <SearchIcon size={15} />
          <input
            ref={field}
            className="input"
            type="text"
            role="searchbox"
            aria-label={t('Search the tiles')}
            aria-controls={`${id}-list`}
            placeholder={t('Search')}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <p className={found.length > 0 ? 'sr-only' : 'tile-list-none'} role="status">
          {found.length > 0 ? query.trim() && t('{n} tile|{n} tiles', { n: found.length }) : t('No tile on your board matches “{text}”.', { text: query.trim() })}
        </p>
        <ul className="tile-list-rows" id={`${id}-list`} ref={list} tabIndex={-1} data-searching={query.trim() ? '' : undefined}>
          {found.map((one) => (
            <Row key={`${one.isFolder ? 'folder' : 'tile'}:${one.name}`} of={one} onOpen={() => open(one)} />
          ))}
        </ul>
        {found.length === 0 && (
          <p>
            <a className="button button-small" href={`/gallery?q=${encodeURIComponent(query.trim())}`} onClick={linkTo(`/gallery?q=${encodeURIComponent(query.trim())}`)}>
              {t('Search the gallery')}
            </a>
          </p>
        )}
      </div>
    </dialog>
  );
}

function Row({ of: { name, title, isFolder, folder, owner }, onOpen }: { of: Listed; onOpen: () => void }) {
  const press = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen();
  };
  return (
    <li>
      <a className="tile-list-row" href={isFolder ? `/folder/${name}` : tileAddress(name, folder?.key ?? null)} onClick={press}>
        <span className="tile-list-title" dir="auto">
          {title}
        </span>
        {isFolder && <FolderIcon size={14} />}
        {isFolder && <span className="sr-only">{t('Folder')}</span>}
        {(folder ?? owner) !== null && (
          <span className="tile-list-in" dir="auto">
            {folder?.name ?? owner}
          </span>
        )}
      </a>
    </li>
  );
}
