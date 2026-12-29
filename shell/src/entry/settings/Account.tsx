// Settings, "Account": where one's board and plain chat are, taking one's tiles along, and deleting one's own account (never while acting for a page account).

import { useAccount } from '../account.ts';
import { TwoLinks } from '../TwoLinks.tsx';
import { DeleteAccount } from './DeleteAccount.tsx';
import { ExportSettings } from './Export.tsx';

export function AccountEntry() {
  const me = useAccount();
  return (
    <div className="settings-body account-tab">
      {me?.plainChat && !me.actor && <TwoLinks />}
      <ExportSettings />
      {me && !me.actor && <DeleteAccount me={me} />}
    </div>
  );
}
