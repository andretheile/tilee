// The hub's third listener: the Unix socket PROVISIONER_SOCKET, in the folder of the volume
// board-provision, which only the hub and the provisioner mount. It serves the
// provisioner's four paths and nothing else; on the two TCP listeners those paths answer 404
// (api.ts, widget-server.ts).
//
// Its one way in is a provisioner's token (`Authorization: Bearer bp_…`), compared by its
// hash in constant time; no session and no workspace token count here, and the token counts nowhere
// else. Everything the provisioner sends is data from another program: each body has a size limit,
// and every field is checked before anything of it is kept. Its `message` is for the administrators
// only (the admin CLI's `jobs`), and nothing it sends reaches a person but the fixed sentences of
// the first visit's page.

import fs from 'node:fs';
import type http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { HANDLE_PATTERN } from '@tilee/rules/addresses';
import { Hono } from 'hono';
import { z } from 'zod';
import type { HubContext } from './context.ts';
import { apiError, readCapped } from './http.ts';
import { adminForMachine } from './machine-admin.ts';
import type { ProvisionerInventory } from './machines.ts';
import { cleanJobMessage, JOB_MESSAGE_MAX, JOB_STEPS, MACHINE_PATTERN, PROVISIONER_CODES, TOKEN_PREFIX_LENGTH, type JobReport, type ProvisionHub } from './provisioning.ts';
import { connectionOf, sseHead, sseResponse } from './sse.ts';

/** The largest body of a job's report: a message of 500 characters, each escaped, and an image. */
export const EVENT_BODY_MAX = 8 * 1024;
/** The largest question of a machine's scripts: a command, a handle and a few options. */
const ADMIN_BODY_MAX = 4 * 1024;
/** The largest inventory: up to 1000 workspaces. */
export const INVENTORY_BODY_MAX = 256 * 1024;
const INVENTORY_WORKSPACES_MAX = 1000;
const IMAGE_MAX = 255;

/** An ISO time, as the hub writes them. */
const time = z
  .string()
  .max(40)
  .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/)
  .refine((value) => Number.isFinite(Date.parse(value)));

/** A Docker image reference: letters, digits and `._-/:@`. */
const image = z
  .string()
  .min(1)
  .max(IMAGE_MAX)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/);

const message = z
  .string()
  .refine((value) => [...value].length <= JOB_MESSAGE_MAX, { message: `at most ${JOB_MESSAGE_MAX} characters` });

/**
 * The three bodies of a report: a step, `held`, or the end. `accepted` of a
 * create also names the token it holds: the first 16 hexadecimal characters of its SHA-256.
 */
const stepBody = z
  .strictObject({ step: z.enum(JOB_STEPS), token: z.string().regex(new RegExp(`^[0-9a-fA-F]{${TOKEN_PREFIX_LENGTH}}$`)).optional() })
  .refine((body) => body.token === undefined || body.step === 'accepted', { message: 'only accepted names a token' });
const heldBody = z.strictObject({ held: z.literal(true), until: time.nullable().optional() });
const doneBody = z
  .strictObject({
    done: z.literal(true),
    ok: z.boolean(),
    code: z.enum(PROVISIONER_CODES).nullable().optional(),
    message: message.optional(),
    image: image.nullable().optional(),
  })
  .refine((body) => (body.ok ? (body.code ?? null) === null : (body.code ?? null) !== null), { message: 'a job that ended well has no code, one that failed has one' });

/** Bytes, or Docker's way of writing them (`1536m`, `12g`). */
const memory = z.union([z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^\d{1,15}(\.\d{1,3})?[bkmgtBKMGT]?$/)]);

const inventoryBody = z.strictObject({
  machine: z.string().regex(MACHINE_PATTERN),
  workspaces: z
    .array(
      z.strictObject({
        handle: z.string().regex(HANDLE_PATTERN),
        running: z.boolean(),
        managed: z.boolean(),
        memory: memory.nullable(),
        deleteAt: time.nullable(),
        // Whether this provisioner starts and stops the workspace now (it made the workspace or was
        // told it may sleep). Left out while its PROVISION_SLEEP is off: the workspace never sleeps.
        sleep: z.boolean().optional(),
      }),
    )
    .max(INVENTORY_WORKSPACES_MAX),
  capacity: z.strictObject({
    maxWorkspaces: z.number().int().min(0).max(100_000),
    workspaces: z.number().int().min(0).max(100_000),
    memoryBudget: memory,
    memoryCommitted: memory,
  }),
});

