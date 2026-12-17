#!/usr/bin/env node
// The calendar tile's refresh, without a model: it reads up to five calendars from their private
// iCal addresses and stores their events from a week back to sixty days ahead as the tile's data,
// every 30 minutes. connect.mjs beside it, "Add a calendar", asks for an address and a name and
// takes its work from here (`add`).
//
// The addresses are one secret of the tile, CALENDAR_ADDRESSES ([{ "id", "url" }], written only by
// this script); the names are in the tile's data, where the person renames and removes them. A
// calendar removed in the tile loses its address at the next refresh.
//
// An address is fetched by the rules of a tile's fetch: https only (webcal:// is taken as https://),
// every address of its host public, at most 4 MB in 15 seconds, and a redirect followed only to
// another such address, three at most. A calendar that cannot be read keeps its last events, and
// the tile says why. Recurring events (rules, exceptions, moved and cancelled single occurrences),
// all-day and multi-day events and time zones (named ones, and those the file describes itself) are
// expanded into single events. A calendar's text is text someone else may have written (an
// invitation): it is cut to a bound and cleaned of control and hidden characters, and the tile shows
// it as text only.

import { execFileSync } from 'node:child_process';
import dns from 'node:dns';
import { realpathSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

// The language of what the script says to the person, the account's (the runner gives every script BOARD_LANGUAGE).
const LANGUAGE = process.env.BOARD_LANGUAGE === 'de' ? 'de' : 'en';

export const SECRET = 'CALENDAR_ADDRESSES';
export const LIMITS = Object.freeze({
  calendars: 5,
  bytes: 4 * 1024 * 1024,
  fetchMs: 15_000,
  allMs: 40_000,
  redirects: 3,
  address: 2000,
  name: 40,
  text: 200,
  eventsPerCalendar: 400,
  components: 20_000,
  periods: 50_000,
  daysBack: 7,
  daysAhead: 60,
});

const DAY = 86_400_000;

const TEXT = {
  en: {
    addressLabel: "The calendar's private iCal address (https:// or webcal://)",
    nameLabel: 'A name for this calendar, such as Family or Work',
    badAddress: 'That is not an https:// or webcal:// address. Press “Add a calendar” again and paste the private iCal address.',
    noName: 'The calendar needs a name. Press “Add a calendar” again.',
    full: 'The tile keeps five calendars at most. Remove one in the tile first.',
    already: 'This calendar is in the tile already.',
    notRead: 'The calendar could not be read: {why} Nothing was added.',
    added: '{name} is added, with {n} events in the coming weeks.',
    notStored: 'The calendar could be read, but not stored. Try again in a moment.',
  },
  de: {
    addressLabel: 'Die private iCal-Adresse des Kalenders (https:// oder webcal://)',
    nameLabel: 'Ein Name für diesen Kalender, etwa Familie oder Arbeit',
    badAddress: 'Das ist keine https://- oder webcal://-Adresse. Drück noch einmal auf „Kalender hinzufügen“ und füg die private iCal-Adresse ein.',
    noName: 'Der Kalender braucht einen Namen. Drück noch einmal auf „Kalender hinzufügen“.',
    full: 'Die Kachel hält höchstens fünf Kalender. Entferne zuerst einen in der Kachel.',
    already: 'Dieser Kalender ist schon in der Kachel.',
    notRead: 'Der Kalender ließ sich nicht lesen: {why} Nichts wurde hinzugefügt.',
    added: '{name} ist hinzugefügt, mit {n} Terminen in den nächsten Wochen.',
    notStored: 'Der Kalender ließ sich lesen, aber nicht speichern. Versuch es gleich noch einmal.',
  },
};

// Why a calendar could not be read, as the connect script says it; the tile has these in its own strings.
const WHY = {
  en: {
    not_public: 'its address leads to a network that is not public.',
    unreachable: 'its server could not be reached.',
    timeout: 'its server did not answer in time.',
    http: 'its server answered with an error ({status}).',
    redirect: 'its server sent it on to an address that is not https or too often.',
    too_large: 'the file is larger than 4 MB.',
    not_calendar: 'the address answers with something that is not a calendar, such as a web page.',
  },
  de: {
    not_public: 'Ihre Adresse führt in ein Netz, das nicht öffentlich ist.',
    unreachable: 'Ihr Server war nicht erreichbar.',
    timeout: 'Ihr Server hat nicht rechtzeitig geantwortet.',
    http: 'Ihr Server hat mit einem Fehler geantwortet ({status}).',
    redirect: 'Ihr Server hat sie an eine Adresse weitergeleitet, die nicht https ist, oder zu oft.',
    too_large: 'Die Datei ist größer als 4 MB.',
    not_calendar: 'Die Adresse antwortet mit etwas, das kein Kalender ist, etwa einer Webseite.',
  },
};

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));

// ------------------------------------------------------------------------------ text from outside

// Control characters, and characters that hide or reorder text: zero widths, joiners, direction
// marks and overrides, invisible fillers, tags.
const HIDDEN = /[\u0000-\u001F\u007F-\u009F­؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ﻿ﾠ￰-￻]|\uDB40[\uDC00-\uDC7F]/g;

