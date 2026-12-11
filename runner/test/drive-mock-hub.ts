// Plays the board page against a running mock hub (mock-hub-cli.ts), for trying a workspace with
// the fake agent CLIs of test/fixtures/fake-cli on its PATH:
//
//   node runner/test/drive-mock-hub.ts <hub url> <user> [agent]      (agent: claude, the default, or codex)
//
// It starts the guided sign-in, answers a `need-code` step with the fake CLI's code encrypted as
// the page does it (Web Crypto), makes the agent the chat agent, and then sends two messages at
// once: one to the builder that makes the fake agent add a widget, and one to the assistant that
// makes it put a widget into the Now zone with bin/board and its run token. It checks that the two
// runs overlapped, that the builder's run was committed, that the assistant's was not, and that the
// hub took the Now entry as the assistant's. Then it rearranges the board as the page does
// and checks that the runner wrote it and answered. Exits 0 when everything worked. For codex the sign-in
// waits until the fake's "approved" file exists in the workspace's home:
// `touch /home/agent/.fake-agents/approved` in the workspace.
//
// Only for fake CLIs: it never sees a real code, and the made-up one is printed nowhere.

const [hubUrl = 'http://127.0.0.1:4400', user = 'ann', agent = 'claude'] = process.argv.slice(2);
const FAKE_CODE = process.env.FAKE_CODE ?? 'fake-code#fake-state';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let cookie = '';

async function api(method: string, route: string, body?: unknown): Promise<any> {
  const res = await fetch(hubUrl + route, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text.slice(0, 200)}`);
  return json;
}

async function until<T>(what: string, check: () => Promise<T | undefined | null | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

async function encrypt(publicKey: Record<string, string>, login: string, code: string) {
  const { subtle } = globalThis.crypto;
  const ecdh = { name: 'ECDH', namedCurve: 'P-256' } as const;
  const page = await subtle.generateKey(ecdh, true, ['deriveBits']);
  const runnerKey = await subtle.importKey('jwk', publicKey, ecdh, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: runnerKey }, page.privateKey, 256);
  const hkdf = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const aes = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('board-login-code') }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(login) }, aes, new TextEncoder().encode(code));
  const { kty, crv, x, y } = await subtle.exportKey('jwk', page.publicKey);
  return { ephemeralKey: { kty, crv, x, y }, iv: Buffer.from(iv).toString('base64url'), ciphertext: Buffer.from(sealed).toString('base64url') };
}

const state = () => api('GET', `/mock/state/${user}`);

cookie = (await api('POST', `/mock/session/${user}`)).cookie;
const before = await api('GET', '/api/agents');
console.log(`agents before: ${JSON.stringify(before.agents[agent])}`);

// ---- guided sign-in
const { login } = await api('POST', `/api/agents/${agent}/login`);
console.log(`login ${login} started`);
let answered = 0;
const done = await until('the sign-in to end', async () => {
  const record = (await state()).logins.find((l: { id: string }) => l.id === login);
  const steps = record?.steps ?? [];
  const needs = steps.filter((s: { step: string }) => s.step === 'need-code');
  if (needs.length > answered) {
    answered = needs.length;
    console.log('step need-code: sending the encrypted code');
    await api('POST', `/api/agents/logins/${login}/code`, await encrypt(needs.at(-1).publicKey, login, FAKE_CODE));
  }
  const link = steps.find((s: { step: string }) => s.step === 'link');
  if (link && !(globalThis as { shown?: boolean }).shown) {
    (globalThis as { shown?: boolean }).shown = true;
    console.log(`step link: host ${new URL(link.url).hostname}, user code ${link.userCode ?? 'none'}`);
  }
  return steps.find((s: { step: string }) => s.step === 'done');
}, 120_000);
console.log(`step done: ${JSON.stringify(done)}`);
if (!done.ok) process.exit(1);
const after = await until('a fresh agents report', async () => {
  const a = await api('GET', '/api/agents');
  return a.agents[agent]?.signedIn === true && a;
});
console.log(`agents after: ${JSON.stringify(after.agents[agent])}`);

// ---- chat: a builder run and an assistant run at the same time
await api('PUT', '/api/agents/active', { agent });
const builder = await api('POST', '/api/chat/messages', { conversation: 'builder', text: 'Add a clock widget\n[fake:edit widgets/clock/index.html] [fake:slow]' });
const assistant = await api('POST', '/api/chat/messages', { conversation: 'assistant', text: 'How is my day? [fake:board now set weather --reason Rain --until +2h] [fake:slow]' });
console.log(`builder run ${builder.run.id} and assistant run ${assistant.run.id} queued`);
type Run = { id: string; status: string; startedAt: string; endedAt: string | null };
const ended = (id: string) => until(`run ${id} to end`, async () => (await state()).chat.runs.find((r: Run) => r.id === id && r.endedAt) as Run | undefined, 120_000);
const [b, a] = [await ended(builder.run.id), await ended(assistant.run.id)];
const s = await state();
const endOf = (id: string) => (s.chat.events[id] ?? []).find((e: { type: string }) => e.type === 'end');
const [bEnd, aEnd] = [endOf(b.id), endOf(a.id)];
const overlapped = Date.parse(a.startedAt) < Date.parse(b.endedAt!) && Date.parse(b.startedAt) < Date.parse(a.endedAt!);
console.log(`builder ${b.status} ${b.startedAt} to ${b.endedAt}: ${JSON.stringify(bEnd)}`);
console.log(`assistant ${a.status} ${a.startedAt} to ${a.endedAt}: ${JSON.stringify(aEnd)}`);
console.log(`the two runs overlapped: ${overlapped}`);
console.log(`Now: ${JSON.stringify(s.now)}`);
const head = await until('the history to show the commit', async () => {
  const h = (await state()).history;
  return h?.head === bEnd?.commit && h;
});
console.log(`history: ${head.commits.slice(0, 2).map((c: { sha: string; message: string }) => `${c.sha.slice(0, 7)} ${c.message}`).join(' | ')}`);
console.log(`models that answered: builder ${bEnd?.model ?? 'not reported'}, assistant ${aEnd?.model ?? 'not reported'}`);

// ---- an edit from the page: the template's three tiles, in another order
const pinned = [{ widget: 'todo', x: 0, y: 0, w: 4, h: 5 }, { widget: 'welcome', x: 4, y: 0, w: 4, h: 5 }, { widget: 'weather', x: 8, y: 0, w: 4, h: 5 }];
const edit = await api('PUT', '/api/layout', { pinned });
type Outcome = { trigger: { id: string }; ok: boolean; message: string };
const edited = await until('the board-edit answer', async () => (await state()).outcomes.find((o: Outcome) => o.trigger.id === edit.trigger) as Outcome | undefined);
console.log(`board-edit: ok ${edited.ok}${edited.message ? `, ${edited.message}` : ''}; the commit follows within a minute`);
const ok =
  edited.ok &&
  overlapped &&
  b.status === 'done' && bEnd?.ok === true && typeof bEnd.commit === 'string' && head.commits[0].message === 'Add a clock widget' &&
  a.status === 'done' && aEnd?.ok === true && aEnd.commit === null && String(aEnd.text).includes('exit 0') &&
  (s.now ?? []).some((e: { widget: string; by: string }) => e.widget === 'weather' && e.by === 'assistant');
console.log(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
process.exit(ok ? 0 : 1);
