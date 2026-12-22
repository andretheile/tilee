#!/usr/bin/env node
// The photos tile's refresh, without a model: it reads an iCloud shared album by its link every 30
// minutes and keeps up to 20 of its photos as the tile's pictures (bin/board file give). An album
// with more photos comes round: each day the tile shows its four newest and sixteen others.
// connect.mjs beside it, "Connect an album", asks for the link and takes its work from here.
//
// The link is a secret of the tile, PHOTOS_ALBUM_LINK: whoever has it can open the whole album. The
// tile's data holds the album's name, how many photos it has, and of each photo shown its day and
// caption, never the link or an address of Apple's.
//
// Two kinds of link are read, both without an Apple account:
//   - https://photos.icloud.com/shared/album/<key>: an album open to anyone with the link, read
//     through CloudKit's web service (records/resolve, then records/query);
//   - https://www.icloud.com/sharedalbum/#<token>: an older album with "Public Website" on, read
//     from Apple's "sharedstreams".
// Apple describes neither for programs, so either may change: the tile then keeps its last photos
// and says that it could not read the album.
//
// Requests go to Apple's hosts only (apiHost and photoHost below; the photos come from
// https://cvws.icloud-content.com), https only, no redirect followed, each answer bounded in size
// and time. The photos pass through this script's memory and its
// temporary folder, which goes with the run; the hub draws each anew from its pixels, so that place
// and camera (EXIF) are not kept.
//
// A script cannot take a picture away, only replace it. So a photo that left the album, or that is
// not among today's, is replaced by another one or by a blank picture, those that left the album
// first. `kept` in the data names every place that holds a photo, or may hold one ('', written before
// a photo is given), so that a run that is cut short leaves none behind unnoticed.
//
// `kept` is this script's own note: the board does not tell a script what its pictures are. It relies
// on nobody but this script writing the data, and that does not always hold: a person can put a tile's
// earlier contents back, and the pictures stay as they are. Such contents carry the `refreshedAt` of
// their time, so the note is believed only while it is of today and no older than one and a half
// refresh intervals (`believed`). Otherwise every place may hold anything, and all photos of the day
// are fetched again. Contents put back within that time go unnoticed until the next day at most.

import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';

// The language of what the script says to the person, the account's (the runner gives every script BOARD_LANGUAGE).
const LANGUAGE = process.env.BOARD_LANGUAGE === 'de' ? 'de' : 'en';

export const SECRET = 'PHOTOS_ALBUM_LINK';
export const LIMITS = Object.freeze({
  shown: 20, // the hub keeps at most 20 pictures a tile
  newest: 4, // of them, the photos added last, when the album has more
  photos: 5000, // photos read of one album (Apple's own limit of an older shared album)
  answerBytes: 12 * 1024 * 1024,
  photoBytes: 20 * 1024 * 1024, // what the hub takes as one picture
  photoPixels: 24_000_000,
  longSide: 1600, // the smallest version at least this long is taken
  requestMs: 12_000,
  albumMs: 32_000, // Apple took three seconds for a page of 60 photos (December 2026), and as long for several at once
  startMs: 40_000, // no photo is started later than this into a run (a refresh has 60 seconds)
  text: 200,
  title: 80,
  emptyMs: 3 * 3_600_000, // an album that had photos counts as empty only after this long
});

/** The keys of the tile's pictures. */
export const KEYS = Object.freeze(Array.from({ length: LIMITS.shown }, (_, i) => `p${String(i + 1).padStart(2, '0')}`));

/** One part of a PNG file: its length, its name, its bytes, their checksum. */
function pngChunk(name, bytes) {
  const named = Buffer.concat([Buffer.from(name, 'latin1'), bytes]);
  const ends = Buffer.alloc(8);
  ends.writeUInt32BE(bytes.length, 0);
  ends.writeUInt32BE(crc32(named), 4);
  return Buffer.concat([ends.subarray(0, 4), named, ends.subarray(4)]);
}

