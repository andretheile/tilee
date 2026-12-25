//! What an agent does by a tool that it uses, also in a few words for its person. The agents name their tools and what they
//! give them differently; all these names are here.

use std::path::Path;

use serde_json::Value;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::text::line;

use crate::said::say;

/// The page has room for so much of what an agent named.
const NAMED: usize = 100;

const FILE: [&str; 8] = ["file_path", "path", "Path", "notebook_path", "filePath", "file", "target_file", "TargetFile"];
const COMMAND: [&str; 3] = ["command", "cmd", "CommandLine"];
const WANTED: [&str; 3] = ["pattern", "query", "glob"];

/// What a tool is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Does {
    Edit,
    Read,
    Command,
    Search,
    WebSearch,
    /// It opens a page.
    Page,
    Helper,
    Plan,
    Other,
}

impl Does {
    pub fn by(tool: &str) -> Self {
        match tool.to_ascii_lowercase().as_str() {
            "edit" | "multiedit" | "write" | "notebookedit" | "str_replace" | "search_replace" | "apply_patch" | "edit_file" | "write_file" => Self::Edit,
            "read" | "read_file" | "view" => Self::Read,
            "bash" | "shell" | "run_command" | "run_terminal_command" | "terminal" | "exec" => Self::Command,
            "grep" | "glob" | "search" | "ls" | "list_dir" | "find" => Self::Search,
            "websearch" | "web_search" | "search_web" => Self::WebSearch,
            "webfetch" | "web_fetch" | "fetch" | "read_url_content" => Self::Page,
            "task" | "agent" => Self::Helper,
            "todowrite" | "todo_write" => Self::Plan,
            _ => Self::Other,
        }
    }
}

/// The command that a tool is given.
pub fn command(input: &Value) -> Option<&str> {
    COMMAND.iter().find_map(|name| input[name].as_str())
}

/// What the use of a tool is, with what it was given.
pub fn of(tool: &str, input: &Value, folder: &Path) -> Sentence {
    let given = |names: &[&str]| names.iter().filter_map(|name| input[name].as_str()).find(|value| !value.is_empty()).map(|value| line(value, NAMED));
    let file = || names_file(input).map(|file| line(&shown(file, folder), NAMED));
    if let Some((server, tool)) = tool.strip_prefix("mcp__").map(|name| name.split_once("__").unwrap_or((name, "tool"))) {
        // The connectors of a person's own account at Anthropic have names such as `claude_ai_Google_Calendar`.
        let server = server.strip_prefix("claude_ai_").map_or_else(|| server.to_owned(), |name| name.replace('_', " "));
        let server = if server.is_empty() { "mcp" } else { &server };
        return say!("activity.using_connector", connector = line(server, NAMED), tool = line(tool, NAMED));
    }
    match Does::by(tool) {
        Does::Edit => match file() {
            Some(file) => say!("activity.editing", file = file),
            None => say!("activity.editing_files"),
        },
        Does::Read => match file() {
            Some(file) => say!("activity.reading", what = file),
            None => say!("activity.reading_files"),
        },
        Does::Command if let Some(tile) = command(input).and_then(looks_at) => say!("activity.looking", tile = &*tile),
        Does::Command => match given(&COMMAND) {
            Some(command) => say!("activity.running", command = command),
            None => say!("activity.running_command"),
        },
        Does::Search => match given(&WANTED).or_else(file) {
            Some(what) => say!("activity.searching", what = what),
            None => say!("activity.searching_workspace"),
        },
        Does::WebSearch => match given(&["query"]) {
            Some(query) => say!("activity.searching_web_for", query = query),
            None => say!("activity.searching_web"),
        },
        Does::Page => match given(&["url", "Url"]) {
            Some(address) => say!("activity.reading", what = address),
            None => say!("activity.reading_page"),
        },
        Does::Helper => match given(&["description"]) {
            Some(task) => say!("activity.delegating", task = task),
            None => say!("activity.delegating_helper"),
        },
        Does::Plan => say!("activity.plan"),
        Does::Other => say!("activity.using", tool = line(if tool.is_empty() { "a tool" } else { tool }, NAMED)),
    }
}

/// The tile that a command has drawn for the agent, wherever in it `bin/board see` stands.
fn looks_at(command: &str) -> Option<TileName> {
    let words: Vec<_> = command.split_whitespace().collect();
    words.windows(3).find_map(|words| match words {
        [board, "see", name] if board.ends_with("bin/board") => TileName::try_from(name.trim_end_matches([';', ')'])).ok(),
        _ => None,
    })
}

/// The file that a tool is used on.
pub fn names_file(input: &Value) -> Option<&str> {
    FILE.iter().filter_map(|name| input[name].as_str()).find(|file| !file.is_empty())
}

/// Several files are changed at once.
pub fn edits(files: &[&str], folder: &Path) -> Sentence {
    match files {
        [] => say!("activity.editing_files"),
        [file] => say!("activity.editing", file = line(&shown(file, folder), NAMED)),
        files => say!("activity.editing_n", n = files.len() as u64),
    }
}

