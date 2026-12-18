#!/usr/bin/env node
// Refresh script for the weather widget. Fetches a forecast from Open-Meteo (free, no key),
// stores it as the widget's data, and says the next rain of today in the board's Today row
// ("Rain from 15:00"), or nothing when none is likely. It uses no model, so it can run as often as
// needed. When a refresh fails, the board takes the line away by itself.
//
//   ./refresh.mjs           fetch, store, and say the line
//   ./refresh.mjs --print   fetch and print the data and the line instead

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Settings: change these to show another place.
const LOCATION = 'Berlin';
const LATITUDE = 52.52;
const LONGITUDE = 13.405;
const TEMPERATURE_UNIT = 'celsius'; // or 'fahrenheit'
const WIND_SPEED_UNIT = 'kmh';      // 'kmh', 'ms', 'mph' or 'kn'

// The language of what the script says, the account's (the runner gives every script BOARD_LANGUAGE).
const LANGUAGE = process.env.BOARD_LANGUAGE === 'de' ? 'de' : 'en';
const TEXT = {
  en: { locale: 'en-GB', from: 'Rain from {time}', until: 'Rain until {time}', restOfDay: 'Rain for the rest of the day' },
  de: { locale: 'de-DE', from: 'Regen ab {time}', until: 'Regen bis {time}', restOfDay: 'Regen für den Rest des Tages' },
};
// An hour is rainy from this chance of rain on, as the tile's own "Rain likely"; snow is not rain.
const RAIN_LIKELY = 50;
const SNOW = new Set([71, 73, 75, 77, 85, 86]);
const HOUR_MS = 3600_000;

// The widget is the folder this script is in, so that it still works when the widget has another name.
const WIDGET = path.basename(path.dirname(fileURLToPath(import.meta.url)));
const BOARD_CLI = fileURLToPath(new URL('../../bin/board', import.meta.url));

async function fetchForecast() {
  const params = new URLSearchParams({
    latitude: String(LATITUDE),
    longitude: String(LONGITUDE),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day',
    hourly: 'temperature_2m,precipitation_probability,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum',
    timezone: 'auto',
    timeformat: 'unixtime',
    forecast_days: '7',
    temperature_unit: TEMPERATURE_UNIT,
    wind_speed_unit: WIND_SPEED_UNIT,
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Open-Meteo answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

export function toWidgetData(api, now = Date.now()) {
  const { current, hourly, daily } = api;
  if (!current || !hourly?.time || !daily?.time) throw new Error('Open-Meteo answer is missing current, hourly or daily values');
  const iso = (unix) => new Date(unix * 1000).toISOString();
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: api.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const fromHour = now / 1000 - 3600;

  return {
    location: LOCATION,
    timezone: api.timezone,
    fetchedAt: new Date(now).toISOString(),
    units: {
      temperature: api.current_units?.temperature_2m ?? '°C',
      wind: api.current_units?.wind_speed_10m ?? 'km/h',
      precipitation: api.daily_units?.precipitation_sum ?? 'mm',
    },
    current: {
      time: iso(current.time),
      temperature: current.temperature_2m,
      feelsLike: current.apparent_temperature,
      code: current.weather_code,
      wind: current.wind_speed_10m,
      isDay: current.is_day === 1,
    },
    hourly: hourly.time
      .map((t, i) => ({
        time: iso(t),
        temperature: hourly.temperature_2m[i],
        precipitationProbability: hourly.precipitation_probability[i],
        code: hourly.weather_code[i],
      }))
      .filter((h, i) => hourly.time[i] >= fromHour && typeof h.temperature === 'number')
      .slice(0, 48),
    daily: daily.time.map((t, i) => ({
      date: localDate.format(new Date(t * 1000)),
      code: daily.weather_code[i],
      max: daily.temperature_2m_max[i],
      min: daily.temperature_2m_min[i],
      precipitationProbability: daily.precipitation_probability_max[i],
      precipitation: daily.precipitation_sum[i],
    })),
  };
}

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
const rainy = (h) => (h.precipitationProbability ?? 0) >= RAIN_LIKELY && !SNOW.has(h.code);

/**
 * The next rain of today at the place, as a line for Today: "Rain from 15:00" before it starts,
 * "Rain until 17:00" while it rains, shown from now until the rain ends, never past the end of the
 * place's day. Null when no rain is likely for the rest of today.
 */
export function rainLine(data, now = Date.now(), lang = LANGUAGE) {
  const T = TEXT[lang] ?? TEXT.en;
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: data.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = dayOf.format(new Date(now));
  // The hours of today that are not over yet, each from its start for an hour.
  const hours = data.hourly
    .map((h) => ({ ...h, start: Date.parse(h.time) }))
    .filter((h) => Number.isFinite(h.start) && h.start + HOUR_MS > now && dayOf.format(new Date(h.start)) === today)
    .sort((a, b) => a.start - b.start);
  const first = hours.findIndex(rainy);
  if (first < 0) return null;
  const dry = hours.findIndex((h, i) => i > first && !rainy(h));
  const end = dry < 0 ? hours.at(-1).start + HOUR_MS : hours[dry].start;
  const time = (ms) => new Intl.DateTimeFormat(T.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: data.timezone }).format(new Date(ms));
  const raining = hours[first].start <= now;
  const text = !raining ? fill(T.from, { time: time(hours[first].start) }) : dry < 0 ? T.restOfDay : fill(T.until, { time: time(end) });
  return { text, until: new Date(end).toISOString() };
}

function boardCli(args, input) {
  execFileSync(process.execPath, [BOARD_CLI, ...args], { input, stdio: ['pipe', 'inherit', 'inherit'] });
}

/** Stores the forecast as the tile's data, then says its line in Today, or clears it when there is none. */
export function keep(data, { now = Date.now(), board = boardCli } = {}) {
  board(['data', 'set', WIDGET, '-'], JSON.stringify(data));
  const line = rainLine(data, now);
  board(['now', 'say', WIDGET, '-'], JSON.stringify(line ? [line] : []));
}

// Run as the refresh script (the tests import it instead); a folder reached by a link counts as itself.
const asCommand = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (asCommand) {
  try {
    const data = toWidgetData(await fetchForecast());
    if (process.argv.includes('--print')) console.log(JSON.stringify({ data, today: rainLine(data) }, null, 2));
    else keep(data);
  } catch (err) {
    // Leave the stored data alone: the widget keeps showing the last forecast and says how old it is.
    const reason = err.status ? 'bin/board could not store the data or the line (see above)' : err.message;
    console.error(`weather refresh failed: ${reason}`);
    process.exit(1);
  }
}