/** The words of an admin command (machine-admin.ts). */
const adminBody = z.strictObject({ args: z.array(z.string().max(200)).min(1).max(12) });

/** A report as provisioning.ts takes it, or null when the body is none of the three. */
function parseReport(raw: unknown): JobReport | null {
  const step = stepBody.safeParse(raw);
  if (step.success) return { kind: 'step', step: step.data.step, token: step.data.token ?? null };
  const held = heldBody.safeParse(raw);
  if (held.success) return { kind: 'held', until: held.data.until ?? null };
  const done = doneBody.safeParse(raw);
  if (done.success) {
    return { kind: 'done', ok: done.data.ok, code: done.data.code ?? null, message: cleanJobMessage(done.data.message ?? ''), image: done.data.image ?? null };
  }
  return null;
}

function parseInventory(raw: unknown): ProvisionerInventory | null {
  const parsed = inventoryBody.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

type ProvisionerEnv = { Variables: { machine: string; token: string } };

const BEARER = /^Bearer (bp_[A-Za-z0-9_-]{43})$/;

/** The app the socket serves: the provisioner's four paths, and 404 for everything else. */
export function createProvisionerApp(ctx: HubContext, provisioning: ProvisionHub, tokenCheckMs: number): Hono<ProvisionerEnv> {
  const app = new Hono<ProvisionerEnv>();

  app.use('/api/provisioner/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    // A provisioner's token and nothing else; a cookie is never looked at.
    const header = c.req.header('authorization');
    if (header === undefined) return apiError(c, 401, 'token_required', "send the provisioner's token: Authorization: Bearer bp_…");
    const token = BEARER.exec(header)?.[1];
    const machine = token ? provisioning.machineFor(token) : null;
    if (!token || !machine) return apiError(c, 401, 'invalid_token', "the provisioner's token is not valid (it may have been replaced: provisioner-token in the admin CLI)");
    c.set('machine', machine);
    c.set('token', token);
    await next();
  });

  /** A body as JSON, read only as far as its limit. */
  const json = async (request: Request, max: number): Promise<{ value: unknown } | 'too_large' | 'invalid'> => {
    const text = await readCapped(request, max);
    if (text === null) return 'too_large';
    try {
      return { value: JSON.parse(text) as unknown };
    } catch {
      return 'invalid';
    }
  };

  app.get('/api/provisioner/jobs', (c) => {
    if (c.req.method === 'HEAD') return sseHead();
    const machine = c.get('machine');
    const token = c.get('token');
    return sseResponse({
      signal: c.req.raw.signal,
      cut: connectionOf(c),
      open: ctx.openStreams,
      subscribe: (send, close) => {
        const disconnect = provisioning.connect(machine, { send: (job) => send({ event: 'job', data: job }), close: () => close() });
        // A new token from the admin CLI, another process, ends the stream of the old one.
        const check = setInterval(() => {
          if (!provisioning.tokenStillValid(machine, token)) close();
        }, tokenCheckMs);
        check.unref();
        return () => {
          clearInterval(check);
          disconnect();
        };
      },
    });
  });

  app.post('/api/provisioner/jobs/:id/events', async (c) => {
    const body = await json(c.req.raw, EVENT_BODY_MAX);
    if (body === 'too_large') return apiError(c, 413, 'payload_too_large', `a report has at most ${EVENT_BODY_MAX} bytes`);
    const report = body === 'invalid' ? null : parseReport(body.value);
    if (!report) {
      return apiError(
        c,
        400,
        'invalid_body',
        `the body is { "step": "${JOB_STEPS.join('" | "')}" } (accepted of a create also with "token": the first ${TOKEN_PREFIX_LENGTH} hexadecimal characters of its SHA-256), { "held": true, "until" }, or { "done": true, "ok", "code", "message" (at most ${JOB_MESSAGE_MAX} characters), "image" }`,
      );
    }
    switch (provisioning.report(c.get('machine'), c.req.param('id'), report)) {
      case 'unknown_job':
        return apiError(c, 404, 'unknown_job', 'there is no such job for this provisioner');
      case 'job_ended':
        return apiError(c, 409, 'job_ended', 'this job is done or failed already');
      case 'stale_token':
        return apiError(c, 409, 'stale_token', 'this is not the token the job was last written with (or a create named none): do not start it, a newer copy comes');
      case 'not_accepted':
        return apiError(c, 409, 'not_accepted', 'the job is not accepted: report accepted, with its token, before its steps and its good end');
      case 'already_accepted':
        return apiError(c, 409, 'already_accepted', 'the job is accepted already: its script runs, and it cannot be held now');
      case 'ok':
        return c.json({ ok: true });
    }
  });

  app.put('/api/provisioner/inventory', async (c) => {
    const body = await json(c.req.raw, INVENTORY_BODY_MAX);
    if (body === 'too_large') return apiError(c, 413, 'payload_too_large', `an inventory has at most ${INVENTORY_BODY_MAX} bytes`);
    const inventory = body === 'invalid' ? null : parseInventory(body.value);
    if (!inventory) return apiError(c, 400, 'invalid_body', 'the body is { "machine", "workspaces": [{ "handle", "running", "managed", "memory", "deleteAt" }], "capacity": { "maxWorkspaces", "workspaces", "memoryBudget", "memoryCommitted" } }');
    if (inventory.machine !== c.get('machine')) return apiError(c, 400, 'invalid_body', `this token is the machine "${c.get('machine')}"'s`);
    provisioning.inventory(inventory.machine, inventory);
    return c.json({ ok: true });
  });

  app.post('/api/provisioner/admin', async (c) => {
    const body = await json(c.req.raw, ADMIN_BODY_MAX);
    if (body === 'too_large') return apiError(c, 413, 'payload_too_large', `an admin command has at most ${ADMIN_BODY_MAX} bytes`);
    const asked = body === 'invalid' ? null : adminBody.safeParse(body.value);
    if (!asked?.success) return apiError(c, 400, 'invalid_body', 'the body is { "args": ["<command>", "<handle>", ...] }');
    const machine = c.get('machine');
    return c.json(await adminForMachine(asked.data.args, ctx.config, (handle) => provisioning.madeOn(machine, handle)));
  });

  app.all('*', (c) => apiError(c, 404, 'not_found', 'not found'));
  app.onError((error, c) => {
    console.error(error);
    return apiError(c, 500, 'internal_error', 'internal error');
  });
  return app;
}

