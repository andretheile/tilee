// "Ask the others": questions to the people who have a tile (hub/src/asks.ts).
//
// - The window that asks. It shows the question as the others will see it, whom it goes to and who will
//   see the answers. Nobody is asked before its own button is pressed: also when a tile filled it in, whose
//   press only opens it, and then the button takes no press in its first moment, so that a second quick
//   press meant for the tile is not one here. One that an assistant or a routine prepared fills it in the
//   same way (AskPrepared.tsx has its card).
// - The strip at the top of the tile: a question that waits for this person, with its answers as
//   buttons, one line for the questions they asked or answered, which opens all of the tile's, and one
//   for a question that is prepared for them and not sent.
// - "No more questions", from the tile or from whoever asks.
//
// A question's text and answers are somebody else's words, or a tile's: shown as text and nothing else.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ASK_ANSWER_MAX,
  ASK_ANSWERS_MAX,
  ASK_ANSWERS_MIN,
  ASK_DAYS,
  ASK_NEED_ALL,
  ASK_PEOPLE_MAX,
  ASK_TEXT_MAX,
  askText,
  changedItemName,
  changedValues,
  itemChangeOf,
  type Ask,
  type AskablePerson,
  type AskPeopleResponse,
  type ItemChange,
} from '@tilee/hub/shared';
import { changeText, endedText, enteredText, entersName, needText, seesText, tallyText } from '../ask-words.ts';
import { usePreparedAsks, useAsks, waitsForMe, type AskStart } from '../asks.ts';
import { errorSentence, type BoardClient } from '../client.ts';
import { fullTime, useNowUntil } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { Head, useModal } from './FolderDialogs.tsx';
import { ChevronIcon, CloseIcon, PlusIcon, SpinnerIcon } from './icons.tsx';
import { initials } from './people.ts';

/** How long the button that asks takes no press after a tile opened the window. */
const SETTLE_MS = 700;

/** One thing at a time, with what went wrong in the page's words. */
export function useAct() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: string, run: () => Promise<unknown>): Promise<boolean> => {
    setBusy(what);
    setError(null);
    try {
      await run();
      return true;
    } catch (failure) {
      setError(errorSentence(failure));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, act };
}

/** The answers as buttons, the yes first; `chosen` is the one given already. */
export function AskAnswers({ ask, chosen = null, disabled, busy, onAnswer }: { ask: Pick<Ask, 'text' | 'answers'>; chosen?: number | null; disabled: boolean; busy: string | null; onAnswer: (answer: number) => void }) {
  return (
    <div className="ask-answers" role="group" aria-label={t('Your answer')}>
      {ask.answers.map((answer, i) => (
        <button
          key={i}
          type="button"
          className={(chosen === null ? i === 0 : i === chosen) ? 'button button-small button-primary' : 'button button-small'}
          aria-pressed={chosen === null ? undefined : i === chosen}
          disabled={disabled}
          onClick={() => onAnswer(i)}
        >
          {busy === `answer:${i}` && <SpinnerIcon size={12} />}
          {answer}
        </button>
      ))}
    </div>
  );
}

/** What stands under the answers for whoever is asked: how far it is, who sees the answer, and what a yes enters. */
export function askedNote(ask: Ask): string {
  const answered = ask.counts.reduce((sum, n) => sum + n, 0);
  return [
    ask.need === 1 || answered === 0
      ? null
      : ask.need === ASK_NEED_ALL
        ? t('{n} of {asked} answered.', { n: answered, asked: ask.asked })
        : t('{n} of {need} so far.', { n: ask.counts[0] ?? 0, need: ask.need }),
    seesText(ask),
    ask.change && entersName(ask.change.values) ? t('If yours is the first yes, your name is entered in the tile.') : null,
  ]
    .filter(Boolean)
    .join(' ');
}

// --- at the tile ----------------------------------------------------------------------------

interface TileAsksProps {
  client: BoardClient;
  /** The tile as this person's board names it. */
  dataKey: string;
  title: string;
  /** The window that asks is open, with what it began with; the tile's menu and its page open it. */
  asking: AskStart | null;
  onAsking: (start: AskStart | null) => void;
}

