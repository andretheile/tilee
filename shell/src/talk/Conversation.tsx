// The open conversation: what was said, the answer as it is written, and where the person writes. With none open it is the
// beginning of a new one, which also says what this chat is and is not.

import { useCallback, useEffect, useRef, useState } from 'react';
import { whereNow, whoIsBefore, whoReads, whyAway } from '../agents/index.ts';
import { CheckIcon, ChevronIcon, CopyIcon, ReloadIcon, SendIcon, StopIcon, ThinkIcon } from '../parts/icons.tsx';
import { hasBoards } from '../parts/has-boards.ts';
import { fullTime } from '../parts/hooks.ts';
import { Markdown } from '../parts/Markdown.tsx';
import { MenuPopover } from '../parts/MenuPopover.tsx';
import { isOfInputMethod } from '../parts/shortcut.ts';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { useFollow } from '../parts/use-follow.ts';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { errorSentence, type ServerAi, type TalkAnswer, type TalkLine } from '../server/index.ts';
import { calledHere } from '../words/model-names.ts';
import { settingsPath } from '../words/settings-place.ts';
import { again, load, pick, say, stop, thinks, useOpen, usePicked } from './talks.ts';

/** As much as the hub takes. */
const TEXT_MAX = 32_000;
/** As tall as its text needs, up to a few lines. */
const HEIGHT_MAX = 200;

interface Props {
  /** Null for a new one. */
  talk: string | null;
  /** The models that the person may talk with; undefined while that is not known. */
  offers: readonly ServerAi[] | undefined;
  /** The one that this conversation was with last, or that a new one begins with. */
  last: string | null | undefined;
  onGo: (talk: string) => void;
}

/** With whom a conversation goes on. */
interface With {
  /** Undefined once the person may not use it any longer. Then nobody takes its place until they say so. */
  ai: ServerAi | undefined;
  /** Why it does not answer now. */
  why: string | null;
  /** One that does. */
  other: ServerAi | undefined;
}

function useWith(talk: string | null, offers: readonly ServerAi[], last: string | null | undefined): With {
  const picked = usePicked(talk);
  const wanted = picked ?? last ?? null;
  const known = offers.find(({ model }) => model === wanted);
  const ai = known ?? (talk === null || wanted === null ? offers[0] : undefined);
  const why = ai ? whyAway(ai) : t('You can’t use this model any more.');
  return { ai, why, other: why === null ? undefined : offers.find(({ stands }) => stands === 'there') };
}

