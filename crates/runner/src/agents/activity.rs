//! What an agent does now, in a few words for its person, from the tool that it uses. The agents name their tools and what
//! they give them differently; all these names are here.

use std::path::Path;

use serde_json::Value;
use tilee_rules::said::Sentence;
use tilee_rules::text::line;

use crate::said::say;

/// The page has room for so much of what an agent named.
const NAMED: usize = 100;

const FILE: [&str; 8] = ["file_path", "path", "Path", "notebook_path", "filePath", "file", "target_file", "TargetFile"];
const COMMAND: [&str; 3] = ["command", "cmd", "CommandLine"];
const WANTED: [&str; 3] = ["pattern", "query", "glob"];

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
    match tool.to_ascii_lowercase().as_str() {
        "edit" | "multiedit" | "write" | "notebookedit" | "str_replace" | "search_replace" | "apply_patch" | "edit_file" | "write_file" => match file() {
            Some(file) => say!("activity.editing", file = file),
            None => say!("activity.editing_files"),
        },
        "read" | "read_file" | "view" => match file() {
            Some(file) => say!("activity.reading", what = file),
            None => say!("activity.reading_files"),
        },
        "bash" | "shell" | "run_command" | "run_terminal_command" | "terminal" | "exec" => match given(&COMMAND) {
            Some(command) => say!("activity.running", command = command),
            None => say!("activity.running_command"),
        },
        "grep" | "glob" | "search" | "ls" | "list_dir" | "find" => match given(&WANTED).or_else(file) {
            Some(what) => say!("activity.searching", what = what),
            None => say!("activity.searching_workspace"),
        },
        "websearch" | "web_search" => match given(&["query"]) {
            Some(query) => say!("activity.searching_web_for", query = query),
            None => say!("activity.searching_web"),
        },
        "webfetch" | "web_fetch" | "fetch" => match given(&["url", "Url"]) {
            Some(address) => say!("activity.reading", what = address),
            None => say!("activity.reading_page"),
        },
        "task" | "agent" => match given(&["description"]) {
            Some(task) => say!("activity.delegating", task = task),
            None => say!("activity.delegating_helper"),
        },
        "todowrite" | "todo_write" => say!("activity.plan"),
        _ => say!("activity.using", tool = line(if tool.is_empty() { "a tool" } else { tool }, NAMED)),
    }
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
            ("Grep", json!({ "path": "widgets", "pattern": "TODO" }), "Searching for TODO"),
            ("list_dir", json!({ "target_file": "/repo/widgets" }), "Searching for widgets"),
            ("Glob", json!(null), "Searching the workspace"),
            ("web_search", json!({ "query": "rain" }), "Searching the web for rain"),
            ("WebFetch", json!({ "url": "https://example.org/" }), "Reading https://example.org/"),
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
