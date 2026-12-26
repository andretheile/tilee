// The keys that a run asked its person for, under its message in the chat: a field that goes where the tile's script runs,
// for each place that has a tile naming the key, and nothing for a key that no tile names. The page draws it, outside any
// tile, and out of names that the hub checked. Nothing an agent or a tile wrote stands in it. The value goes from the field
// to its place as in the settings: encrypted on this page, and never through the chat.

import { useId, useState } from 'react';
import { CheckIcon, KeyIcon } from '../components/icons.tsx';
import { session } from '../entry/index.ts';
import { tx } from '../i18n/index.ts';
import { canReach } from '../rules/workspace.ts';
import { useLoaded, type ChatMessage } from '../server/index.ts';
import { joinAnd, useBoard } from '../tile/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { asksLast, keyPlaces, type AskedAt } from './asked-keys.ts';
import { connectors, connectorSecretsNotice } from './connectors.ts';
import { useKeyPlace } from './key-place.ts';
import { ValueForm } from './KeyRows.tsx';
import { secrets, secretsNotice } from './secrets.ts';

/** `messages`: the conversation. Only the last one that asks for a key has its field; the older ones say that it was stored since. */
export function AskedKeys({ message, messages, titleOf }: { message: ChatMessage; messages: readonly ChatMessage[]; titleOf: (tile: string) => string }) {
  const widgets = useBoard()?.widgets ?? {};
  if (message.role !== 'agent' || !message.keys || message.keys.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={message.run}>
      {message.keys.flatMap((key) =>
        keyPlaces(widgets, key).map((at) => (
          <KeyCard key={`${key} ${at.connector ?? ''}`} name={key} asked={message.at} last={asksLast(messages, message, key)} connector={at.connector} tiles={joinAnd(at.tiles.map(titleOf))} />
        )),
      )}
    </div>
  );
}

interface CardProps extends Pick<AskedAt, 'connector'> {
  name: string;
  /** When it was asked for. */
  asked: string;
  last: boolean;
  tiles: string;
}

/** What is known of the place of a key: the keys stored there, and why none can be now. Null while it is not known. */
function useStored(at: string | null) {
  const { onHub } = session.use();
  const workspace = useWorkspace();
  const own = useLoaded(secrets, at === null).value;
  const theirs = useLoaded(connectors, at !== null).value;
  if (at !== null) {
    if (!theirs) return null;
    const connector = theirs.connectors.find(({ name }) => name === at) ?? null;
    return { connector, keys: connector?.secrets ?? [], notice: connectorSecretsNotice(connector, at) };
  }
  if (!own) return null;
  // A sleeping workspace is woken for a key, which waits for it meanwhile.
  const wakes = own.available && !own.workspace.online && canReach(workspace ?? own.workspace);
  return { connector: null, keys: own.secrets, notice: wakes ? null : secretsNotice(own, wakes, onHub) };
}

function KeyCard({ name, asked, last, connector: at, tiles }: CardProps) {
  const ids = { head: useId(), note: useId() };
  const [done, setDone] = useState(false);
  const place = useStored(at);
  const keyPlace = useKeyPlace(place?.connector ?? null);
  if (!place) return null;
  const stored = place.keys.find((key) => key.name === name);
  const since = done || (stored !== undefined && Date.parse(stored.updatedAt) >= Date.parse(asked));
  if (!since && !last) return null;
  const key = <code className="secret-name">{name}</code>;
  const data = { 'data-testid': 'asked-key', 'data-key': name, 'data-connector': at ?? undefined };
  if (since) {
    return (
      <div className="routine-proposal" data-state="allowed" {...data}>
        <p className="routine-proposal-head">
          <CheckIcon size={12} />
          <span role="status">{tx('{key} is stored.', { key })}</span>
        </p>
      </div>
    );
  }
  return (
    <div className="routine-proposal key-card" data-state="waiting" role="group" aria-labelledby={ids.head} {...data}>
      <p className="routine-proposal-head" id={ids.head}>
        <KeyIcon size={13} />
        <span>{tx('The key {key} for {tiles}', { tiles: <strong>{tiles}</strong>, key })}</span>
      </p>
      {place.notice === null ? (
        <>
          <ValueForm name={name} place={keyPlace} noteId={ids.note} action={stored ? 'Replace' : 'Set'} onDone={() => setDone(true)} />
          <p className="field-hint" id={ids.note}>
            {keyPlace.note()}
          </p>
        </>
      ) : (
        <p>{place.notice}</p>
      )}
    </div>
  );
}
