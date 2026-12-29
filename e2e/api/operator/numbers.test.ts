// A server's numbers, as whoever runs it has them read again and again: how much there is now and how much there
// was, under names that stay, and nobody's name in them.

import { afterEach, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { Machine } from '../support/machine.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { Monitoring } from '../support/monitoring.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

/** What the number has now; null where there is none. */
const numberOf = async (monitoring: Monitoring, name: string) => {
  const line = (await monitoring.numbers()).split('\n').find((line) => line.startsWith(`${name} `));
  return line ? Number(line.split(' ')[1]) : null;
};

it('the numbers say how much there is now and name nobody', async () => {
  const monitoring = await Monitoring.on();
  const world = await createWorld({ env: monitoring.env });
  await world.addUser('waldemar', 'Waldemar Example');
  await publish(world, 'waldemar');
  const page = await world.shell('waldemar');
  await world.runner('waldemar');
  for (const path of ['/waldemar', '/api/not-there-waldemar', '/p/waldemar', '/f/waldemar', '/api/public/waldemar?x=waldemar', '/%0a%22}', '/"waldemar"']) {
    await world.request('GET', path, { headers: { 'user-agent': 'waldemar', 'x-forwarded-for': '203.0.113.9' } });
    await world.widget(path, { headers: { 'user-agent': 'waldemar' } });
  }
  const text = await monitoring.numbers();
  expect(text).toContain('tilee_sse_streams_open{bus="board"} 1\n');
  expect(text).toContain('tilee_runners_connected 1\n');
  expect(text).toMatch(/\ntilee_http_requests_total\{origin="shell",status_class="4xx"\} [1-9]/);
  expect(text).toMatch(/\ntilee_http_requests_total\{origin="widget",status_class="4xx"\} [1-9]/);
  expect(text).toMatch(/\ntilee_given_file_answers_total\{answer="not_valid"\} [1-9]/);
  expect(text).toMatch(/\ntilee_snapshot_cache_entries [1-9]/);
  expect(text).toMatch(/\ntilee_process_resident_memory_bytes \d{7,}\n/);
  expect(text).not.toMatch(/waldemar|example|203\.0/i);
  // Every number is explained once, and all its values follow.
  const names = [...text.matchAll(/^# TYPE (\S+) (gauge|counter|histogram)$/gm)].map(([, name]) => name);
  expect(new Set(names).size).toBe(names.length);
  for (const line of text.trimEnd().split('\n')) expect(line).toMatch(/^(# (HELP|TYPE) tilee_\w+ .+|tilee_\w+(\{\w+="[\w+-]+"(,\w+="[\w+-]+")*\})? \d+(\.\d+)?)$/);

  page.close();
  await expect.poll(() => numberOf(monitoring, 'tilee_sse_streams_open{bus="board"}')).toBe(0);
});

it('the numbers have the names that programs of operators ask for', async () => {
  const monitoring = await Monitoring.on();
  await createWorld({ env: monitoring.env });
  const text = await monitoring.numbers();
  const named = new Set([...text.matchAll(/^# TYPE (\S+) /gm)].map(([, name]) => name));
  const known = [
    'tilee_http_requests_total', 'tilee_rate_limit_refusals_total', 'tilee_sse_streams_open', 'tilee_process_uptime_seconds', 'tilee_process_resident_memory_bytes',
    'tilee_runners_connected', 'tilee_triggers_waiting',
    'tilee_snapshot_cache_entries', 'tilee_snapshot_cache_bytes', 'tilee_snapshot_cache_evictions_total',
    'tilee_picture_lane_waiting', 'tilee_picture_lane_drawing', 'tilee_picture_lane_refused_total', 'tilee_picture_lane_wait_ms', 'tilee_pictures_total', 'tilee_given_file_answers_total',
  ];
  expect(known.filter((name) => !named.has(name))).toEqual([]);
  // What a number has several of is a word from a short list, also before the first of them.
  for (const [name, values] of Object.entries({
    'tilee_http_requests_total{origin="shell",status_class': ['1xx', '2xx', '3xx', '4xx', '5xx'],
    'tilee_sse_streams_open{bus': ['board', 'pages', 'public', 'admin', 'chat'],
    'tilee_given_file_answers_total{answer': ['served', 'not_valid', 'not_found', 'too_many'],
    'tilee_picture_lane_refused_total{reason': ['lane_full', 'account'],
    'tilee_pictures_total{outcome': ['drawn', 'not_picture', 'timed_out', 'memory', 'failed'],
  })) {
    expect([...text.matchAll(new RegExp(`^${name.replace('{', '\\{')}="(\\w+)"\\} \\d+$`, 'gm'))].map(([, value]) => value).sort(), name).toEqual([...values].sort());
  }
});

it('there are numbers of mail and of the workspaces of its machine only where a server has them', async () => {
  const plain = await Monitoring.on();
  await createWorld({ env: plain.env });
  expect(await plain.numbers()).not.toMatch(/tilee_mail_waiting|tilee_workspaces_state/);
  const monitoring = await Monitoring.on();
  await Machine.world({ env: monitoring.env });
  for (const state of ['awake', 'falling_asleep', 'asleep', 'waking']) await expect.poll(() => numberOf(monitoring, `tilee_workspaces_state{state="${state}"}`), { message: state, timeout: 5000 }).toBe(0);
  const mails = await Monitoring.on();
  await createMailWorld({ env: mails.env });
  expect(await numberOf(mails, 'tilee_mail_waiting')).toBe(0);
});

it('the numbers count what a limit refused at the address that refused it, and no other refusal', async () => {
  const monitoring = await Monitoring.on();
  const world = await createWorld({ env: monitoring.env });
  let refused = 0;
  for (let i = 0; i < 125; i++) if ((await world.request('GET', '/api/public/no-such-link')).status === 429) refused++;
  expect(refused).toBeGreaterThan(0);
  expect(await numberOf(monitoring, 'tilee_rate_limit_refusals_total{origin="shell"}')).toBe(refused);
  expect(await numberOf(monitoring, 'tilee_rate_limit_refusals_total{origin="widget"}')).toBe(0);
});
