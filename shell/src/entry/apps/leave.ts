// Going back to the app's address that the hub answered; the page is left.

import { useEffect, useState } from 'react';
import { t } from '../../i18n/index.ts';
import { backAddress, forgetAuthorization } from './authorization.ts';

export function useLeave(): [boolean, string | null, (back: string, host: string | null) => boolean] {
  const [leaving, setLeaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    // Back from the app with the browser's Back: the page is there again, not busy.
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(false);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);
  const leave = (back: string, host: string | null) => {
    const address = backAddress(back, host);
    if (address === null) {
      setRefused(t('This server answered with an address the page does not go to, so it stays here. Start again in the app.'));
      return false;
    }
    forgetAuthorization();
    setLeaving(true);
    window.location.assign(address);
    return true;
  };
  return [leaving, refused, leave];
}