/** One line of text from a calendar: no control or hidden characters, spaces collapsed, at most `max` characters. */
export function cleanText(value, max = LIMITS.text) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\r\n\t\f\v]+/g, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

// ------------------------------------------------------------------------------------ addresses

/** The address as it is fetched (webcal:// becomes https://), or null when it is not one that may be. */
export function normalizeAddress(text) {
  if (typeof text !== 'string') return null;
  let value = text.trim();
  if (!value || value.length > LIMITS.address || /[\s\u0000-\u001F\u007F]/.test(value)) return null;
  value = value.replace(/^webcals?:\/\//i, 'https://');
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicAddress(host)) return null;
  url.hash = '';
  return url.href;
}

const CLOSED = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) CLOSED.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) CLOSED.addSubnet(address, prefix, 'ipv6');

/** Whether an IP address is on the public internet: never loopback, private, link-local, shared, documentation or multicast. */
export function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !CLOSED.check(address, 'ipv4');
  if (family !== 6) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPublicAddress(mapped[1]);
  if (/^::ffff:/i.test(address)) return false;
  return !CLOSED.check(address, 'ipv6');
}

// ------------------------------------------------------------------------------------ fetching

const fault = (code, extra = {}) => ({ ok: false, code, ...extra });

/**
 * Fetches one calendar by the rules above. Returns `{ ok: true, text }` or `{ ok: false, code,
 * status? }`, `code` one of not_public, unreachable, timeout, http, redirect, too_large,
 * not_calendar. `lookup`, `allowAddress` and `ca` are for tests: a stand-in server on this machine.
 */
export async function fetchCalendar(address, { lookup = dns.lookup, allowAddress = isPublicAddress, ca, maxBytes = LIMITS.bytes, timeoutMs = LIMITS.fetchMs } = {}) {
  const deadline = Date.now() + timeoutMs;
  let url = address;
  for (let hop = 0; ; hop++) {
    const answer = await fetchOnce(url, deadline, { lookup, allowAddress, ca, maxBytes });
    if (!('redirect' in answer)) return answer.ok ? checkCalendar(answer.text) : answer;
    if (hop >= LIMITS.redirects || !answer.redirect) return fault('redirect');
    let next;
    try {
      next = new URL(answer.redirect, url);
    } catch {
      return fault('redirect');
    }
    if (next.protocol !== 'https:' || next.username || next.password) return fault('redirect');
    url = next.href;
  }
}

function checkCalendar(text) {
  return /^﻿?\s*BEGIN:VCALENDAR/i.test(text) ? { ok: true, text } : fault('not_calendar');
}

function fetchOnce(href, deadline, { lookup, allowAddress, ca, maxBytes }) {
  return new Promise((resolve) => {
    const url = new URL(href);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !allowAddress(host)) return resolve(fault('not_public'));
    let settled = false;
    let timer;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    // Every address the name has must be public, and the connection goes to the one checked.
    const checkedLookup = (hostname, options, callback) => {
      lookup(hostname, { all: true }, (error, list) => {
        if (error) return callback(error);
        const addresses = Array.isArray(list) ? list : [];
        if (addresses.length === 0 || addresses.some((a) => !allowAddress(a.address))) return callback(Object.assign(new Error('not a public address'), { code: 'NOT_PUBLIC' }));
        if (options && options.all) return callback(null, addresses);
        return callback(null, addresses[0].address, addresses[0].family);
      });
    };
    const req = https.request(
      url,
      {
        method: 'GET',
        agent: false,
        lookup: checkedLookup,
        ...(ca ? { ca } : {}),
        headers: { accept: 'text/calendar, text/plain;q=0.5', 'accept-encoding': 'identity', 'user-agent': 'calendar-tile' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          res.resume();
          return done({ redirect: typeof res.headers.location === 'string' ? res.headers.location : null });
        }
        if (status !== 200) {
          res.resume();
          return done(fault('http', { status }));
        }
        const type = String(res.headers['content-type'] ?? '').toLowerCase();
        if (/text\/html|application\/xhtml/.test(type)) {
          res.destroy();
          return done(fault('not_calendar'));
        }
        if (Number(res.headers['content-length']) > maxBytes) {
          res.destroy();
          return done(fault('too_large'));
        }
        const chunks = [];
        let bytes = 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            res.destroy();
            done(fault('too_large'));
          } else chunks.push(chunk);
        });
        res.on('end', () => done({ ok: true, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', () => done(fault('unreachable')));
      },
    );
    timer = setTimeout(() => {
      req.destroy();
      done(fault('timeout'));
    }, Math.max(0, deadline - Date.now()));
    req.on('error', (error) => done(fault(error.code === 'NOT_PUBLIC' ? 'not_public' : 'unreachable')));
    req.end();
  });
}

// ------------------------------------------------------------------------------- reading iCal

/** The file's lines, unfolded, as `{ name, params, value }`. */
function contentLines(text) {
  const out = [];
  for (const line of text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    if (!line) continue;
    // NAME;PARAM=a;PARAM="b:c":value — a colon inside quotes belongs to the parameter.
    let i = 0;
    let quoted = false;
    for (; i < line.length; i++) {
      const c = line[i];
      if (c === '"') quoted = !quoted;
      else if (c === ':' && !quoted) break;
    }
    if (i >= line.length) continue;
    const head = line.slice(0, i);
    const value = line.slice(i + 1);
    const parts = head.match(/(?:[^;"]|"[^"]*")+/g) ?? [];
    const name = (parts.shift() ?? '').toUpperCase();
    const params = {};
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '');
    }
    out.push({ name, params, value });
  }
  return out;
}

