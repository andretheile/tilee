// What a run may ask of the library through the runner's socket: a builder run reads it, checks a
// prepared copy and offers cards; it never offers, takes, withdraws or looks at a prepared copy,
// which are a person's actions on the page, and never uses the runner's own upload. An assistant's
// run and a routine's (an assistant run too) ask nothing of it at all. The list is the hub's
// (rules/run-paths.ts).

import { describe, expect, it } from 'vitest';
import { runTokenMay } from '@tilee/rules/run-paths';

const READING = [['GET', '/api/library'], ['HEAD', '/api/library'], ['GET', '/api/library/le_abcdefghijkl'], ['GET', '/api/library/st_weather']] as const;
const BUILDERS = [...READING, ['POST', '/api/library/check'], ['POST', '/api/workspace/runs/run_1/offers'], ['POST', '/api/widgets/search']] as const;
const PERSONS = [
  ['POST', '/api/library'],
  ['DELETE', '/api/library/le_abcdefghijkl'],
  ['POST', '/api/library/le_abcdefghijkl/take'],
  ['GET', '/api/library/prepared/clock'],
  ['GET', '/api/gallery/ideas'],
  ['PUT', '/api/library/le_abcdefghijkl'],
  ['GET', '/api/library/check/x'],
  ['GET', '/api/workspace/offers'],
  ['PUT', '/api/workspace/offers/clock'],
  ['DELETE', '/api/workspace/offers/clock'],
  ['GET', '/api/workspace/runs/run_1/offers'],
  ['POST', '/api/workspace/runs/run_1/offers/x'],
] as const;

describe('the library through the runner\'s socket', () => {
  it('a builder run may read it, check a prepared copy and offer cards', () => {
    for (const [method, path] of BUILDERS) expect(runTokenMay('builder', method, path), `${method} ${path}`).toBe(true);
  });

  it('a builder run may do nothing a person does on the page, nor the runner\'s own upload', () => {
    for (const [method, path] of PERSONS) expect(runTokenMay('builder', method, path), `${method} ${path}`).toBe(false);
  });

  it('an assistant\'s and a routine\'s run may ask nothing of the library', () => {
    for (const [method, path] of [...BUILDERS, ...PERSONS]) expect(runTokenMay('assistant', method, path), `${method} ${path}`).toBe(false);
  });
});
