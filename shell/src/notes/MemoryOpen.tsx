// The opened tile of what the assistants know: one page in the middle of a picture (Picture.tsx) with the page itself
// beside it (PageBeside.tsx), everything at once (Everything.tsx), or what the person has to decide (ToCheck.tsx).
//
// - A tile that notes come from, or name, is a dot too, drawn as a small tile, while the person has it on
//   their board. A press opens it, and closing it, or Back, leads to the picture as it was.
// - In the place of an opened notebook the same picture has the person's own notes too (NotebookGraph.tsx).
//   What they wrote has a thicker line, whether an assistant has a page of that name or not.

import { useRef, useState } from 'react';
import { BackIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { WaitingForWorkspace } from '../components/Waking.tsx';
import { t } from '../i18n/index.ts';
import type { NotesOutline } from '../server/index.ts';
import { openFromTile } from '../sheet.ts';
import { useWaking } from '../workspace/index.ts';
import { checksCount, checksIn, offersTidying } from './checks.ts';
import type { Done } from './Done.tsx';
import { Everything } from './Everything.tsx';
import { Find, Whose } from './Find.tsx';
import { KnowsDialog } from './KnowsDialog.tsx';
import { PageBeside } from './PageBeside.tsx';
import { pageKey, type SetKey } from './pages.ts';
import { Picture } from './Picture.tsx';
import { useSurroundings, useTileChats } from './surroundings.ts';
import { TidyOffer } from './TidyOffer.tsx';
import { ToCheck } from './ToCheck.tsx';
import { leave, placeLeft, useShown, useWay, type Gone, type Notebook, type Shown, type View } from './way.ts';
import { nameOfSet } from './words.ts';

/** `notebook`: it stands in the place of one, with its notes too. */
export function MemoryOpen({ notebook }: { notebook?: Notebook }) {
  const { board } = useSurroundings();
  const [was] = useState(placeLeft);
  // Whose notes: undefined is everybody's.
  const [set, setSet] = useState<SetKey | undefined>(was?.set);
  const [done, setDone] = useState<{ at: string; set: SetKey; done: Done } | null>(null);
  const [gone, setGone] = useState<Gone | null>(null);
  const [older, setOlder] = useState<{ set: SetKey } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const shown = useShown(notebook, set, gone);
  const { none, known, pages, own, all, from } = shown;
  const { centre, view, setView, go, goBack, leavePage, place } = useWay(shown, was, notebook, root, (key) => setDone((one) => (one?.at === key ? one : null)));
  useTileChats(none === null);

  const openTile = (tile: string) => {
    if (tile === notebook?.tile) return notebook.onClose();
    leave({ set, ...place, tile });
    openFromTile(board!.board.pinned, tile);
  };
  const outlines = [...(known.outlines?.entries() ?? [])];
  const sets = outlines.filter(([, outline]) => outline.entries.some((entry) => entry.page)).map(([key]) => key);
  const checks = checksIn(known).filter((one) => set === undefined || one.set === set);
  const several = set === undefined && sets.length > 1;
  const olderSets = outlines.filter(([key, outline]) => (set === undefined || set === key) && hasOlder(outline)).map(([key]) => key);
  const olderWindow = older && <KnowsDialog set={older.set} onClose={() => setOlder(null)} />;
  const toNotes = notebook && <ToNotes onClose={notebook.onClose} />;
  if (none !== null && !notebook) return <div className="memory"><p className="memory-empty">{none}</p></div>;
  if (own.size === 0 && (known.outlines === null || (sets.length === 0 && all.size === 0))) {
    return (
      <div className="memory" ref={root}>
        {toNotes && <div className="memory-tools">{toNotes}</div>}
        <Nothing shown={shown} older={olderSets} onOlder={(key) => setOlder({ set: key })} />
        {olderWindow}
      </div>
    );
  }
  const chooseSet = (to: SetKey | undefined) => {
    setSet(to);
    setDone(null);
  };
  return (
    <div className="memory" ref={root} data-testid="memory" data-view={view}>
      <div className="memory-tools">
        {toNotes}
        <Find pages={all} hint={notebook ? t('Find a note, a person or a plan') : t('Find a person, a place or a plan')} several={several} onGo={go} />
        <Whose sets={sets} own={notebook !== undefined && notebook.notes.length > 0} chosen={set} onChoose={chooseSet} />
        <Views view={view} toCheck={checksCount(checks)} onView={setView} />
      </div>
      <Trouble shown={shown} />
      <TidyOffer offer={known.outlines !== null && offersTidying(known.outlines)} />
      {view === 'check' ? (
        <section className="memory-checks" aria-label={t('To check')}>
          <ToCheck
            key={set === undefined ? '*' : (set ?? '')}
            sets={checks}
            several={several}
            onOpen={(of, path) => {
              const key = pageKey(of, path);
              if (pages.has(key)) go(key);
              else setOlder({ set: of });
            }}
          />
        </section>
      ) : !centre ? (
        <p className="memory-empty">{t('It fills as you talk with your assistant.')}</p>
      ) : view === 'all' ? (
        <Everything pages={all} own={own.size} others={from ?? []} onGo={(key) => go(key)} onTile={openTile} />
      ) : (
        <div className="memory-parts">
          <Picture pages={all} centre={centre} onGo={(key) => go(key, { focus: key === centre.key })} onTile={openTile} back={goBack} root={root} />
          <PageBeside
            shown={shown}
            centre={centre}
            several={sets.length > 1}
            notebook={notebook}
            done={done}
            onDone={(what) => setDone({ at: centre.key, set: centre.set, done: what })}
            onDoneRead={() => {
              setDone(null);
              setGone(null);
            }}
            onGo={go}
            onGone={() => {
              setGone({ page: centre.key, read: known.outlines });
              leavePage();
            }}
            onTile={openTile}
          >
            {olderSets.map((key) => (
              <button key={key ?? ''} type="button" className="button button-small memory-older" onClick={() => setOlder({ set: key })}>
                <OlderWords set={key} />
              </button>
            ))}
          </PageBeside>
        </div>
      )}
      {olderWindow}
    </div>
  );
}

function ToNotes({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="button memory-back" onClick={onClose}>
      <BackIcon size={14} /> {t('Notes#back')}
    </button>
  );
}

/** The other views of the same notes. */
function Views({ view, toCheck, onView }: { view: View; toCheck: number; onView: (view: View) => void }) {
  return (
    <span className="memory-views">
      {(toCheck > 0 || view === 'check') && (
        <button type="button" className="button" aria-pressed={view === 'check'} data-testid="memory-check" onClick={() => onView(view === 'check' ? 'one' : 'check')}>
          {t('To check')} {toCheck > 0 && <span className="to-check-count">{toCheck}</span>}
        </button>
      )}
      <button type="button" className="button" onClick={() => onView(view === 'one' ? 'all' : 'one')}>
        {view === 'one' ? t('Everything at once') : t('One page at a time')}
      </button>
    </span>
  );
}

/** Whether these notes hold any from before there were pages, or a file that cannot be shown. */
const hasOlder = (outline: NotesOutline): boolean => outline.entries.some((entry) => !entry.page) || outline.left.length > 0;

function OlderWords({ set }: { set: SetKey }) {
  const around = useSurroundings();
  return set === null ? t('Older notes') : t('Older notes of “{title}”', { title: nameOfSet(around, set) });
}

/** In place of the picture, while there is no page: why, and what can be done. */
function Nothing({ shown: { none, known }, older, onOlder }: { shown: Shown; older: readonly SetKey[]; onOlder: (set: SetKey) => void }) {
  const waking = useWaking();
  return (
    <div className="memory-empty">
      {none !== null ? (
        <p>{t('No notes yet. Write one, and it shows here.')}</p>
      ) : known.error ? (
        <>
          <p className="form-error" role="alert">
            {known.error}
          </p>
          <button type="button" className="button" onClick={known.again}>
            {t('Try again')}
          </button>
        </>
      ) : known.outlines === null ? (
        waking ? <WaitingForWorkspace /> : <LoadingRows />
      ) : (
        <>
          <p>{older.length > 0 ? t('Your assistant has notes from before there were pages. It can sort them into pages that are linked with each other; then you see them here.') : t('It fills as you talk with your assistant.')}</p>
          {older.map((key) => (
            <button key={key ?? ''} type="button" className="button" onClick={() => onOlder(key)}>
              <OlderWords set={key} />
            </button>
          ))}
        </>
      )}
    </div>
  );
}

/** Above the picture: that the notes could not be read again, or are on their way. */
function Trouble({ shown: { none, known } }: { shown: Shown }) {
  return (
    <>
      {known.error && (
        <p className="form-error memory-trouble" role="alert">
          {known.error}
        </p>
      )}
      {/* The person's own notes are here at once, while a workspace that sleeps takes its time. */}
      {none === null && known.outlines === null && !known.error && (
        <p className="field-hint memory-trouble" role="status">
          {t('What your assistant knows is on its way.')}
        </p>
      )}
    </>
  );
}
