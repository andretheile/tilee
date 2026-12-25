// The form in which the person makes a routine or changes one.

import { useEffect, useId, useRef, useState } from 'react';
import { Field } from '../components/Hint.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { SettingsFoot, useUnsaved } from '../components/settings-foot.tsx';
import { SwitchRow } from '../components/SwitchRow.tsx';
import { t } from '../i18n/index.ts';
import { inlineLevelName, levelName } from '../internet.ts';
import type { Routine, RoutineInput } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { EVENT_GAP_MINUTES, EVENT_RUNS_DEFAULT, EVENT_RUNS_MAX, INTERNET_LEVELS, type InternetLevel } from '../shared/index.ts';
import { errorText } from './routine-words.ts';
import { RoutineWhen, scheduleOf, whenOf } from './RoutineWhen.tsx';

const TITLE_MAX = 60;
const PROMPT_MAX = 4000;

interface RoutineFormProps {
  routine: Routine | null;
  /** The user's widgets, and which have a routine of their own already. */
  widgets: readonly { name: string; title: string }[];
  taken: Map<string, string>;
  /** The user's level of internet for routines, which a routine without its own follows. */
  routineLevel: InternetLevel | null;
  /** What the workspace gives of a level instead, or null when it gives it. */
  levelNote: (level: InternetLevel) => string | null;
  onSave: (input: RoutineInput) => Promise<void>;
  onCancel: () => void;
}

