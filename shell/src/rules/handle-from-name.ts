// A handle suggested from the name a person typed, on the two pages that make an account: the first
// name, as it can stand in an address. Only what is likely to be right is suggested; the person may
// always type another, and a suggestion never replaces what they typed.

/** Letters that are more than a base letter with a mark, as people write them without. */
const WRITTEN: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', å: 'a', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** The shortest handle an account may have. */
const SHORTEST = 3;
const LONGEST = 40;

/**
 * The handles to suggest for a name, the first one first: the first name ("ann"), then all of it
 * ("ann-example"). None for a name that has no letters a handle may have.
 */
export function handlesFromName(name: string): string[] {
  const words = name
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\u0000-\u007f]/g, (letter) => WRITTEN[letter] ?? letter)
    .normalize('NFD')
    .replace(/\p{M}|['’.]/gu, '')
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
  const whole = words.join('-').slice(0, LONGEST).replace(/-+$/, '');
  return [...new Set([(words[0] ?? '').slice(0, LONGEST), whole])].filter((handle) => handle.length >= SHORTEST);
}
