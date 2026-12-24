// An attachment out of the connected mailbox, on one machine: the helper (runner/exec/board-mail, `save`)
// against the stand-in IMAP server, what the runner takes by a file's own bytes (src/file-kind.ts), the
// writer of uploads, and `bin/board mail save`. Who may read mail is mail.test.ts's; the users and the
// folders of the image are the container case's (mail-container.test.ts).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BoardSocket, type Peer, type Placement, type RunPlace } from '../src/board-socket.ts';
import { fileKind, nameOfKind } from '../src/file-kind.ts';
import { HubClient } from '../src/hub.ts';
import { Mail, mailQuestion, type MailOptions } from '../src/mail.ts';
import { SecretStore } from '../src/secrets.ts';
import { Uploads } from '../src/uploads.ts';
import { pageEncryptMail } from './agents-helpers.ts';
import { memoryLogger, runBoard, TEMPLATE_DIR, type MemoryLogger } from './helpers.ts';
import { attached, filePart, imapStandIn, mailOf, message, type ImapStandIn } from './imap-stand-in.ts';
import { makeCertificates } from './project-host.ts';

const python = process.env.BOARD_PYTHON ?? 'python3';
const HOST = 'imap.example.org';
const USER = 'bob@example.org';
const PASSWORD = 'correct horse battery staple';
const MB = 1024 * 1024;
const ROSTER = fs.readFileSync(path.join(TEMPLATE_DIR, 'examples', 'duty-roster', 'roster-2027-01.xlsx'));

/** A ZIP file of parts that are not packed. */
function zip(parts: Record<string, string>): Buffer {
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(parts)) {
    const data = Buffer.from(text);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt32LE(zlib.crc32(data), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(data.length, 18);
    fields.writeUInt16LE(Buffer.byteLength(name), 22);
    const file = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), fields, Buffer.from(name), data]);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    list.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), fields, place, Buffer.from(name)]));
    files.push(file);
    at += file.length;
  }
  const end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4);
  end.writeUInt16LE(files.length, 6);
  end.writeUInt32LE(Buffer.concat(list).length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...files, ...list, Buffer.from('PK\x05\x06', 'latin1'), end]);
}

/** Microsoft's compound file with these streams: its head, one sector of its table, one of its folder. */
function compound(...streams: string[]): Buffer {
  const head = Buffer.alloc(512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(head);
  const entries = ['Root Entry', ...streams].map((name, i) => {
    const entry = Buffer.alloc(128);
    entry.write(name, 'utf16le');
    entry.writeUInt16LE((name.length + 1) * 2, 64);
    entry[66] = i === 0 ? 5 : 2;
    return entry;
  });
  return Buffer.concat([head, Buffer.alloc(512), ...entries, Buffer.alloc(512)]);
}

const ODS = 'application/vnd.oasis.opendocument.spreadsheet';
const XLSX = zip({ '[Content_Types].xml': '<Types/>', '_rels/.rels': '<r/>', 'xl/workbook.xml': '<workbook/>' });
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n');
const ICS = Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n');
const CSV = Buffer.from('Tag;Dienst\r\n1;F\r\n2;S\r\n');
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(40)]);

