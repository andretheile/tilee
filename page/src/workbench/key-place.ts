import type { Connector } from '../server/index.ts';
import { connectorSecretErrorText, connectorValueNote, deleteConnectorSecret, setConnectorSecret } from './connectors.ts';
import { deleteSecret, secretErrorText, setSecret, valueNote } from './secrets.ts';

/** Where keys are kept: where the person's AI runs, or at one of their connectors, sealed for the key of that place. */
export interface KeyPlace {
  /** The connector's name; null where the AI runs. */
  connector: string | null;
  set: (name: string, value: string) => Promise<void>;
  remove: (name: string) => Promise<void>;
  setError: (error: unknown) => string;
  removeError: (error: unknown) => string;
  /** The sentence that a value field carries. */
  note: () => string;
}

/** The place of this connector's keys; without one, that of the keys where the AI runs. */
export function useKeyPlace(connector: Connector | null): KeyPlace {
  if (!connector) {
    return {
      connector: null,
      set: setSecret,
      remove: deleteSecret,
      setError: (error) => secretErrorText(error),
      removeError: (error) => secretErrorText(error, true),
      note: valueNote,
    };
  }
  const { id, name: at } = connector;
  return {
    connector: at,
    set: (name, value) => setConnectorSecret(id, name, value),
    remove: (name) => deleteConnectorSecret(id, name),
    setError: (error) => connectorSecretErrorText(error, at),
    removeError: (error) => connectorSecretErrorText(error, at, true),
    note: () => connectorValueNote(at),
  };
}
