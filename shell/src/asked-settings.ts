// What an agent asked its person for in the settings, worked out without the page: which changes the
// person's press makes, and which of their tiles a key is for. The cards are in
// components/SettingsCards.tsx. An agent's own words are in none of it: a change is one of the names below
// with a value the hub checked, and a key shows only where a tile of the person's own names it.

import type { Models, RunSetting } from './server/index.ts';
import type { AgentName, AskedChange, BoardResponse, Language, RunKind, WidgetManifest } from './shared/index.ts';

type Channel = 'telegram' | 'mail' | 'device';

/** One request of the person's page, as the settings themselves send it. */
export type AskedStep =
  | { set: 'timezone'; to: string }
  | { set: 'model'; agent: AgentName; kind: RunKind; to: RunSetting }
  | { set: 'sleep'; to: boolean }
  | { set: 'channel'; channel: Channel; to: Record<string, boolean> }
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
      const [channel, part] = name.split('.') as [Channel, string];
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

/** The names of the keys that a tile's scripts get. */
function keysOf({ refresh, connect, jobs }: WidgetManifest): string[] {
  return [refresh, connect, ...Object.values(jobs ?? {})].flatMap((script) => script?.secrets ?? []);
}

/** Where the scripts run that a key is for, and the tiles they belong to. */
export interface KeyPlace {
  /** The person's connector of that name; null for where their AI runs. */
  connector: string | null;
  tiles: string[];
}

/** For each place with a tile of the person's that names this key: usually one, and none for a key no tile names. */
export function keyPlaces(widgets: BoardResponse['widgets'], key: string): KeyPlace[] {
  const places: KeyPlace[] = [];
  for (const [name, { manifest }] of Object.entries(widgets)) {
    if (!keysOf(manifest).includes(key)) continue;
    const connector = manifest.runsAt?.connector ?? null;
    const place = places.find((one) => one.connector === connector);
    if (place) place.tiles.push(name);
    else places.push({ connector, tiles: [name] });
  }
  return places;
}
