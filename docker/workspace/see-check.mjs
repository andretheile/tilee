// Has a tile drawn in a built workspace image, as a builder's look at it is, and says what that takes: the image takes
// the newest browser that Debian has, so whether it still starts behind its fence only the image can say
// (.github/workflows/workspace-image.yml). What it stands on is checked by crates/workspace/tests/machine/see.rs.
//
//   docker run --rm --network none --cpus 2 --memory 2g -v "$PWD/docker/workspace/see-check.mjs:/see-check.mjs:ro" \
//     --entrypoint node <image> /see-check.mjs
//
// A path after it is where the picture goes.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';

const TILE = '/opt/board/workspace-template/examples/weather';
const TILES = 'https://tiles.tilee.invalid';
const TIMES = 5;

const userId = Number(/^browser:[^:]*:(\d+):/m.exec(fs.readFileSync('/etc/passwd', 'utf8'))[1]);
const [now, HOUR, DAY] = [Date.UTC(2026, 11, 25, 9), 3_600_000, 86_400_000];
const data = {
  location: 'Berlin', timezone: 'Europe/Berlin', fetchedAt: new Date(now).toISOString(), units: { temperature: '°C', wind: 'km/h' },
  current: { time: new Date(now).toISOString(), temperature: 3, feelsLike: 0, code: 61, wind: 14, isDay: true },
  hourly: Array.from({ length: 48 }, (_, hour) => ({
    time: new Date(now + hour * HOUR).toISOString(), temperature: Math.round(6 * Math.sin(hour / 4)), precipitationProbability: hour * 2, code: hour % 5 ? 61 : 2,
  })),
  daily: Array.from({ length: 7 }, (_, day) => ({
    date: new Date(now + day * DAY).toISOString().slice(0, 10), code: [61, 3, 71, 0, 2, 80, 95][day], max: 5 - day, min: -day, precipitationProbability: day * 12, precipitation: day,
  })),
};
const view = (caption, width, height, is_open, by_finger) => ({ caption, width, height, is_open, by_finger, shows: by_finger && !is_open ? 'band' : 'whole', is_pictured: true, says: [] });
const around = {
  tile: `${TILES}/w/weather/`,
  says: [{ type: 'board:init', name: 'weather', data }],
  colours: { page: '#f4f4f5', card: '#ffffff', text: '#18181b', quiet: '#52525b' },
  is_dark: false,
  locale: 'en-GB',
  views: [view('Phone', 358, 340, false, true), view('Computer', 420, 340, false, false), view('Phone, opened', 390, 760, true, true), view('Computer, opened', 1000, 700, true, false)],
};
// The board of its person, the same in the dark, and the same in another language.
const request = { board: 'https://board.tilee.invalid', title: 'Weather', time_zone: 'Europe/Berlin', says: [], boards: [around, { ...around, is_dark: true }, { ...around, locale: 'de-DE' }], timeout_s: 30 };
const page = `<!doctype html><style>
  :root { --board-bg: #ffffff; --board-surface: #f4f4f5; --board-fg: #18181b; --board-muted: #52525b; --board-border: #e4e4e7; --board-accent: #2563eb; }
</style><script>
  window.board = { locale: 'en-GB', onData: (show) => {
    addEventListener('message', ({ data }) => { if (data.type === 'board:init') show(data.data); });
    parent.postMessage({ type: 'board:ready' }, '*');
  } };
</script>${fs.readFileSync(`${TILE}/index.html`, 'utf8')}`;
const loaded = { headers: [['content-type', 'text/html; charset=utf-8']], body: Buffer.from(page).toString('base64') };

/** The memory that is its processes' alone, in MB. */
function memory() {
  let kilobytes = 0;
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    let status;
    try { status = fs.readFileSync(`/proc/${pid}/status`, 'utf8'); } catch { continue; }
    if (Number(/^Uid:\s+(\d+)/m.exec(status)[1]) !== userId) continue;
    for (const [, size] of status.matchAll(/^Rss(?:Anon|Shmem):\s+(\d+)/gm)) kilobytes += Number(size);
  }
  return Math.round(kilobytes / 1000);
}

async function see() {
  const helper = spawn('/opt/board/runner/exec/board-see', { uid: userId, gid: userId, stdio: ['pipe', 'pipe', 'inherit'] });
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, memory()); }, 25);
  helper.stdin.write(`${JSON.stringify(request)}\n`);
  let answer;
  for await (const line of readline.createInterface({ input: helper.stdout })) {
    answer = JSON.parse(line);
    if (answer.load) helper.stdin.write(`${JSON.stringify(answer.load.startsWith(around.tile) ? loaded : null)}\n`);
  }
  clearInterval(watch);
  if (!answer?.ok || answer.errors.length) throw new Error(`no picture of the tile: ${JSON.stringify({ ...answer, picture: undefined })}`);
  return { ms: answer.ms, most, picture: Buffer.from(answer.picture, 'base64') };
}

const seen = [];
for (let time = 0; time < TIMES; time++) seen.push(await see());
const [first, ...later] = seen;
console.log(`${process.arch}: ${around.views.length} views of the weather on ${request.boards.length} boards in ${first.ms} ms at first, then in ${later.map(({ ms }) => ms).join(', ')} ms`);
console.log(`memory of its own: ${Math.max(...seen.map(({ most }) => most))} MB at most; the picture: ${Math.round(first.picture.length / 1000)} KB`);
// One without letters and shapes is a few KB.
if (first.picture.length < 30_000) throw new Error('the picture is empty');
if (process.argv[2]) fs.writeFileSync(process.argv[2], first.picture);
