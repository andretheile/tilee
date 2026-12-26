import { useState } from 'react';

/** What went wrong in a tile's page. It is over with the next version of the tile, and when the person has the page loaded again. */
export interface PageTrouble {
  /** Why the board stopped it. */
  stopped: string | null;
  /** The error that its script ran into. */
  threw: string | null;
  /** How often the person had it loaded again. */
  attempt: number;
  onStopped: (message: string) => void;
  onThrew: (message: string) => void;
  again: () => void;
}

export function usePageTrouble(revision: string): PageTrouble {
  const [stopped, setStopped] = useState<{ revision: string; message: string } | null>(null);
  const [threw, setThrew] = useState<{ revision: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  return {
    stopped: stopped?.revision === revision ? stopped.message : null,
    threw: threw?.revision === revision ? threw.message : null,
    attempt,
    onStopped: (message) => setStopped({ revision, message }),
    onThrew: (message) => setThrew({ revision, message }),
    again: () => {
      setStopped(null);
      setAttempt((n) => n + 1);
    },
  };
}