/** Under the tile's bar: the question that waits for this person, a line for the others, and the windows. */
export function TileAsks({ client, dataKey, title, asking, onAsking }: TileAsksProps) {
  const asks = useAsks(client, dataKey);
  const prepared = usePreparedAsks(client, dataKey);
  const [listed, setListed] = useState(false);
  const [stopping, setStopping] = useState<Ask | null>(null);
  const { busy, error, act } = useAct();
  const open = asks.filter((ask) => ask.ending === null);
  const waiting = open.filter(waitsForMe);
  const first = waiting[0];
  const others = open.filter((ask) => !waitsForMe(ask));
  const closeList = useCallback(() => setListed(false), []);
  const offer = asking?.from === 'tile' && asking.offered ? asking : null;
  return (
    <>
      {offer && (
        <div className="tile-ask-offer" role="status">
          <button
            type="button"
            className="tile-ask-line"
            aria-haspopup="dialog"
            onClick={(event) => {
              // The line goes; the tile's menu button has the keyboard again when the window closes.
              event.currentTarget.closest('article')?.querySelector<HTMLElement>('.tile-menu-button')?.focus({ preventScroll: true });
              onAsking({ ...offer, offered: false });
            }}
            data-testid="tile-ask-offer"
          >
            <span className="tile-ask-line-text">{t('This tile has a question for the others')}</span>
            <ChevronIcon size={12} />
          </button>
        </div>
      )}
      {first && (
        <section className="tile-ask" aria-label={t('A question for you')} data-ask={first.id} data-testid="tile-ask">
          <p className="tile-ask-who">
            {t('{name} asks', { name: first.asker })}
            {waiting.length > 1 && ` · ${t('{n} more after this|{n} more after this', { n: waiting.length - 1 })}`}
          </p>
          <p className="tile-ask-text">{first.text}</p>
          <AskAnswers ask={first} disabled={busy !== null} busy={busy} onAnswer={(answer) => void act(`answer:${answer}`, () => client.answerAsk(first.id, answer))} />
          <p className="tile-ask-note">
            {askedNote(first)}{' '}
            <button type="button" className="link-button" onClick={() => setStopping(first)}>
              {t('No more questions…')}
            </button>
          </p>
        </section>
      )}
      {prepared[0] && (
        <button type="button" className="tile-ask-line" aria-haspopup="dialog" onClick={() => onAsking({ from: 'prepared', prepared: prepared[0]! })} data-testid="tile-ask-prepared">
          <span className="tile-ask-line-text">{t('A question ready to send: {text}', { text: prepared[0].text })}</span>
          <ChevronIcon size={12} />
        </button>
      )}
      {others.length > 0 && (
        <button type="button" className="tile-ask-line" aria-haspopup="dialog" onClick={() => setListed(true)} data-testid="tile-ask-line">
          <span className="tile-ask-line-text">{others.length === 1 ? lineText(others[0]!) : t('{n} open question|{n} open questions', { n: others.length })}</span>
          <ChevronIcon size={12} />
        </button>
      )}
      {error && (
        <p className="form-error tile-ask-error" role="alert">
          {error}
        </p>
      )}
      {asking && !offer && <AskWindow key={asking.from === 'ask' ? asking.ask.id : asking.from === 'prepared' ? asking.prepared.id : asking.from} client={client} dataKey={dataKey} title={title} start={asking} earlier={asks.length} onEarlier={() => (onAsking(null), setListed(true))} onClose={() => onAsking(null)} />}
      {listed && (
        <AsksDialog
          client={client}
          dataKey={dataKey}
          title={title}
          onAskAnew={(ask) => {
            setListed(false);
            onAsking({ from: 'ask', ask });
          }}
          onClose={closeList}
        />
      )}
      {stopping && <StopAsksDialog client={client} ask={stopping} onClose={() => setStopping(null)} />}
    </>
  );
}

/** One open question in a line: what the person answered, or how many did. */
function lineText(ask: Ask): string {
  if (ask.mine && ask.mine.answer !== null) return t('You said “{answer}”: {text}', { answer: ask.answers[ask.mine.answer] ?? '', text: ask.text });
  return t('{n} of {asked} answered: {text}', { n: ask.counts.reduce((sum, n) => sum + n, 0), asked: ask.asked, text: ask.text });
}

// --- the window that asks -------------------------------------------------------------------