export function Conversation({ talk, offers, last, onGo }: Props) {
  const { lines, writes, failed, error, isLoaded } = useOpen(talk ?? '');
  const { ai, why, other } = useWith(talk, offers ?? [], last);
  const follow = useFollow([lines.length, writes?.text, writes?.state, failed]);
  useEffect(() => {
    if (talk !== null && !isLoaded) void load(talk);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it is opened
  }, [talk]);
  const isUnanswered = isLoaded && writes === null && lines.at(-1)?.role === 'person';
  const goOn = (to: ServerAi) => {
    pick(talk, to.model);
    if (isUnanswered && talk !== null) void again(talk, to.model);
  };
  const trouble = why !== null && (
    <Trouble other={other} onGoOn={goOn}>
      {why}
    </Trouble>
  );
  const composer = offers !== undefined && offers.length > 0 && (
    <Composer talk={talk} writes={writes !== null} ai={ai} offers={offers} onSent={() => (follow.atEnd.current = true)} onGo={onGo}>
      {!isUnanswered && trouble}
    </Composer>
  );
  if (offers === undefined && talk === null) return <LoadingRows />;
  if (talk === null) return ai ? <Beginning ai={ai} composer={composer} /> : <NotForYou />;
  return (
    <>
      <div className="talk-log" ref={follow.log} role="log" aria-live="polite" aria-label={t('Conversation')} onScroll={follow.onScroll}>
        <div className="talk-lines">
          {!isLoaded && (error === null ? <LoadingRows /> : <p className="talk-note">{errorSentence(error)}</p>)}
          {lines.map((line, i) => (
            <Line key={line.id} line={line} onAgain={i === lines.length - 1 && line.role === 'answer' && writes === null && ai ? () => void again(talk, ai.model) : null} />
          ))}
          {writes && <Writes writes={writes} />}
          {isUnanswered && composer && (
            <div className="talk-failed" role="alert">
              {trouble || <p>{failed === null ? t('No answer yet.') : errorSentence(failed)}</p>}
              {ai && ai.stands !== 'spent' && (
                <button type="button" className="button button-small" onClick={() => void again(talk, ai.model)}>
                  <ReloadIcon size={12} />
                  {t('Try again')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <footer className="talk-foot">{composer || (offers !== undefined && <p className="talk-note">{whyNot()}</p>)}</footer>
    </>
  );
}

/** Why the model does not answer now, and the way on with one that does. */
function Trouble({ children, other, onGoOn }: { children: string; other: ServerAi | undefined; onGoOn: (to: ServerAi) => void }) {
  return (
    <>
      <p>{children}</p>
      {other && (
        <button type="button" className="button button-small" onClick={() => onGoOn(other)}>
          {t('Go on with {model}', { model: calledHere(other) })}
        </button>
      )}
    </>
  );
}

/** A new conversation, with what a person has to know before the first word: whom they ask, and what this cannot do. */
function Beginning({ ai, composer }: { ai: ServerAi; composer: React.ReactNode }) {
  const name = useAccount()?.user.name.split(' ')[0];
  return (
    <div className="talk-beginning">
      <h2>{name ? t('What do you need, {name}?', { name }) : t('What do you need?')}</h2>
      {composer}
      <div className="talk-about">
        <p>
          {hasBoards
            ? t('This chat can only talk. It doesn’t see your board, change tiles or look things up on the internet.')
            : t('This chat can only talk. It doesn’t look things up on the internet.')}
        </p>
        <p>{whoReads(ai)}</p>
      </div>
    </div>
  );
}

const whyNot = (): string => t('This chat works with the AI of this server, and your account isn’t allowed to use it. The person who runs the server can change that.');

function NotForYou() {
  // Whoever runs the server comes here first where the chat is all there is, and it has no AI yet.
  const me = useAccount();
  const setsUp = !hasBoards && me?.admin === true;
  return (
    <div className="talk-beginning">
      <h2>{setsUp ? t('Which AI answers here?') : t('There is no AI for you here yet')}</h2>
      <div className="talk-about">
        <p>{setsUp ? t('Connect a computer with a graphics card, or add a paid model with a key. Everyone here can talk with it then.') : whyNot()}</p>
      </div>
      {setsUp && (
        <a className="button button-primary talk-sets-up" href={settingsPath('server-ai')}>
          {t('Add a model')}
        </a>
      )}
    </div>
  );
}

function Line({ line: { role, text, at, ended }, onAgain }: { line: TalkLine; onAgain: (() => void) | null }) {
  if (role === 'person') {
    return (
      <div className="talk-line" data-role="person" title={fullTime(at)}>
        <p className="talk-bubble">{text}</p>
      </div>
    );
  }
  return (
    <div className="talk-line" data-role="answer" title={fullTime(at)}>
      {text && <Markdown text={text} />}
      {ended && <p className="talk-note">{ended === 'stopped' ? t('Stopped here.') : ended === 'too_long' ? t('The answer was too long, so it stops here.') : t('The answer was cut off here.')}</p>}
      <div className="talk-does">
        <Copy text={text} />
        {onAgain && (
          <button type="button" className="icon-button" aria-label={t('Answer again')} title={t('Answer again')} onClick={onAgain}>
            <ReloadIcon size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function Copy({ text }: { text: string }) {
  const [isCopied, setCopied] = useState(false);
  // Without a secure address the browser has no clipboard.
  if (!text || !navigator.clipboard) return null;
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button type="button" className="icon-button" aria-label={isCopied ? t('Copied') : t('Copy')} title={t('Copy')} onClick={() => void copy().catch(() => {})}>
      {isCopied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
    </button>
  );
}

function Writes({ writes: { state, text, before } }: { writes: TalkAnswer }) {
  const says = () => {
    if (before !== undefined) return whoIsBefore(before);
    return state === 'thinks' ? t('Thinking…') : t('One moment…');
  };
  return (
    <div className="talk-line" data-role="answer" data-writes="">
      {text ? <Markdown text={text} writing /> : <p className="talk-waits">{says()}</p>}
    </div>
  );
}

interface ComposerProps {
  talk: string | null;
  writes: boolean;
  /** Who answers; undefined where the person has to say it first. */
  ai: ServerAi | undefined;
  offers: readonly ServerAi[];
  onSent: () => void;
  onGo: (talk: string) => void;
  /** What stands in the way of an answer. */
  children: React.ReactNode;
}

function Composer({ talk, writes, ai, offers, onSent, onGo, children }: ComposerProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const isThinking = thinks.use();
  // On a desk the cursor is in the field at once; on a phone the keyboard would cover what is there.
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  useEffect(() => {
    if (!isTouch) field.current?.focus();
  }, [isTouch]);
  useEffect(() => {
    if (!field.current) return;
    field.current.style.height = 'auto';
    field.current.style.height = `${Math.min(field.current.scrollHeight, HEIGHT_MAX)}px`;
  }, [text]);
  const send = () => {
    const said = text.trim();
    if (!said || writes || !ai) return;
    setText('');
    onSent();
    // What did not go stands in the field again.
    say(said, talk, ai.model, (its) => talk === null && onGo(its)).catch(() => setText((now) => now || said));
  };
  return (
    <form
      className="talk-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {children && (
        <div className="talk-away" role="status">
          {children}
        </div>
      )}
      <div className="talk-field">
        <textarea
          ref={field}
          aria-label={t('Message')}
          placeholder={t('Ask something')}
          rows={1}
          maxLength={TEXT_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // On a phone the key makes a new line, as there is no other for that.
            if (event.key !== 'Enter' || event.shiftKey || isTouch || isOfInputMethod(event.nativeEvent)) return;
            event.preventDefault();
            send();
          }}
        />
        <div className="talk-tools">
          {offers.length > 1 && <Picker ai={ai} offers={offers} onPick={(model) => pick(talk, model)} />}
          <button type="button" className="talk-think" aria-pressed={isThinking} title={t('Thinks before it answers. Better for hard questions, but slower.')} onClick={() => thinks.set(!isThinking)}>
            <ThinkIcon size={14} />
            {t('Think longer')}
          </button>
          {writes && talk ? (
            <button type="button" className="talk-send" aria-label={t('Stop')} onClick={() => void stop(talk)}>
              <StopIcon size={12} />
            </button>
          ) : (
            <button type="submit" className="talk-send" aria-label={t('Send')} disabled={!text.trim() || !ai}>
              <SendIcon size={15} />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

/** Which model answers, for whoever may use several. */
function Picker({ ai, offers, onPick }: { ai: ServerAi | undefined; offers: readonly ServerAi[]; onPick: (model: string) => void }) {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  const title = ai ? calledHere(ai) : t('Choose a model');
  const entries = offers.map((offer) => ({
    key: offer.model,
    label: calledHere(offer),
    about: whereNow(offer),
    icon: offer === ai ? <CheckIcon size={14} /> : <span className="talk-model-other" />,
    checked: offer === ai,
    // One that is away can be waited for once it was chosen, but nobody begins with it.
    disabled: offer.stands !== 'there' && offer !== ai,
    onSelect: () => {
      onPick(offer.model);
      button.current?.focus();
    },
  }));
  return (
    <div className="talk-models">
      <button ref={button} type="button" className="talk-model" aria-haspopup="menu" aria-expanded={isOpen} aria-label={t('Model: {model}', { model: title })} onClick={() => setOpen((now) => !now)}>
        <span>{title}</span>
        <ChevronIcon size={12} />
      </button>
      {isOpen && <MenuPopover ref={menu} label={t('Model')} className="talk-models-menu" toggle=".talk-model" groups={[entries]} onClose={close} onEscape={closeAndReturn} />}
    </div>
  );
}