/**
 * One transparent pixel, for a place that shall hold no photo. Made here rather than written out in
 * base64: the check of a copy takes a long run of such characters for a key.
 */
export const BLANK = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  pngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])), // 1 x 1, 8 bits, colour with alpha
  pngChunk('IDAT', deflateSync(Buffer.alloc(5))), // the row's filter and four zeros
  pngChunk('IEND', Buffer.alloc(0)),
]);

const TEXT = {
  en: {
    linkLabel: 'The link of your iCloud shared album (https://…)',
    badLink: 'That is not the link of an iCloud shared album. It starts with https://photos.icloud.com/shared/album/ or https://www.icloud.com/sharedalbum/. Press “Connect an album” again and paste it.',
    notRead: 'The album could not be read: {why} Nothing was changed.',
    connected: '{title} is connected, with {n} photos.',
    connectedMore: '{title} is connected, with {n} photos. The rest of today’s photos follow within half an hour.',
    connectedEmpty: '{title} is connected. It has no photos yet; new ones appear within half an hour.',
    notStored: 'The album could be read, but its photos could not be kept. Try again in a moment.',
    album: 'The album',
  },
  de: {
    linkLabel: 'Der Link deines geteilten iCloud-Albums (https://…)',
    badLink: 'Das ist kein Link eines geteilten iCloud-Albums. Er beginnt mit https://photos.icloud.com/shared/album/ oder https://www.icloud.com/sharedalbum/. Drück noch einmal auf „Album verbinden“ und füg ihn ein.',
    notRead: 'Das Album ließ sich nicht lesen: {why} Nichts wurde geändert.',
    connected: '{title} ist verbunden, mit {n} Fotos.',
    connectedMore: '{title} ist verbunden, mit {n} Fotos. Die übrigen Fotos von heute folgen innerhalb einer halben Stunde.',
    connectedEmpty: '{title} ist verbunden. Es hat noch keine Fotos; neue erscheinen innerhalb einer halben Stunde.',
    notStored: 'Das Album ließ sich lesen, aber seine Fotos ließen sich nicht behalten. Versuch es gleich noch einmal.',
    album: 'Das Album',
  },
};

// Why an album could not be read, as the connect script says it; the tile has these in its own strings.
const WHY = {
  en: {
    not_found: 'Apple knows no album under this link.',
    closed: 'it is not open to anyone with the link.',
    unreachable: 'Apple’s server could not be reached.',
    timeout: 'Apple’s server did not answer in time.',
    http: 'Apple’s server answered with an error ({status}).',
    changed: 'Apple’s answer is not one this tile understands.',
  },
  de: {
    not_found: 'Apple kennt kein Album unter diesem Link.',
    closed: 'Es ist nicht für alle mit dem Link geöffnet.',
    unreachable: 'Apples Server war nicht erreichbar.',
    timeout: 'Apples Server hat nicht rechtzeitig geantwortet.',
    http: 'Apples Server hat mit einem Fehler geantwortet ({status}).',
    changed: 'Diese Kachel versteht Apples Antwort nicht.',
  },
};

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Control characters, and characters that hide or reorder text.
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF0-\uFFFB]|\uDB40[\uDC00-\uDC7F]/g;

/** One line of text from an album (its name, a caption): no control or hidden characters, at most `max` characters. */
export function cleanText(value, max = LIMITS.text) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\r\n\t\f\v]+/g, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

// ------------------------------------------------------------------------------------- the link

/** What a link names, `{ kind: 'cloudkit' | 'streams', token }`, or null when it is no link of a shared album. */
export function albumOf(link) {
  if (typeof link !== 'string') return null;
  const text = link.trim();
  if (!text || text.length > 500) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  const host = url.hostname;
  if (host === 'photos.icloud.com' || host === 'www.icloud.com') {
    const m = /^\/shared\/album\/([A-Za-z0-9_-]{10,64})\/?$/.exec(url.pathname);
    if (m) return { kind: 'cloudkit', token: m[1] };
  }
  if (host === 'www.icloud.com' && /^\/sharedalbum(\/[a-z]{2}(-[a-z]{2,4})?)?\/?$/i.test(url.pathname)) {
    const m = /^#([A-Za-z0-9]{8,40})(;.*)?$/.exec(url.hash);
    if (m) return { kind: 'streams', token: m[1] };
  }
  return null;
}

