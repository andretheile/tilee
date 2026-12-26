// Where the person's workspace is, in plain words, while it is not ready: on /welcome and on the First steps card.

import { AlertIcon, ClockIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { useNowUntil } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { useServerOptions } from '../../parts/Foot.tsx';
import type { WorkspaceSetup } from '../../server/index.ts';
import { useAccount } from '../account.ts';
import { useSurroundings } from '../surroundings.ts';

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
  const { appName } = useSurroundings();
  const mailed = useMailFollows();
  const started = Date.parse(workspace.requestedAt ?? workspace.since ?? '');
  const now = useNowUntil(Number.isFinite(started) ? [started + SLOW_MS] : []);
  const slow = Number.isFinite(started) && now >= started + SLOW_MS;
  const kind = workspace.state === 'failed' ? 'failed' : slow ? 'slow' : 'making';
  if (workspace.state === 'ready' || (quiet && kind === 'making')) return null;
  return (
    <div className="ws" data-s={kind} role="status" data-testid="workspace-strip">
      {kind === 'failed' ? <AlertIcon size={16} /> : kind === 'slow' ? <ClockIcon size={16} /> : <SpinnerIcon size={16} />}
      {kind === 'failed' ? (
        <>
          <p className="ws-title">{t("Your AI’s place couldn't be set up")}</p>
          {/* Without an address (or without mail), the sentence about an e-mail is left out. */}
          <p className="ws-text">
            {mailed
              ? t("The person who runs {app} has been told and will fix it. We'll e-mail you when it's ready. You don't need to do anything.", { app: appName })
              : t("The person who runs {app} has been told and will fix it. You don't need to do anything.", { app: appName })}
          </p>
        </>
      ) : kind === 'slow' ? (
        <>
          <p className="ws-title">{t('This is taking longer than usual')}</p>
          <p className="ws-text">{mailed ? t("You can wait here, or close this page: we'll e-mail you when it's ready.") : t('You can wait here, or close this page and come back later.')}</p>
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
