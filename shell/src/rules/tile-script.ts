// A script that a person puts on their board themselves, without an AI: they write what it does and how
// often it runs, and its tile shows what it printed. This is what the form offers and how much it takes;
// how the script lies in the tile's folder is the runner's matter (crates/rules/src/own_script.rs).

export const SCRIPT_LANGUAGES = ['python', 'javascript', 'shell'] as const;
export type ScriptLanguage = (typeof SCRIPT_LANGUAGES)[number];

/** How often a script may run. */
export const SCRIPT_TIMES = ['5m', '15m', '1h', '6h', '1d', '7d'] as const;

export const SCRIPT_TITLE_MAX = 60;
/** At most this many characters of a script. */
export const SCRIPT_CODE_MAX = 64 * 1024;

export interface TileScript {
  title: string;
  language: ScriptLanguage;
  code: string;
  /** One of SCRIPT_TIMES, or what the tile's widget.json says where somebody else wrote it. */
  every: string;
  /** It also runs while nobody looks at the board, waking a sleeping workspace for it. */
  whileAsleep: boolean;
  /** The names of the secrets it gets. */
  secrets: string[];
}

/** What the page shows of a tile's script to change it: the script, and the hash of the files it is from (crates/rules/src/taken.rs). */
export interface ShownScript {
  script: TileScript;
  base: string;
}
