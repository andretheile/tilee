// The first step of the First steps card (FirstSteps.tsx): two questions, then a few ready-made tiles suggested from the
// answers (arriving.ts), which the person ticks and adds with one press. The answers live in this component only: nothing
// goes to the hub but the takes themselves, one after another. Where there is room, what the tiles look like stands beside
// it (ArriveExamples.tsx).

import { useEffect, useId, useRef, useState } from 'react';
import { Onward } from '../components/Steps.tsx';
import { linkTo } from '../hooks.ts';
import { language, t } from '../i18n/index.ts';
import type { LibraryEntry } from '../server/index.ts';
import { ArriveExamples } from './ArriveExamples.tsx';
import { suggest, TICKED, TOPICS, WHO, type Answers, type Topic, type Who } from './arriving.ts';
import { libraryEntries } from './library.ts';
import { Failed } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';
import { outcomeText, takeErrorText } from './take-words.ts';
import { takeEntry } from './taking.ts';
import { firstSentence } from './words.ts';

const WHO_WORDS: Record<Who, () => string> = {
  me: () => t('Just me'),
  family: () => t('Me and my family'),
  flatshare: () => t('A flatshare'),
};

const TOPIC_WORDS: Record<Topic, () => string> = {
  everyday: () => t('Everyday and shopping'),
  money: () => t('Money'),
  dates: () => t('Dates and deadlines'),
  habits: () => t('Habits and learning'),
};

