// A server without accounts: one person, whose board is a folder that the server reads.

import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tempDir } from './folders.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

const WORKSPACE = fileURLToPath(new URL('./workspace', import.meta.url));

/** A folder of a board with the tiles `todo` and `notes`, and `broken` whose widget.json has no title. */
export async function workspaceFolder(): Promise<string> {
  const dir = await tempDir('tilee-workspace-');
  await fs.cp(WORKSPACE, dir, { recursive: true });
  return dir;
}

/** The server of such a board, and the folder of the board. */
export async function createLocalWorld({ env, ...options }: WorldOptions = {}): Promise<{ world: World; workspace: string }> {
  const workspace = await workspaceFolder();
  return { world: await createWorld({ ...options, env: { MODE: 'local', WORKSPACE_DIR: workspace, ...env } }), workspace };
}
