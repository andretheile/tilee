// Text as a search on the page compares it, for the lists that are searched in the page itself (the
// settings, the help). The gallery's and the page's other searches have rules of their own.

/** Letters without their marks and hyphens, in lower case: "Schlüssel" is found by "schlussel" too, "e-mail" by "email". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[\p{M}\u2010-]/gu, '').toLowerCase().replaceAll('ß', 'ss');
}

/** The typed words. */
export function searchWords(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}
