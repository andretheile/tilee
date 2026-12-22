// The photos starter: its script takes the link of an iCloud shared album, reads both kinds of album
// from a stand-in for Apple's services (made-up answers, in the shape the script expects of them),
// asks Apple's hosts only, chooses the photos of a day so that all of a large album come round, and
// keeps the tile's pictures in line with the album: a photo that left it goes at once, a run that is
// cut short leaves none behind unnoticed, an album that cannot be read keeps the last photos and says
// why. Then the scripts on the command line with a stand-in bin/board, and the tile in a browser: the
// slideshow, its buttons, a picture that is gone, the words of its states.
//
// With SHOTS_DIR set, the browser part leaves pictures there.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { renderStarter, starterExample } from '../render.mjs';
import { albumOf, bestVersion, BLANK, cleanText, dayIn, KEYS, LIMITS, photosOfDay, placesOf, readAlbum, sync } from '../starters/photos/refresh.mjs';
import { closeBrowser, NOW, openBoard, tileFrame, until } from './harness.mjs';

after(closeBrowser);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STARTER = path.join(HERE, '..', 'starters', 'photos');
const T0 = NOW.getTime(); // Friday 27 November 2026, 09:30 in Berlin
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const NEW_LINK = 'https://photos.icloud.com/shared/album/0aBcDeFgHiJkLmNoPqRsTuVwX/';
const OLD_LINK = 'https://www.icloud.com/sharedalbum/#B0Test1234AbCdE';

const temps = [];
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

/** A PNG of one colour and of its own size, so that it can be told from another. */
function png(r, g, b, width = 64, height = 48) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([r, g, b]))]);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------- a stand-in for Apple's services

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** An album's photos: `n` of them, one a day from 1 January 2025 on, added in that order. */
const album = (n, from = 1) => Array.from({ length: n }, (_, i) => ({ name: `PHOTO-${from + i}`, taken: Date.parse('2025-01-01T11:00:00Z') + (from + i) * DAY, added: Date.parse('2026-01-01T00:00:00Z') + (from + i) * HOUR }));

/**
 * `fetch` as Apple answers it for one album of each kind, `state.photos` being what it holds now.
 * `state.calls` is every request made; `state.answer(url, body)` may answer in Apple's place.
 */
function apple(state) {
  state.calls = [];
  return async (address, options) => {
    const url = new URL(address);
    const body = options.body === undefined ? undefined : JSON.parse(options.body);
    state.calls.push({ host: url.hostname, path: url.pathname, query: url.searchParams, body, redirect: options.redirect });
    const own = await state.answer?.(url, body);
    if (own) return own;
    if (url.pathname.endsWith('/records/resolve')) {
      return json({
        results: [{
          shortGUID: body.shortGUIDs[0],
          zoneID: { zoneName: 'SharedSync-1', ownerRecordName: '_owner' },
          share: { fields: { 'cloudkit.title': { value: 'Summer‮ at the lake' } } },
          anonymousPublicAccess: { token: 'anon+token/1=', databasePartition: 'https://p42-ckdatabasews.icloud.com:443' },
        }],
      });
    }
    if (url.pathname.endsWith('/records/query')) {
      const from = body.query.filterBy.find((f) => f.fieldName === 'startRank').fieldValue.value;
      const page = state.photos.slice(from, from + body.resultsLimit / 2);
      const more = from + page.length < state.photos.length;
      const res = (name, width, height, size) => ({
        [`${name}Res`]: { value: { size, downloadURL: `https://cvws-h2.icloud-content.com/${state.current}/${name}/\${f}?o=x` } },
        [`${name}Width`]: { value: width },
        [`${name}Height`]: { value: height },
      });
      return json({
        ...(more ? { continuationMarker: 'more' } : {}),
        records: page.flatMap((p) => {
          state.current = p.name;
          return [
            { recordName: `asset-${p.name}`, recordType: 'CPLAsset', fields: { masterRef: { value: { recordName: `master-${p.name}` } }, assetDate: { value: p.taken }, addedDate: { value: p.added }, ...(p.caption ? { extendedDescEnc: { value: Buffer.from(p.caption).toString('base64'), type: 'ENCRYPTED_BYTES' } } : {}) } },
            {
              recordName: `master-${p.name}`,
              recordType: 'CPLMaster',
              fields: p.video
                ? { itemType: { value: 'com.apple.quicktime-movie' }, ...res('resJPEGMed', 2048, 1536, 900_000) }
                : p.small // a small JPEG has no version between its thumbnail and itself
                ? { itemType: { value: 'public.jpeg' }, ...res('resOriginal', 1770, 1180, 400_000), ...res('resJPEGThumb', 480, 320, 40_000) }
                : { itemType: { value: 'public.heic' }, ...res('resOriginal', 4032, 3024, 2_000_000), ...res('resJPEGFull', 4032, 3024, 5_000_000), ...res('resJPEGMed', 2048, 1536, 900_000), ...res('resJPEGThumb', 480, 360, 40_000) },
            },
          ];
        }),
      });
    }
    if (url.pathname.endsWith('/webstream')) {
      if (url.hostname !== 'p77-sharedstreams.icloud.com') return json({ 'X-Apple-MMe-Host': 'p77-sharedstreams.icloud.com' }, 330);
      return json({
        streamName: 'Old album',
        photos: state.photos.map((p) => ({
          photoGuid: p.name,
          caption: p.caption ?? '',
          dateCreated: new Date(p.taken).toISOString(),
          batchDateCreated: new Date(p.added).toISOString(),
          ...(p.video ? { mediaAssetType: 'video' } : {}),
          derivatives: { 342: { checksum: `small-${p.name}`, width: '456', height: '342', fileSize: '30000' }, 2048: { checksum: `large-${p.name}`, width: '2048', height: '1536', fileSize: '900000' } },
        })),
      });
    }
    if (url.pathname.endsWith('/webasseturls')) {
      return json({ items: Object.fromEntries(body.photoGuids.flatMap((guid) => ['small', 'large'].map((s) => [`${s}-${guid}`, { url_location: 'cvws.icloud-content.com', url_path: `/${guid}/${s}.JPG?o=x` }]))) });
    }
    // Each photo's bytes end with its name, so that a test can say which one a place holds.
    if (url.hostname === 'cvws.icloud-content.com') return new Response(Buffer.concat([png(10, 20, 30), Buffer.from(url.pathname.split('/')[1])]));
    return new Response('', { status: 500 });
  };
}

