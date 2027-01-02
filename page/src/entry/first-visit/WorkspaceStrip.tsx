// Where the person's workspace is, in plain words, while it is not ready: on /welcome and on the First steps card.

import { AlertIcon, ClockIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { useNowUntil } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { useServerOptions } from '../../parts/Foot.tsx';
import type { WorkspaceSetup } from '../../server/index.ts';
import { useAccount } from '../account.ts';

/** After this long, the strip says that setting up the workspace takes longer than usual. */
const SLOW_MS = 2 * 60_000;

/** With mail set up and an address, the hub writes to the person once the workspace is there. */
export function useMailFollows(): boolean {
  const address = useAccount()?.address;
  const codes = useServerOptions()?.codes;
  return Boolean(address && codes);
}

/** `quiet`: only once it takes long or did not work, for a person who has something to do meanwhile. */
export function WorkspaceStrip({ workspace, quiet = false }: { workspace: WorkspaceSetup; quiet?: boolean }) {
  const mailed = useMailFollows();
  const started = Date.parse(workspace.requestedAt ?? workspace.since ?? '');
  const now = useNowUntil(Number.isFinite(started) ? [started + SLOW_MS] : []);
  const slow = Number.isFinite(started) && now >= started + SLOW_MS;
  const kind = workspace.state === 'failed' ? 'failed' : slow ? 'slow' : 'making';
  if (workspace.state === 'ready' || (quiet && kind === 'making')) return null;
  // It was made and never came to the hub: known after the first of two tries, so already while it takes long.
  const unreached = workspace.isUnreached ? `${t('Your AI can’t reach the server. A firewall there may be blocking Docker.')} ` : null;
  return (
    <div className="ws" data-s={kind} role="status" data-testid="workspace-strip">
      {kind === 'failed' ? <AlertIcon size={16} /> : kind === 'slow' ? <ClockIcon size={16} /> : <SpinnerIcon size={16} />}
      {kind === 'failed' ? (
        <>
          <p className="ws-title">{t('Your AI couldn’t be set up')}</p>
          {/* Without an address (or without mail), the sentence about an e-mail is left out. */}
          <p className="ws-text">
            {unreached}
            {mailed
              ? t('An admin has to fix this. The admins already know. We’ll e-mail you when everything is ready.')
              : t('An admin has to fix this. The admins already know.')}
          </p>
        </>
      ) : kind === 'slow' ? (
        <>
          <p className="ws-title">{t('This is taking longer than usual')}</p>
          <p className="ws-text">
            {unreached}
            {mailed ? t('You can close this page. We’ll e-mail you when everything is ready.') : t('You can close this page and come back later.')}
          </p>
        </>
      ) : (
        <>
          <p className="ws-title">{t('Setting up a place for your AI')}</p>
          <p className="ws-text">{t('This usually takes less than a minute.')}</p>
        </>
      )}
    </div>
  );
}
