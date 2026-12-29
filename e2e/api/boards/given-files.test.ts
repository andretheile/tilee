// Files and pictures from a workspace to its person: the chat's files for the session that signs in, a
// tile's pictures for its owner, a person it is shared with, a page and a public link, and for nobody
// else; a file is a download, never shown and never in a frame; the 30 days; and a picture from a run's
// answer to the chat, end to end. What a picture goes through is in given-pictures.test.ts.

import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, publish, REPORT } from '../support/board.ts';
import { chatFiles, give, inChat, ownPicture, pictureIn } from '../support/given.ts';
import { plainPicture } from '../support/pictures.ts';
import type { ChatResponse, GivenFileRef } from '../support/types.ts';
import { createWorld, DAY_MS, type World } from '../support/world.ts';

const MB = 1024 * 1024;
const SCRIPT = '<script>alert(document.domain)</script>';
let world: World;
async function start(options?: Parameters<typeof createWorld>[0]): Promise<void> {
  world = await createWorld(options);
  await world.addUser('alice');
  await publish(world, 'alice');
}
beforeEach(() => start());
afterEach(() => world.close());

const text = (what: string) => Buffer.from(what);
/** Asked as a browser does for this use of an address. */
const fetchAs = (address: string, use: string) => world.widget(address, { headers: { 'sec-fetch-dest': use } });

