// Types of gallery/render.mjs for the tests in TypeScript. The module itself is plain JavaScript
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
  /** What the assistant can put into the tile from a file or a picture, one line in English. */
  takes?: string;
  tags: string[];
  refresh?: { command: string; every: string; secrets?: string[] };
  /** A connect script, `./connect.<ext>`. */
  connect?: { command: string; secrets?: string[] };
  /** The set-up steps; their titles are in each language's `steps`. */
  setup?: { id: string; does: string }[];
  /** Made to know the people it is shared with. */
  people?: true;
  en: StarterText;
  de: StarterText;
}

export interface StarterText {
  title: string;
  description: string;
  /** The connect button's title, with a connect script. */
  connect?: string;
  /** Each set-up step's title, by its id. */
  steps?: Record<string, string>;
}

export interface Starter {
  name: string;
  dir: string;
  manifest: StarterManifest;
  strings: Record<Language, Record<string, string>>;
  html: string;
  examples: Record<Language, unknown>;
  /** The refresh's script, then the connect's. */
  scripts: { file: string; text: string }[];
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
export declare function starterPage(name: string, options?: StarterOption): string;
export declare function renderStarter(name: string, lang: Language, options?: StarterOption): string;
export declare function starterWidgetJson(name: string, options?: StarterOption & { appName?: string }): Record<string, unknown>;
/** One place of a page that holds both languages that could not be filled, as the hub tells it. */
export interface PageProblem {
  code: string;
  line: number;
  message: string;
}
export declare function renderTolerant(html: string, lang: Language): { html: string; problems: PageProblem[] };
export declare function starterExample(name: string, lang: Language, options?: StarterOption & DayOption): unknown;
export declare function takeStarter(name: string, options?: StarterOption & { appName?: string }): { files: { path: string; content: string; executable: boolean }[] };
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
