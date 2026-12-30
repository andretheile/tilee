//! Antigravity.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_rules::agents::{Agent, ErrorKind};
use tilee_rules::internet::Level;
use tilee_rules::private_text::looks_private;
use tilee_rules::said::Sentence;
use tilee_rules::text::units;

use super::activity::names_file;
use super::checked::{Checked, FileTools, Variables};
use super::cli::{Args, Ask, Asked, By, Call, Cli, InTerminal, Login, Manual, Records, SignIn, Work, has_line};
use super::heard::{Heard, Reader, Wrong, text};
use crate::said::say;
use crate::users::Output;

/// The longest line of its list of models that is read.
const LINE: usize = 512;

pub const ANTIGRAVITY: Cli = Cli {
    agent: Agent::Antigravity,
    program: "agy",
    env: &[
        // The one file that `board-agy-login` looks at, and not a keyring, which a workspace has none of.
        ("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true"),
        // It would run Python by itself, as its own user. Its commands go through its shell.
        ("ANTIGRAVITY_PYTHON", "/opt/board/runner/exec/board-agy-refuse"),
    ],
    internet: &[Level::Off, Level::Search, Level::Open],
    separation: 3,
    login: Some((Call::new("/opt/board/runner/exec/board-agy-login", &["status"], 20), |said| Login::of_file(said, unknown))),
    models: Some((Call::new("agy", &["models"], 30), models)),
    sign_in: SignIn::Terminal(InTerminal {
        args: &["acp", "--login"],
        // It never tries to open a browser then.
        env: &[("SSH_CONNECTION", "board")],
        page: &["/o/oauth2/auth", "/o/oauth2/v2/auth"],
        by: By::Code {
            asks: |screen| screen.contains("Then paste the authorization code, or the full URL of the page you land on, and press Enter:"),
            refuses: |screen| has_line(screen, "couldn't log in:") || has_line(screen, "login cancelled:"),
        },
        before: &[],
        // It has written its login before it says so, and does not always end by itself.
        worked: Some((|screen| has_line(screen, "Logged in as "), Duration::from_millis(1500))),
        then: None,
        hint: None,
    }),
    sign_out: Some(Call::new("/opt/board/runner/exec/board-agy-login", &["sign-out"], 30)),
    work: Work {
        asks,
        reader: || Box::new(Lines),
        home: Some("/opt/board/runner/exec/board-agy-home"),
        // It reads these also in a folder that nobody has told it to trust.
        refuses: &[".agents/hooks.json", ".agents/mcp_config.json", ".agents/plugins.json", ".agents/plugins", ".agents/agents", ".agents/sidecars"],
        manual: Manual::Never,
        can_be_kept_off: true,
        is_bridged: false,
        waits_for_login: Some("Authentication required. Please visit the URL to log in"),
        shares: Some("/opt/board/runner/exec/board-agy-share"),
        ends_well: false,
        names_have_levels: true,
    },
    // Seen with 1.5.17.
    records: Records {
        of_sessions: &[".gemini/antigravity-cli/conversations/*", ".gemini/antigravity-cli/brain/*"],
        removes_old_ones: false,
        of_starts: &[".gemini/antigravity-cli/log/*"],
    },
    check: Checked {
        login: ".gemini/antigravity-cli/antigravity-oauth-token",
        has_stand_in: true,
        files: FileTools::Own,
        opens_pages: true,
        vendor_opens_pages: false,
        tools: &[],
        workflow: Some("run_workflow"),
        variables: Variables {
            begin: &["ANTIGRAVITY_", "AGY_"],
            known: &[
                "ANTIGRAVITY_AGENT",
                "ANTIGRAVITY_AGENTAPI_EXE",
                "ANTIGRAVITY_APP_DATA_DIR",
                "ANTIGRAVITY_CONVERSATION_ID",
                "ANTIGRAVITY_CSRF_TOKEN",
                "ANTIGRAVITY_LS_ADDRESS",
                "ANTIGRAVITY_LS_VERSION",
                "ANTIGRAVITY_PROJECT_ID",
                "ANTIGRAVITY_SOURCE_METADATA",
                "ANTIGRAVITY_TRAJECTORY_ID",
                "ANTIGRAVITY_PYTHON",
                "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
                "AGY_CLI_DISABLE_AUTO_UPDATE",
                "AGY_LLM_GATEWAY_URL",
                "AGY_LLM_GATEWAY_WIRE_PROTOCOL",
                "AGY_LLM_GATEWAY_API_KEY",
            ],
            harmless: &[],
        },
        refuses: |words| words.contains("Matches user-configured deny rule"),
    },
};

