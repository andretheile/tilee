// One page of the notes, to be read and corrected: its notes one by one (NoteFact.tsx), each with where it comes from, what
// they are linked with, and what leads here. It stands in the window with what an assistant knows (KnowsDialog.tsx) and
// beside its picture (PageBeside.tsx).
//
// A page says who else sees something of it, and each note does; showing one, and stopping it, is done there (Readers.tsx).
// What is on a page is the person's own until they show it.

import { useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { Facts } from '../components/Facts.tsx';
import { BackIcon, PencilIcon, TrashIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { WaitingForWorkspace } from '../components/Waking.tsx';
import { t } from '../i18n/index.ts';
import type { NoteFactShown, NoteLinkFrom, NoteLinkShown, NotePage as Page, NotePageShown, NotePart, NoteRun, PageKind } from '../server/index.ts';
import { useWaking } from '../workspace/index.ts';
import type { Done } from './Done.tsx';
import { Edit } from './Edit.tsx';
import { pageOfOthers, useOthersNotes, type FromOthers } from './from-others.ts';
import { NoteFact, tileOf } from './NoteFact.tsx';
import { NotesOfDialog } from './NotesOfDialog.tsx';
import { farIn, type SetKey } from './pages.ts';
import type { NotesNews } from './reader.ts';
import { factsOf, savedText, type ShownPage } from './readers.ts';
import { FactReaders, PageReaders } from './Readers.tsx';
import { ShowDialog } from './ShowDialog.tsx';
import { useSurroundings } from './surroundings.ts';
import { TileSays } from './TileSays.tsx';
import { keyOf, useNotePage } from './use-page.ts';
import { pageKind, tilesOnBoard } from './words.ts';

/** Characters of one note, as the hub takes them. */
const FACT_MAX = 1000;

/** The page stands beside its picture, which knows its name before the notes are here. */
interface Beside {
  title: string;
  kind: PageKind;
  /** Whose notes these are, where there are several assistants'. */
  whose: string | null;
  /** What may have changed the notes: the page is read again when it was these, unless the person is writing in it. */
  news: NotesNews | null;
  /** What the page is linked with, both ways, in place of what each note says of it. */
  links: ReactNode;
  /** What the person themselves wrote under this name, above what the assistant knows. */
  own?: ReactNode;
}

interface NotePageProps {
  set: SetKey;
  path: string;
  beside?: Beside;
  onOpen: (path: string | null) => void;
  onDone: (done: Done) => void;
  onChat: (run: NoteRun) => void;
  /** The assistant was asked for something: its chat shows it. */
  onAsked?: () => void;
  /** Opens a tile of the board. */
  onTile: (tile: string) => void;
}

export function NotePage({ set, path, beside, onOpen, onDone, onChat, onAsked, onTile }: NotePageProps) {
  const { acting } = useSurroundings();
  const it = useNotePage({ set, path, news: beside?.news, onOpen, onDone, onAsked });
  const { shown, gone, error, met, busy, editing } = it;
  // The window to show notes in, and the note it was opened at.
  const [showing, setShowing] = useState<{ place: number | null } | null>(null);
  const page = shown?.page ?? null;
  const others = useOthersNotes(!beside && page !== null && factsOf(page).some((fact) => fact.links.some((link) => farIn(link.to))));
  const top = (
    <>
      {!beside && (
        <button type="button" className="knows-back" onClick={() => onOpen(null)}>
          <BackIcon size={13} /> {t('All notes')}
        </button>
      )}
      <PageHead page={page} beside={beside} />
    </>
  );
  if (gone || !page) {
    return (
      <div className="knows-page">
        {top}
        {gone ? (
          <p className="form-error" role="alert">
            {gone}
          </p>
        ) : (
          <OnItsWay />
        )}
      </div>
    );
  }
  // Older notes are no pages yet, and a page account has no notes of its own to show.
  const own: ShownPage | null = page.page && !acting ? { ...shown!, page } : null;
  const readers = own && { shown: own, set, busy, act: (work: () => Promise<Page>) => void it.share(work), onShow: (place: number | null) => setShowing({ place }) };
  // What was typed for a note that is no longer there is not lost: it stays, to be copied.
  const orphan = editing?.of === 'fact' && !factsOf(page).some((fact) => keyOf(fact) === editing.key) ? editing.text : null;
  return (
    <div className="knows-page" data-testid="knows-page" data-path={page.path}>
      {top}
      {readers && editing?.of !== 'text' && <PageReaders {...readers} />}
      {error && (
        <p className="form-error" role="alert" data-testid="knows-error">
          {error}
        </p>
      )}
      {orphan !== null && (
        <div className="dialog-notice" role="note">
          <p>{t('This is what you wrote:')}</p>
          <p className="knows-text">{orphan}</p>
        </div>
      )}
      {editing?.of === 'text' ? (
        <Edit
          label={t('Edit as text')}
          text={editing.text}
          rows={14}
          now={met ? page.text : null}
          hint={own && savedText(own, null)}
          busy={busy}
          onText={(text) => it.write({ of: 'text', text })}
          onCancel={() => it.write(null)}
          onSave={() => void it.act({ do: 'text', path, sha: page.sha, text: editing.text }, 'changed')}
        />
      ) : (
        <>
          <NotesOnPage it={it} parts={page.parts} path={path} readers={readers} others={others} beside={beside !== undefined} onOpen={onOpen} onChat={onChat} onTile={onTile} />
          {(own?.readers?.length ?? 0) > 0 && <p className="field-hint">{t('Whatever your assistant adds here stays yours until you show it.')}</p>}
          {beside?.links}
          {!beside && page.from.length > 0 && <LeadsHere from={page.from} onOpen={onOpen} />}
          <div className="knows-page-foot">
            <button type="button" className="button button-small" disabled={busy} onClick={() => it.write({ of: 'text', text: page.text })}>
              <PencilIcon size={12} /> {t('Edit as text')}
            </button>
            <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => void it.act({ do: 'delete', path, sha: page.sha }, 'deleted')}>
              <TrashIcon size={12} /> {page.page ? t('Delete this page') : t('Delete this file')}
            </button>
          </div>
        </>
      )}
      {showing && own && <ShowDialog set={set} shown={own} place={showing.place} onShown={it.setShown} onClose={() => setShowing(null)} />}
    </div>
  );
}

/** What the page is called and about. The same element before and after the page has come, so that the focus stays on it. */
function PageHead({ page, beside }: { page: NotePageShown | null; beside: Beside | undefined }) {
  const named = page ?? beside;
  if (!named) return null;
  return (
    <div className="knows-page-head">
      <h3 dir="auto" tabIndex={beside ? -1 : undefined}>
        {named.title}
      </h3>
      <Facts className="knows-entry-meta" of={[page && !page.page ? t('Older note') : pageKind(named.kind), beside?.whose]} />
      {beside?.own}
      {beside?.own && <h4>{t('What your assistant knows')}</h4>}
    </div>
  );
}

const OnItsWay = () => (useWaking() ? <WaitingForWorkspace /> : <LoadingRows />);

interface NotesOnPageProps extends Pick<NotePageProps, 'path' | 'onOpen' | 'onChat' | 'onTile'> {
  it: ReturnType<typeof useNotePage>;
  parts: readonly NotePart[];
  /** Who sees the notes, and the way to change that; null where that is nothing to the page. */
  readers: Omit<ComponentProps<typeof FactReaders>, 'fact' | 'place'> | null;
  others: FromOthers;
  beside: boolean;
}

/** The notes one by one, one of them in its field while the person changes it. */
function NotesOnPage({ it, parts, path, readers, others, beside, onOpen, onChat, onTile }: NotesOnPageProps) {
  const { shown, met, busy, asked, editing } = it;
  const { board } = useSurroundings();
  const tiles = useMemo(() => tilesOnBoard(board), [board]);
  const [looking, setLooking] = useState<{ owner: string; page: string } | null>(null);
  const facts = factsOf({ parts });
  /** Beside the picture the page has one list of all it is linked with, and a note says only which page is missing. A tile that is not on the board is not named. */
  const shows = (link: NoteLinkShown): boolean => {
    // A page of somebody else stands here while they show it, and beside the picture in the one list.
    if (farIn(link.to)) return !beside && pageOfOthers(others.now, farIn(link.to)) !== null;
    const tile = tileOf(link);
    return beside ? link.page === null && tile === null : tile === null || tiles.has(tile);
  };
  const oneOf = (fact: NoteFactShown) => {
    const line = { id: fact.id, sha: fact.sha };
    if (editing?.of === 'fact' && editing.key === keyOf(fact)) {
      return (
        <Edit
          label={t('Change this note')}
          text={editing.text}
          rows={3}
          max={FACT_MAX}
          now={met ? fact.text : null}
          hint={readers && savedText(readers.shown, fact)}
          busy={busy}
          onText={(text) => it.write({ ...editing, text })}
          onCancel={() => it.write(null)}
          onSave={() => void it.act({ do: 'change', path, fact: line, text: editing.text }, 'changed')}
        />
      );
    }
    return (
      <NoteFact
        fact={fact}
        links={fact.links.filter(shows)}
        tiles={tiles}
        others={others}
        run={fact.run ? shown?.runs[fact.run] : undefined}
        busy={busy}
        onOpen={onOpen}
        onTile={onTile}
        onChat={onChat}
        onLook={(owner, page) => setLooking({ owner, page })}
        readers={readers && <FactReaders {...readers} fact={fact} place={facts.indexOf(fact)} />}
        says={
          asked.has(fact.sha) ? null : (
            <TileSays fact={fact} tiles={tiles} busy={busy} onTakeOver={fact.id === null ? undefined : (tile) => void it.takeOver(fact, tile)} onRight={(stamp) => void it.act({ do: 'still', path, fact: line, stamp }, 'right')} />
          )
        }
        onChange={() => it.change(fact)}
        onDrop={() => void it.act({ do: 'drop', path, fact: line }, 'deleted')}
      />
    );
  };
  return (
    <>
      <ul className="knows-facts">
        {parts.map((part, index) =>
          'fact' in part ? (
            <li key={keyOf(part.fact)} className="knows-fact" data-testid="knows-fact" data-other={part.fact.other ? '' : undefined}>
              {oneOf(part.fact)}
            </li>
          ) : (
            <li key={`text-${index}`} className="knows-text" dir="auto">
              {part.text}
            </li>
          ),
        )}
        {parts.length === 0 && <li className="field-hint">{t('Nothing stands here yet.')}</li>}
      </ul>
      {looking && <NotesOfDialog owner={looking.owner} page={looking.page} onClose={() => setLooking(null)} />}
    </>
  );
}

/** The pages with a link to this one. */
function LeadsHere({ from, onOpen }: { from: readonly NoteLinkFrom[]; onOpen: (path: string) => void }) {
  return (
    <div className="knows-from">
      <h4>{t('Leads here')}</h4>
      <span className="knows-links">
        {from.map((link, index) => (
          <button key={index} type="button" className="knows-link" onClick={() => onOpen(link.page)}>
            <bdi>{link.title}</bdi>
            {link.why && <bdi className="knows-link-why">{link.why}</bdi>}
          </button>
        ))}
      </span>
    </div>
  );
}
