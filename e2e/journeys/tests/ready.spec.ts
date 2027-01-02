// The ready server: somebody who has a machine with Docker and nothing else sets up a Tilee of their own
// with one command and its questions, and looks after it with the same command.

import { expect, test } from '../support/journey.ts';

test('one command and a few answers: a Tilee of one’s own, which the family uses and an update leaves as it was', async ({ journey }) => {
  const tilee = await journey.anotherTilee('own', { ready: 'mira' });
  // The link that the command printed is the operator's own way in, under the name they gave.
  const mira = await journey.arrives('Mira', { at: tilee, handle: 'mira' });
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.closeChat();

  const invitation = /https:\/\/\S+\/invite\/\S+/.exec(await tilee.ready('invite'))?.[0];
  expect(invitation).toContain(`${tilee.url}/invite/`);
  const theo = await journey.arrives('Theo', { at: tilee });
  await mira.share('todo', 'Todo', theo, 'Can tick and add');
  await theo.takeShared('todo', 'Todo', mira);

  // Everybody goes on while the operator updates it; a backup is made first.
  expect(await tilee.ready('update')).toContain('✓');
  expect(await tilee.machine.run('ls /var/lib/docker/volumes/tilee/_data/before-update/*/board-hub-data.tar.gz')).toContain('before-update');
  expect(await tilee.ready('check')).toMatch(/✓ The server runs.*✓ New accounts get their workspace automatically.*✓ https:\/\/\S+ has its certificate/s);

  // A later version starts, but can read nobody's data. It finds that out by itself: the one before is there again, and the data with it.
  await tilee.machine.write('/srv/broken/Dockerfile', 'FROM board-hub:latest\nCMD ["sh", "-c", "for file in /data/users/*/data.sqlite; do echo spoilt > $file; done; exec tilee-hub"]\n');
  await tilee.machine.run('docker build --quiet --tag board-hub:latest /srv/broken');
  await expect(tilee.ready('update')).rejects.toThrow(/mira: file is not a database.*Everything is as it was before the update\./s);
  await mira.live();
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await expect(theo.inside('todo', mira).getByRole('checkbox', { name: 'Milk' })).toBeVisible();
});