// -------------------------------------------------------------------------------- asking Apple

class Fault extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const apiHost = /^(p\d{1,4}-)?(ckdatabasews|sharedstreams)\.icloud\.com$/;
const photoHost = /^([a-z0-9-]+\.)+(icloud-content|icloud)\.com$/;

/** One request, to a host `hosts` allows: `{ status, bytes }`. Throws a Fault. `send` is fetch; the tests give a stand-in. */
async function ask(address, { hosts, body, maxBytes, deadline, send = fetch }) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Fault('changed');
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.test(url.hostname)) throw new Fault('changed');
  const left = Math.min(LIMITS.requestMs, deadline - Date.now());
  if (left <= 0) throw new Fault('timeout');
  try {
    const res = await send(url.href, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(left),
      headers: body === undefined ? {} : { 'content-type': 'application/json', origin: 'https://www.icloud.com' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const chunks = [];
    let size = 0;
    if (Number(res.headers.get('content-length')) > maxBytes) {
      await res.body?.cancel();
      throw new Fault('changed');
    }
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size > maxBytes) throw new Fault('changed'); // leaving the loop ends the answer
      chunks.push(chunk);
    }
    return { status: res.status, bytes: Buffer.concat(chunks) };
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'unreachable');
  }
}

/** A question to one of Apple's services: `{ status, json }`, `json` null when the answer is none. */
async function question(address, body, options) {
  const { status, bytes } = await ask(address, { ...options, hosts: apiHost, body, maxBytes: LIMITS.answerBytes });
  let json = null;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    // Told by its status.
  }
  return { status, json: isObject(json) ? json : null };
}

function refuse(status) {
  if (status === 404 || status === 410) throw new Fault('not_found');
  if (status === 401 || status === 403 || status === 421) throw new Fault('closed');
  if (status !== 200) throw new Fault('http', status);
}

/**
 * The version of a photo the tile takes: the smallest one whose long side has LIMITS.longSide pixels,
 * else the largest; none that the hub would refuse for its size.
 */
export function bestVersion(versions) {
  const fine = versions.filter((v) => v.w > 0 && v.h > 0 && v.w * v.h <= LIMITS.photoPixels && !(v.size > LIMITS.photoBytes));
  const long = (v) => Math.max(v.w, v.h);
  fine.sort((a, b) => long(a) - long(b));
  return fine.find((v) => long(v) >= LIMITS.longSide) ?? fine.at(-1) ?? null;
}

const idOf = (ref) => createHash('sha256').update(ref).digest('hex').slice(0, 12);
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const timeOf = (value) => {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) < 8e15 ? ms : null;
};

// ------------------------------------------------- an album open to anyone with the link (CloudKit)

const CLOUDKIT = '/database/1/com.apple.photos.cloud/production';
const PAGE = 200; // records of an answer: a photo is two, its asset and its master
const PAGES = 10; // answers asked for at the same time

// The fields asked for, and no others: a record also holds where the photo was taken and who is in it.
const VERSIONS = ['resOriginal', 'resJPEGFull', 'resJPEGLarge', 'resJPEGMed', 'resJPEGThumb'];
const FIELDS = ['masterRef', 'assetDate', 'addedDate', 'extendedDescEnc', 'itemType', ...VERSIONS.flatMap((v) => ['Res', 'Width', 'Height', 'FileType'].map((part) => v + part))];

