//! `[assistant]` of a contract: the package's commands that the person's assistant may run.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{shown, strings};
use crate::json;
use crate::projects::is_word;
use crate::text::{code_points, is_hidden, trim};

/// The commands that a package offers the assistant, and what their exit codes mean. A list says what a command is
/// called and takes; that it can do no harm, only the containment it runs in makes sure.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "Value")]
pub struct Commands {
    /// The main package's own programs.
    pub scripts: Vec<String>,
    #[serde(rename = "commands")]
    pub all: Vec<Command>,
    /// Each with its name, such as `not_found`.
    pub exit_codes: BTreeMap<String, u8>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Command {
    /// What the assistant calls it: at most 32 of `a-z`, `0-9` and `-`, the first a letter.
    pub name: String,
    /// The program and its fixed arguments. The assistant's own follow them.
    pub argv: Vec<String>,
    /// What it does, in the package's words.
    pub summary: String,
    /// Whether it changes something; else it only reads.
    pub writes: bool,
    /// The tables that it changes. None of one that writes: the package does not say.
    pub tables: Vec<String>,
    /// How long it may run, in seconds.
    #[serde(rename = "timeout_s")]
    pub timeout: u8,
}

/// What the rest of a contract says that its commands are held against.
#[derive(Debug, Default)]
pub(super) struct Rest {
    /// The main package's own programs.
    pub scripts: Vec<String>,
    /// The tables of `[database]`.
    pub tables: Vec<String>,
    /// The commands that need the network or secrets or change the schema, each with its place in the contract.
    pub forbidden: Vec<(String, Vec<String>)>,
}

const COMMANDS_MAX: usize = 24;
const SCRIPTS_MAX: usize = 20;
const WORDS_MAX: usize = 6;
const SUMMARY_MAX: usize = 120;
const TABLES_MAX: usize = 16;
const TIMEOUT_MAX: i64 = 60;
const TIMEOUT: u8 = 30;
const EXIT_CODES_MAX: usize = 16;
const FIELDS: [&str; 6] = ["name", "argv", "summary", "writes", "tables", "timeout_s"];

/// Interpreters, shells, and programs of the image's or the environment's, which are no command of a package.
const INTERPRETERS: [&str; 51] = [
    "python",
    "pip",
    "pipx",
    "uv",
    "uvx",
    "ipython",
    "jupyter",
    "node",
    "nodejs",
    "npm",
    "npx",
    "yarn",
    "pnpm",
    "corepack",
    "deno",
    "bun",
    "perl",
    "ruby",
    "irb",
    "php",
    "lua",
    "luajit",
    "tclsh",
    "wish",
    "r",
    "rscript",
    "julia",
    "osascript",
    "awk",
    "gawk",
    "mawk",
    "sed",
    "xargs",
    "busybox",
    "git",
    "board",
    "sh",
    "bash",
    "dash",
    "zsh",
    "ksh",
    "csh",
    "tcsh",
    "fish",
    "env",
    "sudo",
    "su",
    "exec",
    "eval",
    "activate",
    "deactivate",
];
/// Arguments that say that a program runs what it is given.
const RUNS_TEXT: [&str; 13] = ["sql", "psql", "eval", "exec", "execute", "shell", "repl", "console", "run-sql", "run-script", "python", "sh", "bash"];

impl Commands {
    /// The most bytes of the commands as JSON.
    const MAX_BYTES: usize = 32 * 1024;

    pub fn get(&self, name: &str) -> Option<&Command> {
        self.all.iter().find(|command| command.name == name)
    }

    pub(super) fn read(section: &Value, exit_codes: Option<&Value>, mut rest: Rest) -> Result<Self, String> {
        let Value::Object(section) = section else { return Err("[assistant] must be a table".to_owned()) };
        if rest.scripts.len() > SCRIPTS_MAX || !rest.scripts.iter().all(|script| is_script(script)) {
            return Err(format!("the package's console scripts must be a list of at most {SCRIPTS_MAX} names"));
        }
        once_each(&mut rest.scripts);
        let list = match section.get("commands") {
            None | Some(Value::Null) => &[],
            Some(Value::Array(list)) => list.as_slice(),
            Some(_) => return Err("[assistant].commands must be a list of tables, [[assistant.commands]] name = \"…\" …".to_owned()),
        };
        if list.len() > COMMANDS_MAX {
            return Err(format!("[assistant].commands has {} entries; at most {COMMANDS_MAX}", list.len()));
        }
        let mut commands: Vec<Command> = Vec::with_capacity(list.len());
        for (i, entry) in list.iter().enumerate() {
            let at = format!("[assistant].commands[{i}]");
            let command = Command::read(entry, &at, &rest)?;
            if commands.iter().any(|other| other.name == command.name) {
                return Err(format!("{at}: the name {} is there a second time", command.name));
            }
            if let Some(other) = commands.iter().find(|other| begin_alike(&other.argv, &command.argv)) {
                let shorter = if other.argv.len() < command.argv.len() { other } else { &command };
                return Err(format!(
                    "{at} ({}): its argv and that of {} begin alike ({}), so the free arguments of the one would reach the other: list leaf commands",
                    command.name,
                    other.name,
                    shorter.argv.join(" ")
                ));
            }
            commands.push(command);
        }
        let read = Self { scripts: rest.scripts, all: commands, exit_codes: read_exit_codes(exit_codes)? };
        let bytes = json::stringify(&serde_json::to_value(&read).unwrap_or_default()).len();
        if bytes > Self::MAX_BYTES {
            return Err(format!("[assistant] is {} KB as offered, more than the {} KB the list may take", bytes.div_ceil(1024), Self::MAX_BYTES / 1024));
        }
        Ok(read)
    }
}

/// Reads what a runner sent or what is stored. What the contract itself forbids, or which tables it has, is not in it.
impl TryFrom<Value> for Commands {
    type Error = String;

