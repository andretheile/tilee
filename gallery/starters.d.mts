export type Language = 'en' | 'de';

export interface Starter {
  /** What a take writes: `index.html` in both languages, `widget.json` and the scripts. */
  files: { path: string; content: string }[];
  /** Its page in one language. */
  pages: Record<Language, string>;
  /** The data that its preview shows. */
  examples: Record<Language, unknown>;
}

export declare function tileeGallery(words: string[], input?: string): string;
export declare function starters(when?: { at?: Date; zone?: string }): Record<string, Starter>;
