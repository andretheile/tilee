// Settings, "Account": taking one's tiles along, and deleting one's own account (never while acting for a page account).

import { useAccount } from '../account.ts';
import { DeleteAccount } from './DeleteAccount.tsx';
import { ExportSettings } from './Export.tsx';

export function AccountEntry() {
  const me = useAccount();
  return (
    <div className="settings-body account-tab">
      <ExportSettings />
      {me && !me.actor && <DeleteAccount me={me} />}
    </div>
  );
}
