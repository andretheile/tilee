// The family month starter: reading a shift plan (an .xls and an .xlsx file, a page that calls
// itself .xls, a .csv, pasted rows; made-up plans in gallery/test/family-month-files/), finding its
// days, its month and a person's line in it; who can bring and collect beside every kind of shift,
// and what is suggested; a plan read in on the page, of which only the one person's shifts are
// stored; agreeing on days, also two people at once; asking who can take an open way; and Today's lines.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { nowLinesOf } from '../../shell/src/rules/now-lines.ts';
import { closeBrowser, openBoard, starterExample, starterPage, TODAY, until } from './harness.mjs';

const FILES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'family-month-files');
const EN = starterPage('family-month', 'en');
const example = (lang = 'en') => starterExample('family-month', lang);

after(closeBrowser);

// December 2026 of the made-up plans, day by day; "." is a day without an entry.
const DECEMBER = 'F F S S . . . N N N . FZA . S S F F F . . U U U U . . . F N N .';

// ---------------------------------------------------------------- an .xls file written by hand

const u16 = (...list) => list.flatMap((n) => [n & 255, (n >> 8) & 255]);
const u32 = (n) => [...u16(n & 0xffff), ...u16(Math.floor(n / 65536))];
const f64 = (n) => [...new Uint8Array(new Float64Array([n]).buffer)];
const latin = (text) => [...text].map((x) => x.charCodeAt(0));
const record = (type, body = []) => [...u16(type, body.length), ...body];
const label = (r, c, text) => record(0x204, [...u16(r, c, 0, text.length), 0, ...latin(text)]);
/** The records of a workbook with one sheet: `before` stand among the workbook's own, `cells` in the sheet. */
function workbook(cells, { before = [], version = 0x600 } = {}) {
  const sheet = [...record(0x809, u16(version, 0x10, 0, 0, 0, 0, 0, 0)), ...cells, ...record(0x0a)];
  const globals = (start) => [...record(0x809, u16(version, 5, 0, 0, 0, 0, 0, 0)), ...before, ...record(0x85, [...u32(start), 0, 0, 4, 0, ...latin('Plan')]), ...record(0x0a)];
  return [...globals(globals(0).length), ...sheet];
}
/** A file with `stream` under `name`, small enough to lie in the small sectors of 64 bytes. */
function xlsFile(stream, name = 'Workbook') {
  const END = 0xfffffffe;
  const sectors = [];
  const add = (bytes) => {
    const first = sectors.length;
    for (let i = 0; i < bytes.length; i += 512) sectors.push([...bytes.slice(i, i + 512), ...Array(512).fill(0)].slice(0, 512));
    return [first, sectors.length - first];
  };
  const chains = (counts, length) => {   // a table in which the parts follow one another
    const table = counts.flatMap(([first, n]) => Array.from({ length: n }, (_, i) => (i === n - 1 ? END : first + i + 1)));
    return [...table, ...Array(length - table.length).fill(0xffffffff)].flatMap(u32);
  };
  const entry = (title, type, child, start, length) => {
    const bytes = Array(128).fill(0);
    [...title].forEach((x, i) => { bytes[i * 2] = x.charCodeAt(0); });
    bytes.splice(64, 2, ...u16((title.length + 1) * 2));
    bytes[66] = type;
    bytes.splice(68, 12, ...u32(0xffffffff), ...u32(0xffffffff), ...u32(child));
    bytes.splice(116, 8, ...u32(start), ...u32(length));
    return bytes;
  };
  const small = Math.ceil(stream.length / 64);
  const data = add([...stream, ...Array(small * 64 - stream.length).fill(0)]);
  const miniTable = add(chains([[0, small]], Math.ceil(small / 128) * 128));
  const folder = add([...entry('Root Entry', 5, 1, data[0], small * 64), ...entry(name, 2, 0xffffffff, 0, stream.length)]);
  const table = sectors.length;
  sectors.push(chains([data, miniTable, folder, [table, 1]], 128));
  const head = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array(16).fill(0), ...u16(0x3e, 3, 0xfffe, 9, 6, 0, 0, 0), ...u32(0), ...u32(1), ...u32(folder[0]), ...u32(0), ...u32(4096),
    ...u32(miniTable[0]), ...u32(miniTable[1]), ...u32(END), ...u32(0), ...u32(table)];
  return Buffer.from([...head, ...Array(512 - head.length).fill(255), ...sectors.flat()]);
}

