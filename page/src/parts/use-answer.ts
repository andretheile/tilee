import { useCallback, useEffect, useState, type DependencyList } from 'react';

export interface Answered<T> {
  /** The last answer; null until there is one. It stays while a newer one is on its way, and when that fails. */
  value: T | null;
  /** Why the last try brought none, for errorSentence; null when it did. */
  error: unknown;
  /** Asks once more. */
  again: () => void;
}

/**
 * What `load` answers, for as long as the component is there: asked for at first, whenever one of `on` changes, and by
 * `again`. An answer that comes after the next question counts for nothing. Without `load` nothing is asked.
 */
export function useAnswer<T>(load: (() => Promise<T>) | null, on: DependencyList): Answered<T> {
  const [seen, setSeen] = useState<{ value: T | null; error: unknown }>({ value: null, error: null });
  const [asked, setAsked] = useState(0);
  const again = useCallback(() => setAsked((n) => n + 1), []);
  useEffect(() => {
    if (!load) return;
    let current = true;
    load().then(
      (value) => {
        if (current) setSeen({ value, error: null });
      },
      (error: unknown) => {
        if (current) setSeen((before) => ({ value: before.value, error }));
      },
    );
    return () => {
      current = false;
    };
  }, [...on, load === null, asked]);
  return { ...seen, again };
}
