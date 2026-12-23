// Everything the hub asks of a workspace's runner or of a connector: each kind with what it carries,
// as it goes over the trigger stream. The runner's side is runner/src/trigger-kinds.ts. A hub and a
// runner are updated separately, so what one of a kind carries is only ever added to.

import type { TileScript } from '@tilee/rules/tile-script';
import type { AgentName, ChatMode, EncryptedCode, InternetLevel, Language, NoteChange, PinnedEntry, QueryParam, RunnerAccess, RunOrigin, ThemeFile } from './types.ts';

/**
 * Whose notes a run uses: `own`, the tile's or folder's whose chat it is by its key, or null for the
 * board's; `read`, the keys of the tiles whose notes it may read besides, or all of them; and for the
 * board's chat `make`, the keys of the tiles and folders to which it can pass something on. With `look`
 * it only goes through them: the runner puts back what it changes.
 */
export interface RunNotes {
  own: string | null;
  read: 'all' | string[];
  make?: string[];
  look?: boolean;
}

/**
 * A request the runner answers with a trigger result (`POST /api/workspace/triggers/:id/result`), or a
 * connector on its own path. Its `id` is made as it is sent (triggers.ts).
 */
export type TriggerRequest =
  /** The board, or with `widget` that widget's folder only. */
  | { type: 'restore'; sha: string; widget?: string }
  | { type: 'refresh'; widget: string }
  | { type: 'sync' }
  /**
   * Get ready to sleep. The runner ends its schedules, uploads what it
   * has and answers ok, or answers not ok while it is in the middle of something.
   */
  | { type: 'sleep' }
  | { type: 'logout'; agent: AgentName }
  | { type: 'login-start'; login: string; agent: AgentName }
  | ({ type: 'login-code'; login: string } & EncryptedCode)
  | { type: 'login-cancel'; login: string }
  | {
      type: 'agent-run';
      run: string;
      agent: AgentName;
      prompt: string;
      /** The agent session to resume; each conversation (builder, assistant, a tile's chat) has its own. */
      conversation: string;
      newConversation: boolean;
      mode: ChatMode;
      origin: RunOrigin;
      /** The model and thinking level, each null for the CLI's own. */
      model: string | null;
      effort: string | null;
      /** A message that starts with "/": sent as the whole prompt, without the preamble. */
      raw?: true;
      /**
       * Every run, builder runs too: the token the agent's commands
       * use instead of the workspace token, valid until the run ends.
       */
      runToken: string;
      /**
       * Assistant and routine runs only: whose notes in the workspace the run uses, which its runner
       * opens for it; every other set is closed to it. A runner from before ignores it.
       */
      notes?: RunNotes;
      /** Routine runs only; `prompt` already starts with the routine's fixed line. */
      routine?: { id: string; title: string; quiet: boolean };
      /**
       * The files the message carried, to fetch (GET /api/workspace/uploads/:id)
       * and confirm (DELETE); only those still at the hub. Left out without any.
       */
      attachments?: { id: string; name: string; size: number; type: string }[];
      /**
       * The person's language, which the runner tells the agent; left
       * out while the person never chose one.
       */
      language?: Language;
      /**
       * With apps with access (MCP), the hub's own MCP endpoint, which the run's agent must not load
       * through its vendor account's connectors (runner/src/agents/claude.ts); left out otherwise.
       */
      ownMcp?: string;
    }
  | { type: 'run-cancel'; run: string }
  /** The page's new layout (the whole pinned list) or theme, for the runner to write and commit. */
  | { type: 'board-edit'; layout: { pinned: PinnedEntry[] } }
  | { type: 'board-edit'; theme: ThemeFile }
  /** The page's own arrangement, or null to drop it. */
  | { type: 'board-edit'; page: { pinned: PinnedEntry[] } | null }
  /**
   * The user's choice and when the runner signs the agent out (UTC); with a
   * number of hours, null means that nothing is counted now, never "always" (RunnerAccess).
   */
  | ({ type: 'access-set'; agent: AgentName } & RunnerAccess)
  /** Stop the agent now, until `until` (UTC) or, with null, until resumed. */
  | { type: 'pause'; agent: AgentName; until: string | null }
  | { type: 'resume'; agent: AgentName }
  /**
   * Run the fixed check prompts of `agent`, a builder's and an assistant's kind,
   * each with its run token, and report once to POST /api/workspace/checks/:check.
   */
  | {
      type: 'agent-check';
      agent: AgentName;
      check: string;
      runTokens: { builder: string; assistant: string };
      /** The assistant's level of internet, and the sites at `sites`. */
      internet: InternetLevel;
      sites?: string[];
      /** The addresses to be seen from outside, with a public name (or two). */
      probe?: string;
      probeRedirect?: string;
    }
  /** A value, encrypted for the runner's key; the hub keeps only the name. */
  | ({ type: 'secret-set'; name: string } & EncryptedCode)
  | { type: 'secret-delete'; name: string }
  /**
   * The mailbox: its user name and password encrypted for the runner's key with the server's name as
   * the additional data; the hub keeps the server's name only. Tried once, and forgotten.
   */
  | ({ type: 'mail-set'; server: string } & EncryptedCode)
  | { type: 'mail-test' }
  | { type: 'mail-delete' }
  /** A widget's connect script, started by the user on the page. */
  | { type: 'connect-start'; connect: string; widget: string }
  | ({ type: 'connect-code'; connect: string } & EncryptedCode)
  | { type: 'connect-cancel'; connect: string }
  /**
   * Take an entry or a starter into the workspace. The runner writes
   * `files` (never an example.json) into `widgets/<name>/` for the first free name (`name`, then
   * `-2`, `-3`, … skipping `avoid`, the names whose data the hub still keeps), places the tile with
   * `place`, commits "Add widgets/<name>/ from the library", and answers with the name it chose.
   */
  | {
      type: 'library-take';
      entry: string;
      version: number;
      title: string;
      name: string;
      avoid: string[];
      files: { path: string; content: string }[];
      place: boolean;
      /** The project of packages the entry goes with, which the hub set up in the workspace first: the runner takes the tile only when its own record has it at this lock. */
      project?: { name: string; lockSha256: string };
      /**
       * An idea of the product's gallery, on the person's yes to exactly this text on the page: the
       * runner writes it as `playbooks/<name>.md` in the take's commit, only when its form and its
       * SHA-256 hold. Never anything else's.
       */
      playbook?: { text: string; sha256: string };
    }
  /**
   * The person puts the tile of what their assistant knows on the board: the runner writes its widget.json
   * itself, under the first free name (skipping `avoid`, as a take), and answers with that name. One that
   * did not say it knows `memory` is not asked.
   */
  | { type: 'memory-tile'; avoid: string[] }
  /**
   * A script the person wrote on the page (rules/tile-script.ts): a new tile under the first free name for
   * its title (skipping `avoid`, as a take), or in place of the script of `widget`, only while that
   * tile's files are still those of `base`. The hub keeps nothing of it. One that did not say it knows
   * `scripts` is not asked.
   */
  | ({ type: 'script-write'; script: TileScript } & ({ avoid: string[] } | { widget: string; base: string }))
  /** The script of `widget` as it is now, for the person to change. The runner writes nothing. */
  | { type: 'script-read'; widget: string }
  /**
   * Before an update of a taken tile: the runner reads `widgets/<widget>/` as it is now and answers
   * with its facts (rules/taken.ts, tileFacts), when its record names `entry`. It writes nothing.
   */
  | { type: 'library-update-check'; widget: string; entry: string }
  /**
   * The person's yes to an update: the runner replaces the taken files of `widgets/<widget>/` with
   * `files` in one commit, only while its record names `entry` and its taken files' hash is `base`,
   * and leaves everything else of the folder and the board as it is.
   */
  | {
      type: 'library-update';
      widget: string;
      entry: string;
      version: number;
      base: string;
      files: { path: string; content: string }[];
      /** As a take's: the project the runner's own record must have at this lock. */
      project?: { name: string; lockSha256: string };
      /**
       * An idea of the product's gallery whose instructions for the assistant the update changes: the
       * text the person said yes to, written as `playbooks/<widget>.md`, or null, which takes the file
       * out; in the update's commit, and only while that file is still the one shown (`playbookBase`,
       * its SHA-256, null for none). Left out, the file stays as it is.
       */
      playbook?: { text: string; sha256: string } | null;
      playbookBase?: string | null;
    }
  /**
   * The person switched a tile's instructions for the assistant off or on: the runner removes
   * `playbooks/<widget>.md`, or writes exactly `text` there (only when its form and its SHA-256 hold),
   * in one commit. The hub keeps only the tile's name while it waits, never the text.
   */
  | { type: 'playbook-set'; widget: string; on: false }
  | { type: 'playbook-set'; widget: string; on: true; text: string; sha256: string }
  /** The person asks for the checksums of the kept originals again (none named: all). */
  | { type: 'kept-verify'; refs?: string[] }
  /** A connector's tiles, or their addresses, changed: it asks for them again (GET /api/connector/tiles). */
  | { type: 'tiles' };