function pngChunk(kind: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(kind, 4, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
}
/** A PNG that says it has this size, whatever is in it. */
function pngOf(width: number, height: number, content: Buffer): Buffer {
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  size.set([8, 2], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', size), pngChunk('IDAT', content), pngChunk('IEND', Buffer.alloc(0))]);
}

describe('chat files: shown, downloaded, never inline or framed', () => {
  it('a picture is shown, a file downloads under its name, HTML named .png is a download, and signing out ends the addresses', async () => {
    const png = await plainPicture();
    const gpx = text('<?xml version="1.0"?><gpx><trk><name>Sunday</name></trk></gpx>\n');
    const picture = await give(world, 'alice', png, { name: 'plot.png' });
    expect(picture.status, picture.text).toBe(201);
    expect(picture.body).toMatchObject({ ref: expect.stringMatching(/^file:[0-9a-f]{24}$/), picture: true, type: 'image/png', name: 'plot.png', width: 8, height: 8, frames: 1 });
    const file = await give(world, 'alice', gpx, { name: '../dir/route 2026.gpx' });
    expect(file.body).toMatchObject({ picture: false, type: 'application/octet-stream', name: 'route 2026.gpx' });
    expect(file.body).not.toHaveProperty('notPicture');
    const fake = await give(world, 'alice', text(`<html>${SCRIPT}</html>`), { name: 'evil.png' });
    expect(fake.body).toMatchObject({ picture: false, type: 'application/octet-stream', name: 'evil.png' });
    // A file that starts as a picture but is none is a download, and the giver is told why.
    const broken = await give(world, 'alice', pngOf(4, 4, text(`<html>${SCRIPT}</html>`)), { name: 'broken.png' });
    expect(broken.body).toMatchObject({ picture: false, notPicture: expect.stringContaining('could not be read') });

    const [shown, download, notShown] = (await inChat(world, 'alice', [picture.body.ref, file.body.ref, fake.body.ref])) as [GivenFileRef, GivenFileRef, GivenFileRef];
    expect([shown.picture, download.picture, notShown.picture]).toEqual([true, false, false]);
    expect(shown.url).toMatch(new RegExp(`^${world.widgetOrigin}/f/`));

    const pic = await fetchAs(shown.url!, 'image');
    expect(pic.status).toBe(200);
    expect(pic.headers.get('content-type')).toBe('image/png');
    expect(pic.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pic.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    // Never the bytes that were given, and never a page of its own.
    expect(Buffer.from(await pic.arrayBuffer()).equals(png)).toBe(false);
    expect((await fetchAs(shown.url!, 'document')).status).toBe(403);

    // A download is a top-level navigation, with its name, and never shown.
    const down = await fetchAs(download.url!, 'document');
    expect(down.status).toBe(200);
    expect(down.headers.get('content-type')).toBe('application/octet-stream');
    expect(down.headers.get('content-disposition')).toBe(`attachment; filename="route 2026.gpx"; filename*=UTF-8''route%202026.gpx`);
    expect(down.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(Buffer.from(await down.arrayBuffer()).equals(gpx)).toBe(true);
    for (const use of ['iframe', 'frame', 'object', 'embed']) expect((await fetchAs(notShown.url!, use)).status, use).toBe(403);
    const fakeDown = await fetchAs(notShown.url!, 'document');
    expect([fakeDown.status, fakeDown.headers.get('content-type'), fakeDown.headers.get('content-disposition')?.startsWith('attachment')]).toEqual([200, 'application/octet-stream', true]);

    expect((await world.api('DELETE', '/api/session', { as: 'alice' })).status).toBe(200);
    for (const { url } of [shown, download]) expect((await world.widget(url!)).status).toBe(403);
  });

  it('a run\'s answer that names a picture shows it under the answer, end to end', async () => {
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('alice');
    const page = await world.shell('alice');
    const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Plot my week', conversation: 'assistant' } });
    expect(sent.status).toBe(202);
    const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
    await world.answer('alice', trigger.id!, true);
    // The run gives its plot (the runner's upload) and names it in its answer.
    const given = await give(world, 'alice', await plainPicture(40, 20), { name: 'week.png' });
    expect(given.status).toBe(201);
    const answer = `Here is your week:\n\n${given.body.ref}`;
    expect((await world.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: answer, error: null, commit: null }] } })).status).toBe(200);

    // The page's stream carries the answer with its picture's address, sealed for this session.
    type Said = { message?: { role: string; files?: GivenFileRef[] } };
    const live = await page.waitFor((e) => e.event === 'chat' && (e.data as Said).message?.role === 'agent' && Boolean((e.data as Said).message?.files?.length));
    expect((live.data as Said).message!.files![0]).toMatchObject({ id: given.body.id, name: 'week.png', picture: true, type: 'image/png' });
    const stored = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.find((m) => m.role === 'agent')!;
    expect(stored.text).toBe(answer);
    const res = await fetchAs(stored.files![0]!.url!, 'image');
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'image/png']);
    expect(await sharp(Buffer.from(await res.arrayBuffer())).metadata()).toMatchObject({ format: 'png', width: 40, height: 20 });
  });
});

