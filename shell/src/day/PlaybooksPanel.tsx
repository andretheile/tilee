// The list of the tiles' instructions for the assistant in the settings, and under a builder's answer those it changed.

import { useState } from 'react';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { canReach } from '../rules/workspace.ts';
import type { PlaybookInfo } from '../server/index.ts';
import { stateSentence } from './playbook-words.ts';
import { PlaybookDialog, usePlaybookSwitch } from './Playbook.tsx';
import { usePlaybooks } from './playbooks.ts';
import { useSurroundings } from './surroundings.ts';

/** Settings, "Instructions for the assistant": every tile's, with its state and switch. */
export function PlaybooksPanel() {
  const { playbooks, error } = usePlaybooks();
  const [reading, setReading] = useState<PlaybookInfo | null>(null);
  if (error) {
    return (
      <p className="form-error settings-body" role="alert">
        {error}
      </p>
    );
  }
  if (!playbooks) return <LoadingRows />;
  return (
    <div className="settings-body playbooks-settings" data-testid="playbooks-settings">
      {playbooks.length === 0 ? (
        <p className="field-hint">{t('None of your tiles has instructions for the assistant yet. Your builder writes them when a tile needs them.')}</p>
      ) : (
        <ul className="secret-rows">
          {playbooks.map((playbook) => (
            <PlaybookRow key={playbook.widget} playbook={playbook} onRead={() => setReading(playbook)} />
          ))}
        </ul>
      )}
      {reading && <PlaybookDialog widget={reading.widget} title={reading.title} onClose={() => setReading(null)} />}
    </div>
  );
}

/** One tile's line in the settings' list. */
function PlaybookRow({ playbook, onRead }: { playbook: PlaybookInfo; onRead: () => void }) {
  const reachable = canReach(useSurroundings().workspace);
  const { control, problem } = usePlaybookSwitch(playbook);
  return (
    <li className="secret-row playbook-row" data-widget={playbook.widget} data-state={playbook.state}>
      <div className="secret-head">
        <span className="secret-name">{playbook.title}</span>
        {playbook.rewritten && <span className="secret-meta">{t('written again')}</span>}
        <span className="secret-actions">
          <button type="button" className="button button-small" aria-label={t('Read the instructions for “{title}”', { title: playbook.title })} onClick={onRead}>
            {t('Read')}
          </button>
          {control}
        </span>
      </div>
      {playbook.pending && <p className="field-hint">{stateSentence(playbook, reachable)}</p>}
      {problem}
    </li>
  );
}

/** Under a builder's answer: the tiles whose instructions it changed, each with a way to read them. */
export function PlaybooksChanged({ names, titleOf }: { names: readonly string[]; titleOf: (name: string) => string }) {
  const [reading, setReading] = useState<string | null>(null);
  return (
    <div className="chat-next" data-testid="playbooks-changed">
      {names.map((name) => (
        <div key={name} className="chat-next-hint" data-widget={name}>
          <p className="chat-next-note">{t('Changed the assistant’s instructions for “{title}”.', { title: titleOf(name) })}</p>
          <button type="button" className="chat-suggest" onClick={() => setReading(name)}>
            {t('Read them')}
          </button>
        </div>
      ))}
      {reading && <PlaybookDialog widget={reading} title={titleOf(reading)} onClose={() => setReading(null)} />}
    </div>
  );
}
