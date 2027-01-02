// The window that asks, with a question in it that an assistant or a routine prepared (PreparedAsk.tsx).

import { useState } from 'react';
import type { PreparedAsk } from '../server/index.ts';
import { useAsks } from './asks.ts';
import { AsksDialog } from './AsksDialog.tsx';
import { AskWindow } from './AskWindow.tsx';

/** The window that asks with a prepared question in it, wherever it is opened from; its earlier questions take its place. */
export function PreparedAskWindow({ prepared, onClose }: { prepared: PreparedAsk; onClose: () => void }) {
  const [listed, setListed] = useState(false);
  const earlier = useAsks(prepared.ref).length;
  if (listed) return <AsksDialog dataKey={prepared.ref} title={prepared.title} onClose={onClose} />;
  return <AskWindow dataKey={prepared.ref} title={prepared.title} start={{ from: 'prepared', prepared }} earlier={earlier} onEarlier={() => setListed(true)} onClose={onClose} />;
}