/** The components of the file: `{ type, props: [{ name, params, value }], children }`. */
function components(text) {
  const root = { type: 'ROOT', props: [], children: [] };
  const stack = [root];
  let count = 0;
  for (const line of contentLines(text)) {
    if (line.name === 'BEGIN') {
      if (++count > LIMITS.components) break;
      const component = { type: line.value.trim().toUpperCase(), props: [], children: [] };
      stack[stack.length - 1].children.push(component);
      stack.push(component);
    } else if (line.name === 'END') {
      if (stack.length > 1) stack.pop();
    } else stack[stack.length - 1].props.push(line);
  }
  return root;
}

const prop = (component, name) => component.props.find((p) => p.name === name);
const props = (component, name) => component.props.filter((p) => p.name === name);

/** A TEXT value with its escapes read: \n, \, \; \\. */
const unescapeText = (value) => value.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

// ------------------------------------------------------------------------------------ time

// A wall time is kept as "naive" milliseconds: the time as if it were UTC. Recurrence is counted in
// wall time, as RFC 5545 asks, and a zone turns a wall time into an instant.

const naiveOf = (y, m, d, h = 0, mi = 0, s = 0) => Date.UTC(y, m - 1, d, h, mi, s);
const dayOf = (naive) => Math.floor(naive / DAY) * DAY;
const isoDate = (naive) => new Date(naive).toISOString().slice(0, 10);

const UTC = Object.freeze({ kind: 'utc' });
const FLOATING = Object.freeze({ kind: 'floating' });

const formatters = new Map();
function zoneFormatter(name) {
  let f = formatters.get(name);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: name, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      f = null;
    }
    formatters.set(name, f);
  }
  return f;
}

/** The offset of a named zone at an instant, in milliseconds. */
function ianaOffset(instant, name) {
  const parts = {};
  for (const p of zoneFormatter(name).formatToParts(new Date(instant))) parts[p.type] = p.value;
  const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return wall - Math.floor(instant / 1000) * 1000;
}

/** The instant of a wall time in a zone; null for a floating time, which is the viewer's own. */
export function toInstant(naive, zone) {
  switch (zone.kind) {
    case 'utc':
      return naive;
    case 'iana': {
      const first = ianaOffset(naive, zone.name);
      let t = naive - first;
      const second = ianaOffset(t, zone.name);
      if (second !== first) t = naive - second;
      return t;
    }
    case 'rules':
      return naive - rulesOffset(zone, naive);
    default:
      return null;
  }
}

/** An instant as a wall time in a zone (a floating zone takes it as UTC). */
function toNaive(instant, zone) {
  if (zone.kind === 'iana') return instant + ianaOffset(instant, zone.name);
  if (zone.kind === 'rules') return instant + rulesOffset(zone, instant + rulesOffset(zone, instant));
  return instant;
}

/** "+0100" as milliseconds. */
function offsetValue(text) {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec((text ?? '').trim());
  if (!m) return null;
  return (m[1] === '-' ? -1 : 1) * ((Number(m[2]) * 60 + Number(m[3])) * 60 + Number(m[4] ?? 0)) * 1000;
}

/**
 * A zone a file describes itself (VTIMEZONE): its observances, each with the wall time it starts at,
 * its offsets and its rule. The offset of a wall time is that of the latest onset before it.
 */
function rulesZone(component, untilNaive) {
  const onsets = [];
  for (const child of component.children) {
    if (child.type !== 'STANDARD' && child.type !== 'DAYLIGHT') continue;
    const from = offsetValue(prop(child, 'TZOFFSETFROM')?.value);
    const to = offsetValue(prop(child, 'TZOFFSETTO')?.value);
    const start = dateValue(prop(child, 'DTSTART'), new Map());
    if (from === null || to === null || !start) continue;
    onsets.push({ at: start.naive, to, from });
    const rule = prop(child, 'RRULE');
    if (rule) {
      const parsed = parseRule(rule.value, FLOATING);
      if (parsed) for (const at of occurrences(start.naive, parsed, untilNaive)) onsets.push({ at, to, from });
    }
    for (const rdate of props(child, 'RDATE')) for (const value of rdate.value.split(',')) {
      const d = dateValue({ ...rdate, value }, new Map());
      if (d) onsets.push({ at: d.naive, to, from });
    }
  }
  onsets.sort((a, b) => a.at - b.at);
  return onsets.length ? { kind: 'rules', onsets } : null;
}

function rulesOffset(zone, naive) {
  const { onsets } = zone;
  let lo = 0;
  let hi = onsets.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (onsets[mid].at <= naive) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found === -1 ? onsets[0].from : onsets[found].to;
}

/** A TZID as a named zone: as it is, or the zone name at its end ("/mozilla.org/…/Europe/Berlin"). */
function ianaName(tzid) {
  const clean = tzid.replace(/^"|"$/g, '').trim();
  const parts = clean.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const name = parts.slice(i).join('/');
    if (/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+)*$/.test(name) && zoneFormatter(name)) return name;
  }
  return null;
}

