// The commands with which a person starts a workspace of their own: its token stands on no command line and in
// no environment, where other programs of the computer could read it, and the workspace runs in a container
// with a version that is named, never on the bare computer.

import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { SHELL_SRC } from './i18n-scan.ts';

it('they keep the token in a file that only the person reads, and start a container', () => {
  const source = fs.readFileSync(path.join(SHELL_SRC, 'components/WorkspaceSettings.tsx'), 'utf8');
  expect(source).toContain('umask 077; cat > workspace-token');
  expect(source).toContain('BOARD_HUB_URL=${created.hubUrl} docker compose -f compose.workspace.yaml up -d --build');
  for (const never of [/--token/, /BOARD_TOKEN/, /:latest/, /tilee-runner/]) expect(source).not.toMatch(never);
});
