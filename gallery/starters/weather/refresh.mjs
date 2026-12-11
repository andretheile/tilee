#!/usr/bin/env node
// Refresh script for the weather widget. Fetches a forecast from Open-Meteo (free, no key)
// and stores it as the widget's data. It uses no model, so it can run as often as needed.
//
//   ./refresh.mjs           fetch and store
//   ./refresh.mjs --print   fetch and print the data instead of storing it

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Settings: change these to show another place.
const LOCATION = 'Berlin';
const LATITUDE = 52.52;
const LONGITUDE = 13.405;
const TEMPERATURE_UNIT = 'celsius'; // or 'fahrenheit'
const WIND_SPEED_UNIT = 'kmh';      // 'kmh', 'ms', 'mph' or 'kn'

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

function toWidgetData(api) {
  const { current, hourly, daily } = api;
  if (!current || !hourly?.time || !daily?.time) throw new Error('Open-Meteo answer is missing current, hourly or daily values');
  const iso = (unix) => new Date(unix * 1000).toISOString();
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: api.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const fromHour = Date.now() / 1000 - 3600;

  return {
    location: LOCATION,
    timezone: api.timezone,
    fetchedAt: new Date().toISOString(),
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

try {
  const data = toWidgetData(await fetchForecast());
  if (process.argv.includes('--print')) console.log(JSON.stringify(data, null, 2));
  else execFileSync(process.execPath, [BOARD_CLI, 'data', 'set', WIDGET, '-'], { input: JSON.stringify(data), stdio: ['pipe', 'inherit', 'inherit'] });
} catch (err) {
  // Leave the stored data alone: the widget keeps showing the last forecast and says how old it is.
  const reason = err.status ? 'bin/board could not store the data (see above)' : err.message;
  console.error(`weather refresh failed: ${reason}`);
  process.exit(1);
}
