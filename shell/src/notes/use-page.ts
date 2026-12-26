// A page of the notes as it is now, and what the person does to it (NotePage.tsx shows it). A note is changed by the hash of
// its line, a page by that of its file: when it is another one by now, the page shows it and what the person typed stays in
// the field.

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import type { NoteFactShown, NotePage } from '../server/index.ts';
import { askAssistant, changePage, type Done } from './Done.tsx';
import { loadNotePage, useShownStamp } from './hub.ts';
import type { SetKey } from './pages.ts';
import type { NotesNews } from './reader.ts';
import { useSurroundings } from './surroundings.ts';
import { pageName } from './words.ts';

/** What the person writes: into one note, or into the whole page. */
type Editing = { of: 'text'; text: string } | { of: 'fact'; key: string; text: string };

/** What a note is told apart by on its page: its lasting id, else its line. */
export const keyOf = (fact: NoteFactShown): string => fact.id ?? fact.sha;

interface PageProps {
  set: SetKey;
  path: string;
  /** What may have changed the notes, where the page stands beside its picture: it is read again when it was these, unless the person is writing in it. */
  news: NotesNews | null | undefined;
  onOpen: (path: string | null) => void;
  onDone: (done: Done) => void;
  /** The assistant was asked for something: its chat shows it. */
  onAsked: (() => void) | undefined;
}

export function useNotePage({ set, path, news, onOpen, onDone, onAsked }: PageProps) {
  const around = useSurroundings();
  const [shown, setShown] = useState<NotePage | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  // It was another one when the person saved: what it says now stands above what they typed.
  const [met, setMet] = useState(false);
  const [busy, setBusy] = useState(false);
  // The notes, by their lines, that the assistant was asked to correct by what their tile says now.
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    setGone(null);
    try {
      setShown(await loadNotePage(set, path));
    } catch (failure) {
      setGone(errorSentence(failure));
    }
  }, [set, path]);
  useEffect(() => void load(), [load]);
  usePageAgain({ set, path, news, writing: editing !== null || busy, onNow: setShown });

  /** Does `work` while the page waits for it, and says what went wrong with it. */
  const doing = async (work: () => Promise<void>, failed: (failure: unknown) => Promise<void> | void = () => {}) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(errorSentence(failure));
      await failed(failure);
    } finally {
      setBusy(false);
    }
  };

  return {
    shown,
    setShown,
    gone,
    error,
    met,
    busy,
    asked,
    editing,
    /** What the person writes now; null leaves it. */
    write: setEditing,
    /** Begins to write into one note. */
    change: (fact: NoteFactShown) => {
      setError(null);
      setMet(false);
      setEditing({ of: 'fact', key: keyOf(fact), text: fact.text });
    },
    /** Does `change` to the page as it stands here, and offers what was there back. */
    act: (change: Parameters<typeof changePage>[1], what: Done['what']) => {
      setMet(false);
      return doing(
        async () => {
          const { after, back } = await changePage(set, change);
          setEditing(null);
          const undo = async () => {
            setShown(await back!());
            onOpen(path);
          };
          onDone({ what, undo: back && undo });
          if (after.page) setShown(after);
          else onOpen(null);
        },
        (failure) => {
          // It is another one now: shown as it is, and what the person typed stays in its field.
          const now = failure instanceof HubError && failure.details.page ? (failure.details as unknown as NotePage) : null;
          if (now) setShown((old) => ({ page: now.page, runs: now.runs, readers: now.readers ?? old?.readers }));
          setMet(now !== null);
        },
      );
    },
    /** Changes who sees something of the page. When it is another one by now it is shown as it is, and nobody sees what the person has not read. */
    share: (work: () => Promise<NotePage>) => {
      setMet(false);
      return doing(
        async () => setShown(await work()),
        async () => {
          const now = await loadNotePage(set, path).catch(() => null);
          if (now?.page) setShown(now);
        },
      );
    },
    /** What a tile says now into its note: the assistant's work, which reads the tile, and corrects what depends on the note too. */
    takeOver: (fact: NoteFactShown, tile: string) =>
      doing(async () => {
        await askAssistant(around, set, t('Your note {note} on the page “{page}” comes from the tile “{tile}”, which says something else now. Please correct the note by what the tile says, and look at what depends on it.', { note: fact.id!, page: pageName(path), tile }));
        setAsked((lines) => new Set([...lines, fact.sha]));
        onDone({ what: 'asked', undo: null });
        onAsked?.();
      }),
  };
}

/** Reads the page again when it may be another one. What stands there stays when it cannot be read now, and while the person is `writing`. */
function usePageAgain({ set, path, news, writing, onNow }: Pick<PageProps, 'set' | 'path' | 'news'> & { writing: boolean; onNow: (now: NotePage) => void }): void {
  const now = useRef({ writing, again: () => {} });
  now.current = {
    writing,
    again: () =>
      void loadNotePage(set, path).then(
        (page) => !now.current.writing && page.page && onNow(page),
        () => {},
      ),
  };
  const heard = useRef(news);
  useEffect(() => {
    if (!news || heard.current === news) return;
    heard.current = news;
    if (now.current.writing || (news.set !== undefined && news.set !== set)) return;
    // The person's own change of this page brought it along.
    if (news.page?.path === path) return void (news.page.now.page && onNow(news.page.now));
    now.current.again();
  }, [set, path, news, onNow]);
  // Somebody no longer wants to see it, or what they see is another one: who sees what is read again.
  const stamp = useShownStamp();
  const read = useRef(stamp);
  useEffect(() => {
    if (read.current === stamp) return;
    read.current = stamp;
    if (!now.current.writing) now.current.again();
  }, [stamp]);
}
