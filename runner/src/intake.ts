// A tile's own reader of a file (`intake` in its widget.json, rules/intake.ts): the runner has the image's
// helper run the tile's script for one file, without AI, and hands what it read to the hub, which proposes
// it to the person. Nothing here writes a tile's contents.
//
// Two ways in, with one way out:
// - the page's "Add from a file…" and a file dropped on the tile: the trigger `intake` names the file the
//   hub holds, which goes to the file space as a chat's attachment does (uploads.ts), or, to read one
//   again, the path it got there; answered on POST /api/workspace/intakes/:id;
// - `bin/board data propose <widget> --file <path>` in a run (board-socket.ts), for a file that is in the
//   file space already; the proposal is made in that run's name, POST /api/workspace/runs/:run/intake.
// Both go to the hub with the workspace token, never a run's: what the reader was not sure of, and that it
// was the tile's own script that read the file, are the runner's word and not an agent's.
//
// The script runs as `intake` through runner/exec/board-intake, whose fence is described there; a runner
// without that user reads nothing. One file at a time, and a few more may wait. Its answer is a stranger's
// text: read with rules/intake.ts here and once more by the hub. The log names the tile and how it went,
// never the file or anything read in it.

import path from 'node:path';
import { INTAKE_OUT_BYTES, INTAKE_SECONDS, intakeTakes, readIntakeAnswer, type IntakeFailure, type Unsure } from '@tilee/rules/intake';
import { jsonAnswer, type RunPlace, type SocketAnswer } from './board-socket.ts';
import type { Spawner } from './exec.ts';
import { askHelper } from './helper.ts';
import type { Trigger, TriggerResult } from './hub.ts';
import { HUB_ID, WIDGET_NAME } from './limits.ts';
import { errorText, type Logger } from './log.ts';
import { readIntakeSpec } from './manifest.ts';
import type { RepoFiles } from './repo-files.ts';
import { attachmentsOf, type Uploads } from './uploads.ts';

/** The image's helper, the one program the service of `intake` starts. */
export const IMAGE_INTAKE = '/opt/board/runner/exec/board-intake';
/** After the script's time, how long the helper has to end what is left and answer. */
const GRACE_MS = 20_000;
/** What the script printed, at most 1 MB, written as JSON once more, and the end of its errors. */
const ANSWER_MAX = 8 * INTAKE_OUT_BYTES;
/** Files that may wait for the one being read. */
const WAITING_MAX = 3;
/** A tile that changed while its file was read is read against once more, this often. */
const TRIES = 3;
const NAME_MAX = 1000;
/** How much of a script's errors the builder and the assistant see. */
const TAIL_CHARS = 2000;
const HUB_MS = 30_000;

type Read = { base: string | null; data: unknown; unsure: Unsure | null } | { refuse: string } | Failed;
interface Failed {
  failed: IntakeFailure;
  message: string;
  /** The end of what the script printed as errors. */
  tail?: string;
}

interface IntakesOptions {
  /** The workspace's folder, and how its files are looked at (as `work`, through no link). */
  dir: string;
  repo?: RepoFiles;
  /** Starts the helper as `intake`; null where the image has no such user, and then nothing is read. */
  spawner: Spawner | null;
  /** The helper: the image's; tests name a stand-in. */
  command?: string;
  args?: readonly string[];
  hub: {
    readonly token: string;
    forward(method: string, route: string, body: Buffer | undefined, contentType: string | undefined, token: string, timeoutMs: number): Promise<SocketAnswer>;
  };
  uploads: Pick<Uploads, 'deliverOne'>;
  /** The account's time zone and language, as every script gets them. */
  account: () => { timeZone: string; language: string };
  log: Logger;
}

const failed = (code: IntakeFailure, message: string, tail?: string): Failed => ({ failed: code, message, ...(tail ? { tail } : {}) });

/** The helper's refusals as the hub and the page name them (rules/intake.ts); any other is the script's. */
const REFUSED: Readonly<Record<string, IntakeFailure>> = { no_landlock: 'fence', wrong_user: 'fence', not_started: 'fence', link: 'file', no_file: 'file', too_large: 'file' };

