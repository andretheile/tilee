// What the page decides while a person types or picks a file, and the server decides again: both are held to the
// same cases (docs/test-vectors; in the server, crates/rules).

import fs from 'node:fs';
import { expect, it } from 'vitest';
import { intakeTakes } from '../src/rules/intake.ts';
import { checkAnswer, type JobAsk } from '../src/rules/job-ask.ts';
import { checkValue, type DeclaredSetting } from '../src/rules/project-settings.ts';

const cases = <T,>(name: string): T => JSON.parse(fs.readFileSync(new URL(`../../docs/test-vectors/${name}.json`, import.meta.url), 'utf8')) as T;

it('a tile\'s reader takes a file by the end of its name', () => {
  const { files, names } = cases<{ files: string[]; names: [string, boolean][] }>('intake');
  for (const [name, takes] of names) expect(intakeTakes({ files }, name), JSON.stringify(name)).toBe(takes);
});

it('a job\'s question takes one of its choices, or a day in its span', () => {
  const { today, answers } = cases<{ today: string; answers: { ask: JobAsk | null; input?: unknown; slack: number; refusal: string | null }[] }>('job-ask');
  for (const { ask, input, slack, refusal } of answers) expect(checkAnswer(ask ?? undefined, input, today, slack), `${ask?.label}: ${JSON.stringify(input)}`).toBe(refusal);
});

it('a project\'s setting takes a value of its kind', () => {
  const { settings, values } = cases<{ settings: Record<string, DeclaredSetting>; values: { setting: string; given: unknown; value?: string; problem?: string }[] }>('project-settings');
  for (const { setting, given, ...answer } of values) expect(checkValue(settings[setting]!, given), `${setting}: ${JSON.stringify(given)}`).toEqual(answer);
});
