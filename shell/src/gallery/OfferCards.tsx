// The offer cards under a builder's answer: what the builder found in the library or among the starters instead of
// building, each with its preview, the builder's sentence (shown as text, never as markup), "Take it as it is" and "Start
// from this"; below them "Build something new anyway". Starting from one takes it and then sends the request the person
// made, after a line that names the copy; building anew sends it after a line that says not to search. Those lines are
// prompts for the builder and stay English (shared/types.ts).

import { useEffect, useRef, useState } from 'react';
import { useAction } from '../action.ts';
import { CheckIcon, KeyIcon, PlugIcon, SpinnerIcon, WrenchIcon } from '../components/icons.tsx';
import { PreviewFrame } from '../components/Preview.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { useAnswer } from '../parts/use-answer.ts';
import { HubError } from '../request.ts';
import type { LibraryEntryFull } from '../server/index.ts';
import { LIBRARY_BUILD_NEW_LINE, libraryStartFromLine, type OfferCard } from '../shared/index.ts';
import { joinAnd } from '../tile-names.ts';
import { changeRequest } from '../words/taken-tiles.ts';
import { libraryEntry } from './library.ts';
import { useLibraryNews } from './news.ts';
import { Failed } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';
import { Installing, takeLabel, useTake, type TakeAction } from './use-take.tsx';
import { playbookSentence } from './words.ts';

interface Props {
  run: string;
  offers: readonly OfferCard[];
  /** The person's request that started the run; null when it is no longer in the conversation. */
  original: string | null;
  /** Whether the cards show their tiles live: only the latest answer's do, the older ones show their titles. */
  live: boolean;
}

export function OfferCards({ run, offers, original, live }: Props) {
  const { askBuilder, tellBuilder } = useSurroundings();
  const [sent, setSent] = useState<'new' | 'start' | null>(null);
  /** The card a take was made from: the other cards of this answer send nothing more. */
  const [chosen, setChosen] = useState<string | null>(null);
  const sending = useAction();
  const send = async (text: string, what: 'new' | 'start') => {
    if (await sending.run(() => tellBuilder(text))) setSent(what);
  };
  const startFrom = (tile: string) => {
    // The copy by the name the take gave it, never by a text of the entry.
    if (original) void send(`${libraryStartFromLine(tile)}\n\n${original}`, 'start');
    // Without the request that started it: the builder's input, as the gallery does it.
    else askBuilder(changeRequest(tile));
  };
  return (
    <div className="chat-offers" data-run={run} role="group" aria-label={t('What the builder found in the gallery')}>
      {offers.map(({ entry, sentence }) => (
        <OfferedTile
          key={entry}
          id={entry}
          sentence={sentence}
          live={live}
          locked={(chosen !== null && chosen !== entry) || sent === 'new'}
          onChoose={(choosing) => setChosen((now) => (choosing ? (now ?? entry) : now === entry ? null : now))}
          onStart={startFrom}
        />
      ))}
      {original && (
        <div className="chat-offers-foot">
          {sent === 'new' ? (
            <p className="chat-suggestion-sent" role="status">
              <CheckIcon size={12} /> {t('Sent to the builder')}
            </p>
          ) : (
            <button type="button" className="button button-small" disabled={sending.busy !== null || sent !== null || chosen !== null} onClick={() => void send(`${LIBRARY_BUILD_NEW_LINE}\n\n${original}`, 'new')}>
              {sending.busy && sent === null ? <SpinnerIcon size={12} /> : <WrenchIcon size={12} />}
              {t('Build something new anyway')}
            </button>
          )}
        </div>
      )}
      <Failed>{sending.error}</Failed>
    </div>
  );
}

interface CardProps {
  /** The builder's sentence about it, as text. */
  sentence: string;
  live: boolean;
  /** Another card of the answer was taken, or the person chose to build anew. */
  locked: boolean;
  /** The person takes this one; false: it came to nothing, and the choice is open again. */
  onChoose: (choosing: boolean) => void;
  /** It is on the board, to start from. */
  onStart: (tile: string) => void;
}

