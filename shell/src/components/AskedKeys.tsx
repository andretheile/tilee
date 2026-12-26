// A key that a run asked its person for: a field under its answer. The page draws all of it, outside any tile, and out of
// names that the hub checked; nothing an AI wrote stands in it. The key goes from the field to where the tile's script
// runs, as in the settings (Secrets.tsx): encrypted on this page, and never through the chat.

import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { keyPlaces, type KeyPlace } from '../asked-keys.ts';
import type { BoardClient, ClientState } from '../client.ts';
import { tx } from '../i18n/index.ts';
import { canReach } from '../rules/workspace.ts';
import type { ChatMessage } from '../server/index.ts';
import { joinAnd } from '../tile-names.ts';
import { CheckIcon, KeyIcon } from './icons.tsx';
import { connectorSecretsNotice, secretsNotice, ValueForm, valueNote } from './Secrets.tsx';

interface Props {
  message: ChatMessage;
  /** The conversation it stands in. */
  messages: readonly ChatMessage[];
  client: BoardClient;
  state: ClientState;
  titleOf: (tile: string) => string;
}

/** The keys that an answer asks for. The latest answer that asks for one has its field. */
export function AskedKeys({ message, messages, client, state, titleOf }: Props) {
  const { keys = [], run, at, id } = message;
  if (keys.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      {keys.map((key) => (
        <AskedKey key={key} name={key} at={at} newest={messages.findLast((other) => other.role === 'agent' && other.keys?.includes(key))?.id === id} client={client} state={state} titleOf={titleOf} />
      ))}
    </div>
  );
}

/**
 * A key that a run asked for: a field that goes where the tile's script runs, for each place that has a
 * tile naming the key, and nothing for a key that no tile names. `newest`: no later answer asks for the
 * same key; the older ones say only that it was stored since.
 */
function AskedKey({ name, at, newest, client, state, titleOf }: { name: string; at: string; newest: boolean; client: BoardClient; state: ClientState; titleOf: (tile: string) => string }) {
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
