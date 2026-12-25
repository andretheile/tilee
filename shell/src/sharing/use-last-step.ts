import { useState } from 'react';
import { errorSentence } from '../error-sentence.ts';

/** The step after which its window goes: the button stays busy until then, and is free again only when it was refused (action.ts frees it always). */
export function useLastStep(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (act: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await act();
      onDone();
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return { busy, error, run };
}
