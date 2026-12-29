// In the settings: every answer the person gave a tile that knows its people, with their own marks there, and from whom they
// want no more questions; each to change at any time.

import { useEffect, useId, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { WithHint } from '../parts/Hint.tsx';
import { SpinnerIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { fullTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { errorSentence, useKept, type AskStop, type MyAnswer } from '../server/index.ts';
import { widgetRef } from '../shared/index.ts';
import { answerPeople } from '../tile/index.ts';
import { askStops, unstopAsks } from './asks.ts';
import { answers, clearOwnMarks } from './shares.ts';
import { useSurroundings } from './surroundings.ts';

/** Every answer the person gave, and their own marks there, in the settings, each to change at any time. */
export function PeopleSettings() {
  const stopsId = useId();
  useEffect(() => {
    void answers.load();
    void askStops.load();
  }, []);
  const given = useKept(answers).value?.answers;
  const stops = useKept(askStops).value?.stops ?? [];
  if (!given) return <LoadingRows />;
  return (
    <div className="settings-body people-settings">
      {given.length === 0 && <p className="field-hint">{t('No tile has asked you yet.')}</p>}
      {given.length > 0 && (
        <ul className="secret-rows people-rows" aria-label={t('Your answers')}>
          {given.map((row) => (
            <AnswerRow key={`${row.owner.handle}/${row.widget}`} row={row} />
          ))}
        </ul>
      )}
      {stops.length > 0 && (
        <section className="settings-section" aria-labelledby={stopsId} data-testid="ask-stops">
          <WithHint about={t('No more questions and wishes')} hint={t('People who share a tile with you can ask you something about it, and those you share one with can wish for a change. From whom you want no more of it stands here.')}>
            <h3 className="settings-heading" id={stopsId}>
              {t('No more questions and wishes')}
            </h3>
          </WithHint>
          <ul className="secret-rows people-rows">
            {stops.map((stop) => (
              <StopRow key={stop.id} stop={stop} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A tile or a person the user wants no questions and wishes from, and the way back. */
function StopRow({ stop }: { stop: AskStop }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = stop.tile ? (stop.tile.title ? t('The tile “{title}”', { title: stop.tile.title }) : t('A tile no longer shared with you')) : (stop.person ?? '');
  const allow = async () => {
    setBusy(true);
    setError(null);
    try {
      await unstopAsks(stop.id);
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
          <button type="button" className="button button-small" disabled={busy} aria-label={t('Allow again: {name}', { name })} onClick={() => void allow()}>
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

function AnswerRow({ row }: { row: MyAnswer }) {
  const { handle } = useSurroundings();
  const own = row.owner.handle === handle;
  const { busy, error, run } = useAction();
  const yes = row.answer === 'yes';
  return (
    <li className="secret-row people-row" data-owner={row.owner.handle} data-widget={row.widget} data-answer={row.answer}>
      <div className="secret-head">
        <span className="secret-name">{row.title}</span>
        <span className="secret-actions">
          <button
            type="button"
            className="button button-small"
            disabled={busy !== null}
            onClick={() => void run(() => answerPeople(own ? row.widget : widgetRef(row.owner.handle, row.widget), yes ? 'no' : 'yes'), 'answer')}
          >
            {busy === 'answer' ? <SpinnerIcon size={12} /> : null} {yes ? t('Use it without my name') : t('Show my name')}
          </button>
        </span>
      </div>
      <p className="secret-meta">{own ? t('Your own tile') : t('{name}’s (@{handle})', { name: row.owner.name, handle: row.owner.handle })}</p>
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
                  onClick={() => void run(() => clearOwnMarks(row.owner.handle, row.widget, [mark.key]), mark.key)}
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
              onClick={() => void run(() => clearOwnMarks(row.owner.handle, row.widget, row.marks.map((m) => m.key)), 'all')}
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
