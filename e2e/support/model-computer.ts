// What `tilee-ai` does on a computer at home, as far as the hub and the page see it: it comes with a code, says what it
// does, and answers what is asked of its model (crates/rules/src/computer.rs; the program itself is crates/ai).

import type { ServerHub } from './hub.ts';

/** What it says that it does, such as `{ is: 'serving', model, context }`. */
type Does = { is: string; model: string; [more: string]: unknown };
interface Said {
  token: string;
  asked: { id: string; body: unknown }[];
}

/** `code` is what the page shows for it, and `model` the address of a stand-in for the program that has its model. */
export async function modelComputer(server: ServerHub, code: string, name: string, model?: string) {
  const says = async (path: string, body: object, token = '', signal?: AbortSignal) => {
    const answer = await fetch(`${server.url}/api/model/computer${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ ...body, speaks: 1 }),
      signal,
    });
    return { status: answer.status, body: (await answer.json()) as Said };
  };
  const came = await says('', { secret: code.split('/computer/')[1], name });
  if (came.status !== 200) throw new Error(`the code is refused with ${came.status}`);
  const { token } = came.body;
  /** An answer goes back whole, in one piece. */
  const answers = async ({ id, body }: Said['asked'][number]) => {
    const answer = await fetch(`${model}/v1/chat/completions`, { method: 'POST', body: JSON.stringify(body) });
    const piece = new URLSearchParams({ at: '0', status: String(answer.status), events: 'true', last: 'true' });
    await fetch(`${server.url}/api/model/computer/answers/${id}?${piece}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: await answer.text() });
  };
  let line = new AbortController();
  return {
    /** Holds a line that says this until it says something else. */
    does(does: Does) {
      line.abort();
      line = new AbortController();
      const { signal } = line;
      void (async () => {
        while (!signal.aborted) {
          const { status, body } = await says('/line', { does, answers: [] }, token, signal);
          if (status !== 200) return;
          await Promise.all(body.asked.map(answers));
        }
      })().catch(() => undefined);
    },
    /** What the server says to it now. */
    line: () => says('/line', { does: { is: 'starting', model: 'any' }, answers: [] }, token),
    off: () => line.abort(),
  };
}