/** A path of the file space as a run or the hub may name it: below /files, with no empty part, "." or "..". */
export function filePath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 4096 || raw.includes('\0') || !raw.startsWith('/files/')) return null;
  return raw.slice(1).split('/').every((part) => part !== '' && part !== '.' && part !== '..') ? raw : null;
}

/** The hub's answer's `error.code`, or null. */
function errorCode(answer: SocketAnswer): string | null {
  if (answer.status < 400) return null;
  try {
    const code = (JSON.parse(answer.body.toString('utf8')) as { error?: { code?: unknown } }).error?.code;
    return typeof code === 'string' ? code : '';
  } catch {
    return '';
  }
}

export class Intakes {
  private readonly opts: IntakesOptions;
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(opts: IntakesOptions) {
    this.opts = opts;
  }

  /** Whether a tile's reader can run here at all: the hub is told when the runner connects. */
  get able(): boolean {
    return this.opts.spawner !== null;
  }

  /** The trigger `intake`: { id, widget, name, and `upload` (a file the hub holds) or `file` (its path here) }. */
  async trigger(trigger: Trigger): Promise<TriggerResult> {
    const { id, widget, name } = trigger;
    if (!HUB_ID.test(id)) return { ok: false, message: 'a trigger needs a valid "id"' };
    const route = `/api/workspace/intakes/${encodeURIComponent(id)}`;
    const said = (body: unknown) => this.post(route, body);
    if (typeof widget !== 'string' || !WIDGET_NAME.test(widget) || typeof name !== 'string' || name.length > NAME_MAX) {
      await said({ failed: 'script' });
      return { ok: false, message: 'intake needs "widget" and "name"' };
    }
    let file = filePath(trigger.file);
    if (trigger.upload !== undefined) {
      const upload = attachmentsOf({ attachments: [trigger.upload] });
      const got = 'error' in upload ? { missing: upload.error } : await this.opts.uploads.deliverOne(upload[0]!, { intake: id });
      file = 'path' in got ? got.path : null;
    }
    if (file === null) {
      await said({ failed: 'file' });
      return { ok: false, message: 'the file is not in the file space' };
    }
    const { read, answer } = await this.propose(widget, file, name, (body) => said({ ...body, ...('data' in body ? { file } : {}) }));
    const ok = !('failed' in read) && answer.status < 400;
    return { ok, message: 'failed' in read ? read.failed : ok ? '' : (errorCode(answer) ?? '') };
  }

  /** `bin/board data propose <widget> --file <path>` of a run: what the hub said of the proposal, or why there is none. */
  async ask(run: Pick<RunPlace, 'run'>, body: unknown): Promise<SocketAnswer> {
    const { widget, file: named } = (body ?? {}) as { widget?: unknown; file?: unknown };
    const refuse = (status: number, code: string, message: string, more: object = {}) => jsonAnswer(status, { error: { code, message }, ...more });
    if (typeof widget !== 'string' || !WIDGET_NAME.test(widget)) return refuse(400, 'invalid_widget_name', 'the tile is one of the board, by its name; a tile somebody shares has no reader here');
    const file = filePath(named);
    if (file === null) return refuse(400, 'invalid_file', 'the file is one of the file space, by its whole path, such as /files/uploads/2026-01-31/plan.xlsx');
    const { read, answer } = await this.propose(widget, file, path.basename(file), (made) =>
      'data' in made ? this.post(`/api/workspace/runs/${encodeURIComponent(run.run)}/intake`, { widget, file, from: path.basename(file), ...made }) : Promise.resolve(jsonAnswer(200, null)),
    );
    if ('refuse' in read) return refuse(422, 'not_its_file', read.refuse);
    if ('failed' in read) return refuse(422, `intake_${read.failed}`, read.message, read.tail ? { tail: read.tail } : {});
    // Everything it was not sure of, for the assistant to ask about; the person's card names the first.
    const sent = JSON.parse(answer.body.toString('utf8') || 'null') as object | null;
    return jsonAnswer(answer.status, { ...sent, unsure: read.unsure });
  }

  private async post(route: string, body: unknown): Promise<SocketAnswer> {
    try {
      return await this.opts.hub.forward('POST', route, Buffer.from(JSON.stringify(body)), 'application/json', this.opts.hub.token, HUB_MS);
    } catch (error) {
      this.opts.log.warn('intake.answer-failed', { error: errorText(error) });
      return jsonAnswer(502, { error: { code: 'hub_unreachable', message: 'The runner cannot reach the hub right now.' } });
    }
  }

