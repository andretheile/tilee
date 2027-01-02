// A text sentence by sentence, for what shows only its first one and for the voice.

/** The sentences of a text, in the way of a language. Firefox before 125 cannot tell them apart by itself: there a full stop and a space end one. */
export function sentencesOf(text: string, language?: string): string[] {
  const all = typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter(language, { granularity: 'sentence' }).segment(text), ({ segment }) => segment) : text.split(/(?<=[.!?…])\s+/);
  return all.map((sentence) => sentence.trim()).filter(Boolean);
}