/** Why the hub cannot listen on PROVISIONER_SOCKET: it then refuses to start, and says this. */
export class ProvisionerSocketError extends Error {}

/** Whether a process listens on the socket at `file`. */
function answers(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(file);
    const timer = setTimeout(() => done(false), 1000);
    const done = (value: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * Listens on PROVISIONER_SOCKET. A socket left by an earlier run is removed, but nothing else: a file
 * that is not a socket, or one another process listens on, refuses the start. The socket gets mode
 * 660 and the group of its folder, the group the provisioner's process is in.
 */
export async function listenOnSocket(server: http.Server, file: string, log: (line: string) => void): Promise<void> {
  const refuse = (why: string) => new ProvisionerSocketError(`PROVISIONER_SOCKET: the hub cannot listen on ${file}: ${why}`);
  const folder = path.dirname(file);
  try {
    if (!fs.statSync(folder).isDirectory()) throw refuse(`${folder} is not a folder`);
  } catch (error) {
    if (error instanceof ProvisionerSocketError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    throw refuse(code === 'ENOENT' ? `its folder ${folder} does not exist (on a server, the volume board-provision)` : `its folder ${folder} cannot be read (${code ?? 'error'})`);
  }
  let found: fs.Stats | null = null;
  try {
    found = fs.lstatSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw refuse(`${code ?? (error as Error).message}`);
  }
  if (found) {
    if (!found.isSocket()) throw refuse('a file of that name exists and is not a socket; it is left alone');
    if (await answers(file)) throw refuse('another process listens on it (a second hub?)');
    fs.unlinkSync(file);
    log(`provision.socket removed the socket an earlier run left at ${file}`);
  }
  await new Promise<void>((resolve, reject) => {
    const fail = (error: NodeJS.ErrnoException) => {
      reject(refuse(error.code === 'EACCES' ? `the hub's user may not write in ${folder}` : `${error.code ?? ''} ${error.message}`.trim()));
    };
    server.once('error', fail);
    server.listen(file, () => {
      server.off('error', fail);
      resolve();
    });
  });
  fs.chmodSync(file, 0o660);
  // The folder's group is the provisioner's (setgid, mode 2750, gives it to the socket anyway).
  const group = fs.statSync(folder).gid;
  if (fs.statSync(file).gid !== group) {
    try {
      fs.chownSync(file, -1, group);
    } catch (error) {
      log(`provision.socket could not give ${file} the group ${group} of its folder (${(error as NodeJS.ErrnoException).code ?? 'error'}): the provisioner may not reach it`);
    }
  }
}
