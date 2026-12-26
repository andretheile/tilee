// One setting of a project: its label, its field, the package's help under it, the line about its last change, a refusal. A
// `time_zone` and a `language` are the account's: a line with the account's value and the way to where it is changed, never
// a field. Under a switch for health data stands the platform's sentence about it.

import { useId, type ReactNode } from 'react';
import { navigate, SETTINGS_ENTRY } from '../hooks.ts';
import { LANGUAGE_NAMES, t } from '../i18n/index.ts';
import type { ProjectSetting } from '../server/index.ts';
import { settingsOfPath, settingsPath, settingsPlace, type ShownEntry } from '../settings-place.ts';
import type { Language } from '../shared/index.ts';
import { changeLine, packageWords, settingName } from './setting-words.ts';

/** Opens the settings at an entry: in place where the window is open, else as the window. */
function openSettingsAt(entry: ShownEntry): void {
  if (settingsOfPath(window.location.pathname) !== null) navigate(settingsPath(entry), { replace: true, state: window.history.state, scroll: false });
  else navigate(settingsPath(entry), { state: { [SETTINGS_ENTRY]: true }, scroll: false });
}

/** The account's value, and where it is changed. */
function AccountLine({ type, value }: ProjectSetting) {
  const zone = type === 'time_zone';
  const entry: ShownEntry = zone ? 'timezone' : 'language';
  return (
    <p className="project-setting-account" data-testid="project-setting-account">
      <span>{t('Your account’s: {value}', { value: zone ? value.replace(/_/g, ' ') : (LANGUAGE_NAMES[value as Language] ?? value) })}</span>{' '}
      <a
        href={settingsPath(entry)}
        onClick={(event) => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openSettingsAt(entry);
        }}
      >
        {t('Change it in {place}', { place: settingsPlace(entry) })}
      </a>
    </p>
  );
}

interface RowProps {
  setting: ProjectSetting;
  value: string;
  problem: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}

interface FieldProps extends RowProps {
  id: string;
  label: string;
  /** The ids of the lines below it that say more. */
  described: string | undefined;
  /** Those lines. */
  children: ReactNode;
}

export function SettingRow(props: RowProps) {
  const { setting, problem } = props;
  const id = useId();
  const label = settingName(setting);
  const help = packageWords(setting.help);
  const line = setting.from === 'account' ? null : changeLine(setting);
  const described = [help && `${id}-help`, line && `${id}-line`, problem && `${id}-problem`].filter(Boolean).join(' ') || undefined;
  const below = (
    <>
      {help && (
        <span className="field-hint project-setting-help" id={`${id}-help`}>
          <q>{help}</q>
        </span>
      )}
      {line && (
        <span className="field-hint project-setting-change" id={`${id}-line`} data-from={setting.from ?? 'none'}>
          {line}
        </span>
      )}
      {problem && (
        <span className="form-error project-setting-problem" id={`${id}-problem`} role="alert">
          {problem}
        </span>
      )}
    </>
  );
  const field = { ...props, id, label, described, children: below };
  if (setting.type === 'switch') return <SwitchField {...field} />;
  if (setting.type === 'choices') return <ChoicesField {...field} />;
  if (setting.type !== 'time_zone' && setting.type !== 'language') return <PlainField {...field} />;
  return (
    <div className="project-setting" {...marks(setting)}>
      <span className="field-label">{label}</span>
      <AccountLine {...setting} />
      {below}
    </div>
  );
}

const marks = ({ env, type }: ProjectSetting) => ({ 'data-setting': env, 'data-type': type });

function SwitchField({ setting, label, value, disabled, described, onChange, children }: FieldProps) {
  return (
    <div className="project-setting" {...marks(setting)}>
      <label className="page-switch">
        <span className="switch">
          <input type="checkbox" role="switch" checked={value === 'true'} disabled={disabled} aria-describedby={described} onChange={(event) => onChange(event.target.checked ? 'true' : 'false')} />
          <span aria-hidden="true" />
        </span>
        <span className="page-switch-text">
          <span className="page-switch-name">{label}</span>
        </span>
      </label>
      {children}
      {isConsent(setting) && <span className="field-hint project-setting-consent-note">{t('This lets the project fetch and keep health data, a special kind of personal data. Your assistant can read what it keeps, so it reaches your model’s provider.')}</span>}
    </div>
  );
}

/** A switch for health data, a special kind of personal data: only the person turns it on. */
export const isConsent = (setting: ProjectSetting): boolean => setting.type === 'switch' && setting.consent === 'health';

function ChoicesField({ setting, label, value, disabled, described, onChange, children }: FieldProps) {
  const choices = setting.type === 'choices' ? setting.choices : [];
  const picked = new Set(value === '' ? [] : value.split(','));
  const pick = (choice: string, on: boolean) => onChange(choices.filter((each) => (each.value === choice ? on : picked.has(each.value))).map((each) => each.value).join(','));
  return (
    <fieldset className="project-setting project-setting-choices" {...marks(setting)} disabled={disabled} aria-describedby={described}>
      <legend className="field-label">{label}</legend>
      <div className="project-setting-boxes">
        {choices.map((choice) => (
          <label key={choice.value} className="project-setting-box">
            <input type="checkbox" checked={picked.has(choice.value)} onChange={(event) => pick(choice.value, event.target.checked)} />
            <span>{packageWords(choice.label) ?? choice.value}</span>
          </label>
        ))}
      </div>
      {children}
    </fieldset>
  );
}

/** One choice of several, a number or a text. */
function PlainField({ setting, id, label, value, problem, disabled, described, onChange, children }: FieldProps) {
  const common = { id, className: 'input', value, disabled, 'aria-describedby': described, 'aria-invalid': problem ? true : undefined };
  const number = setting.type === 'number' ? { type: 'number', inputMode: 'numeric' as const, min: setting.min, max: setting.max, step: 1 } : { type: 'text' };
  return (
    <div className="project-setting field" {...marks(setting)}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {setting.type === 'choice' ? (
        <select {...common} onChange={(event) => onChange(event.target.value)}>
          {(!setting.required || value === '') && <option value="">{setting.required ? t('Choose…') : t('Not set')}</option>}
          {setting.choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {packageWords(choice.label) ?? choice.value}
            </option>
          ))}
        </select>
      ) : (
        <input {...common} {...number} required={setting.required} autoComplete="off" spellCheck={false} onChange={(event) => onChange(event.target.value)} />
      )}
      {children}
    </div>
  );
}