async function readCloudKit(token, options) {
  const resolved = await question(`https://ckdatabasews.icloud.com${CLOUDKIT}/public/records/resolve?remapEnums=true`, { shortGUIDs: [{ value: token }] }, options);
  refuse(resolved.status);
  const found = resolved.json?.results?.[0];
  if (!isObject(found)) throw new Fault('changed');
  if (found.serverErrorCode) throw new Fault(/NOT_FOUND|UNKNOWN_ITEM|BAD_REQUEST/.test(String(found.serverErrorCode)) ? 'not_found' : 'closed');
  const access = found.anonymousPublicAccess;
  if (!isObject(access) || typeof access.token !== 'string') throw new Fault('closed');
  if (!isObject(found.zoneID)) throw new Fault('changed');
  let host;
  try {
    host = new URL(String(access.databasePartition)).hostname;
  } catch {
    throw new Fault('changed');
  }
  const address = `https://${host}${CLOUDKIT}/shared/records/query?remapEnums=true&publicAccessAuthToken=${encodeURIComponent(access.token)}`;

  /** The photos from place `startRank` on, in the order they were taken; `more` when the album goes on after them. */
  const page = async (startRank) => {
    const { status, json } = await question(
      address,
      {
        zoneID: found.zoneID,
        resultsLimit: PAGE,
        desiredKeys: FIELDS,
        query: {
          recordType: 'CPLAssetAndMasterByAssetDateWithoutHiddenOrDeleted',
          filterBy: [
            { fieldName: 'startRank', comparator: 'EQUALS', fieldValue: { type: 'INT64', value: startRank } },
            { fieldName: 'direction', comparator: 'EQUALS', fieldValue: { type: 'STRING', value: 'ASCENDING' } },
          ],
        },
      },
      options,
    );
    refuse(status);
    if (!Array.isArray(json?.records)) throw new Fault('changed');
    return { records: json.records, more: typeof json.continuationMarker === 'string' || json.records.length >= PAGE };
  };
  const step = PAGE / 2;
  const pages = [await page(0)];
  while (pages.at(-1).more && pages.length * step < LIMITS.photos) {
    const count = Math.min(PAGES, LIMITS.photos / step - pages.length);
    pages.push(...(await Promise.all(Array.from({ length: count }, (_, i) => page((pages.length + i) * step)))));
  }

  const assets = new Map();
  const masters = new Map();
  for (const record of pages.flatMap((p) => p.records)) {
    if (!isObject(record) || !isObject(record.fields) || typeof record.recordName !== 'string') continue;
    if (record.recordType === 'CPLAsset') assets.set(record.recordName, record.fields);
    else if (record.recordType === 'CPLMaster') masters.set(record.recordName, record.fields);
  }

  const photos = [];
  for (const [name, asset] of assets) {
    const master = masters.get(asset.masterRef?.value?.recordName) ?? {};
    // An edited photo has versions of its own; the original's stand for one that was not edited.
    const version = bestVersion(versionsOf(asset)) ?? bestVersion(versionsOf(master));
    if (!version || isVideo(master)) continue;
    photos.push({ id: idOf(name), taken: timeOf(asset.assetDate?.value), added: timeOf(asset.addedDate?.value), caption: cleanText(textOf(asset.extendedDescEnc?.value)), url: version.url });
  }
  return {
    title: cleanText(found.share?.fields?.['cloudkit.title']?.value, LIMITS.title),
    photos,
    urls: async (wanted) => new Map(wanted.map((p) => [p.id, p.url])),
  };
}

/** A text field of a record, which Apple writes in base64 (its type is ENCRYPTED_BYTES, but it is open to whoever has the link). */
const textOf = (value) => (typeof value === 'string' ? Buffer.from(value, 'base64').toString('utf8') : '');

const isVideo = (master) => /movie|video|mpeg|quicktime/i.test(String(master.itemType?.value ?? ''));

/**
 * The versions of a record that a browser shows: its JPEGs, and its original when it is a JPEG or a
 * PNG. Apple names its host for HTTP/2 (cvws-h2), which fetch here does not speak; cvws serves the same.
 */
