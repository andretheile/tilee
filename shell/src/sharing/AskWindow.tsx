// The window that asks the people who have a tile (crates/sharing/src/asks). It shows the question as the others will
// see it, whom it goes to and who will see the answers. Nobody is asked before its own button is pressed: also when a
// tile filled it in, whose press only opens it, and then the button takes no press in its first moment, so that a second
// quick press meant for the tile is not one here. One that an assistant or a routine prepared fills it in the same way
// (PreparedAsk.tsx has its card).
//
// A question's text and answers are somebody else's words, or a tile's: shown as text and nothing else.

import { useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { Facts } from '../parts/Facts.tsx';
import { CloseIcon, PlusIcon, SpinnerIcon } from '../parts/icons.tsx';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import type { AskChange } from '../server/index.ts';
import { ASK_ANSWER_MAX, ASK_ANSWERS_MAX, ASK_ANSWERS_MIN, ASK_DAYS, ASK_NEED_ALL, ASK_PEOPLE_MAX, ASK_TEXT_MAX, askText, changedItemName, changedValues, type ItemChange } from '../shared/index.ts';
import { ensureData } from '../tile/index.ts';
import { draftOf, localField, questionOf, type Draft } from './ask-draft.ts';
import { changeText, entersName, needText } from './ask-words.ts';
import { dropPrepared, sendAsk, type AskStart } from './asks.ts';
import { useSurroundings } from './surroundings.ts';
import { useWhomToAsk, WhomToAsk } from './WhomToAsk.tsx';

/** How long the button that asks takes no press after a tile opened the window. */
const SETTLE_MS = 700;

interface AskWindowProps {
  dataKey: string;
  title: string;
  start: AskStart;
  /** How many questions about the tile there are already. */
  earlier: number;
  onEarlier: () => void;
  onClose: () => void;
}

export function AskWindow({ dataKey, title, start, earlier, onEarlier, onClose }: AskWindowProps) {
  const { handle } = useSurroundings();
  const modal = useModal(onClose);
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(start));
  const prepared = start.from === 'prepared' ? start.prepared : null;
  const filledIn = useChange(dataKey, draft.change);
  const change = prepared?.change ?? filledIn;
  const { whom, error: noWhom, chosen, choose } = useWhomToAsk(dataKey, prepared);
  const [missing, setMissing] = useState<string | null>(null);
  const { top, field, settled } = useStart(start);
  const { busy, error, run } = useAction();
  const count = chosen.length;
  const yes = askText(draft.answers[0] ?? '', ASK_ANSWER_MAX) ?? '';
  // Never more yes than people asked: with fewer of them the choice follows.
  const need = draft.need === ASK_NEED_ALL ? ASK_NEED_ALL : Math.min(draft.need, Math.max(1, count));
  const set = (part: Partial<Draft>) => {
    setMissing(null);
    setDraft((was) => ({ ...was, ...part }));
  };

  const send = async () => {
    const question = questionOf(draft, count);
    if ('missing' in question) {
      setMissing(question.missing);
      if (question.at === 'text') field.current?.focus();
      return;
    }
    const { text, answers, until } = question;
    const more = { ...(draft.change ? { change: draft.change } : {}), ...(prepared ? { prepared: prepared.id } : {}) };
    if (await run(() => sendAsk(dataKey, handle, { text, answers, need, until, people: chosen, ...more }), 'send')) onClose();
  };
  const wrong = missing ?? error;
  return (
    <dialog {...modal} className="dialog" aria-labelledby={`${id}-title`} data-testid="ask-window">
      <form
        className="dialog-body"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (settled && busy === null && whom) void send();
        }}
      >
        <div ref={top} tabIndex={-1} className="ask-top">
          <Head id={`${id}-title`} title={t('Ask the others')} lead={leadOf(start, title)} onClose={onClose} />
        </div>

        <div className="field">
          <label className="field-label" htmlFor={`${id}-text`}>
            {t('Your question')}
          </label>
          <textarea
            ref={field}
            id={`${id}-text`}
            className="input ask-text"
            rows={2}
            maxLength={ASK_TEXT_MAX}
            placeholder={t('Who can drive on Saturday?')}
            value={draft.text}
            onChange={(event) => set({ text: event.target.value })}
            // One line of text: Enter asks nobody and writes no second line.
            onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
          />
        </div>
        <Answers answers={draft.answers} onChange={(answers) => set({ answers })} />
        <WhomToAsk whom={whom} error={noWhom} chosen={chosen} onChoose={(people) => (setMissing(null), choose(people))} id={id} />
        <Settled need={need} count={count} yes={yes} until={draft.until} onChange={set} id={id} />
        <Preview draft={draft} title={title} mine={!dataKey.startsWith('@')} knows={whom?.knows === true} change={change} yes={yes} id={id} />

        {wrong && (
          <p className="form-error" role="alert">
            {wrong}
          </p>
        )}
        <footer className="dialog-foot">
          {prepared ? (
            <button type="button" className="link-button ask-earlier" disabled={busy !== null} onClick={() => void run(() => dropPrepared(prepared.id), 'drop').then((gone) => gone && onClose())}>
              {t('Don’t ask this')}
            </button>
          ) : (
            earlier > 0 && (
              <button type="button" className="link-button ask-earlier" onClick={onEarlier}>
                {t('Questions so far ({n})', { n: earlier })}
              </button>
            )
          )}
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={!settled || busy !== null || !whom || count === 0 || count > ASK_PEOPLE_MAX} data-testid="ask-send">
            {busy === 'send' && <SpinnerIcon size={13} />}
            {count === 0 ? t('Ask') : t('Ask {n} person|Ask {n} people', { n: count })}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** Where the focus is at the start, and whether the button takes a press yet. */
