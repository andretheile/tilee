// The form in which the person writes a script of their own, and changes it.

import { useId, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { SpinnerIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { secretNameText } from '../i18n/errors.ts';
import { t } from '../i18n/index.ts';
import type { OwnScript, ScriptLanguage } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';
import { SCRIPT_CODE_MAX, SCRIPT_LANGUAGES, SCRIPT_TIMES, SCRIPT_TITLE_MAX } from '../shared/index.ts';
import { useWaking } from '../workspace/index.ts';

const languageName = (language: ScriptLanguage): string => ({ python: 'Python', javascript: 'JavaScript', shell: t('Shell (bash)') })[language]; // i18n-ignore

/** What an empty field of the script shows, one for each language. */
const EXAMPLES: Record<ScriptLanguage, string> = {
  // i18n-ignore
  python: 'import shutil\n\nfree = shutil.disk_usage("/").free\nprint(f"{free / 1e9:.1f} GB free")',
  // i18n-ignore
  javascript: 'const res = await fetch("https://example.org");\nconsole.log(res.ok ? "It is up." : `It answers ${res.status}.`);',
  // i18n-ignore
  shell: 'date\nuptime',
};

/** "1h" as words. */
function everyText(every: string): string {
  const [, count = '', unit] = /^(\d+)([mhd])$/.exec(every) ?? [];
  if (unit === 'm') return t('Every {minutes} minutes', { minutes: count });
  if (unit === 'h') return count === '1' ? t('Every hour') : t('Every {hours} hours', { hours: count });
  return count === '1' ? t('Every day') : t('Every {days} days', { days: count });
}

/** The names in what the person typed, each once. */
const namesIn = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];

interface FormProps {
  script: OwnScript;
  /** It is a new one. */
  adds: boolean;
  /** Something was typed. */
  onWritten: () => void;
  onSave: (script: OwnScript) => Promise<void>;
}

export function ScriptForm({ script, adds, onWritten, onSave }: FormProps) {
  const [draft, setDraft] = useState(script);
  const [secrets, setSecrets] = useState(script.secrets.join(' '));
  const [secretFault, setSecretFault] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const waking = useWaking();
  const hintId = useId();
  const set = (change: Partial<OwnScript>) => {
    setDraft((now) => ({ ...now, ...change }));
    onWritten();
  };
  const submit = () => {
    const names = namesIn(secrets);
    const wrong = names.find((name) => secretNameText(name) !== null);
    setSecretFault(wrong ?? null);
    if (wrong === undefined) void run(() => onSave({ ...draft, secrets: names }));
  };
  return (
    <form
      className="script-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="field">
        <span className="field-label">{t('Title')}</span>
        <input className="input" name="title" required maxLength={SCRIPT_TITLE_MAX} value={draft.title} autoFocus={adds} onChange={(event) => set({ title: event.target.value })} />
      </label>
      <Choices draft={draft} kept={script.every} onChange={set} />
      <label className="field">
        <span className="field-label">{t('Script')}</span>
        <textarea
          className="input script-code"
          name="code"
          dir="ltr"
          rows={12}
          required
          maxLength={SCRIPT_CODE_MAX}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          placeholder={EXAMPLES[draft.language]}
          value={draft.code}
          onChange={(event) => set({ code: event.target.value })}
        />
        <span className="field-hint">{t('One run takes a minute at most. The tile shows the end of what it prints.')}</span>
      </label>
      <label className="share-option routine-quiet-option">
        <input type="checkbox" name="whileAsleep" checked={draft.whileAsleep} onChange={(event) => set({ whileAsleep: event.target.checked })} />
        <span className="share-option-text">
          <span className="share-option-name">{t('Also while nobody looks at the board')}</span>
          <span className="share-option-meta">{t('Otherwise it rests while your AI sleeps, and runs when you open the board. A sleeping AI wakes for it only as often as this server allows.')}</span>
        </span>
      </label>
      <label className="field">
        <span className="field-label">{t('Keys it gets')}</span>
        <input
          className="input script-secrets"
          name="secrets"
          dir="ltr"
          spellCheck={false}
          autoCapitalize="characters"
          autoComplete="off"
          placeholder="WEATHER_API_KEY" // i18n-ignore
          value={secrets}
          aria-describedby={hintId}
          aria-invalid={secretFault !== null}
          onChange={(event) => {
            setSecrets(event.target.value);
            setSecretFault(null);
            onWritten();
          }}
        />
        <span className="field-hint" id={hintId}>
          {t('Only their names, with a space between them. The script reads each from its environment; you enter the values in {place}.', { place: settingsPlace('secrets') })}
        </span>
      </label>
      {(secretFault ?? error) && (
        <p className="form-error" role="alert">
          {secretFault === null ? error : `${secretFault}: ${secretNameText(secretFault)}`}
        </p>
      )}
      <div className="dialog-foot">
        <button type="submit" className="button button-primary" disabled={busy !== null}>
          {busy !== null && <SpinnerIcon size={12} />} {busy !== null && waking ? waitingWord() : adds ? t('Add to my board') : t('Save')}
        </button>
      </div>
    </form>
  );
}

/** What it is written in, and how often it runs. `kept`: how often it did when the form opened, which stays a choice. */
function Choices({ draft, kept, onChange }: { draft: OwnScript; kept: string; onChange: (change: Partial<OwnScript>) => void }) {
  const times: readonly string[] = (SCRIPT_TIMES as readonly string[]).includes(kept) ? SCRIPT_TIMES : [kept, ...SCRIPT_TIMES];
  return (
    <div className="script-choices">
      <label className="field">
        <span className="field-label">{t('Written in')}</span>
        <select className="input" name="language" value={draft.language} onChange={(event) => onChange({ language: event.target.value as ScriptLanguage })}>
          {SCRIPT_LANGUAGES.map((language) => (
            <option key={language} value={language}>
              {languageName(language)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t('Runs')}</span>
        <select className="input" name="every" value={draft.every} onChange={(event) => onChange({ every: event.target.value })}>
          {times.map((every) => (
            <option key={every} value={every}>
              {everyText(every)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
