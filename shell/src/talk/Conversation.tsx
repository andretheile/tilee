// The open conversation: what was said, the answer as it is written, and where the person writes. With none open it is the
// beginning of a new one, which also says what this chat is and is not.

import { useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon, ReloadIcon, SendIcon, StopIcon, ThinkIcon } from '../parts/icons.tsx';
import { fullTime } from '../parts/hooks.ts';
import { Markdown } from '../parts/Markdown.tsx';
import { isOfInputMethod } from '../parts/shortcut.ts';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { useFollow } from '../parts/use-follow.ts';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { errorSentence, type TalkAnswer, type TalkLine } from '../server/index.ts';
import { again, load, say, stop, thinks, useOpen } from './talks.ts';

/** As much as the hub takes. */
const TEXT_MAX = 32_000;
/** As tall as its text needs, up to a few lines. */
const HEIGHT_MAX = 200;

interface Props {
  /** Null for a new one. */
  talk: string | null;
  /** What the server's model is called; null where the person may not use it, or there is none. */
  model: string | null;
  /** The computer that has it is not there. */
  isAway: boolean;
  /** That computer still fetches it for the first time. */
  comes: boolean;
  onGo: (talk: string) => void;
}

export function Conversation({ talk, model, isAway, comes, onGo }: Props) {
  const { lines, writes, failed, error, isLoaded } = useOpen(talk ?? '');
  const follow = useFollow([lines.length, writes?.text, writes?.state, failed]);
  useEffect(() => {
    if (talk !== null && !isLoaded) void load(talk);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it is opened
  }, [talk]);
  const composer = model !== null && <Composer talk={talk} writes={writes !== null} isAway={isAway} comes={comes} onSent={() => (follow.atEnd.current = true)} onGo={onGo} />;
  if (talk === null) return composer ? <Beginning model={model} composer={composer} /> : <NotForYou />;
  const isUnanswered = isLoaded && writes === null && lines.at(-1)?.role === 'person';
  return (
    <>
      <div className="talk-log" ref={follow.log} role="log" aria-live="polite" aria-label={t('Conversation')} onScroll={follow.onScroll}>
        <div className="talk-lines">
          {!isLoaded && (error === null ? <LoadingRows /> : <p className="talk-note">{errorSentence(error)}</p>)}
          {lines.map((line, i) => (
            <Line key={line.id} line={line} onAgain={i === lines.length - 1 && line.role === 'answer' && writes === null && model !== null ? () => void again(talk) : null} />
          ))}
          {writes && <Writes writes={writes} />}
          {isUnanswered && model !== null && (
            <div className="talk-failed" role="alert">
              <p>{failed === null ? t('There is no answer to this yet.') : errorSentence(failed)}</p>
              <button type="button" className="button button-small" onClick={() => void again(talk)}>
                <ReloadIcon size={12} />
                {t('Try again')}
              </button>
            </div>
          )}
        </div>
      </div>
      <footer className="talk-foot">{composer || <p className="talk-note">{whyNot()}</p>}</footer>
    </>
  );
}

/** A new conversation, with what a person has to know before the first word: whom they ask, and what this cannot do. */
function Beginning({ model, composer }: { model: string; composer: React.ReactNode }) {
  const name = useAccount()?.user.name.split(' ')[0];
  return (
    <div className="talk-beginning">
      <h2>{name ? t('Hello {name}, what is it about?', { name }) : t('What is it about?')}</h2>
      {composer}
      <div className="talk-about">
        <p>{t('This chat only talks: it sees nothing of your board, changes no tiles and does not look on the internet.')}</p>
        <p>{t('{model} answers, on a computer of whoever runs this server. They could read along.', { model })}</p>
      </div>
    </div>
  );
}

const whyNot = (): string => t('This chat works with the AI of this server, which your account may not use. Whoever runs the server can change that.');

function NotForYou() {
  return (
    <div className="talk-beginning">
      <h2>{t('There is no AI for you here')}</h2>
      <div className="talk-about">
        <p>{whyNot()}</p>
      </div>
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
      {ended && <p className="talk-note">{ended === 'stopped' ? t('Stopped here.') : ended === 'too_long' ? t('The answer was too long and ends here.') : t('The answer broke off here.')}</p>}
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

function Writes({ writes: { state, text } }: { writes: TalkAnswer }) {
  return (
    <div className="talk-line" data-role="answer" data-writes="">
      {text ? <Markdown text={text} writing /> : <p className="talk-waits">{state === 'thinks' ? t('Thinking…') : t('One moment…')}</p>}
    </div>
  );
}

interface ComposerProps {
  talk: string | null;
  writes: boolean;
  isAway: boolean;
  comes: boolean;
  onSent: () => void;
  onGo: (talk: string) => void;
}

function Composer({ talk, writes, isAway, comes, onSent, onGo }: ComposerProps) {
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
    if (!said || writes) return;
    setText('');
    onSent();
    // What did not go stands in the field again.
    say(said, talk, (its) => talk === null && onGo(its)).catch(() => setText((now) => now || said));
  };
  return (
    <form
      className="talk-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {(isAway || comes) && (
        <p className="talk-away" role="status">
          {isAway
            ? t('The computer that answers is switched off or asleep. Your question waits for you to ask it again once it is back.')
            : t('The computer that answers is still fetching its model, which can take an hour. Ask your question after that.')}
        </p>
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
          <button type="button" className="talk-think" aria-pressed={isThinking} title={t('Thinks before it answers: better for hard questions, and slower.')} onClick={() => thinks.set(!isThinking)}>
            <ThinkIcon size={14} />
            {t('Think longer')}
          </button>
          {writes && talk ? (
            <button type="button" className="talk-send" aria-label={t('Stop')} onClick={() => void stop(talk)}>
              <StopIcon size={12} />
            </button>
          ) : (
            <button type="submit" className="talk-send" aria-label={t('Send')} disabled={!text.trim()}>
              <SendIcon size={15} />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
