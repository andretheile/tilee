// The first step of the First steps card (FirstSteps.tsx): two questions, then a few ready-made tiles
// suggested from the answers (arriving.ts), which the person ticks and adds with one press. The
// answers live in this component only: nothing goes to the hub but the takes themselves, one after
// another through the client's take call, which refuses a second take while one waits. Where there is
// room, what the tiles look like stands beside it (ArriveExamples.tsx).

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { LibraryEntry, ThemeTokens } from '@tilee/hub/shared';
import { suggest, TICKED, TOPICS, WHO, type Answers, type Topic, type Who } from '../arriving.ts';
import type { BoardClient } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { language, t } from '../i18n/index.ts';
import { ArriveExamples } from './ArriveExamples.tsx';
import { SpinnerIcon } from './icons.tsx';
import { outcomeText, takeErrorText } from './Take.tsx';

const WHO_WORDS: Record<Who, () => string> = {
  me: () => t('Just me'),
  family: () => t('Me and my family'),
  flatshare: () => t('A flatshare'),
};

/** The step's main button: this step is the one the card shows. */
const PRIMARY = 'button button-small button-primary';

const TOPIC_WORDS: Record<Topic, () => string> = {
  everyday: () => t('Everyday and shopping'),
  money: () => t('Money'),
  dates: () => t('Dates and deadlines'),
  habits: () => t('Habits and learning'),
};

interface Props {
  client: BoardClient;
  tokens: ThemeTokens;
  /** The server's name (APP_NAME). */
  app: string;
  /** The board has a workspace, or gets one now: a starter with a script may be suggested. */
  workspaceReady: boolean;
  /** The server is still making it, and the board takes nothing meanwhile: what the person adds waits for it. */
  making: boolean;
  /** The person chose: the card holds this step until they added or skipped. */
  onChoosing: () => void;
  onSkip: () => void;
  /** Every ticked tile was added, by their titles. */
  onAdded: (titles: string[]) => void;
}

type View =
  | { kind: 'questions' }
  | { kind: 'loading' }
  | { kind: 'suggestions'; entries: LibraryEntry[] }
  | { kind: 'failed'; error: string };

