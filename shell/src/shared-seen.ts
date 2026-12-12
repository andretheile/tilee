// Which of the tiles others share with the person they have seen in "Shared with me": kept in this
// browser for this account, never sent to the hub. The top bar's "Shared with me" counts the ones
// not seen yet; opening "Shared with me" sees them all.
//
// As collapse.ts does, what the browser keeps names nobody: the key holds a hash of the account, and
// the list hashes of the account with each tile's `@owner/name`.

import { useEffect, useState } from 'react';
import type { SharedResponse } from '@tilee/hub/shared';
import { accountMark, keptMarks } from './marks.ts';

const store = keptMarks('tilee.shared-seen');

const refMark = (account: string, ref: string): string => accountMark(`${account}\n${ref}`);

/** The tiles shared with the person now are seen; the marks of those no longer shared go. */
export function markSharedSeen(account: string, shared: SharedResponse): void {
  store.write(account, shared.widgets.map((widget) => refMark(account, widget.ref)));
}

/** How many of the tiles shared with the person now they have not seen in "Shared with me" yet. */
export function useNewShared(account: string, shared: SharedResponse | null): number {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => store.read(account));
  // Another tab that opened "Shared with me" saw them too.
  useEffect(() => {
    setSeen(store.read(account));
    const onStorage = (event: StorageEvent) => {
      if (event.key === store.storageKey(account)) setSeen(store.read(account));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [account]);
  if (!shared) return 0;
  return shared.widgets.filter((widget) => !seen.has(refMark(account, widget.ref))).length;
}
