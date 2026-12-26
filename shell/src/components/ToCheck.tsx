// "To check": what only the person can decide about their assistant's notes, gone through one by one.
// Two notes that disagree, one that seems to be over, two pages that seem to be about the same thing
// (an assistant suggested all three), and what somebody else wrote and the person has not confirmed.
// It stands in the window with what an assistant knows (Knows.tsx) and in the opened tile (Memory.tsx).
//
// - Where somebody the person shows a page to still sees older words of it, the way there stands above all
//   of these (ShowNotes.tsx asks it on the page).
// - Nothing goes without a press here, and the last answer can be taken back where it was given: a note
//   comes back with the text its page had right before.
// - An answered question is gone at once, before the notes are read again; the one answered last stays
//   in its place to say what was done, and takes the focus.
// - "Tidy notes", the routine that makes the suggestions, is offered here once the notes are many. It
//   changes none of them itself.

import { useEffect, useId, useRef, useState } from 'react';
import { ROUTINE_DAY_MAX, type CheckedNote, type NoteChecks, type NoteQuestion, type NotesOutline } from '../shared/index.ts';
import { useAction } from '../action.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { t } from '../i18n/index.ts';
import { ask, kept, useKept, type RoutineInput } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { ChatIcon, CheckIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { askAssistant, changePage, conversationOf, dayText, DoneNotice, nameOfAssistant, pageName, sourceText, type Done, type SetKey } from './NoteParts.tsx';

const ROUTINES = kept('GET /api/routines');

/** Questions shown before "Show all". */
const CHECKS_FIRST = 6;
/** With more pages than this in one set, the routine that looks through them is offered. */
const MANY_PAGES = 30;

export interface ChecksOfSet {
  set: SetKey;
  checks: NoteChecks;
  /** Pages of which somebody still sees older words: whether they get the new ones is decided on the page. */
  older: { path: string; title: string }[];
}

/** What there is to decide about one assistant's notes; nothing where there is nothing. */
export function checksOf(set: SetKey, { check, older: paths = [], entries }: NotesOutline): ChecksOfSet[] {
  const older = entries.filter((entry) => paths.includes(entry.path)).map(({ path, title }) => ({ path, title }));
  const checks = check ?? { items: [], more: 0, noOffer: false };
  return checks.items.length + checks.more + older.length > 0 ? [{ set, checks, older }] : [];
}

interface Question extends NoteQuestion {
  key: string;
  set: SetKey;
}

/** One question by what it is about: the same note with other words is another question. */
const questionKey = (set: SetKey, check: NoteQuestion): string => [set ?? '', check.why, ...check.notes.flatMap((note) => [note.path, note.sha])].join('\n');

export const checksCount = (sets: readonly ChecksOfSet[]): number => sets.reduce((sum, { checks, older }) => sum + checks.items.length + checks.more + older.length, 0);

interface ToCheckProps {
  sets: readonly ChecksOfSet[];
  /** Says whose notes each is about. */
  several: boolean;
  state: ClientState;
  client: BoardClient;
  onOpen: (set: SetKey, path: string) => void;
  /** The person changed or answered something: the notes are to be read again. */
  onChanged?: () => void;
  /** The chat got a message, and is shown: what covers it is to close. */
  onChat?: () => void;
}

export function ToCheck({ sets, several, state, client, onOpen, onChanged, onChat }: ToCheckProps) {
  /** Answered here; the notes that were read may be from before that. */
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  /** The question answered last, where it stood; without `done` it was taken back. */
  const [last, setLast] = useState<{ question: Question; at: number; done: Done | null } | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  const open = sets.flatMap(({ set, checks }) => checks.items.map((check): Question => ({ ...check, set, key: questionKey(set, check) }))).filter(({ key }) => !answered.has(key));
  const isOpen = (question: Question) => open.some(({ key }) => key === question.key);
  const rows = last && !isOpen(last.question) ? [...open.slice(0, last.at), last.question, ...open.slice(last.at)] : open;
  const shown = all ? rows : rows.slice(0, CHECKS_FIRST);
  const more = sets.reduce((sum, { checks }) => sum + checks.more, 0);
  const older = sets.flatMap(({ set, older: pages }) => pages.map((page) => ({ ...page, set })));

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

  const changed = async (set: SetKey, what: Done['what'], change: Parameters<typeof changePage>[2]): Promise<Done> => {
    const { back } = await changePage(client, set, change);
    return { what, undo: back && (async () => void (await back())) };
  };
  const remove = (question: Question, note: CheckedNote) =>
    void answer(question, () => changed(question.set, 'deleted', note.fact ? { do: 'drop', path: note.path, fact: { id: note.fact.id, sha: note.sha } } : { do: 'delete', path: note.path, sha: note.sha }));
  const confirm = (question: Question, note: CheckedNote) => void answer(question, () => changed(question.set, 'kept', { do: 'confirm', path: note.path, fact: { id: note.fact?.id ?? null, sha: note.sha } }));
  const keep = (question: Question) =>
    void answer(question, async () => {
      const [set, id] = [question.set, question.id!];
      await client.changeNotes(set, { do: 'keep', id, kept: true });
      return { what: 'kept', undo: async () => void (await client.changeNotes(set, { do: 'keep', id, kept: false })) };
    });
  /** Two pages into one is the assistant's work, asked for in the person's words. The question goes once there is only one. */
  const join = (question: Question) =>
    void answer(question, async () => {
      const { set, notes } = question;
      await askAssistant(client, state, set, t('Please put your pages “{one}” and “{two}” together: move the notes of one to the other with their links, correct the pages that lead to it, and then delete the empty page.', { one: pageName(notes[0]!.path), two: pageName(notes[1]!.path) }));
      onChat?.();
      return { what: 'asked', undo: null };
    });

  return (
    <div className="to-check" data-testid="to-check">
      {older.length > 0 && (
        <ul className="to-check-list" aria-label={t('Notes you show others')}>
          {older.map(({ set, path, title }) => (
            <li key={`${set ?? ''}\n${path}`} className="to-check-row" data-why="older">
              <div className="to-check-ask">
                <p className="to-check-question">{t('“{title}” is another one now, and somebody you show it to still sees the older words.', { title })}</p>
                <div className="to-check-foot">
                  <span className="knows-links">{several && <span className="knows-entry-meta">{nameOfAssistant(state, set)}</span>}</span>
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
      )}
      {rows.length === 0 ? (
        older.length === 0 && <p className="field-hint">{t('Nothing to check.')}</p>
      ) : (
        <ul className="to-check-list" ref={list} tabIndex={-1} aria-label={t('To check')}>
          {shown.map((question) => {
            const done = question.key === last?.question.key ? last.done : null;
            const whose = several ? nameOfAssistant(state, question.set) : null;
            return (
              <li key={question.key} className="to-check-row" data-why={question.why} data-key={question.key} data-done={done ? '' : undefined} tabIndex={-1}>
                {done ? (
                  <DoneNotice
                    done={done}
                    conversation={conversationOf(state, question.set)}
                    client={client}
                    // Taken back, or a new conversation begun: only the first leaves something here.
                    onDone={() => {
                      setLast((one) => (one?.done ? null : one));
                      focusOn(question.key);
                    }}
                  />
                ) : (
                  <Ask
                    question={question}
                    whose={whose}
                    state={state}
                    busy={busy}
                    error={failed?.key === question.key ? failed.text : null}
                    onOpen={(path) => onOpen(question.set, path)}
                    onRemove={(note) => remove(question, note)}
                    onConfirm={(note) => confirm(question, note)}
                    onKeep={() => keep(question)}
                    onJoin={() => join(question)}
                  />
                )}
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

const QUESTIONS: Record<NoteQuestion['why'], (page: boolean) => string> = {
  clash: () => t('Two notes disagree. Which one is right?'),
  over: (page) => (page ? t('This page seems to be over. Delete it?') : t('This seems to be over. Delete it?')),
  same: () => t('Two pages seem to be about the same thing.'),
  other: () => t('Somebody else wrote this. Is it right?'),
};

/** One question, with what it is about and its answers. */
function Ask({
  question,
  whose,
  state,
  busy,
  error,
  onOpen,
  onRemove,
  onConfirm,
  onKeep,
  onJoin,
}: {
  question: Question;
  whose: string | null;
  state: ClientState;
  busy: boolean;
  error: string | null;
  onOpen: (path: string) => void;
  onRemove: (note: CheckedNote) => void;
  onConfirm: (note: CheckedNote) => void;
  onKeep: () => void;
  onJoin: () => void;
}) {
  const heading = useId();
  const { why, notes, says } = question;
  const [first] = notes as [CheckedNote];
  const pages = notes.filter((note, index) => notes.findIndex(({ path }) => path === note.path) === index);
  return (
    <div className="to-check-ask" role="group" aria-labelledby={heading}>
      <p className="to-check-question" id={heading}>
        {QUESTIONS[why](first.fact === null)}
      </p>
      {why === 'clash' ? (
        <>
          <div className="to-check-both">
            {notes.map((note, index) => (
              <button key={note.sha} type="button" className="to-check-choice" disabled={busy} onClick={() => onRemove(notes[1 - index]!)}>
                <CheckedText note={note} state={state} />
              </button>
            ))}
          </div>
          <p className="field-hint">{t('Press the one that is right. The other one is deleted.')}</p>
        </>
      ) : (
        first.fact && <CheckedText note={first} state={state} />
      )}
      {says && (
        <p className="field-hint" dir="auto">
          {t('Your assistant: “{says}”', { says })}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="to-check-foot">
        <span className="knows-links">
          {pages.map((page) => (
            <button key={page.path} type="button" className="knows-link" title={t('Show this page')} onClick={() => onOpen(page.path)}>
              <bdi>{page.title}</bdi>
            </button>
          ))}
          {whose !== null && <span className="knows-entry-meta">{whose}</span>}
        </span>
        <span className="to-check-answers">
          {why === 'other' && (
            <button type="button" className="button button-small" disabled={busy} onClick={() => onConfirm(first)}>
              <CheckIcon size={12} /> {t('That is right')}
            </button>
          )}
          {why === 'same' && (
            <button type="button" className="button button-small" disabled={busy} onClick={onJoin}>
              <ChatIcon size={12} /> {t('Put them together')}
            </button>
          )}
          {(why === 'over' || why === 'other') && (
            <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => onRemove(first)}>
              <TrashIcon size={12} /> {t('Delete')}
            </button>
          )}
          {why !== 'other' && (
            <button type="button" className="button button-small" disabled={busy} onClick={onKeep}>
              {why === 'clash' ? t('Both are right') : why === 'same' ? t('They are different') : t('Keep it')}
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

/** The words of a note, and below them where it comes from and its day. */
function CheckedText({ note: { fact, title }, state }: { note: CheckedNote; state: ClientState }) {
  const meta = fact && [sourceText(fact, undefined, state), fact.date ? dayText(fact.date) : null].filter(Boolean).join(', ');
  return (
    <>
      <span className="knows-text" dir="auto">
        {fact?.text ?? title}
      </span>
      {meta && <span className="knows-entry-meta">{meta}</span>}
    </>
  );
}

// --- the routine that makes suggestions -------------------------------------------------------------

/** "Tidy notes" as the offer makes it: once a month from today's day on, and only what is new told. */
function tidyRoutine(): RoutineInput {
  return {
    title: t('Tidy notes'),
    prompt: t('Look through what you noted and suggest what I could tidy.'),
    schedule: { kind: 'monthly', day: Math.min(new Date().getDate(), ROUTINE_DAY_MAX), time: '10:00' },
    quiet: true,
    tidies: true,
  };
}

/** Whether there are enough notes for the offer, by those that were read and the files of the others, and the person did not say no to it. */
export function offersTidying(read: ReadonlyMap<SetKey, NotesOutline>): boolean {
  const board = read.get(null);
  if (!board || board.check.noOffer) return false;
  return [...read.values()].some(({ entries }) => entries.filter((entry) => entry.page).length > MANY_PAGES) || (board.sets ?? []).some(({ key, files }) => !read.has(key) && files > MANY_PAGES);
}

/** The offer of "Tidy notes" (`offer`: offersTidying), as long as no routine of the person's does it. What was answered stays to be read. */
export function TidyOffer({ offer, client }: { offer: boolean; client: BoardClient }) {
  const heading = useId();
  const box = useRef<HTMLElement>(null);
  const [said, setSaid] = useState<{ yes: string } | 'no' | 'runs' | null>(null);
  const { busy, error, run } = useAction();
  const routines = useKept(ROUTINES).value;
  const known = routines !== null;
  useEffect(() => {
    if (offer && !known) void ROUTINES.load();
  }, [offer, known]);
  // While it is being set up the routine is there already: the box stays, and the focus with it.
  if (said === null && busy === null && (!offer || !routines || routines.routines.some((routine) => routine.tidies))) return null;
  const act = (work: () => Promise<NonNullable<typeof said>>) =>
    run(async () => {
      setSaid(await work());
      window.requestAnimationFrame(() => box.current?.focus({ preventScroll: true }));
    });
  const place = settingsPlace('routines');
  return (
    <section className="tidy-offer" ref={box} tabIndex={-1} aria-labelledby={heading} data-testid="tidy-offer">
      <h4 id={heading}>{t('Tidy notes once a month?')}</h4>
      <p className="field-hint" role={said === null ? undefined : 'status'}>
        {said === null
          ? t('Your assistant has many pages by now. Once a month it can look for notes that disagree, that are over or that stand there twice. It changes nothing: what it finds waits for you under “To check”.')
          : said === 'no'
            ? t('You are not asked again. You can still add such a routine in {place}.', { place })
            : said === 'runs'
              ? t('It is looking through your notes. What it finds stands under “To check” when it is done.')
              : t('It looks through your notes every month from now on. You can change that in {place}.', { place })}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <span className="knows-done-actions">
        {said === null && (
          <>
            <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void act(async () => ({ yes: (await ask('POST /api/routines', { body: tidyRoutine() })).id }))}>
              {busy && <SpinnerIcon size={12} />} {t('Yes, once a month')}
            </button>
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act(async () => (await client.changeNotes(null, { do: 'no-offer' }), 'no'))}>
              {t('No, thanks')}
            </button>
          </>
        )}
        {typeof said === 'object' && said !== null && (
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act(async () => (await ask('POST /api/routines/{id}/run', { id: said.yes }), 'runs'))}>
            {busy && <SpinnerIcon size={12} />} {t('Look now')}
          </button>
        )}
      </span>
    </section>
  );
}