/** The zones the file names: each TZID as a named zone where it is one, else as the file describes it. */
function zonesOf(root, calendar, untilNaive) {
  const zones = new Map();
  for (const component of calendar.children) {
    if (component.type !== 'VTIMEZONE') continue;
    const tzid = prop(component, 'TZID')?.value;
    if (!tzid || zones.has(tzid)) continue;
    const name = ianaName(tzid);
    const zone = name ? { kind: 'iana', name } : rulesZone(component, untilNaive);
    if (zone) zones.set(tzid, zone);
  }
  return zones;
}

function zoneFor(tzid, zones) {
  if (!tzid) return FLOATING;
  if (zones.has(tzid)) return zones.get(tzid);
  const name = ianaName(tzid);
  const zone = name ? { kind: 'iana', name } : FLOATING;
  zones.set(tzid, zone);
  return zone;
}

/** A DATE or DATE-TIME property: `{ allDay, naive, zone }`, or null when it is neither. */
function dateValue(property, zones) {
  if (!property) return null;
  const value = property.value.trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (m) return { allDay: true, naive: naiveOf(+m[1], +m[2], +m[3]), zone: FLOATING };
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(value);
  if (!m) return null;
  const naive = naiveOf(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
  if (Number.isNaN(naive)) return null;
  return { allDay: false, naive, zone: m[7] ? UTC : zoneFor(property.params.TZID, zones) };
}

/** "P1D", "PT1H30M", "-P1W" as milliseconds of wall time. */
function durationValue(text) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec((text ?? '').trim());
  if (!m || text.trim() === 'P' || /T$/.test(text.trim())) return null;
  const ms = ((Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 24 * 3600 + Number(m[4] ?? 0) * 3600 + Number(m[5] ?? 0) * 60 + Number(m[6] ?? 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

// ------------------------------------------------------------------------------------ recurrence

const WEEKDAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const FREQUENCIES = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

const numbers = (text, min, max) => {
  if (text === undefined) return [];
  const out = [];
  for (const part of text.split(',')) {
    const n = Number(part);
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) < min || Math.abs(n) > max) return null;
    out.push(n);
  }
  return out;
};

/**
 * An RRULE as `{ freq, interval, count, until, byday, bymonthday, bymonth, bysetpos, wkst }`, or
 * null for a rule this tile does not expand (another frequency, by week number or day of the year,
 * by hour): such an event shows once, at its start.
 */
export function parseRule(text, zone) {
  const parts = {};
  for (const part of text.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) parts[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).toUpperCase();
  }
  if (!FREQUENCIES.has(parts.FREQ)) return null;
  if (parts.BYWEEKNO || parts.BYYEARDAY || parts.BYHOUR || parts.BYMINUTE || parts.BYSECOND) return null;
  const interval = parts.INTERVAL === undefined ? 1 : Number(parts.INTERVAL);
  if (!Number.isInteger(interval) || interval < 1 || interval > 1000) return null;
  const count = parts.COUNT === undefined ? null : Number(parts.COUNT);
  if (count !== null && (!Number.isInteger(count) || count < 1)) return null;
  let until = null;
  if (parts.UNTIL) {
    const u = dateValue({ value: parts.UNTIL, params: {} }, new Map());
    if (!u) return null;
    // A day: through its end. A time in UTC: as wall time of the event's zone.
    until = u.allDay ? u.naive + DAY - 1 : u.zone === UTC ? toNaive(u.naive, zone) : u.naive;
  }
  const byday = [];
  if (parts.BYDAY) {
    for (const part of parts.BYDAY.split(',')) {
      const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(part);
      if (!m) return null;
      const n = m[1] ? Number(m[1]) : 0;
      if (Math.abs(n) > 53) return null;
      byday.push({ n, wd: WEEKDAYS[m[2]] });
    }
  }
  const bymonthday = numbers(parts.BYMONTHDAY, 1, 31);
  const bymonth = numbers(parts.BYMONTH, 1, 12);
  const bysetpos = numbers(parts.BYSETPOS, 1, 366);
  if (!bymonthday || !bymonth || !bysetpos || bymonth.some((m) => m < 0)) return null;
  return { freq: parts.FREQ, interval, count, until, byday, bymonthday, bymonth, bysetpos, wkst: WEEKDAYS[parts.WKST] ?? 1 };
}

const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The days of a month that the rule's BYMONTHDAY and BYDAY give, as day numbers. */
function monthDays(y, m, rule, startDay) {
  const length = daysIn(y, m);
  let fromMonthDay = null;
  if (rule.bymonthday.length) fromMonthDay = new Set(rule.bymonthday.map((n) => (n > 0 ? n : length + 1 + n)).filter((d) => d >= 1 && d <= length));
  let fromDay = null;
  if (rule.byday.length) {
    fromDay = new Set();
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    for (const { n, wd } of rule.byday) {
      const days = [];
      for (let d = 1 + ((wd - first + 7) % 7); d <= length; d += 7) days.push(d);
      if (n === 0) days.forEach((d) => fromDay.add(d));
      else {
        const d = n > 0 ? days[n - 1] : days[days.length + n];
        if (d) fromDay.add(d);
      }
    }
  }
  let days;
  if (fromMonthDay && fromDay) days = [...fromMonthDay].filter((d) => fromDay.has(d));
  else if (fromMonthDay) days = [...fromMonthDay];
  else if (fromDay) days = [...fromDay];
  else days = startDay <= length ? [startDay] : [];
  return days.sort((a, b) => a - b).map((d) => naiveOf(y, m, d));
}

/** The days of a year the rule gives (FREQ=YEARLY). */
function yearDays(y, rule, start) {
  const s = new Date(start);
  if (rule.bymonth.length) return rule.bymonth.slice().sort((a, b) => a - b).flatMap((m) => monthDays(y, m, rule, s.getUTCDate()));
  if (rule.bymonthday.length && !rule.byday.length) {
    const out = [];
    for (let m = 1; m <= 12; m++) out.push(...monthDays(y, m, rule, s.getUTCDate()));
    return out;
  }
  if (rule.byday.length) {
    // By weekday within the year: every such day, or the nth of the year.
    const out = new Set();
    const first = naiveOf(y, 1, 1);
    const length = (naiveOf(y + 1, 1, 1) - first) / DAY;
    for (const { n, wd } of rule.byday) {
      const days = [];
      for (let i = (wd - new Date(first).getUTCDay() + 7) % 7; i < length; i += 7) days.push(first + i * DAY);
      if (n === 0) days.forEach((d) => out.add(d));
      else {
        const d = n > 0 ? days[n - 1] : days[days.length + n];
        if (d !== undefined) out.add(d);
      }
    }
    const list = [...out];
    return (rule.bymonthday.length ? list.filter((d) => monthDays(y, new Date(d).getUTCMonth() + 1, { ...rule, byday: [] }, 0).includes(d)) : list).sort((a, b) => a - b);
  }
  const m = s.getUTCMonth() + 1;
  return s.getUTCDate() <= daysIn(y, m) ? [naiveOf(y, m, s.getUTCDate())] : [];
}

/**
 * The starts of a recurring event, as wall times, from its first start up to `limit`: the first
 * start itself, then every day the rule gives, at the first start's time of day. Bounded by the
 * rule's COUNT and UNTIL and by LIMITS.periods.
 */
export function* occurrences(start, rule, limit) {
  const time = start - dayOf(start);
  const s = new Date(dayOf(start));
  let emitted = 0;
  if (rule.until !== null && start > rule.until) return;
  emitted++;
  yield start;
  const accept = (day) => {
    const d = new Date(day);
    if (rule.bymonth.length && !rule.bymonth.includes(d.getUTCMonth() + 1)) return false;
    return true;
  };
  let y = s.getUTCFullYear();
  let m = s.getUTCMonth() + 1;
  let cursor = dayOf(start);
  if (rule.freq === 'WEEKLY') cursor -= ((s.getUTCDay() - rule.wkst + 7) % 7) * DAY;
  for (let period = 0; period < LIMITS.periods; period++) {
    let days;
    switch (rule.freq) {
      case 'DAILY': {
        const d = new Date(cursor);
        const okDay = !rule.byday.length || rule.byday.some((b) => b.wd === d.getUTCDay());
        const okMonthDay = !rule.bymonthday.length || monthDays(d.getUTCFullYear(), d.getUTCMonth() + 1, { ...rule, byday: [] }, 0).includes(cursor);
        days = okDay && okMonthDay ? [cursor] : [];
        break;
      }
      case 'WEEKLY': {
        const wanted = rule.byday.length ? new Set(rule.byday.map((b) => b.wd)) : new Set([s.getUTCDay()]);
        days = [];
        for (let i = 0; i < 7; i++) {
          const day = cursor + i * DAY;
          if (wanted.has(new Date(day).getUTCDay())) days.push(day);
        }
        break;
      }
      case 'MONTHLY':
        days = monthDays(y, m, rule, s.getUTCDate());
        break;
      default:
        days = yearDays(y, rule, dayOf(start));
    }
    days = days.filter(accept);
    if (rule.bysetpos.length) {
      const all = days;
      days = rule.bysetpos.map((p) => (p > 0 ? all[p - 1] : all[all.length + p])).filter((d) => d !== undefined).sort((a, b) => a - b);
      days = [...new Set(days)];
    }
    for (const day of days) {
      const t = day + time;
      if (t <= start) continue;
      if (rule.until !== null && t > rule.until) return;
      if (rule.count !== null && emitted >= rule.count) return;
      if (t > limit) return;
      emitted++;
      yield t;
    }
    // The next period.
    switch (rule.freq) {
      case 'DAILY':
        cursor += rule.interval * DAY;
        if (cursor > limit) return;
        break;
      case 'WEEKLY':
        cursor += rule.interval * 7 * DAY;
        if (cursor > limit) return;
        break;
      case 'MONTHLY':
        m += rule.interval;
        y += Math.floor((m - 1) / 12);
        m = ((m - 1) % 12) + 1;
        if (naiveOf(y, m, 1) > limit) return;
        break;
      default:
        y += rule.interval;
        if (naiveOf(y, 1, 1) > limit) return;
    }
  }
}

// ------------------------------------------------------------------------------------ events

/**
 * The events of a calendar file in the window around `now` (LIMITS.daysBack before it,
 * LIMITS.daysAhead after it), each `{ start, end, allDay, title, place?, floating? }`, sorted by
 * start: an all-day event by its days ("YYYY-MM-DD", the end the day after its last), a timed one
 * by its instants in UTC, a floating one ("10:00 wherever you are") by its wall times without a
 * zone. At most LIMITS.eventsPerCalendar, the coming ones first; `cut` says how many were left out.
 */
export function eventsOf(text, { now = Date.now() } = {}) {
  const fromMs = now - LIMITS.daysBack * DAY;
  const toMs = now + LIMITS.daysAhead * DAY;
  // Wall times reach up to 14 hours from UTC.
  const limitNaive = toMs + 15 * 3600_000;
  const root = components(text);
  const calendar = root.children.find((c) => c.type === 'VCALENDAR') ?? root;
  const zones = zonesOf(root, calendar, limitNaive + 400 * DAY);
  const masters = new Map();
  const moved = [];
  for (const component of calendar.children) {
    if (component.type !== 'VEVENT') continue;
    const start = dateValue(prop(component, 'DTSTART'), zones);
    if (!start) continue;
    const uid = prop(component, 'UID')?.value ?? `no-uid-${masters.size + moved.length}`;
    const recurrence = dateValue(prop(component, 'RECURRENCE-ID'), zones);
    const event = { component, uid, start };
    if (recurrence) moved.push({ ...event, recurrence });
    else if (!masters.has(uid)) masters.set(uid, event);
  }
  // A moved or cancelled occurrence replaces the one it names, by its original start.
  const replaced = new Map();
  for (const m of moved) {
    const master = masters.get(m.uid);
    const key = master ? keyIn(m.recurrence, master.start) : null;
    if (key !== null) {
      if (!replaced.has(m.uid)) replaced.set(m.uid, new Set());
      replaced.get(m.uid).add(key);
    }
  }
  const out = [];
  const window = { fromMs, toMs, now };
  for (const master of masters.values()) {
    const c = master.component;
    if (/^CANCELLED$/i.test(prop(c, 'STATUS')?.value ?? '')) continue;
    const length = lengthOf(c, master.start, zones);
    const starts = new Set();
    const ruleProp = prop(c, 'RRULE');
    const rule = ruleProp ? parseRule(ruleProp.value, master.start.zone) : null;
    if (rule) for (const t of occurrences(master.start.naive, rule, limitNaive)) starts.add(t);
    else starts.add(master.start.naive);
    for (const rdate of props(c, 'RDATE')) {
      for (const value of rdate.value.split(',')) {
        const d = dateValue({ ...rdate, value }, zones);
        const key = d ? keyIn(d, master.start) : null;
        if (key !== null) starts.add(key);
      }
    }
    for (const exdate of props(c, 'EXDATE')) {
      for (const value of exdate.value.split(',')) {
        const d = dateValue({ ...exdate, value }, zones);
        if (!d) continue;
        if (d.allDay && !master.start.allDay) {
          for (const t of [...starts]) if (dayOf(t) === d.naive) starts.delete(t);
        } else {
          const key = keyIn(d, master.start);
          if (key !== null) starts.delete(key);
        }
      }
    }
    const gone = replaced.get(master.uid);
    for (const t of starts) {
      if (gone?.has(t)) continue;
      const event = single(c, { ...master.start, naive: t }, length, window);
      if (event) out.push(event);
    }
  }
  for (const m of moved) {
    if (/^CANCELLED$/i.test(prop(m.component, 'STATUS')?.value ?? '')) continue;
    const event = single(m.component, m.start, lengthOf(m.component, m.start, zones), window);
    if (event) out.push(event);
  }
  return bounded(out, now);
}

/** A date of an exception or a moved occurrence, as a wall time of the event it belongs to. */
function keyIn(date, start) {
  if (date.allDay || start.allDay) return dayOf(date.naive) + (start.allDay ? 0 : start.naive - dayOf(start.naive));
  if (date.zone === start.zone || date.zone.kind === 'floating' || start.zone.kind === 'floating') return date.naive;
  const instant = toInstant(date.naive, date.zone);
  return instant === null ? date.naive : toNaive(instant, start.zone);
}

/** How long an event lasts, as wall time: to DTEND, by DURATION, or a day (all-day) or nothing. */
function lengthOf(c, start, zones) {
  const end = dateValue(prop(c, 'DTEND'), zones);
  if (end) {
    if (start.allDay || end.allDay) return Math.max(DAY, dayOf(end.naive) - dayOf(start.naive));
    const naiveEnd = end.zone === start.zone ? end.naive : toNaive(toInstant(end.naive, end.zone) ?? end.naive, start.zone);
    return Math.max(0, naiveEnd - start.naive);
  }
  const duration = durationValue(prop(c, 'DURATION')?.value);
  if (duration !== null) return Math.max(start.allDay ? DAY : 0, duration);
  return start.allDay ? DAY : 0;
}

/** One occurrence as the tile's event, or null when it is outside the window. */
function single(c, start, length, { fromMs, toMs }) {
  const title = cleanText(unescapeText(prop(c, 'SUMMARY')?.value ?? ''));
  const place = cleanText(unescapeText(prop(c, 'LOCATION')?.value ?? ''));
  const base = { title, ...(place ? { place } : {}) };
  if (start.allDay) {
    const first = dayOf(start.naive);
    const last = first + Math.max(DAY, Math.round(length / DAY) * DAY);
    if (last <= dayOf(fromMs) || first > dayOf(toMs)) return null;
    return { start: isoDate(first), end: isoDate(last), allDay: true, ...base };
  }
  if (start.zone.kind === 'floating') {
    // A wall time for everyone: placed in the window by UTC, a day either side.
    if (start.naive + length < fromMs - DAY || start.naive > toMs + DAY) return null;
    const wall = (n) => new Date(n).toISOString().slice(0, 19);
    return { start: wall(start.naive), end: wall(start.naive + length), allDay: false, floating: true, ...base };
  }
  const s = toInstant(start.naive, start.zone);
  const e = toInstant(start.naive + length, start.zone);
  if (e < fromMs || s > toMs || (e === s && s < fromMs)) return null;
  const iso = (t) => new Date(t).toISOString().replace('.000Z', 'Z');
  return { start: iso(s), end: iso(Math.max(s, e)), allDay: false, ...base };
}

/** Sorted by start, at most LIMITS.eventsPerCalendar: the coming ones first, then the latest past ones. */
function bounded(list, now) {
  const at = (e) => (e.allDay ? Date.parse(`${e.start}T00:00:00Z`) : Date.parse(e.floating ? `${e.start}Z` : e.start));
  const endAt = (e) => (e.allDay ? Date.parse(`${e.end}T00:00:00Z`) : Date.parse(e.floating ? `${e.end}Z` : e.end));
  list.sort((a, b) => at(a) - at(b) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  if (list.length <= LIMITS.eventsPerCalendar) return { events: list, cut: 0 };
  const coming = list.filter((e) => endAt(e) >= now);
  const past = list.filter((e) => endAt(e) < now).reverse();
  const kept = [...coming.slice(0, LIMITS.eventsPerCalendar), ...past.slice(0, Math.max(0, LIMITS.eventsPerCalendar - coming.length))];
  kept.sort((a, b) => at(a) - at(b));
  return { events: kept, cut: list.length - kept.length };
}

// ------------------------------------------------------------------------------- the tile's data

const ID = /^c[1-9][0-9]{0,5}$/;

/** The addresses kept in the secret, as `[{ id, url }]`; anything else in it counts as none. */
export function addressesOf(secret) {
  let list;
  try {
    list = JSON.parse(secret ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.filter((a) => a && typeof a.id === 'string' && ID.test(a.id) && normalizeAddress(a.url) === a.url).slice(0, LIMITS.calendars);
}

/** The calendars the tile's data names (the person's names), or none for an example or for data of another shape. */
export function calendarsOf(data) {
  if (!data || typeof data !== 'object' || data.example === true || !Array.isArray(data.calendars)) return [];
  const seen = new Set();
  const out = [];
  for (const c of data.calendars) {
    if (!c || typeof c.id !== 'string' || !ID.test(c.id) || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ ...c, name: cleanText(c.name, LIMITS.name) || c.id });
    if (out.length === LIMITS.calendars) break;
  }
  return out;
}

/**
 * Reads every calendar the data names with its address, and gives the data's next value: each
 * calendar read gets its events and `readAt`; one that could not be read keeps its last events and
 * gets `problem: { code, status?, since }`; one without an address gets the problem no_address.
 * `addresses` comes back without those the data no longer names.
 */
export async function readAll({ data, addresses, now = Date.now(), fetcher = fetchCalendar }) {
  const calendars = calendarsOf(data);
  const before = Array.isArray(data?.events) && data?.example !== true ? data.events : [];
  const kept = addresses.filter((a) => calendars.some((c) => c.id === a.id));
  const results = await Promise.all(
    calendars.map(async (c) => {
      const address = kept.find((a) => a.id === c.id);
      if (!address) return { c, failed: { code: 'no_address' } };
      const answer = await fetcher(address.url);
      if (!answer.ok) return { c, failed: answer };
      try {
        return { c, read: eventsOf(answer.text, { now }) };
      } catch {
        return { c, failed: { code: 'not_calendar' } };
      }
    }),
  );
  const iso = new Date(now).toISOString();
  const events = [];
  const next = [];
  for (const { c, read, failed } of results) {
    if (read) {
      events.push(...read.events.map((e) => ({ calendar: c.id, ...e })));
      next.push({ id: c.id, name: c.name, readAt: iso, problem: null, ...(read.cut ? { cut: read.cut } : {}) });
    } else {
      events.push(...before.filter((e) => e && e.calendar === c.id));
      const since = c.problem && c.problem.code === failed.code && typeof c.problem.since === 'string' ? c.problem.since : iso;
      next.push({ id: c.id, name: c.name, readAt: typeof c.readAt === 'string' ? c.readAt : null, problem: { code: failed.code, ...(failed.status ? { status: failed.status } : {}), since } });
    }
  }
  return { data: { calendars: next, events: sortEvents(events), refreshedAt: iso, setup: { add: true } }, addresses: kept };
}

const startOf = (e) => (e.allDay ? `${e.start}T00:00:00` : e.start);
const sortEvents = (list) => list.sort((a, b) => (startOf(a) < startOf(b) ? -1 : startOf(a) > startOf(b) ? 1 : 0));

/**
 * What a script stores: `computed` laid over the data as it is now, so that a name changed or a
 * calendar removed in the tile while the script read stays as the person left it.
 */
export function mergeInto(current, computed) {
  const names = new Map(calendarsOf(current).map((c) => [c.id, c.name]));
  const calendars = computed.calendars.filter((c) => names.has(c.id)).map((c) => ({ ...c, name: names.get(c.id) }));
  const ids = new Set(calendars.map((c) => c.id));
  return { ...computed, calendars, events: computed.events.filter((e) => ids.has(e.calendar)) };
}

// ------------------------------------------------------------------------------- command line

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIDGET = path.basename(HERE);
const BOARD_CLI = path.join(HERE, '..', '..', 'bin', 'board');

function board(args, input) {
  return execFileSync(process.execPath, [BOARD_CLI, ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
}
const dataNow = () => JSON.parse(board(['data', 'get', WIDGET]));
const storeData = (value) => board(['data', 'set', WIDGET, '-'], JSON.stringify(value));
const storeAddresses = (list) => board(['secret', 'update', SECRET], JSON.stringify(list));

export async function refresh() {
  const addresses = addressesOf(process.env[SECRET]);
  const data = dataNow();
  // An example stays until the first calendar is added.
  if (calendarsOf(data).length === 0 && addresses.length === 0) return;
  const deadline = new Promise((resolve) => setTimeout(() => resolve(fault('timeout')), LIMITS.allMs).unref());
  const fetcher = (url) => Promise.race([fetchCalendar(url), deadline]);
  const result = await readAll({ data, addresses, fetcher });
  if (result.addresses.length !== addresses.length) storeAddresses(result.addresses);
  storeData(mergeInto(dataNow(), result.data));
}

export async function add() {
  const T = TEXT[LANGUAGE] ?? TEXT.en;
  const say = (step) => process.stdout.write(`${JSON.stringify(step)}\n`);
  const finish = (ok, message) => {
    say({ step: 'done', ok, message });
    process.exit(ok ? 0 : 1);
  };
  const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const ask = async (label) => {
    say({ step: 'need-code', label });
    return String((await input.next()).value ?? '');
  };
  const url = normalizeAddress(await ask(T.addressLabel));
  if (!url) finish(false, T.badAddress);
  const name = cleanText(await ask(T.nameLabel), LIMITS.name);
  if (!name) finish(false, T.noName);
  const data = dataNow();
  const calendars = calendarsOf(data);
  const addresses = addressesOf(process.env[SECRET]).filter((a) => calendars.some((c) => c.id === a.id));
  if (calendars.length >= LIMITS.calendars) finish(false, T.full);
  if (addresses.some((a) => a.url === url)) finish(false, T.already);
  const answer = await fetchCalendar(url);
  let read = null;
  if (answer.ok) {
    try {
      read = eventsOf(answer.text);
    } catch {
      read = null;
    }
  }
  if (!read) {
    const why = WHY[LANGUAGE] ?? WHY.en;
    finish(false, fill(T.notRead, { why: fill(why[answer.ok ? 'not_calendar' : answer.code] ?? why.unreachable, { status: answer.status ?? '' }) }));
  }
  let n = 1;
  const taken = new Set([...calendars.map((c) => c.id), ...addresses.map((a) => a.id)]);
  while (taken.has(`c${n}`)) n++;
  const id = `c${n}`;
  const now = new Date().toISOString();
  try {
    storeAddresses([...addresses, { id, url }]);
    const current = dataNow();
    const base = calendarsOf(current).length ? current : { calendars: [], events: [] };
    const previous = Array.isArray(base.events) ? base.events.filter((e) => e && calendarsOf(base).some((c) => c.id === e.calendar)) : [];
    storeData({
      calendars: [...calendarsOf(base), { id, name, readAt: now, problem: null, ...(read.cut ? { cut: read.cut } : {}) }],
      events: sortEvents([...previous, ...read.events.map((e) => ({ calendar: id, ...e }))]),
      refreshedAt: typeof base.refreshedAt === 'string' ? base.refreshedAt : now,
      setup: { add: true },
    });
  } catch {
    finish(false, T.notStored);
  }
  finish(true, fill(T.added, { name, n: read.events.filter((e) => (e.allDay ? e.end > now.slice(0, 10) : e.end >= now)).length }));
}

/** Runs one of the two commands. Nothing of an address or a calendar's text goes to the output: only what failed. */
export async function main(name, work) {
  try {
    await work();
  } catch (error) {
    console.error(`calendar ${name} failed: ${error.status !== undefined ? 'bin/board could not read or store the data (see above)' : error.name}`);
    process.exit(1);
  }
}

// Run as the refresh (connect.mjs and the tests import it instead); a folder reached by a link counts as itself.
const asCommand = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (asCommand) await main('refresh', refresh);