function useStart(start: AskStart) {
  const field = useRef<HTMLTextAreaElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(start.from !== 'tile');
  useEffect(() => {
    if (start.from === 'tile') {
      // The focus on the window, not on anything a key meant for the tile would press.
      top.current?.focus();
      const timer = window.setTimeout(() => setSettled(true), SETTLE_MS);
      return () => window.clearTimeout(timer);
    }
    field.current?.focus();
  }, [start]);
  return { top, field, settled };
}

/** What the change says before the press, read from what is in the tile now. */
function useChange(dataKey: string, change: ItemChange | null) {
  const [item, setItem] = useState<string | null>(null);
  useEffect(() => {
    if (!change) return;
    let here = true;
    void ensureData(dataKey).then(({ data }) => here && setItem(changedItemName(data, change)));
    return () => {
      here = false;
    };
  }, [dataKey, change]);
  return change && item !== null ? { item, values: changedValues(change) } : null;
}

/** What the question is about, and who wrote it when it was not the person. */
function leadOf(start: AskStart, title: string): string {
  if (start.from === 'tile') return t('About “{title}”. The tile filled this in. Nobody is asked before you press the button below.', { title });
  if (start.from !== 'prepared') return t('About “{title}”.', { title });
  return start.prepared.routine
    ? t('About “{title}”. Your routine “{routine}” prepared this. Nobody is asked before you press the button below.', { title, routine: start.prepared.routine })
    : t('About “{title}”. Your assistant prepared this. Nobody is asked before you press the button below.', { title });
}

function Answers({ answers, onChange }: { answers: string[]; onChange: (answers: string[]) => void }) {
  return (
    <fieldset className="ask-fields">
      <legend className="field-label">{t('The answers')}</legend>
      {answers.map((answer, i) => (
        <div key={i} className="ask-answer-row">
          <input
            className="input"
            aria-label={i === 0 ? t('The answer that counts as “yes”') : t('Answer {n}', { n: i + 1 })}
            maxLength={ASK_ANSWER_MAX}
            value={answer}
            onChange={(event) => onChange(answers.map((was, at) => (at === i ? event.target.value : was)))}
          />
          {i > 0 && answers.length > ASK_ANSWERS_MIN && (
            <button type="button" className="icon-button" aria-label={t('Remove the answer “{answer}”', { answer })} onClick={() => onChange(answers.filter((_, at) => at !== i))}>
              <CloseIcon size={12} />
            </button>
          )}
        </div>
      ))}
      <p className="field-hint">{t('The top answer counts as “yes”.')}</p>
      {answers.length < ASK_ANSWERS_MAX && (
        <button type="button" className="button button-small ask-more" onClick={() => onChange([...answers, ''])}>
          <PlusIcon size={12} /> {t('Another answer')}
        </button>
      )}
    </fieldset>
  );
}

/** When the question is settled, and when it ends by itself. */
function Settled({ need, count, yes, until, onChange, id }: { need: number; count: number; yes: string; until: string; onChange: (part: Partial<Draft>) => void; id: string }) {
  return (
    <div className="ask-pair">
      <label className="field">
        <span className="field-label">{t('When is it decided?')}</span>
        <select className="input" value={need} onChange={(event) => onChange({ need: Number(event.target.value) })}>
          {Array.from({ length: Math.max(1, count) }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {needText(i + 1, yes)}
            </option>
          ))}
          <option value={ASK_NEED_ALL}>{needText(ASK_NEED_ALL, yes)}</option>
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t('Until when (optional)')}</span>
        <input className="input" type="datetime-local" min={localField(Date.now())} value={until} aria-describedby={`${id}-until`} onChange={(event) => onChange({ until: event.target.value })} />
      </label>
      <p className="field-hint ask-pair-hint" id={`${id}-until`}>
        {t('Without a time, it ends after {n} days.', { n: ASK_DAYS })} {t('Anyone who hasn’t answered gets one reminder.')}
      </p>
    </div>
  );
}

/** The question as the others see it, who sees the answers, and what a yes enters. `knows`: the tile knows its people. */
function Preview({ draft, title, mine, knows, change, yes, id }: { draft: Draft; title: string; mine: boolean; knows: boolean; change: Pick<AskChange, 'item' | 'values'> | null; yes: string; id: string }) {
  const name = useAccount()?.user.name ?? null;
  return (
    <section className="dialog-part" aria-labelledby={`${id}-seen`}>
      <h3 className="dialog-part-title" id={`${id}-seen`}>
        {t('What the others see')}
      </h3>
      <div className="tile-ask ask-preview" data-testid="ask-preview">
        <p className="tile-ask-who">
          <Facts of={[t('{name} asks', { name: name ?? '' }), title]} />
        </p>
        <p className="tile-ask-text">{draft.text.trim() === '' ? '…' : draft.text}</p>
        <div className="ask-answers">
          {draft.answers.map((answer, i) => (
            <span key={i} className={i === 0 ? 'button button-small button-primary' : 'button button-small'}>
              {answer.trim() === '' ? '…' : answer}
            </span>
          ))}
        </div>
      </div>
      <p className="share-hint" data-testid="ask-who-sees">
        {mine ? t('You see who answered what.') : t('You and the tile’s owner see who answered what.')}{' '}
        {knows ? t('The others see numbers, and the names of those who show theirs in this tile.') : t('The others see only numbers, never who was asked.')}
      </p>
      {change && (
        <p className="form-note" data-testid="ask-change">
          {changeText(change, yes)}
          {entersName(change.values) && knows ? ` ${t('Only if they show their name in this tile.')}` : ''}
        </p>
      )}
    </section>
  );
}