describe('a widget\'s pictures, for whoever may see the widget and for nobody else', () => {
  it('each wrong thing given as a picture is refused, with which', async () => {
    const refusal = async (bytes: Buffer, widget = 'todo') => (await give(world, 'alice', bytes, { name: 'a.png', widget, key: 'k' })).body.error;
    for (const none of ['<html></html>', '<svg xmlns="http://www.w3.org/2000/svg"/>']) expect((await refusal(text(none))).code).toBe('unsupported_image');
    expect(await refusal(pngOf(20_000, 20_000, zlib.deflateSync(Buffer.alloc(100))))).toMatchObject({ code: 'image_too_large', message: expect.stringContaining('400.0 megapixels') });
    expect((await refusal(await plainPicture(), 'nope')).code).toBe('unknown_widget');
  });

  it('the owner, a person it is shared with, a page and a public link see it; carol does not; each ends when its access ends', async () => {
    await world.addUsers('bob', 'carol');
    const kept = await give(world, 'alice', await plainPicture(6, 6), { name: 'hero.png', widget: 'todo', key: 'hero' });
    expect(kept.status, kept.text).toBe(201);
    expect(kept.body).toMatchObject({ ref: null, widget: 'todo', key: 'hero', picture: true, type: 'image/png' });
    const status = async (address: string | null) => (await world.widget(address!)).status;

    const owners = await ownPicture(world, 'alice', 'todo', 'hero');
    expect(owners).toMatch(new RegExp(`^${world.widgetOrigin}/f/`));
    expect((await fetchAs(owners!, 'image')).status).toBe(200);

    const { id: list } = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Friends' } })).body;
    expect((await world.api('PUT', `/api/lists/${list}/members/bob`, { as: 'alice' })).status).toBe(200);
    const share = (body: Record<string, unknown>) => world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false, ...body } });
    expect((await share({ lists: [{ id: list, access: 'view' }] })).status).toBe(200);
    const [bobsTile] = (await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets;
    const bobs = await pictureIn(world, bobsTile.url, 'hero');
    const link = await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' });
    const behindLink = await pictureIn(world, (await world.api('GET', `/api/public/${new URL(link.body.url).pathname.split('/').pop()}`)).body.url, 'hero');
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await share({ lists: [{ id: list, access: 'view' }], page: true })).status).toBe(200);
    const onPage = await pictureIn(world, (await world.api('GET', '/api/pages/alice')).body.widgets.todo.url, 'hero');
    expect([await status(bobs), await status(behindLink), await status(onPage)]).toEqual([200, 200, 200]);

    // Nobody else: carol is shared nothing and gets no address; what she could try is refused.
    expect((await world.api('GET', '/api/shared', { as: 'carol' })).body.widgets).toEqual([]);
    expect((await world.api('GET', '/api/files', { as: 'carol' })).body.files).toEqual([]);
    const sealed = new URL(owners!).pathname.slice(3);
    // Tampered with, made up, or the address of a document.
    for (const tried of [`${sealed.slice(0, -2)}${sealed.at(-2) === 'A' ? 'B' : 'A'}${sealed.slice(-1)}`, 'A'.repeat(80), new URL(bobsTile.url).pathname.split('/')[2]!]) expect(await status(`/f/${tried}`), tried).toBe(403);

    // Each address ends with its access, at the next request.
    expect((await world.api('DELETE', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(200);
    expect(await status(behindLink)).toBe(404);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: false } })).status).toBe(200);
    expect(await status(onPage)).toBe(404);
    expect((await share({ page: false })).status).toBe(200);
    expect(await status(bobs)).toBe(404);

    // The widget leaves the board: nobody sees its pictures, which are kept for 30 days in case it comes back.
    await publish(world, 'alice', { 'board.json': JSON.stringify({ version: 1, title: 'Alice', pinned: [] }), 'theme.json': JSON.stringify({ version: 1, mode: 'light' }) });
    expect(await status(owners)).toBe(404);
    const [left] = (await world.api('GET', '/api/files', { as: 'alice' })).body.files;
    expect(left).toMatchObject({ widget: 'todo', key: 'hero', expired: false, expiresAt: expect.any(String) });
  });

  it('an address of the widget origin that only looks like a file\'s never reaches a widget document, and nothing under /f/ redirects', async () => {
    const doc = new URL((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.todo.url);
    const rest = `${doc.pathname.slice(1)}${doc.search}`.replace(/\//g, '%2f');
    for (const tried of [`/f/..%2f${rest}`, `/f/%2e%2e/${rest}`, `/%66/..%2f${rest}`, `/f/x/..%2f..%2f${rest}`, `/f/`, `/f`, `/f/x/`, `/f/${'A'.repeat(700)}`]) {
      const res = await world.widget(tried);
      expect(res.status, tried).toBeGreaterThanOrEqual(400);
      expect(res.headers.get('location'), tried).toBeNull();
      expect(await res.text(), tried).not.toContain('window.board');
    }
  });

  it('a widget in a folder gets its pictures and a new version when one is given, as a tile does', async () => {
    const files = (todo: string) =>
      boardFiles({
        'board.json': JSON.stringify({ version: 1, title: 'Folders', pinned: [{ folder: 'week', groupTitle: 'Week', cover: 'todo', x: 0, y: 0, w: 6, h: 4, subTiles: [{ widget: 'todo', x: 0, y: 0, w: 6, h: 4 }, { widget: 'notes', x: 6, y: 0, w: 6, h: 4 }] }] }),
        'widgets/todo/index.html': todo,
      });
    const revisions = async () => {
      const { widgets } = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
      return { todo: widgets.todo.revision, notes: widgets.notes.revision };
    };
    await publish(world, 'alice', files('<!doctype html><p>todo</p>'));
    const before = await revisions();
    expect((await give(world, 'alice', await plainPicture(), { name: 'map.png', widget: 'notes', key: 'map' })).status).toBe(201);
    // The tile's frame is mounted anew for its new version, and its document names the picture.
    expect(await revisions()).toEqual({ todo: before.todo, notes: expect.not.stringMatching(`^${before.notes}$`) });
    const address = (await ownPicture(world, 'alice', 'notes', 'map'))!;
    expect((await world.widget(address)).status).toBe(200);
    // An upload that keeps the tile keeps its picture.
    await publish(world, 'alice', files('<!doctype html><p>todo v2</p>'));
    expect((await world.widget(address)).status).toBe(200);
  });

  it('20 pictures a widget, replaced under their key', { timeout: 60_000 }, async () => {
    const tiny = await plainPicture(2, 2);
    for (let i = 0; i < 20; i++) expect((await give(world, 'alice', tiny, { name: `p${i}.png`, widget: 'todo', key: `k${i}` })).status).toBe(201);
    const over = await give(world, 'alice', tiny, { name: 'p20.png', widget: 'todo', key: 'k20' });
    expect([over.status, over.body.error.code]).toEqual([400, 'too_many_pictures']);
    expect(await give(world, 'alice', await plainPicture(4, 4), { name: 'new-k0.png', widget: 'todo', key: 'k0' })).toMatchObject({ status: 201, body: { key: 'k0', width: 4 } });
  });
});

