// One call of a helper of the image that another user's exec service starts for the runner (a project's
// command, a tile's own reader of a file): one JSON object on its standard input, its one JSON answer
// read within a time and a size.

import type { ExecChild, Spawner } from './exec.ts';
import { errorText } from './log.ts';

interface HelperCall {
  /** How the answer's sentences name it: "the command helper". */
  what: string;
  /** Its time, and the largest answer it may give, in bytes. */
  timeoutMs: number;
  answerMax: number;
  /** Said when it does not answer in time. */
  late: string;
}

/** The helper's answer, or { ok: false, code, error } when it gave none: never rejects. */
export function askHelper(spawner: Spawner, command: string, args: readonly string[], request: Record<string, unknown>, call: HelperCall): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let child: ExecChild;
    try {
      child = spawner(command, args, { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (error) {
      resolve({ ok: false, code: 'not_started', error: errorText(error) });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const end = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const finish = (answer: Record<string, unknown>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(answer);
    };
    const timer = setTimeout(() => {
      end();
      finish({ ok: false, code: 'no_answer', error: call.late });
    }, call.timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > call.answerMax) {
        end();
        finish({ ok: false, code: 'too_large', error: `${call.what}'s answer was larger than it may be` });
      } else chunks.push(chunk);
    });
    child.on('error', (error: Error) => finish({ ok: false, code: 'not_started', error: errorText(error) }));
    child.on('close', () => {
      try {
        const answer = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        finish(answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : { ok: false, code: 'no_answer', error: `${call.what} gave no answer` });
      } catch {
        // A program that ends every process of its user ends the helper too.
        finish({ ok: false, code: 'no_answer', error: `${call.what} gave no answer (the program may have ended it)` });
      }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(request));
  });
}
