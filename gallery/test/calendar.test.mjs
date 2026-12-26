// The calendar starter: its script reads stand-in calendar files (gallery/test/calendar-files/) into
// single events (a weekly rule with an exception, a moved and a cancelled occurrence, rules that
// end, monthly rules by weekday, all-day and multi-day events, three named zones and one a file
// describes itself across their changes of summer time, a floating time, text with control
// characters and a script tag), fetches by the rules of a tile's fetch from a stand-in https server
// (a 10 MB file, a web page, redirects to a private address and to plain http), keeps a calendar's
// last events when it cannot be read, and talks the connect protocol on the command line with a
// stand-in bin/board. Then the tile in a browser: the agenda in the viewer's time zone, all-day
// events first, a calendar's text as text only, what could not be read, renaming and removing.
//
// With SHOTS_DIR set, the browser part leaves pictures there: a board 1440 wide and a phone 390 wide.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  addressesOf,
  calendarsOf,
  cleanText,
  eventsOf,
  fetchCalendar,
  isPublicAddress,
  LIMITS,
  mergeInto,
  normalizeAddress,
  readAll,
} from '../starters/calendar/refresh.mjs';
import { nowLinesOf } from '../../shell/src/rules/now-lines.ts';
import { closeBrowser, NOW, openBoard, starterExample, starterPage, tileFrame, until } from './harness.mjs';

after(closeBrowser);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILES = path.join(HERE, 'calendar-files');
const STARTER = path.join(HERE, '..', 'starters', 'calendar');
const file = (name) => fs.readFileSync(path.join(FILES, name), 'utf8');
const T0 = NOW.getTime(); // Friday 27 November 2026, 09:30 in Berlin
const read = (name, now = T0) => eventsOf(file(name), { now });
const brief = (events) => events.map((e) => `${e.start} ${e.title}`);

const temps = [];
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

