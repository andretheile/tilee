// What every part of the page may know: how a board looks, what the hub's rules say (rules/), and a few names.

export * from './theme-file.ts';
export * from './theme.ts';
export * from './looks.ts';
export * from './looks/tones.ts';
export * from './names.ts';
export * from './setup.ts';
export * from './refresh-trouble.ts';
export * from './repositories.ts';
export * from '../rules/agent-words.ts';
export * from '../rules/ask.ts';
export * from '../rules/board-rules.ts';
export * from '../rules/conversations.ts';
export * from '../rules/job-ask.ts';
export * from '../rules/manifest-words.ts';
export * from '../rules/model-names.ts';
export * from '../rules/now-lines.ts';
export * from '../rules/operator-texts.ts';
export * from '../rules/routines.ts';
export * from '../rules/said.ts';
export * from '../rules/secret-names.ts';
export * from '../rules/tile-kinds.ts';
export * from '../rules/tile-script.ts';
export { isReservedHandle, parsePersonAddress, personAddress, PERSON_ADDRESS_MAX } from '../rules/addresses.ts';
export { FIT_LIST_MAX, FIT_WEEK, type FitCannot } from '../rules/fits.ts';
export { intakeTakes } from '../rules/intake.ts';
export { itemChangeOf, type ItemChange } from '../rules/item-change.ts';
export { checkValue, settingRequired, type DeclaredSetting, type SettingWords } from '../rules/project-settings.ts';