/** A time as the field takes it: this computer's day and clock. */
function localField(time: number): string {
  const at = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** The time a tile or an assistant gave, for the field: a day alone lasts until its end; none when it is over or no time. */
function givenUntil(until: string | null | undefined): string {
  if (!until) return '';
  const time = Date.parse(/^\d{4}-\d\d-\d\d$/.test(until) ? `${until}T23:59` : until);
  return Number.isFinite(time) && time > Date.now() ? localField(time) : '';
}

interface Draft {
  text: string;
  answers: string[];
  need: number;
  until: string;
  change: ItemChange | null;
}

function draftOf(start: AskStart): Draft {
  const plain = [t('Yes'), t('No')];
  if (start.from === 'tile') {
    const { text, answers, need, until, change } = start.request;
    const given = (answers ?? []).filter((answer) => answer.trim() !== '');
    const checked = change === undefined ? null : itemChangeOf(change, ['$name', '$person', '$today']);
    return {
      text,
      answers: given.length >= ASK_ANSWERS_MIN ? given : plain,
      need: need === 'all' ? ASK_NEED_ALL : (need ?? 1),
      until: givenUntil(until),
      change: checked && 'change' in checked ? checked.change : null,
    };
  }
  // What a yes enters stays with the prepared question: the hub takes it from there.
  if (start.from === 'prepared') return { text: start.prepared.text, answers: [...start.prepared.answers], need: start.prepared.need, until: givenUntil(start.prepared.until), change: null };
  if (start.from === 'ask') return { text: start.ask.text, answers: [...start.ask.answers], need: start.ask.need, until: '', change: null };
  return { text: '', answers: plain, need: 1, until: '', change: null };
}

/** What the change says before the press, read from what is in the tile now. */
function useChange(client: BoardClient, dataKey: string, change: ItemChange | null) {
  const [item, setItem] = useState<string | null>(null);
  useEffect(() => {
    if (!change) return;
    let here = true;
    void client.ensureData(dataKey).then((entry) => here && setItem(changedItemName(entry.data, change)));
    return () => {
      here = false;
    };
  }, [client, dataKey, change]);
  return change && item !== null ? { item, values: changedValues(change) } : null;
}

interface AskWindowProps {
  client: BoardClient;
  dataKey: string;
  title: string;
  start: AskStart;
  /** How many questions about the tile there are already. */
  earlier: number;
  onEarlier: () => void;
  onClose: () => void;
}

export function AskWindow({ client, dataKey, title, start, earlier, onEarlier, onClose }: AskWindowProps) {
  const modal = useModal(onClose);
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(start));
  const prepared = start.from === 'prepared' ? start.prepared : null;
  const filledIn = useChange(client, dataKey, draft.change);
  const change = prepared?.change ?? filledIn;
  const [whom, setWhom] = useState<AskPeopleResponse | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [missing, setMissing] = useState<string | null>(null);
  const [settled, setSettled] = useState(start.from !== 'tile');
  const { busy, error, act } = useAct();
  const loading = useAct();
  const field = useRef<HTMLTextAreaElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const me = client.getState().me?.name ?? '';
  const mine = !dataKey.startsWith('@');
  const set = (part: Partial<Draft>) => {
    setMissing(null);
    setDraft((was) => ({ ...was, ...part }));
  };

  const { act: load } = loading;
  useEffect(() => {
    void load('people', async () => {
      const answer = await client.askPeople(dataKey);
      const can = answer.people.filter((person) => !person.not);
      setWhom(answer);
      // Whom it was prepared for; else everyone at first, to take off whom it is not for, and nobody where they are too many for one question.
      const meant = prepared && new Set(prepared.people.map((person) => person.id));
      setPicked(new Set(meant ? can.filter((person) => meant.has(person.id)).map((person) => person.id) : can.length <= ASK_PEOPLE_MAX ? can.map((person) => person.id) : []));
    });
    // Once, when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (start.from === 'tile') {
      // The focus on the window, not on anything a key meant for the tile would press.
      top.current?.focus();
      const timer = window.setTimeout(() => setSettled(true), SETTLE_MS);
      return () => window.clearTimeout(timer);
    }
    field.current?.focus();
  }, [start]);

  const people = whom?.people ?? [];
  const count = people.filter((person) => picked.has(person.id)).length;
  const yes = askText(draft.answers[0] ?? '', ASK_ANSWER_MAX) ?? '';
  // Never more yes than people asked: with fewer of them the choice follows.
  const need = draft.need === ASK_NEED_ALL ? ASK_NEED_ALL : Math.min(draft.need, Math.max(1, count));
  const nameEntered = change !== null && entersName(change.values);
  const toggle = (person: string) => {
    setMissing(null);
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(person)) next.add(person);
      return next;
    });
  };
  const send = async () => {
    const text = askText(draft.text, ASK_TEXT_MAX);
    const answers = draft.answers.map((answer) => askText(answer, ASK_ANSWER_MAX));
    if (text === null) {
      setMissing(draft.text.trim() === '' ? t('Write your question first.') : t('A question has at most {max} characters.', { max: ASK_TEXT_MAX }));
      field.current?.focus();
      return;
    }
    if (answers.some((answer) => answer === null)) return setMissing(t('Every answer needs a word, at most {max} characters long.', { max: ASK_ANSWER_MAX }));
    if (count === 0) return setMissing(t('Choose whom you want to ask.'));
    const until = draft.until ? new Date(draft.until) : null;
    if (until && !(until.getTime() > Date.now())) return setMissing(t('That time is over already.'));
    const sent = await act('send', () =>
      client.sendAsk(dataKey, {
        text,
        answers: answers as string[],
        need,
        until: until ? until.toISOString() : null,
        people: people.filter((person) => picked.has(person.id)).map((person) => person.id),
        ...(draft.change ? { change: draft.change } : {}),
        ...(prepared ? { prepared: prepared.id } : {}),
      }),
    );
    if (sent) onClose();
  };
  const wrong = missing ?? error;
  const lead = {
    menu: t('About “{title}”.', { title }),
    ask: t('About “{title}”.', { title }),
    tile: t('About “{title}”. The tile filled this in. Nobody is asked before you press the button below.', { title }),
    prepared: prepared?.routine
      ? t('About “{title}”. Your routine “{routine}” prepared this. Nobody is asked before you press the button below.', { title, routine: prepared.routine })
      : t('About “{title}”. Your assistant prepared this. Nobody is asked before you press the button below.', { title }),
  }[start.from];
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
          <Head id={`${id}-title`} title={t('Ask the others')} lead={lead} onClose={onClose} />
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

        <fieldset className="ask-fields">
          <legend className="field-label">{t('The answers')}</legend>
          {draft.answers.map((answer, i) => (
            <div key={i} className="ask-answer-row">
              <input
                className="input"
                aria-label={i === 0 ? t('The yes') : t('Answer {n}', { n: i + 1 })}
                maxLength={ASK_ANSWER_MAX}
                value={answer}
                onChange={(event) => set({ answers: draft.answers.map((was, at) => (at === i ? event.target.value : was)) })}
              />
              {i > 0 && draft.answers.length > ASK_ANSWERS_MIN && (
                <button type="button" className="icon-button" aria-label={t('Remove the answer “{answer}”', { answer })} onClick={() => set({ answers: draft.answers.filter((_, at) => at !== i) })}>
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          ))}
          <p className="field-hint">{t('The first one is the yes.')}</p>
          {draft.answers.length < ASK_ANSWERS_MAX && (
            <button type="button" className="button button-small ask-more" onClick={() => set({ answers: [...draft.answers, ''] })}>
              <PlusIcon size={12} /> {t('Another answer')}
            </button>
          )}
        </fieldset>

        <PeoplePick whom={whom} error={loading.error} picked={picked} onToggle={toggle} onAll={(ids) => (setMissing(null), setPicked(new Set(ids)))} id={id} />

        <div className="ask-pair">
          <label className="field">
            <span className="field-label">{t('Settled when')}</span>
            <select className="input" value={need} onChange={(event) => set({ need: Number(event.target.value) })}>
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
            <input className="input" type="datetime-local" min={localField(Date.now())} value={draft.until} aria-describedby={`${id}-until`} onChange={(event) => set({ until: event.target.value })} />
          </label>
          <p className="field-hint ask-pair-hint" id={`${id}-until`}>
            {t('Without a time it ends after {n} days.', { n: ASK_DAYS })} {t('Whoever does not answer is reminded once.')}
          </p>
        </div>

        <section className="share-section" aria-labelledby={`${id}-seen`}>
          <h3 className="share-heading" id={`${id}-seen`}>
            {t('What the others see')}
          </h3>
          <div className="tile-ask ask-preview" data-testid="ask-preview">
            <p className="tile-ask-who">
              {t('{name} asks', { name: me })} · {title}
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
            {whom?.knows ? t('The others see numbers, and the names of those who show theirs in this tile.') : t('The others see only numbers, never who was asked.')}
          </p>
          {change && (
            <p className="form-note" data-testid="ask-change">
              {changeText(change, yes)}
              {nameEntered && whom?.knows ? ` ${t('Only if they show their name in this tile.')}` : ''}
            </p>
          )}
        </section>

        {wrong && (
          <p className="form-error" role="alert">
            {wrong}
          </p>
        )}
        <footer className="dialog-foot">
          {prepared ? (
            <button type="button" className="link-button ask-earlier" disabled={busy !== null} onClick={() => void act('drop', () => client.dropPrepared(prepared.id)).then((gone) => gone && onClose())}>
              {t('Do not ask this')}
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

function PeoplePick({ whom, error, picked, onToggle, onAll, id }: { whom: AskPeopleResponse | null; error: string | null; picked: ReadonlySet<string>; onToggle: (id: string) => void; onAll: (ids: readonly string[]) => void; id: string }) {
  if (!whom) return error ? <p className="form-error" role="alert">{error}</p> : <p className="share-status" role="status"><SpinnerIcon size={13} /> {t('Loading…')}</p>;
  const can = whom.people.filter((person) => !person.not);
  const all = can.length > 0 && can.every((person) => picked.has(person.id));
  const count = can.filter((person) => picked.has(person.id)).length;
  return (
    <section className="share-section" aria-labelledby={`${id}-people`}>
      <div className="ask-people-head">
        <h3 className="share-heading" id={`${id}-people`}>
          {t('Whom you ask')}
        </h3>
        {can.length > 2 && can.length <= ASK_PEOPLE_MAX && (
          <button type="button" className="link-button" onClick={() => onAll(all ? [] : can.map((person) => person.id))}>
            {all ? t('Nobody#ask') : t('Everyone#ask')}
          </button>
        )}
      </div>
      {whom.people.length === 0 ? (
        <p className="share-hint">{t('There is nobody here you can ask: the tile is shared with nobody by name.')}</p>
      ) : (
        <ul className="share-options ask-people">
          {whom.people.map((person) => (
            <li key={person.id}>
              <label className="share-option">
                <input type="checkbox" checked={picked.has(person.id)} disabled={person.not !== undefined} onChange={() => onToggle(person.id)} />
                <span className="avatar" aria-hidden="true">
                  {initials(person.name)}
                </span>
                <span className="share-option-text">
                  <span className="share-option-name">{person.name}</span>
                  {personNote(person) && <span className="share-option-meta">{personNote(person)}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {count > ASK_PEOPLE_MAX && <p className="share-hint" role="status">{t('One question goes to at most {max} people.', { max: ASK_PEOPLE_MAX })}</p>}
    </section>
  );
}

export function personNote(person: AskablePerson): string | null {
  if (person.not === 'no') return t('Cannot be asked');
  if (person.not === 'today') return t('Was asked often enough by you today');
  return person.owner ? t('The tile’s owner') : null;
}

// --- a tile's questions ---------------------------------------------------------------------

/** Every question about the tile that concerns this person, the open ones first. */
export function AsksDialog({ client, dataKey, title, onAskAnew, onClose }: { client: BoardClient; dataKey: string; title: string; onAskAnew?: (ask: Ask) => void; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const asks = useAsks(client, dataKey);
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
              <AskItem key={ask.id} ask={ask} client={client} onAskAnew={onAskAnew} />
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

function AskItem({ ask, client, onAskAnew }: { ask: Ask; client: BoardClient; onAskAnew?: (ask: Ask) => void }) {
  const headId = useId();
  const { busy, error, act } = useAct();
  const [sure, setSure] = useState(false);
  const [again, setAgain] = useState(false);
  const now = useNowUntil(ask.againFrom ? [Date.parse(ask.againFrom)] : []);
  const open = ask.ending === null;
  // Once a day: until then it says from when, in place of the button.
  const waits = ask.againFrom !== undefined && Date.parse(ask.againFrom) > now;
  const answered = ask.counts.reduce((sum, n) => sum + n, 0);
  const until = formatDate(ask.until, { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const people = ask.people ?? null;
  const yes = ask.answers[0]!;
  const said = (answer: number | null) => (answer === null ? t('has not answered') : t('“{text}”', { text: ask.answers[answer] ?? '' }));
  return (
    <li className="ask-item" aria-labelledby={headId} data-ask={ask.id} data-open={open ? '' : undefined}>
      <p className="tile-ask-who">
        {ask.byMe ? t('You asked') : t('{name} asks', { name: ask.asker })} · <time dateTime={ask.at}>{fullTime(ask.at)}</time>
      </p>
      <h3 className="tile-ask-text" id={headId}>
        {ask.text}
      </h3>
      <p className="ask-state" role="status">
        {open ? `${t('{n} of {asked} answered.', { n: answered, asked: ask.asked })} ${t('Settled when: {need}. Ends {until}.', { need: needText(ask.need, yes), until })}` : ask.ending === 'closed' ? t('Closed: {tally}.', { tally: tallyText(ask) }) : endedText(ask)}
        {again && open ? ` ${t('Asked again.')}` : ''}
      </p>
      {people ? (
        <ul className="ask-names">
          {people.map((person) => (
            <li key={person.id}>
              <span>{person.name}</span> <span className="ask-name-answer">{said(person.answer)}</span>
            </li>
          ))}
          {ask.gone ? <li className="ask-name-answer">{t('{n} cannot be asked|{n} cannot be asked', { n: ask.gone })}</li> : null}
        </ul>
      ) : (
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
      )}
      {ask.change && <p className="share-hint">{ask.entered ? enteredText(ask.entered) : open ? changeText(ask.change, yes) : null}</p>}
      {ask.mine && open && (
        <>
          <AskAnswers ask={ask} chosen={ask.mine.answer} disabled={busy !== null} busy={busy} onAnswer={(answer) => void act(`answer:${answer}`, () => client.answerAsk(ask.id, answer))} />
          <p className="share-hint">
            {askedNote(ask)} {ask.mine.answer !== null && t('You can change it until the question is settled.')}
          </p>
        </>
      )}
      {open && waits && answered < ask.asked && <p className="share-hint">{t('You can ask again from {time} on.', { time: formatDate(ask.againFrom!, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })}</p>}
      {people && (
        <div className="ask-actions">
          {ask.byMe && open && answered < ask.asked && !waits && (
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act('again', () => client.askAgain(ask.id)).then(setAgain)}>
              {busy === 'again' && <SpinnerIcon size={12} />} {t('Ask again')}
            </button>
          )}
          {ask.byMe && !open && onAskAnew && (
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => onAskAnew(ask)}>
              {t('Ask again')}
            </button>
          )}
          {open && (
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act('close', () => client.closeAsk(ask.id))}>
              {busy === 'close' && <SpinnerIcon size={12} />} {t('Close this question')}
            </button>
          )}
          <button
            type="button"
            className={sure ? 'button button-small button-danger' : 'button button-small'}
            disabled={busy !== null}
            onClick={() => (sure ? void act('delete', () => client.deleteAsk(ask.id)) : setSure(true))}
          >
            {busy === 'delete' && <SpinnerIcon size={12} />} {sure ? t('Delete it with its answers') : t('Delete')}
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** No more questions: from this tile, or from whoever asked; what waits from there goes. */
export function StopAsksDialog({ client, ask, onClose }: { client: BoardClient; ask: Ask; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const { busy, error, act } = useAct();
  const stop = async (from: 'tile' | 'person') => {
    if (await act(from, () => client.stopAsks(ask.id, from))) onClose();
  };
  return (
    <dialog {...modal} className="dialog" aria-labelledby={titleId} data-testid="stop-asks">
      <div className="dialog-body">
        <Head
          id={titleId}
          title={t('No more questions?')}
          lead={t('Questions from there no longer reach you, and what waits from there goes. Whoever asks sees only that you cannot be asked. You can allow it again in {place}.', { place: settingsPlace('people') })}
          onClose={onClose}
        />
        <ul className="folder-choices">
          {ask.ref.startsWith('@') && (
            <li>
              <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void stop('tile')}>
                {busy === 'tile' && <SpinnerIcon size={12} />}
                {t('None from the tile “{title}”', { title: ask.title })}
              </button>
            </li>
          )}
          <li>
            <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void stop('person')}>
              {busy === 'person' && <SpinnerIcon size={12} />}
              {t('None from {name}', { name: ask.asker })}
            </button>
          </li>
        </ul>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
