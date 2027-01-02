// What the page does for an agent that asked its person for something in the settings (chat/asked-settings.ts,
// workbench/asked-keys.ts and their cards): exactly the requests the settings themselves would send, a key's field only
// where a tile names it, and the pages by the same names as the hub's.

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stepsOf } from '../src/chat/asked-settings.ts';
import { parseMarkdown } from '../src/parts/markdown.ts';
import { settingsOfPath, settingsPath } from '../src/words/settings-place.ts';
import type { AgentName, AskedChange, Models, BoardResponse } from '../src/server/index.ts';
import { keyPlaces } from '../src/workbench/asked-keys.ts';

const change = (name: AskedChange['name'], value: string, agent?: AgentName): AskedChange => ({ name, value, now: null, ...(agent && { agent }) });
const own = { model: null, effort: null };
const MODELS = { claude: { builder: own, assistant: { model: 'opus', effort: 'low' }, routine: own } } as Models['settings'];

describe('a yes to changes of the settings', () => {
  it('sets what was shown, and the language last', () => {
    expect(stepsOf([change('language', 'de'), change('timezone', 'Europe/Vienna'), change('sleep', 'off')], null)).toEqual([
      { set: 'timezone', to: 'Europe/Vienna' },
      { set: 'sleep', to: false },
      { set: 'language', to: 'de' },
    ]);
  });

  it('leaves a thinking level as it is when only the model changes, and sends both together when both do', () => {
    expect(stepsOf([change('model.assistant', 'sonnet', 'claude')], MODELS)).toEqual([{ set: 'model', agent: 'claude', kind: 'assistant', to: { model: 'sonnet', effort: 'low' } }]);
    expect(stepsOf([change('model.assistant', 'default', 'claude'), change('model.routine', 'haiku', 'claude'), change('thinking.assistant', 'high', 'claude')], MODELS)).toEqual([
      { set: 'model', agent: 'claude', kind: 'assistant', to: { model: null, effort: 'high' } },
      { set: 'model', agent: 'claude', kind: 'routine', to: { model: 'haiku', effort: null } },
    ]);
    // What the page knew of the settings is not changed by it.
    expect(MODELS.claude.assistant).toEqual({ model: 'opus', effort: 'low' });
  });

  it('switches what belongs to one way in one request: mail for the assistant needs mail', () => {
    expect(stepsOf([change('mail.on', 'on'), change('mail.assistant', 'on'), change('device.waits', 'off')], null)).toEqual([
      { set: 'channel', channel: 'mail', to: { on: true, assistant: true } },
      { set: 'channel', channel: 'device', to: { waits: false } },
    ]);
  });
});

describe('the field of a key', () => {
  const tile = (manifest: object) => ({ manifest });
  const widgets = {
    weather: tile({ refresh: { command: './refresh.mjs', every: '1h', secrets: ['WEATHER_API_KEY'] } }),
    rain: tile({ jobs: { load: { command: './load.mjs', title: 'Load', limit: '5m', secrets: ['WEATHER_API_KEY'] } } }),
    strava: tile({ connect: { command: './connect.mjs', title: 'Connect', secrets: ['STRAVA_SECRET'] } }),
    meter: tile({ refresh: { command: './refresh.mjs', every: '1h', secrets: ['WEATHER_API_KEY', 'METER_PASSWORD'] }, runsAt: { connector: 'home', reaches: [] } }),
    plain: tile({}),
  } as unknown as BoardResponse['widgets'];

  it('is there for each place that has a tile naming the key', () => {
    expect(keyPlaces(widgets, 'WEATHER_API_KEY')).toEqual([
      { connector: null, tiles: ['weather', 'rain'] },
      { connector: 'home', tiles: ['meter'] },
    ]);
    expect(keyPlaces(widgets, 'STRAVA_SECRET')).toEqual([{ connector: null, tiles: ['strava'] }]);
  });

  it('is not there for a key that no tile names, whatever an agent asks for', () => {
    expect(keyPlaces(widgets, 'BANK_PASSWORD')).toEqual([]);
  });

  it('cannot be made by an answer: a form in it stays text', () => {
    const written = '<form><input type="password" placeholder="Paste the value"><button>Set</button></form>';
    expect(parseMarkdown(written)).toEqual([{ kind: 'paragraph', children: [{ kind: 'text', text: written }] }]);
  });
});

describe('the pages of the settings', () => {
  const vector = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/settings-pages.json', import.meta.url), 'utf8')) as { pages: string[]; neverNamed: string[] };

  it('have the names an agent knows them by', () => {
    const all = [...vector.pages, ...vector.neverNamed];
    for (const page of all) {
      const at = settingsOfPath(`/settings/${page}`)?.at ?? null;
      expect(at, page).not.toBeNull();
      // The lists are a page of their own, and the name in tiles stands on it: their addresses here lead there.
      expect(settingsPath(at!)).toBe(at === 'lists' ? '/lists' : at === 'people' ? '/lists#your-name-in-tiles' : `/settings/${page}`);
    }
    // And there is none that neither list has: a new page is to be named there, or left out on purpose.
    const source = fs.readFileSync(new URL('../src/words/settings-place.ts', import.meta.url), 'utf8');
    const slugs = [.../const SLUGS[^{]*\{([^}]*)\}/.exec(source)![1]!.matchAll(/: '([a-z-]+)'/g)].map((m) => m[1]!);
    expect(slugs.toSorted()).toEqual(all.toSorted());
  });
});
