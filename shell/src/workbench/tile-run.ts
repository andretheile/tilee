// A tile whose script runs at the person's connector, at home (`"runsAt"` in its widget.json; crates/workbench/src/connectors):
// what it says for itself, and what a yes to it is about.

import { useEffect, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import type { TileRun } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import type { TileRunInfo, TileRunReason } from '../shared/index.ts';
import { tileRun, useConnectorsStamp } from './connectors.ts';

/** Why a tile cannot run at the connector, as the hub says it, in the page's language. */
export const reasonText = (reason: TileRunReason): string => saidText(reason.message, reason.messageSaid);

/** "every 15 minutes", from a refresh's `every`. */
export function everyText(every: string): string {
  const match = /^(\d+)([mhd])$/.exec(every);
  if (!match) return every;
  const n = Number(match[1]);
  if (match[2] === 'm') return t('every {n} minute|every {n} minutes', { n });
  if (match[2] === 'h') return t('every {n} hour|every {n} hours', { n });
  return t('every {n} day|every {n} days', { n });
}

/** Why the tile runs nowhere, as one plain line; null when the card or nothing is to be said. */
export function tileRunLine(runsAt: TileRunInfo): string | null {
  const name = runsAt.connector;
  switch (runsAt.state) {
    case 'no_connector':
      return t('This tile’s script runs at your connector “{name}”, which you do not have yet, so it does not run. Make it in {place}.', { name, place: settingsPlace('connectors') });
    case 'refused':
      // The hub's reason: what the widget.json declares, the limit of tiles, or a page account.
      return runsAt.reason ? t('This tile’s script does not run: {reason}', { reason: reasonText(runsAt.reason) }) : null;
    case 'no_files':
      return t('This tile’s script runs at your connector “{name}”. Its files have not arrived yet; you can allow it once they are here.', { name });
    case 'approved':
      return runsAt.online ? null : t('Your connector “{name}” is not connected, so this tile’s script does not run. The tile shows what it last had.', { name });
    default:
      return null;
  }
}

/** Whether the tile waits for the person's yes: the card shows in the place of its page. */
export const waitsForYes = ({ connectorId, state }: TileRunInfo): boolean => Boolean(connectorId) && (state === 'waits' || state === 'changed');

interface Asked {
  /** What the person says yes to; null while it is not known, or why. */
  run: TileRun | null;
  error: string | null;
  /** The address of each place at home it wants to reach: the one allowed, or what the person typed. */
  addresses: Record<string, string>;
  /** They typed one since the last yes. */
  typed: boolean;
  type: (place: string, address: string) => void;
  /** Asks again; `allowed`: what they typed is what the hub has now. */
  again: (allowed: boolean) => void;
}

const NOTHING = { addresses: {}, since: false };

/** Read from the hub each time something of the connector changes. What the person typed stays. */
export function useAsked(connector: string, tile: string): Asked {
  const stamp = useConnectorsStamp();
  const [asked, setAsked] = useState(0);
  const [run, setRun] = useState<TileRun | null>(null);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const [typed, setTyped] = useState<{ addresses: Record<string, string>; since: boolean }>(NOTHING);
  useEffect(() => {
    let live = true;
    tileRun(connector, tile).then(
      (now) => {
        if (!live) return;
        setRun(now);
        setFailed(null);
        setTyped((before) => (before.since ? before : NOTHING));
      },
      (error) => live && setFailed({ error }),
    );
    return () => {
      live = false;
    };
  }, [connector, tile, stamp, asked]);
  const places = run?.reaches.map(({ name }) => [name, typed.addresses[name] ?? run.approved?.reaches[name] ?? '']) ?? [];
  return {
    run,
    error: failed && errorSentence(failed.error),
    addresses: Object.fromEntries(places),
    typed: typed.since,
    type: (place, address) => setTyped(({ addresses }) => ({ addresses: { ...addresses, [place]: address }, since: true })),
    again: (allowed) => {
      if (allowed) setTyped(({ addresses }) => ({ addresses, since: false }));
      setAsked((n) => n + 1);
    },
  };
}