/** A tile: its data as it was last stored, and the hub's pictures of it. `give(key)` may refuse. */
function tile(data = null) {
  const t = { data, stored: [], pictures: new Map(), given: [], refuse: null, every: null };
  t.store = async (value) => {
    t.data = JSON.parse(JSON.stringify(value));
    t.stored.push(t.data);
  };
  t.give = async (key, bytes) => {
    // Whatever is given has been named in the stored data before.
    assert.ok(key in t.data.kept, `${key} is given, but the data does not say that it may hold a photo`);
    assert.ok(!t.data.photos.some((p) => p.key === key), `${key} changes while the tile shows it`);
    const answer = t.refuse?.(key, bytes);
    if (answer) return answer;
    t.given.push(key);
    if (bytes.equals(BLANK)) t.pictures.set(key, null);
    else t.pictures.set(key, bytes);
    return 'kept';
  };
  t.photos = () => [...t.pictures].filter(([, bytes]) => bytes).map(([key]) => key).sort();
  t.shown = () => t.data.photos.map((p) => p.key).sort();
  /** What the places hold, as the days of their photos (the stand-in's PHOTO-n is of n days after 1 January 2025). */
  t.held = () => Object.fromEntries(t.photos().map((key) => [key, new Date(Date.parse('2025-01-01T11:00:00Z') + Number(/PHOTO-(\d+)$/.exec(t.pictures.get(key).toString('latin1'))[1]) * DAY).toISOString().slice(0, 10)]));
  t.said = () => Object.fromEntries(t.data.photos.map((p) => [p.key, p.day]).sort());
  t.sync = (link, state, now = T0) => sync({ link, data: t.data, zone: 'Europe/Berlin', now, every: t.every, send: apple(state), store: t.store, give: t.give });
  return t;
}

// ---------------------------------------------------------------- the link

describe('the photos script takes a link', () => {
  it('of both kinds of shared album, and no other', () => {
    assert.deepEqual(albumOf(` ${NEW_LINK} `), { kind: 'cloudkit', token: '0aBcDeFgHiJkLmNoPqRsTuVwX' });
    assert.deepEqual(albumOf('https://www.icloud.com/shared/album/0aBcDeFgHiJkLmNoPqRsTuVwX?x=1'), { kind: 'cloudkit', token: '0aBcDeFgHiJkLmNoPqRsTuVwX' });
    assert.deepEqual(albumOf(OLD_LINK), { kind: 'streams', token: 'B0Test1234AbCdE' });
    assert.deepEqual(albumOf('https://www.icloud.com/sharedalbum/de-de/#B0Test1234AbCdE;8F3A'), { kind: 'streams', token: 'B0Test1234AbCdE' });
    for (const bad of [
      '', null, 'B0Test1234AbCdE', 'http://www.icloud.com/sharedalbum/#B0Test1234AbCdE', 'https://www.icloud.com.example.org/sharedalbum/#B0Test1234AbCdE',
      'https://user:pw@www.icloud.com/sharedalbum/#B0Test1234AbCdE', 'https://www.icloud.com:8443/sharedalbum/#B0Test1234AbCdE', 'https://www.icloud.com/sharedalbum/#../../x',
      'https://www.icloud.com/photos/', 'https://photos.app.goo.gl/AbCdEfGh', `https://photos.icloud.com/shared/album/${'a'.repeat(600)}`,
    ]) assert.equal(albumOf(bad), null, String(bad));
  });
});

// ---------------------------------------------------------------- reading an album

