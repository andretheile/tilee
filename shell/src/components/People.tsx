// A tile that knows its people, on the page: the step before such a tile,
// the owner's switch in the share dialog, the person's answers and own marks in the
// settings, and the notice of what was marked in their name.
//
// The step stands in the tile's place, instead of its frame, the first time a person opens it, so the
// tile learns nothing of them before they answered: it is text and two buttons of the same kind, read
// the same with the pointer, a finger or the keyboard, and never the press that puts a tile to use.
// The words say all that is given (the name the person chose, and an id of that
// tile alone), to whom (the owner and the others it is shared with by name), where else the tile is
// shown with what it keeps, and, for a page someone else wrote, who wrote it by the hub's own record.

import { useEffect, useId, useState } from 'react';
import type { AccountUser, AskStop, PageAuthor, PeopleAnswer, TilePeople } from '@tilee/hub/shared';
import { errorSentence, type BoardClient, type ClientState, type MarkNoticeState } from '../client.ts';
import { fullTime, linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { CloseIcon, SpinnerIcon, UsersIcon } from './icons.tsx';
import { settingsPlace } from '../settings-place.ts';

/** Who wrote a page that is not the owner's own builder's, in one sentence. */
function authorSentence(author: PageAuthor): string {
  switch (author.kind) {
    case 'source':
      return t('Its page is published by the source {name}: that code learns the names, and a tile’s page can pass on what it knows.', { name: author.name });
    case 'gallery':
      return t('Its page was written by {name}: their code learns the names, and a tile’s page can pass on what it knows.', { name: author.name });
    case 'unknown':
      return t('This server has no record of where its page came from: whoever wrote it, that code learns the names, and a tile’s page can pass on what it knows.');
  }
}

interface StepProps {
  title: string;
  /** Whose tile it is; null for the user's own. */
  owner: AccountUser | null;
  /** The name the person chose, which the tile would be given. */
  myName: string | null;
  info: TilePeople;
  onAnswer: (answer: PeopleAnswer) => Promise<void>;
}

/** The step before a tile that knows its people, in the tile's place, until the person answers. */
export function PeopleStep({ title, owner, myName, info, onAnswer }: StepProps) {
  const headId = useId();
  const textId = useId();
  const [busy, setBusy] = useState<PeopleAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = async (value: PeopleAnswer) => {
    setBusy(value);
    setError(null);
    try {
      await onAnswer(value);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(null);
    }
  };
  // Besides the owner, for anyone else; everyone it is shared with, for the owner.
  const rest = owner ? info.others - 1 : info.others;
  // The two answers stand at the step's foot, always in the tile; what they answer takes the room left
  // above them and scrolls there when the tile is small, and is each answer's description too.
  return (
    <section className="people-step" aria-labelledby={headId} data-testid="people-step">
      <div className="people-step-body">
        <h4 className="people-step-heading" id={headId}>
          <UsersIcon size={13} /> {t('Show your name in “{title}”?', { title })}
        </h4>
        <div className="people-step-texts" id={textId}>
          <p className="people-step-text">
            {owner
              ? rest > 0
                ? t('This tile is {owner}’s (@{handle}). It would show your name to {owner} and the other person it is shared with.|This tile is {owner}’s (@{handle}). It would show your name to {owner} and the {n} others it is shared with.', { owner: owner.name, handle: owner.id, n: rest })
                : t('This tile is {owner}’s (@{handle}). It would show your name to {owner}.', { owner: owner.name, handle: owner.id })
              : rest > 0
                ? t('This is your tile. It would show your name to the one person you share it with.|This is your tile. It would show your name to the {n} people you share it with.', { n: rest })
                : t('This is your tile. It would show your name to the people you share it with by name.')}{' '}
            {myName
              ? t('It would be given the name you chose, “{name}”, and an id of this tile alone, never your handle.', { name: myName })
              : t('It would be given the name you chose, and an id of this tile alone, never your handle.')}{' '}
            {t('With your name, it can also keep marks that only you set, such as a to-do you ticked off. Without it, it shows only that someone is looking.')}
          </p>
          {info.alsoShown && info.alsoShown.length > 0 && (
            <p className="people-step-text" data-testid="people-also-shown">
              {t('It is also shown on a page or by a public link: there without names, but with whatever it keeps in its data.')}
            </p>
          )}
          {info.author && <p className="people-step-text">{authorSentence(info.author)}</p>}
          <p className="people-step-text people-step-later">
            {t('You can change your answer at any time in {place}. What the tile kept in its data until then stays there.', { place: settingsPlace('people') })}
          </p>
        </div>
      </div>
      <div className="people-step-actions">
        <button type="button" className="button" disabled={busy !== null} aria-describedby={textId} onClick={() => void answer('yes')}>
          {busy === 'yes' && <SpinnerIcon size={12} />} {t('Show my name')}
        </button>
        <button type="button" className="button" disabled={busy !== null} aria-describedby={textId} onClick={() => void answer('no')}>
          {busy === 'no' && <SpinnerIcon size={12} />} {t('Use it without my name')}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

interface SwitchProps {
  /** The tile's people besides the owner: named one by one, or on the lists chosen now. */
  people: number;
  /** Whether it is shared with somebody by name now, alone or on a list. */
  listed: boolean;
  /** Whether it is shared with everyone on the server now, which the switch does not go with. */
  everyone: boolean;
  /** Who wrote its page, by the hub's record of the published board; none for the owner's own builder. */
  author?: PageAuthor;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}

/** The owner's switch in the share dialog of a tile made to know its people, with what follows from it. */
export function PeopleSwitch({ people, listed, everyone, author, on, disabled, onChange }: SwitchProps) {
  const tooMany = people + 1 > 30;
  return (
    <section className="share-section people-switch" aria-labelledby="share-tile-people" data-testid="people-switch">
      <h3 id="share-tile-people" className="share-heading">
        {t('Its people')}
      </h3>
      <ul className="share-options">
        <li>
          <label className="share-option">
            <input type="checkbox" checked={on} disabled={disabled || (!on && (!listed || tooMany || everyone))} onChange={() => onChange(!on)} />
            <span className="share-option-icon" aria-hidden="true">
              <UsersIcon size={14} />
            </span>
            <span className="share-option-text">
              <span className="share-option-name">{t('Let this tile know the people it is shared with')}</span>
              <span className="share-option-meta">{t('Only the people you share it with by name, alone or on a list, and you')}</span>
            </span>
          </label>
        </li>
      </ul>
      <p className="share-hint">
        {t(
          'Each of them is asked once whether it may show their name, and can change that in their settings. It then knows those who said yes by the name they chose and an id of this tile alone, and which of them is looking, and it keeps marks that only each person sets for themself, such as a to-do they ticked off. Your page and a public link show it without names, but with whatever it keeps in its data.',
        )}
      </p>
      <p className="share-hint" data-testid="people-author">
        {author ? authorSentence(author) : t('Your own builder wrote its page. A tile’s page can pass on what it knows.')}
      </p>
      {!on && !listed && <p className="share-hint">{t('Share it with someone first: it knows only people it is shared with by name.')}</p>}
      {everyone && <p className="share-hint">{t('It is shared with everyone on this server. A tile that knows its people is shared with people by name only.')}</p>}
      {tooMany && <p className="share-hint">{t('It is shared with {n} people by name; a tile knows at most 30 people, you included.', { n: people })}</p>}
    </section>
  );
}

/** Every answer the person gave, and their own marks there, in the settings, each to change at any time. */
export function PeopleSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const headId = useId();
  const stopsId = useId();
  useEffect(() => {
    void client.loadPeopleAnswers();
    void client.loadAskStops();
  }, [client]);
  const answers = state.peopleAnswers;
  if (!answers) return <p className="share-hint settings-body">{t('Loading…')}</p>;
  return (
    <div className="settings-body people-settings">
      <p className="secret-note">
        {t('A tile that is shared with you by name, and whose owner let it know its people, asks you once whether it may show your name. Here are your answers, and the marks you set there. What a tile kept in its data while it showed your name stays there after a no.')}
      </p>
      <section className="settings-section" aria-labelledby={headId}>
        <h3 className="settings-heading" id={headId}>
          {t('Your answers')}
        </h3>
        {answers.length === 0 ? (
          <p className="field-hint">{t('No tile has asked you yet.')}</p>
        ) : (
          <ul className="secret-rows people-rows">
            {answers.map((row) => (
              <AnswerRow key={`${row.owner.id}/${row.widget}`} row={row} own={row.owner.id === state.board?.user} client={client} />
            ))}
          </ul>
        )}
      </section>
      <section className="settings-section" aria-labelledby={stopsId} data-testid="ask-stops">
        <h3 className="settings-heading" id={stopsId}>
          {t('No more questions')}
        </h3>
        <p className="field-hint">{t('People who share a tile with you can ask you something about it. Where you said “No more questions”, it stands here.')}</p>
        {!state.askStops ? (
          <p className="field-hint">{t('Loading…')}</p>
        ) : state.askStops.length === 0 ? (
          <p className="field-hint">{t('You have stopped no questions.')}</p>
        ) : (
          <ul className="secret-rows people-rows">
            {state.askStops.map((stop) => (
              <StopRow key={stop.id} stop={stop} client={client} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** A tile or a person the user wants no questions from, and the way back. */
function StopRow({ stop, client }: { stop: AskStop; client: BoardClient }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = stop.tile ? (stop.tile.title ? t('The tile “{title}”', { title: stop.tile.title }) : t('A tile no longer shared with you')) : (stop.person ?? '');
  const allow = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.unstopAsks(stop.id);
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <li className="secret-row people-row" data-stop={stop.id}>
      <div className="secret-head">
        <span className="secret-name">{name}</span>
        <span className="secret-actions">
          <button type="button" className="button button-small" disabled={busy} aria-label={t('Allow questions again: {name}', { name })} onClick={() => void allow()}>
            {busy && <SpinnerIcon size={12} />} {t('Allow again')}
          </button>
        </span>
      </div>
      {stop.tile && <p className="secret-meta">{t('Shared by {name}', { name: stop.tile.owner })}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** A mark's value in a few words: its `text` when it has one (what the person saw), else its JSON. */
function valueText(value: unknown): string {
  if (value && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string') return (value as { text: string }).text;
  const json = JSON.stringify(value);
  return json.length > 80 ? `${json.slice(0, 79)}…` : json;
}

function AnswerRow({ row, own, client }: { row: NonNullable<ClientState['peopleAnswers']>[number]; own: boolean; client: BoardClient }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: string, action: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(null);
    }
  };
  const yes = row.answer === 'yes';
  return (
    <li className="secret-row people-row" data-owner={row.owner.id} data-widget={row.widget} data-answer={row.answer}>
      <div className="secret-head">
        <span className="secret-name">{row.title}</span>
        <span className="secret-actions">
          <button
            type="button"
            className="button button-small"
            disabled={busy !== null}
            onClick={() => void act('answer', () => client.answerPeople(client.peopleKey(row.owner.id, row.widget), yes ? 'no' : 'yes'))}
          >
            {busy === 'answer' ? <SpinnerIcon size={12} /> : null} {yes ? t('Use it without my name') : t('Show my name')}
          </button>
        </span>
      </div>
      <p className="secret-meta">{own ? t('Your own tile') : t('{name}’s (@{handle})', { name: row.owner.name, handle: row.owner.id })}</p>
      <p className="secret-meta" title={fullTime(row.at)}>
        {yes ? t('It shows your name.') : t('It does not show your name.')}
      </p>
      {row.marks.length > 0 && (
        <div className="people-marks" data-testid="own-marks">
          <p className="secret-meta">{t('Your marks here: {n}|Your marks here: {n}', { n: row.marks.length })}</p>
          <ul className="people-mark-list">
            {row.marks.map((mark) => (
              <li key={mark.key} className="people-mark" data-key={mark.key}>
                <span className="people-mark-text" title={fullTime(mark.at)}>
                  {valueText(mark.value)}
                </span>
                <button
                  type="button"
                  className="link-button"
                  disabled={busy !== null}
                  aria-label={t('Clear your mark “{text}”', { text: valueText(mark.value) })}
                  onClick={() => void act(mark.key, () => client.clearOwnMarks(row.owner.id, row.widget, [mark.key]))}
                >
                  {t('Clear')}
                </button>
              </li>
            ))}
          </ul>
          {row.marks.length > 1 && (
            <button
              type="button"
              className="button button-small"
              disabled={busy !== null}
              onClick={() => void act('all', () => client.clearOwnMarks(row.owner.id, row.widget, row.marks.map((m) => m.key)))}
            >
              {busy === 'all' ? <SpinnerIcon size={12} /> : null} {t('Clear all my marks here')}
            </button>
          )}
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

/** How long the notice of marks stays after the last mark it tells of. */
const NOTICE_MS = 12_000;

/**
 * What the person's frames marked in their name lately, said by the page outside the frames,
 * gathered per tile; with the way to see and clear their marks in the settings.
 */
export function MarkNotice({ notice, client, settingsHref }: { notice: MarkNoticeState | null; client: BoardClient; settingsHref: string }) {
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => client.dismissMarkNotice(), Math.max(0, notice.at + NOTICE_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice, client]);
  if (!notice) return null;
  return (
    <div className="mark-notice" role="status" aria-live="polite" data-testid="mark-notice">
      <ul>
        {notice.tiles.map((tile) => (
          <li key={tile.key}>
            {[
              tile.set > 0 ? t('You marked 1 thing in “{title}”.|You marked {n} things in “{title}”.', { n: tile.set, title: tile.title }) : null,
              tile.cleared > 0 ? t('You cleared 1 of your marks in “{title}”.|You cleared {n} of your marks in “{title}”.', { n: tile.cleared, title: tile.title }) : null,
              tile.clearedAll > 0
                ? t('You cleared everyone’s marks of 1 thing in “{title}”.|You cleared everyone’s marks of {n} things in “{title}”.', { n: tile.clearedAll, title: tile.title })
                : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </li>
        ))}
      </ul>
      <a className="link-button" href={settingsHref} onClick={linkTo(settingsHref)}>
        {t('See your marks')}
      </a>
      <button type="button" className="icon-button" aria-label={t('Dismiss')} onClick={() => client.dismissMarkNotice()}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