interface Props {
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

export function SuggestTiles({ workspaceReady, making, onChoosing, onSkip, onAdded }: Props) {
  const [answers, setAnswers] = useState<Answers>({ who: null, topics: [] });
  /** What the answers came to; null while the person answers. */
  const [suggested, setSuggested] = useState<LibraryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = (all: readonly LibraryEntry[]) => suggest(all, answers, { workspaceReady, lang: language() });

  const show = async () => {
    onChoosing();
    setError(null);
    setLoading(true);
    try {
      setSuggested(choose(await libraryEntries()));
    } catch (failure) {
      setError(takeErrorText(failure));
    }
    setLoading(false);
  };
  const change = () => setSuggested(null);

  // The step's words, and beside them the tiles they come to so far.
  return (
    <div className="first-step-beside">
      <div className="first-step-words">
        {suggested === null ? (
          <>
            <Questions answers={answers} onChange={setAnswers} />
            <Failed>{error}</Failed>
            <div className="first-step-actions">
              <Onward busy={loading} disabled={loading} onClick={() => void show()}>
                {t('Show suggestions')}
              </Onward>
              <button type="button" className="link-button" onClick={onSkip}>
                {t('Skip')}
              </button>
            </div>
          </>
        ) : suggested.length === 0 ? (
          <NothingFits onChange={change} />
        ) : (
          <Suggestions entries={suggested} making={making} onLeft={setSuggested} onAdded={onAdded} onChange={change} />
        )}
      </div>
      <ArriveExamples choose={(all) => suggested ?? choose(all)} />
    </div>
  );
}

function Questions({ answers, onChange }: { answers: Answers; onChange: (answers: Answers) => void }) {
  const whoName = useId();
  const whoLabel = useId();
  const topicsLabel = useId();
  return (
    <>
      <div className="arrive-question">
        <p className="arrive-ask" id={whoLabel}>
          {t('Who uses your board?')}
        </p>
        <div className="arrive-topics" role="radiogroup" aria-labelledby={whoLabel}>
          {WHO.map((who) => (
            <label key={who} className="arrive-topic">
              <input type="radio" className="sr-only" name={whoName} checked={answers.who === who} onChange={() => onChange({ ...answers, who })} />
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
                onClick={() => onChange({ ...answers, topics: on ? answers.topics.filter((x) => x !== topic) : [...answers.topics, topic] })}
              >
                {TOPIC_WORDS[topic]()}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

function NothingFits({ onChange }: { onChange: () => void }) {
  return (
    <>
      <p role="status">{t('Nothing in this gallery fits these answers yet.')}</p>
      <div className="first-step-actions">
        <button type="button" className="button button-primary" onClick={onChange}>
          {t('Change answers')}
        </button>
        <a className="button" href="/gallery" onClick={linkTo('/gallery')}>
          {t('Open the gallery')}
        </a>
      </div>
    </>
  );
}

/** Takes the tiles one after another, and stops at the first that does not come. */
function useAdding(entries: readonly LibraryEntry[], onLeft: (entries: LibraryEntry[]) => void, onAdded: (titles: string[]) => void) {
  const around = useSurroundings();
  const [adding, setAdding] = useState<{ title: string; i: number; n: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const take = async (entry: LibraryEntry): Promise<string | null> => {
    try {
      const outcome = await takeEntry(around, entry.id, { version: entry.version, place: true });
      return outcome.ok && outcome.widget ? null : outcomeText(outcome);
    } catch (failure) {
      return takeErrorText(failure);
    }
  };
  const add = async (chosen: readonly LibraryEntry[]) => {
    setError(null);
    for (const [i, entry] of chosen.entries()) {
      setAdding({ title: entry.title, i: i + 1, n: chosen.length });
      const failed = await take(entry);
      if (failed === null) continue;
      // What was not added stays in the list, still ticked.
      setError(failed);
      onLeft(entries.filter((e) => !chosen.slice(0, i).includes(e)));
      return setAdding(null);
    }
    onAdded(chosen.map((entry) => entry.title));
    setAdding(null);
  };
  return { adding, error, add, clear: () => setError(null) };
}

interface SuggestionsProps extends Pick<Props, 'making' | 'onAdded'> {
  entries: LibraryEntry[];
  /** Some were added, and these were not. */
  onLeft: (entries: LibraryEntry[]) => void;
  onChange: () => void;
}

function Suggestions({ entries, making, onLeft, onAdded, onChange }: SuggestionsProps) {
  const listLabel = useId();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(entries.slice(0, TICKED).map((entry) => entry.id)));
  const { adding, error, add, clear } = useAdding(entries, onLeft, onAdded);
  /** "Add" was pressed while the workspace is being made: added as soon as it is there. */
  const [held, setHeld] = useState(false);
  const chosen = entries.filter((entry) => ticked.has(entry.id));
  const press = () => {
    if (!making) return void add(chosen);
    clear();
    setHeld(true);
  };
  // As this render has it: the ticks and the list of when the workspace is there.
  const addHeld = useRef(() => {});
  addHeld.current = () => void add(chosen);
  useEffect(() => {
    if (!held || making) return;
    setHeld(false);
    addHeld.current();
  }, [held, making]);
  const tick = (id: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setTicked(next);
  };

  const busy = adding !== null || held;
  return (
    <>
      <p className="arrive-ask" id={listLabel}>
        {t('Suggested for you')}
      </p>
      <ul className="arrive-list" aria-labelledby={listLabel}>
        {entries.map((entry) => (
          <li key={entry.id} data-entry={entry.id}>
            <label className="arrive-row">
              <input type="checkbox" checked={ticked.has(entry.id)} disabled={busy} onChange={(event) => tick(entry.id, event.target.checked)} />
              <span className="arrive-row-text">
                <span className="arrive-title">{entry.title}</span>
                {entry.description && <span className="arrive-desc">{firstSentence(entry.description)}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <Failed>{error}</Failed>
      <div className="first-step-actions">
        <Onward busy={busy} disabled={chosen.length === 0 || busy} onClick={press}>
          {t('Add 1 tile|Add {n} tiles', { n: chosen.length })}
        </Onward>
      </div>
      {held && (
        <p className="share-hint" role="status">
          {t('Your board is still being set up. Your tiles come onto it by themselves as soon as it is ready.')}
        </p>
      )}
      {adding && (
        <p className="share-hint" role="status">
          {t('Adding “{title}”… ({i} of {n})', adding)}
        </p>
      )}
      <div className="first-step-actions">
        <button type="button" className="link-button" disabled={adding !== null} onClick={onChange}>
          {t('Change answers')}
        </button>
        <a className="link-button" href="/gallery" onClick={linkTo('/gallery')}>
          {t('More in the gallery')}
        </a>
      </div>
    </>
  );
}