describe('the photos script reads an album', () => {
  it('open to anyone with the link: resolved, then page by page, the version for a screen, no video, no original in HEIC', async () => {
    const state = { photos: album(230) };
    state.photos[3].video = true;
    Object.assign(state.photos[1], { small: true, caption: 'Grandma\u0000 on\nthe‮ böat' });
    const read = await readAlbum(NEW_LINK, { send: apple(state) });
    assert.equal(read.ok, true);
    assert.equal(read.title, 'Summer at the lake');
    assert.equal(read.photos.length, 229);
    const [first] = read.photos;
    assert.match(first.id, /^[0-9a-f]{12}$/);
    assert.equal(new Date(first.taken).toISOString(), '2025-01-02T11:00:00.000Z');
    assert.equal((await read.urls([first])).get(first.id), 'https://cvws.icloud-content.com/PHOTO-1/resJPEGMed/photo.jpg?o=x');
    // A small JPEG comes as it is; a caption is read, and cleaned.
    const [, second] = read.photos;
    assert.equal((await read.urls([second])).get(second.id), 'https://cvws.icloud-content.com/PHOTO-2/resOriginal/photo.jpg?o=x');
    assert.deepEqual([first.caption, second.caption], ['', 'Grandma on the böat']);
    // The rest goes to the partition the answer named, with the token it gave: the first page, then ten at once.
    assert.deepEqual(state.calls.map((c) => `${c.host} ${c.path.split('/').slice(-3).join('/')}`), ['ckdatabasews.icloud.com public/records/resolve', ...Array(11).fill('p42-ckdatabasews.icloud.com shared/records/query')]);
    assert.equal(state.calls[1].query.get('publicAccessAuthToken'), 'anon+token/1=');
    assert.deepEqual(state.calls[1].body.zoneID, { zoneName: 'SharedSync-1', ownerRecordName: '_owner' });
    assert.ok(state.calls.every((c) => c.redirect === 'manual'));
    // Asked for no more than the tile needs: not where a photo was taken, nor who is in it.
    for (const c of state.calls.slice(1)) assert.ok(c.body.desiredKeys.includes('resJPEGMedRes') && !c.body.desiredKeys.some((k) => /location|people|faces|keywords/i.test(k)));
  });

  it('page after page until the album ends, and no more photos than the tile looks at', async () => {
    const asked = async (n) => {
      const state = { photos: album(n) };
      const read = await readAlbum(NEW_LINK, { send: apple(state) });
      assert.equal(new Set(read.photos.map((p) => p.id)).size, read.photos.length);
      return [read.photos.length, state.calls.slice(1).map((c) => c.body.query.filterBy.find((f) => f.fieldName === 'startRank').fieldValue.value)];
    };
    const ranks = (count) => Array.from({ length: count }, (_, i) => i * 100);
    assert.deepEqual(await asked(61), [61, [0]]);
    assert.deepEqual(await asked(1500), [1500, ranks(21)]);
    assert.deepEqual(await asked(LIMITS.photos + 300), [LIMITS.photos, ranks(LIMITS.photos / 100)]);
  });

  it('of the older kind: on the server the answer names, with its captions, addresses asked for only when needed', async () => {
    const state = { photos: album(3) };
    Object.assign(state.photos[1], { caption: 'Grandma\u0000 on\nthe‮ boat' });
    state.photos[2].video = true;
    const read = await readAlbum(OLD_LINK, { send: apple(state) });
    assert.equal(read.title, 'Old album');
    assert.deepEqual(read.photos.map((p) => p.caption), ['', 'Grandma on the boat']);
    assert.deepEqual(state.calls.map((c) => c.host), ['p23-sharedstreams.icloud.com', 'p77-sharedstreams.icloud.com']);
    const urls = await read.urls([read.photos[1]]);
    assert.deepEqual([...urls.values()], ['https://cvws.icloud-content.com/PHOTO-2/large.JPG?o=x']);
    assert.deepEqual(state.calls.at(-1).body, { photoGuids: ['PHOTO-2'] });
  });

  it('says why an album could not be read', async () => {
    const of = async (link, answer) => {
      const { ok, code, status } = await readAlbum(link, { send: apple({ photos: album(1), answer }) });
      assert.equal(ok, false);
      return status ? `${code} ${status}` : code;
    };
    assert.equal(await of(NEW_LINK, () => new Response('', { status: 404 })), 'not_found');
    assert.equal(await of(NEW_LINK, () => json({ results: [{ serverErrorCode: 'NOT_FOUND' }] })), 'not_found');
    assert.equal(await of(NEW_LINK, () => json({ results: [{ zoneID: { zoneName: 'x' } }] })), 'closed');
    assert.equal(await of(NEW_LINK, (url) => (url.pathname.endsWith('query') ? new Response('', { status: 403 }) : null)), 'closed');
    assert.equal(await of(NEW_LINK, () => new Response('<html>', { status: 200 })), 'changed');
    assert.equal(await of(OLD_LINK, () => new Response('', { status: 404 })), 'not_found');
    assert.equal(await of(OLD_LINK, () => new Response('', { status: 503 })), 'http 503');
    assert.equal(await of(OLD_LINK, () => { throw new TypeError('fetch failed'); }), 'unreachable');
    assert.equal(await of(OLD_LINK, () => { throw new DOMException('late', 'TimeoutError'); }), 'timeout');
    assert.deepEqual(await readAlbum(OLD_LINK, { send: apple({ photos: [] }), deadline: Date.now() - 1 }), { ok: false, code: 'timeout' });
    assert.equal(await of(OLD_LINK, () => new Response(Buffer.alloc(LIMITS.answerBytes + 1))), 'changed');
  });

  it('asks no host but Apple\'s, whatever an answer names', async () => {
    const strange = { photos: album(2) };
    strange.answer = (url) => (url.pathname.endsWith('resolve') ? json({ results: [{ zoneID: { zoneName: 'x' }, anonymousPublicAccess: { token: 't', databasePartition: 'https://p42-ckdatabasews.icloud.com.example.org' } }] }) : null);
    assert.deepEqual(await readAlbum(NEW_LINK, { send: apple(strange) }), { ok: false, code: 'changed' });
    assert.deepEqual(strange.calls.map((c) => c.host), ['ckdatabasews.icloud.com']);
    const moved = { photos: album(2), answer: () => json({ 'X-Apple-MMe-Host': '169.254.169.254' }, 330) };
    assert.deepEqual(await readAlbum(OLD_LINK, { send: apple(moved) }), { ok: false, code: 'changed' });
    assert.deepEqual(moved.calls.map((c) => c.host), ['p23-sharedstreams.icloud.com']);
    // A photo's address elsewhere is not fetched: the photo is left out.
    const elsewhere = { photos: album(2) };
    elsewhere.answer = (url, body) => (url.pathname.endsWith('webasseturls') ? json({ items: { 'large-PHOTO-1': { url_location: 'photos.example.org', url_path: '/1.jpg' }, 'large-PHOTO-2': { url_location: 'cvws.icloud-content.com', url_path: '/2.jpg' } } }) : null);
    const t = tile();
    await t.sync(OLD_LINK, elsewhere);
    assert.equal(t.data.photos.length, 1);
    assert.ok(!elsewhere.calls.some((c) => c.host === 'photos.example.org'));
  });

  it('takes the smallest version that fills a screen, and none the hub would refuse', () => {
    const v = (w, h, size = 1000) => ({ w, h, size });
    assert.deepEqual(bestVersion([v(4032, 3024), v(480, 360), v(1536, 2048)]), v(1536, 2048));
    assert.deepEqual(bestVersion([v(480, 360), v(1024, 768)]), v(1024, 768));
    assert.deepEqual(bestVersion([v(8000, 6000), v(480, 360)]), v(480, 360));
    assert.deepEqual(bestVersion([v(2048, 1536, LIMITS.photoBytes + 1), v(480, 360)]), v(480, 360));
    assert.equal(bestVersion([v(0, 0)]), null);
    assert.equal(cleanText('x'.repeat(300)).length, LIMITS.text);
  });
});