    fn try_from(mut offered: Value) -> Result<Self, String> {
        let mut tables = Vec::new();
        for command in offered.get_mut("commands").and_then(Value::as_array_mut).into_iter().flatten().filter_map(Value::as_object_mut) {
            // What is stored may have a hash with each, which nobody reads.
            command.remove("digest");
            tables.extend(command.get("tables").map(strings).unwrap_or_default());
        }
        let scripts = offered.get("scripts").map(strings).unwrap_or_default();
        Self::read(&offered, offered.get("exit_codes"), Rest { scripts, tables, forbidden: Vec::new() })
    }
}

impl Command {
    fn read(entry: &Value, at: &str, rest: &Rest) -> Result<Self, String> {
        let Value::Object(entry) = entry else { return Err(format!("{at}: must be a table, name = \"…\", argv = […], summary = \"…\"")) };
        let is_name = |name: &&str| is_word(name, 32, b"-") && name.bytes().all(|b| !b.is_ascii_uppercase()) && name.starts_with(|c: char| c.is_ascii_lowercase());
        let Some(name) = entry.get("name").and_then(Value::as_str).filter(is_name) else {
            return Err(format!("{at}: \"name\" must be 1 to 32 of a-z, 0-9 and -, starting with a letter (\"{}\")", shown(entry.get("name"))));
        };
        Self::read_named(name, entry, rest).map_err(|why| format!("{at} ({name}): {why}"))
    }

