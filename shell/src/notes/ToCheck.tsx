// "To check": what only the person can decide about their assistant's notes, gone through one by one.
// Two notes that disagree, one that seems to be over, two pages that seem to be about the same thing
// (an assistant suggested all three), and what somebody else wrote and the person has not confirmed.
// It stands in the window with what an assistant knows (KnowsDialog.tsx) and in the opened tile (MemoryOpen.tsx).
//
// - Where somebody the person shows a page to still sees older words of it, the way there stands above all
//   of these (Readers.tsx asks it on the page).
// - Nothing goes without a press here, and the last answer can be taken back where it was given: a note
//   comes back with the text its page had right before.
// - An answered question is gone at once, before the notes are read again; the one answered last stays
//   in its place to say what was done, and takes the focus.

import { useRef, useState, type RefObject } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import type { CheckedNote } from '../server/index.ts';
import { AskOne } from './AskOne.tsx';
import { questionsOf, type ChecksOfSet, type Question } from './checks.ts';
import { askAssistant, changePage, DoneNotice, type Done } from './Done.tsx';
import { changeNotes } from './hub.ts';
import type { SetKey } from './pages.ts';
import { useSurroundings, type Surroundings } from './surroundings.ts';
import { nameOfAssistant, pageName } from './words.ts';

/** Questions shown before "Show all". */
const CHECKS_FIRST = 6;

// --- the answers ------------------------------------------------------------------------------------

async function changed(set: SetKey, what: Done['what'], change: Parameters<typeof changePage>[1]): Promise<Done> {
  const { back } = await changePage(set, change);
  return { what, undo: back && (async () => void (await back())) };
}

const remove = (set: SetKey, note: CheckedNote): Promise<Done> =>
  changed(set, 'deleted', note.fact ? { do: 'drop', path: note.path, fact: { id: note.fact.id, sha: note.sha } } : { do: 'delete', path: note.path, sha: note.sha });

const confirm = (set: SetKey, note: CheckedNote): Promise<Done> => changed(set, 'kept', { do: 'confirm', path: note.path, fact: { id: note.fact?.id ?? null, sha: note.sha } });

async function keep({ set, id }: Question): Promise<Done> {
  await changeNotes(set, { do: 'keep', id: id!, kept: true });
  return { what: 'kept', undo: async () => void (await changeNotes(set, { do: 'keep', id: id!, kept: false })) };
}

/** Two pages into one is the assistant's work, asked for in the person's words. The question goes once there is only one. */
async function join(around: Surroundings, { set, notes }: Question): Promise<Done> {
  await askAssistant(around, set, t('Please put your pages “{one}” and “{two}” together: move the notes of one to the other with their links, correct the pages that lead to it, and then delete the empty page.', { one: pageName(notes[0]!.path), two: pageName(notes[1]!.path) }));
  return { what: 'asked', undo: null };
}

/** The questions that are open, and the one answered last where it stood; `answer` does what an answer says. */
function useAnswers(questions: readonly Question[], list: RefObject<HTMLUListElement | null>, onChanged: (() => void) | undefined) {
  /** Answered here; the notes that were read may be from before that. */
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  /** The question answered last, where it stood; without `done` it was taken back. */
  const [last, setLast] = useState<{ question: Question; at: number; done: Done | null } | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const open = questions.filter(({ key }) => !answered.has(key));
  const isOpen = (question: Question) => open.some(({ key }) => key === question.key);
  const rows = last && !isOpen(last.question) ? [...open.slice(0, last.at), last.question, ...open.slice(last.at)] : open;

  /** The question's row takes the focus, or the list where that is gone. */
  const focusOn = (key: string) => window.requestAnimationFrame(() => ([...(list.current?.children ?? [])] as HTMLElement[]).concat(list.current ?? []).find((row) => row === list.current || row.dataset.key === key)?.focus({ preventScroll: true }));
  const answer = async (question: Question, work: () => Promise<Done>) => {
    setBusy(true);
    setFailed(null);
    try {
      const done = await work();
      const undo = done.undo;
      setLast({
        question,
        at: rows.slice(0, rows.findIndex(({ key }) => key === question.key)).filter(isOpen).length,
        done: {
          ...done,
          undo: undo && (async () => {
            await undo();
            setAnswered((keys) => new Set([...keys].filter((key) => key !== question.key)));
            setLast((one) => one && { ...one, done: null });
            onChanged?.();
          }),
        },
      });
      setAnswered((keys) => new Set([...keys, question.key]));
      focusOn(question.key);
    } catch (failure) {
      setFailed({ key: question.key, text: errorSentence(failure) });
      setLast((one) => (one?.question.key === question.key ? null : one));
    } finally {
      setBusy(false);
      // Also after a refusal: the note is another one by then.
      onChanged?.();
    }
  };
  return {
    rows,
    failed,
    busy,
    answer,
    doneOf: (question: Question) => (question.key === last?.question.key ? last.done : null),
    /** What was said of the last answer is done with. Taken back, or a new conversation begun: only the first leaves something here. */
    leave: (question: Question) => {
      setLast((one) => (one?.done ? null : one));
      focusOn(question.key);
    },
  };
}

