// What the settings are called that an AI may ask its person for.

import { t } from '../i18n/index.ts';
import type { AskedSetting } from '../server/index.ts';
import { entryName } from '../words/settings-place.ts';
import type { RunKind } from '../shared/index.ts';

const MODEL_OF: Record<RunKind, () => string> = {
  builder: () => t('Model of the builder'),
  assistant: () => t('Model of the assistant'),
  routine: () => t('Model for routines'),
};
const THINKING_OF: Record<RunKind, () => string> = {
  builder: () => t('Thinking level of the builder'),
  assistant: () => t('Thinking level of the assistant'),
  routine: () => t('Thinking level for routines'),
};

const LABELS: Record<AskedSetting, () => string> = {
  language: () => entryName('language'),
  timezone: () => entryName('timezone'),
  'model.builder': MODEL_OF.builder,
  'model.assistant': MODEL_OF.assistant,
  'model.routine': MODEL_OF.routine,
  'thinking.builder': THINKING_OF.builder,
  'thinking.assistant': THINKING_OF.assistant,
  'thinking.routine': THINKING_OF.routine,
  sleep: () => t('Let your AI sleep'),
  'telegram.assistant': () => t('Telegram when the assistant wants to tell you something'),
  'telegram.asks': () => t('Telegram for questions from people you share tiles with'),
  'mail.on': () => t('Mail from your board'),
  'mail.assistant': () => t('Mail when the assistant wants to tell you something'),
  'device.assistant': () => t('A notification when the assistant wants to tell you something'),
  'device.waits': () => t('A notification when there’s something for you to do'),
  'device.asks': () => t('A notification for questions from people you share tiles with'),
};

/** What a setting is called; its name as it came for one this build of the page does not know. */
export function askedLabel(name: string): string {
  return LABELS[name as AskedSetting]?.() ?? name;
}