  /** Reads the file in its turn and posts what came of it; again when the tile changed meanwhile. */
  private async propose(widget: string, file: string, name: string, post: (body: Record<string, unknown>) => Promise<SocketAnswer>): Promise<{ read: Read; answer: SocketAnswer }> {
    let read: Read = failed('busy', `${WAITING_MAX + 1} files are being read or wait already; try again when they are done`);
    const started = Date.now();
    let answer: SocketAnswer | null = null;
    if (this.waiting <= WAITING_MAX) {
      this.waiting += 1;
      const turn = this.tail.then(async () => {
        for (let left = TRIES; left > 0; left--) {
          read = await this.read(widget, file, name);
          if ('failed' in read) return;
          answer = await post(read);
          if (errorCode(answer) !== 'changed') return;
        }
        read = failed('changed', 'the tile changed again and again while its file was read; try again');
        answer = null;
      });
      this.tail = turn.catch(() => {});
      try {
        await turn;
      } catch (error) {
        read = failed('script', errorText(error));
        answer = null;
      } finally {
        this.waiting -= 1;
      }
    }
    if ('failed' in read) answer = await post({ failed: read.failed });
    const how = 'failed' in read ? read.failed : 'refuse' in read ? 'refused' : (errorCode(answer!) ?? 'proposed');
    this.opts.log.info('intake.read', { widget, how, ms: Date.now() - started });
    return { read, answer: answer! };
  }

  /** One run of the tile's script against what is in the tile now. */
  private async read(widget: string, file: string, name: string): Promise<Read> {
    const { opts } = this;
    if (!opts.spawner) return failed('fence', "this workspace has no fenced user for a tile's reader, so it runs none; it needs an update by the administrator");
    const spec = await readIntakeSpec(opts.dir, widget, opts.repo);
    if ('error' in spec) return failed('script', spec.error);
    if (!intakeTakes(spec, file)) return failed('file', `${widget} reads ${spec.files.map((end) => `.${end}`).join(', ')}, and the file has another ending`);
    const now = await opts.hub.forward('GET', `/api/data/${widget}`, undefined, undefined, opts.hub.token, HUB_MS).catch(() => null);
    if (now?.status !== 200) return failed('away', "the tile's contents could not be read from the hub; try again");
    const { data, updatedAt } = JSON.parse(now.body.toString('utf8')) as { data: unknown; updatedAt: string | null };
    const { timeZone, language } = opts.account();
    const request = {
      widget, script: spec.script, args: spec.args, file, timeout_s: INTAKE_SECONDS,
      input: { name, data },
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', BOARD_TIME_ZONE: timeZone, BOARD_LANGUAGE: language },
    };
    const done = await askHelper(opts.spawner, opts.command ?? IMAGE_INTAKE, opts.args ?? [], request, {
      what: "the reader's helper",
      timeoutMs: INTAKE_SECONDS * 1000 + GRACE_MS,
      answerMax: ANSWER_MAX,
      late: `the reader's helper did not answer within ${INTAKE_SECONDS} seconds and a little`,
    });
    if (done.ok !== true) return failed(REFUSED[String(done.code)] ?? 'script', typeof done.error === 'string' ? done.error.slice(0, 300) : 'the script could not be run');
    const tail = typeof done.stderrTail === 'string' ? done.stderrTail.trim().slice(-TAIL_CHARS) : '';
    if (done.timedOut === true) return failed('time', `the script did not end within ${INTAKE_SECONDS} seconds`, tail);
    if (done.cut === true) return failed('size', 'the script printed more than 1 MB', tail);
    if (done.exit !== 0) return failed('script', typeof done.signal === 'string' ? `the script was ended by ${done.signal.slice(0, 20)}` : `the script ended with ${Number(done.exit)}`, tail);
    const answer = readIntakeAnswer(typeof done.stdout === 'string' ? done.stdout : '');
    if ('problem' in answer) return failed('script', answer.problem, tail);
    return 'refuse' in answer ? answer : { base: updatedAt, ...answer };
  }
}

