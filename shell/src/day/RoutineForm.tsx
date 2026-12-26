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
import { RoutineWhen, scheduleOf, whenOf, type When } from './RoutineWhen.tsx';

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

/** What stands in the form, as it is typed and chosen. */
interface Draft {
  title: string;
  prompt: string;
  when: When;
  quiet: boolean;
  /** The tile it keeps current, or none. */
  widget: string;
  internet: InternetLevel | '';
  /** Whether that tile may start it, and how often a day. */
  onEvent: boolean;
  maxEventRuns: string;
  /** Whether it arranges the board each morning: at most one routine does, and the hub moves the mark. */
  arranges: boolean;
  /** Whether it goes through the assistant's notes: at most one does, and none that keeps a tile current. */
  tidies: boolean;
}

const draftOf = (routine: Routine | null): Draft => ({
  title: routine?.title ?? '',
  prompt: routine?.prompt ?? '',
  when: whenOf(routine?.schedule),
  quiet: routine?.quiet ?? true,
  widget: routine?.widget ?? '',
  internet: routine?.internet ?? '',
  onEvent: routine?.onEvent ?? false,
  maxEventRuns: String(routine?.maxEventRuns ?? EVENT_RUNS_DEFAULT),
  arranges: routine?.arranges ?? false,
  tidies: routine?.tidies ?? false,
});

/** The routine as the hub takes it, or the sentence about what is missing. */
function inputOf({ title, prompt, when, quiet, widget, internet, onEvent, maxEventRuns, arranges, tidies }: Draft, before: Routine | null): RoutineInput | string {
  const schedule = scheduleOf(when);
  if (typeof schedule === 'string') return schedule;
  if (!title.trim()) return t('Give it a title.');
  if (!prompt.trim()) return t('Write what the assistant should do.');
  const max = Number(maxEventRuns);
  if (widget && onEvent && (!Number.isInteger(max) || max < 1 || max > EVENT_RUNS_MAX)) return t('Let its tile start it 1 to {max} times a day.', { max: EVENT_RUNS_MAX });
  return {
    title: title.trim(),
    prompt: prompt.trim(),
    schedule,
    quiet,
    widget: widget || null,
    internet: internet || null,
    // A question a builder asked stays open unless it is answered here by switching it on.
    onEvent: Boolean(widget) && onEvent,
    ...(widget && onEvent ? { maxEventRuns: max } : {}),
    ...(arranges !== (before?.arranges ?? false) ? { arranges } : {}),
    ...((!widget && tidies) !== (before?.tidies ?? false) ? { tidies: !widget && tidies } : {}),
  };
}

