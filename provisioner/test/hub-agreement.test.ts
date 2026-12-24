// What the provisioner and the hub must read alike, taken from the hub's own code, so that the two
// cannot drift apart: the reserved handles and the pattern of a handle, the forms of a
// provisioner's token, a job's id and a machine's name, the codes of a failed job, and the token's
// hash that `accepted` names.

import { describe, expect, it } from 'vitest';
import { HANDLE_PATTERN as HUB_HANDLE } from '../../rules/addresses.ts';
import { DEFAULT_MACHINE, JOB_ID_PATTERN as HUB_JOB_ID, JOB_STEPS, MACHINE_PATTERN as HUB_MACHINE, PROVISIONER_CODES, PROVISIONER_TOKEN_PATTERN as HUB_TOKEN, TOKEN_PREFIX_LENGTH } from '../../hub/src/provisioning.ts';
import { hashSecret } from '../../hub/src/secrets.ts';
import { isReservedHandle as hubReserved, RESERVED_HANDLES as HUB_RESERVED, SERVER_HANDLES as HUB_SERVER } from '../../hub/src/shared/types.ts';
import { checkJob, HANDLE_PATTERN, isReservedHandle, JOB_ID_PATTERN, MACHINE_PATTERN, PROVISIONER_TOKEN_PATTERN, RESERVED_HANDLES } from '../src/checks.ts';
import { DEFAULTS } from '../src/config.ts';
import { FAIL_CODES, tokenHash } from '../src/provisioner.ts';
import { STEPS } from '../src/scripts.ts';

describe('the provisioner reads what the hub reads', () => {
  it('the same reserved handles, and the same rule for short ones', () => {
    expect([...RESERVED_HANDLES].sort()).toEqual([...HUB_RESERVED].sort());
    for (const h of ['ab', 'abc', 'local', 'welcome', 'forgot', 'thea', 'x'.repeat(40), ...HUB_RESERVED]) expect(isReservedHandle(h), h).toBe(hubReserved(h));
  });

  it('the names the hub reserves for the server are the hub’s decision alone: the provisioner makes their workspaces', () => {
    const token = `bw_${'x'.repeat(43)}`;
    for (const handle of HUB_SERVER) {
      if (hubReserved(handle)) continue;
      expect(checkJob({ id: `pj_${'a'.repeat(22)}`, type: 'create', handle, token }).ok, handle).toBe(true);
    }
  });

  it('the same patterns of a handle, a provisioner\'s token, a job\'s id and a machine\'s name', () => {
    expect(HANDLE_PATTERN.source).toBe(HUB_HANDLE.source);
    expect(PROVISIONER_TOKEN_PATTERN.source).toBe(HUB_TOKEN.source);
    expect(JOB_ID_PATTERN.source).toBe(HUB_JOB_ID.source);
    expect(MACHINE_PATTERN.source).toBe(HUB_MACHINE.source);
    expect(DEFAULTS.PROVISION_MACHINE).toBe(DEFAULT_MACHINE);
  });

  it('the same codes of a failed job, and the same steps', () => {
    expect([...FAIL_CODES].sort()).toEqual([...PROVISIONER_CODES].sort());
    expect(['accepted', ...STEPS]).toEqual([...JOB_STEPS]);
  });

  it('accepted names the start of the hash the hub keeps of the token', () => {
    const token = `bw_${'Aa0_-'.repeat(8)}xyz`;
    expect(tokenHash(token)).toBe(hashSecret(token).slice(0, TOKEN_PREFIX_LENGTH));
  });
});