describe('the family month starter: reading a shift plan', () => {
  let board;
  before(async () => {
    board = await openBoard({ w: { html: EN, data: null } });
  });
  after(async () => {
    await board?.close();
  });
  /** The sheets of a file, or the code of what stops it. */
  const read = (bytes) => board.frame('w').evaluate(async (b64) => {
    try {
      return await readFile(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    } catch (error) {
      return error.code ?? String(error);
    }
  }, Buffer.from(bytes).toString('base64'));
  const file = (name) => fs.readFileSync(path.join(FILES, name));
  /** What a plan says of one name: `{ month, sure, wrong, lines, inside, from, codes }`. */
  const plan = (sheets, name, { fileName = '', today = TODAY, month } = {}) => board.frame('w').evaluate(([all, who, called, day, given]) => {
    const sheet = all.find((x) => findDays(x));
    if (!sheet) return null;
    const found = findDays(sheet);
    const at = monthOf(found, [sheet.name, ...sheet.rows.slice(0, 12).flat(), called], day);
    const use = given ?? at.month;
    const inside = !found.lines.includes(who);
    const entries = [...entriesOf(found, who, inside, use)];
    return { ...at, wrong: wrongWeekdays(found, use), lines: found.lines, inside: found.inside, from: entries[0]?.[0], codes: entries.map(([, code]) => code || '.').join(' ') };
  }, [sheets, name, fileName, today, month]);
  const pasted = (text) => board.frame('w').evaluate((x) => readText(x), text);

  it('reads an .xls file: numbered days, its month in the title, more texts than one record holds', async (t) => {
    if (!board) return t.skip('no Chromium');
    const sheets = await read(file('numbered-days.xls'));
    assert.deepEqual(sheets.map((x) => x.name), ['Plan', 'Legende'], 'the sheet put away is left out');
    // Every text of the long sheet is whole, in one byte a letter and in two.
    const long = sheets[1].rows.map((row) => row[0]);
    const expected = Array.from({ length: 260 }, (_, i) => `Hinweis ${i + 1}: ${(i % 3 ? 'Übergabe und Visite am Morgen, bitte pünktlich. ' : 'Teslim saati değişti → bitte lesen. ').repeat(1 + (i % 4))}`.trim());
    assert.deepEqual(long, expected);
    assert.equal(sheets[0].rows[10][2], '2026-11-20', 'a date is a date');
    const kim = await plan(sheets, 'Falk, Kim');
    assert.deepEqual({ ...kim, inside: 0 }, { month: '2026-12', sure: true, wrong: 0, lines: ['Okafor, Ada', 'Falk, Kim', 'Brandt, Jule', 'Yıldız, Eren', 'Müller, Töns', 'Stand'], inside: 0, from: '2026-12-01', codes: DECEMBER });
  });

  it('reads an .xlsx file: real dates over the ends of two months, on its second sheet', async (t) => {
    if (!board) return t.skip('no Chromium');
    const kim = await plan(await read(file('dates-across.xlsx')), 'Kim Falk');
    const english = DECEMBER.replaceAll('F ', 'E ').replaceAll('S', 'L').replace('FZA', 'off').replaceAll('U', 'AL');
    assert.equal(kim.month, '2026-12');
    assert.equal(kim.from, '2026-11-30');
    assert.equal(kim.codes, `E ${english} . . L`);
  });

  it('reads a plan with a day a row and the names in its cells: the duty is the entry', async (t) => {
    if (!board) return t.skip('no Chromium');
    const falk = await plan(await read(file('names-in-cells.xlsx')), 'Falk');
    assert.deepEqual(falk.lines, ['Frühdienst', 'Spätdienst', 'Nachtdienst', '24h-Dienst']);
    assert.deepEqual(falk.inside, ['Brandt', 'Falk', 'Okafor', 'Yıldız']);
    const duties = DECEMBER.split(' ').map((code, i) => (i === 12 ? '24h-Dienst' : { F: 'Frühdienst', S: 'Spätdienst', N: 'Nachtdienst' }[code] ?? '.'));
    assert.equal(falk.codes, duties.join(' '));
  });

  it('reads a page that calls itself .xls, and a .csv in the letters of Windows', async (t) => {
    if (!board) return t.skip('no Chromium');
    const page = await plan(await read(file('page.xls')), 'Falk, Kim');
    assert.deepEqual([page.month, page.sure, page.wrong, page.codes], ['2026-12', true, 0, DECEMBER]);
    const csv = await plan(await read(file('german.csv')), 'Kim Falk');
    assert.deepEqual(csv.lines, ['Müller; Töns', 'Kim Falk']);
    assert.equal(csv.codes.split(' ').slice(0, 8).join(' '), '07:00-15:30 07:00-15:30 13:00-21:30 13:00-21:30 . . . 21:00-07:30');
  });

  it('reads the other records of an .xls: numbers, formulas, texts in the cell, merged cells, a small file', async (t) => {
    if (!board) return t.skip('no Chromium');
    const rk = (n) => u32(((n << 2) | 2) >>> 0);
    const cells = [
      ...label(0, 0, 'Name'), ...record(0xbd, [...u16(0, 1), ...[1, 2, 3].flatMap((n) => [...u16(0), ...rk(n)]), ...u16(3)]),
      ...record(0x27e, [...u16(0, 4, 0), ...rk(4)]), ...record(0x203, [...u16(0, 5, 0), ...f64(5)]), ...record(0x06, [...u16(0, 6, 0), ...f64(6), ...Array(8).fill(0)]),
      ...label(1, 0, 'Kim'), ...record(0x06, [...u16(1, 1, 0), 0, 0, 0, 0, 0, 0, 255, 255, ...Array(8).fill(0)]), ...record(0x207, [...u16(2), 0, ...latin('F1')]),
      ...label(1, 2, 'N'), ...record(0xe5, u16(1, 1, 1, 2, 4)),
      ...record(0x203, [...u16(2, 0, 1), ...f64(46357)]), ...record(0x27e, [...u16(2, 1, 1), ...u32(((25 << 2) | 3) >>> 0)]),
    ];
    const dates = [...record(0xe0, u16(0, 0)), ...record(0xe0, u16(0, 14))];
    assert.deepEqual(await read(xlsFile(workbook(cells, { before: dates }))), [{ name: 'Plan', rows: [
      ['Name', 1, 2, 3, 4, 5, 6], ['Kim', 'F1', 'N', 'N', 'N', '', ''], ['2026-12-01', '06:00', '', '', '', '', ''],
    ] }]);
  });

  it('says what stops a file: a password, a format too old, no table, a broken one', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await read(xlsFile(workbook([], { before: record(0x2f, u16(1, 1, 1)) }))), 'fileLocked');
    assert.equal(await read(xlsFile(workbook([]), 'EncryptedPackage')), 'fileLocked');
    assert.equal(await read(xlsFile(workbook([], { version: 0x500 }), 'Book')), 'fileOld');
    assert.equal(await read(xlsFile(workbook([]), 'WordDocument')), 'fileUnknown');
    assert.equal(await read([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 3]), 'fileUnknown');
    assert.equal(await read([]), 'fileUnknown');
    for (const name of ['numbered-days.xls', 'dates-across.xlsx']) {
      const whole = file(name);
      for (const part of [0.1, 0.5, 0.9]) assert.match(String(await read(whole.subarray(0, Math.floor(whole.length * part)))), /^file(Broken|Unknown|Old)$|object/, `${name}, ${part} of it`);
      const wrong = Buffer.from(whole);
      for (let i = 40; i < wrong.length; i += 97) wrong[i] ^= 0x5a;
      const answer = await read(wrong);
      assert.ok(Array.isArray(answer) || /^file/.test(answer), `${name}, damaged: ${answer}`);
    }
  });

  it('finds the days where a plan is laid out otherwise', async (t) => {
    if (!board) return t.skip('no Chromium');
    const days = (from, to, text = (n) => n) => Array.from({ length: to - from + 1 }, (_, i) => text(from + i));
    // Two halves of a month under one another; running staff numbers beside the names are no days.
    const halves = [['', '', ...days(1, 15)], ...['Ada', 'Kim', 'Jule', 'Eren', 'Tom', 'Uli'].map((n, i) => [i + 1, n, ...days(1, 15, (d) => `${n[0]}${d}`)]), [],
      ['', '', ...days(16, 31)], ...['Ada', 'Kim', 'Jule', 'Eren', 'Tom', 'Uli'].map((n, i) => [i + 1, n, ...days(16, 31, (d) => `${n[0]}${d}`)])];
    const kim = await plan(await pasted(halves.map((row) => row.join('\t')).join('\n')), 'Kim', { month: '2026-12' });
    assert.deepEqual(kim.lines, ['Ada', 'Kim', 'Jule', 'Eren', 'Tom', 'Uli']);
    assert.equal(kim.codes, days(1, 31, (d) => `K${d}`).join(' '));
    // Planned and worked in two rows, the ward in every row: the row's own words tell them apart.
    const twice = [['Ward', 'Name', '', ...days(1, 7, (d) => `Tu ${d}`)], ['South', 'Kim', 'planned', ...'EELL'], ['South', 'Kim', 'worked', ...'EEEE'], ['South', 'Ada', 'planned', ...'NN'], ['South', 'Ada', 'worked', ...'NN']];
    assert.deepEqual((await plan(await pasted(twice.map((row) => row.join('\t')).join('\n')), 'Kim, planned')).lines, ['Kim, planned', 'Kim, worked', 'Ada, planned', 'Ada, worked']);
    // Two rows of one name are told apart by number; text without days is no plan.
    const same = [['', ...days(1, 6)], ['Kim', 'E'], ['Kim', 'L']];
    assert.deepEqual((await plan(await pasted(same.map((row) => row.join('\t')).join('\n')), 'Kim')).lines, ['Kim', 'Kim (2)']);
    assert.equal(await plan(await pasted('Kim\tAda\nE\tL'), 'Kim'), null);
  });

  it('finds the month: from its words, its file name, or its weekdays, and says where these do not fit', async (t) => {
    if (!board) return t.skip('no Chromium');
    const row = (title, weekdays) => pasted([[title], ['', ...Array.from({ length: 28 }, (_, i) => i + 1)], ['', ...(weekdays ? Array.from({ length: 28 }, (_, i) => weekdays[i % 7]) : [])], ['Kim', 'E']].map((r) => r.join('\t')).join('\n'));
    const month = async (sheets, options) => { const { month: m, sure, wrong } = await plan(sheets, 'Kim', options); return [m, sure, wrong]; };
    assert.deepEqual(await month(await row('Dienstplan März 2027')), ['2027-03', true, 0]);
    assert.deepEqual(await month(await row('Rota for January')), ['2027-01', true, 0], 'the January to come');
    assert.deepEqual(await month(await row('Plan'), { fileName: 'plan_2027-02.xls' }), ['2027-02', true, 0]);
    assert.deepEqual(await month(await row('Plan'), { fileName: 'Dienstplan 02.2027.xls' }), ['2027-02', true, 0]);
    // 1 December 2026 is a Tuesday, 1 January 2027 a Friday.
    assert.deepEqual(await month(await row('Plan', ['Fr', 'Sa', 'So', 'Mo', 'Di', 'Mi', 'Do'])), ['2027-01', false, 0]);
    assert.deepEqual(await month(await row('Plan', ['Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon'])), ['2026-12', false, 0]);
    assert.deepEqual(await month(await row('Plan')), ['2026-12', false, 0], 'nothing said: the next month');
    assert.deepEqual(await month(await row('Dezember 2026', ['Fr', 'Sa', 'So', 'Mo', 'Di', 'Mi', 'Do'])), ['2026-12', true, 28]);
  });

  it('knows an entry that says itself what it means, and guesses no other', async (t) => {
    if (!board) return t.skip('no Chromium');
    const guess = (codes) => board.frame('w').evaluate((list) => list.map(guessCode), codes);
    assert.deepEqual(await guess(['07:00-15:30', '7-15', '21.00 – 7.30 Uhr', '8 bis 16:30', 'T 07:00-19:00', '13-24', '08:00-08:00']), [
      { from: '07:00', to: '15:30' }, { from: '07:00', to: '15:00' }, { from: '21:00', to: '07:30' }, { from: '08:00', to: '16:30' }, { from: '07:00', to: '19:00' }, { from: '13:00', to: '00:00' }, { from: '08:00', to: '08:00' }]);
    assert.deepEqual(await guess(['frei', 'Urlaub', '-', 'FZA']), Array(4).fill({ off: true }));
    assert.deepEqual(await guess(['F', 'N', 'BD', 'K', '24h', '1', 'Rufdienst', 'x', 'X', '/']), Array(10).fill(null));
  });
});

