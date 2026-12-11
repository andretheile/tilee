// Types of gallery/render.mjs for the hub's TypeScript. The module itself is plain JavaScript
// without dependencies.

export type Language = 'en' | 'de';

export declare const LANGUAGES: readonly Language[];
export declare const GALLERY_DIR: string;
export declare const STARTERS_DIR: string;
export declare const IDEAS_FILE: string;
export declare const DEFAULT_APP_NAME: string;

export declare class GalleryError extends Error {
  readonly code: string;
  readonly file?: string;
}

export interface StarterManifest {
  version: number;
  size: { w: number; h: number };
  dataVersion: number;
  tags: string[];
  refresh?: { command: string; every: string };
  /** Made to know the people it is shared with. */
  people?: true;
  en: { title: string; description: string };
  de: { title: string; description: string };
}

export interface Starter {
  name: string;
  dir: string;
  manifest: StarterManifest;
  strings: Record<Language, Record<string, string>>;
  html: string;
  examples: Record<Language, unknown>;
  script: { file: string; text: string } | null;
}

export interface DirOption {
  dir?: string;
}
export interface StarterOption extends DirOption {
  starter?: Starter;
}
export interface DayOption {
  today?: string;
  now?: Date;
  timeZone?: string;
}

export declare function listStarters(options?: DirOption): string[];
export declare function loadStarter(name: string, options?: DirOption): Starter;
export declare function renderStarter(name: string, lang: Language, options?: StarterOption): string;
export declare function starterWidgetJson(name: string, lang: Language, options?: StarterOption & { appName?: string }): Record<string, unknown>;
export declare function starterExample(name: string, lang: Language, options?: StarterOption & DayOption): unknown;
export declare function takeStarter(
  name: string,
  lang: Language,
  options?: StarterOption & DayOption & { appName?: string },
): { files: { path: string; content: string; executable: boolean }[]; data: unknown };
export declare function loadIdeas(options?: { file?: string }): { id: string; en: IdeaText; de: IdeaText }[];
export declare function loadIdeas(options: { file?: string; lang: Language }): ({ id: string } & IdeaText)[];
export declare function checkAll(options?: { dir?: string; ideasFile?: string }): { starters: string[]; faults: string[] };
export declare function resolveDates(value: unknown, options?: DayOption): unknown;

export interface IdeaText {
  title: string;
  text: string;
  ask: string;
  needs: string | null;
}