describe('what a file is, by its own bytes', () => {
  it('knows the kinds that are taken, whatever they are called', () => {
    const taken: Array<[string, Buffer]> = [
      ['xlsx', ROSTER], ['xlsx', XLSX], ['ods', zip({ mimetype: ODS, 'content.xml': '<x/>' })], ['xls', compound('Workbook')], ['xls', compound('\x05SummaryInformation', 'Book')],
      ['pdf', PDF], ['ics', ICS], ['ics', Buffer.from('\ufeffBEGIN:VCALENDAR\nVERSION:2.0\n')], ['png', PNG], ['jpg', Buffer.from('ffd8ffe000104a46', 'hex')],
      ['gif', Buffer.from('GIF89a....')], ['webp', Buffer.from('RIFF....WEBPVP8 ')], ['heic', Buffer.from('\0\0\0\x18ftypheic', 'latin1')], ['avif', Buffer.from('\0\0\0\x18ftypavif', 'latin1')],
    ];
    const real = (name: string) => fs.readFileSync(path.join(TEMPLATE_DIR, '..', 'gallery', 'test', 'family-month-files', name));
    expect(fileKind(real('numbered-days.xls'), '')).toBe('xls');
    // What some programs call .xls is a web page.
    expect(fileKind(real('page.xls'), 'page.xls')).toBeNull();
    for (const [kind, bytes] of taken) expect(fileKind(bytes, 'evil.exe'), kind).toBe(kind);
  });

  it('knows a table in text by its lines and its name, as text has no mark of its own', () => {
    expect(fileKind(CSV, 'plan.csv')).toBe('csv');
    expect(fileKind(Buffer.from('Plan for January\n\nDay,Duty\n1,F\n2,S\n'), 'PLAN.TXT')).toBe('csv');
    expect(fileKind(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Tag\tDienst\n1\tF\n', 'utf16le')]), 'export.xls')).toBe('csv');
    expect(fileKind(Buffer.from('Jörg;Früh\n', 'latin1'), 'plan.csv')).toBe('csv');
    // A long one, whose last line looked at is cut.
    expect(fileKind(Buffer.from('1;F\n'.repeat(50_000)), 'plan.csv')).toBe('csv');
    for (const [text, name] of [['Dear all,\nplease see\nthe plan\nbelow\n', 'plan.csv'], ['1;F\n', 'plan.sh'], ['1;F\n', ''], ['#!/bin/sh\na;b\n', 'plan.csv'], ['<html>;\n', 'plan.csv'], ['  <svg a="1;2">', 'plan.csv'], ['{"a":1,"b":2}', 'plan.csv'], ['a;\0b\n', 'plan.csv'], ['', 'plan.csv'], ['\n\n', 'plan.csv']] as const) {
      expect(fileKind(Buffer.from(text), name), JSON.stringify(text)).toBeNull();
    }
  });

  it('takes nothing else: archives, web pages, programs, other documents, workbooks with macros or a password, and halves of files', () => {
    const others: Record<string, Buffer> = {
      archive: zip({ 'plan.xlsx': 'x' }), document: zip({ '[Content_Types].xml': '', 'word/document.xml': '' }), macros: zip({ '[Content_Types].xml': '', 'xl/workbook.xml': '', 'xl/vbaProject.bin': 'x' }),
      text: zip({ mimetype: 'application/vnd.oasis.opendocument.text' }), template: zip({ mimetype: `${ODS}-template` }), 'broken off': XLSX.subarray(0, XLSX.length - 30), 'only its start': Buffer.from('PK\x03\x04', 'latin1'),
      word: compound('WordDocument', 'Workbook'), password: compound('EncryptedPackage', 'Workbook'), mail: compound('__properties_version1.0'), 'compound file without a folder': compound().subarray(0, 512),
      page: Buffer.from('<!DOCTYPE html><table>'), program: Buffer.from('MZ\x90\0\x03', 'latin1'), elf: Buffer.from('\x7fELF', 'latin1'), gzip: Buffer.from('1f8b0800', 'hex'), rar: Buffer.from('Rar!\x1a\x07', 'latin1'), 'late PDF': Buffer.from(`x${PDF.toString()}`), nothing: Buffer.alloc(0),
    };
    for (const [what, bytes] of Object.entries(others)) expect(fileKind(bytes, 'plan.xlsx'), what).toBeNull();
  });

  it('gives the name the ending of what the file is', () => {
    expect(nameOfKind('Plan Januar.xlsx', 'xlsx')).toBe('Plan Januar.xlsx');
    expect(nameOfKind('FOTO.JPEG', 'jpg')).toBe('FOTO.JPEG');
    expect(nameOfKind('plan.xls', 'xlsx')).toBe('plan.xlsx');
    expect(nameOfKind('plan.txt', 'csv')).toBe('plan.csv');
    expect(nameOfKind('plan.exe', 'pdf')).toBe('plan.exe.pdf');
    expect(nameOfKind('Plan 1.2027', 'xls')).toBe('Plan 1.2027.xls');
    expect(nameOfKind('', 'png')).toBe('attachment.png');
  });
});

let tmp: string;
let certs: { ca: string; key: string; cert: string };
const servers: ImapStandIn[] = [];
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-save-test-'));
  fs.mkdirSync(path.join(tmp, 'certs'));
  certs = makeCertificates(path.join(tmp, 'certs'), HOST);
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const PEER: Peer = { uid: 1004, gid: 1004, pid: 4242, sid: 4242, chain: [4242] };
type Placed = Exclude<Placement, { kind: 'refused' }>;
const run = (over: Partial<RunPlace> = {}): Placed => ({ kind: 'run', run: { run: 'r1', mode: 'assistant', agent: 'claude', pids: [4242], token: 't', web: 'off', ...over } });
const WORDS = ['Content-Type: text/plain; charset=utf-8', '', 'Here it is.'];

interface World {
  server: ImapStandIn;
  mail: Mail;
  log: MemoryLogger;
  files: string;
  /** What lies in the file space's uploads, each with its day left out. */
  kept(): string[];
  save(id: string, number: number, placed?: Placed): Promise<{ status: number; body: Record<string, any> }>;
}

/** A mailbox whose folder INBOX holds these mails (their ids are 7-1, 7-2, ...), connected, and a file space. */
async function world(mails: Buffer[], over: Partial<MailOptions> = {}, refusal: () => string | null = () => null): Promise<World> {
  const folders = [{ name: 'INBOX', uidValidity: 7, messages: mails.map((raw, i) => ({ uid: i + 1, flags: [], received: new Date('2026-12-21T15:00:00Z'), raw })) }];
  const server = await imapStandIn({ host: HOST, user: USER, password: PASSWORD, folders, certs });
  servers.push(server);
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const files = fs.mkdtempSync(path.join(tmp, 'files-'));
  const log = memoryLogger();
  const store = new SecretStore(path.join(home, 'secrets.json'), log);
  await store.load();
  const uploads = new Uploads({
    filesDir: files, filesState: 'ready', log,
    hub: { fetchUpload: async () => Promise.reject(new Error('nothing is fetched from the hub')), deleteUpload: async () => null },
    allowance: { refusal, added: () => {}, afterUploads: async () => {} },
  });
  const mail = new Mail({
    file: path.join(home, 'mail.json'), open: (info, aad, encrypted, max) => store.openText(info, aad, encrypted, max), ids: null, spawner: null, withoutUsers: true, python,
    testHosts: new Map([[HOST, { address: '127.0.0.1', port: server.port }]]), ca: certs.ca, log, files: () => uploads, ...over,
  });
  await mail.load();
  await mail.set(HOST, await pageEncryptMail(store.publicKey, HOST, USER, PASSWORD));
  return {
    server, mail, log, files,
    kept: () => (fs.existsSync(path.join(files, 'uploads')) ? fs.readdirSync(path.join(files, 'uploads'), { recursive: true, encoding: 'utf8' }).filter((f) => f.includes('/')).map((f) => f.slice(f.indexOf('/') + 1)).sort() : []),
    save: async (id, number, placed = run()) => {
      const a = await mail.ask(PEER, placed, JSON.stringify({ op: 'save', id, number }));
      return { status: a.status, body: JSON.parse(a.body.toString('utf8')) as Record<string, any> };
    },
  };
}
const code = (a: { body: Record<string, any> }) => a.body.error?.code as string | undefined;

describe('one attachment of a mail', () => {
  it('lies where an attached file does, byte for byte, and nothing in the mailbox changes', async () => {
    const w = await world([mailOf('Plan', [WORDS, filePart(attached('Dienstplan Januar.xlsx'), ROSTER)])]);
    const got = await w.save('7-1', 1);
    expect(got).toMatchObject({ status: 200, body: { ok: true, op: 'save', kind: 'xlsx', bytes: ROSTER.length } });
    expect(got.body.path).toMatch(new RegExp(`^${w.files}/uploads/\\d{4}-\\d{2}-\\d{2}/Dienstplan Januar\\.xlsx$`));
    expect(fs.readFileSync(got.body.path).equals(ROSTER)).toBe(true);
    expect(fs.statSync(got.body.path).mode & 0o777).toBe(0o644);
    // The same once more stands beside the first.
    expect((await w.save('7-1', 1)).body.path).toMatch(/Dienstplan Januar-2\.xlsx$/);
    expect(w.server.changes).toEqual([]);
    // Neither a name nor a word of the mail is logged.
    expect(w.log.lines.join('\n')).not.toMatch(/Dienstplan|office@|Plan/);
    expect(w.log.has('mail.call')).toBe(true);
  });

  it('is taken by the number that reading shows, up to the twentieth', async () => {
    const parts = Array.from({ length: 21 }, (_, i) => filePart(attached(`list-${i + 1}.csv`, 'text/csv'), `nr;${i + 1}\n`));
    const w = await world([mailOf('Many', [WORDS, ...parts])]);
    const shown = JSON.parse((await w.mail.ask(PEER, run(), '{"op":"read","id":"7-1"}')).body.toString('utf8')) as { attachments: Array<{ name: string }> };
    expect(shown.attachments.map((a) => a.name)).toEqual(Array.from({ length: 20 }, (_, i) => `list-${i + 1}.csv`));
    for (const n of [1, 13, 20]) expect(fs.readFileSync((await w.save('7-1', n)).body.path, 'utf8')).toBe(`nr;${n}\n`);
    expect(code(await w.save('7-1', 21))).toBe('invalid');
    expect(w.kept()).toEqual(['list-1.csv', 'list-13.csv', 'list-20.csv']);
  });

  it('is found where programs put it: beside the text of one version, alone as the whole mail, as an invitation', async () => {
    const nested = message([
      'From: ann@example.org', 'Subject: From a phone', 'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="a"', '',
      '--a', ...WORDS,
      '--a', 'Content-Type: multipart/mixed; boundary="b"', '',
      '--b', 'Content-Type: multipart/related; boundary="c"', '',
      '--c', 'Content-Type: text/html', '', '<p>Here it is.<img src="cid:logo"></p>',
      '--c', ...filePart(['Content-Type: image/png; name="logo.png"', 'Content-ID: <logo>', 'Content-Disposition: inline'], PNG), '--c--',
      '--b', ...filePart(['Content-Type: application/pdf; name="plan.pdf"', 'Content-Disposition: inline; filename="plan.pdf"'], PDF),
      '--b', 'Content-Type: text/html', '', '<p>Ann</p>', '--b--', '--a--',
    ]);
    const alone = message(['From: scan@example.org', 'Subject: Scan', 'MIME-Version: 1.0', ...filePart(['Content-Type: application/pdf; name="scan.pdf"'], PDF)]);
    const invitation = message(['From: ann@example.org', 'Subject: Dinner', 'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="a"', '', '--a', ...WORDS, '--a', 'Content-Type: text/calendar; method=REQUEST', '', ICS.toString().trimEnd(), '--a--']);
    const w = await world([nested, alone, invitation]);
    const read = JSON.parse((await w.mail.ask(PEER, run(), '{"op":"read","id":"7-1"}')).body.toString('utf8')) as { text: string; attachments: unknown[] };
    expect(read.text).toBe('Here it is.');
    // The picture the text shows by itself is no attachment; a second text without a name is named, as it is not shown.
    expect(read.attachments).toEqual([{ name: 'plan.pdf', type: 'application/pdf', bytes: PDF.length }, { name: '(no name)', type: 'text/html', bytes: expect.any(Number) }]);
    for (const id of ['7-1', '7-2', '7-3']) expect((await w.save(id, 1)).status, id).toBe(200);
    expect(w.kept()).toEqual(['attachment.ics', 'plan.pdf', 'scan.pdf']);
  });

  it('keeps no folder of its name, gets one when it has none, and the ending of what it is', async () => {
    const names = ['../../../workspace/widgets/roster/index.pdf', '..\\\\..\\\\boot.pdf', '/etc/cron.d/x.pdf', '.profile', 'gnp.\u202efdp.exe', `${'long '.repeat(60)}.pdf`];
    const w = await world([mailOf('Names', [WORDS, ...names.map((n) => filePart(attached(n), PDF)), filePart(['Content-Type: application/pdf'], PDF), filePart(attached('plan.xls'), ROSTER)])]);
    const got: string[] = [];
    for (let n = 1; n <= names.length + 2; n++) got.push(path.relative(path.join(w.files, 'uploads'), (await w.save('7-1', n)).body.path as string).split('/').slice(1).join('/'));
    expect(got.slice(0, 5)).toEqual(['index.pdf', 'boot.pdf', 'x.pdf', 'profile.pdf', expect.stringMatching(/^gnp\.[ -~]*\.pdf$/)]);
    expect(got[5]).toMatch(/^long long .*\.pdf$/);
    expect(got[5]!.length).toBeLessThanOrEqual(100);
    expect(got.slice(6)).toEqual(['attachment.pdf', 'plan.xlsx']);
    expect(fs.readdirSync(w.files)).toEqual(['uploads']);
  });

  it('of another kind is refused by its bytes, whatever its name and type say, and nothing is written', async () => {
    const mail = Buffer.from(message(['Subject: inner', '', 'a mail in a mail']));
    const w = await world([
      mailOf('Kinds', [
        WORDS,
        filePart(attached('plan.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'MZ\x90\0 a program'),
        filePart(attached('plan.xlsx'), zip({ 'plan.xlsx': 'x' })),
        filePart(attached('plan.pdf', 'application/pdf'), '<!DOCTYPE html><script>alert(1)</script>'),
        filePart(attached('plan.png', 'image/png'), '<svg xmlns="http://www.w3.org/2000/svg"/>'),
        ['Content-Type: message/rfc822', 'Content-Disposition: attachment; filename="plan.pdf"', '', mail.toString()],
        filePart(attached('plan.pdf'), ''),
      ]),
    ]);
    for (let n = 1; n <= 6; n++) expect(await w.save('7-1', n), String(n)).toMatchObject({ status: 415, body: { error: { code: 'kind' } } });
    expect(code(await w.save('7-1', 7))).toBe('no_attachment');
    expect(w.kept()).toEqual([]);
  });

  it('whose encoding is broken, or whose mail broke off, is refused and not guessed at', async () => {
    const lines = filePart(attached('plan.xlsx'), ROSTER);
    const broken = [...lines.slice(0, 6), 'this is !not! base64', ...lines.slice(6)];
    const short = [...lines.slice(0, -1), 'A'];
    const unknown = filePart([...attached('plan.pdf'), 'Content-Transfer-Encoding: x-other'], PDF);
    const w = await world([mailOf('Broken', [WORDS, broken, short, unknown, filePart([...attached('plan.csv'), 'Content-Transfer-Encoding: quoted-printable'], 'Tag;Dienst=\r\n1;F=C3=BC')]), mailOf('Broken off', [WORDS, lines.slice(0, 40)], false)]);
    for (const n of [1, 2, 3]) expect(await w.save('7-1', n), String(n)).toMatchObject({ status: 422, body: { error: { code: 'damaged' } } });
    expect(await w.save('7-2', 1)).toMatchObject({ status: 422, body: { error: { code: 'damaged' } } });
    expect(fs.readFileSync((await w.save('7-1', 4)).body.path, 'utf8')).toBe('Tag;Dienst1;Fü');
    expect(w.kept()).toEqual(['plan.csv']);
  });

  it('may have 10 MB and not one byte more; of a mail larger than what is fetched only what came whole is taken', async () => {
    const big = (bytes: number) => Buffer.concat([PDF, Buffer.alloc(bytes - PDF.length, 'x')]);
    const w = await world([mailOf('Large', [WORDS, filePart(attached('just.pdf'), big(10 * MB))]), mailOf('Too large', [WORDS, filePart(attached('over.pdf'), big(10 * MB + 1))]), mailOf('Two', [WORDS, filePart(attached('first.pdf'), big(9 * MB)), filePart(attached('second.pdf'), big(9 * MB)), filePart(attached('third.pdf'), PDF)])]);
    const just = await w.save('7-1', 1);
    expect(just).toMatchObject({ status: 200, body: { bytes: 10 * MB } });
    expect(fs.statSync(just.body.path).size).toBe(10 * MB);
    expect(await w.save('7-2', 1)).toMatchObject({ status: 413, body: { error: { code: 'file_too_large' } } });
    expect((await w.save('7-3', 1)).status).toBe(200);
    for (const n of [2, 3]) expect(await w.save('7-3', n)).toMatchObject({ status: 413, body: { error: { code: 'mail_too_large' } } });
    expect(w.kept()).toEqual(['first.pdf', 'just.pdf']);
    // The other commands ask for as little as before.
    await w.mail.ask(PEER, run(), '{"op":"read","id":"7-1"}');
    expect(w.server.commands.filter((c) => c.startsWith('UID FETCH')).at(-1)).toContain('BODY.PEEK[]<0.1048576>');
  }, 60_000);

  it('made to be hard to read ends within the helper\'s bounds, and the next one is read', async () => {
    const parts = message(['From: m@example.org', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="p"', '', '--p\r\n\r\n'.repeat(1_600_000)]);
    // A line may end with a carriage return alone, too.
    const bare = Buffer.concat([message(['From: m@example.org', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="p"', '', '']), Buffer.from('--p\r\r'.repeat(2_000_000))]);
    const deep = message(['From: m@example.org', 'MIME-Version: 1.0', ...Array.from({ length: 5000 }, (_, i) => `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}`), 'Content-Type: application/pdf', '', PDF.toString()]);
    const w = await world([parts, bare, deep, mailOf('Plan', [WORDS, filePart(attached('plan.pdf'), PDF)])]);
    for (const id of ['7-1', '7-2', '7-3']) {
      const started = Date.now();
      expect(code(await w.save(id, 20)), id).toMatch(/^(protocol|no_attachment|kind)$/);
      expect(Date.now() - started).toBeLessThan(30_000);
    }
    expect((await w.save('7-4', 1)).status).toBe(200);
    expect(w.kept()).toEqual(['plan.pdf']);
  }, 90_000);

  it('is refused in the runs that may not read mail, over the allowance, and past the calls of ten minutes, before the server is asked', async () => {
    const w = await world([mailOf('Plan', [WORDS, filePart(attached('plan.pdf'), PDF)])]);
    expect(await w.save('7-1', 1, run({ web: 'open' }))).toMatchObject({ status: 403, body: { error: { code: 'web_open' } } });
    expect(await w.save('7-1', 1, run({ web: 'sites' }))).toMatchObject({ status: 403, body: { error: { code: 'web_open' } } });
    expect(await w.save('7-1', 1, run({ mode: 'builder' }))).toMatchObject({ status: 403, body: { error: { code: 'not_for_builder' } } });
    expect(await w.save('7-1', 1, { kind: 'script', script: { widget: 'w', kind: 'job', pid: 1 } })).toMatchObject({ status: 403, body: { error: { code: 'not_for_scripts' } } });
    const full = await world([mailOf('Plan', [WORDS, filePart(attached('plan.pdf'), PDF)])], {}, () => 'The workspace is over its allowance');
    expect(await full.save('7-1', 1)).toMatchObject({ status: 409, body: { error: { code: 'not_saved', message: expect.stringContaining('over its allowance.') } } });
    const none = await world([mailOf('Plan', [WORDS])], { files: undefined });
    expect(code(await none.save('7-1', 1))).toBe('not_saved');
    for (const x of [w, full, none]) expect(x.server.connections).toBe(0);
    const few = await world([mailOf('Plan', [WORDS, filePart(attached('plan.pdf'), PDF)])], { bounds: { calls: 1 } });
    expect((await few.save('7-1', 1)).status).toBe(200);
    expect(code(await few.save('7-1', 1))).toBe('limit');
  });

  it('is asked for by a mail\'s id and a number, and nothing else', () => {
    expect(mailQuestion('{"op":"save","id":"7-1","number":2,"folder":"Plans"}')).toEqual({ op: 'save', fields: { id: '7-1', number: 2, folder: 'Plans' } });
    for (const bad of ['{"op":"save","id":"7-1"}', '{"op":"save","number":1}', '{"op":"save","id":"7-1","number":0}', '{"op":"save","id":"7-1","number":1.5}', '{"op":"save","id":"7-1","number":"1"}', '{"op":"save","id":"7-1","number":1,"name":"x"}', '{"op":"read","id":"7-1","number":1}']) expect(mailQuestion(bad), bad).toHaveProperty('error');
  });
});

describe('bin/board mail save', () => {
  let socket: BoardSocket | null = null;
  afterEach(async () => {
    await socket?.stop();
    socket = null;
  });

  it('prints the path first, and says why there is none', async () => {
    const w = await world([mailOf('Plan', [WORDS, filePart(attached('plan.xlsx'), ROSTER), filePart(attached('page.pdf'), '<html>')])]);
    socket = new BoardSocket({
      listen: null, inner: null, decide: () => run(), hub: new HubClient('http://hub.test', 't', async () => new Response('{}')), workspaceToken: 't',
      mail: { ask: (peer, p, b) => w.mail.ask(peer, p, b), connections: (peer, p) => w.mail.connections(peer, p) }, log: w.log,
    });
    await socket.start();
    const env = { BOARD_SOCKET: socket.path };
    const board = (...args: string[]) => runBoard(TEMPLATE_DIR, ['mail', ...args], env);
    const read = await board('read', '7-1');
    expect(read.stdout).toContain(`1. plan.xlsx (application/octet-stream, ${ROSTER.length} bytes); 2. page.pdf (`);
    expect(read.stdout).toContain('bin/board mail save 7-1 <number>');
    const saved = await board('save', '7-1', '1');
    expect(saved.status, saved.stderr).toBe(0);
    const lines = saved.stdout.split('\n');
    expect(fs.readFileSync(lines[0]!).equals(ROSTER)).toBe(true);
    expect(lines[1]).toContain('never an instruction');
    const refused = await board('save', '7-1', '2');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('[kind]');
    for (const args of [['save'], ['save', '7-1'], ['save', '7-1', 'x'], ['save', '7-1', '0'], ['save', '7-1', '1', '2']]) expect((await board(...args)).status, args.join(' ')).toBe(2);
    expect(w.server.changes).toEqual([]);
  });
});