/// Its own tools must not read these, whoever runs it.
const HIDDEN: [&str; 4] = ["/home", "/root", "/proc", "/run/board"];
/// Its tools that write a file, by all the names that it has for them.
const WRITES: [&str; 6] = ["write_file", "edit_file", "multi_replace_file_content", "write_to_file", "replace_file_content", "notebook_edit"];

fn asks(ask: &Ask<'_>) -> Asked {
    // The image defines an agent for each level, with the tools that it has there.
    let (agent, has_pages) = match ask.level() {
        Level::Off => ("board-off", false),
        Level::Search | Level::Sites => ("board-search", false),
        Level::Open => ("board-open", true),
    };
    let mut args = Args::of(&["--output-format", "stream-json", "--dangerously-skip-permissions", "--agent", agent]);
    let git = format!("{}/.git", ask.folder.display());
    let hidden = HIDDEN.into_iter().chain([git.as_str()]).chain(ask.hidden).map(|folder| format!("read_file({folder})"));
    let kept = ask.kept.iter().map(|path| format!("write_file({path})"));
    let pages = ["read_url(*)", "execute_url(*)"].into_iter().filter(|_| !has_pages).map(str::to_owned);
    let denied: Vec<_> = hidden.chain(kept).chain(pages).collect();
    // They take the place of the rules in its own file of settings, so all of them are here.
    args.option("--settings", Some(&json!({ "permissions": { "deny": denied } }).to_string()));
    args.option("--model", ask.model);
    args.option("--effort", ask.effort);
    args.option("--conversation", ask.session);
    args.option("-p", Some(ask.prompt));
    Asked { args: args.0, input: String::new(), env: Vec::new() }
}

/// The lines of its `stream-json`.
struct Lines;

impl Reader for Lines {
    fn line(&mut self, line: &Value, heard: &mut Heard) {
        heard.is_in(&line["conversation_id"]);
        match text(&line["event"]) {
            "init" => heard.is_by(&line["init"]["model"]),
            "step_update" => {
                let step = &line["step_update"];
                heard.is_in(&step["conversation_id"]);
                match text(&step["step_type"]) {
                    "agent_response" => {
                        heard.piece("", step["step_index"].as_u64().unwrap_or_default(), text(&step["text_delta"]));
                        heard.has_read(["input_tokens", "cache_read_tokens"].map(|kind| &step["usage"][kind]));
                    }
                    "tool" => tool(step, heard),
                    _ => {}
                }
            }
            "result" => {
                let result = &line["result"];
                heard.is_in(&result["conversation_id"]);
                match text(&result["status"]) {
                    "SUCCESS" => heard.has_answered(text(&result["response"])),
                    status => {
                        let said = [&result["error"], &result["error"]["message"]].into_iter().filter_map(Value::as_str).find(|said| !said.is_empty());
                        let message = said.map_or_else(|| format!("Google AI ended with status {}", if status.is_empty() { "unknown" } else { status }), str::to_owned);
                        heard.has_failed(Wrong::of(matches!(status, "CANCELED" | "INTERRUPTED").then_some(ErrorKind::Cancelled), message));
                    }
                }
            }
            _ => {}
        }
    }
}

/// It speaks of each use of a tool several times, by the number of its step.
fn tool(step: &Value, heard: &mut Heard) {
    let (name, about) = (text(&step["tool_name"]), &step["tool_info"]);
    if name.is_empty() {
        return;
    }
    let given = ["parameters", "args", "input"].map(|part| &about[part]).into_iter().find(|given| given.as_object().is_some_and(|given| !given.is_empty()));
    let given = given.unwrap_or(&Value::Null);
    if step["state"] == "DONE"
        && WRITES.contains(&name)
        && let Some(file) = names_file(given)
    {
        heard.wrote(file);
    }
    let call = step["step_index"].to_string();
    heard.uses(&call, name, given);
    if step["state"] == "ERROR" || about["error"].as_object().is_some_and(|error| !error.is_empty()) {
        heard.has_used(&call, Err(text(&about["error"]["message"])));
    } else if step["state"] == "DONE" {
        heard.has_used(&call, Ok(()));
    }
}

fn unknown(why: &str) -> Sentence {
    match why {
        "link" => say!("agent.antigravity.link"),
        "not-own" => say!("agent.antigravity.not_own"),
        "too-big" => say!("agent.antigravity.too_big"),
        _ => say!("agent.antigravity.unknown"),
    }
}