describe('the calendar script reads iCal', () => {
  it('a weekly rule: an exception left out, an occurrence moved, one cancelled by its time in UTC', () => {
    const { events, cut } = read('weekly.ics');
    assert.equal(cut, 0);
    assert.deepEqual(brief(events), [
      '2026-11-23T09:00:00Z Team meeting',
      // 30 November is an exception; 7 December moved to the 8th at 14:00; 21 December is cancelled.
      '2026-12-08T13:00:00Z Team meeting (moved)',
      '2026-12-14T09:00:00Z Team meeting',
      '2026-12-28T09:00:00Z Team meeting',
      '2027-01-04T09:00:00Z Team meeting',
      '2027-01-11T09:00:00Z Team meeting',
      '2027-01-18T09:00:00Z Team meeting',
      '2027-01-25T09:00:00Z Team meeting',
    ]);
    assert.deepEqual(events[1], { start: '2026-12-08T13:00:00Z', end: '2026-12-08T13:30:00Z', allDay: false, title: 'Team meeting (moved)', place: 'Room 5' });
  });

  it('rules that end: by a count, by a day in UTC, and every other week on two days by a count', () => {
    const { events } = read('ending.ics');
    const of = (title) => events.filter((e) => e.title === title).map((e) => e.start);
    assert.deepEqual(of('Five mornings'), ['2026-11-25T07:00:00Z', '2026-11-26T07:00:00Z', '2026-11-27T07:00:00Z', '2026-11-28T07:00:00Z', '2026-11-29T07:00:00Z']);
    // The 19th is before the window (a week back); the 10th at 18:00 in Berlin is the rule's last.
    assert.deepEqual(of('Evening course'), ['2026-11-26T17:00:00Z', '2026-12-03T17:00:00Z', '2026-12-10T17:00:00Z']);
    assert.equal(events.find((e) => e.title === 'Evening course').end, '2026-11-26T18:30:00Z');
    assert.deepEqual(of('Every other week'), ['2026-11-24T07:00:00Z', '2026-11-26T07:00:00Z', '2026-12-08T07:00:00Z', '2026-12-10T07:00:00Z', '2026-12-22T07:00:00Z', '2026-12-24T07:00:00Z']);
  });

  it('monthly rules by weekday: the second Tuesday, the last Friday, the last workday, and the 31st only where there is one', () => {
    const { events } = read('monthly.ics');
    assert.deepEqual(brief(events), [
      "2026-11-27T15:00:00Z Month's end drinks",
      '2026-11-30 Last workday: send the report',
      '2026-12-08T18:00:00Z Club evening',
      "2026-12-25T15:00:00Z Month's end drinks",
      '2026-12-31 Last workday: send the report',
      '2026-12-31 Only in months with a 31st',
      '2027-01-12T18:00:00Z Club evening',
    ]);
  });

  it('all-day and multi-day events, a yearly birthday, a night across midnight, a floating time', () => {
    const { events } = read('all-day.ics');
    assert.deepEqual(events, [
      { start: '2026-11-27', end: '2026-11-28', allDay: true, title: "Lena's school trip" },
      { start: '2026-11-28T10:00:00', end: '2026-11-28T11:00:00', allDay: false, floating: true, title: 'Breakfast wherever we are' },
      { start: '2026-11-28T21:00:00Z', end: '2026-11-29T01:00:00Z', allDay: false, title: 'Night train' },
      { start: '2026-11-30', end: '2026-12-03', allDay: true, title: 'Grandma visits' },
      { start: '2026-12-05', end: '2026-12-06', allDay: true, title: 'Market day' },
      { start: '2026-12-24', end: '2026-12-25', allDay: true, title: "Sam's birthday" },
    ]);
  });

  it('three named zones and one the file describes itself, each across its change of summer time inside the window', () => {
    // 3 March 2026: the window reaches back to 24 February and on to 2 May.
    const { events } = read('zones.ics', Date.parse('2026-03-03T12:00:00Z'));
    const at = (title, ...days) => days.map((day) => events.find((e) => e.title === title && e.start.startsWith(day))?.start);
    // New York goes to summer time on 8 March: 09:00 is 14:00 UTC, then 13:00.
    assert.deepEqual(at('New York at nine', '2026-03-02', '2026-03-09'), ['2026-03-02T14:00:00Z', '2026-03-09T13:00:00Z']);
    // Berlin on 29 March: 08:00 UTC, then 07:00; so the zone Outlook describes by its rules.
    assert.deepEqual(at('Berlin at nine', '2026-03-23', '2026-03-30'), ['2026-03-23T08:00:00Z', '2026-03-30T07:00:00Z']);
    assert.deepEqual(at('Outlook at noon', '2026-03-23', '2026-03-30'), ['2026-03-23T11:00:00Z', '2026-03-30T10:00:00Z']);
    // Sydney leaves summer time on 5 April (a Mozilla TZID with its zone's name at the end): 22:00 UTC the day before, then 23:00.
    assert.deepEqual(at('Sydney at nine', '2026-03-29', '2026-04-05'), ['2026-03-29T22:00:00Z', '2026-04-05T23:00:00Z']);
    assert.ok(events.every((e) => e.start >= '2026-02-24' && e.start <= '2026-05-03'), 'only the window');
  });

  it('a calendar\'s text: control and hidden characters stripped, escapes read, folded lines joined, a script tag kept as text', () => {
    const [event] = read('text.ics').events;
    assert.equal(event.title, 'Party, at last [31m<script>parent.postMessage("x","*")</script>end');
    assert.equal(event.place, 'Line one Line two; with a very long folded line');
    assert.doesNotMatch(event.title, /[\u0000-\u001f\u007f​‮]/);
    assert.equal(cleanText(`${'x'.repeat(300)}`).length, LIMITS.text);
    assert.ok(cleanText('x'.repeat(300)).endsWith('…'));
    assert.equal(cleanText('a⁦b\u{E0041}c­d﻿e'), 'abcde');
  });

  it('keeps at most so many events of one calendar, the coming ones first, and says how many it left out', () => {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0'];
    for (let i = 0; i < 450; i++) {
      const t = new Date(T0 - 7 * 86_400_000 + 3_600_000 + i * 2 * 3_600_000).toISOString().replace(/[-:]/g, '').slice(0, 15);
      lines.push('BEGIN:VEVENT', `UID:many-${i}`, `DTSTART:${t}Z`, `SUMMARY:Event ${i}`, 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    const { events, cut } = eventsOf(lines.join('\r\n'), { now: T0 });
    assert.equal(events.length, LIMITS.eventsPerCalendar);
    assert.equal(cut, 50);
    // Every coming one is kept (366); of the 84 past ones, the 34 latest.
    assert.equal(events.at(-1).title, 'Event 449');
    assert.ok(!events.some((e) => e.title === 'Event 0'));
  });

  it('a rule it does not expand shows once; a rule without an end stops at the window', () => {
    const text = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:h', 'DTSTART:20261127T100000Z', 'RRULE:FREQ=HOURLY', 'SUMMARY:Hourly', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:d', 'DTSTART:19900101T060000Z', 'RRULE:FREQ=DAILY', 'SUMMARY:Daily since 1990', 'END:VEVENT', 'END:VCALENDAR'].join('\n');
    const { events } = eventsOf(text, { now: T0 });
    assert.deepEqual(events.filter((e) => e.title === 'Hourly').map((e) => e.start), ['2026-11-27T10:00:00Z']);
    const daily = events.filter((e) => e.title === 'Daily since 1990');
    assert.equal(daily[0].start, '2026-11-21T06:00:00Z');
    assert.equal(daily.at(-1).start, '2027-01-26T06:00:00Z');
  });
});

describe('the calendar script takes an address', () => {
  it('https and webcal, never http, credentials or a private address', () => {
    assert.equal(normalizeAddress('webcal://calendar.example.org/c/abc.ics'), 'https://calendar.example.org/c/abc.ics');
    assert.equal(normalizeAddress('  https://calendar.example.org/c.ics#x '), 'https://calendar.example.org/c.ics');
    for (const bad of ['http://calendar.example.org/c.ics', 'https://user:pw@calendar.example.org/c.ics', 'https://10.0.0.5/c.ics', 'https://[::1]/c.ics', 'https://127.0.0.1/', 'ftp://example.org/', 'not an address', `https://example.org/${'a'.repeat(2100)}`]) {
      assert.equal(normalizeAddress(bad), null, bad);
    }
    assert.equal(isPublicAddress('93.184.215.14'), true);
    assert.equal(isPublicAddress('2606:4700::1'), true);
    for (const closed of ['10.1.2.3', '172.20.0.1', '192.168.1.10', '100.64.0.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '0.0.0.0']) assert.equal(isPublicAddress(closed), false, closed);
  });
});

// ---------------------------------------------------------------- fetching from a stand-in server

describe('the calendar script fetches by the rules of a tile\'s fetch', () => {
  let server;
  let port;
  let cert;
  const seen = [];
  const HOSTS = { 'calendar.example.org': '127.0.0.1', 'intranet.example.org': '192.168.1.10' };
  const lookup = (name, options, callback) => {
    const address = HOSTS[name];
    if (!address) return callback(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }));
    callback(null, [{ address, family: 4 }]);
  };
  // The stand-in on this machine is the one address taken as public here.
  const allowAddress = (address) => address === '127.0.0.1' || isPublicAddress(address);
  const get = (pathname, options = {}) => fetchCalendar(`https://calendar.example.org:${port}${pathname}`, { lookup, allowAddress, ca: cert, ...options });

  before(async () => {
    const dir = tempDir('calendar-certs-');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '2', '-subj', '/CN=calendar.example.org', '-addext', 'subjectAltName=DNS:calendar.example.org,DNS:intranet.example.org'], { cwd: dir, stdio: 'ignore' });
    cert = fs.readFileSync(path.join(dir, 'cert.pem'));
    const big = Buffer.alloc(10 * 1024 * 1024, 'X');
    server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
      seen.push(req.url);
      const send = (status, type, body, headers = {}) => {
        res.writeHead(status, { 'content-type': type, ...headers });
        res.end(body);
      };
      switch (req.url) {
        case '/weekly.ics':
          return send(200, 'text/calendar; charset=utf-8', file('weekly.ics'));
        case '/big.ics':
          return send(200, 'text/calendar', Buffer.concat([Buffer.from('BEGIN:VCALENDAR\r\n'), big]));
        case '/big-unsaid.ics':
          // No length given: the bound is counted while it arrives.
          res.writeHead(200, { 'content-type': 'text/calendar' });
          res.write('BEGIN:VCALENDAR\r\n');
          return res.end(big);
        case '/page.html':
          return send(200, 'text/html; charset=utf-8', '<!doctype html><title>Sign in</title>');
        case '/page-as-calendar.ics':
          return send(200, 'text/calendar', '<!doctype html><html><body>Not here</body></html>');
        case '/to-intranet':
          return send(302, 'text/plain', '', { location: 'https://intranet.example.org/calendar.ics' });
        case '/to-private-ip':
          return send(301, 'text/plain', '', { location: 'https://10.0.0.7/calendar.ics' });
        case '/to-http':
          return send(302, 'text/plain', '', { location: `http://calendar.example.org:${port}/weekly.ics` });
        case '/to-weekly':
          return send(307, 'text/plain', '', { location: '/weekly.ics' });
        case '/loop':
          return send(302, 'text/plain', '', { location: '/loop' });
        case '/slow':
          return setTimeout(() => send(200, 'text/calendar', file('weekly.ics')), 2000);
        default:
          return send(404, 'text/plain', 'not here');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  after(() => new Promise((resolve) => (server ? server.close(resolve) : resolve())));

  it('reads a calendar, and follows a redirect to another public https address', async () => {
    const answer = await get('/weekly.ics');
    assert.equal(answer.ok, true);
    assert.equal(eventsOf(answer.text, { now: T0 }).events.length, 8);
    assert.equal((await get('/to-weekly')).ok, true);
  });

  it('a 10 MB file is too large, with its length said or not, and nothing of it is kept', async () => {
    assert.deepEqual(await get('/big.ics'), { ok: false, code: 'too_large' });
    assert.deepEqual(await get('/big-unsaid.ics'), { ok: false, code: 'too_large' });
  });

  it('a web page is not a calendar, also when it says it is one', async () => {
    assert.deepEqual(await get('/page.html'), { ok: false, code: 'not_calendar' });
    assert.deepEqual(await get('/page-as-calendar.ics'), { ok: false, code: 'not_calendar' });
  });

  it('a redirect to a private address is refused before anything is sent there; to plain http, or round in circles, too', async () => {
    const before = seen.length;
    assert.deepEqual(await get('/to-intranet'), { ok: false, code: 'not_public' });
    assert.deepEqual(await get('/to-private-ip'), { ok: false, code: 'not_public' });
    assert.deepEqual(await get('/to-http'), { ok: false, code: 'redirect' });
    assert.deepEqual(await get('/loop'), { ok: false, code: 'redirect' });
    // The stand-in saw only its own paths: one each, and the loop's four.
    assert.deepEqual(seen.slice(before), ['/to-intranet', '/to-private-ip', '/to-http', '/loop', '/loop', '/loop', '/loop']);
  });

  it('a name with a private address is not reached, nor a server that answers too slowly, nor an error status', async () => {
    assert.deepEqual(await fetchCalendar('https://intranet.example.org/calendar.ics', { lookup, ca: cert }), { ok: false, code: 'not_public' });
    // Without the tests' allowance, the stand-in on this machine is not public either.
    assert.deepEqual(await fetchCalendar(`https://calendar.example.org:${port}/weekly.ics`, { lookup, ca: cert }), { ok: false, code: 'not_public' });
    assert.deepEqual(await get('/slow', { timeoutMs: 300 }), { ok: false, code: 'timeout' });
    assert.deepEqual(await get('/nothing.ics'), { ok: false, code: 'http', status: 404 });
  });
});

// ---------------------------------------------------------------- what a refresh stores

describe('the data a refresh stores', () => {
  const NAMED = { calendars: [{ id: 'c1', name: 'Family' }, { id: 'c2', name: 'Work' }, { id: 'c3', name: 'Club' }], events: [{ calendar: 'c2', start: '2026-11-26', end: '2026-11-27', allDay: true, title: 'Read before' }] };
  const ADDRESSES = [{ id: 'c1', url: 'https://calendar.example.org/family.ics' }, { id: 'c2', url: 'https://calendar.example.org/work.ics' }, { id: 'c9', url: 'https://calendar.example.org/old.ics' }];
  const fetcher = async (url) => (url.endsWith('family.ics') ? { ok: true, text: file('all-day.ics') } : { ok: false, code: 'too_large' });

  it('each calendar read gets its events; one that could not be read keeps its last ones and says why; one without an address says so; an address of a removed calendar goes', async () => {
    const { data, addresses } = await readAll({ data: NAMED, addresses: ADDRESSES, now: T0, fetcher });
    assert.deepEqual(addresses.map((a) => a.id), ['c1', 'c2']);
    const iso = new Date(T0).toISOString();
    assert.deepEqual(data.calendars, [
      { id: 'c1', name: 'Family', readAt: iso, problem: null },
      { id: 'c2', name: 'Work', readAt: null, problem: { code: 'too_large', since: iso } },
      { id: 'c3', name: 'Club', readAt: null, problem: { code: 'no_address', since: iso } },
    ]);
    assert.equal(data.events.filter((e) => e.calendar === 'c1').length, 6);
    assert.deepEqual(data.events.filter((e) => e.calendar === 'c2').map((e) => e.title), ['Read before']);
    assert.deepEqual(data.setup, { add: true });
    // The next failure keeps the time it began.
    const again = await readAll({ data, addresses, now: T0 + 1_800_000, fetcher });
    assert.equal(again.data.calendars[1].problem.since, iso);
  });

  it('what the person changed meanwhile wins: a new name, a calendar removed', async () => {
    const { data } = await readAll({ data: NAMED, addresses: ADDRESSES, now: T0, fetcher });
    const meanwhile = { ...NAMED, calendars: [{ id: 'c1', name: 'Home' }, { id: 'c3', name: 'Club' }] };
    const merged = mergeInto(meanwhile, data);
    assert.deepEqual(merged.calendars.map((c) => `${c.id} ${c.name}`), ['c1 Home', 'c3 Club']);
    assert.ok(merged.events.every((e) => e.calendar !== 'c2'));
  });

  it('an example names no calendar, a secret of another shape no address, and a name is cleaned', () => {
    assert.deepEqual(calendarsOf({ example: true, calendars: [{ id: 'c1', name: 'Family' }] }), []);
    assert.deepEqual(addressesOf('https://calendar.example.org/c.ics'), []);
    assert.deepEqual(addressesOf(JSON.stringify([{ id: 'c1', url: 'http://calendar.example.org/c.ics' }, { id: 'c2', url: 'https://calendar.example.org/c.ics' }])), [{ id: 'c2', url: 'https://calendar.example.org/c.ics' }]);
    assert.equal(calendarsOf({ calendars: [{ id: 'c1', name: 'Fam‮ily\u0000' }] })[0].name, 'Family');
  });
});

// ---------------------------------------------------------------- the script on the command line

/** A workspace in a temporary folder: the scripts as a taker gets them, the account's language (BOARD_LANGUAGE, as the runner gives it), and a stand-in bin/board that keeps data and the secret in files. */
function workspace(lang, data) {
  const dir = tempDir('calendar-workspace-');
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'widgets', 'calendar'), { recursive: true });
  for (const file of ['refresh.mjs', 'connect.mjs']) {
    fs.writeFileSync(path.join(dir, 'widgets', 'calendar', file), fs.readFileSync(path.join(STARTER, file), 'utf8'), { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
  fs.writeFileSync(
    path.join(dir, 'bin', 'board'),
    `const fs = require('fs'); const path = require('path');
const [cmd, sub, name] = process.argv.slice(2); const here = path.join(__dirname, '..');
const log = (line) => fs.appendFileSync(path.join(here, 'calls.txt'), line + '\\n');
if (cmd === 'data' && sub === 'get') { log('data get ' + name); process.stdout.write(fs.readFileSync(path.join(here, 'data.json'), 'utf8')); }
else if (cmd === 'data' && sub === 'set') { log('data set ' + name); fs.writeFileSync(path.join(here, 'data.json'), fs.readFileSync(0, 'utf8')); }
else if (cmd === 'secret' && sub === 'update') { log('secret update ' + name); fs.writeFileSync(path.join(here, 'secret.txt'), fs.readFileSync(0, 'utf8')); }
else { process.exit(2); }
`,
  );
  // bin/board is run with node by the script; a package.json makes it CommonJS whatever is around.
  fs.writeFileSync(path.join(dir, 'bin', 'package.json'), '{"type":"commonjs"}');
  return {
    dir,
    lang,
    data: () => JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8')),
    calls: () => (fs.existsSync(path.join(dir, 'calls.txt')) ? fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').trim().split('\n') : []),
    secret: () => (fs.existsSync(path.join(dir, 'secret.txt')) ? fs.readFileSync(path.join(dir, 'secret.txt'), 'utf8') : null),
  };
}

/** Runs the refresh or the connect script ("add"); `lines` answer its need-code steps, one by one. */
function run(ws, command, { env = {}, lines = [] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ws.dir, 'widgets', 'calendar', command === 'add' ? 'connect.mjs' : 'refresh.mjs')], { env: { PATH: process.env.PATH, BOARD_LANGUAGE: ws.lang, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const steps = [];
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk;
      let nl;
      while ((nl = out.indexOf('\n')) !== -1) {
        const step = JSON.parse(out.slice(0, nl));
        out = out.slice(nl + 1);
        steps.push(step);
        if (step.step === 'need-code') child.stdin.write(`${lines.shift() ?? ''}\n`);
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => (err += chunk));
    child.on('close', (code) => resolve({ code, steps, err }));
  });
}

describe('the calendar script on the command line', () => {
  it('a refresh leaves the gallery\'s example alone until a calendar is added', async () => {
    const example = starterExample('calendar', 'en');
    const ws = workspace('en', example);
    const result = await run(ws, 'refresh');
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(ws.calls(), ['data get calendar']);
    assert.deepEqual(ws.data(), example);
  });

  it('a refresh: a calendar without a usable address says so, and an address of a removed one leaves the secret', async () => {
    const ws = workspace('en', { calendars: [{ id: 'c1', name: 'Family' }], events: [] });
    const secret = JSON.stringify([{ id: 'c4', url: 'https://calendar.example.org/old.ics' }]);
    const result = await run(ws, 'refresh', { env: { CALENDAR_ADDRESSES: secret } });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(JSON.parse(ws.secret()), []);
    assert.deepEqual(ws.data().calendars.map((c) => [c.id, c.name, c.problem?.code]), [['c1', 'Family', 'no_address']]);
    assert.deepEqual(ws.calls(), ['data get calendar', 'secret update CALENDAR_ADDRESSES', 'data get calendar', 'data set calendar']);
  });

  it('"Add a calendar" asks for the address, then the name, in the tile\'s language, and refuses what is not an https address', async () => {
    const ws = workspace('de', starterExample('calendar', 'de'));
    const result = await run(ws, 'add', { lines: ['http://calendar.example.org/family.ics', 'Familie'] });
    assert.equal(result.code, 1);
    assert.deepEqual(result.steps, [
      { step: 'need-code', label: 'Die private iCal-Adresse des Kalenders (https:// oder webcal://)' },
      { step: 'done', ok: false, message: 'Das ist keine https://- oder webcal://-Adresse. Drück noch einmal auf „Kalender hinzufügen“ und füg die private iCal-Adresse ein.' },
    ]);
    assert.equal(ws.secret(), null);
    const named = await run(ws, 'add', { lines: ['webcal://10.1.1.1/family.ics'] });
    assert.equal(named.steps.at(-1).ok, false);
  });

  it('"Add a calendar" refuses a sixth calendar and one without a name, and says nothing of the address', async () => {
    const five = { calendars: [1, 2, 3, 4, 5].map((n) => ({ id: `c${n}`, name: `Calendar ${n}` })), events: [] };
    const ws = workspace('en', five);
    const full = await run(ws, 'add', { lines: ['https://calendar.example.org/sixth.ics', 'Sixth'] });
    assert.deepEqual(full.steps.map((s) => s.step), ['need-code', 'need-code', 'done']);
    assert.equal(full.steps[1].label, 'A name for this calendar, such as Family or Work');
    assert.deepEqual(full.steps.at(-1), { step: 'done', ok: false, message: 'The tile keeps five calendars at most. Remove one in the tile first.' });
    const unnamed = await run(ws, 'add', { lines: ['https://calendar.example.org/sixth.ics', ' ​ '] });
    assert.deepEqual(unnamed.steps.at(-1), { step: 'done', ok: false, message: 'The calendar needs a name. Press “Add a calendar” again.' });
    for (const r of [full, unnamed]) assert.doesNotMatch(JSON.stringify(r.steps) + r.err, /sixth\.ics/);
    assert.equal(ws.secret(), null);
  });
});

// ---------------------------------------------------------------- the tile in a browser

const SHOTS = process.env.SHOTS_DIR;
const PHONE = { width: 358, height: 4 * 88 + 3 * 16 - 44 - 2 };

/** The tile's data from the stand-in files, as a refresh would store it. */
async function storedData() {
  const files = { c1: 'all-day.ics', c2: 'weekly.ics', c3: 'text.ics' };
  const addresses = Object.keys(files).map((id) => ({ id, url: `https://calendar.example.org/${id}.ics` }));
  const data = { calendars: [{ id: 'c1', name: 'Family' }, { id: 'c2', name: 'Work' }, { id: 'c3', name: 'Invitations' }], events: [] };
  const fetcher = async (url) => ({ ok: true, text: file(files[url.match(/(c\d)\.ics$/)[1]]) });
  return (await readAll({ data, addresses, now: T0, fetcher })).data;
}

const agendaOf = (board) =>
  board.frame('w').evaluate(() =>
    [...document.querySelectorAll('.day')].map((d) => [d.querySelector('h3').textContent, ...[...d.querySelectorAll('li')].map((li) => li.innerText.replace(/\s+/g, ' ').trim())]),
  );

describe('the calendar tile', () => {
  it('shows today and the coming days in the viewer\'s zone, all-day events first, the calendar\'s name small, a stranger\'s text as text', async (t) => {
    const data = await storedData();
    const size = tileFrame({ w: 4, h: 4 });
    const board = await openBoard({ w: { html: starterPage('calendar', 'en'), data, ...size } });
    if (!board) return t.skip('no Chromium');
    try {
      const days = await agendaOf(board);
      assert.deepEqual(days[0], [
        'Today, Fri 27 Nov',
        'All day Lena\'s school trip Family',
        '16:00 17:00 Party, at last [31m<script>parent.postMessage("x","*")</script>end Line one Line two; with a very long folded line Invitations',
      ]);
      assert.deepEqual(days[1], [
        'Tomorrow, Sat 28 Nov',
        '10:00 11:00 Breakfast wherever we are Family',
        '22:00 → Night train Family',
      ]);
      assert.deepEqual(days[2], ['Sunday 29 November', '→ 02:00 Night train Family']);
      assert.deepEqual(days[3], ['Monday 30 November', 'All day Day 1 of 3 Grandma visits Family']);
      assert.equal(days[5][0], 'Wednesday 2 December');
      // The script tag is text: no element was made of it, and nothing was posted.
      assert.equal(await board.frame('w').evaluate(() => document.querySelectorAll('#agenda script, #agenda *[onclick]').length), 0);
      assert.deepEqual(await board.problems(), []);
      assert.match(await board.frame('w').evaluate(() => document.getElementById('foot').textContent), /^Refreshed 09:30$/);
      if (SHOTS) await board.frame('w').locator('body').screenshot({ path: path.join(SHOTS, 'calendar-tile-1440.png') });
    } finally {
      await board.close();
    }
  });

  it('says in Now the next three events that begin at a time, from two hours before each begins, never the example', async (t) => {
    // Now is 09:30 in Berlin (08:30 UTC).
    const calendars = [{ id: 'c1', name: 'Work', readAt: '2026-11-27T08:00:00Z', problem: null }];
    const events = [
      { calendar: 'c1', start: '2026-11-27', end: '2026-11-28', allDay: true, title: 'School trip' },
      { calendar: 'c1', start: '2026-11-27T08:00:00Z', end: '2026-11-27T09:00:00Z', allDay: false, title: 'Begun already' },
      { calendar: 'c1', start: '2026-12-01T11:00:00Z', end: '2026-12-01T12:00:00Z', allDay: false, title: 'Dentist' },
      { calendar: 'c1', start: '2026-11-27T09:00:00Z', end: '2026-11-27T09:15:00Z', allDay: false, title: 'Team stand-up', place: 'Room 3' },
      { calendar: 'c1', start: '2026-11-27T13:00:00Z', end: '2026-11-27T14:00:00Z', allDay: false, title: 'Review\u0007 of the plan' },
      { calendar: 'c1', start: '2026-11-28T09:00:00', end: '2026-11-28T10:00:00', allDay: false, floating: true, title: 'Breakfast' },
    ];
    const board = await openBoard({ w: { html: starterPage('calendar', 'en'), data: { calendars, events, refreshedAt: '2026-11-27T08:00:00Z' }, view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    const lastSaid = async () => (await board.log()).now.at(-1)?.lines;
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const lines = await lastSaid();
      assert.deepEqual(lines, [
        { text: 'Team stand-up at 10:00', from: '2026-11-27T07:00:00.000Z', until: '2026-11-27T09:00:00.000Z' },
        { text: 'Review of the plan at 14:00', from: '2026-11-27T11:00:00.000Z', until: '2026-11-27T13:00:00.000Z' },
        { text: 'Breakfast at 09:00', from: '2026-11-28T06:00:00.000Z', until: '2026-11-28T08:00:00.000Z' },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      // The gallery's example says nothing; nor does a calendar with nothing at a time ahead.
      await board.frame('w').evaluate(([calendars, events]) => board.setData({ example: true, calendars, events }), [calendars, events]);
      await until(async () => JSON.stringify(await lastSaid()) === '[]', { message: 'no lines for the example' });
      await board.frame('w').evaluate(([calendars, events]) => board.setData({ calendars, events: events.slice(0, 2) }), [calendars, events]);
      await until(async () => (await board.log()).now.length >= 3, { message: 'said again' });
      assert.deepEqual(await lastSaid(), []);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says its lines in German', async (t) => {
    const data = { calendars: [{ id: 'c1', name: 'Familie', readAt: null, problem: null }], events: [{ calendar: 'c1', start: '2026-11-27T14:00:00Z', end: '2026-11-27T15:00:00Z', allDay: false, title: 'Zahnarzt' }] };
    const board = await openBoard({ w: { html: starterPage('calendar', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      assert.deepEqual((await board.log()).now.at(-1).lines.map((line) => line.text), ['Zahnarzt um 15:00']);
    } finally {
      await board.close();
    }
  });

  it('in another zone the same events move: New York sees the meeting at 04:00', async (t) => {
    const data = await storedData();
    const board = await openBoard({ w: { html: starterPage('calendar', 'en'), data, width: 500, height: 600 } }, { timeZone: 'America/New_York' });
    if (!board) return t.skip('no Chromium');
    try {
      const days = await agendaOf(board);
      const monday = days.find((d) => d[0] === 'Monday 14 December');
      assert.deepEqual(monday, ['Monday 14 December', '04:00 04:30 Team meeting Room 3 Work']);
      // A floating time stays at its wall time.
      assert.ok(days.find((d) => d[0].startsWith('Tomorrow')).includes('10:00 11:00 Breakfast wherever we are Family'));
    } finally {
      await board.close();
    }
  });

  it('in the width of a gallery\'s card a time with AM or PM, the longest word for a whole day and which day of several it is stand whole', async (t) => {
    const cut = (board) => board.frame('w').evaluate(() => [...document.querySelectorAll('.when, .until')].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth).map((e) => e.textContent));
    for (const [lang, locale, evening] of [
      ['en', 'en-US', '10:00 PM'],
      ['de', 'de-DE', '22:00'],
    ]) {
      const board = await openBoard({ w: { html: starterPage('calendar', lang), data: await storedData(), width: 226, height: 460 } }, { locale });
      if (!board) return t.skip('no Chromium');
      try {
        assert.ok((await agendaOf(board)).flat().some((row) => row.startsWith(`${evening} → `)));
        assert.deepEqual(await cut(board), []);
      } finally {
        await board.close();
      }
    }
  });

  it('says which calendar could not be read and since when its events are, in German too', async (t) => {
    const data = await storedData();
    data.calendars[1] = { ...data.calendars[1], problem: { code: 'too_large', since: data.refreshedAt } };
    data.calendars[2] = { ...data.calendars[2], readAt: null, problem: { code: 'http', status: 404, since: data.refreshedAt } };
    for (const [lang, locale, expected] of [
      ['en', 'en-GB', ['Work could not be read: the file is larger than 4 MB. Shown as read at 09:30.', 'Invitations could not be read: its server answered with an error (404).']],
      ['de', 'de-DE', ['Arbeit ließ sich nicht lesen: Die Datei ist größer als 4 MB. Angezeigt wie gelesen um 09:30.', 'Einladungen ließ sich nicht lesen: Sein Server hat mit einem Fehler geantwortet (404).']],
    ]) {
      if (lang === 'de') data.calendars = data.calendars.map((c, i) => ({ ...c, name: ['Familie', 'Arbeit', 'Einladungen'][i] }));
      const board = await openBoard({ w: { html: starterPage('calendar', lang), data, ...tileFrame({ w: 4, h: 4 }) } }, { locale });
      if (!board) return t.skip('no Chromium');
      try {
        assert.deepEqual(await board.frame('w').evaluate(() => [...document.querySelectorAll('#notes .problem')].map((li) => li.textContent)), expected);
        if (lang === 'de' && SHOTS) await board.frame('w').locator('body').screenshot({ path: path.join(SHOTS, 'calendar-problems-de-1440.png') });
      } finally {
        await board.close();
      }
    }
  });

  it('renames and removes calendars in the tile: a removed one\'s events go at once', async (t) => {
    const data = await storedData();
    const board = await openBoard({ w: { html: starterPage('calendar', 'en'), data, ...tileFrame({ w: 4, h: 4 }) } });
    if (!board) return t.skip('no Chromium');
    try {
      const tile = board.locator('w');
      await tile.getByRole('button', { name: 'Calendars' }).click();
      await tile.getByRole('textbox', { name: 'Name of calendar 1' }).fill('Home');
      await tile.getByRole('button', { name: 'Remove Invitations' }).click();
      assert.equal(await tile.getByRole('button', { name: 'Keep Invitations' }).isVisible(), true);
      if (SHOTS) await board.frame('w').locator('body').screenshot({ path: path.join(SHOTS, 'calendar-sheet-1440.png') });
      await tile.getByRole('button', { name: 'Save' }).click();
      const stored = await board.stored();
      assert.deepEqual(stored.calendars.map((c) => `${c.id} ${c.name}`), ['c1 Home', 'c2 Work']);
      assert.ok(stored.events.every((e) => e.calendar !== 'c3'));
      assert.equal(stored.refreshedAt, data.refreshedAt);
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('sheet').hidden), true);
      assert.doesNotMatch(await board.frame('w').evaluate(() => document.body.innerText), /Party/);
    } finally {
      await board.close();
    }
  });

  it('without a calendar says where the address is; a viewer sees no controls; on a phone it reads from top to bottom', async (t) => {
    const board = await openBoard({ w: { html: starterPage('calendar', 'en'), data: null, ...tileFrame({ w: 4, h: 4 }) }, v: { html: starterPage('calendar', 'en'), widget: 'other', data: await storedData(), readOnly: true, ...PHONE } });
    if (!board) return t.skip('no Chromium');
    try {
      const help = await board.frame('w').evaluate(() => document.getElementById('help').innerText.split('\n').filter(Boolean));
      assert.deepEqual(help, [
        'Google Calendar: Settings, the calendar, “Secret address in iCal format”.',
        'Outlook.com: Settings, Calendar, Shared calendars, “Publish a calendar”, the ICS link.',
        'Nextcloud and other CalDAV servers: the calendar’s export or subscription link.',
        'iCloud: only a public link exists: anyone who has it can read the calendar.',
      ]);
      assert.equal(await board.frame('v').evaluate(() => getComputedStyle(document.getElementById('manage')).display), 'none');
      assert.equal(await board.frame('v').evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
      if (SHOTS) {
        await board.frame('w').locator('body').screenshot({ path: path.join(SHOTS, 'calendar-empty-1440.png') });
        await board.frame('v').locator('body').screenshot({ path: path.join(SHOTS, 'calendar-phone-390.png') });
      }
    } finally {
      await board.close();
    }
  });
});
