// Settings from the environment. In a workspace container the workspace token comes from a file
// that only the runner reads (BOARD_TOKEN_FILE, which the start program names); it is never in the
// container's environment.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface RunnerConfig {
  hubUrl: string;
  token: string;
  workspaceDir: string;
  templateDir: string;
  /** The home volume, where the agent CLIs keep their own logins. */
  homeDir: string;
  /** The runner's own state in the home volume: the agents' session ids. */
  stateDir: string;
  /** The workspace's secrets, in the home volume, mode 0600. */
  secretsFile: string;
  /** Until when each agent may stay signed in, and its pause, in the home volume, mode 0600. */
  accessFile: string;
}

/** The template ships next to the runner: <root>/runner/dist/config.js and <root>/workspace-template. */
const DEFAULT_TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'workspace-template');

function tokenFromConfigFile(workspaceDir: string): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(workspaceDir, '.board', 'config.json'), 'utf8')) as { token?: unknown };
    return typeof parsed.token === 'string' ? parsed.token.trim() : '';
  } catch {
    return '';
  }
}

/**
 * The hosts a workspace token may be sent to over plain http. This computer
 * itself: `localhost`, `127.0.0.0/8`, `::1`, and `host.docker.internal` (Docker's name for the
 * computer a container runs on). And the one host the server's own scripts declare for the hub on a
 * workspace's network (`declared`, BOARD_HUB_PLAIN_HTTP_HOST, which scripts/add-workspace passes:
 * the host of its hub address, `hub` by default, the alias it gives the hub there). Nothing is
 * guessed from a name's form: a name without a dot can be completed by the computer's resolver to
 * a machine of the home network. Everything else needs https.
 */
export function plainHttpAllowed(hostname: string, declared?: string | null): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host === 'host.docker.internal') return true;
  if (host === '::1' || /^127(\.\d{1,3}){3}$/.test(host)) return true;
  const named = declared?.trim().toLowerCase().replace(/\.$/, '');
  return Boolean(named) && host === named;
}

export function loadConfig(env: NodeJS.ProcessEnv): RunnerConfig | { error: string } {
  const workspaceDir = path.resolve(env.WORKSPACE_DIR?.trim() || '/workspace');
  const rawUrl = env.BOARD_HUB_URL?.trim() ?? '';
  if (!rawUrl) return { error: 'BOARD_HUB_URL is not set; it is the hub address as seen from this container, such as http://hub:4400' };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { error: `BOARD_HUB_URL is not a URL: "${rawUrl}"` };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: `BOARD_HUB_URL must use http or https: "${rawUrl}"` };
  // The token goes unencrypted only to this computer itself.
  if (url.protocol === 'http:' && !plainHttpAllowed(url.hostname, env.BOARD_HUB_PLAIN_HTTP_HOST)) {
    return { error: `BOARD_HUB_URL must use https for ${url.hostname}: the workspace token would go over the network unencrypted. http:// is only for this computer itself (localhost, 127.0.0.1, ::1, host.docker.internal) and for the hub's name that the server's scripts declare (BOARD_HUB_PLAIN_HTTP_HOST, which scripts/add-workspace sets)` };
  }
  // In a container from the runner's own file; elsewhere from the environment, with "token" in
  // .board/config.json as the fallback.
  let token = '';
  const tokenFile = env.BOARD_TOKEN_FILE?.trim();
  if (tokenFile) {
    try {
      token = fs.readFileSync(tokenFile, 'utf8').trim();
    } catch (error) {
      return { error: `the workspace token cannot be read from ${tokenFile} (${(error as NodeJS.ErrnoException).code ?? 'unreadable'}); scripts/add-workspace writes it` };
    }
    if (!token) return { error: `${tokenFile} holds no workspace token; scripts/add-workspace writes it` };
  } else {
    token = env.BOARD_TOKEN?.trim() || tokenFromConfigFile(workspaceDir);
  }
  if (!token) return { error: 'BOARD_TOKEN is not set; scripts/add-workspace passes the workspace token to the container' };
  const homeDir = path.resolve(env.HOME?.trim() || os.homedir());
  return {
    hubUrl: rawUrl.replace(/\/+$/, ''),
    token,
    workspaceDir,
    templateDir: path.resolve(env.BOARD_TEMPLATE_DIR?.trim() || DEFAULT_TEMPLATE),
    homeDir,
    stateDir: path.resolve(env.BOARD_STATE_DIR?.trim() || path.join(homeDir, '.board-runner')),
    secretsFile: path.join(homeDir, '.board', 'secrets.json'),
    accessFile: path.join(homeDir, '.board', 'agent-access.json'),
  };
}