export function RoutineForm({ routine, widgets, taken, routineLevel, levelNote, onSave, onCancel }: RoutineFormProps) {
  const [title, setTitle] = useState(routine?.title ?? '');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [when, setWhen] = useState(() => whenOf(routine?.schedule));
  const [quiet, setQuiet] = useState(routine?.quiet ?? true);
  const [widget, setWidget] = useState(routine?.widget ?? '');
  const [internet, setInternet] = useState<InternetLevel | ''>(routine?.internet ?? '');
  const effectiveLevel: InternetLevel | null = internet || routineLevel;
  // Whether its widget may start it, and how often a day.
  const [onEvent, setOnEvent] = useState(routine?.onEvent ?? false);
  const [maxEventRuns, setMaxEventRuns] = useState(String(routine?.maxEventRuns ?? EVENT_RUNS_DEFAULT));
  // Whether it arranges the board each morning: at most one routine does, and the hub moves the mark.
  const [arranges, setArranges] = useState(routine?.arranges ?? false);
  // Whether it goes through the assistant's notes: at most one does, and none that keeps a tile current.
  const [tidies, setTidies] = useState(routine?.tidies ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => titleRef.current?.focus(), []);
  const formId = useId();
  const typed = JSON.stringify([title, prompt, when, quiet, widget, internet, onEvent, maxEventRuns, arranges, tidies]);
  const [untouched] = useState(typed);
  useUnsaved(!busy && typed !== untouched);

  const submit = async () => {
    const schedule = scheduleOf(when);
    if (typeof schedule === 'string') return setError(schedule);
    if (!title.trim()) return setError(t('Give it a title.'));
    if (!prompt.trim()) return setError(t('Write what the assistant should do.'));
    const max = Number(maxEventRuns);
    if (widget && onEvent && (!Number.isInteger(max) || max < 1 || max > EVENT_RUNS_MAX)) return setError(t('Let its tile start it 1 to {max} times a day.', { max: EVENT_RUNS_MAX }));
    setBusy(true);
    setError(null);
    try {
      await onSave({
        title: title.trim(),
        prompt: prompt.trim(),
        schedule,
        quiet,
        widget: widget || null,
        internet: internet || null,
        // A question a builder asked stays open unless it is answered here by switching it on.
        onEvent: Boolean(widget) && onEvent,
        ...(widget && onEvent ? { maxEventRuns: max } : {}),
        ...(arranges !== (routine?.arranges ?? false) ? { arranges } : {}),
        ...((!widget && tidies) !== (routine?.tidies ?? false) ? { tidies: !widget && tidies } : {}),
      });
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };

  return (
    <form
      id={formId}
      className="routine-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="field">
        <span className="field-label">{t('Title')}</span>
        <input ref={titleRef} className="input" name="title" maxLength={TITLE_MAX} placeholder={t('Morning')} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>

      <RoutineWhen when={when} onChange={(change) => setWhen((was) => ({ ...was, ...change }))} />

      <Field
        label={t('What the assistant does')}
        hint={t('The assistant reads your data and may change it and what is in Today; it never changes your tiles.')}
      >
        {(id) => (
          <>
            <textarea
              id={id}
              className="input routine-prompt"
              name="prompt"
              rows={5}
              maxLength={PROMPT_MAX}
              placeholder={t('Look at my calendar and the weather, and put what matters today into Today.')}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            {prompt.length > PROMPT_MAX - 500 && <span className="field-hint">{t('{n} character left|{n} characters left', { n: PROMPT_MAX - prompt.length })}</span>}
          </>
        )}
      </Field>

      <Field label={t('Keeps a tile current')} hint={t('Its tile then says it is kept current by this routine, and refreshing the tile runs it.')}>
        {(id) => (
          <select id={id} className="input" value={widget} onChange={(e) => setWidget(e.target.value)}>
            <option value="">{t('No tile of its own')}</option>
            {widgets.map((w) => (
              <option key={w.name} value={w.name} disabled={taken.has(w.name) && taken.get(w.name) !== routine?.id}>
                {taken.has(w.name) && taken.get(w.name) !== routine?.id ? t('{title} (has a routine)', { title: w.title }) : w.title}
              </option>
            ))}
          </select>
        )}
      </Field>

      {widget && (
        <SwitchRow
          label={t('Also runs when its tile asks')}
          hint={t('Its refresh script or a job may start it when it notices something, at least {gap} minutes apart.', { gap: EVENT_GAP_MINUTES })}
          checked={onEvent}
          onChange={setOnEvent}
        />
      )}
      {widget && onEvent && (
        <Field className="routine-event-limit" label={t('Times a day its tile may start it')} hint={t('1 to {max}. They count toward the daily limit of routine runs too.', { max: EVENT_RUNS_MAX })}>
          {(id) => (
            <input
              id={id}
              className="input routine-minutes"
              type="number"
              name="maxEventRuns"
              min={1}
              max={EVENT_RUNS_MAX}
              step={1}
              inputMode="numeric"
              value={maxEventRuns}
              onChange={(e) => setMaxEventRuns(e.target.value)}
            />
          )}
        </Field>
      )}

      <Field label={t('Internet for this routine')} hint={t('Your level for routines is in {place}.', { place: settingsPlace('agent') })}>
        {(id) => (
          <>
            <select id={id} className="input" value={internet} onChange={(e) => setInternet(e.target.value as InternetLevel | '')}>
              <option value="">{routineLevel ? t('Your level for routines ({level})', { level: inlineLevelName(routineLevel) }) : t('Your level for routines')}</option>
              {INTERNET_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {levelName(level)}
                </option>
              ))}
            </select>
            {effectiveLevel && levelNote(effectiveLevel) && <span className="field-hint">{levelNote(effectiveLevel)}</span>}
          </>
        )}
      </Field>

      <SwitchRow label={t('Only tell me when there is something to say')} hint={t('An answer of “NOTHING” leaves no message.')} checked={quiet} onChange={setQuiet} />
      <SwitchRow
        label={t('Arranges your board')}
        hint={t('Its runs also put your tiles in the order of what matters today. One routine arranges your board: switched on here, it no longer does in another.')}
        checked={arranges}
        onChange={setArranges}
      />
      {!widget && (
        <SwitchRow
          label={t('Goes through the notes')}
          hint={t('Its runs look through what your assistant noted and change none of it: what disagrees, is over or stands there twice then waits for you under “To check”. One routine does this: switched on here, it no longer does in another.')}
          checked={tidies}
          onChange={setTidies}
        />
      )}

      <SettingsFoot>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="button" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="submit" form={formId} className="button button-primary" disabled={busy}>
          {busy && <SpinnerIcon size={13} />}
          {routine ? t('Save') : t('Create routine')}
        </button>
      </SettingsFoot>
    </form>
  );
}
