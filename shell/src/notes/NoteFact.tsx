// One note of a page (NotePage.tsx). What an assistant noted is text and shown as text, never as markup.

import type { ReactNode } from 'react';
import { PencilIcon, TrashIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { tileIn } from '../rules/note-tiles.ts';
import type { NoteFactShown, NoteLinkShown, NoteRun } from '../server/index.ts';
import { pageOfOthers, type FromOthers } from './from-others.ts';
import { farIn } from './pages.ts';
import { useSurroundings } from './surroundings.ts';
import { dayText, pageKind, sourceText } from './words.ts';

interface NoteFactProps {
  fact: NoteFactShown;
  links: readonly NoteLinkShown[];
  tiles: ReadonlyMap<string, string>;
  others: FromOthers;
  /** What its tile says by now, where that is something else. */
  says: ReactNode;
  /** Who else sees it. */
  readers: ReactNode;
  run: NoteRun | undefined;
  busy: boolean;
  onOpen: (path: string) => void;
  onTile: (tile: string) => void;
  onLook: (owner: string, page: string) => void;
  onChat: (run: NoteRun) => void;
  onChange: () => void;
  onDrop: () => void;
}

/** One note: its words, what it is linked with, and where it comes from. */
export function NoteFact({ fact, links, tiles, others, says, readers, run, busy, onOpen, onTile, onLook, onChat, onChange, onDrop }: NoteFactProps) {
  const around = useSurroundings();
  const source = [sourceText(fact, run, around), fact.date ? dayText(fact.date) : null].filter(Boolean).join(', ');
  return (
    <>
      <p className="knows-text" dir="auto">
        {fact.text}
      </p>
      {links.length > 0 && (
        <span className="knows-links">
          {links.map((link) => (
            <Link key={`${link.needs ? 'needs ' : ''}${link.to}`} link={link} tiles={tiles} others={others} onOpen={onOpen} onTile={onTile} onLook={onLook} />
          ))}
        </span>
      )}
      {says}
      <div className="knows-fact-foot">
        <p className="knows-entry-meta">
          {/* The answer that wrote it, while the chat still shows it. */}
          {source && run?.message ? (
            <button type="button" className="knows-source" title={t('Show this answer in the chat')} onClick={() => onChat(run)}>
              {source}
            </button>
          ) : (
            source && <span>{source}</span>
          )}
          {run?.routine && <span>{t('Noted by the routine “{title}”', { title: run.routine })}</span>}
          {fact.other && <span className="knows-other">{t('Somebody else wrote this')}</span>}
        </p>
        <span className="knows-fact-actions">
          <button type="button" className="icon-button" aria-label={t('Change: {title}', { title: fact.text })} title={t('Change')} disabled={busy} onClick={onChange}>
            <PencilIcon size={14} />
          </button>
          <button type="button" className="icon-button" aria-label={t('Delete {title}', { title: fact.text })} title={t('Delete')} disabled={busy} onClick={onDrop}>
            <TrashIcon size={14} />
          </button>
        </span>
      </div>
      {readers}
    </>
  );
}

/** The tile that a link leads to, if it is one. */
export const tileOf = (link: NoteLinkShown): string | null => (link.page === null ? (tileIn(link.to)?.tile ?? null) : null);

/** What a note is linked with, or depends on: a page, a tile of the board, or a page that somebody shows the person. A page that is not there is only named. */
function Link({ link, tiles, others, onOpen, onTile, onLook }: { link: NoteLinkShown; tiles: ReadonlyMap<string, string>; others: FromOthers; onOpen: (path: string) => void; onTile: (tile: string) => void; onLook: (owner: string, page: string) => void }) {
  const tile = tileOf(link);
  const theirs = pageOfOthers(others.now, farIn(link.to));
  const name = theirs?.page.title ?? (tile === null ? link.title : tiles.get(tile)) ?? link.to;
  const words: ReactNode = (
    <>
      <bdi>
        {link.needs ? t('Depends on {title}', { title: name }) : name}
        {tile !== null && <span className="sr-only">, {pageKind('tile')}</span>}
      </bdi>
      {(link.why || theirs) && <bdi className="knows-link-why">{[link.why, theirs && t('from {name}', { name: theirs.owner.name })].filter(Boolean).join(', ')}</bdi>}
    </>
  );
  const open = theirs ? () => onLook(theirs.owner.handle, theirs.page.id) : link.page !== null ? () => onOpen(link.page!) : tile !== null ? () => onTile(tile) : null;
  return open === null ? (
    <span className="knows-link" data-missing="" title={t('There is no such page')}>
      {words}
    </span>
  ) : (
    <button type="button" className="knows-link" data-needs={link.needs ? '' : undefined} data-tile={tile ?? undefined} data-theirs={theirs ? '' : undefined} onClick={open}>
      {words}
    </button>
  );
}
