// Small helpers for showing people: the account menu, list members and the owners of shared widgets.

/** One or two letters for an avatar. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? (words[0]?.[0] ?? '') + (words.at(-1)?.[0] ?? '') : name.trim().slice(0, 2);
  return letters.toUpperCase() || '?';
}
