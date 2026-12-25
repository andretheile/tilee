// The server as a workspace's runner sees it, for the tests that make workspaces on a real Docker: it knows the
// runner by its token, holds its line, answers what a new board's server answers, and takes whatever the runner
// reports. Nothing is ever asked of the workspace. The server itself is tested with the runner in ../../workspace.

import { createHash } from 'node:crypto';
import http from 'node:http';
import { newWorkspaceToken } from './stand-in-hub.ts';

const ALLOWED = { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null };
const ANSWERS: Record<string, unknown> = {
  '/api/workspace/agent-access': { agents: Object.fromEntries(['antigravity', 'claude', 'codex', 'copilot', 'grok', 'opencode'].map((agent) => [agent, ALLOWED])) },
  '/api/workspace/handover': { handover: null },
  '/api/workspace/offers': { offers: [] },
  '/api/workspace/projects': { projects: [] },
  '/api/workspace/refresh-status': { widgets: {}, timezone: 'UTC', language: 'en' },
  '/api/workspace/sites': { draft: {}, published: {} },
  '/api/workspace/tile-runs': { tiles: {} },
};

interface AgentState {
  installed: boolean;
  signedIn: boolean | null;
}

export class Workspace {
  /** The token it has now; it has one at a time. */
  token = '';
  readonly lines = new Set<http.ServerResponse>();
  /** How often its runner took the line. */
  connections = 0;
  /** What it said of its agents last, how often it did, and when. */
  agents: Record<string, AgentState> = {};
  agentReports = 0;
  reportedAt: string | null = null;

  get isOnline(): boolean {
    return this.lines.size > 0;
  }
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class Lines {
  readonly #workspaces = new Map<string, Workspace>();

  of(handle: string): Workspace {
    const workspace = this.#workspaces.get(handle) ?? new Workspace();
    this.#workspaces.set(handle, workspace);
    return workspace;
  }

  /** A new token for a workspace; the one before opens nothing any more. */
  newToken(handle: string): string {
    const token = newWorkspaceToken();
    this.of(handle).token = hash(token);
    return token;
  }

  listen(port: number): void {
    http.createServer((req, res) => void this.#answer(req, res)).listen(port, '0.0.0.0');
    // A line on which nothing is said for a minute is dead to the runner.
    setInterval(() => {
      for (const { lines } of this.#workspaces.values()) for (const line of lines) line.write(':\n\n');
    }, 25_000);
  }

  async #answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let body = '';
    for await (const part of req.setEncoding('utf8')) body += part;
    const say = (status: number, answer: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    const token = hash(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
    const workspace = [...this.#workspaces.values()].find((one) => one.token === token);
    if (!workspace) return void say(401, { error: { code: 'invalid_token', message: 'no workspace has this token' } });
    const path = req.url!.split('?')[0]!;
    if (path === '/api/workspace/triggers' && req.method === 'GET') {
      workspace.connections += 1;
      workspace.lines.add(res);
      res.on('close', () => workspace.lines.delete(res));
      return void res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' }).write('retry: 2000\n: connected\n\n');
    }
    if (path === '/api/workspace/agents' && req.method === 'PUT') {
      workspace.agents = (JSON.parse(body) as { agents: Record<string, AgentState> }).agents;
      workspace.agentReports += 1;
      workspace.reportedAt = new Date().toISOString();
    }
    if (req.method !== 'GET') return void say(200, {});
    return void (path in ANSWERS ? say(200, ANSWERS[path]) : say(404, { error: { code: 'not_found', message: path } }));
  }
}