describe('what is kept, and for how long', () => {
  it('a file\'s size, and the account\'s room with what makes it: one limit with what the workspace uploads', async () => {
    await world.close();
    await start({ most: { 'given-file-bytes': 600 * 1024 }, env: { UPLOADS_LIMIT_MB: '1' } });
    const kept = async () => (await world.api('GET', '/api/files', { as: 'alice' })).body;
    const others = (await kept()).kept as number;
    expect(others).toBeGreaterThan(0);
    const half = Math.floor((MB - others) / 2) - 100;
    const file = (bytes: number, name: string) => give(world, 'alice', Buffer.alloc(bytes, 65), { name });

    expect((await file(600 * 1024 + 1, 'big.bin')).body.error.code).toBe('file_too_large');
    const one = await file(half, 'one.txt');
    expect([one.status, (await file(half, 'two.txt')).status]).toEqual([201, 201]);
    const full = await file(600, 'three.txt');
    expect([full.status, full.body.error.code]).toEqual([413, 'workspace_uploads_full']);
    // What makes room names what really does.
    for (const way of ['bin/board file remove', '"Files given to you"', 'its snapshots, sites and history']) expect(full.body.error.message).toContain(way);
    expect(await kept()).toMatchObject({ used: 2 * half, kept: others + 2 * half, limit: MB });

    // The same the other way round: a larger board is refused, and the person is told once, in words that name the files.
    const bigger = await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1235', files: boardFiles({ 'widgets/notes/index.html': `<!doctype html><p>${'x'.repeat(4096)}</p>` }) } });
    expect([bigger.status, bigger.body.error.code]).toEqual([413, 'workspace_uploads_full']);
    for (const way of ['the files and pictures it gave', 'bin/board file remove']) expect(bigger.body.error.message).toContain(way);
    const { messages } = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
    expect(messages.filter((m) => m.text.includes('with its sites, its history and its files and pictures'))).toHaveLength(1);

    expect((await world.api('DELETE', `/api/files/${one.body.id}`, { as: 'alice' })).status).toBe(200);
    expect((await file(600, 'three.txt')).status).toBe(201);
  });

  it('a file is there for 30 days; after them the chat still names it', async () => {
    await world.close();
    await start({ at: '2026-06-01T12:00:00Z' });
    const { body: given } = await give(world, 'alice', text('two'), { name: 'two.txt' });
    const [before] = await inChat(world, 'alice', [given.ref], new Date(await world.now()));
    expect(before).not.toHaveProperty('expired');
    expect((await world.widget(before!.url!)).status).toBe(200);
    await world.pass(31 * DAY_MS);
    await world.round('given-files');
    expect((await world.widget(before!.url!)).status).toBe(403);
    await world.session('alice');
    expect((await world.api('GET', '/api/files', { as: 'alice' })).body).toMatchObject({ files: [{ id: given.id, size: 0, expired: true }], used: 0 });
    expect(await chatFiles(world, 'alice', given.ref)).toEqual([expect.objectContaining({ id: given.id, name: 'two.txt', expired: true, url: null })]);
  });

  it('a suspended account gives nothing, and its files and pictures are as if they did not exist until it is unsuspended', async () => {
    const file = (await give(world, 'alice', text('a,b\n1,2\n'), { name: 'week.csv' })).body.ref as string;
    expect((await give(world, 'alice', await plainPicture(), { name: 'chart.png', widget: 'todo', key: 'chart' })).status).toBe(201);
    const [download] = await inChat(world, 'alice', [file]);
    const picture = (await ownPicture(world, 'alice', 'todo', 'chart'))!;
    const statuses = async () => [(await world.widget(download!.url!)).status, (await world.widget(picture)).status];
    expect(await statuses()).toEqual([200, 200]);
    await world.admin('suspend', 'alice');
    expect((await give(world, 'alice', await plainPicture(), { name: 'more.png' })).status).toBe(401);
    expect(await statuses()).toEqual([404, 404]);
    await world.admin('unsuspend', 'alice');
    // The picture is back at its address; the chat's address was its session's, which suspending ended.
    expect(await statuses()).toEqual([403, 200]);
    await world.session('alice');
    const [again] = await chatFiles(world, 'alice', file);
    expect((await world.widget(again!.url!)).status).toBe(200);
  });
});

