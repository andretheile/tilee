// Every question about a tile that concerns this person: how far each is, who said what, and what can be done with it.
//
// A question's text and answers are somebody else's words, or a tile's: shown as text and nothing else.

import { useId, useState } from 'react';
import { useAction, type Action } from '../parts/action.ts';
import { Facts } from '../parts/Facts.tsx';
import { SpinnerIcon } from '../parts/icons.tsx';
import { fullTime, useNowUntil } from '../parts/hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import type { Ask } from '../server/index.ts';
import { AskAnswers, askedNote } from './AskAnswers.tsx';
import { changeText, endedText, enteredText, needText, tallyText } from './ask-words.ts';
import { answerAsk, askAgain, closeAsk, deleteAsk, useAsks } from './asks.ts';

/** Every question about the tile that concerns this person, the open ones first. */
export function AsksDialog({ dataKey, title, onAskAnew, onClose }: { dataKey: string; title: string; onAskAnew?: (ask: Ask) => void; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const asks = useAsks(dataKey);
  return (
    <dialog {...modal} className="dialog" aria-labelledby={titleId} data-testid="asks-dialog">
      <div className="dialog-body">
        <Head id={titleId} title={t('Questions about “{title}”', { title })} onClose={onClose} />
        {asks.length === 0 ? (
          <p className="share-hint" role="status">
            {t('There is no question here any more.')}
          </p>
        ) : (
          <ul className="ask-list">
            {asks.map((ask) => (
              <AskItem key={ask.id} ask={ask} onAskAnew={onAskAnew} />
            ))}
          </ul>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Close')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

const answeredOf = (ask: Ask): number => ask.counts.reduce((sum, n) => sum + n, 0);

function AskItem({ ask, onAskAnew }: { ask: Ask; onAskAnew?: (ask: Ask) => void }) {
  const headId = useId();
  const action = useAction();
  const { busy, error, run } = action;
  const [again, setAgain] = useState(false);
  const now = useNowUntil(ask.againFrom ? [Date.parse(ask.againFrom)] : []);
  const open = ask.ending === null;
  // Once a day: until then it says from when, in place of the button.
  const waits = ask.againFrom !== undefined && Date.parse(ask.againFrom) > now;
  const someLeft = answeredOf(ask) < ask.asked;
  return (
    <li className="ask-item" aria-labelledby={headId} data-ask={ask.id} data-open={open ? '' : undefined}>
      <p className="tile-ask-who">
        <Facts of={[ask.byMe ? t('You asked') : t('{name} asks', { name: ask.asker }), <time dateTime={ask.at}>{fullTime(ask.at)}</time>]} />
      </p>
      <h3 className="tile-ask-text" id={headId}>
        {ask.text}
      </h3>
      <p className="ask-state" role="status">
        {stateText(ask)}
        {again && open ? ` ${t('Asked again.')}` : ''}
      </p>
      <WhoSaidWhat ask={ask} />
      {ask.change && <p className="share-hint">{ask.entered ? enteredText(ask.entered) : open ? changeText(ask.change, ask.answers[0]!) : null}</p>}
      {ask.mine && open && (
        <>
          <AskAnswers ask={ask} chosen={ask.mine.answer} disabled={busy !== null} busy={busy} onAnswer={(answer) => void run(() => answerAsk(ask.id, answer), `answer:${answer}`)} />
          <p className="share-hint">
            {askedNote(ask)} {ask.mine.answer !== null && t('You can change it until the question is settled.')}
          </p>
        </>
      )}
      {open && waits && someLeft && <p className="share-hint">{t('You can ask again from {time} on.', { time: formatDate(ask.againFrom!, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })}</p>}
      {ask.people && <Actions ask={ask} canRemind={someLeft && !waits} action={action} onAgain={setAgain} onAskAnew={onAskAnew} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** How far it is while it is open, and else how it ended. */
function stateText(ask: Ask): string {
  if (ask.ending === 'closed') return t('Closed: {tally}.', { tally: tallyText(ask) });
  if (ask.ending !== null) return endedText(ask);
  const until = formatDate(ask.until, { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  return `${t('{n} of {asked} answered.', { n: answeredOf(ask), asked: ask.asked })} ${t('Settled when: {need}. Ends {until}.', { need: needText(ask.need, ask.answers[0]!), until })}`;
}

/** The people with their answers, for whoever may know them; for anyone else the answers with their numbers. */
function WhoSaidWhat({ ask }: { ask: Ask }) {
  if (!ask.people) {
    return (
      <ul className="ask-names">
        {ask.answers.map((answer, i) => {
          const named = (ask.named ?? []).filter((person) => person.answer === i).map((person) => person.name);
          return (
            <li key={i}>
              <span>{answer}</span>{' '}
              <span className="ask-name-answer">{named.length > 0 ? `${ask.counts[i] ?? 0} (${named.join(', ')})` : (ask.counts[i] ?? 0)}</span>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <ul className="ask-names">
      {ask.people.map((person) => (
        <li key={person.id}>
          <span>{person.name}</span> <span className="ask-name-answer">{person.answer === null ? t('has not answered') : t('“{text}”', { text: ask.answers[person.answer] ?? '' })}</span>
        </li>
      ))}
      {ask.gone ? <li className="ask-name-answer">{t('{n} cannot be asked|{n} cannot be asked', { n: ask.gone })}</li> : null}
    </ul>
  );
}

/** What its asker and the tile's owner can do with it. */
function Actions({ ask, canRemind, action, onAgain, onAskAnew }: { ask: Ask; canRemind: boolean; action: Action; onAgain: (done: boolean) => void; onAskAnew?: (ask: Ask) => void }) {
  const { busy, run } = action;
  const [sure, setSure] = useState(false);
  const open = ask.ending === null;
  return (
    <div className="ask-actions">
      {ask.byMe && open && canRemind && (
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => askAgain(ask.id), 'again').then(onAgain)}>
          {busy === 'again' && <SpinnerIcon size={12} />} {t('Ask again')}
        </button>
      )}
      {ask.byMe && !open && onAskAnew && (
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => onAskAnew(ask)}>
          {t('Ask again')}
        </button>
      )}
      {open && (
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => closeAsk(ask.id), 'close')}>
          {busy === 'close' && <SpinnerIcon size={12} />} {t('Close this question')}
        </button>
      )}
      <button
        type="button"
        className={sure ? 'button button-small button-danger' : 'button button-small'}
        disabled={busy !== null}
        onClick={() => (sure ? void run(() => deleteAsk(ask.id), 'delete') : setSure(true))}
      >
        {busy === 'delete' && <SpinnerIcon size={12} />} {sure ? t('Delete it with its answers') : t('Delete')}
      </button>
    </div>
  );
}