    fn read_named(name: &str, entry: &Map<String, Value>, rest: &Rest) -> Result<Self, String> {
        if let Some((extra, _)) = json::entries(entry).find(|(field, _)| !FIELDS.contains(&field.as_str())) {
            let extra = shown(Some(&extra.as_str().into()));
            return Err(format!("has \"{extra}\", which a command does not have (it takes {})", FIELDS.join(", ")));
        }
        let argv = read_argv(entry.get("argv"), rest)?;
        let summary = entry.get("summary").and_then(Value::as_str).filter(|summary| !trim(summary).is_empty());
        let summary = summary.ok_or("\"summary\" must say in a short sentence what it does")?;
        if summary.contains(is_hidden) {
            return Err("\"summary\" must be plain text on one line, without control or direction characters".to_owned());
        }
        let summary = trim(summary).to_owned();
        if code_points(&summary) > SUMMARY_MAX {
            return Err(format!("\"summary\" must be at most {SUMMARY_MAX} characters"));
        }
        let writes = entry.get("writes").map_or(Some(false), Value::as_bool).ok_or("\"writes\" must be true or false")?;
        let tables = match entry.get("tables") {
            None => Vec::new(),
            Some(tables) => read_tables(tables, writes, rest)?,
        };
        let timeout = match entry.get("timeout_s") {
            None => TIMEOUT,
            Some(seconds) => json::whole(seconds)
                .filter(|seconds| (1..=TIMEOUT_MAX).contains(seconds))
                .and_then(|seconds| u8::try_from(seconds).ok())
                .ok_or_else(|| format!("\"timeout_s\" must be a whole number of seconds from 1 to {TIMEOUT_MAX}"))?,
        };
        Ok(Self { name: name.to_owned(), argv, summary, writes, tables, timeout })
    }
}

fn read_argv(argv: Option<&Value>, rest: &Rest) -> Result<Vec<String>, String> {
    let words = argv.and_then(Value::as_array).map(Vec::as_slice).filter(|words| words.len() <= WORDS_MAX);
    let Some((first, others)) = words.and_then(<[Value]>::split_first) else {
        return Err(format!("\"argv\" must be 1 to {WORDS_MAX} words, the package's command and its fixed arguments, such as [\"coach\", \"plan\", \"add\"]"));
    };
    let Some(script) = first.as_str().filter(|script| is_script(script)) else {
        return Err(format!("\"argv\" starts with \"{}\", which is not a command's name", shown(Some(first))));
    };
    if is_interpreter(script) {
        return Err(format!(
            "\"argv\" starts with {script}, an interpreter, a shell or a program of the workspace's: a command on the list is one of the package's own console scripts"
        ));
    }
    if !rest.scripts.iter().any(|own| own == script) {
        let own = if rest.scripts.is_empty() { "it has none".to_owned() } else { rest.scripts.join(", ") };
        return Err(format!("\"argv\" starts with {script}, which is none of the package's own console scripts ({own})"));
    }
    let mut argv = vec![script.to_owned()];
    for (i, word) in others.iter().enumerate() {
        let i = i + 1;
        let bare = |word: &str| word.strip_prefix("--").unwrap_or(word).to_owned();
        let Some(word) = word.as_str().filter(|word| is_word(&bare(word), 40, b"._-") && !bare(word).starts_with(['.', '_', '-'])) else {
            return Err(format!(
                "\"argv\"[{i}] is \"{}\"; a fixed argument is a word or an --option of letters, digits, \".\", \"_\" and \"-\", at most 40, never a placeholder or a path",
                shown(Some(word))
            ));
        };
        if RUNS_TEXT.contains(&bare(word).to_ascii_lowercase().as_str()) {
            return Err(format!("\"argv\"[{i}] is {word}: a command on the list never runs a text, a query or a file it is given"));
        }
        argv.push(word.to_owned());
    }
    for (place, command) in &rest.forbidden {
        // Its words before the first option or placeholder are what it is.
        let fixed: Vec<_> = command.iter().take_while(|word| !word.starts_with('-') && !word.contains('{')).cloned().collect();
        if !fixed.is_empty() && begin_alike(&argv, &fixed) {
            return Err(format!(
                "\"argv\" is, begins or is the beginning of {place} ({}), which needs the network or secrets or changes the schema: such a command is never on the list",
                fixed.join(" ")
            ));
        }
    }
    Ok(argv)
}

fn read_tables(tables: &Value, writes: bool, rest: &Rest) -> Result<Vec<String>, String> {
    let is_table =
        |name: &str| (1..=63).contains(&name.len()) && !name.starts_with(|c: char| c.is_ascii_digit()) && name.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'));
    let names = tables.as_array().filter(|tables| tables.len() <= TABLES_MAX && tables.iter().all(|table| table.as_str().is_some_and(is_table)));
    if names.is_none() {
        return Err(format!("\"tables\" must be a list of at most {TABLES_MAX} table names"));
    }
    let mut names = strings(tables);
    once_each(&mut names);
    if !names.is_empty() && !writes {
        return Err("\"tables\" names what a command changes; one with writes = false changes nothing".to_owned());
    }
    match names.iter().find(|name| !rest.tables.contains(name)) {
        Some(unknown) => Err(format!("\"tables\" names {unknown}, which is not in [database].tables of the contract")),
        None => Ok(names),
    }
}

fn read_exit_codes(codes: Option<&Value>) -> Result<BTreeMap<String, u8>, String> {
    let codes = match codes {
        None | Some(Value::Null) => return Ok(BTreeMap::new()),
        Some(Value::Object(codes)) => codes,
        Some(_) => return Err("[commands.exit_codes] must be a table, name = code".to_owned()),
    };
    if codes.len() > EXIT_CODES_MAX {
        return Err(format!("[commands.exit_codes] has {} codes; at most {EXIT_CODES_MAX}", codes.len()));
    }
    let mut read = BTreeMap::new();
    for (name, code) in codes.iter().collect::<BTreeMap<_, _>>() {
        let is_name = name.len() <= 32 && name.starts_with(|c: char| c.is_ascii_lowercase()) && name.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'));
        if !is_name {
            let name = shown(Some(&name.as_str().into()));
            return Err(format!("[commands.exit_codes] has \"{name}\", which is not a name (a-z, 0-9 and _, starting with a letter, at most 32)"));
        }
        let code = json::whole(code).and_then(|code| u8::try_from(code).ok());
        read.insert(name.clone(), code.ok_or_else(|| format!("[commands.exit_codes].{name} must be an exit code, a whole number from 0 to 255"))?);
    }
    Ok(read)
}

/// Whether one list of words is the beginning of the other.
fn begin_alike(a: &[String], b: &[String]) -> bool {
    a.iter().zip(b).all(|(a, b)| a == b)
}

fn once_each(names: &mut Vec<String>) {
    let mut seen = std::collections::HashSet::new();
    names.retain(|name| seen.insert(name.clone()));
}

fn is_script(name: &str) -> bool {
    is_word(name, 64, b"._-") && name.starts_with(|c: char| c.is_ascii_alphanumeric())
}

/// Whether a program is one of [`INTERPRETERS`], with a version or another ending or without: `python3.12` is one.
fn is_interpreter(script: &str) -> bool {
    let script = script.to_ascii_lowercase();
    let ends = |rest: &str| rest.is_empty() || rest.starts_with(|c: char| c.is_ascii_digit() || matches!(c, '.' | '_' | '-'));
    INTERPRETERS.iter().any(|name| script.strip_prefix(name).is_some_and(ends))
}
