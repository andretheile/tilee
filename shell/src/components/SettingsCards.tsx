// Under an answer whose run asked its person for something in the settings: a card with the changes it
// proposes, a field for a key, or a button that opens a page there. The page draws all of it, outside any
// tile, and out of names that the hub checked. Nothing an agent or a tile wrote stands in a card, and the
// chat's text has no fields and no buttons (markdown.ts), so neither can make one that looks like these.
//
// A yes sets exactly what the card shows, through the same requests as the settings (asked-settings.ts). A
// key goes from its field to where the tile's script runs, as in the settings (Secrets.tsx): encrypted on
// this page, and never through the chat.

import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { agents } from '../agents/index.ts';
import { useKept, type AgentName } from '../server/index.ts';
import { AGENT_SERVICES, type AskedChange, type AskedSetting, type Language, type RunKind } from '../shared/index.ts';
import { keyPlaces, type KeyPlace } from '../asked-settings.ts';
import { canReach, errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { LANGUAGE_NAMES, t, tx } from '../i18n/index.ts';
import { entryName, settingsOfPath } from '../settings-place.ts';
import { joinAnd } from '../tile-names.ts';
import { zoneLabel } from './AccountMenu.tsx';
import { ChangeCard } from './ChangeCard.tsx';
import { openSettingsFrom } from './Chrome.tsx';
import { CheckIcon, CloseIcon, KeyIcon, SettingsIcon } from './icons.tsx';
import { connectorSecretsNotice, secretsNotice, ValueForm, valueNote } from './Secrets.tsx';
import { offeredEntries } from './settings-entries.ts';

const MODEL_OF: Record<RunKind, () => string> = {
  builder: () => t('Model of the builder'),
  assistant: () => t('Model of the assistant'),
  routine: () => t('Model for routines'),
};
const THINKING_OF: Record<RunKind, () => string> = {
  builder: () => t('Thinking level of the builder'),
  assistant: () => t('Thinking level of the assistant'),
  routine: () => t('Thinking level for routines'),
};

const LABELS: Record<AskedSetting, () => string> = {
  language: () => entryName('language'),
  timezone: () => entryName('timezone'),
  'model.builder': MODEL_OF.builder,
  'model.assistant': MODEL_OF.assistant,
  'model.routine': MODEL_OF.routine,
  'thinking.builder': THINKING_OF.builder,
  'thinking.assistant': THINKING_OF.assistant,
  'thinking.routine': THINKING_OF.routine,
  sleep: () => t('Let your AI sleep'),
  'telegram.assistant': () => t('Telegram when the assistant wants to tell you something'),
  'telegram.asks': () => t('Telegram for questions from people you share tiles with'),
  'mail.on': () => t('Mail from your board'),
  'mail.assistant': () => t('Mail when the assistant wants to tell you something'),
  'device.assistant': () => t('A notification when the assistant wants to tell you something'),
  'device.waits': () => t('A notification when something waits for you'),
  'device.asks': () => t('A notification for questions from people you share tiles with'),
};

/** What a setting is called; its name as it came for one this build of the page does not know. */
export function askedLabel(name: AskedSetting): string {
  return LABELS[name]?.() ?? name;
}

function valueText(name: AskedSetting, value: string): string {
  if (name === 'language') return LANGUAGE_NAMES[value as Language] ?? value;
  if (name === 'timezone') return zoneLabel(value);
  if (value === 'default') return t('Default');
  if (value === 'on') return t('on');
  if (value === 'off') return t('off');
  return value;
}

/** The label with the AI it is for, where that is not the one that answers the chat now. */
function changeLabel({ name, agent }: AskedChange, active: AgentName | null): string {
  const label = askedLabel(name);
  return agent && agent !== active ? t('{setting}, {agent}', { setting: label, agent: AGENT_SERVICES[agent] }) : label;
}

/** Refusals that say it stands otherwise than the page showed: the list was just read again and says how. */
function askedError(failure: unknown): string {
  if (failure instanceof HubError && ['already_answered', 'unknown_proposal', 'not_set'].includes(failure.code)) return t('This changed meanwhile. Look at it again.');
  return errorSentence(failure);
}

/** The changes of settings that a run proposed, or what became of them. */
export function AskedSettingsCard({ run, client, state }: { run: string; client: BoardClient; state: ClientState }) {
  // Asked for anew with every card that comes: the settings may have changed since the list was read.
  useEffect(() => void client.loadAskedSettings(), [client, run]);
  const active = useKept(agents).value?.active ?? null;
  const asked = state.askedSettings?.proposals.find((one) => one.run === run);
  if (!asked) return null;
  const waiting = asked.became === null;
  const data = { 'data-testid': 'asked-settings', 'data-run': run, 'data-became': asked.became ?? 'waits' } as const;
  if (!waiting) {
    const names = joinAnd(asked.changes.map((change) => changeLabel(change, active)));
    const what = joinAnd(asked.changes.map((change) => t('{setting}: {value}', { setting: changeLabel(change, active), value: valueText(change.name, change.value) })));
    return (
      <div className="routine-proposal" data-state={asked.became === 'set' ? 'allowed' : 'declined'} {...data}>
        <p className="routine-proposal-head">
          {asked.became === 'set' ? <CheckIcon size={12} /> : <CloseIcon size={12} />}
          <span role="status">{asked.became === 'set' ? what : asked.became === 'no' ? t('Not changed: {settings}', { settings: names }) : t('There is a newer suggestion: {settings}', { settings: names })}</span>
        </p>
      </div>
    );
  }
  // What goes together with another change of the card is possible with it.
  const gone = asked.changes.some(({ name, now }) => now === null && !(name === 'mail.assistant' && asked.changes.some((other) => other.name === 'mail.on')));
  return (
    <ChangeCard
      name={t('Proposed change of your settings')}
      rows={asked.changes.map((change) => ({ key: change.name, label: changeLabel(change, active), before: change.now === null ? t('off') : valueText(change.name, change.now), after: valueText(change.name, change.value) }))}
      blocked={gone ? t('This can no longer be changed.') : null}
      onChange={() => client.setAskedSettings(asked)}
      onRefuse={() => client.refuseAskedSettings(run)}
      sentence={askedError}
      data={data}
    />
  );
}

/**
 * A key that a run asked for: a field that goes where the tile's script runs, for each place that has a
 * tile naming the key, and nothing for a key that no tile names. `newest`: no later answer asks for the
 * same key; the older ones say only that it was stored since.
 */
export function AskedKey({ name, at, newest, client, state, titleOf }: { name: string; at: string; newest: boolean; client: BoardClient; state: ClientState; titleOf: (tile: string) => string }) {
  return keyPlaces(state.board?.widgets ?? {}, name).map((place) => <KeyCard key={place.connector ?? ''} name={name} at={at} newest={newest} place={place} client={client} state={state} titleOf={titleOf} />);
}

function KeyCard({ name, at, newest, place, client, state, titleOf }: { name: string; at: string; newest: boolean; place: KeyPlace; client: BoardClient; state: ClientState; titleOf: (tile: string) => string }) {
  const noteId = useId();
  const headId = useId();
  const [done, setDone] = useState(false);
  const atConnector = place.connector !== null;
  const secrets = useSyncExternalStore(client.subscribe, () => client.getState().secrets);
  const connectors = useSyncExternalStore(client.subscribe, () => client.getState().connectors);
  useEffect(() => {
    if (atConnector) {
      void client.openConnectors();
      return () => client.dropConnectors();
    }
    void client.openSecrets();
    return () => client.dropSecrets();
  }, [client, atConnector]);
  if (atConnector ? !connectors : !secrets) return null;
  const connector = connectors?.connectors.find((one) => one.name === place.connector) ?? null;
  const stored = (atConnector ? connector?.secrets : secrets?.secrets)?.find((one) => one.name === name);
  const since = done || (stored !== undefined && Date.parse(stored.updatedAt) >= Date.parse(at));
  if (!since && !newest) return null;
  const tiles = joinAnd(place.tiles.map(titleOf));
  const code = <code className="secret-name">{name}</code>;
  const data = { 'data-testid': 'asked-key', 'data-key': name, 'data-connector': place.connector ?? undefined };
  if (since) {
    return (
      <div className="routine-proposal" data-state="allowed" {...data}>
        <p className="routine-proposal-head">
          <CheckIcon size={12} />
          <span role="status">{tx('{key} is stored.', { key: code })}</span>
        </p>
      </div>
    );
  }
  const wakes = !atConnector && secrets!.available && !secrets!.workspace.online && canReach(state.board?.workspace ?? secrets!.workspace);
  const notice = atConnector ? connectorSecretsNotice(connector, place.connector!) : secretsNotice(secrets!, wakes, state.workspaceMode === 'hub');
  const ready = notice === null || wakes;
  return (
    <div className="routine-proposal key-card" data-state="waiting" role="group" aria-labelledby={headId} {...data}>
      <p className="routine-proposal-head" id={headId}>
        <KeyIcon size={13} />
        <span>{tx('The key {key} for {tiles}', { tiles: <strong>{tiles}</strong>, key: code })}</span>
      </p>
      {ready ? (
        <>
          <ValueForm name={name} client={client} noteId={noteId} action={stored ? 'Replace' : 'Set'} connector={connector ?? undefined} onDone={() => setDone(true)} />
          <p className="field-hint" id={noteId}>
            {valueNote(place.connector ?? undefined)}
          </p>
        </>
      ) : (
        <p>{notice}</p>
      )}
    </div>
  );
}

/** The pages of the settings that a run handed over: a button for each that this session is offered. */
export function AskedPages({ pages, state }: { pages: readonly string[]; state: ClientState }) {
  const offered = pages.flatMap((page) => {
    const entry = settingsOfPath(`/settings/${page}`)?.entry;
    return entry && offeredEntries(state, entry).includes(entry) ? [entry] : [];
  });
  if (offered.length === 0) return null;
  return (
    <div className="chat-next asked-pages" data-testid="asked-pages">
      {offered.map((entry) => (
        <button key={entry} type="button" className="button button-small" data-entry={entry} onClick={() => openSettingsFrom(entry)}>
          <SettingsIcon size={12} />
          {t('Open {title}', { title: entryName(entry, state) })}
        </button>
      ))}
    </div>
  );
}
