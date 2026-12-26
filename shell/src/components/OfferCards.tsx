// The offer cards under a builder's answer: what the builder
// found in the library or among the starters instead of building, each with its preview, the
// builder's sentence (shown as text, never as markup), "Take it as it is" and "Start from this";
// below them "Build something new anyway". Starting from one takes it and then sends the request
// the person made, after a line that names the copy; building anew sends it after a line that says
// not to search. Those lines are prompts for the builder and stay English (shared/types.ts).

import { useEffect, useRef, useState } from 'react';
import { toChat } from '../parts/to-chat.ts';
import type { OfferCard } from '../server/index.ts';
import { LIBRARY_BUILD_NEW_LINE, libraryStartFromLine, type LibraryEntryFull, type ThemeTokens } from '../shared/index.ts';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { changeRequest, playbookSentence } from '../gallery.ts';
import { t, useLanguage } from '../i18n/index.ts';
import { joinAnd } from '../tile-names.ts';
import { CheckIcon, KeyIcon, PlugIcon, SpinnerIcon, WrenchIcon } from './icons.tsx';
import { PreviewFrame } from './Preview.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { takeLabel, useTake, type TakeAction } from './Take.tsx';
import { waitingWord } from './Waking.tsx';

interface Props {
  run: string;
  offers: readonly OfferCard[];
  /** The person's request that started the run; null when it is no longer in the conversation. */
  original: string | null;
  client: BoardClient;
  tokens: ThemeTokens;
  /** Whether the cards show their widgets live: only the latest answer's do, the older ones show their titles. */
  live: boolean;
  /** Counts the `library` events: a card looks again whether its entry is still there. */
  libraryStamp: number;
}

