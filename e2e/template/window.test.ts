// bin/board window end: a tile's refresh script says that what it waited for has come. Whose window that is, and
// when the script runs then, is the runner's to know (../workspace/scripts.test.ts); here is what the script reads.

import { expect, it } from 'vitest';
import { localBoard } from './support/at-work.ts';
import { NO_HUB, Repository } from './support/repository.ts';
import { standInRunner } from './support/stand-in-runner.ts';

const repository = Repository.of({});
const end = (env: NodeJS.ProcessEnv) => repository.run(['window', 'end'], { env: { ...NO_HUB, ...env } });

it('says that the window is over, that it was already, or why it is not', async () => {
  const until = '2026-12-01T14:30:00+01:00';
  const answers: [status: number, body: unknown][] = [
    [200, { ended: true, until }],
    [200, { ended: true, already: true }],
    [409, { error: { code: 'no_window', message: 'widget "plain" has no refresh window.' } }],
  ];
  const { got, env } = await standInRunner(() => answers[got.length - 1]!);
  expect(await end(env)).toEqual({ status: 0, stdout: `Ended: this widget's refresh window is over for today (it would have run until ${until}); its "every" holds until tomorrow's window.\n`, stderr: '' });
  expect(await end(env)).toEqual({ status: 0, stdout: "Already ended: this widget's refresh window is over for today.\n", stderr: '' });
  expect(await end(env)).toEqual({ status: 1, stdout: '', stderr: 'board: Not ended (no_window): widget "plain" has no refresh window.\n' });
  // It names no widget, so that no script ends another's.
  expect(got).toEqual(Array(3).fill({ method: 'POST', url: '/runner/window-end', body: null }));
  expect(await repository.run(['window', 'end', 'other'], { env })).toMatchObject({ status: 2, stderr: expect.stringContaining('window end names no widget') });
});

it('needs the runner of a workspace', async () => {
  expect(await end({ BOARD_SOCKET: `${repository.dir}/none.sock` })).toMatchObject({ status: 3, stderr: expect.stringContaining('Nothing was ended; the script runs again at the window\'s interval.') });
  expect(await (await localBoard(repository)).run(['window', 'end'])).toMatchObject({ status: 1, stderr: expect.stringContaining("window end works only on a hosted board, in a widget's refresh script") });
});