// ---------------------------------------------------------------- the photos of a day

describe('the photos of a day', () => {
  const photos = (n) => album(n).map((p) => ({ ...p, id: p.name }));

  it('are all of a small album', () => {
    assert.equal(photosOfDay(photos(20), '2026-11-27').length, 20);
  });

  it('are the newest four and sixteen others of a larger one, and every photo comes round', () => {
    for (const n of [21, 36, 57, 300]) {
      const all = photos(n);
      const newest = all.slice(-4).map((p) => p.id);
      const seen = new Set();
      const days = Math.ceil((n - 4) / 16);
      for (let d = 0; d < days; d++) {
        const ids = photosOfDay(all, dayIn(T0 + d * DAY, 'Europe/Berlin')).map((p) => p.id);
        assert.equal(new Set(ids).size, 20, `${n} photos, day ${d}`);
        assert.ok(newest.every((id) => ids.includes(id)));
        ids.forEach((id) => seen.add(id));
      }
      assert.equal(seen.size, n, `${n} photos in ${days} days`);
    }
  });

  it('are the same the whole day, in the person\'s time zone', () => {
    assert.equal(dayIn(Date.parse('2026-11-27T23:30:00Z'), 'Europe/Berlin'), '2026-11-28');
    assert.equal(dayIn(Date.parse('2026-11-27T23:30:00Z'), 'no zone'), '2026-11-27');
  });
});

// ---------------------------------------------------------------- the tile in line with its album

