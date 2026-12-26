// One tile's instructions for the assistant: their state, the switch, and the text exactly as the assistant reads it, as
// plain text. The window with what a tile's assistant knows has its tile's; a window of their own opens from the settings
// and from a builder's answer that changed them.

import { useId, useRef, type ReactNode } from 'react';
import { useAction } from '../action.ts';
import { CloseButton } from '../components/CloseButton.tsx';
import { WithHint } from '../components/Hint.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { canReach } from '../rules/workspace.ts';
import type { PlaybookInfo } from '../server/index.ts';
import { useWindow } from '../windows.ts';
import { cannotSwitchOn, stateSentence, stateWord, takenSentence } from './playbook-words.ts';
import { switchPlaybook, usePlaybooks, useRefusal } from './playbooks.ts';
import { useSurroundings } from './surroundings.ts';

/** The switch of one tile's instructions, and what went wrong with the last switch (null: nothing). */
export function usePlaybookSwitch(playbook: PlaybookInfo): { control: ReactNode; problem: ReactNode } {
  const { busy, error, run } = useAction();
  const reachable = canReach(useSurroundings().workspace);
  const on = playbook.state === 'on';
  const blocked = on ? null : cannotSwitchOn(playbook, reachable);
  const refusal = useRefusal(playbook.widget);
  const said = error ?? refusal;
  return {
    control: (
      <label className="switch" title={blocked ?? undefined}>
        <input
          type="checkbox"
          role="switch"
          aria-label={t('The assistant follows the instructions for “{title}”', { title: playbook.title })}
          checked={on}
          disabled={busy !== null || playbook.pending || blocked !== null}
          onChange={() => void run(() => switchPlaybook(playbook, !on))}
        />
        <span aria-hidden="true" />
      </label>
    ),
    problem: said && (
      <p className="form-error" role="alert" data-testid="playbook-error">
        {said}
      </p>
    ),
  };
}

/** One tile's instructions: their state, the switch, and the text exactly as written. */
export function PlaybookBody({ playbook }: { playbook: PlaybookInfo }) {
  const reachable = canReach(useSurroundings().workspace);
  const blocked = playbook.state === 'off' && !playbook.pending ? cannotSwitchOn(playbook, reachable) : null;
  const { control, problem } = usePlaybookSwitch(playbook);
  const taken = takenSentence(playbook);
  return (
    <div className="playbook-body" data-testid="playbook" data-widget={playbook.widget} data-state={playbook.state} data-pending={playbook.pending ? 'true' : 'false'}>
      <div className="page-switch">
        {control}
        <WithHint about={stateWord(playbook)} hint={!playbook.pending && stateSentence(playbook, reachable)}>
          <span className="page-switch-text">
            <span className="page-switch-name">
              {stateWord(playbook)} {playbook.pending && <SpinnerIcon size={12} />}
            </span>
            {playbook.pending && <span className="field-hint">{stateSentence(playbook, reachable)}</span>}
          </span>
        </WithHint>
      </div>
      {problem}
      {taken && (
        <p className="field-hint" data-testid="playbook-taken">
          {taken}
        </p>
      )}
      {playbook.rewritten && (
        <p className="dialog-notice" role="note">
          {t('Your builder wrote these instructions again while they were off. They stay off; this is the new text.')}
        </p>
      )}
      {blocked && <p className="field-hint">{blocked}</p>}
      {playbook.text !== null && (
        <pre className="code-file-text playbook-text" tabIndex={0} aria-label={t('The instructions for “{title}”', { title: playbook.title })} data-testid="playbook-text">
          {playbook.text}
        </pre>
      )}
    </div>
  );
}

/** One tile's instructions for the assistant, from the settings or from a builder's answer. */
export function PlaybookDialog({ widget, title, onClose }: { widget: string; title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { playbooks, error } = usePlaybooks();
  useWindow(ref);
  const playbook = playbooks?.find((p) => p.widget === widget) ?? null;
  return (
    <dialog
      ref={ref}
      className="dialog playbook-dialog"
      aria-labelledby={titleId}
      data-testid="playbook-dialog"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <WithHint
            about={t('Instructions for the assistant')}
            hint={
              playbook?.taken
                ? t('What your assistant follows when it works with “{title}”. They came with the tile from the gallery.', { title })
                : t('What your assistant follows when it works with “{title}”. Your builder writes them with the tile.', { title })
            }
          >
            <h2 id={titleId}>{t('Instructions for the assistant')}</h2>
          </WithHint>
          <CloseButton onClick={() => ref.current?.close()} />
        </header>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : playbooks === null ? (
          <LoadingRows />
        ) : playbook ? (
          <PlaybookBody playbook={playbook} />
        ) : (
          <p className="field-hint">{t('This tile has no instructions for the assistant.')}</p>
        )}
      </div>
    </dialog>
  );
}