describe('the family month starter: who brings, who collects', () => {
  let board;
  before(async () => {
    board = await openBoard({ w: { html: EN, data: null } });
  });
  after(async () => {
    await board?.close();
  });

  const DAY = { from: '09:00', to: '17:30' };
  const HOME = { ...DAY, home: true };
  const week = (...days) => [...days, null, null];
  const CODES = [['E', '07:00', '15:30'], ['L', '13:00', '21:30'], ['N', '20:45', '07:15'], ['D', '08:00', '08:00']].map(([code, from, to]) => ({ who: 'kim', code, from, to }));
  /** A family: Kim with `shifts` from Monday 30 November on, Alex with the hours `alex` from Monday to Friday. */
  const family = (shifts, alex, more = {}) => ({
    people: [{ id: 'kim', name: 'Kim', plan: 'shifts', way: 20 }, { id: 'alex', name: 'Alex', plan: 'week', way: 20, week: week(...alex) }, { id: 'rosa', name: 'Rosa', plan: 'ask' }],
    codes: CODES, rosters: [{ who: 'kim', from: '2026-11-30', codes: shifts }], ...more,
  });
  const reached = (data, who, date, kind) => board.frame('w').evaluate(([d, w, day, k]) => {
    const p = parts(d);
    const { ok, at, night, unknown } = reach(p, p.people.find((x) => x.id === w), day, k);
    return unknown ? 'unknown' : ok ? `${hhmm(at)}${night ? ' after a night' : ''}` : 'no';
  }, [data, who, date, kind]);
  /** The days from `from` on in short: "alex kim", "nobody" where nobody can, "?" without a plan, "-" where the child does not go. */
  const planned = (data, from, n) => board.frame('w').evaluate(([d, first, count]) => {
    const p = parts(d);
    const days = [0, 1, 2].flatMap((i) => planMonth(p, monthAfter(first.slice(0, 7), i)));
    const way = (w) => (w.wait ? '?' : w.against ? `${w.who.id} cannot` : w.open ? 'nobody' : w.who.id + (w.agreed ? '!' : ''));
    return days.filter((x) => x.date >= first).slice(0, count).map((x) => (x.goes ? `${way(x.bring)} ${way(x.collect)}` : '-') + (x.gap ? ` alone ${hhmm(x.gap.from)}-${hhmm(x.gap.to)}` : ''));
  }, [data, from, n]);

  it('knows beside every kind of shift when someone can bring and collect', async (t) => {
    if (!board) return t.skip('no Chromium');
    const mon = '2026-11-30';
    const tue = '2026-12-01';
    const can = async (code, date = mon) => [await reached(family([code, ''], [DAY, DAY, DAY, DAY, DAY]), 'kim', date, 'bring'), await reached(family([code, ''], [DAY, DAY, DAY, DAY, DAY]), 'kim', date, 'collect')];
    assert.deepEqual(await can('E'), ['no', '16:00']);
    assert.deepEqual(await can('L'), ['08:00', 'no']);
    assert.deepEqual(await can('N'), ['08:00', '16:00']);
    assert.deepEqual(await can('N', tue), ['08:00 after a night', '16:00'], 'the morning after it');
    assert.deepEqual(await can('D'), ['07:40', 'no'], '24 hours from 8: just before it');
    assert.deepEqual(await can('D', tue), ['08:20 after a night', '16:00']);
    assert.deepEqual(await can(''), ['08:00', '16:00'], 'a day off');
    assert.deepEqual(await can(null), ['unknown', 'unknown']);
    assert.deepEqual(await can('Z'), ['unknown', 'unknown'], 'a code nobody explained');
    const own = (hours, kind, way = 20) => reached({ people: [{ id: 'a', name: 'A', plan: 'week', way, week: week(hours, null, null, null, null) }] }, 'a', mon, kind);
    assert.equal(await own({ from: '08:15', to: '16:00' }, 'bring'), '07:55', 'as late as the way allows');
    assert.equal(await own({ from: '08:15', to: '16:00' }, 'collect'), '16:20', 'as early as the way allows');
    assert.equal(await own({ from: '08:15', to: '16:00' }, 'collect', 45), 'no', 'after the nursery closed');
    assert.equal(await own({ from: '07:00', to: '19:00', home: true }, 'collect'), '16:00', 'out of the house from home');
    assert.equal(await reached(family([null], [DAY]), 'rosa', mon, 'collect'), '16:00', 'who helps out is asked');
  });

  it('suggests who can, takes turns, and sees where nobody can', async (t) => {
    if (!board) return t.skip('no Chromium');
    const off = await planned(family(['', '', '', '', ''], [null, null, null, null, null]), '2026-11-30', 5);
    const count = (who) => off.join(' ').split(' ').filter((x) => x === who).length;
    assert.deepEqual([count('kim'), count('alex')], [5, 5], `both free: ${off}`);
    // Late for Kim and Alex in the office: Kim brings, nobody collects; from home Alex can.
    assert.deepEqual(await planned(family(['L', 'L', 'E'], [DAY, HOME, DAY]), '2026-11-30', 3), ['kim nobody', 'kim alex', 'alex kim']);
    // After a night only where there is nobody else.
    assert.deepEqual(await planned(family(['N', '', ''], [HOME, HOME, { from: '07:00', to: '17:30' }]), '2026-11-30', 2), ['alex kim', 'alex kim']);
    assert.deepEqual(await planned(family(['N', ''], [HOME, { from: '07:00', to: '17:30' }]), '2026-12-01', 1), ['kim kim alone 06:40-07:35']);
    // Only Kim can collect, so Alex brings, although both could.
    assert.deepEqual(await planned(family(['', ''], [{ from: '11:00', to: '18:00' }]), '2026-11-30', 1), ['alex kim']);
    // No plan yet: no suggestion is made up, and what was agreed on stands.
    const waits = family(['E'], [DAY, HOME, HOME], { days: [{ date: '2026-12-02', bring: 'alex', collect: 'rosa' }] });
    assert.deepEqual(await planned(waits, '2026-11-30', 3), ['alex kim', '? ?', 'alex! rosa!']);
  });

  it('leaves out weekends and closed days, and keeps what was agreed on when a new plan speaks against it', async (t) => {
    if (!board) return t.skip('no Chromium');
    const data = family(['E', 'E', 'E', 'E', 'L', 'L', '', 'E'], [HOME, HOME, HOME, DAY, DAY], {
      closed: [{ from: '2026-12-02', to: '2026-12-02' }], days: [{ date: '2026-12-01', none: true }, { date: '2026-12-03', bring: 'kim', collect: 'rosa' }, { date: '2026-12-04', bring: 'alex', collect: 'rosa' }],
    });
    assert.deepEqual(await planned(data, '2026-11-30', 8), ['alex kim', '-', '-', 'kim cannot rosa!', 'alex! rosa!', '-', '-', 'alex kim']);
  });

  it('sees when nobody is at home, also at night and on a day the nursery is closed', async (t) => {
    if (!board) return t.skip('no Chromium');
    const late = { from: '14:00', to: '22:00' };
    // Kim starts the night at 20:45, 20 minutes away; Alex is back at 22:20.
    assert.deepEqual(await planned(family(['N', ''], [late, HOME]), '2026-11-30', 1), ['alex kim alone 20:25-22:20']);
    assert.deepEqual(await planned(family(['E', ''], [DAY, HOME], { closed: [{ from: '2026-11-30' }] }), '2026-11-30', 1), ['- alone 08:40-15:50']);
    assert.deepEqual(await planned(family(['E', ''], [HOME, HOME], { closed: [{ from: '2026-11-30' }] }), '2026-11-30', 1), ['-']);
  });

  it('takes other hours of a single day before the plan', async (t) => {
    if (!board) return t.skip('no Chromium');
    const data = family(['L', 'L'], [DAY, DAY], { days: [{ date: '2026-11-30', work: [{ who: 'alex', from: '07:00', to: '15:00' }] }, { date: '2026-12-01', work: [{ who: 'kim', off: true }] }] });
    assert.deepEqual(await planned(data, '2026-11-30', 2), ['kim alex', 'alex kim']);
  });

  it('finds the days for bread: someone at home long enough, and again the next morning', async (t) => {
    if (!board) return t.skip('no Chromium');
    const fits = (data, activity) => board.frame('w').evaluate(([d, a]) => daysFor(parts(d), a, '2026-11-30', 9).map((x) => `${x.date} ${hhmm(x.from)}${x.next === undefined ? '' : ` ${hhmm(x.next)}`}`), [data, activity]);
    const data = family(['E', 'E', 'L', '', 'E', '', ''], [DAY, HOME, DAY, DAY, { from: '08:00', to: '16:00' }]);
    // Tuesday Alex is at home all day; Wednesday morning Kim is, before the late shift. Thursday Kim is
    // off, but nobody is there on Friday morning; Saturday both, and Sunday morning too.
    assert.deepEqual(await fits(data, { hours: 9, next: 1.5 }), ['2026-12-01 07:00 07:00', '2026-12-05 07:00 07:00']);
    assert.deepEqual(await fits(data, { hours: 9, next: 0 }), ['2026-12-01 07:00', '2026-12-03 07:00', '2026-12-05 07:00', '2026-12-06 07:00']);
  });
});