export function SuggestTiles({ client, tokens, app, workspaceReady, making, onChoosing, onSkip, onAdded }: Props) {
  const [answers, setAnswers] = useState<Answers>({ who: null, topics: [] });
  const [view, setView] = useState<View>({ kind: 'questions' });
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<{ title: string; i: number; n: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** "Add" was pressed while the workspace is being made: added as soon as it is there. */
  const [held, setHeld] = useState(false);
  const whoName = useId();
  const whoLabel = useId();
  const topicsLabel = useId();
  const listLabel = useId();

  const show = async () => {
    onChoosing();
    setError(null);
    setView({ kind: 'loading' });
    try {
      const lang = language();
      const entries = suggest((await client.library(lang)).entries, answers, { workspaceReady, lang });
      setTicked(new Set(entries.slice(0, TICKED).map((e) => e.id)));
      setView({ kind: 'suggestions', entries });
    } catch (failure) {
      setView({ kind: 'failed', error: takeErrorText(failure) });
    }
  };

  const change = () => {
    setError(null);
    setHeld(false);
    setView({ kind: 'questions' });
  };

  const add = async (entries: LibraryEntry[]) => {
    const chosen = entries.filter((e) => ticked.has(e.id));
    const added: LibraryEntry[] = [];
    setError(null);
    try {
      for (const [i, entry] of chosen.entries()) {
        setAdding({ title: entry.title, i: i + 1, n: chosen.length });
        let failed: string | null = null;
        try {
          const outcome = await client.takeEntry(entry.id, { version: entry.version, place: true }, language());
          if (!outcome.ok || !outcome.widget) failed = outcomeText(outcome);
        } catch (failure) {
          failed = takeErrorText(failure);
        }
        if (failed !== null) {
          // What was not added stays in the list, still ticked.
          setError(failed);
          setView({ kind: 'suggestions', entries: entries.filter((e) => !added.includes(e)) });
          return;
        }
        added.push(entry);
      }
      onAdded(added.map((e) => e.title));
    } finally {
      setAdding(null);
    }
  };

  const press = (entries: LibraryEntry[]) => {
    if (!making) return void add(entries);
    setError(null);
    setHeld(true);
  };
  // As this render has it: the ticks and the list of when the workspace is there.
  const addHeld = useRef(() => {});
  addHeld.current = () => {
    if (view.kind === 'suggestions') void add(view.entries);
  };
  useEffect(() => {
    if (!held || making) return;
    setHeld(false);
    addHeld.current();
  }, [held, making]);

  const lang = language();
  // The step's words, and beside them the tiles they come to so far.
  const beside = (words: ReactNode) => (
    <div className="first-step-beside">
      <div className="first-step-words">{words}</div>
      <ArriveExamples client={client} tokens={tokens} choose={(all) => (view.kind === 'suggestions' ? view.entries : suggest(all, answers, { workspaceReady, lang }))} />
    </div>
  );

  if (view.kind === 'questions' || view.kind === 'loading' || view.kind === 'failed') {
    return beside(
      <>
        <p>{t('Answer two questions and {app} suggests a few ready-made tiles. They work without any AI.', { app })}</p>
        {making && <p>{t('Your workspace is being set up, which takes about a minute. You can choose already.')}</p>}
        <div className="arrive-question">
          <p className="arrive-ask" id={whoLabel}>
            {t('Who uses your board?')}
          </p>
          <div className="arrive-topics" role="radiogroup" aria-labelledby={whoLabel}>
            {WHO.map((who) => (
              <label key={who} className="arrive-topic">
                <input type="radio" className="sr-only" name={whoName} checked={answers.who === who} onChange={() => setAnswers({ ...answers, who })} />
                <span>{WHO_WORDS[who]()}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="arrive-question">
          <p className="arrive-ask" id={topicsLabel}>
            {t('What should it help with? Choose any.')}
          </p>
          <div className="arrive-topics" role="group" aria-labelledby={topicsLabel}>
            {TOPICS.map((topic) => {
              const on = answers.topics.includes(topic);
              return (
                <button
                  key={topic}
                  type="button"
                  className="arrive-topic"
                  aria-pressed={on}
                  onClick={() => setAnswers({ ...answers, topics: on ? answers.topics.filter((x) => x !== topic) : [...answers.topics, topic] })}
                >
                  {TOPIC_WORDS[topic]()}
                </button>
              );
            })}
          </div>
        </div>
        {view.kind === 'failed' && (
          <p className="form-error" role="alert">
            {view.error}
          </p>
        )}
        <div className="first-step-actions">
          <button type="button" className={PRIMARY} disabled={view.kind === 'loading'} onClick={() => void show()}>
            {view.kind === 'loading' && <SpinnerIcon size={12} />}
            {t('Show suggestions')}
          </button>
          <button type="button" className="link-button" onClick={onSkip}>
            {t('Skip')}
          </button>
        </div>
      </>
    );
  }

  const entries = view.entries;
  if (entries.length === 0) {
    return beside(
      <>
        <p role="status">{t('Nothing in this gallery fits these answers yet.')}</p>
        <div className="first-step-actions">
          <button type="button" className={PRIMARY} onClick={change}>
            {t('Change answers')}
          </button>
          <a className="button button-small" href="/gallery" onClick={linkTo('/gallery')}>
            {t('Open the gallery')}
          </a>
        </div>
      </>
    );
  }
  const count = entries.filter((e) => ticked.has(e.id)).length;
  return beside(
    <>
      <p className="arrive-ask" id={listLabel}>
        {t('Suggested for you')}
      </p>
      <ul className="arrive-list" aria-labelledby={listLabel}>
        {entries.map((entry) => (
          <li key={entry.id} data-entry={entry.id}>
            <label className="arrive-row">
              <input
                type="checkbox"
                checked={ticked.has(entry.id)}
                disabled={adding !== null || held}
                onChange={(event) => {
                  const next = new Set(ticked);
                  if (event.target.checked) next.add(entry.id);
                  else next.delete(entry.id);
                  setTicked(next);
                }}
              />
              <span className="arrive-row-text">
                <span className="arrive-title">{entry.title}</span>
                {entry.description && (
                  <span className="arrive-desc" title={entry.description}>
                    {entry.description}
                  </span>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p>{t('Each starts empty, ready for your own entries.')}</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="first-step-actions">
        <button type="button" className={PRIMARY} disabled={count === 0 || adding !== null || held} onClick={() => press(entries)}>
          {(adding || held) && <SpinnerIcon size={12} />}
          {t('Add 1 tile to my board|Add {n} tiles to my board', { n: count })}
        </button>
      </div>
      {held && (
        <p className="share-hint" role="status">
          {t('Your workspace is still being set up. Your tiles come onto the board by themselves as soon as it is ready.')}
        </p>
      )}
      {adding && (
        <p className="share-hint" role="status">
          {t('Adding “{title}”… ({i} of {n})', adding)}
        </p>
      )}
      <div className="first-step-actions">
        <button type="button" className="link-button" disabled={adding !== null} onClick={change}>
          {t('Change answers')}
        </button>
        <a className="link-button" href="/gallery" onClick={linkTo('/gallery')}>
          {t('More in the gallery')}
        </a>
      </div>
    </>
  );
}
