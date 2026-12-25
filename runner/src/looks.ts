// A look of the person's own, which the page has written or taken away: the trigger `board-edit` with
// `look`, which names the look and holds the text of its file `looks/<name>.json`, or null when it goes.
//
// Each is one commit, made at once and with nothing else in it. A board that wears a look that goes
// takes it off in the same commit, so that no state of the board names a look that is gone: theme.json
// keeps everything else it says, and the look's base shows, whose name stands beside the look's.

import { formatJson, isJsonObject } from '@tilee/rules/board-rules';
import { SNAPSHOT_MAX_LOOK_BYTES } from '@tilee/rules/snapshot';
import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';
import { answer, say, type Said, type Sentence } from './said.ts';
import { groupWritable } from './tooling.ts';

export interface LookEdit {
  name: string;
  text: string | null;
}

export interface LookResult {
  ok: boolean;
  message: string;
  messageSaid?: Said;
  /** The new commit, or null when everything was so already. */
  commit?: string | null;
}

const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };
const THEME = 'theme.json';

/** The trigger's `look`, checked whole; the hub checked what the text says. */
export function parseLookEdit(look: unknown): LookEdit | { error: string } {
  if (!isJsonObject(look) || typeof look.name !== 'string' || !WIDGET_NAME.test(look.name)) return { error: 'board-edit needs "look.name" to be named as a widget is' };
  const { name, text } = look;
  if (text !== null && typeof text !== 'string') return { error: '"look.text" must be the text of the look\'s file, or null' };
  if (text !== null && Buffer.byteLength(text) > SNAPSHOT_MAX_LOOK_BYTES) return { error: `"look.text" is larger than ${SNAPSHOT_MAX_LOOK_BYTES} bytes` };
  return { name, text };
}

/** theme.json without the look, or null when it does not wear it. */
export function takeOff(theme: string, look: string): string | null {
  try {
    const parsed: unknown = JSON.parse(theme.replace(/^\uFEFF/, ''));
    if (!isJsonObject(parsed) || parsed.look !== look) return null;
    const { look: _worn, ...rest } = parsed;
    return formatJson(rest);
  } catch {
    return null;
  }
}

/** Carries it out, as one commit or none. The caller holds the git lock. */
export async function putLook(git: Git, { name, text }: LookEdit): Promise<LookResult> {
  const file = `looks/${name}.json`;
  if (!(await git.head())) return result(say('take.no_commits'));
  try {
    const changed = [file];
    if (text !== null) await git.files.write(file, text, groupWritable(0o644));
    else {
      const theme = await git.files.read(THEME);
      if (theme.type !== 'file' && theme.type !== 'missing') return result(say('edit.not_a_file', { file: THEME }));
      const without = theme.type === 'file' ? takeOff(theme.data.toString('utf8'), name) : null;
      if ((await git.files.stat(file)).type !== 'missing') await git.files.remove(file, { recursive: true });
      if (theme.type === 'file' && without !== null) {
        await git.files.write(THEME, without, groupWritable(theme.mode & 0o777));
        changed.push(THEME);
      }
    }
    return { ok: true, message: '', commit: await commit(git, changed, `${text === null ? 'Remove' : 'Write'} ${file}`) }; // said-ignore: a commit message
  } catch (error) {
    const why = ((error as { stderr?: string }).stderr || (error as Error).message || String(error)).trim().slice(0, 300);
    return result(say('edit.cannot_read', { file, error: why }));
  }
}

/** These files alone, as they are in the folder or gone from it. */
async function commit(git: Git, files: readonly string[], message: string): Promise<string | null> {
  // One that is neither in the folder nor in git is nothing to commit, and git would refuse its name.
  const known = (await git.text(['ls-files', '-z', '--cached', '--others', '--', ...files], undefined, LITERAL)).split('\0').filter(Boolean);
  if (known.length === 0) return null;
  await git.text(['add', '--all', '--', ...known], undefined, LITERAL);
  if ((await git.run(['diff', '--cached', '--quiet', '--', ...known], undefined, LITERAL)).code !== 1) return null;
  await git.text([...(await git.identityArgs()), 'commit', '--quiet', '-m', message, '--', ...known], undefined, LITERAL);
  return git.head();
}

const result = (sentence: Sentence): LookResult => answer(false, sentence);