function versionsOf(fields) {
  const versions = [];
  for (const [key, field] of Object.entries(fields)) {
    const m = /^(res(?:JPEG[A-Za-z]*|Original))Res$/.exec(key);
    const url = field?.value?.downloadURL;
    if (!m || typeof url !== 'string') continue;
    if (m[1] === 'resOriginal' && !/^public\.(jpeg|png)$/.test(String(fields.resOriginalFileType?.value ?? fields.itemType?.value ?? ''))) continue;
    versions.push({ w: number(fields[`${m[1]}Width`]?.value), h: number(fields[`${m[1]}Height`]?.value), size: number(field.value.size), url: url.replace('${f}', 'photo.jpg').replace(/^https:\/\/cvws-h2\./, 'https://cvws.') });
  }
  return versions;
}

// ------------------------------------------------------- an older album with its public website on

async function readStreams(token, options) {
  let base = `https://p23-sharedstreams.icloud.com/${token}/sharedstreams`;
  let answer;
  for (let hop = 0; ; hop++) {
    answer = await question(`${base}/webstream`, { streamCtag: null }, options);
    // The album lives on another of Apple's servers, which the answer names.
    const host = answer.json?.['X-Apple-MMe-Host'];
    if (typeof host !== 'string') break;
    if (hop >= 3 || !apiHost.test(host)) throw new Fault('changed');
    base = `https://${host}/${token}/sharedstreams`;
  }
  refuse(answer.status);
  if (!Array.isArray(answer.json?.photos)) throw new Fault('changed');
  const photos = [];
  for (const p of answer.json.photos.slice(0, LIMITS.photos)) {
    if (!isObject(p) || typeof p.photoGuid !== 'string' || p.mediaAssetType === 'video' || !isObject(p.derivatives)) continue;
    const version = bestVersion(
      Object.values(p.derivatives)
        .filter((d) => isObject(d) && typeof d.checksum === 'string')
        .map((d) => ({ w: number(d.width), h: number(d.height), size: number(d.fileSize), checksum: d.checksum })),
    );
    if (!version) continue;
    photos.push({ id: idOf(p.photoGuid), taken: timeOf(p.dateCreated), added: timeOf(p.batchDateCreated), caption: cleanText(p.caption), guid: p.photoGuid, checksum: version.checksum });
  }
  return {
    title: cleanText(answer.json.streamName, LIMITS.title),
    photos,
    urls: async (wanted) => {
      const { status, json } = await question(`${base}/webasseturls`, { photoGuids: wanted.map((p) => p.guid) }, options);
      refuse(status);
      if (!isObject(json?.items)) throw new Fault('changed');
      const urls = new Map();
      for (const p of wanted) {
        const item = json.items[p.checksum];
        if (isObject(item) && typeof item.url_location === 'string' && typeof item.url_path === 'string') urls.set(p.id, `https://${item.url_location}${item.url_path}`);
      }
      return urls;
    },
  };
}

/**
 * Reads an album: `{ ok: true, title, photos, urls }`, each photo `{ id, taken, added, caption }` and
 * `urls(photos)` a map from their ids to where they are fetched now; or `{ ok: false, code, status? }`,
 * `code` one of not_found, closed, unreachable, timeout, http, changed.
 */
export async function readAlbum(link, { send, deadline = Date.now() + LIMITS.albumMs } = {}) {
  const album = albumOf(link);
  if (!album) return { ok: false, code: 'not_found' };
  try {
    return { ok: true, ...(await (album.kind === 'cloudkit' ? readCloudKit : readStreams)(album.token, { send, deadline })) };
  } catch (error) {
    if (error instanceof Fault) return { ok: false, code: error.code, ...(error.status ? { status: error.status } : {}) };
    return { ok: false, code: 'changed' };
  }
}

