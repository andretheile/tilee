// What the settings say while the person's own computer takes over the board, and of what it did not take.

import { fullTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { WorkspacePairing } from '../server/index.ts';

/**
 * Why the hand-over waits. The workspace's last published upload did not hold
 * these files as the hub handed them over; after a few more such uploads it ends without them.
 */
export function HandoverWaits({ notHeld, triesLeft }: { notHeld: WorkspacePairing['handoverNotHeld']; triesLeft: number }) {
  return (
    <div className="field-hint workspace-handover-note" data-tone="warning" data-testid="workspace-handover-waits">
      <p>
        {triesLeft > 0
          ? t('Your computer did not keep these files of the board as the server handed them over. If it does not after {n} more try, the hand-over ends without them, and they are kept for you here.|Your computer did not keep these files of the board as the server handed them over. If it does not after {n} more tries, the hand-over ends without them, and they are kept for you here.', { n: triesLeft })
          : t('Your computer did not keep these files of the board as the server handed them over. The next time it sends the board, the hand-over ends without them, and they are kept for you here.')}
      </p>
      <ul className="workspace-handover-files">
        {notHeld.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code>: {file.why === 'missing' ? t('it is missing on your computer') : t('your computer has another text of it')}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the workspace did not take of the board, kept for a time, and its download. */
export function HandoverLeft({ left }: { left: NonNullable<WorkspacePairing['handoverLeft']> }) {
  return (
    <div className="field-hint workspace-handover-note" data-testid="workspace-handover-left">
      <p>
        {left.by === 'administrator'
          ? t('The person who runs this server ended the wait for your computer. The board the server held then is kept for you until {when}.', { when: fullTime(left.until) })
          : t('When your computer took over your board, it did not take these files. They are kept for you until {when}.', { when: fullTime(left.until) })}
      </p>
      <ul className="workspace-handover-files">
        {left.files.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code>: {file.reason}
          </li>
        ))}
      </ul>
      <p>
        <a href="/api/me/workspace/left" download data-testid="workspace-handover-left-download">
          {t('Download these files')}
        </a>
      </p>
    </div>
  );
}