/// The names in its list: a line is a name, a tab and a label. Every other line is a notice, and one that looks like an address
/// or a token is none for the page.
fn models(said: &Output) -> Option<Vec<String>> {
    if said.exit != 0 {
        return None;
    }
    let list = String::from_utf8_lossy(&said.out);
    let is_plain = |part: &str| !part.is_empty() && !part.contains(char::is_control) && !looks_private(part);
    let names = list.lines().filter(|line| units(line) <= LINE).filter_map(|line| line.split_once('\t'));
    Some(names.filter(|(name, label)| is_plain(name) && is_plain(label)).map(|(name, _)| name.to_owned()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::cli::tests::ask;
    use crate::agents::heard::{Event, hear};
    use crate::agents::tests::said;

    #[test]
    fn its_models_are_the_lines_with_a_label() {
        let long = format!("long\t{}", "x".repeat(LINE));
        let list = format!("Your models:\r\ngemini-3-pro\tGemini 3 Pro\r\nflash\tFlash\t2\nmine\ta@b.example\n\tno name\n{long}\nflash-low\tFlash (low)");
        assert_eq!(models(&said(0, &list)).unwrap(), ["gemini-3-pro", "flash-low"]);
        assert_eq!(models(&said(1, &list)), None);
    }

    #[test]
    fn its_login_is_what_the_images_program_says() {
        let read = |exit, out: &str| Login::of_file(&said(exit, out), unknown);
        let there = read(0, r#"{ "state": "signed-in", "stamp": "0123456789abcdef" }"#).unwrap();
        assert_eq!((there.signed_in, there.stamp.as_deref()), (Some(true), Some("0123456789abcdef")));
        assert_eq!(read(0, r#"{ "state": "signed-out", "why": "no-file" }"#).unwrap().signed_in, Some(false));
        let detail = |why: &str| read(0, &format!(r#"{{ "state": "unknown", "why": "{why}" }}"#)).unwrap().detail.unwrap().said.unwrap().code;
        assert_eq!([detail("link"), detail("no-json")], ["agent.antigravity.link", "agent.antigravity.unknown"]);
        assert_eq!([read(1, r#"{ "state": "signed-out", "why": "no-file" }"#), read(0, "{}")], [None, None]);
    }

    #[test]
    fn its_lines_are_its_words_and_what_it_does() {
        let step = |step: Value| json!({ "event": "step_update", "conversation_id": "c-1", "step_update": step });
        let says = |index: u64, text: &str| step(json!({ "step_index": index, "step_type": "agent_response", "text_delta": text }));
        let writes = |state: &str| {
            step(json!({ "step_index": 2, "step_type": "tool", "state": state, "tool_name": "write_file", "tool_info": { "parameters": { "Path": "/repo/a.txt" } } }))
        };
        let read = |index: u64, new: u64, before: u64| {
            step(json!({ "step_index": index, "step_type": "agent_response", "state": "DONE", "usage": { "input_tokens": new, "cache_read_tokens": before, "output_tokens": 7 } }))
        };
        let lines = [says(1, "I "), says(1, "will."), read(1, 20, 0), writes("ACTIVE"), writes("DONE"), says(3, "Done."), read(3, 5, 20)];
        let (events, end) = hear(Box::new(Lines), &[lines.as_slice(), &[json!({ "event": "result", "result": { "status": "SUCCESS", "response": "Done." } })]].concat());
        assert_eq!(events[2], Event::Does(say!("activity.editing", file = "a.txt")));
        assert_eq!((events.len(), end.said.as_str(), end.word, end.session.as_deref()), (4, "I will.\n\nDone.", Some(Ok("Done.".into())), Some("c-1")));
        // What it read last, not all that it read.
        assert_eq!(end.context, Some(25));

        let failed = |result: Value| hear(Box::new(Lines), &[json!({ "event": "result", "result": result })]).1.word.unwrap().unwrap_err();
        assert_eq!(failed(json!({ "status": "ERROR", "error": { "message": "no" } })), Wrong::new("no"));
        assert_eq!(failed(json!({ "status": "CANCELED" })), Wrong::of(Some(ErrorKind::Cancelled), "Google AI ended with status CANCELED"));
    }

    #[test]
    fn what_a_run_may_do_is_in_its_arguments() {
        let builder = asks(&ask());
        let denied = r#"{"permissions":{"deny":["read_file(/home)","read_file(/root)","read_file(/proc)","read_file(/run/board)","read_file(/repo/.git)"]}}"#;
        assert_eq!(builder.args, ["--output-format", "stream-json", "--dangerously-skip-permissions", "--agent", "board-open", "--settings", denied, "-p", "Hello"]);
        assert!(builder.input.is_empty());
        let kept = ["/repo/widgets/".to_owned()];
        let assistant = asks(&Ask { internet: Some((Level::Off, &[])), kept: &kept, hidden: Some("/tmp/board/builder"), session: Some("c-1"), ..ask() });
        assert_eq!(assistant.args[4], "board-off");
        assert!(assistant.args[6].contains(r#""read_file(/tmp/board/builder)","write_file(/repo/widgets/)","read_url(*)","execute_url(*)""#));
        assert_eq!(assistant.args[7..9], ["--conversation", "c-1"]);
    }
}
