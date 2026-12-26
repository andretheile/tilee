// The weather starter's line in Today: the next rain of today from the forecast it fetches, said by
// its refresh script (bin/board now say), in the account's language, and nothing when no rain is likely.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keep, rainLine, toWidgetData } from '../starters/weather/refresh.mjs';
import { nowLinesOf } from '../../shell/src/rules/now-lines.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'starters', 'weather', 'refresh.mjs');
const HOUR = 3600_000;
// Tuesday 15 December 2026, 09:30 in Berlin (08:30 UTC).
const NOW = Date.parse('2026-12-15T08:30:00Z');
// The first hour of the forecast: 09:00 in Berlin.
const FIRST = Date.parse('2026-12-15T08:00:00Z');

/** The tile's data with 48 hours from 09:00 in Berlin; `wet` maps a Berlin hour of today to its chance of rain (and code). */
function forecast(wet = {}, { tomorrow = {} } = {}) {
  const hourly = [];
  for (let i = 0; i < 48; i++) {
    const start = FIRST + i * HOUR;
    const local = (9 + i) % 24;
    const day = 9 + i < 24 ? wet : tomorrow;
    const [p, code] = Array.isArray(day[local]) ? day[local] : [day[local] ?? 0, 61];
    hourly.push({ time: new Date(start).toISOString(), temperature: 4, precipitationProbability: p, code: p ? code : 3 });
  }
  return { location: 'Berlin', timezone: 'Europe/Berlin', hourly };
}
const utc = (iso) => new Date(iso).toISOString();

describe('the weather says the next rain of today', () => {
  it('"Rain from 15:00" before it starts, from now until the rain ends', () => {
    assert.deepEqual(rainLine(forecast({ 15: 80, 16: 60 }), NOW, 'en'), { text: 'Rain from 15:00', until: utc('2026-12-15T16:00:00Z') });
    // Half a chance counts, as the tile's own "Rain likely"; less does not.
    assert.deepEqual(rainLine(forecast({ 12: 40, 15: 50 }), NOW, 'en'), { text: 'Rain from 15:00', until: utc('2026-12-15T15:00:00Z') });
  });

  it('"Rain until 12:00" while it rains, and for the rest of the day when it does not stop', () => {
    assert.deepEqual(rainLine(forecast({ 9: 90, 10: 90, 11: 70 }), NOW, 'en'), { text: 'Rain until 12:00', until: utc('2026-12-15T11:00:00Z') });
    const allDay = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [9 + i, 90]));
    assert.deepEqual(rainLine(forecast(allDay, { tomorrow: { 0: 90, 1: 90 } }), NOW, 'en'), { text: 'Rain for the rest of the day', until: utc('2026-12-15T23:00:00Z') });
  });

  it('never past the end of the day, and nothing for tomorrow, for snow or for a dry day', () => {
    assert.deepEqual(rainLine(forecast({ 22: 80, 23: 80 }, { tomorrow: { 0: 80, 1: 80 } }), NOW, 'en'), { text: 'Rain from 22:00', until: utc('2026-12-15T23:00:00Z') });
    assert.equal(rainLine(forecast({}, { tomorrow: { 8: 90 } }), NOW, 'en'), null);
    assert.equal(rainLine(forecast({ 15: [90, 73], 16: [90, 75] }), NOW, 'en'), null);
    assert.equal(rainLine(forecast(), NOW, 'en'), null);
    // An hour that is over says nothing: it rained at 8, at 9:30 it is dry.
    const before = forecast();
    before.hourly.unshift({ time: utc('2026-12-15T07:00:00Z'), temperature: 4, precipitationProbability: 90, code: 61 });
    assert.equal(rainLine(before, NOW, 'en'), null);
  });

  it('in German too, and the line passes the board\'s checks', () => {
    assert.equal(rainLine(forecast({ 15: 80 }), NOW, 'de').text, 'Regen ab 15:00');
    assert.equal(rainLine(forecast({ 9: 80, 10: 80 }), NOW, 'de').text, 'Regen bis 11:00');
    const allDay = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [9 + i, 90]));
    assert.equal(rainLine(forecast(allDay), NOW, 'de').text, 'Regen für den Rest des Tages');
    for (const lang of ['en', 'de']) {
      for (const data of [forecast({ 15: 80 }), forecast(allDay), forecast({ 9: 80 })]) {
        const line = rainLine(data, NOW, lang);
        assert.deepEqual(nowLinesOf([line], NOW), { lines: [line] });
      }
    }
  });

  it('speaks the account\'s language, which the runner gives it as BOARD_LANGUAGE', async () => {
    const before = process.env.BOARD_LANGUAGE;
    process.env.BOARD_LANGUAGE = 'de';
    try {
      // The script reads it once, when it is loaded: a load of its own (the address's query).
      const german = await import(`${pathToFileURL(SCRIPT).href}?lang=de`);
      assert.equal(german.rainLine(forecast({ 15: 80 }), NOW).text, 'Regen ab 15:00');
      process.env.BOARD_LANGUAGE = 'fr';
      const other = await import(`${pathToFileURL(SCRIPT).href}?lang=fr`);
      assert.equal(other.rainLine(forecast({ 15: 80 }), NOW).text, 'Rain from 15:00');
    } finally {
      if (before === undefined) delete process.env.BOARD_LANGUAGE;
      else process.env.BOARD_LANGUAGE = before;
    }
    assert.equal(rainLine(forecast({ 15: 80 }), NOW).text, 'Rain from 15:00');
  });
});

describe('the refresh script', () => {
  const api = {
    timezone: 'Europe/Berlin',
    current: { time: NOW / 1000, temperature_2m: 4, apparent_temperature: 1, weather_code: 61, wind_speed_10m: 12, is_day: 1 },
    hourly: {
      time: Array.from({ length: 48 }, (_, i) => (FIRST + i * HOUR) / 1000),
      temperature_2m: Array(48).fill(4),
      precipitation_probability: Array.from({ length: 48 }, (_, i) => (i === 6 || i === 7 ? 80 : 0)),
      weather_code: Array.from({ length: 48 }, (_, i) => (i === 6 || i === 7 ? 61 : 3)),
    },
    daily: { time: [FIRST / 1000], weather_code: [61], temperature_2m_max: [6], temperature_2m_min: [1], precipitation_probability_max: [80], precipitation_sum: [3] },
  };

  it('stores the forecast, then says its line, or clears it when no rain is likely', () => {
    const calls = [];
    const board = (args, input) => calls.push([args.join(' '), JSON.parse(input)]);
    const data = toWidgetData(api, NOW);
    keep(data, { now: NOW, board });
    assert.deepEqual(calls.map(([args]) => args), ['data set weather -', 'now say weather -']);
    assert.equal(calls[0][1].fetchedAt, new Date(NOW).toISOString());
    assert.deepEqual(calls[1][1], [{ text: 'Rain from 15:00', until: utc('2026-12-15T16:00:00Z') }]);

    calls.length = 0;
    const dry = { ...api, hourly: { ...api.hourly, precipitation_probability: Array(48).fill(10) } };
    keep(toWidgetData(dry, NOW), { now: NOW, board });
    assert.deepEqual(calls[1], ['now say weather -', []]);
  });
});
