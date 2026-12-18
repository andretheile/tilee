// The tile a visitor chose in the gallery before they had an account ("Sign up to take it"): kept in
// this browser's session only, never sent to the hub, and taken once the person's own gallery has
// shown them that card. Nothing is taken for them: the take keeps its own steps.

const KEY = 'tilee.visitor-tile';

/** Keeps the id of the card the visitor chose. */
export function keepChosenTile(id: string): void {
  try {
    window.sessionStorage.setItem(KEY, id);
  } catch {
    // No storage: the gallery shows no card marked after the sign-up.
  }
}

/** The id of the card the visitor chose in this browser's session, or null. */
export function chosenTile(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** The card was shown: nothing is kept any more. */
export function forgetChosenTile(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // No storage: nothing was kept.
  }
}