/** One of the cards. An entry that was withdrawn or taken down since stops its card and its preview. */
function OfferedTile({ id, ...card }: CardProps & { id: string }) {
  const { value: entry, error, again } = useAnswer(() => libraryEntry(id), [id, useLanguage(), useLibraryNews()]);
  if (entry && !error) return <ReadyCard entry={entry} onGone={again} {...card} />;
  const gone = error instanceof HubError && error.code === 'unknown_entry';
  return (
    <div className="chat-offer" data-entry={id} data-state={!error ? 'loading' : gone ? 'gone' : 'error'}>
      <p className="chat-offer-sentence">{card.sentence}</p>
      {!error ? (
        <LoadingRows n={1} />
      ) : (
        <p className="chat-offer-gone" role="status">
          {gone ? t('This is no longer in the gallery.') : errorSentence(error)}
        </p>
      )}
    </div>
  );
}

function ReadyCard({ entry, sentence, live, locked, onChoose, onStart, onGone }: CardProps & { entry: LibraryEntryFull; onGone: () => void }) {
  const { tokens } = useSurroundings();
  const take = useTake({
    entry,
    where: 'chat',
    full: entry,
    onGone,
    onTaken: (action, tile) => {
      if (action === 'start') onStart(tile);
    },
  });
  const { state } = take;
  /** Where the preview puts "Try it": among the buttons, but before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  // A take that did not happen (cancelled, refused) leaves the choice open again.
  const choose = useRef(onChoose);
  choose.current = onChoose;
  useEffect(() => {
    if (state.phase === 'idle' || state.phase === 'failed') choose.current(false);
  }, [state.phase]);
  const card = useRef<HTMLDivElement>(null);
  // One take at a time: while any of this page waits, every take button waits; and once a card of this answer was taken,
  // the others send nothing more.
  const button = (action: TakeAction, primary: boolean) => (
    <button
      type="button"
      className={primary ? 'button button-small button-primary' : 'button button-small'}
      disabled={take.busy !== null || take.waiting || locked}
      onClick={() => {
        onChoose(true);
        take.start(action);
      }}
    >
      {take.busy === action && <SpinnerIcon size={12} />}
      {take.busy === action && take.wakes ? waitingWord() : takeLabel(action, 'chat')}
    </button>
  );
  return (
    <div ref={card} className="chat-offer" data-entry={entry.id} data-state="ready">
      {take.installing && <Installing />}
      <div className="preview-try-slot" ref={setTrySlot} />
      <div className="tile chat-offer-preview">
        {live && entry.preview ? (
          <PreviewFrame key={`${entry.id}:${entry.version}`} url={entry.preview} name={entry.widget} example={entry.example} title={entry.title} tokens={tokens} onStale={onGone} tryIn={trySlot} small />
        ) : (
          <div className="gallery-plain" aria-hidden="true">
            <span>{entry.title}</span>
          </div>
        )}
      </div>
      <p className="chat-offer-title">
        <strong>{entry.title}</strong>
        <span>{entry.starter ? t('Starter') : t('by {name}', { name: entry.by.name })}</span>
      </p>
      <p className="chat-offer-sentence">{sentence}</p>
      <OfferFacts entry={entry} />
      {state.phase === 'done' ? (
        <Taken action={state.action} card={card} />
      ) : (
        <div className="chat-offer-actions">
          {button('add', true)}
          {button('start', false)}
        </div>
      )}
      <Failed>{state.phase === 'failed' ? state.error : null}</Failed>
      {take.dialog}
    </div>
  );
}

function OfferFacts({ entry }: { entry: LibraryEntryFull }) {
  const { onHub } = useSurroundings();
  if (entry.contacts.length === 0 && entry.wantsSecrets.length === 0 && !entry.playbook) return null;
  return (
    <ul className="gallery-facts">
      {entry.hasScript && entry.contacts.length > 0 && (
        <li>
          <PlugIcon size={11} /> {t('Gets its data from {hosts}', { hosts: joinAnd(entry.contacts) })}
        </li>
      )}
      {entry.wantsSecrets.map((name) => (
        <li key={name}>
          <KeyIcon size={11} /> {t('Needs {name}', { name })}
        </li>
      ))}
      {entry.playbook && <li data-testid="offer-playbook">{playbookSentence(entry, onHub)}</li>}
    </ul>
  );
}

/** What happened, which takes the focus that the card's button had. */
function Taken({ action, card }: { action: TakeAction; card: React.RefObject<HTMLElement | null> }) {
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const focused = document.activeElement;
    if (!focused || focused === document.body || card.current?.contains(focused)) said.current?.focus();
  }, [card]);
  return (
    <p ref={said} className="chat-suggestion-sent" role="status" tabIndex={-1}>
      <CheckIcon size={12} /> {action === 'add' ? t('It is on your board now.') : t('It is on your board now, and the builder starts from it.')}
    </p>
  );
}
