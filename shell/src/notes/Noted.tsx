// What one assistant noted, in the window with what it knows (KnowsDialog.tsx): its pages, notes from before there were pages,
// and what cannot be shown; for the board the assistants of the tiles too.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../action.ts';
import { Facts } from '../components/Facts.tsx';
import { ChatIcon, SearchIcon, TrashIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { WaitingForWorkspace } from '../components/Waking.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import type { AssistantWish, NoteLeft, NoteListed, NotesOutline } from '../server/index.ts';
import { useWaking } from '../workspace/index.ts';
import { checksCount, checksOf, offersTidying } from './checks.ts';
import { askAssistant, type Done } from './Done.tsx';
import { changeNotes, loadNotes } from './hub.ts';
import type { SetKey } from './pages.ts';
import { useSurroundings, type Surroundings } from './surroundings.ts';
import { TidyOffer } from './TidyOffer.tsx';
import { ToCheck } from './ToCheck.tsx';
import { dayText, nameOfSet, pageKind } from './words.ts';

/** Pages shown before "Show all", and from how many on they can be searched. */
const PAGES_FIRST = 12;

/** Why a file of the notes cannot be shown. */
const LEFT: Record<NoteLeft['why'], () => string> = {
  link: () => t('It is a link to somewhere else.'),
  folder: () => t('It lies too deep in folders.'),
  kind: () => t('It is no text file.'),
  size: () => t('It is too large.'),
  many: () => t('There are too many notes to show it as well.'),
  text: () => t('It holds no text.'),
  closed: () => t('It cannot be opened from here.'),
};

/** The outline of one set, read again after every change: one question at a time, and once more when something changed meanwhile. */
function useOutline(set: SetKey, read: Map<SetKey, NotesOutline>) {
  const [outline, setOutline] = useState<NotesOutline | null>(read.get(set) ?? null);
  const [error, setError] = useState<string | null>(null);
  const reading = useRef<{ again: boolean } | null>(null);
  const load = useCallback(async () => {
    if (reading.current) {
      reading.current.again = true;
      return;
    }
    setError(null);
    try {
      do {
        reading.current = { again: false };
        const loaded = await loadNotes(set);
        read.set(set, loaded);
        if (!reading.current.again) setOutline(loaded);
      } while (reading.current.again);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      reading.current = null;
    }
  }, [set, read]);
  useEffect(() => void load(), [load]);
  return { outline, error, load };
}

/** What the person looks for among the pages, and whether they asked for all of them. */
interface Search {
  query: string;
  all: boolean;
}

interface NotedProps {
  set: SetKey;
  /** The outlines this window has read before. */
  read: Map<SetKey, NotesOutline>;
  wishes: readonly AssistantWish[];
  onOpen: (path: string) => void;
  onSet: (set: string) => void;
  onDone: (done: Done) => void;
  onChat: () => void;
}

export function Noted({ set, read, wishes, onOpen, onSet, onDone, onChat }: NotedProps) {
  const around = useSurroundings();
  const waking = useWaking();
  const { outline, error, load } = useOutline(set, read);
  const [search, setSearch] = useState<Search>({ query: '', all: false });
  const action = useAction();
  // The person answered a question here: its part stays, with the way back, when that was the last one.
  const [checking, setChecking] = useState(false);
  const headingId = useId();
  const checks = outline ? checksOf(set, outline) : [];
  const toCheck = checksCount(checks);
  const others = set === null ? otherSets(around, outline, wishes) : [];
  return (
    <>
      {(toCheck > 0 || checking) && (
        <section className="share-section" aria-labelledby={`${headingId}-check`} data-testid="knows-check">
          <h3 className="share-heading" id={`${headingId}-check`}>
            {t('To check')} {toCheck > 0 && <span className="to-check-count">{toCheck}</span>}
          </h3>
          <ToCheck
            sets={checks}
            several={false}
            onOpen={(_, path) => onOpen(path)}
            onChanged={() => {
              setChecking(true);
              void load();
            }}
            onChat={onChat}
          />
        </section>
      )}
      {set === null && <TidyOffer offer={outline !== null && offersTidying(new Map([[null, outline]]))} />}
      <section className="share-section" aria-labelledby={headingId} data-testid="knows-noted">
        <h3 className="share-heading" id={headingId}>
          {t('What it noted')}
        </h3>
        {error ? (
          <div className="knows-failed">
            <p className="form-error" role="alert">
              {error}
            </p>
            <button type="button" className="button button-small" onClick={() => void load()}>
              {t('Try again')}
            </button>
          </div>
        ) : outline === null ? (
          waking ? <WaitingForWorkspace /> : <LoadingRows />
        ) : outline.entries.length === 0 && outline.left.length === 0 && outline.more === 0 ? (
          <p className="field-hint">{t('Nothing yet. It writes down what you tell it and what will matter later.')}</p>
        ) : (
          <All set={set} outline={outline} search={search} onSearch={setSearch} action={action} onOpen={onOpen} onDone={onDone} onChat={onChat} onChanged={load} />
        )}
      </section>
      {others.length > 0 && (
        <section className="share-section" aria-labelledby={`${headingId}-others`} data-testid="knows-others">
          <h3 className="share-heading" id={`${headingId}-others`}>
            {t('The assistants of your tiles')}
          </h3>
          <ul className="knows-list">
            {others.map(({ key, name, files }) => (
              <li key={key}>
                <button type="button" className="knows-entry" data-set={key} onClick={() => onSet(key)}>
                  <span className="knows-entry-title" dir="auto">
                    {name}
                  </span>
                  <span className="knows-entry-meta">{files > 0 ? t('{n} page|{n} pages', { n: files }) : t('Nothing noted yet')}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The message "Sort into pages" sends, in the person's language and as theirs. */
const sortRequest = () =>
  t('Please sort your older notes into pages: one page for each person, place, plan, habit or topic, linked where they have to do with each other. Leave the old files as they are. I will look at the pages first and then delete the files myself.');

/** The other assistants that have a chat, notes or a wish of their own, by the names of their tiles. */
function otherSets(around: Surroundings, outline: NotesOutline | null, wishes: readonly AssistantWish[]): { key: string; name: string; files: number }[] {
  const files = new Map((outline?.sets ?? []).map((s) => [s.key, s.files]));
  const keys = new Set([...(around.tileChats ?? []).map((c) => c.widget), ...files.keys(), ...wishes.flatMap((w) => (w.set === null ? [] : [w.set]))]);
  return [...keys].map((key) => ({ key, name: nameOfSet(around, key), files: files.get(key) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name));
}

interface AllProps extends Pick<NotedProps, 'set' | 'onOpen' | 'onDone' | 'onChat'> {
  outline: NotesOutline;
  search: Search;
  onSearch: (search: Search) => void;
  action: ReturnType<typeof useAction>;
  /** The notes are to be read again. */
  onChanged: () => Promise<void>;
}

/** All it noted, with what can be done to it. */
function All({ set, outline, search, onSearch, action: { busy, error, run }, onOpen, onDone, onChat, onChanged }: AllProps) {
  const around = useSurroundings();
  const pages = outline.entries.filter((e) => e.page).sort((a, b) => (b.newest ?? '').localeCompare(a.newest ?? '') || a.title.localeCompare(b.title));
  const older = outline.entries.filter((e) => !e.page);
  const wanted = search.query.trim().toLocaleLowerCase();
  const found = wanted ? pages.filter((e) => `${e.title}\n${e.about}`.toLocaleLowerCase().includes(wanted)) : pages;
  const shown = search.all || wanted ? found : found.slice(0, PAGES_FIRST);
  const sort = async () => {
    await askAssistant(around, set, sortRequest());
    onChat();
  };
  const remove = async (path: string) => {
    await changeNotes(set, { do: 'delete', path, sha: null });
    onDone({ what: 'deleted', undo: null });
    await onChanged();
  };
  const clear = async () => {
    // Also when some of it stayed: what is left is shown.
    try {
      await changeNotes(set, { do: 'clear' });
      onDone({ what: 'deleted', undo: null });
    } finally {
      await onChanged();
    }
  };
  return (
    <>
      {pages.length > PAGES_FIRST && (
        <label className="knows-search">
          <SearchIcon size={14} />
          <input className="input" type="search" value={search.query} placeholder={t('Find a page')} aria-label={t('Find a page')} onChange={(event) => onSearch({ ...search, query: event.target.value })} />
        </label>
      )}
      {shown.length > 0 && <Entries entries={shown} onOpen={onOpen} />}
      {wanted && found.length === 0 && <p className="field-hint">{t('No page has these words.')}</p>}
      {shown.length < found.length && (
        <button type="button" className="button button-small knows-more" onClick={() => onSearch({ ...search, all: true })}>
          {t('Show all {n}', { n: found.length })}
        </button>
      )}
      {older.length > 0 && !wanted && (
        <div className="knows-older" data-testid="knows-older">
          <h4>{t('Older notes')}</h4>
          <Entries entries={older} onOpen={onOpen} />
          <p className="field-hint">{t('Your assistant can sort these into pages that are linked with each other. The old files stay until you delete them.')}</p>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(sort)}>
            <ChatIcon size={12} /> {t('Sort into pages')}
          </button>
        </div>
      )}
      {(outline.left.length > 0 || outline.more > 0) && !wanted && <CannotBeShown left={outline.left} more={outline.more} busy={busy !== null} onRemove={(path) => void run(() => remove(path))} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <DeleteAll busy={busy !== null} onDelete={() => void run(clear)} />
    </>
  );
}

function Entries({ entries, onOpen }: { entries: readonly NoteListed[]; onOpen: (path: string) => void }) {
  return (
    <ul className="knows-list">
      {entries.map((entry) => (
        <li key={entry.path}>
          <button type="button" className="knows-entry" data-path={entry.path} onClick={() => onOpen(entry.path)}>
            <span className="knows-entry-title" dir="auto">
              {entry.title}
            </span>
            <Facts className="knows-entry-meta" of={[entry.page && pageKind(entry.kind), entry.newest && dayText(entry.newest)]} />
            {entry.about && (
              <span className="knows-entry-about" dir="auto">
                {entry.about}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Files among the notes that are none, each with why, and `more` that are not named. */
function CannotBeShown({ left, more, busy, onRemove }: { left: readonly NoteLeft[]; more: number; busy: boolean; onRemove: (path: string) => void }) {
  return (
    <div className="knows-older" data-testid="knows-left">
      <h4>{t('Cannot be shown')}</h4>
      <ul className="knows-list">
        {left.map(({ path, why }) => (
          <li key={path} className="knows-left">
            <span>
              <span className="knows-entry-title">{path}</span>
              <span className="knows-entry-meta">{LEFT[why]()}</span>
            </span>
            <button type="button" className="icon-button" aria-label={t('Delete {title}', { title: path })} disabled={busy} onClick={() => onRemove(path)}>
              <TrashIcon size={14} />
            </button>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="field-hint">{t('{n} more is not named here.|{n} more are not named here.', { n: more })}</p>}
    </div>
  );
}

/** "Delete all", which asks once more. */
function DeleteAll({ busy, onDelete }: { busy: boolean; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="button button-small button-danger knows-clear" onClick={() => setAsking(true)}>
        {t('Delete all')}
      </button>
    );
  }
  return (
    <div className="dialog-notice dialog-notice-action" role="group" aria-label={t('Delete all')}>
      <p>{t('Delete everything it noted? This cannot be undone.')}</p>
      <span className="knows-done-actions">
        <button type="button" className="button button-small" autoFocus onClick={() => setAsking(false)}>
          {t('Keep it')}
        </button>
        <button
          type="button"
          className="button button-small button-danger"
          disabled={busy}
          onClick={() => {
            setAsking(false);
            onDelete();
          }}
        >
          {t('Delete all')}
        </button>
      </span>
    </div>
  );
}