describe('the photos script keeps the tile in line with its album', () => {
  it('a first read: the album\'s photos in the order they were taken, told as they arrive, nothing of the link in the data', async () => {
    const t = tile();
    await t.sync(NEW_LINK, { photos: album(12).reverse() });
    assert.deepEqual(t.data.album, { title: 'Summer at the lake', count: 12, readAt: new Date(T0).toISOString(), problem: null });
    assert.deepEqual(t.data.photos.map((p) => p.day), Array.from({ length: 12 }, (_, i) => `2025-01-${String(i + 2).padStart(2, '0')}`));
    assert.deepEqual(t.photos(), t.shown());
    assert.equal(t.data.loading, undefined);
    assert.deepEqual(t.data.setup, { add: true });
    assert.equal(t.stored[0].loading, true);
    assert.ok(t.stored.some((d) => d.loading && d.photos.length > 0 && d.photos.length < 12), 'the first photos show before the last are there');
    assert.doesNotMatch(JSON.stringify(t.stored), /icloud|PHOTO-|token|https/);
  });

  it('nothing new: nothing is given again', async () => {
    const t = tile();
    await t.sync(OLD_LINK, { photos: album(5) });
    t.given = [];
    const state = { photos: album(5) };
    await t.sync(OLD_LINK, state, T0 + HOUR);
    assert.deepEqual(t.given, []);
    assert.equal(t.data.album.readAt, new Date(T0 + HOUR).toISOString());
    assert.ok(!state.calls.some((c) => c.path.endsWith('webasseturls')));
  });

  it('a photo that left the album is blanked, also when no other takes its place, and before new ones come', async () => {
    const t = tile();
    await t.sync(NEW_LINK, { photos: album(5) });
    const gone = t.data.photos.find((p) => p.day === '2025-01-04').key;
    await t.sync(NEW_LINK, { photos: album(5).filter((p) => p.name !== 'PHOTO-3') }, T0 + HOUR);
    assert.equal(t.pictures.get(gone), null);
    assert.equal(t.photos().length, 4);
    assert.deepEqual(t.photos(), t.shown());
    assert.ok(!(gone in t.data.kept));
    // With new ones in its place: blank first, whatever the new ones do.
    const next = t.data.photos[0].key;
    await t.sync(NEW_LINK, { photos: [...album(3, 6), ...album(5).slice(3)], answer: (url) => (url.hostname === 'cvws.icloud-content.com' ? new Response('', { status: 500 }) : null) }, T0 + 2 * HOUR);
    assert.equal(t.pictures.get(next), null);
    assert.deepEqual(t.photos(), t.shown());
  });

  it('another day of a large album: twenty places, never more, each with the photo the data names', async () => {
    const t = tile();
    const photos = album(60);
    await t.sync(NEW_LINK, { photos });
    assert.deepEqual(t.shown(), [...KEYS]);
    const first = t.data.photos.map((p) => p.id);
    await t.sync(NEW_LINK, { photos }, T0 + DAY);
    const second = t.data.photos.map((p) => p.id);
    assert.equal(second.length, 20);
    assert.ok(second.filter((id) => first.includes(id)).length <= 8, 'most photos are others');
    assert.deepEqual(t.photos(), [...KEYS]);
    assert.equal(t.data.album.count, 60);
  });

  describe('when a person puts earlier contents back, while the pictures stay as they are', () => {
    const HALF = HOUR / 2;
    const [a, b, c, d] = album(4);
    /** A tile whose album held a and b, then c and b (and d, when `more`), and whose first contents are put back. */
    const putBack = async (more = []) => {
      const t = tile();
      t.every = HALF;
      await t.sync(NEW_LINK, { photos: [a, b] });
      const earlier = t.data;
      await t.sync(NEW_LINK, { photos: [c, b, ...more] }, T0 + HALF);
      assert.deepEqual(t.held(), t.said());
      t.data = earlier;
      assert.notDeepEqual(t.held(), t.said(), 'the contents name another photo than the place holds');
      return t;
    };

    it('the next refresh puts every photo right', async () => {
      const t = await putBack();
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + 2 * HALF);
      assert.deepEqual(Object.values(t.said()).sort(), ['2025-01-02', '2025-01-03']);
      assert.deepEqual(t.held(), t.said());
    });

    it('a place that the contents do not name is emptied too', async () => {
      const t = await putBack([d]);
      assert.equal(t.photos().length, 3);
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + 2 * HALF);
      assert.equal(t.photos().length, 2);
      assert.deepEqual(t.held(), t.said());
    });

    it('an album that cannot be read just then leaves the doubt, and the photos, for the refresh after it', async () => {
      const t = await putBack();
      const shown = t.said();
      for (const n of [2, 3]) {
        await t.sync(NEW_LINK, { photos: [a, b], answer: () => new Response('', { status: 503 }) }, T0 + n * HALF);
        assert.deepEqual([t.said(), t.data.unsure, t.data.album.problem.code], [shown, true, 'http']);
      }
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + 4 * HALF);
      assert.deepEqual(t.held(), t.said());
      assert.equal(t.data.unsure, undefined);
    });

    it('put back too soon to be noticed, it is right again the next day', async () => {
      const t = await putBack();
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + HALF + 60_000);
      assert.notDeepEqual(t.held(), t.said());
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + DAY);
      assert.deepEqual(t.held(), t.said());
    });

    it('a run that is cut short names every place that may hold another photo', async () => {
      const t = await putBack([d]);
      let given = 0;
      t.refuse = () => (given++ ? 'refused' : null);
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + 2 * HALF);
      for (const key of t.photos()) assert.ok(key in t.data.kept, `${key} holds a photo`);
      t.refuse = null;
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + 3 * HALF);
      assert.equal(t.photos().length, 2);
      assert.deepEqual(t.held(), t.said());
    });

    it('and without that, a refresh half an hour later fetches nothing again', async () => {
      const t = tile();
      t.every = HALF;
      await t.sync(NEW_LINK, { photos: [a, b] });
      t.given = [];
      await t.sync(NEW_LINK, { photos: [a, b] }, T0 + HALF + 90_000);
      assert.deepEqual(t.given, []);
    });
  });

  it('another album: every photo of the one before is gone', async () => {
    const t = tile();
    await t.sync(NEW_LINK, { photos: album(20) });
    await t.sync(OLD_LINK, { photos: album(2, 100) }, T0 + HOUR);
    assert.equal(t.data.album.title, 'Old album');
    assert.equal(t.photos().length, 2);
    assert.deepEqual(t.photos(), t.shown());
  });

  it('a run cut short leaves no photo behind unnoticed: the next one takes every place in hand', async () => {
    const t = tile();
    let n = 0;
    t.refuse = () => {
      if (++n === 4) throw new Error('killed');
      return null;
    };
    await assert.rejects(t.sync(NEW_LINK, { photos: album(10) }), /killed/);
    assert.equal(t.photos().length, 3);
    assert.ok(t.photos().every((key) => key in t.data.kept));
    t.refuse = null;
    await t.sync(NEW_LINK, { photos: album(1) }, T0 + HOUR);
    assert.equal(t.photos().length, 1);
    assert.deepEqual(t.photos(), t.shown());
  });

  it('an album that cannot be read keeps the last photos and says why, since when', async () => {
    const t = tile();
    await t.sync(NEW_LINK, { photos: album(3) });
    const before = t.data;
    const down = { photos: [], answer: () => new Response('', { status: 503 }) };
    await t.sync(NEW_LINK, down, T0 + HOUR);
    await t.sync(NEW_LINK, down, T0 + 2 * HOUR);
    assert.deepEqual(t.data.photos, before.photos);
    assert.deepEqual(t.data.album, { ...before.album, problem: { code: 'http', status: 503, since: new Date(T0 + HOUR).toISOString() } });
    await t.sync(NEW_LINK, { photos: album(3) }, T0 + 3 * HOUR);
    assert.equal(t.data.album.problem, null);
  });

  it('an album that says it is empty is believed only once it stays so', async () => {
    const t = tile();
    await t.sync(OLD_LINK, { photos: album(3) });
    await t.sync(OLD_LINK, { photos: [] }, T0 + HOUR);
    assert.equal(t.data.album.problem.code, 'empty');
    assert.equal(t.photos().length, 3);
    await t.sync(OLD_LINK, { photos: [] }, T0 + 2 * HOUR);
    assert.equal(t.photos().length, 3);
    await t.sync(OLD_LINK, { photos: [] }, T0 + 4 * HOUR);
    assert.deepEqual(t.data.photos, []);
    assert.deepEqual(t.photos(), []);
    assert.equal(t.data.album.problem, null);
  });

  it('a picture the board cannot read is left out; one it has no room for stops the run and is said', async () => {
    const t = tile();
    t.refuse = (key) => (key === 'p02' ? 'unreadable' : null);
    await t.sync(NEW_LINK, { photos: album(4) });
    assert.deepEqual(t.shown(), ['p01', 'p03', 'p04']);
    assert.equal(t.data.album.problem, null);
    const full = tile();
    full.refuse = () => (full.given.length === 2 ? 'refused' : null);
    await full.sync(NEW_LINK, { photos: album(8) });
    assert.equal(full.data.album.problem.code, 'no_room');
    assert.equal(full.data.photos.length, 2);
    const none = tile();
    await none.sync(NEW_LINK, { photos: album(2), answer: (url) => (url.hostname === 'cvws.icloud-content.com' ? new Response('<html>not a picture') : null) });
    assert.equal(none.data.album.problem.code, 'no_photo');
  });

  it('takes nothing from the gallery\'s example or from data of another shape', () => {
    for (const data of [starterExample('photos', 'en', { now: NOW }), null, [], { photos: [{ key: 'p01', id: '0123456789ab' }] }, { kept: { p99: 'x' }, photos: 'x' }]) assert.deepEqual(placesOf(data), { kept: {}, shown: [] });
  });
});

