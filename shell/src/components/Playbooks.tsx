// Server mode: the tiles' instructions for the assistant (their playbooks, `playbooks/<widget>.md`).
// The window with what a tile's assistant knows holds its tile's (Knows.tsx), the settings list them all
// (PlaybooksSettings), and one tile's open from there and from a builder's answer that changed them (PlaybookDialog). The text is shown exactly as the assistant
// reads it, as plain text; the switch turns them off, or on again by the SHA-256 of the text shown.
// Only their owner's page ever gets them (GET /api/playbooks).

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { PlaybookInfo } from '../shared/index.ts';
import { canReach, errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { useWindow } from '../windows.ts';
import { CloseButton } from './CloseButton.tsx';
import { WithHint } from './Hint.tsx';
import { SpinnerIcon } from './icons.tsx';

/** The state in a word: what the list and the dialog say beside the switch. */
function stateWord(playbook: PlaybookInfo): string {
  if (playbook.state === 'on') return playbook.pending ? t('Switching on…') : t('Followed');
  return t('Off');
}

/** What is the case, in a sentence, and what follows from it. */
function stateSentence(playbook: PlaybookInfo, reachable: boolean): string {
  if (playbook.state === 'on') {
    return playbook.pending ? t('Your workspace is switching them on.') : t('Your assistant follows these instructions when it works with this tile.');
  }
  if (playbook.pending) {
    return reachable
      ? t('Off. Your workspace is putting them aside; your assistant waits for that before it starts.')
      : t('Off. Your workspace puts them aside as soon as it is online; your assistant waits for that before it starts.');
  }
  return t('Off since {time}. Your assistant does not read them; the text stays here, so you can switch them on again.', { time: playbook.offSince ? fullTime(playbook.offSince) : '' });
}

/** Where instructions that came with a taken tile come from, and the person's word on them; null for the builder's own. */
function takenSentence(playbook: PlaybookInfo): string | null {
  const taken = playbook.taken;
  if (!taken) return null;
  const from = t('From the gallery shared with everyone, reviewed there, version {version}.', { version: taken.version });
  if (taken.edited) return `${from} ${t('Changed by your builder since: your own now.')}`;
  if (taken.stopped === 'hidden') return `${from} ${t('An administrator of this server hid the tile they came with, so they were switched off.')}`;
  if (taken.stopped === 'dropped') return `${from} ${t('The gallery took the tile they came with away, so they were switched off.')}`;
  if (taken.agreedAt) return `${from} ${t('You let your assistant follow them on {time}.', { time: fullTime(taken.agreedAt) })}`;
  return `${from} ${t('You said no to them, so they stay off until you switch them on.')}`;
}

/** Why the switch cannot be turned on now, or null when it can. */
function cannotSwitchOn(playbook: PlaybookInfo, reachable: boolean): string | null {
  if (playbook.taken?.hidden) return t('An administrator of this server hides the tile they came with, so they cannot be switched on.');
  if (playbook.text === null) return t('These instructions do not have the form instructions for the assistant must have, so they cannot be switched on. Ask your builder to write them again.');
  if (!reachable) return t('Your workspace is offline. Start it to switch them on again.');
  return null;
}

/** Loads the playbooks once, for whatever part of the page shows them; the client keeps them current after. */
export function usePlaybooks(client: BoardClient, state: ClientState): { playbooks: PlaybookInfo[] | null; error: string | null } {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    client.loadPlaybooks().then(
      () => current && setError(null),
      (failure: unknown) => current && setError(errorSentence(failure)),
    );
    return () => {
      current = false;
    };
  }, [client]);
  return { playbooks: state.playbooks, error };
}

/** The switch of one tile's instructions, and what went wrong with the last switch (null: nothing). */
function usePlaybookSwitch(playbook: PlaybookInfo, state: ClientState, client: BoardClient): { control: ReactNode; problem: ReactNode } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reachable = canReach(state.board?.workspace);
  const on = playbook.state === 'on';
  const blocked = on ? null : cannotSwitchOn(playbook, reachable);
  // The workspace's answer to the last switch, when it refused.
  const refused = state.triggers.filter((tr) => tr.type === 'playbook-set' && tr.widget === playbook.widget).at(-1);
  const flip = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.setPlaybook(playbook.widget, !on, on ? undefined : playbook.sha256);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  const said = error ?? (refused?.status === 'failed' ? saidText(refused.message, refused.messageSaid) : null);
  return {
    control: (
      <label className="switch" title={blocked ?? undefined}>
        <input
          type="checkbox"
          role="switch"
          aria-label={t('The assistant follows the instructions for “{title}”', { title: playbook.title })}
          checked={on}
          disabled={busy || playbook.pending || blocked !== null}
          onChange={() => void flip()}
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
export function PlaybookBody({ playbook, state, client }: { playbook: PlaybookInfo; state: ClientState; client: BoardClient }) {
  const reachable = canReach(state.board?.workspace);
  const blocked = playbook.state === 'off' && !playbook.pending ? cannotSwitchOn(playbook, reachable) : null;
  const { control, problem } = usePlaybookSwitch(playbook, state, client);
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
export function PlaybookDialog({ widget, title, client, onClose }: { widget: string; title: string; client: BoardClient; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const { playbooks, error } = usePlaybooks(client, state);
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
          <p className="field-hint" role="status">
            <SpinnerIcon size={13} /> {t('Loading…')}
          </p>
        ) : playbook ? (
          <PlaybookBody playbook={playbook} state={state} client={client} />
        ) : (
          <p className="field-hint">{t('This tile has no instructions for the assistant.')}</p>
        )}
      </div>
    </dialog>
  );
}

/** Settings, "Instructions for the assistant": every tile's, with its state and switch. */
export function PlaybooksSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const { playbooks, error } = usePlaybooks(client, state);
  const [reading, setReading] = useState<PlaybookInfo | null>(null);
  const reachable = canReach(state.board?.workspace);
  if (error) {
    return (
      <p className="form-error settings-body" role="alert">
        {error}
      </p>
    );
  }
  if (!playbooks) return <p className="share-hint settings-body">{t('Loading…')}</p>;
  return (
    <div className="settings-body playbooks-settings" data-testid="playbooks-settings">
      {playbooks.length === 0 ? (
        <p className="field-hint">{t('None of your tiles has instructions for the assistant yet. Your builder writes them when a tile needs them.')}</p>
      ) : (
        <ul className="secret-rows">
          {playbooks.map((playbook) => (
            <PlaybookRow key={playbook.widget} playbook={playbook} state={state} client={client} reachable={reachable} onRead={() => setReading(playbook)} />
          ))}
        </ul>
      )}
      {reading && <PlaybookDialog widget={reading.widget} title={reading.title} client={client} onClose={() => setReading(null)} />}
    </div>
  );
}

/** One tile's line in the settings' list. */
function PlaybookRow({ playbook, state, client, reachable, onRead }: { playbook: PlaybookInfo; state: ClientState; client: BoardClient; reachable: boolean; onRead: () => void }) {
  const { control, problem } = usePlaybookSwitch(playbook, state, client);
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
export function PlaybooksChanged({ names, titleOf, client }: { names: readonly string[]; titleOf: (name: string) => string; client: BoardClient }) {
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
      {reading && <PlaybookDialog widget={reading} title={titleOf(reading)} client={client} onClose={() => setReading(null)} />}
    </div>
  );
}
