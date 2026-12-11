// The agents' own session ids per chat conversation, kept in the home volume
// so that a restarted workspace still resumes the conversation. One file, written atomically,
// readable only by the workspace user. It holds ids, never a message.

import fs from 'node:fs';
import path from 'node:path';
import type { AgentName } from './agents/types.ts';

const KEEP = 100;
/**
 * A session id comes from a CLI's output and goes
 * back to it as an argument, so only one of this form is kept or given back: it starts with a letter
 * or a digit (never an option), then letters, digits, "_", ".", ":" and "-", at most 128. A workspace
 * archive's import holds the same rule: the file is in the home volume, which an imported archive
 * brings, and the hub keeps the ids of its chat sessions to it too (hub/src/workspace-archive.ts,
 * scripts/archive-tool.py).
 */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** The id when it has SESSION_ID's form, else null (a fresh conversation). */
export function checkedSessionId(id: string | null | undefined): string | null {
  return typeof id === 'string' && SESSION_ID.test(id) ? id : null;
}

interface StoreFile {
  version: 1;
  conversations: Record<string, { updatedAt: string; agents: Partial<Record<AgentName, string>> }>;
}

export class SessionStore {
  readonly file: string;
  private data: StoreFile | null = null;

  constructor(file: string) {
    this.file = file;
  }

  private load(): StoreFile {
    if (this.data) return this.data;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as StoreFile;
      if (parsed && parsed.version === 1 && parsed.conversations && typeof parsed.conversations === 'object') this.data = parsed;
    } catch {
      // Missing or unreadable: start empty; the next message starts a fresh session.
    }
    this.data ??= { version: 1, conversations: {} };
    return this.data;
  }

  /** The session to resume; null (a fresh one) for none, and for anything that is not a session id. */
  get(conversation: string, agent: AgentName): string | null {
    const entry = Object.hasOwn(this.load().conversations, conversation) ? this.load().conversations[conversation] : undefined;
    const id = entry && typeof entry === 'object' && entry.agents && typeof entry.agents === 'object' ? entry.agents[agent] : undefined;
    return typeof id === 'string' && SESSION_ID.test(id) ? id : null;
  }

  set(conversation: string, agent: AgentName, sessionId: string): void {
    if (!SESSION_ID.test(sessionId)) throw new Error(`a session id of another form than the runner keeps: ${JSON.stringify(sessionId.slice(0, 40))}`);
    const data = this.load();
    const entry = data.conversations[conversation] ?? { updatedAt: '', agents: {} };
    entry.agents[agent] = sessionId;
    entry.updatedAt = new Date().toISOString();
    delete data.conversations[conversation];
    data.conversations[conversation] = entry; // newest last
    const keys = Object.keys(data.conversations);
    for (const key of keys.slice(0, Math.max(0, keys.length - KEEP))) delete data.conversations[key];
    this.save(data);
  }

  forget(conversation: string, agent: AgentName): void {
    const data = this.load();
    const entry = data.conversations[conversation];
    if (!entry?.agents[agent]) return;
    delete entry.agents[agent];
    this.save(data);
  }

  /** After a sign-out, every conversation starts a fresh session with this agent. */
  forgetAgent(agent: AgentName): number {
    const data = this.load();
    let forgotten = 0;
    for (const entry of Object.values(data.conversations)) {
      if (!entry.agents[agent]) continue;
      delete entry.agents[agent];
      forgotten += 1;
    }
    if (forgotten) this.save(data);
    return forgotten;
  }

  private save(data: StoreFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
