// The first step of the First steps card (FirstSteps.tsx): two sentences with gaps, for whom the board is and what it should
// help with, and under them the ready-made tiles that they come to (arriving.ts), where the board will have them
// (SuggestedTiles.tsx). They change with every gap. One press keeps them. The answers live in this component only: nothing
// goes to the hub but the takes themselves, one after another.

import { useEffect, useRef, useState } from 'react';
import { ChevronIcon } from '../parts/icons.tsx';
import { Onward } from '../parts/Steps.tsx';
import { linkTo } from '../parts/hooks.ts';
import { useAnswer } from '../parts/use-answer.ts';
import { t, tx, useLanguage } from '../i18n/index.ts';
import type { LibraryEntry } from '../server/index.ts';
import { suggest, TICKED, TOPICS, WHO, type Answers, type Topic, type Who } from './arriving.ts';
import { libraryEntries } from './library.ts';
import { Failed } from './Stage.tsx';
import { SuggestedTiles } from './SuggestedTiles.tsx';
import { outcomeText, takeErrorText } from './take-words.ts';
import { takeEntry } from './taking.ts';

/** Each goes on with "This board is for …". */
const WHO_WORDS: Record<Who, () => string> = {
  me: () => t('me#board for'),
  family: () => t('my family and me'),
  flatshare: () => t('our flatshare'),
};

/** Each goes on with "It should help with …". */
const TOPIC_WORDS: Record<Topic, () => string> = {
  everyday: () => t('everyday life and shopping'),
  money: () => t('money'),
  dates: () => t('dates and deadlines'),
  habits: () => t('habits and learning'),
};

interface Props {
  /** The board has a workspace, or gets one now: a starter with a script may be suggested. */
  workspaceReady: boolean;
  /** The server is still making it, and the board takes nothing meanwhile: what the person keeps waits for it. */
  making: boolean;
  /** The person chose: the card holds this step until they kept tiles or skipped. */
  onChoosing: () => void;
  onSkip: () => void;
  /** Every chosen tile is on the board, by their titles. */
  onAdded: (titles: string[]) => void;
}

/** Takes the tiles one after another, and stops at the first that does not come. */
function useAdding(onAdded: (titles: string[]) => void) {
  const [adding, setAdding] = useState<{ title: string; i: number; n: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** On the board already, while others did not come. */
  const [there, setThere] = useState<ReadonlySet<string>>(new Set());
  const take = async (entry: LibraryEntry): Promise<string | null> => {
    try {
      const outcome = await takeEntry(entry.id, { version: entry.version, place: true });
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
      if (failed === null) {
        setThere((before) => new Set([...before, entry.id]));
        continue;
      }
      setError(failed);
      return setAdding(null);
    }
    onAdded(chosen.map((entry) => entry.title));
    setAdding(null);
  };
  return { adding, error, there, add, clear: () => setError(null) };
}

/** `press` keeps the tiles; while the workspace is being made, as soon as it is there. */
function useHeldUntil(making: boolean, add: () => void): { held: boolean; press: () => void } {
  const [held, setHeld] = useState(false);
  // As this render has it: what is chosen when the workspace is there.
  const addNow = useRef(add);
  addNow.current = add;
  useEffect(() => {
    if (!held || making) return;
    setHeld(false);
    addNow.current();
  }, [held, making]);
  return { held, press: () => (making ? setHeld(true) : add()) };
}

export function SuggestTiles({ workspaceReady, making, onChoosing, onSkip, onAdded }: Props) {
  const lang = useLanguage();
  const [answers, setAnswers] = useState<Answers>({ who: 'me', topics: [] });
  /** What the person said of a tile: that it stays or not. Of the others the first TICKED stay. */
  const [said, setSaid] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { value: all, error: unread, again } = useAnswer(() => libraryEntries(), [lang]);
  const { adding, error, there, add, clear } = useAdding(onAdded);

  const suggested = all && suggest(all, answers, { workspaceReady, lang });
  const first = suggested?.slice(0, TICKED) ?? [];
  const keeps = (entry: LibraryEntry) => said.get(entry.id) ?? first.includes(entry);
  const shown = suggested?.filter((entry) => !there.has(entry.id)) ?? [];
  const chosen = shown.filter(keeps);
  const { held, press } = useHeldUntil(making, () => void add(chosen));
  const busy = adding !== null || held;
  const answer = (next: Answers) => {
    onChoosing();
    clear();
    setAnswers(next);
  };

  return (
    <div className="first-sentences">
      <Sentences answers={answers} busy={busy} onChange={answer} />
      {suggested?.length === 0 && <p role="status">{t('Nothing in this gallery fits these answers yet.')}</p>}
      <Failed>{error ?? (unread && !all ? takeErrorText(unread) : null)}</Failed>
      <div className="first-step-actions">
        {shown.length > 0 && (
          <Onward
            busy={busy}
            disabled={chosen.length === 0 || busy}
            onClick={() => {
              onChoosing();
              press();
            }}
          >
            {chosen.length === 0 ? t('Choose a tile') : t('Keep this one|Keep these {n}', { n: chosen.length })}
          </Onward>
        )}
        <button type="button" className="link-button" disabled={busy} onClick={onSkip}>
          {t('Skip')}
        </button>
        <a className="link-button" href="/gallery" onClick={linkTo('/gallery')}>
          {t('More in the gallery')}
        </a>
      </div>
      {held && <p role="status">{t('Your board is still being set up. Your tiles appear on it as soon as it is ready.')}</p>}
      {adding && <p role="status">{t('Adding “{title}”… ({i} of {n})', adding)}</p>}
      {shown.length > 0 && (
        <div role="group" aria-label={t('Suggested for you')} data-testid="first-tiles">
          {!busy && <p className="first-tiles-note">{t('They show made-up data. Press one to leave it out.')}</p>}
          <SuggestedTiles
            entries={shown}
            kept={keeps}
            busy={busy}
            onKeep={(entry, keep) => {
              onChoosing();
              setSaid(new Map([...said, [entry.id, keep]]));
            }}
            onStale={again}
          />
        </div>
      )}
    </div>
  );
}

function Sentences({ answers, busy, onChange }: { answers: Answers; busy: boolean; onChange: (answers: Answers) => void }) {
  const who = (
    <span className="first-gap">
      <select aria-label={t('Who uses your board?')} value={answers.who ?? undefined} disabled={busy} onChange={(event) => onChange({ ...answers, who: event.target.value as Who })}>
        {WHO.map((one) => (
          <option key={one} value={one}>
            {WHO_WORDS[one]()}
          </option>
        ))}
      </select>
      <ChevronIcon size={16} />
    </span>
  );
  const what = (
    <span className="first-topics" role="group" aria-label={t('What should it help with? Choose any.')}>
      {TOPICS.map((topic) => {
        const on = answers.topics.includes(topic);
        return (
          <button
            key={topic}
            type="button"
            className="first-topic"
            aria-pressed={on}
            disabled={busy}
            onClick={() => onChange({ ...answers, topics: on ? answers.topics.filter((other) => other !== topic) : [...answers.topics, topic] })}
          >
            {TOPIC_WORDS[topic]()}
          </button>
        );
      })}
    </span>
  );
  return (
    <div className="first-words">
      <p>{tx('This board is for {who}.', { who })}</p>
      <p>{tx('It should help with {topics}', { topics: what })}</p>
    </div>
  );
}
