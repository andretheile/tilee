// A tile's own reader of a file: `intake` in its widget.json, a script in the tile's folder that turns one
// kind of file into the tile's new contents, without AI.
//
//   "intake": { "command": "./intake.py", "files": ["xls", "xlsx"] }
//
// The script gets one JSON object on its standard input,
//   { "file": "<the file's path>", "name": "<its name>", "data": <the tile's contents now, or null> }
// and prints one on its standard output: the whole new contents and what it was not sure of,
//   { "data": …, "unsure": ["FB", "K2"] }
// or one sentence saying why this is no file it knows:
//   { "refuse": "This is no duty roster: there is no line with the days of a month." }
//
// What it prints comes from a stranger's file. Nothing of it is written into the tile: the hub compares
// it with the tile's contents and proposes it, and only the person's press takes it over. The runner reads
// widget.json and the answer (crates/rules/src/intake.rs); the page knows from this file which files a
// reader takes.

/** Whether a file of this name is of a kind the reader knows. */
export function intakeTakes(intake: { files: readonly string[] }, name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && intake.files.includes(name.slice(dot + 1).toLowerCase());
}