// ---------------------------------------------------------------- the scripts on the command line

/** A workspace in a temporary folder with a stand-in bin/board, which keeps data, secret and pictures in files, and a stand-in for fetch. */
function workspace(lang, data = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-workspace-'));
  temps.push(dir);
  const widget = path.join(dir, 'widgets', 'photos');
  for (const folder of ['bin', 'pictures', 'tmp']) fs.mkdirSync(path.join(dir, folder));
  fs.mkdirSync(widget, { recursive: true });
  for (const file of ['refresh.mjs', 'connect.mjs']) fs.copyFileSync(path.join(STARTER, file), path.join(widget, file));
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
  fs.writeFileSync(path.join(dir, 'photo.png'), png(1, 2, 3));
  fs.writeFileSync(
    path.join(dir, 'bin', 'board'),
    `const fs = require('fs'); const path = require('path'); const at = (...p) => path.join(__dirname, '..', ...p);
const [cmd, sub, ...rest] = process.argv.slice(2);
if (cmd === 'data' && sub === 'get') process.stdout.write(fs.readFileSync(at('data.json'), 'utf8'));
else if (cmd === 'data' && sub === 'set') fs.writeFileSync(at('data.json'), fs.readFileSync(0));
else if (cmd === 'secret' && sub === 'update') fs.writeFileSync(at('secret-' + rest[0]), fs.readFileSync(0));
else if (cmd === 'file' && sub === 'give' && rest[1] === '--widget' && rest[2] === 'photos' && rest[3] === '--as') fs.copyFileSync(rest[0], at('pictures', rest[4]));
else process.exit(2);
`,
  );
  fs.writeFileSync(path.join(dir, 'bin', 'package.json'), '{"type":"commonjs"}');
  // Apple's older service, for two photos.
  fs.writeFileSync(
    path.join(dir, 'fetch.mjs'),
    `import fs from 'node:fs';
const answer = (value) => new Response(JSON.stringify(value));
globalThis.fetch = async (address) => {
  const url = new URL(address);
  if (url.pathname.endsWith('/webstream')) return answer({ streamName: 'Garden', photos: ['a', 'b'].map((photoGuid) => ({ photoGuid, dateCreated: '2026-05-01T10:00:00Z', derivatives: { 1: { checksum: photoGuid, width: 2048, height: 1536 } } })) });
  if (url.pathname.endsWith('/webasseturls')) return answer({ items: Object.fromEntries(['a', 'b'].map((c) => [c, { url_location: 'cvws.icloud-content.com', url_path: '/' + c }])) });
  if (url.hostname === 'cvws.icloud-content.com') return new Response(fs.readFileSync(${JSON.stringify(path.join(dir, 'photo.png'))}));
  return new Response('', { status: 404 });
};
`,
  );
  const read = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : null);
  return { dir, lang, data: () => JSON.parse(read('data.json')), secret: () => read('secret-PHOTOS_ALBUM_LINK'), pictures: () => fs.readdirSync(path.join(dir, 'pictures')).sort(), left: () => fs.readdirSync(path.join(dir, 'tmp')) };
}

