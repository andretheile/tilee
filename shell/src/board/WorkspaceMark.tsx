import { PlugIcon, SpinnerIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { isWaking } from '../rules/workspace.ts';
import type { WorkspaceStatus } from '../server/index.ts';

interface WorkspaceMarkProps {
  workspace: WorkspaceStatus | undefined;
  /** There is none yet: the board is on the hub. */
  missing: boolean;
  /** The server is making it. */
  making: boolean;
  /** The page says already that it is being made. */
  makingSaid: boolean;
  /** Opens the First steps card at its offer to connect an AI. */
  onConnectAi: () => void;
}

/**
 * The person's workspace in the bar, while the server is setting it up or it wakes, and before there is one. A workspace
 * that is offline, or whose wake failed, is in the notices.
 */
export function WorkspaceMark({ workspace, missing, making, makingSaid, onConnectAi }: WorkspaceMarkProps) {
  if (missing) {
    return (
      <button type="button" className="ws-offline" data-missing="" aria-label={t('No AI yet')} title={t('Connect your AI to have tiles made just for you.')} onClick={onConnectAi}>
        <PlugIcon size={13} />
        <span className="ws-offline-label">{t('No AI yet')}</span>
      </button>
    );
  }
  // It has never connected, and nothing is wrong: the words of /welcome's strip.
  if (making) {
    if (makingSaid) return null;
    return (
      <button
        type="button"
        className="ws-offline"
        data-making=""
        aria-label={t('Setting up a place for your AI')}
        title={t('The private place on the server where your AI builds your board. This usually takes less than a minute.')}
        onClick={onConnectAi}
      >
        <SpinnerIcon size={13} />
        <span className="ws-offline-label">{t('Setting up a place for your AI')}</span>
      </button>
    );
  }
  if (!isWaking(workspace)) return null;
  // Its words stay on narrow screens too: they are all the page says while it wakes, and only for a
  // few seconds.
  return (
    <span className="ws-offline" data-sleep="waking" role="status" title={t('Your AI was asleep and is waking up. You can use the board meanwhile. Anything that needs your AI happens in a moment.')}>
      <SpinnerIcon size={13} />
      <span className="ws-waking-label">{t('Waking your AI…')}</span>
    </span>
  );
}