export function RoutineForm({ routine, widgets, taken, routineLevel, levelNote, onSave, onCancel }: RoutineFormProps) {
  const [draft, setDraft] = useState(() => draftOf(routine));
  const change = (part: Partial<Draft>) => setDraft((was) => ({ ...was, ...part }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => titleRef.current?.focus(), []);
  const formId = useId();
  const typed = JSON.stringify(draft);
  const [untouched] = useState(typed);
  useUnsaved(!busy && typed !== untouched);

  const submit = async () => {
    const input = inputOf(draft, routine);
    if (typeof input === 'string') return setError(input);
    setBusy(true);
    setError(null);
    try {
      await onSave(input);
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
        <input ref={titleRef} className="input" name="title" maxLength={TITLE_MAX} placeholder={t('Morning')} value={draft.title} onChange={(e) => change({ title: e.target.value })} />
      </label>
      <RoutineWhen when={draft.when} onChange={(part) => setDraft((was) => ({ ...was, when: { ...was.when, ...part } }))} />
      <PromptField prompt={draft.prompt} onChange={(prompt) => change({ prompt })} />
      <OfTile routine={routine} widgets={widgets} taken={taken} draft={draft} onChange={change} />
      <InternetField internet={draft.internet} routineLevel={routineLevel} levelNote={levelNote} onChange={(internet) => change({ internet })} />

      <SwitchRow label={t('Only tell me when there is something to say')} hint={t('An answer of “NOTHING” leaves no message.')} checked={draft.quiet} onChange={(quiet) => change({ quiet })} />
      <SwitchRow
        label={t('Arranges your board')}
        hint={t('Its runs also put your tiles in the order of what matters today. One routine arranges your board: switched on here, it no longer does in another.')}
        checked={draft.arranges}
        onChange={(arranges) => change({ arranges })}
      />
      {!draft.widget && (
        <SwitchRow
          label={t('Goes through the notes')}
          hint={t('Its runs look through what your assistant noted and change none of it: what disagrees, is over or stands there twice then waits for you under “To check”. One routine does this: switched on here, it no longer does in another.')}
          checked={draft.tidies}
          onChange={(tidies) => change({ tidies })}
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

function PromptField({ prompt, onChange }: { prompt: string; onChange: (prompt: string) => void }) {
  return (
    <Field label={t('What the assistant does')} hint={t('The assistant reads your data and may change it and what is in Today; it never changes your tiles.')}>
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
            onChange={(e) => onChange(e.target.value)}
          />
          {prompt.length > PROMPT_MAX - 500 && <span className="field-hint">{t('{n} character left|{n} characters left', { n: PROMPT_MAX - prompt.length })}</span>}
        </>
      )}
    </Field>
  );
}

type OfTileProps = Pick<RoutineFormProps, 'routine' | 'widgets' | 'taken'> & { draft: Draft; onChange: (part: Partial<Draft>) => void };

/** The tile it keeps current, and whether that one may start it. */
function OfTile({ routine, widgets, taken, draft: { widget, onEvent, maxEventRuns }, onChange }: OfTileProps) {
  return (
    <>
      <Field label={t('Keeps a tile current')} hint={t('Its tile then says it is kept current by this routine, and refreshing the tile runs it.')}>
        {(id) => (
          <select id={id} className="input" value={widget} onChange={(e) => onChange({ widget: e.target.value })}>
            <option value="">{t('No tile of its own')}</option>
            {widgets.map((w) => {
              const others = taken.has(w.name) && taken.get(w.name) !== routine?.id;
              return (
                <option key={w.name} value={w.name} disabled={others}>
                  {others ? t('{title} (has a routine)', { title: w.title }) : w.title}
                </option>
              );
            })}
          </select>
        )}
      </Field>
      {widget && (
        <SwitchRow
          label={t('Also runs when its tile asks')}
          hint={t('Its refresh script or a job may start it when it notices something, at least {gap} minutes apart.', { gap: EVENT_GAP_MINUTES })}
          checked={onEvent}
          onChange={(on) => onChange({ onEvent: on })}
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
              onChange={(e) => onChange({ maxEventRuns: e.target.value })}
            />
          )}
        </Field>
      )}
    </>
  );
}

type InternetFieldProps = Pick<RoutineFormProps, 'routineLevel' | 'levelNote'> & { internet: InternetLevel | ''; onChange: (level: InternetLevel | '') => void };

function InternetField({ internet, routineLevel, levelNote, onChange }: InternetFieldProps) {
  const level = internet || routineLevel;
  const note = level && levelNote(level);
  return (
    <Field label={t('Internet for this routine')} hint={t('Your level for routines is in {place}.', { place: settingsPlace('agent') })}>
      {(id) => (
        <>
          <select id={id} className="input" value={internet} onChange={(e) => onChange(e.target.value as InternetLevel | '')}>
            <option value="">{routineLevel ? t('Your level for routines ({level})', { level: inlineLevelName(routineLevel) }) : t('Your level for routines')}</option>
            {INTERNET_LEVELS.map((each) => (
              <option key={each} value={each}>
                {levelName(each)}
              </option>
            ))}
          </select>
          {note && <span className="field-hint">{note}</span>}
        </>
      )}
    </Field>
  );
}