function run(ws, script, { env = {}, lines = [] } = {}) {
  return new Promise((resolve) => {
    const args = ['--import', pathToFileURL(path.join(ws.dir, 'fetch.mjs')).href, path.join(ws.dir, 'widgets', 'photos', script)];
    const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH, TMPDIR: path.join(ws.dir, 'tmp'), BOARD_LANGUAGE: ws.lang, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk;
      if (chunk.includes('need-code')) child.stdin.write(`${lines.shift() ?? ''}\n`);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => (err += chunk));
    child.on('close', (code) => resolve({ code, err, steps: out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) }));
  });
}

describe('the photos scripts on the command line', () => {
  it('"Connect an album" keeps the link as the secret and fetches the photos; a refresh then finds nothing to do', async () => {
    const ws = workspace('en', starterExample('photos', 'en', { now: NOW }));
    const result = await run(ws, 'connect.mjs', { lines: [OLD_LINK] });
    assert.deepEqual(result, { code: 0, err: '', steps: [{ step: 'need-code', label: 'The link of your iCloud shared album (https://…)' }, { step: 'done', ok: true, message: 'Garden is connected, with 2 photos.' }] });
    assert.equal(ws.secret(), OLD_LINK);
    assert.deepEqual(ws.pictures(), ['p01', 'p02']);
    assert.deepEqual(ws.left(), []);
    const data = ws.data();
    assert.equal(data.example, undefined);
    assert.deepEqual(data.photos.map((p) => p.key).sort(), ['p01', 'p02']);
    const again = await run(ws, 'refresh.mjs', { env: { PHOTOS_ALBUM_LINK: OLD_LINK } });
    assert.deepEqual([again.code, again.err], [0, '']);
    assert.deepEqual(ws.data().photos, data.photos);
  });

  it('a refresh fetches the photos again when the data is older than the tile\'s own refresh interval explains', async () => {
    // A zone where it is around noon now: an hour ago is the same day there.
    const west = new Date().getUTCHours() - 12;
    const env = { PHOTOS_ALBUM_LINK: OLD_LINK, BOARD_TIME_ZONE: `Etc/GMT${west < 0 ? '-' : '+'}${Math.abs(west)}` };
    for (const [every, fetched] of [['30m', true], ['6h', false]]) {
      const ws = workspace('en');
      assert.equal((await run(ws, 'connect.mjs', { env, lines: [OLD_LINK] })).code, 0);
      fs.writeFileSync(path.join(ws.dir, 'widgets', 'photos', 'widget.json'), JSON.stringify({ refresh: { command: './refresh.mjs', every } }));
      fs.writeFileSync(path.join(ws.dir, 'data.json'), JSON.stringify({ ...ws.data(), refreshedAt: new Date(Date.now() - HOUR).toISOString() }));
      for (const key of ws.pictures()) fs.rmSync(path.join(ws.dir, 'pictures', key));
      const again = await run(ws, 'refresh.mjs', { env });
      assert.deepEqual([again.code, again.err], [0, '']);
      assert.deepEqual(ws.pictures(), fetched ? [...KEYS] : [], every);
      assert.deepEqual(ws.data().photos.map((p) => p.key).sort(), ['p01', 'p02']);
    }
  });

  it('refuses what is no album, and one it cannot read, in the person\'s language, without saying the link, and changes nothing', async () => {
    const ws = workspace('de');
    const wrong = await run(ws, 'connect.mjs', { lines: ['https://photos.app.goo.gl/AbCdEfGh'] });
    assert.equal(wrong.code, 1);
    assert.match(wrong.steps.at(-1).message, /^Das ist kein Link eines geteilten iCloud-Albums\./);
    const unread = await run(ws, 'connect.mjs', { lines: [NEW_LINK] });
    assert.deepEqual(unread.steps.at(-1), { step: 'done', ok: false, message: 'Das Album ließ sich nicht lesen: Apple kennt kein Album unter diesem Link. Nichts wurde geändert.' });
    assert.doesNotMatch(JSON.stringify([wrong, unread]), /AbCdEfGh|0aBcDeFg/);
    assert.equal(ws.secret(), null);
    assert.equal(ws.data(), null);
  });

  it('a refresh leaves the tile as it is until an album is connected', async () => {
    const example = starterExample('photos', 'en', { now: NOW });
    const ws = workspace('en', example);
    assert.equal((await run(ws, 'refresh.mjs')).code, 0);
    assert.deepEqual(ws.data(), example);
  });
});

// ---------------------------------------------------------------- the tile in a browser

