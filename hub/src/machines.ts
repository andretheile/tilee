// Which machine each workspace is on, and which one a new workspace goes to. A server has one machine,
// where the hub runs, or several, each with a provisioner of its own (docker/README.md, "Workspaces on
// other machines"). What is known of a machine is the inventory its provisioner reported last: it is
// kept in the database and, so that a job finds its machine without reading every inventory, here.
//
// A workspace has one home, and every job of it goes there and nowhere else: another machine would
// answer a stop with "not mine", and a removal with "nothing here" while the deleted person's volumes
// stay. So a job waits while its home is away. An administrator who knows that a machine is gone for
// good says so with the admin CLI's `forget-inventory`; after that nothing waits for it.

import type { DatabaseSync } from 'node:sqlite';

/** An inventory as the socket takes it (provisioner-api.ts); `sleep` is for workspaces that sleep. */
export interface ProvisionerInventory {
  machine: string;
  workspaces: { handle: string; running: boolean; managed: boolean; memory: number | string | null; deleteAt: string | null; sleep?: boolean }[];
  capacity: { maxWorkspaces: number; workspaces: number; memoryBudget: number | string; memoryCommitted: number | string };
}

interface Reported {
  reportedAt: string;
  inventory: ProvisionerInventory;
  handles: ReadonlySet<string>;
  /** How many more workspaces fit, by its places and its memory. */
  fits: number;
}

/** What finding a job's machine needs of it. */
interface Placed {
  handle: string;
  /** The machine it was last written to, if any. */
  machine: string | null;
}

/** What one more workspace is counted with on a machine whose inventory names no memory limit: the provisioner's default. */
const WORKSPACE_BYTES = 1536 * 1024 ** 2;

/** The codes of a create whose script had begun, so that its machine may hold a part of the workspace. */
const HAD_BEGUN = ['docker_error', 'prepare_failed', 'start_failed', 'no_connect', 'timeout'] as const;

const UNITS: Record<string, number> = { b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 };

/** Bytes, or Docker's way of writing them (`1536m`), as the socket has checked them. */
function bytes(size: number | string | null): number {
  if (typeof size !== 'string') return size ?? 0;
  const unit = UNITS[size.at(-1)!.toLowerCase()];
  return unit === undefined ? Number(size) : Number(size.slice(0, -1)) * unit;
}

function fits({ workspaces, capacity }: ProvisionerInventory): number {
  const each = workspaces.reduce((most, w) => Math.max(most, bytes(w.memory)), 0) || WORKSPACE_BYTES;
  const memory = bytes(capacity.memoryBudget) - bytes(capacity.memoryCommitted);
  return Math.min(capacity.maxWorkspaces - capacity.workspaces, Math.floor(memory / each));
}

export class Machines {
  readonly #db: DatabaseSync;
  readonly #reported = new Map<string, Reported>();

  constructor(db: DatabaseSync) {
    this.#db = db;
    for (const row of db.prepare('SELECT machine, inventory, reported_at FROM provisioners WHERE inventory IS NOT NULL AND reported_at IS NOT NULL').all() as { machine: string; inventory: string; reported_at: string }[]) {
      try {
        this.#keep(row.machine, JSON.parse(row.inventory) as ProvisionerInventory, row.reported_at);
      } catch {
        // A damaged row: the next inventory replaces it.
      }
    }
  }

  #keep(machine: string, inventory: ProvisionerInventory, reportedAt: string): void {
    this.#reported.set(machine, { reportedAt, inventory, handles: new Set(inventory.workspaces.map((w) => w.handle)), fits: fits(inventory) });
  }

  /** An inventory a provisioner sent, checked already. */
  report(machine: string, inventory: ProvisionerInventory, now: string): void {
    this.#db.prepare('UPDATE provisioners SET inventory = ?, reported_at = ? WHERE machine = ?').run(JSON.stringify(inventory), now, machine);
    this.#keep(machine, inventory, now);
  }

  /** Drops the inventories that the admin CLI's `forget-inventory` took away from its own process. */
  dropForgotten(): void {
    for (const { machine } of this.#db.prepare('SELECT machine FROM provisioners WHERE reported_at IS NULL').all() as { machine: string }[]) this.#reported.delete(machine);
  }

  /** Every machine's last inventory, with when it came. */
  inventories(): { machine: string; reportedAt: string; inventory: ProvisionerInventory }[] {
    return [...this.#reported].map(([machine, { reportedAt, inventory }]) => ({ machine, reportedAt, inventory }));
  }

  /**
   * The machine that holds the workspace of `job`, or a part of it, or null when none is known to: the
   * one whose inventory names it, else the one the job was last written to, else the one its last
   * create ran on. A machine that is away and has no inventory (it never sent one, or an administrator
   * had it forgotten) is nobody's home.
   */
  home(job: Placed, connected: ReadonlySet<string>): string | null {
    const listing = [...this.#reported].filter(([, { handles }]) => handles.has(job.handle)).map(([machine]) => machine);
    if (listing.length > 0) return job.machine !== null && listing.includes(job.machine) ? job.machine : listing[0]!;
    const there = (machine: string | null): machine is string => machine !== null && (connected.has(machine) || this.#reported.has(machine));
    if (there(job.machine)) return job.machine;
    const made = this.#db
      .prepare(
        `SELECT machine FROM workspace_jobs WHERE handle = ? AND type = 'create' AND (state = 'done' OR code IN (${HAD_BEGUN.map(() => '?').join(', ')}))
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(job.handle, ...HAD_BEGUN) as { machine: string | null } | undefined;
    return there(made?.machine ?? null) ? made!.machine : null;
  }

  /**
   * The machine of `candidates` on which most more workspaces fit, `coming` of them counted as there
   * already (creates it was given since it last reported); the first of several alike, null without a
   * candidate. One that has not reported yet comes after every one with room.
   */
  roomiest(candidates: Iterable<string>, coming: (machine: string) => number): string | null {
    let best: { machine: string; room: number } | null = null;
    for (const machine of candidates) {
      const room = (this.#reported.get(machine)?.fits ?? 0) - coming(machine);
      if (best === null || room > best.room) best = { machine, room };
    }
    return best?.machine ?? null;
  }

  /** Whether the hub had the workspace of `handle` made on `machine`: by its own record, whatever the machine reports. */
  madeOn(machine: string, handle: string): boolean {
    const made = this.#db.prepare("SELECT machine FROM workspace_jobs WHERE handle = ? AND type = 'create' AND state = 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(handle) as
      | { machine: string | null }
      | undefined;
    return made?.machine === machine;
  }

  /** Whether the workspace of `handle` is counted in the last inventory of `machine`. */
  lists(machine: string, handle: string): boolean {
    return this.#reported.get(machine)?.handles.has(handle) ?? false;
  }
}