/// A command without the shell that runs it: `git status` for `/bin/bash -lc 'git status'`.
pub fn without_shell(command: &str) -> &str {
    let command = command.trim();
    let inner = command.split_once(char::is_whitespace).and_then(|(shell, rest)| {
        let is_shell = matches!(shell.rsplit('/').next(), Some("sh" | "bash" | "zsh"));
        let (option, inner) = rest.trim_start().split_once(char::is_whitespace)?;
        (is_shell && matches!(option, "-c" | "-lc")).then_some(inner.trim())
    });
    let Some(inner) = inner else { return command };
    let unquoted = ['\'', '"'].iter().find_map(|&quote| inner.strip_prefix(quote)?.strip_suffix(quote));
    unquoted.unwrap_or(inner)
}

/// A file as its person knows it: by its path in the repository, or by the last two parts of its path.
fn shown(file: &str, folder: &Path) -> String {
    let path = Path::new(file);
    if let Ok(own) = path.strip_prefix(folder)
        && !own.as_os_str().is_empty()
    {
        return own.to_string_lossy().into_owned();
    }
    let parts: Vec<_> = file.split('/').filter(|part| !part.is_empty()).collect();
    if path.is_absolute() && parts.len() > 2 { format!("…/{}", parts[parts.len() - 2..].join("/")) } else { file.to_owned() }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_person_reads_what_a_tool_does() {
        let folder = Path::new("/repo");
        for (tool, input, is) in [
            ("Edit", json!({ "file_path": "/repo/widgets/weather/index.html" }), "Editing widgets/weather/index.html"),
            ("write_file", json!({ "Path": "/home/agy/.gemini/settings.json" }), "Editing …/.gemini/settings.json"),
            ("MultiEdit", json!({}), "Editing files"),
            ("Read", json!({ "file_path": "AGENTS.md" }), "Reading AGENTS.md"),
            ("Bash", json!({ "command": "git   status\n" }), "Running git status"),
            ("run_terminal_command", json!({ "command": "ls" }), "Running ls"),
            ("run_command", json!({ "CommandLine": "ls" }), "Running ls"),
            ("Bash", json!({ "command": "bin/board see weather" }), "Looking at the tile weather"),
            ("shell", json!({ "command": "cd /repo && bin/board check 2>&1 | tail -20; ./bin/board see weather --empty" }), "Looking at the tile weather"),
            ("Bash", json!({ "command": "(bin/board see weather); ls" }), "Looking at the tile weather"),
            ("Bash", json!({ "command": "grep 'bin/board see' AGENTS.md" }), "Running grep 'bin/board see' AGENTS.md"),
            ("Bash", json!({ "command": "bin/board see --help" }), "Running bin/board see --help"),
            ("Grep", json!({ "path": "widgets", "pattern": "TODO" }), "Searching for TODO"),
            ("list_dir", json!({ "target_file": "/repo/widgets" }), "Searching for widgets"),
            ("Glob", json!(null), "Searching your files"),
            ("web_search", json!({ "query": "rain" }), "Searching the web for rain"),
            ("search_web", json!({ "query": "rain" }), "Searching the web for rain"),
            ("WebFetch", json!({ "url": "https://example.org/" }), "Reading https://example.org/"),
            ("read_url_content", json!({ "Url": "https://example.org/" }), "Reading https://example.org/"),
            ("Task", json!({ "description": "Look it up" }), "Delegating: Look it up"),
            ("TodoWrite", json!({ "todos": [] }), "Updating its plan"),
            ("mcp__claude_ai_Google_Calendar__list_events", json!({}), "Using Google Calendar (list_events)"),
            ("mcp__weather", json!({}), "Using weather (tool)"),
            ("Skill", json!({}), "Using Skill"),
        ] {
            assert_eq!(of(tool, &input, folder).text, is);
        }
        let long = of("Bash", &json!({ "command": "x".repeat(500) }), folder);
        assert_eq!(long.text.chars().count(), "Running ".len() + NAMED);
        assert_eq!(long.said.unwrap().code, "activity.running");
    }

    #[test]
    fn several_files_are_counted() {
        let edits = |files: &[&str]| edits(files, Path::new("/repo")).text;
        assert_eq!([edits(&[]), edits(&["/repo/a.txt"]), edits(&["a", "b"])], ["Editing files", "Editing a.txt", "Editing 2 files"]);
    }

    #[test]
    fn a_command_is_shown_without_its_shell() {
        for (command, is) in [
            ("/bin/bash -lc 'git status'", "git status"),
            ("bash -c \"ls\"", "ls"),
            ("sh -lc ls -l", "ls -l"),
            ("git commit -c x", "git commit -c x"),
            ("bash run.sh", "bash run.sh"),
            ("ls", "ls"),
        ] {
            assert_eq!(without_shell(command), is);
        }
    }
}
