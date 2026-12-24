// The handles that belong to the server itself (docs/test-vectors/handles.json), which stand in the hub,
// in the Rust that says whose page is shown, and in the provisioner.

import fs from 'node:fs';
import { expect, it } from 'vitest';
import { RESERVED_HANDLES as PROVISIONERS } from '../../provisioner/src/checks.ts';
import { RESERVED_HANDLES } from '../src/shared/types.ts';

const { reserved } = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/handles.json', import.meta.url), 'utf8')) as { reserved: string[] };

it('the reserved handles are the same for every part', () => {
  expect([...RESERVED_HANDLES].sort()).toEqual(reserved);
  expect([...PROVISIONERS].sort()).toEqual(reserved);
});
