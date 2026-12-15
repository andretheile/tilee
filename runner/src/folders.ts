// A board.json whose entries have the shape from before folders (a main tile with `subTiles`) is
// written with folders (board-rules.ts, foldersFromTopics): at the runner's start after a hand-over,
// after a hand-over taken while it runs, and after a restore. Keyed on the file's shape every time,
// never on a mark that it was done, since a restore or a hand-over can bring that shape back.
//
// The file is committed alone, with a sentence of its own. When board.json has changes of its own
// that are not committed, the file is written and nothing is committed: the next commit takes it.

import { FOLDERS_MESSAGE, foldersFromTopics } from '@tilee/rules/board-rules';
import type { Git } from './git.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { groupWritable } from './tooling.ts';

const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };

/** Writes board.json with folders when it holds the shape from before them; the commit made, or null. */
export async function foldersInBoard(git: Git, log: Logger): Promise<string | null> {
  const [found] = await git.files.batch([{ op: 'read', path: 'board.json' }]);
  if (!found?.ok || found.type !== 'file') return null;
  const text = Buffer.from(String(found.data ?? ''), 'base64').toString('utf8');
  const next = foldersFromTopics(text);
  if (next === null) return null;
  const dirty = (await git.text(['status', '--porcelain', '--', 'board.json'], undefined, LITERAL)).trim() !== '';
  await git.files.write('board.json', next, groupWritable(Number(found.mode) & 0o777 || 0o644));
  if (dirty) {
    log.info('board.folders-written', { committed: false, reason: 'board.json has changes of its own; the next commit takes it' });
    return null;
  }
  try {
    await git.text(['add', '--', 'board.json'], undefined, LITERAL);
    await git.text([...(await git.identityArgs()), 'commit', '--quiet', '-m', FOLDERS_MESSAGE, '--', 'board.json'], undefined, LITERAL);
    const commit = await git.head();
    log.info('board.folders-written', { committed: true, commit: commit?.slice(0, 7) });
    return commit;
  } catch (error) {
    log.warn('board.folders-commit-failed', { error: errorText(error), left: 'uncommitted; the next commit takes it' });
    return null;
  }
}
