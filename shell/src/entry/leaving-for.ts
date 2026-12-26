// Going to another service and back. The page never talks to the other service: it asks the hub for the service's address
// and goes there (the page's CSP allows no request and no form to another site); the service sends the browser back to
// the hub, which sends it on to one of the page's fixed places.

import { useEffect, useState } from 'react';

/** Goes to the other service's address; the page is left. */
export function leaveFor(url: string): void {
  window.location.assign(url);
}

/**
 * A button's busy state that ends when the browser shows the page again from its cache (the person
 * came back from the other service with the browser's Back).
 */
export function useLeaving(): [string | null, (value: string | null) => void] {
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(null);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);
  return [leaving, setLeaving];
}
