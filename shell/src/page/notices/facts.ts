// The facts that an entry behind the bell comes with, by its kind.

import type { AccountUser, Ask, ChannelName, PreparedAsk, ProposalFailure, ProposedContents, RoutineSkip, TakenIn } from '../../server/index.ts';
import type { AgentName, FitCannot, Said, SettingWords } from '../../shared/index.ts';

/** A tile as an entry names it: its name, and its title while the hub has the board (null otherwise). */
interface NoticeTile {
  widget: string;
  title: string | null;
}

/** The routine that a notice is about. */
interface RoutineRef {
  id: string;
  title: string;
}

/**
 * What an entry behind the bell is about, by its kind: the facts from which the page makes its sentences and its button
 * (page/notices/). The hub sends no sentence of its own here, only a stored one with its code where the record has one
 * (`message` and `messageSaid`, as on the tile). The rest of an entry is `NoticeEntry` in server/api.ts.
 */
export type NoticeFacts =
  // Waiting for you.
  /** `by`: the conversation of the run that proposed or changed it; null where that run is no longer known. */
  | { kind: 'routine-proposed'; routine: RoutineRef; tile: NoticeTile | null; by: 'builder' | 'assistant' | null }
  | { kind: 'routine-wants'; routine: RoutineRef; tile: NoticeTile | null; writes: string[]; onEvent: boolean; tell: ChannelName[] }
  /** A run proposes that a routine the person allowed does something else. */
  | { kind: 'routine-change'; routine: RoutineRef; tile: NoticeTile | null; by: 'builder' | 'assistant' | null }
  /** A run proposes changes of the person's settings; they are answered under its answer in the chat. */
  | { kind: 'settings-proposal'; run: string; conversation: string; by: 'builder' | 'assistant'; settings: string[] }
  | { kind: 'job-request'; request: string; tile: NoticeTile; job: string }
  /** `title`: how a person reads the project, its main package's name for packages, else its name. */
  | { kind: 'project-request'; request: string; name: string; title: string; change: 'add' | 'update' }
  /** A run proposes a value for a project's setting: `setting` is its name, `label` the package's words for it, `projectTitle` the project's main package. */
  | { kind: 'setting-proposal'; proposal: string; project: string; projectTitle: string; setting: string; label: SettingWords | null; by: 'builder' | 'assistant' }
  | { kind: 'table-grant'; table: string }
  | { kind: 'tile-run'; tile: NoticeTile; connector: string; state: 'waits' | 'changed' }
  /** Contents the assistant proposes for a tile, from a file or a mail (`state` is `open` or `changed`). */
  | { kind: 'proposed-data'; proposed: ProposedContents; tile: NoticeTile }
  | { kind: 'signin'; agent: AgentName; expiresAt: string; ended: boolean }
  | { kind: 'terms'; state: 'new' | 'changed' }
  | { kind: 'address' }
  /** Somebody asks the account about a tile they both have. `tile.widget` is the tile as the account's board names it. */
  | { kind: 'ask'; ask: Ask; tile: NoticeTile }
  /** A routine prepared a question for the account to send. */
  | { kind: 'ask-prepared'; prepared: PreparedAsk; tile: NoticeTile }
  /** Somebody wants to show the account pages of their notes: how many, and no word of them. No device is told of it. */
  | { kind: 'shown-notes'; owner: AccountUser; pages: number }
  /** Somebody on another server offers the account a tile. No device is told of it: anybody anywhere may offer one. */
  | { kind: 'tile-offer'; offer: TakenIn }
  // Problems.
  | { kind: 'workspace-failed' }
  | { kind: 'wake-failed'; reason: 'start' | 'full' }
  // `mode`: the server made the workspace (`provisioned`), or it runs on the person's own computer
  // (`byo`), where being switched off is normal.
  | { kind: 'workspace-offline'; lastSeen: string; mode: 'provisioned' | 'byo' }
  | { kind: 'storage-over' }
  | { kind: 'routine-failed'; routine: RoutineRef; tile: NoticeTile | null; skipped: RoutineSkip | null; message: string | null; messageSaid?: Said }
  | { kind: 'job-failed'; run: string; tile: NoticeTile; job: string; message: string | null; messageSaid?: Said }
  /** A rule of what must fit that the hub can no longer check; `tile` is the one it is about, or the other it reads, whichever is the cause. */
  | { kind: 'rule-unchecked'; rule: { id: string; say: string }; tile: NoticeTile; why: FitCannot | 'tile' | 'version' }
  /** `changed`: the failing began shortly after a change of the tile, which its history can take back; said only once its repair is offered. */
  | { kind: 'refresh-failed'; tile: NoticeTile; failed: boolean; missingSecrets: string[]; changed?: true }
  // New.
  | { kind: 'share'; ref: string; owner: { handle: string; name: string }; tile: NoticeTile }
  /** Several tiles shared with the account in one go by one person; `folder` names the owner's folder that holds them all, null when none does. */
  | { kind: 'shares'; owner: { handle: string; name: string }; tiles: { ref: string; widget: string; title: string }[]; folder: string | null }
  | { kind: 'proposal'; proposal: string; title: string; version: number; state: 'merged' | 'closed' | 'declined' | 'refused'; reason: string | null }
  /** A send of the person's proposal failed: the gallery has version `has` of the idea already. `tile` is the entry's tile on the board, null when it is not there. */
  | { kind: 'proposal-failed'; proposal: string; title: string; has: number; tile: NoticeTile | null }
  | { kind: 'update'; tile: NoticeTile; to: number | null }
  /** The hub switched off the instructions for the assistant that came with a taken tile: the gallery no longer lists its idea, or an administrator hid it. */
  | { kind: 'playbook-stopped'; tile: NoticeTile; why: 'dropped' | 'hidden' }
  /** The hub put a tile of the product's on the person's board unasked, the notebook. */
  | { kind: 'given'; tile: NoticeTile }
  // The builder prepared a copy of the person's tile for others, which is not offered yet.
  | { kind: 'copy-ready'; tile: NoticeTile }
  | { kind: 'routine-told'; routine: RoutineRef; run: string; excerpt: string | null }
  | { kind: 'job-done'; run: string; tile: NoticeTile; job: string }
  /** A question the account asked has ended, other than by closing it. */
  | { kind: 'ask-ended'; ask: Ask; tile: NoticeTile }
  // For the administrator.
  | { kind: 'admin-proposal'; proposal: string; title: string; handle: string }
  | { kind: 'admin-workspace-failed'; handle: string }
  | { kind: 'admin-removal'; handle: string; deletedAt: string }
  | { kind: 'admin-terms'; count: number }
  | { kind: 'admin-gallery-account'; failure: ProposalFailure };

export type NoticeKind = NoticeFacts['kind'];