// --- all of them ------------------------------------------------------------------------------------

interface ToCheckProps {
  sets: readonly ChecksOfSet[];
  /** Says whose notes each is about. */
  several: boolean;
  onOpen: (set: SetKey, path: string) => void;
  /** The person changed or answered something: the notes are to be read again. */
  onChanged?: () => void;
  /** The chat got a message, and is shown: what covers it is to close. */
  onChat?: () => void;
}

export function ToCheck({ sets, several, onOpen, onChanged, onChat }: ToCheckProps) {
  const around = useSurroundings();
  const list = useRef<HTMLUListElement>(null);
  const [all, setAll] = useState(false);
  const { rows, failed, busy, answer, doneOf, leave } = useAnswers(questionsOf(sets), list, onChanged);
  const shown = all ? rows : rows.slice(0, CHECKS_FIRST);
  const more = sets.reduce((sum, { checks }) => sum + checks.more, 0);
  const older = sets.flatMap(({ set, older: pages }) => pages.map((page) => ({ ...page, set })));

  const oneOf = (question: Question) => (
    <AskOne
      question={question}
      whose={several ? nameOfAssistant(around, question.set) : null}
      busy={busy}
      error={failed?.key === question.key ? failed.text : null}
      onOpen={(path) => onOpen(question.set, path)}
      onRemove={(note) => void answer(question, () => remove(question.set, note))}
      onConfirm={(note) => void answer(question, () => confirm(question.set, note))}
      onKeep={() => void answer(question, () => keep(question))}
      onJoin={() =>
        void answer(question, async () => {
          const done = await join(around, question);
          onChat?.();
          return done;
        })
      }
    />
  );
  return (
    <div className="to-check" data-testid="to-check">
      {older.length > 0 && <OlderPages pages={older} several={several} onOpen={onOpen} />}
      {rows.length === 0 ? (
        older.length === 0 && <p className="field-hint">{t('Nothing to check.')}</p>
      ) : (
        <ul className="to-check-list" ref={list} tabIndex={-1} aria-label={t('To check')}>
          {shown.map((question) => {
            const done = doneOf(question);
            return (
              <li key={question.key} className="to-check-row" data-why={question.why} data-key={question.key} data-done={done ? '' : undefined} tabIndex={-1}>
                {done ? <DoneNotice done={done} set={question.set} onDone={() => leave(question)} /> : oneOf(question)}
              </li>
            );
          })}
        </ul>
      )}
      {failed && !rows.some(({ key }) => key === failed.key) && (
        <p className="form-error" role="alert">
          {failed.text}
        </p>
      )}
      {shown.length < rows.length && (
        <button type="button" className="button button-small knows-more" onClick={() => setAll(true)}>
          {t('Show all {n}', { n: rows.length })}
        </button>
      )}
      {more > 0 && shown.length === rows.length && <p className="field-hint">{t('{n} more comes once these are done.|{n} more come once these are done.', { n: more })}</p>}
    </div>
  );
}

/** The pages of which somebody still sees older words: whether they get the new ones is decided on the page. */
function OlderPages({ pages, several, onOpen }: { pages: readonly { set: SetKey; path: string; title: string }[]; several: boolean; onOpen: ToCheckProps['onOpen'] }) {
  const around = useSurroundings();
  return (
    <ul className="to-check-list" aria-label={t('Notes you show others')}>
      {pages.map(({ set, path, title }) => (
        <li key={`${set ?? ''}\n${path}`} className="to-check-row" data-why="older">
          <div className="to-check-ask">
            <p className="to-check-question">{t('“{title}” is another one now, and somebody you show it to still sees the older words.', { title })}</p>
            <div className="to-check-foot">
              <span className="knows-links">{several && <span className="knows-entry-meta">{nameOfAssistant(around, set)}</span>}</span>
              <span className="to-check-answers">
                <button type="button" className="button button-small" onClick={() => onOpen(set, path)}>
                  {t('Look at it')}
                </button>
              </span>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