const SHOTS = process.env.SHOTS_DIR;
const shot = async (board, name) => {
  if (SHOTS) await board.page.locator('iframe').first().screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const PICTURES = { p01: png(180, 90, 60, 80, 60), p02: png(60, 120, 180, 45, 80), p03: png(80, 150, 90, 80, 60) };
const data = (over = {}) => ({
  album: { title: 'Summer', count: 3, readAt: '2026-11-27T08:00:00Z', problem: null },
  photos: [
    { key: 'p01', id: '000000000001', day: '2026-07-01', caption: '<b>First</b> swim' },
    { key: 'p02', id: '000000000002', day: '2026-07-02' },
    { key: 'p03', id: '000000000003', day: null },
  ],
  kept: { p01: '000000000001', p02: '000000000002', p03: '000000000003' },
  refreshedAt: '2026-11-27T08:00:00Z',
  setup: { add: true },
  ...over,
});
const seen = (board) =>
  board.frame('w').evaluate(() => {
    const image = document.querySelector('.stage > img.on');
    const text = (id) => (document.getElementById(id).hidden ? null : document.getElementById(id).textContent);
    return { picture: image && image.complete && image.naturalWidth ? image.src.split('.').at(-1) : null, alt: image?.alt, caption: text('caption'), position: text('position'), about: text('about'), problem: text('problem'), empty: document.getElementById('empty').innerText.trim() };
  });
/** A moment at which the clock's photo is number `n` of three. */
const turn = (n) => {
  const step = Math.floor(T0 / 10_000);
  return new Date((step - (step % 3) + n) * 10_000);
};
const showing = (board, key) => until(async () => (await seen(board)).picture === key, { message: `the photo ${key}` });

describe('the photos tile', () => {
  it('starts with the photo whose turn it is by the clock, and goes on with buttons, keys and by itself', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('photos', 'en'), data: data(), pictures: PICTURES, width: 758, height: 560 } }, { now: turn(1) });
    if (!board) return t.skip('no Chromium');
    try {
      await showing(board, 'p02');
      const second = await seen(board);
      assert.deepEqual([second.caption, second.alt, second.position], ['2 July 2026', 'Photo of 2 July 2026', '2 of 3']);
      assert.equal(second.about, 'Summer: all 3 photos · as of 09:00');
      const frame = board.frame('w');
      await frame.locator('#next').click();
      await showing(board, 'p03');
      assert.deepEqual([(await seen(board)).caption, (await seen(board)).alt], [null, 'Photo']);
      await frame.locator('#next').press('ArrowRight');
      await showing(board, 'p01');
      // A caption is someone's text: shown as text only.
      assert.equal((await seen(board)).caption, '<b>First</b> swim · 1 July 2026');
      assert.equal(await frame.evaluate(() => document.querySelectorAll('#caption *').length), 0);
      await shot(board, 'photos-opened');
      await frame.locator('#previous').click();
      await showing(board, 'p03');
      assert.equal(await frame.locator('#toggle').getAttribute('aria-label'), 'Stop the slideshow');
      await frame.locator('#toggle').click();
      assert.equal(await frame.locator('#toggle').getAttribute('aria-label'), 'Go on with the slideshow');
      assert.deepEqual(await board.problems(), []);
      assert.deepEqual(await board.writes(), []);
    } finally {
      await board.close();
    }
  });

  it('changes by itself, on the cover too, and passes over a picture that is gone', async (t) => {
    const html = renderStarter('photos', 'en').replace('const SLIDE_MS = 10000;', 'const SLIDE_MS = 400;');
    assert.match(html, /SLIDE_MS = 400;/);
    const board = await openBoard({ w: { html, data: data(), pictures: { ...PICTURES, p02: null }, ...tileFrame({ w: 4, h: 3 }), view: 'cover' } });
    if (!board) return t.skip('no Chromium');
    try {
      const pictures = new Set();
      await until(async () => pictures.add((await seen(board)).picture).size >= 2 && pictures.has('p01') && pictures.has('p03'), { message: 'both photos' });
      assert.ok(!pictures.has('p02'));
      await shot(board, 'photos-cover');
      assert.equal(await board.frame('w').locator('#controls').isVisible(), false);
    } finally {
      await board.close();
    }
  });

  it('says what it shows of a large album, and why an album could not be read, beside its last photos', async (t) => {
    const album = { title: 'Sommer', count: 48, readAt: '2026-11-26T08:00:00Z', problem: { code: 'http', status: 503, since: '2026-11-27T08:00:00Z' } };
    const board = await openBoard({ w: { html: renderStarter('photos', 'de'), data: data({ album }), pictures: PICTURES, width: 360, height: 588 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await seen(board)).picture, { message: 'a photo' });
      const { about, problem } = await seen(board);
      assert.equal(about, 'Sommer: heute 3 von 48 Fotos, morgen andere · Stand 26. Nov., 09:00');
      assert.equal(problem, 'Das Album ließ sich nicht lesen: Apples Server hat mit einem Fehler geantwortet (503). Gezeigt wird der Stand 26. Nov., 09:00.');
      await shot(board, 'photos-phone');
    } finally {
      await board.close();
    }
  });

  it('without photos: an invitation, photos on their way, an empty album, an album that cannot be read', async (t) => {
    const cases = [
      ['fresh', null, false, /^No album yet Connect an iCloud shared album .*whoever sees this tile sees the photos in it/],
      ['on their way', data({ photos: [], loading: true }), false, /^The photos are on their way The first ones appear in a moment\.$/],
      ['pictures not here yet', data(), false, /^The photos are on their way/],
      ['an empty album', data({ photos: [], album: { title: 'Summer', count: 0, readAt: '2026-11-27T08:00:00Z', problem: null } }), true, /^No photos in the album yet New ones appear here within half an hour\.$/],
      ['none could be fetched', data({ photos: [], album: { title: 'Summer', count: 9, readAt: '2026-11-27T08:00:00Z', problem: { code: 'no_photo' } } }), false, /None of the album’s photos could be fetched\./],
    ];
    for (const [name, value, empty, words] of cases) {
      const board = await openBoard({ w: { html: renderStarter('photos', 'en'), data: value, width: 420, height: 420 } });
      if (!board) return t.skip('no Chromium');
      try {
        const said = await until(async () => (await board.log()).empty.at(-1), { message: 'the page saying whether it is empty' });
        assert.equal(said.empty, empty, name);
        assert.match((await seen(board)).empty.replace(/\s+/g, ' '), words, name);
        assert.deepEqual(await board.problems(), [], name);
        await shot(board, `photos-${name.replaceAll(' ', '-')}`);
      } finally {
        await board.close();
      }
    }
  });
});