describe('the family month starter: on the page', () => {
  const file = (name) => path.join(FILES, name);
  const KIM = { id: 'pp_kimKKKKKKKKKKKKKK', name: 'Kim' };
  const ALEX = { id: 'pp_alexAAAAAAAAAAAAA', name: 'Alex' };
  const texts = (board, frame = 'w') => board.log().then((log) => log.now.filter((x) => x.frame === frame).at(-1)?.lines);
  const row = (page, date) => page.locator(`.day[data-date="${date}"]`);

  it('reads a plan in: asks what its codes mean, stores one line of it and nobody else’s name', async (t) => {
    const data = example();
    const board = await openBoard({ w: { html: EN, data, width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#read').click();
      assert.equal(await page.locator('#r-who-field').isVisible(), false, 'one person has shifts');
      await page.locator('#r-file').setInputFiles(file('numbered-days.xls'));
      await page.locator('#r-check').waitFor();
      assert.equal(await page.locator('#r-row').inputValue(), 'lFalk, Kim', 'the only line with the name');
      assert.equal(await page.locator('#r-count').textContent(), '31 days, Tue 1 Dec to Thu 31 Dec');
      const line = (code) => page.locator('#r-codes .hours', { has: page.locator('b', { hasText: new RegExp(`^${code}\\d`) }) });
      // N and "off" are known from before or by themselves; F, S are new.
      assert.equal(await line('N').locator('select').inputValue(), 'work');
      assert.equal(await line('FZA').locator('select').inputValue(), 'off');
      await page.locator('#r-take').click();
      assert.match(await page.locator('#read-sheet .error').textContent(), /^F: /);
      assert.equal((await board.writes()).length, 0);
      await line('F').locator('select').selectOption('work');
      await line('F').locator('.from').fill('06:30');
      await line('F').locator('.to').fill('15:00');
      await line('S').locator('select').selectOption('work');
      await line('S').locator('.from').fill('13:00');
      await line('S').locator('.to').fill('21:30');
      await page.locator('#r-take').click();
      const stored = await board.stored();
      assert.equal(await page.locator('#read-sheet').isVisible(), false);
      assert.equal(await page.locator('#month').textContent(), 'December 2026');
      assert.match(await page.locator('#said').textContent(), /December is in/);
      const [roster] = stored.rosters;
      const at = (date) => roster.codes[Math.round((Date.parse(date) - Date.parse(roster.from)) / 86400000)];
      assert.equal(Array.from({ length: 31 }, (_, i) => at(`2026-12-${String(i + 1).padStart(2, '0')}`) || '.').join(' '), DECEMBER);
      assert.equal(at('2026-11-30'), 'E', 'the days before the plan stay');
      assert.deepEqual(stored.codes.find((c) => c.code === 'F'), { who: 'kim', code: 'F', from: '06:30', to: '15:00' });
      assert.equal(stored.people[0].rosterName, 'Falk, Kim');
      assert.doesNotMatch(JSON.stringify(stored), /Okafor|Brandt|Yıldız|Müller|Station|Hinweis/);
      // What was agreed on before stands; the new plan shows where it no longer goes.
      assert.deepEqual(stored.days.find((d) => d.date === '2026-12-01'), { date: '2026-12-01', bring: 'alex', collect: 'kim' });
      // The next plan knows its line and every code.
      await page.locator('#read').click();
      await page.locator('#r-file').setInputFiles(file('page.xls'));
      await page.locator('#r-take').waitFor();
      assert.equal(await page.locator('#r-row').inputValue(), 'lFalk, Kim');
      assert.deepEqual(await page.locator('#r-codes select').evaluateAll((list) => list.map((s) => s.value).includes('')), false);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('takes pasted rows, and says it where there are no days or no table', async (t) => {
    const board = await openBoard({ w: { html: EN, data: example(), width: 390, height: 760 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#read').click();
      await page.locator('#r-paste').click();
      await page.locator('#r-text').fill('Kim\tAda');
      assert.match(await page.locator('#read-sheet .error').textContent(), /^No days found/);
      await page.locator('#r-text').fill(`\t${Array.from({ length: 31 }, (_, i) => i + 1).join('\t')}\nAda\tE\nFalk\tE\tE\tL`);
      await page.locator('#r-found').waitFor();
      assert.equal(await page.locator('#read-sheet .error').isVisible(), false);
      assert.equal(await page.locator('#r-take').isVisible(), false, 'first the line is picked');
      await page.locator('#r-row').selectOption('lFalk');
      assert.equal(await page.locator('#r-month').inputValue(), '2026-12');
      await page.locator('#r-month').selectOption('2027-01');
      assert.equal(await page.locator('#r-count').textContent(), '31 days, Fri 1 Jan to Sun 31 Jan');
      await page.locator('#r-take').click();
      const { rosters } = await board.stored();
      assert.equal(rosters[0].codes.length, 70, '23 November to 31 January, without gaps in the list');
      await page.locator('#read').click();
      await page.locator('#r-file').setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\0\0') });
      await until(async () => /^This is no table/.test(await page.locator('#read-sheet .error').textContent()), { message: 'what is wrong with the file' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('takes a shift of 24 hours and one that ends at midnight, and asks what an "x" means', async (t) => {
    const data = example();
    data.codes.push({ who: 'kim', code: 'B', from: '16:00', to: '24:00' });   // as another writer may put midnight
    const board = await openBoard({ w: { html: EN, data, width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      const line = (code) => page.locator('#r-codes .hours').filter({ has: page.locator(`b[title="${code}"]`) });
      const times = async (code) => [await line(code).locator('.from').inputValue(), await line(code).locator('.to').inputValue()];
      await page.locator('#read').click();
      await page.locator('#r-paste').click();
      await page.locator('#r-text').fill(`Rota December 2026\n\t${Array.from({ length: 31 }, (_, i) => i + 1).join('\t')}\nKim\t08:00-08:00\t\t13-24\tx\tB\t0-24`);
      await page.locator('#r-take').waitFor();
      assert.deepEqual(await times('08:00-08:00'), ['08:00', '08:00']);
      assert.deepEqual(await times('13-24'), ['13:00', '00:00']);
      assert.deepEqual(await times('0-24'), ['00:00', '00:00']);
      assert.deepEqual(await times('B'), ['16:00', '00:00']);
      assert.equal(await line('x').locator('select').inputValue(), '', 'an "x" can be a day of work');
      await page.locator('#r-take').click();
      assert.match(await page.locator('#read-sheet .error').textContent(), /^x: /);
      await line('x').locator('select').selectOption('off');
      await page.locator('#r-take').click();
      const { codes } = await board.stored();
      assert.equal(await page.locator('#read-sheet').isVisible(), false, 'taken over');
      assert.deepEqual(codes.filter((c) => ['08:00-08:00', '13-24'].includes(c.code)).map((c) => [c.from, c.to]), [['08:00', '08:00'], ['13:00', '00:00']]);
      // At work from 8 to 8: Kim cannot collect that day, and comes home the next morning.
      assert.match(await row(page, '2026-12-01').innerText(), /Kim can’t: 08:00–08:00 \(24 h\)/);
      assert.match(await row(page, '2026-12-03').innerText(), /Kim: 13:00–00:00/);
      // The hours of one day take the same: twice the same time is 24 hours.
      await row(page, '2026-12-04').click();
      await page.locator('#d-hours select').first().selectOption('work');
      await page.locator('#d-hours .from').first().fill('09:00');
      await page.locator('#d-hours .to').first().fill('09:00');
      await page.locator('#d-save').click();
      assert.deepEqual((await board.stored()).days.find((d) => d.date === '2026-12-04').work, [{ who: 'kim', from: '09:00', to: '09:00' }]);
      assert.match(await row(page, '2026-12-04').innerText(), /Kim: 09:00–09:00 \(24 h\)/);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('agrees on the month at once and on a day by hand, and says what goes no longer', async (t) => {
    const board = await openBoard({ w: { html: EN, data: example(), width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#next').click();
      assert.match(await page.locator('#sum').textContent(), /^2 days open, \d+ to agree on, 4 days without a shift plan$/);
      await page.locator('#agree').click();
      await until(async () => /are agreed on/.test(await page.locator('#said').textContent()), { message: 'the days agreed on' });
      let stored = await board.stored();
      assert.equal(await page.locator('#agree').isVisible(), false);
      assert.equal(await page.locator('#sum').textContent(), '2 days open, 4 days without a shift plan');
      const open = stored.days.find((d) => d.date === '2026-12-03');
      assert.deepEqual(open, { date: '2026-12-03', bring: 'kim' }, 'nobody can collect that day');
      assert.deepEqual(stored.plan.find((d) => d.date === '2026-12-03'), { date: '2026-12-03', bring: 'kim', bringAt: '08:00', open: true });
      // The open day: Grandma collects, with sport and a note on it.
      await row(page, '2026-12-03').click();
      assert.equal(await page.locator('#d-collect .who', { hasText: 'Alex' }).locator('small').textContent(), 'At work: 09:00–17:30');
      await page.locator('#d-collect .who', { hasText: 'Grandma' }).click();
      await page.locator('#d-sport select').selectOption('other');
      await page.locator('#d-sport input').fill('Swim, 30 min');
      await page.locator('#d-note').fill('Bring the rain trousers');
      await page.locator('#d-save').click();
      stored = await board.stored();
      assert.deepEqual(stored.days.find((d) => d.date === '2026-12-03'), { date: '2026-12-03', bring: 'kim', collect: 'rosa', sport: [{ who: 'alex', when: 'other', text: 'Swim, 30 min' }], note: 'Bring the rain trousers' });
      assert.match(await row(page, '2026-12-03').getAttribute('aria-label'), /^Thu 3 Dec: Kim brings 08:00, Grandma collects 16:00\. Agreed\./);
      assert.ok(await row(page, '2026-12-03').evaluate((x) => x === document.activeElement), 'back on the day');
      // Kim has to work early after all: who brings has to be looked for again.
      await row(page, '2026-12-03').click();
      await page.locator('#d-hours .hours', { hasText: 'Kim' }).locator('select').selectOption('work');
      await page.locator('#d-hours .from').first().fill('07:00');
      await page.locator('#d-hours .to').first().fill('15:00');
      await page.locator('#d-save').click();
      await board.stored();
      assert.match(await row(page, '2026-12-03').getAttribute('aria-label'), /nobody can bring, Grandma collects 16:00.*Kim can’t: 07:00–15:00/);
      await row(page, '2026-12-03').click();
      await page.locator('#d-reset').click();
      assert.equal((await board.stored()).days.find((d) => d.date === '2026-12-03').bring, undefined);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('offers the days for bread and the ways with time for sport, and puts them there', async (t) => {
    const board = await openBoard({ w: { html: EN, data: example(), width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#next').click();
      const box = (title) => page.locator('.fits', { hasText: title }).locator('button');
      assert.equal(await box('Sourdough bread').first().textContent(), 'Fri 4 Dec 07:00, next morning 07:00');
      assert.equal(await box('Time for sport on the way, Alex').first().textContent(), 'Tue 1 Dec, 08:00–09:00');
      await box('Sourdough bread').first().click();
      await box('Time for sport').first().click();
      const { days } = await board.stored();
      assert.deepEqual(days.find((d) => d.date === '2026-12-04'), { date: '2026-12-04', activity: 'bread' }, 'who brings that day is not agreed on by it');
      assert.deepEqual(days.find((d) => d.date === '2026-12-01').sport, [{ who: 'alex', when: 'bring', text: 'Sport' }]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('shows what was put on a day once, also when two changes come back together', async (t) => {
    const board = await openBoard({ w: { html: EN, data: example(), width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#next').click();
      const box = (title) => page.locator('.fits', { hasText: title }).locator('button');
      const sports = async () => (await row(page, '2026-12-01').textContent()).split('Sport').length - 1;
      const queued = (n) => until(() => board.shell((x) => window.fakeShell.queued() === x, n), { message: `${n} on their way` });
      assert.equal(await sports(), 0);
      await board.shell(() => window.fakeShell.hold(true));
      await box('Time for sport').first().click();
      await queued(1);
      await box('Sourdough bread').first().click();
      await queued(2);
      assert.equal(await sports(), 1, 'shown at once');
      await board.shell(() => window.fakeShell.release());
      assert.equal((await board.stored()).days.find((d) => d.date === '2026-12-01').sport.length, 1);
      assert.equal(await sports(), 1, 'and not put there again over the stored day');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('keeps what two people agree on at the same moment', async (t) => {
    const data = example();
    const board = await openBoard({ kim: { html: EN, data, user: { id: 'kim', name: 'Kim' }, width: 758, height: 700 }, alex: { html: EN, data, user: { id: 'alex', name: 'Alex' }, width: 758, height: 700 } }, { viewport: { width: 800, height: 1450 } });
    if (!board) return t.skip('no Chromium');
    try {
      for (const [frame, date] of [['kim', '2026-12-10'], ['alex', '2026-12-11']]) {
        const page = board.locator(frame);
        await page.locator('#next').click();
        await row(page, date).click();
        await page.locator('#d-note').fill(frame);
      }
      await board.shell(() => window.fakeShell.hold(true));
      await board.locator('kim').locator('#d-save').click();
      await board.locator('alex').locator('#d-save').click();
      await until(() => board.shell(() => window.fakeShell.queued() === 2), { message: 'both writes on their way' });
      await board.shell(() => window.fakeShell.release());
      await until(async () => (await board.stored()).days.filter((d) => d.note).length === 2, { message: 'both days' });
      const { days } = await board.stored();
      assert.deepEqual(days.filter((d) => d.note).map((d) => [d.date, d.note, Boolean(d.bring && d.collect)]), [['2026-12-10', 'kim', true], ['2026-12-11', 'alex', true]]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('starts from nothing: a person, the nursery, a closed day, bread; and takes a person out again', async (t) => {
    const board = await openBoard({ w: { html: EN, data: null, width: 390, height: 760, people: { list: [KIM, ALEX], me: ALEX.id, owner: true } } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#start').click();
      await page.locator('#p-name').fill('Alex');
      await page.locator('#p-is').selectOption(ALEX.id);
      await page.locator('#p-week-rows .kind').nth(4).selectOption('off');
      await page.locator('#person-sheet [type=submit]').click();
      let stored = await board.stored();
      assert.equal(stored.people[0].is, ALEX.id);
      assert.deepEqual(stored.people[0].week, [...Array(4).fill({ from: '09:00', to: '17:00' }), null, null, null]);
      await page.locator('#settings').click();
      await page.locator('#s-people button', { hasText: 'Add person' }).click();
      await page.locator('#p-name').fill('Kim');
      await page.locator('#p-plan').selectOption('shifts');
      await page.locator('#person-sheet [type=submit]').click();
      await until(async () => (await page.locator('#s-people button').count()) === 3, { message: 'Kim among the people' });
      await page.locator('#s-close').fill('15:00');
      await page.locator('#settings-sheet [type=submit]').click();
      assert.match(await page.locator('#settings-sheet .error').textContent(), /must follow one another/);
      await page.locator('#s-close').fill('17:45');
      await page.locator('#s-closed-from').fill('2026-12-24');
      await page.locator('#s-task-add').click();
      await page.locator('#s-tasks input').first().fill('Sourdough bread');
      await page.locator('#settings-sheet [type=submit]').click();
      stored = await board.stored();
      assert.equal(stored.place.close, '17:45');
      assert.deepEqual(stored.closed, [{ from: '2026-12-24', to: '2026-12-24' }]);
      assert.deepEqual(stored.activities.map((a) => [a.name, a.hours, a.next]), [['Sourdough bread', 3, 0]]);
      await page.locator('#settings').click();
      await page.locator('#s-people button', { hasText: 'Kim' }).click();
      await page.locator('#p-delete').click();
      assert.equal((await board.stored()).people.length, 2, 'the first press asks');
      await page.locator('#p-delete').click();
      await until(async () => (await board.stored()).people.length === 1, { message: 'Kim taken out' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('shows what is agreed on also where a plan is still missing, and calls nobody missing there', async (t) => {
    const data = example();
    data.rosters[0].codes = data.rosters[0].codes.slice(0, 8);
    data.days = [{ date: '2026-12-01', bring: 'alex' }];
    const board = await openBoard({ w: { html: EN, data, width: 390, height: 760 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#next').click();
      assert.deepEqual(await row(page, '2026-12-01').locator('.slot').allInnerTexts().then((all) => all.map((x) => x.replace(/\s+/g, ' '))), ['A Alex 08:00', 'No shift plan yet']);
      assert.match(await row(page, '2026-12-02').innerText(), /No shift plan yet/);
      assert.doesNotMatch(await page.locator('#list').innerText(), /Nobody/);
      assert.match(await page.locator('#sum').textContent(), /^\d+ days without a shift plan$/);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('shows a viewer the month and lets them change nothing', async (t) => {
    const board = await openBoard({ w: { html: EN, data: example(), readOnly: true, width: 390, height: 760 } });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      for (const id of ['read', 'agree', 'settings']) assert.equal(await page.locator(`#${id}`).isVisible(), false, id);
      assert.ok(await row(page, '2026-11-30').isDisabled());
      await page.locator('#next').click();
      assert.equal(await page.locator('#month').textContent(), 'December 2026');
      assert.equal((await board.writes()).length, 0);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('asks who can take an open way: the board gets the question, and the first yes stands in the day, also of someone who is none of its people', async (t) => {
    const NEIGHBOUR = { id: 'pp_noorNNNNNNNNNNNNN', name: 'Noor' };
    const data = example();
    data.people = data.people.map((p) => (p.id === 'alex' ? { ...p, is: ALEX.id } : p));
    const people = { list: [KIM, ALEX, NEIGHBOUR], me: KIM.id, owner: true };
    const board = await openBoard({
      w: { html: EN, data, people, asks: { asks: [], can: true }, width: 758, height: 786 },
      looking: { html: EN, people: { ...people, me: NEIGHBOUR.id, owner: false }, readOnly: true, asks: { asks: [], can: false }, width: 390, height: 760 },
      page: { html: EN, readOnly: true, width: 390, height: 760 },
    });
    if (!board) return t.skip('no Chromium');
    const asked = () => board.log().then((log) => log.asks);
    const day = (date) => board.stored().then((d) => d.days.find((x) => x.date === date));
    const about = async (name, date) => row(board.locator(name), date).getAttribute('aria-label');
    try {
      const page = board.locator('w');
      for (const name of ['w', 'looking', 'page']) await board.locator(name).locator('#next').click();
      const buttons = (name) => board.locator(name).getByRole('button', { name: /^Ask who/ }).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
      assert.deepEqual(await buttons('w'), ['Ask who can collect: Thu 3 Dec', 'Ask who can collect: Thu 17 Dec']);
      assert.deepEqual([await buttons('looking'), await buttons('page')], [[], []]);
      await page.getByRole('button', { name: 'Ask who can collect: Thu 3 Dec' }).click();
      await until(async () => (await asked()).length === 1, { message: 'the board is asked for its window' });
      assert.deepEqual(await asked(), [{ frame: 'w', request: { text: 'Who can collect on Thursday 3 December at 16:00?', until: '2026-12-03T15:00:00.000Z', change: { list: 'days', id: '2026-12-03', set: { collect: '$person' } } }, refused: null }]);
      assert.deepEqual(await day('2026-12-03'), { date: '2026-12-03', id: '2026-12-03' }, 'the yes finds the day');
      assert.match(await about('w', '2026-12-03'), /nobody can collect/, 'and nothing else is said of it yet');
      const question = { id: 'ask_1', text: 'Who can collect on Thursday 3 December at 16:00?', answers: ['Yes', 'No'], need: 1, until: '2026-12-03T15:00:00.000Z', asked: 2, counts: [0, 1], named: [], change: { list: 'days', id: '2026-12-03' } };
      for (const name of ['w', 'looking']) {
        await board.shell(([frame, q]) => window.fakeShell.asks(frame, [q]), [name, question]);
        await until(async () => (await board.locator(name).locator('.asks').allTextContents()).includes('Asked who can collect: 1 of 2 answered'), { message: `asked, seen by ${name}` });
      }
      assert.deepEqual(await buttons('w'), ['Ask who can collect: Thu 17 Dec']);
      // The first yes, as the hub enters it.
      const yes = (date, who) => board.shell(([d, by]) => {
        const now = window.fakeShell.stored('starter');
        window.fakeShell.change('starter', { ...now, days: now.days.map((x) => (x.id === d ? { ...x, collect: by } : x)) }, null);
      }, [date, who]);
      await yes('2026-12-03', NEIGHBOUR.id);
      for (const name of ['w', 'looking']) await board.shell((frame) => window.fakeShell.asks(frame, []), name);
      await until(async () => /Noor collects 16:00/.test(await about('w', '2026-12-03')), { message: 'Noor collects' });
      assert.match(await about('looking', '2026-12-03'), /Noor collects 16:00/);
      assert.match(await about('page', '2026-12-03'), /Someone collects 16:00/, 'a page does not say who');
      // The day's form knows her, and keeps her when it is saved.
      await row(page, '2026-12-03').click();
      assert.equal(await page.locator('#d-collect .who', { hasText: 'Noor' }).locator('input').isChecked(), true);
      await page.locator('#d-note').fill('Bring the rain trousers');
      await page.locator('#d-save').click();
      await until(async () => (await day('2026-12-03')).note, { message: 'saved' });
      assert.equal((await day('2026-12-03')).collect, NEIGHBOUR.id);
      // Someone the tile has a name for is that person.
      await yes('2026-12-03', ALEX.id);
      await until(async () => /Alex can’t/.test(await about('w', '2026-12-03')), { message: 'Alex, whose hours speak against it' });
      assert.equal(await page.getByRole('button', { name: 'Ask who can collect: Thu 3 Dec' }).count(), 1, 'so it can be asked once more');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('asks without entering anything where it does not know its people, in German', async (t) => {
    const board = await openBoard({ w: { html: starterPage('family-month', 'de'), data: example('de'), asks: { asks: [], can: true }, width: 360, height: 588 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const page = board.locator('w');
      await page.locator('#next').click();
      await page.getByRole('button', { name: /^Fragen, wer abholen kann: Do\., 3\. Dez/ }).click();
      await until(async () => (await board.log()).asks.length === 1, { message: 'handed over' });
      assert.deepEqual((await board.log()).asks[0].request, { text: 'Wer kann am Donnerstag, 3. Dezember um 16:00 abholen?', until: '2026-12-03T15:00:00.000Z' });
      assert.deepEqual(await board.writes(), []);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says the next days in Today, from the evening before, to each person as "you"', async (t) => {
    const data = example();
    data.people = data.people.map((p) => ({ ...p, ...(p.id === 'kim' ? { is: KIM.id } : p.id === 'alex' ? { is: ALEX.id } : {}) }));
    const list = [KIM, ALEX];
    const frame = { html: EN, data, view: 'cover', width: 270, height: 254 };
    const board = await openBoard({ kim: { ...frame, people: { list, me: KIM.id, owner: true } }, alex: { ...frame, people: { list, me: ALEX.id } }, page: frame });
    if (!board) return t.skip('no Chromium');
    try {
      for (const name of ['kim', 'alex', 'page']) await until(() => texts(board, name), { message: `lines from ${name}` });
      const kim = await texts(board, 'kim');
      assert.deepEqual(nowLinesOf(kim), { lines: kim }, 'as the board takes them');
      assert.deepEqual(kim.map((x) => x.text), ['Fri: you bring 08:00, Alex collects 16:00', 'Nursery still open: Thu 3 Dec', 'Mon: Alex brings 08:00, you collect 16:00']);
      assert.deepEqual((await texts(board, 'alex')).map((x) => x.text)[2], 'Mon: you bring 08:00, Kim collects 16:00, run home', 'with their own sport');
      assert.deepEqual((await texts(board, 'page')).map((x) => x.text)[0], 'Fri: Kim brings 08:00, Alex collects 16:00');
      // Until the child is collected; Monday's from 19:30 on Sunday.
      assert.equal(new Date(kim[0].until).toISOString(), '2026-11-27T15:15:00.000Z');
      assert.deepEqual([kim[2].from, kim[2].until].map((x) => new Date(x).toISOString()), ['2026-11-29T18:30:00.000Z', '2026-11-30T15:15:00.000Z']);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('asks in Today for the plan of the next month, in German, and says what is only a suggestion', async (t) => {
    const data = example('de');
    data.rosters[0].codes = data.rosters[0].codes.slice(0, 8);
    data.days = data.days.filter((d) => d.date !== '2026-11-30');
    const board = await openBoard({ w: { html: starterPage('family-month', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(() => texts(board), { message: 'lines for Today' });
      const lines = await texts(board);
      assert.deepEqual(nowLinesOf(lines), { lines });
      assert.deepEqual(lines.map((x) => x.text), ['Fr: Kim bringt 08:00, Alex holt 16:00 ab', 'Der Dienstplan von Kim für Dezember fehlt noch', 'Mo: Alex bringt 08:00, Kim holt 16:00 ab (nicht zugesagt)']);
      const cover = await board.locator('w').locator('.cover').innerText();
      assert.match(cover, /HEUTE, FR\., 27\. NOV\.\s+Bringt um 08:00\s+Kim\s+Holt um 16:00 ab\s+Alex/i);
      assert.match(cover, /Noch kein Dienstplan/);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('in the width of a gallery\'s card a time with AM or PM stands whole beside the name, opened and on the cover', async (t) => {
    for (const [view, height, parts, first] of [
      ['open', 460, '.slot b, .slot small', 'Alex 8:00 AM'],
      ['cover', 180, '.half b, .half span', 'Collects at 4:00 PM'],
    ]) {
      const board = await openBoard({ w: { html: EN, data: example(), view, width: 226, height } }, { locale: 'en-US' });
      if (!board) return t.skip('no Chromium');
      try {
        const [text, cut] = await board.frame('w').evaluate((of) => {
          const shown = [...document.querySelectorAll(of)].filter((e) => e.offsetParent);
          return [shown.map((e) => e.textContent).join(' '), shown.filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent)];
        }, parts);
        assert.ok(text.includes(first), text);
        assert.deepEqual(cut, []);
      } finally {
        await board.close();
      }
    }
  });
});