export function OfferCards({ run, offers, original, client, tokens, live, libraryStamp }: Props) {
  const [sent, setSent] = useState<'new' | 'start' | null>(null);
  /** The card a take was made from: the other cards of this answer send nothing more. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendToBuilder = async (text: string, what: 'new' | 'start') => {
    setSending(true);
    setError(null);
    try {
      await toChat.send(text, 'builder');
      setSent(what);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat-offers" data-run={run} role="group" aria-label={t('What the builder found in the gallery')}>
      {offers.map((card) => (
        <OfferCardView
          key={card.entry}
          card={card}
          client={client}
          tokens={tokens}
          live={live}
          libraryStamp={libraryStamp}
          locked={(chosen !== null && chosen !== card.entry) || sent === 'new'}
          onChoose={(choice) => setChosen((current) => (choice === null ? (current === card.entry ? null : current) : current ?? choice))}
          onStart={(widget) => {
            // The copy by the name the take gave it, never by a text of the entry.
            if (original) void sendToBuilder(`${libraryStartFromLine(widget)}\n\n${original}`, 'start');
            // Without the request that started it: the builder's input, as the gallery does it.
            else toChat.askBuilder(changeRequest(widget));
          }}
        />
      ))}
      {original && (
        <div className="chat-offers-foot">
          {sent === 'new' ? (
            <p className="chat-suggestion-sent" role="status">
              <CheckIcon size={12} /> {t('Sent to the builder')}
            </p>
          ) : (
            <button type="button" className="button button-small" disabled={sending || sent !== null || chosen !== null} onClick={() => void sendToBuilder(`${LIBRARY_BUILD_NEW_LINE}\n\n${original}`, 'new')}>
              {sending && sent === null ? <SpinnerIcon size={12} /> : <WrenchIcon size={12} />}
              {t('Build something new anyway')}
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

type Entry = { kind: 'loading' } | { kind: 'gone' } | { kind: 'error'; message: string } | { kind: 'ready'; entry: LibraryEntryFull };

function OfferCardView({
  card,
  client,
  tokens,
  live,
  libraryStamp,
  locked,
  onChoose,
  onStart,
}: {
  card: OfferCard;
  client: BoardClient;
  tokens: ThemeTokens;
  live: boolean;
  libraryStamp: number;
  locked: boolean;
  onChoose: (entry: string | null) => void;
  onStart: (widget: string) => void;
}) {
  const lang = useLanguage();
  const [loaded, setLoaded] = useState<Entry>({ kind: 'loading' });
  const [reloads, setReloads] = useState(0);
  // Its fields and its preview: 404 means it was withdrawn or hidden since. Again on every
  // `library` event: an entry withdrawn or removed meanwhile stops its card and its preview.
  useEffect(() => {
    let current = true;
    client.libraryEntry(card.entry, lang).then(
      (entry) => current && setLoaded({ kind: 'ready', entry }),
      (failure: unknown) => {
        if (!current) return;
        setLoaded(failure instanceof HubError && failure.code === 'unknown_entry' ? { kind: 'gone' } : { kind: 'error', message: errorSentence(failure) });
      },
    );
    return () => {
      current = false;
    };
  }, [client, card.entry, lang, reloads, libraryStamp]);

  if (loaded.kind !== 'ready') {
    return (
      <div className="chat-offer" data-entry={card.entry} data-state={loaded.kind}>
        <p className="chat-offer-sentence">{card.sentence}</p>
        {loaded.kind === 'loading' ? (
          <LoadingRows n={1} />
        ) : (
          <p className="chat-offer-gone" role="status">
            {loaded.kind === 'gone' ? t('This is no longer in the gallery.') : loaded.message}
          </p>
        )}
      </div>
    );
  }
  return (
    <ReadyCard
      entry={loaded.entry}
      sentence={card.sentence}
      client={client}
      tokens={tokens}
      live={live}
      locked={locked}
      onChoose={onChoose}
      onStart={onStart}
      onGone={() => setReloads((n) => n + 1)}
    />
  );
}

function ReadyCard({
  entry,
  sentence,
  client,
  tokens,
  live,
  locked,
  onChoose,
  onStart,
  onGone,
}: {
  entry: LibraryEntryFull;
  sentence: string;
  client: BoardClient;
  tokens: ThemeTokens;
  live: boolean;
  /** Another card of the answer was taken, or the person chose to build anew. */
  locked: boolean;
  onChoose: (entry: string | null) => void;
  onStart: (widget: string) => void;
  onGone: () => void;
}) {
  const take = useTake({
    client,
    entry,
    where: 'chat',
    full: entry,
    onGone,
    onTaken: (action, widget) => {
      if (action === 'start') onStart(widget);
    },
  });
  const state = take.state;
  // One take at a time: while any of this page waits, every take button waits; and once a
  // card of this answer was taken, the others send nothing more. A take that did not
  // happen (cancelled, refused) leaves the choice open again.
  const busy = state.phase === 'loading' || state.phase === 'taking' || take.waiting || locked;
  /** Where the preview puts "Try it": among the buttons, but before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  const phase = state.phase;
  const choose = useRef(onChoose);
  choose.current = onChoose;
  useEffect(() => {
    if (phase === 'idle' || phase === 'failed') choose.current(null);
  }, [phase]);
  const done = state.phase === 'done';
  // Taken: what happened takes the focus that the card's button had.
  const cardRef = useRef<HTMLDivElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!done) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || cardRef.current?.contains(focused)) said.current?.focus();
  }, [done]);
  const button = (action: TakeAction, primary: boolean) => (
    <button
      type="button"
      className={primary ? 'button button-small button-primary' : 'button button-small'}
      disabled={busy}
      onClick={() => {
        onChoose(entry.id);
        take.start(action);
      }}
    >
      {(state.phase === 'loading' || state.phase === 'taking') && state.action === action && <SpinnerIcon size={12} />}
      {take.wakes && state.phase === 'taking' && state.action === action ? waitingWord() : takeLabel(action, 'chat')}
    </button>
  );
  return (
    <div ref={cardRef} className="chat-offer" data-entry={entry.id} data-state="ready">
      {take.installing && (
        <p className="field-hint" role="status" data-testid="take-installing">
          {t('Installing the packages of its project. This can take some minutes; the tile follows.')}
        </p>
      )}
      <div className="preview-try-slot" ref={setTrySlot} />
      <div className="tile chat-offer-preview">
        {live && entry.preview ? (
          <PreviewFrame
            key={`${entry.id}:${entry.version}`}
            url={entry.preview}
            name={entry.widget}
            example={entry.example}
            title={entry.title}
            tokens={tokens}
            onStale={onGone}
            tryIn={trySlot}
            small
          />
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
      {/* The builder's sentence, as text. */}
      <p className="chat-offer-sentence">{sentence}</p>
      {(entry.contacts.length > 0 || entry.wantsSecrets.length > 0 || entry.playbook) && (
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
          {entry.playbook && <li data-testid="offer-playbook">{playbookSentence(entry, client.getState().workspaceMode === 'hub')}</li>}
        </ul>
      )}
      {state.phase === 'done' ? (
        <p ref={said} className="chat-suggestion-sent" role="status" tabIndex={-1}>
          <CheckIcon size={12} /> {state.action === 'add' ? t('It is on your board now.') : t('It is on your board now, and the builder starts from it.')}
        </p>
      ) : (
        <div className="chat-offer-actions">
          {button('add', true)}
          {button('start', false)}
        </div>
      )}
      {state.phase === 'failed' && (
        <p className="form-error" role="alert">
          {state.error}
        </p>
      )}
      {take.dialog}
    </div>
  );
}