/** A photo's bytes, or null when they are no picture the hub takes or could not be fetched. */
async function fetchPhoto(url, options) {
  try {
    const { status, bytes } = await ask(url, { ...options, hosts: photoHost, maxBytes: LIMITS.photoBytes });
    const start = bytes.subarray(0, 12).toString('latin1');
    const picture = start.startsWith('\xFF\xD8\xFF') || start.startsWith('\x89PNG\r\n') || start.startsWith('GIF8') || (start.startsWith('RIFF') && start.endsWith('WEBP'));
    return status === 200 && picture ? bytes : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------- which photos today

/** The calendar day of a time in a zone, "YYYY-MM-DD". */
export function dayIn(ms, zone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/**
 * The photos of a day: all of a small album; of a larger one the LIMITS.newest added last, and of
 * the others the next ones each day in an order of their own, so that every photo comes round.
 */
export function photosOfDay(photos, day) {
  if (photos.length <= LIMITS.shown) return photos;
  const byAdded = [...photos].sort((a, b) => (b.added ?? 0) - (a.added ?? 0) || (a.id < b.id ? -1 : 1));
  const others = byAdded.slice(LIMITS.newest).sort((a, b) => (a.id < b.id ? -1 : 1));
  const each = LIMITS.shown - LIMITS.newest;
  const from = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000) * each;
  return [...byAdded.slice(0, LIMITS.newest), ...Array.from({ length: Math.min(each, others.length) }, (_, i) => others[(from + i) % others.length])];
}

// ------------------------------------------------------------------------------- the tile's data

const ID = /^[0-9a-f]{12}$/;

/** What the data says the tile's places hold: `kept`, key to photo, and `shown`, the photos it shows. */
export function placesOf(data) {
  const kept = {};
  const shown = [];
  if (!isObject(data) || data.example === true) return { kept, shown };
  if (isObject(data.kept)) for (const key of KEYS) if (typeof data.kept[key] === 'string') kept[key] = data.kept[key];
  for (const p of Array.isArray(data.photos) ? data.photos : []) {
    if (isObject(p) && KEYS.includes(p.key) && ID.test(p.id) && kept[p.key] === p.id && !shown.some((s) => s.key === p.key || s.id === p.id)) shown.push(p);
  }
  return { kept, shown };
}

/** Whether the data can be taken as the last word on what the places hold (see the top). `every` is the time between refreshes, null when unknown. */
export function believed(data, { now, zone, every = null }) {
  if (!isObject(data) || data.example === true) return true; // it names no place, and nothing is shown
  const at = Date.parse(data.refreshedAt);
  if (data.unsure === true || !(at <= now) || dayIn(at, zone) !== dayIn(now, zone)) return false;
  return every === null || now - at <= 1.5 * every;
}

const inOrder = (photos) => [...photos].sort((a, b) => ((a.day ?? '') < (b.day ?? '') ? -1 : (a.day ?? '') > (b.day ?? '') ? 1 : a.id < b.id ? -1 : 1));

/**
 * Brings the tile in line with its album: reads it, chooses the photos of the day, puts those that
 * are missing into free places and blanks what is left over. `store(data)` stores the tile's data and
 * `give(key, bytes)` keeps a picture and says 'kept', 'unreadable' (this one the board cannot read)
 * or 'refused' (it takes no more now). An album that cannot be read leaves the photos as they are,
 * with `album.problem` saying why, and `unsure` when they were in doubt. `every` is the time between
 * refreshes in milliseconds. Returns `{ album, data, waiting }`, `waiting` the photos of today
 * still to come.
 */
export async function sync({ link, data, zone = 'UTC', now = Date.now(), send, store, give, started = Date.now(), album, every }) {
  const iso = new Date(now).toISOString();
  const { kept: noted, shown } = placesOf(data);
  const sure = believed(data, { now, zone, every });
  const before = isObject(data) && data.example !== true && isObject(data.album) ? data.album : null;
  const said = (code, status) => ({ code, ...(status ? { status } : {}), since: before?.problem?.code === code && typeof before.problem.since === 'string' ? before.problem.since : iso });
  album ??= await readAlbum(link, { send });

  // iCloud now and then answers with no photos for an album that has some: believed once it stays so.
  let problem = album.ok ? null : said(album.code, album.status);
  if (album.ok && album.photos.length === 0 && shown.length > 0) {
    const empty = said('empty');
    if (now - Date.parse(empty.since) < LIMITS.emptyMs) problem = empty;
  }
  if (problem) {
    const next = {
      album: { title: before?.title ?? '', count: before?.count ?? 0, readAt: before?.readAt ?? null, problem },
      photos: shown,
      kept: noted,
      ...(sure ? {} : { unsure: true }),
      refreshedAt: iso,
      setup: { add: true },
    };
    await store(next);
    return { album, data: next, waiting: 0 };
  }

  const kept = sure ? noted : Object.fromEntries(KEYS.map((key) => [key, '']));
  const today = photosOfDay(album.photos, dayIn(now, zone));
  const chosen = new Map(today.map((p) => [p.id, p]));
  const inAlbum = new Set(album.photos.map((p) => p.id));
  const entry = (p, key) => ({ key, id: p.id, day: p.taken === null ? null : dayIn(p.taken, zone), ...(p.caption ? { caption: p.caption } : {}) });
  const photos = (sure ? shown : []).filter((s) => chosen.has(s.id)).map((s) => entry(chosen.get(s.id), s.key));
  const missing = today.filter((p) => !photos.some((s) => s.id === p.id));
  const staying = new Set(photos.map((s) => s.key));
  let waiting = missing.length;
  const next = (trouble = null) => ({
    album: { title: album.title, count: album.photos.length, readAt: iso, problem: trouble },
    photos: inOrder(photos),
    kept: { ...kept },
    ...(waiting && !trouble ? { loading: true } : {}),
    refreshedAt: iso,
    setup: { add: true },
  });

  const leaving = KEYS.filter((key) => key in kept && !staying.has(key));
  // What goes is no longer shown from here on, before a picture changes under it.
  if (leaving.length || waiting) await store(next());

  let refused = false; // the board kept a picture no longer: nothing more is tried
  const keep = async (key, bytes) => {
    const answer = refused ? 'refused' : await give(key, bytes);
    if (answer === 'refused') refused = true;
    return answer;
  };
  // Blank at once: a photo that left the album, and a place that gets no other photo. In doubt only
  // the latter: every other place gets its photo in this run or stays noted as one that may hold any.
  const blank = new Set([...leaving.filter((key) => sure && !inAlbum.has(kept[key])), ...leaving.slice(waiting)]);
  for (const key of blank) if ((await keep(key, BLANK)) === 'kept') delete kept[key];

  if (waiting && !refused) {
    const places = KEYS.filter((key) => !staying.has(key)).sort((a, b) => Number(b in kept) - Number(a in kept));
    const plan = missing.map((photo, i) => ({ photo, key: places[i], held: kept[places[i]], tried: false }));
    for (const { key } of plan) kept[key] = ''; // from here on it may hold either
    await store(next());
    let urls = new Map();
    try {
      urls = await album.urls(missing);
    } catch {
      // None of them this time; the next refresh asks again.
    }
    const deadline = started + LIMITS.startMs + LIMITS.requestMs;
    const queue = [...plan];
    let turn = Promise.resolve(); // two photos are fetched at a time, one at a time goes to the board
    const place = async (job, bytes) => {
      if (refused) return;
      const answer = await keep(job.key, bytes);
      job.tried = answer !== 'unreadable'; // then the place holds what it held
      if (answer !== 'kept') return;
      kept[job.key] = job.photo.id;
      photos.push(entry(job.photo, job.key));
      waiting--;
      // The first photos show while the others are on their way.
      if (waiting && photos.length % 5 === 1) await store(next());
    };
    const worker = async () => {
      for (let job = queue.shift(); job && !refused && Date.now() - started < LIMITS.startMs; job = queue.shift()) {
        const url = urls.get(job.photo.id);
        const bytes = url ? await fetchPhoto(url, { send, deadline }) : null;
        if (!bytes) continue;
        turn = turn.then(() => place(job, bytes));
        await turn;
      }
    };
    await Promise.all([worker(), worker()]);
    for (const { key, held, tried } of plan) {
      if (tried) continue;
      if (held === undefined) delete kept[key];
      else kept[key] = held;
    }
  }
  const last = next(refused ? said('no_room') : waiting && photos.length === 0 ? said('no_photo') : null);
  await store(last);
  return { album, data: last, waiting };
}

// ------------------------------------------------------------------------------- command line

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIDGET = path.basename(HERE);
const BOARD_CLI = path.join(HERE, '..', '..', 'bin', 'board');
const run = promisify(execFile);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function board(args, input) {
  return execFileSync(process.execPath, [BOARD_CLI, ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
}
/** The time between two refreshes in milliseconds, from this tile's own widget.json; null when it does not say. */
function interval() {
  try {
    const m = /^(\d{1,4})(m|h|d)$/.exec(JSON.parse(readFileSync(path.join(HERE, 'widget.json'), 'utf8')).refresh.every);
    return m ? Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2]] : null;
  } catch {
    return null;
  }
}
const dataNow = () => JSON.parse(board(['data', 'get', WIDGET]));

/** `sync` with this tile's own data, pictures and time zone. */
async function syncTile(link, album, started) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'photos-'));
  try {
    return await sync({
      link,
      album,
      started,
      data: dataNow(),
      every: interval(),
      zone: process.env.BOARD_TIME_ZONE || 'UTC',
      store: async (value) => void board(['data', 'set', WIDGET, '-'], JSON.stringify(value)),
      give: async (key, bytes) => {
        const file = path.join(folder, key);
        writeFileSync(file, bytes, { mode: 0o600 });
        // The board takes a few pictures at a time and says so when it is busy: three tries.
        for (let attempt = 0; ; attempt++) {
          try {
            await run(process.execPath, [BOARD_CLI, 'file', 'give', file, '--widget', WIDGET, '--as', key]);
            return 'kept';
          } catch (error) {
            const why = String(error.stderr ?? '').trim();
            if (/not kept as a picture/.test(why)) return 'unreadable';
            if (attempt === 2) {
              console.error(`the board did not keep a picture: ${why.slice(0, 300)}`);
              return 'refused';
            }
            await pause(1500);
          }
        }
      },
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export async function refresh() {
  const link = process.env[SECRET];
  if (!albumOf(link)) return; // nothing is connected yet: an example or an invitation stays as it is
  await syncTile(link, undefined, Date.now());
}

export async function connect() {
  const T = TEXT[LANGUAGE] ?? TEXT.en;
  const say = (step) => process.stdout.write(`${JSON.stringify(step)}\n`);
  const finish = (ok, message) => {
    say({ step: 'done', ok, message });
    process.exit(ok ? 0 : 1);
  };
  const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  say({ step: 'need-code', label: T.linkLabel });
  const link = String((await input.next()).value ?? '').trim();
  if (!albumOf(link)) finish(false, T.badLink);
  const started = Date.now();
  const album = await readAlbum(link);
  if (!album.ok) {
    const why = WHY[LANGUAGE] ?? WHY.en;
    finish(false, fill(T.notRead, { why: fill(why[album.code] ?? why.changed, { status: album.status ?? '' }) }));
  }
  let result;
  try {
    board(['secret', 'update', SECRET], link);
    result = await syncTile(link, album, started);
  } catch {
    finish(false, T.notStored);
  }
  if (result.data.album.problem?.code === 'no_room') finish(false, T.notStored);
  const text = album.photos.length === 0 ? T.connectedEmpty : result.waiting ? T.connectedMore : T.connected;
  finish(true, fill(text, { title: album.title || T.album, n: album.photos.length }));
}

/** Runs one of the two commands. Nothing of the link or of the album goes to the output: only what failed. */
export async function main(name, work) {
  try {
    await work();
  } catch (error) {
    console.error(`photos ${name} failed: ${error.status !== undefined ? 'bin/board could not read or store the data (see above)' : error.name}`);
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