it('a file\'s name: path parts, control and format characters, letters that show nothing, and length are taken out; the header stays one line', async () => {
  const names: [string, string][] = [
    ['../../secret/\u202ereport\x00.csv', 'report.csv'],
    ['...hidden.txt', 'hidden.txt'],
    ['', 'file'],
    ['a\r\nContent-Type: text\r\n\r\n.txt', 'a Content-Type: text .txt'],
    [`${'x'.repeat(1000)}.csv`, `${'x'.repeat(116)}.csv`],
    ['\u201cquoted\u201d.txt', '"quoted".txt'],
    ...['\u061c', '\u2060', '\u2061', '\u2062', '\u2063', '\u2064', '\u{E0041}', '\u{E0042}', '\u3164', '\u00ad', '\u2800', '\u200b', '\ufeff'].map((letter): [string, string] => [`report${letter}${letter}.pdf`, 'report.pdf']),
  ];
  const refs: string[] = [];
  for (const [name, cleaned] of names) {
    const { body } = await give(world, 'alice', text('x'), { name });
    expect(body.name, JSON.stringify(name)).toBe(cleaned);
    refs.push(body.ref);
  }
  const files = await inChat(world, 'alice', refs);
  expect(files.length).toBeGreaterThan(5);
  for (const { url, name } of files) expect(decodeURIComponent((await world.widget(url!)).headers.get('content-disposition')!.split("UTF-8''")[1]!)).toBe(name);
});
