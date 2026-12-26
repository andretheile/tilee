// A script of the person's own, without an AI (a widget.json of kind "script"): what its tile shows, which is the end of what
// the last run printed, and its card in the gallery, which opens the window it is written in (ScriptDialog.tsx).

import { useState } from 'react';
import { CheckIcon } from '../parts/icons.tsx';
import { linkTo } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { toBoard } from '../parts/to-board.ts';
import { canReach } from '../rules/workspace.ts';
import type { RefreshStatus } from '../server/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { ScriptDialog } from './windows.tsx';

/** What the last run printed, and under it why it failed. It is text, whatever is in it. */
export function ScriptBody({ status }: { status: RefreshStatus | undefined }) {
  const failure = status?.ok === false ? saidText(status.message.trim(), status.messageSaid) : '';
  const output = status?.output ?? '';
  const quiet = !status || status.ok === null ? t('It has not run yet. What it prints shows here.') : output === '' && failure === '' ? t('It ran and printed nothing.') : null;
  return (
    // Focusable, so that the keyboard scrolls a long output.
    <div className="script-body" tabIndex={0} role="group" aria-label={t('What the script printed')} data-testid="script-output">
      {quiet ? <p className="script-quiet">{quiet}</p> : output && <pre>{output}</pre>}
      {failure && <pre data-failed="">{failure}</pre>}
    </div>
  );
}

function CardActions({ titleId }: { titleId: string }) {
  const workspace = useWorkspace();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const reachable = canReach(workspace);
  return (
    <>
      <div className="gallery-actions">
        <button type="button" className="button" aria-describedby={titleId} disabled={!reachable} title={reachable ? undefined : t('Your AI is offline')} onClick={() => setOpen(true)}>
          {t('Write a script')}
        </button>
        {added !== null && (
          <p className="gallery-added" role="status">
            <CheckIcon size={13} />
            <span>{t('Added.')}</span>
            <a
              className="button button-small"
              href="/"
              onClick={(event) => {
                linkTo('/')(event);
                if (event.defaultPrevented) toBoard.showTile(added);
              }}
            >
              {t('Open my board')}
            </a>
          </p>
        )}
      </div>
      {open && <ScriptDialog onClose={() => setOpen(false)} onAdded={setAdded} />}
    </>
  );
}

/**
 * The card in the gallery (components/OwnCards.tsx), for a board with a workspace that runs scripts, and for whoever may
 * have their board changed. A board has as many scripts as the person likes.
 */
export const scriptCard = {
  title: () => t('A script of your own'),
  text: () => t('Write a few lines in Python, JavaScript or for the shell. They run as often as you say, without an AI, and the tile shows what they print. Only you see it.'),
  shown: ({ onHub, noBuilder }: { onHub: boolean; noBuilder: boolean }) => !onHub && !noBuilder,
  Picture: () => (
    <div className="preview script-example" aria-hidden="true">
      <pre>{t('Backup: done, 03:12\nDisk: 61 % used\nWebsite: up for 41 days')}</pre>
    </div>
  ),
  Actions: CardActions,
};
