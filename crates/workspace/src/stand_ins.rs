//! Programs that stand in the place of others, for the agents' CLIs that start those.

use std::ffi::OsString;
use std::os::unix::process::CommandExt as _;
use std::process::{Command, ExitCode};

use serde::Deserialize;
use serde_json::json;

/// `git` first on the search path of a CLI whose commands are handed over. The CLI's own git would run as its
/// user, and could take a repository that this user's file tools made; it hears what git says outside one and
/// goes on. The agent's git commands run as `work` or `quiet`, whose search path has no such folder.
pub fn git() -> ExitCode {
    eprintln!("fatal: not a git repository (or any of the parent directories): .git");
    eprintln!("board-git: the CLI's own git does not run in this workspace; the agent's git commands run as work");
    ExitCode::from(128)
}

/// A program that refuses whatever it is asked to run: for the Antigravity CLI the interpreter of its
/// workflow tool, which then refuses the workflow (seen with 1.5.17), and the one MCP server that root's
/// settings allow it, so that it starts none that a repository names.
pub fn refuse() -> ExitCode {
    eprintln!("This workspace runs no workflow scripts and no MCP servers of the Antigravity CLI.");
    ExitCode::from(126)
}

const OPENCODE: &str = "/opt/opencode/opencode";

/// What keeps the repository out of OpenCode (1.19.6): no project configuration with its plugins, tools, agents
/// and commands, no plugin at all, no instructions or skills of other agents, nothing fetched, no update, and
/// the image's configuration, which nobody in the workspace can change. The runner gives every start of its own
/// the same.
pub const OPENCODE_SWITCHES: [(&str, &str); 10] = [
    ("OPENCODE_DISABLE_PROJECT_CONFIG", "true"),
    ("OPENCODE_DISABLE_CLAUDE_CODE", "true"),
    ("OPENCODE_DISABLE_EXTERNAL_SKILLS", "true"),
    ("OPENCODE_PURE", "true"),
    ("OPENCODE_DISABLE_DEFAULT_PLUGINS", "true"),
    ("OPENCODE_DISABLE_LSP_DOWNLOAD", "true"),
    ("OPENCODE_DISABLE_MODELS_FETCH", "true"),
    ("OPENCODE_DISABLE_AUTOUPDATE", "true"),
    ("OPENCODE_DISABLE_TERMINAL_TITLE", "true"),
    ("XDG_CONFIG_HOME", "/opt/board/opencode/xdg"),
];

/// `opencode`: every start of it by its name, a person's in a terminal too. It becomes the real program, which
/// lies on no search path. Without the switches `opencode auth login` in the repository would load its
/// plugins beside the person's keys.
pub fn opencode(args: &[OsString]) -> ExitCode {
    let error = Command::new(OPENCODE).arg0("opencode").args(args).envs(OPENCODE_SWITCHES).exec();
    eprintln!("opencode: {OPENCODE}: {error} (this image has no OpenCode: build it with WITH_OPENCODE=1)");
    ExitCode::from(127)
}

/// Claude Code's managed hook before every page it fetches, which decides by what the runner put into its
/// environment: `BOARD_WEB_LEVEL` is `open` (every page), or `sites` (the hosts of `BOARD_WEB_SITES`), and with
/// anything else no page is opened. Answers what the hook prints; None lets the page through.
pub fn webfetch(level: Option<&str>, sites: &str, event: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Event {
        tool_input: Input,
    }
    #[derive(Deserialize)]
    struct Input {
        url: String,
    }
    let refused = match level {
        Some("open") => return None,
        Some("sites") => match serde_json::from_slice::<Event>(event).ok().and_then(|event| plain_host(&event.tool_input.url)) {
            Some(host) if allowed(sites, &host) => return None,
            Some(host) => format!("{host} is not one of the sites the user allows for the assistant. Tell the user they can add it in the settings."),
            None => "This address is not in a plain form (http or https, a host name, a path), so it is not opened. Write it plainly.".to_owned(),
        },
        _ => "The user's internet setting for the assistant allows no web pages. Tell the user they can change it in the settings.".to_owned(),
    };
    Some(json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": refused } }).to_string())
}

/// The host of an address in the one plain shape that is taken, in small letters. No address is read the way a
/// browser reads it, so that no difference between two readers leads past the list.
fn plain_host(url: &str) -> Option<String> {
    if url.len() > 8192 || !url.bytes().all(|c| c.is_ascii_graphic() && c != b'\\') {
        return None;
    }
    let url = url.to_ascii_lowercase();
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let (host, rest) = rest.split_at(rest.find(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '.').unwrap_or(rest.len()));
    let rest = match rest.strip_prefix(':') {
        None => rest,
        Some(rest) => {
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            (1..=5).contains(&digits).then(|| &rest[digits..])?
        }
    };
    let is_label = |label: &str| (1..=63).contains(&label.len()) && !label.starts_with('-') && !label.ends_with('-');
    (host.split('.').all(is_label) && (rest.is_empty() || rest.starts_with(['/', '?', '#']))).then(|| host.to_owned())
}

/// Whether a host is an address and no name, as a browser reads one: its last part is a number.
fn is_address(host: &str) -> bool {
    let last = host.rsplit('.').next().unwrap_or_default();
    match last.strip_prefix("0x") {
        Some(hex) => hex.bytes().all(|c| c.is_ascii_hexdigit()),
        None => !last.is_empty() && last.bytes().all(|c| c.is_ascii_digit()),
    }
}

/// Whether one of the sites, separated by commas, covers the host: `*.example.com` is example.com and every
/// host below it, and an address is only itself.
fn allowed(sites: &str, host: &str) -> bool {
    sites.split(',').map(|site| site.trim().to_ascii_lowercase()).filter(|site| !site.is_empty()).any(|site| match site.strip_prefix("*.") {
        Some(base) if !is_address(host) && !is_address(base) => host == base || host.strip_suffix(base).is_some_and(|below| below.ends_with('.')),
        _ => host == site,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_opened_only_where_the_person_allowed_it() {
        let ask = |level: Option<&str>, url: &str| webfetch(level, "example.com, *.Wiki.org,10.0.0.1", json!({ "tool_input": { "url": url } }).to_string().as_bytes()).is_none();
        for url in ["https://example.com", "HTTP://EXAMPLE.com:8080/a?b", "https://wiki.org/x", "https://de.wiki.org#a", "http://10.0.0.1/"] {
            assert!(ask(Some("sites"), url), "{url}");
        }
        for url in [
            "https://www.example.com",
            "https://notwiki.org",
            "https://example.com.evil.org",
            "https://example.com@evil.org",
            "https://example.com\\@evil.org",
            "ftp://example.com",
            "https://example.com:123456/",
            "https://exa mple.com",
            "https://-example.com",
            "https:///example.com",
            "https://1.10.0.0.1",
            "",
        ] {
            assert!(!ask(Some("sites"), url), "{url}");
        }
        assert!(ask(Some("open"), "anything"));
        assert!(!ask(Some("search"), "https://example.com") && !ask(None, "https://example.com"));
        assert!(webfetch(Some("sites"), "example.com", b"no json").unwrap().contains("\"deny\""));
    }

    #[test]
    fn a_number_in_a_list_of_sites_covers_no_host_below_it() {
        assert!(!allowed("*.0.0.1", "10.0.0.1"));
        assert!(!allowed("*.0x7f", "a.0x7f"));
        assert!(allowed("*.example.com", "example.com") && !allowed("", "example.com"));
    }
}
