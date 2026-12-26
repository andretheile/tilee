// What the workspace keeps in its database and beside it: the tables, the ones the assistant may write, and the originals
// that scripts and jobs keep. Each is asked for by the part of the settings that shows it.

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { ask, kept, type Answer, type AssistantGrant, type AssistantGrants, type Database } from '../server/index.ts';
import { stamp } from './stamp.ts';

/** How much of its limits the account's data takes, with the workspace's files and database. */
export const storage = kept('GET /api/me/storage');

/** Another number whenever the assistant's tables or the kept originals may be others: they are asked for again. */
export const useTablesAndKeptStamp = stamp('assistant-grants', 'kept');

/** What is in the workspace's database, asked of the runner; the hub says why when it cannot. */
export const loadDatabase = (): Promise<Database> => ask('GET /api/db');

/** The tables the assistant may write, the questions, and what the workspace confirmed. */
export const loadGrants = (): Promise<AssistantGrants> => ask('GET /api/db/assistant-grants');

/** The person's yes, to exactly what the question showed: its rights and the table's identity. */
export async function allowAssistant({ table, wants, wantsOid, wantsDigest }: AssistantGrant): Promise<void> {
  await ask('POST /api/db/assistant-grants/{table}/approve', { table, body: { privileges: wants!, oid: wantsOid!, digest: wantsDigest! } });
}

export async function declineAssistant(table: string): Promise<void> {
  await ask('POST /api/db/assistant-grants/{table}/decline', { table });
}

export async function takeBackFromAssistant(table: string): Promise<void> {
  await ask('DELETE /api/db/assistant-grants/{table}', { table });
}

/** The kept originals, a page of them. */
export type KeptPage = Answer<'GET /api/kept'>;

/** How many of them a page has. */
export const KEPT_PAGE = 50;

/** A page of the kept originals, whether or not the workspace has a database. */
export const loadKept = (offset: number): Promise<KeptPage> => ask('GET /api/kept', { query: { offset: String(offset), limit: String(KEPT_PAGE) } });

/** Removes these for good; resolves to how many of them could not be. */
export const removeKept = async (refs: string[]): Promise<number> => (await ask('POST /api/kept/remove', { body: { refs } })).failed.length;

/** Has the checksums of all of them computed again. */
export async function verifyKept(): Promise<void> {
  await ask('POST /api/kept/verify', { body: {} });
}

/** Why none of it could be asked for, or done. */
export const databaseError = (error: unknown): string =>
  error instanceof HubError && error.code === 'too_many_requests' ? t('Asked often just now. Try again in a minute.') : errorSentence(error);

/** What a part of the settings asks for by itself: at first, whenever `when` is another one, and by `again`. Only the answer to what it asked last counts. */
export function useLookedUp<T>(look: () => Promise<T>, when: string): { value: T | null; error: string | null; busy: boolean; again: () => void } {
  const [value, setValue] = useState<T | null>(null);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const [busy, setBusy] = useState(true);
  const last = useRef(0);
  const asks = useRef(look);
  asks.current = look;
  const again = useCallback(() => {
    const mine = ++last.current;
    const counts = (answer: () => void) => {
      if (mine !== last.current) return;
      answer();
      setBusy(false);
    };
    setBusy(true);
    setFailed(null);
    asks.current().then(
      (now) => counts(() => setValue(() => now)),
      (error) => counts(() => setFailed({ error })),
    );
  }, []);
  useEffect(again, [again, when]);
  return { value, error: failed && databaseError(failed.error), busy, again };
}