/** The kind of a request, as a trigger's outcome names it; a direct trigger has no outcome. */
export type TriggerType = TriggerRequest['type'];

/**
 * Triggers whose `id` is the id of what they are about (a query, a
 * look at the database, a job). They are answered on their own paths (db-answers, jobs events),
 * never with a trigger result, so the hub keeps no record of them here: the part of the hub that
 * sends one keeps what it needs, and no longer than it waits.
 */
export type DirectTrigger =
  | { type: 'db-query'; id: string; sql: string; params: QueryParam[]; limits: { ms: number; rows: number; bytes: number } }
  | { type: 'db-info'; id: string }
  /** `digest`: of the definition the user was shown (jobs.ts, jobDigest). `input`: the answer to its question, only for a job that asks. */
  | { type: 'job-start'; id: string; widget: string; job: string; digest: string; input?: string }
  | { type: 'job-stop'; id: string }
  /**
   * A publish of a source, checked by the hub, for the runner to fetch
   * (GET /api/workspace/publish/:id), take as one commit and answer on its own path
   * (POST /api/workspace/publish/:id/done). `id` is the publish's.
   */
  | { type: 'publish'; id: string; kind: 'widget' | 'site'; name: string; source: string; version: string; place: boolean }
  /**
   * The person's list for the assistant (sent at every connection and
   * after every change; the runner reports what holds with PUT /api/workspace/assistant-grants), and
   * the question what a table is (answered on POST /api/workspace/assistant-answers/:id).
   */
  | { type: 'db-assistant-grants'; id: string; version: number; grants: Array<{ table: string; oid: number; privileges: Array<'insert' | 'update' | 'delete'>; shape: string }> }
  | { type: 'db-assistant-table'; id: string; table: string }
  /** A page of the kept originals, and the person's removal of some (answered on POST /api/workspace/kept-answers/:id). */
  | { type: 'kept-list'; id: string; offset: number; limit: number }
  | { type: 'kept-remove'; id: string; refs: string[] }
  /**
   * The person looks at one set of their assistants' notes, or changes something there; `set` is the
   * key of the tile or folder whose chat it belongs to, null the board's (answered on
   * POST /api/workspace/notes-answers/:id). `check`: with what only the person can decide about them,
   * where what one of the tiles in `theirs` said, which others may change, is somebody else's; a runner
   * from before that leaves it out of its answer.
   */
  | { type: 'notes-list'; id: string; set: string | null; check: true; tiles: true; theirs: string[] }
  | { type: 'notes-page'; id: string; set: string | null; path: string }
  /** One page, or those that hold any of `entries`, as somebody else could be shown them (entry-shares.ts). */
  | { type: 'notes-entries'; id: string; set: string | null; path?: string; entries?: string[] }
  /** `shown`: what is shown of this set to anybody; the answer says what it was before the change, and is after it. */
  | { type: 'notes-change'; id: string; set: string | null; change: NoteChange; shown?: string[] }
  /**
   * The person agreed to a project's request; the request's own
   * row, answered on POST /api/workspace/projects/requests/:id/done. `id` is the request's.
   */
  | { type: 'project-apply'; source: 'repository'; id: string; kind: 'add' | 'update'; name: string; url: string; commit: string; fromCommit: string | null; hosts: string[]; fetchSecret: { name: string; host: string } | null; purpose: string }
  | { type: 'project-apply'; source: 'packages'; id: string; kind: 'add' | 'update'; name: string; package: string; lock: string; lockSha256: string; fromLockSha256: string | null; hosts: string[]; purpose: string }
  /** The person removed a project; the runner empties its folder. Answered nowhere. */
  | { type: 'project-remove'; id: string; name: string }
  /**
   * The values the person set for each project's settings (project-settings.ts), with a version that
   * goes up with every change: sent at every connection and after every change, the whole list each
   * time. The runner keeps it in its state folder and answers nowhere.
   */
  | { type: 'project-settings'; id: string; version: number; projects: Array<{ name: string; values: Record<string, string> }> }
  /**
   * The board's files at the newest commit, for the person's download;
   * answered with the files on PUT /api/workspace/export/:id. `id` is what the hub waits for.
   */
  | { type: 'export'; id: string }
  /**
   * A file for a tile's own reader (intakes-api.ts): one the hub holds, which the runner fetches as a
   * chat's attachment, or one that is in the file space already; answered on POST
   * /api/workspace/intakes/:id. `name`: what its script is told the file is called.
   */
  | ({ type: 'intake'; id: string; widget: string; name: string } & ({ upload: { id: string; name: string; size: number; type: string } } | { file: string }));
