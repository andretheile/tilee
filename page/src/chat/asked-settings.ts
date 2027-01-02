// What an AI asked its person for in the settings, worked out without the page: which changes the person's press makes. The
// card is in AskedSettings.tsx. An AI's own words are in none of it: a change is one of the names below with a value that
// the hub checked.

import type { Language } from '../i18n/index.ts';
import type { AgentName, AskedChange, ChannelName, Models, RunSetting } from '../server/index.ts';
import type { RunKind } from '../shared/index.ts';

/** One request of the person's page, as the settings themselves send it. */
export type AskedStep =
  | { set: 'timezone'; to: string }
  | { set: 'model'; agent: AgentName; kind: RunKind; to: RunSetting }
  | { set: 'sleep'; to: boolean }
  | { set: 'channel'; channel: ChannelName; to: Record<string, boolean> }
  | { set: 'language'; to: Language };

/** Whether a change is of an AI's model or of how much it thinks. */
export function ofAgent({ name }: AskedChange): boolean {
  return name.startsWith('model.') || name.startsWith('thinking.');
}

/**
 * The requests that make these changes. What is stored together goes together: a model with its thinking
 * level, as the other one stands in `models` now, and the switches of one way to the person. The language
 * comes last, since it changes the page.
 */
export function stepsOf(changes: readonly AskedChange[], models: Models['settings'] | null): AskedStep[] {
  const steps: AskedStep[] = [];
  let language: AskedStep | null = null;
  for (const change of changes) {
    const { name, value, agent } = change;
    if (name === 'language') language = { set: 'language', to: value as Language };
    else if (name === 'timezone') steps.push({ set: 'timezone', to: value });
    else if (name === 'sleep') steps.push({ set: 'sleep', to: value === 'on' });
    else if (ofAgent(change)) {
      const [part, kind] = name.split('.') as ['model' | 'thinking', RunKind];
      if (!agent) continue;
      let step = steps.find((one) => one.set === 'model' && one.agent === agent && one.kind === kind);
      if (step?.set !== 'model') {
        step = { set: 'model', agent, kind, to: { ...(models?.[agent][kind] ?? { model: null, effort: null }) } };
        steps.push(step);
      }
      step.to[part === 'model' ? 'model' : 'effort'] = value === 'default' ? null : value;
    } else {
      const [channel, part] = name.split('.') as [ChannelName, string];
      let step = steps.find((one) => one.set === 'channel' && one.channel === channel);
      if (step?.set !== 'channel') {
        step = { set: 'channel', channel, to: {} };
        steps.push(step);
      }
      step.to[part] = value === 'on';
    }
  }
  return language ? [...steps, language] : steps;
}
