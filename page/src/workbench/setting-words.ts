// How a project's settings read. What the package brings (a setting's label, its help, a choice's label) is a stranger's
// words: shown as text only, in the page's language where the package gives it and else in English.

import { formatDate, language, t } from '../i18n/index.ts';
import { checkValue, settingRequired } from '../rules/project-settings.ts';
import type { DeclaredSetting, ProjectSetting, ProjectSettings, SettingWords } from '../server/index.ts';

/** The package's words in the page's language, else in English. */
export const packageWords = (text: SettingWords | undefined): string | null => text?.[language()] ?? text?.en ?? null;

export const settingName = ({ label, env }: Pick<DeclaredSetting, 'label' | 'env'>): string => packageWords(label) ?? env;

/** A value that does not fit its setting, in the page's words; null where the rules find no fault. */
export function problemOf(setting: DeclaredSetting, value: string): string | null {
  if (!('problem' in checkValue(setting, value))) return null;
  if (value === '' && settingRequired(setting)) return setting.type === 'choices' ? t('Choose at least one.') : t('Enter something here.');
  switch (setting.type) {
    case 'text': {
      const most = setting.max_length;
      return [...value].length > most ? t('At most {n} characters.', { n: String(most) }) : t('One line of plain text only.');
    }
    case 'number': {
      if (!/^-?(?:0|[1-9][0-9]{0,8})$/.test(value.trim())) return t('A whole number, such as 10.');
      const n = Number(value);
      if (setting.min !== undefined && n < setting.min) return t('At least {n}.', { n: String(setting.min) });
      if (setting.max !== undefined && n > setting.max) return t('At most {n}.', { n: String(setting.max) });
      return t('A whole number, such as 10.');
    }
    default:
      return t('This value doesn’t work here.');
  }
}

/** The line about a setting's last change, or where its value comes from. */
export function changeLine({ from, change }: ProjectSetting): string | null {
  if (from === null) return t('Not set yet. The project’s programs won’t start before that.');
  if (!change) return null;
  const date = formatDate(change.at, { day: 'numeric', month: 'short' });
  switch (change.how) {
    case 'person':
      return t('Set by you, {date}.', { date });
    case 'proposal:assistant':
      return t('Suggested by the assistant, set by you, {date}.', { date });
    case 'proposal:builder':
      return t('Suggested by the builder, set by you, {date}.', { date });
    case 'reset':
      return change.package ? t('Back to the default because {package} changed this setting.', { package: change.package }) : t('Back to the default because an update changed it.');
  }
}

/** Of a proposed value, at most this many characters under an answer in the chat; the whole on the card in the settings. */
const SHOWN_MAX = 60;

/** A value as a proposal shows it: a choice by the package's words for it, a switch as on or off, anything else as the text it is. */
export function proposedValue(setting: DeclaredSetting, value: string, cut: boolean): string {
  if (value === '') return t('not set');
  let text = value;
  if (setting.type === 'switch') text = value === 'true' ? t('on') : t('off');
  else if (setting.type === 'choice' || setting.type === 'choices') {
    const named = (each: string) => packageWords(setting.choices.find((choice) => choice.value === each)?.label) ?? each;
    text = setting.type === 'choice' ? named(value) : value.split(',').map(named).join(', ');
  }
  const points = [...text];
  return cut && points.length > SHOWN_MAX ? `${points.slice(0, SHOWN_MAX - 1).join('')}…` : text;
}

/** The sentence of a state in which there is nothing to set. */
export function nothingToSet({ state, problem, settings }: ProjectSettings): string | null {
  switch (state) {
    case 'not_read':
      return t('You’ll see the settings once the project is installed.');
    case 'none':
      return t('No settings.');
    case 'repository':
      return t('Only projects made of packages have settings here.');
    case 'refused':
      return problem ? t('The package’s settings can’t be read: {why}', { why: problem }) : t('The package’s settings can’t be read.');
    case 'declared':
      return settings.length === 0 ? t('No settings.') : null;
  }
}
