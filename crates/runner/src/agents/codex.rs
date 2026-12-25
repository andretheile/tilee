//! Codex.

use serde_json::{Value, json};
use tilee_rules::agents::{Agent, ErrorKind};
use tilee_rules::internet::Level;

use super::activity;
use super::checked::{Checked, FileTools, Variables};
use super::cli::{Args, Ask, Asked, By, Call, Cli, Login, Manual, Method, Records, SignIn, Work, says};
use super::failures::kind_in;
use super::heard::{Heard, Reader, Wrong, text};
use crate::said::say;
use crate::users::Output;

pub const CODEX: Cli = Cli {
    agent: Agent::Codex,
    program: "codex",
    env: &[],
    internet: &[Level::Off, Level::Search, Level::Open],
    separation: 2,
    login: (Call::new("codex", &["login", "status"], 20), login),
    models: None,
    sign_in: Some(SignIn {
        args: &["login", "--device-auth"],
        env: &[],
        page: &["/codex/device"],
        by: By::Device(code),
        before: &[],
        worked: None,
        then: None,
        hint: Some(|| say!("login.hint.codex")),
    }),
    sign_out: Some(Call::new("codex", &["logout"], 30)),
    work: Work {
        asks,
        reader: || Box::<Lines>::default(),
        home: Some("/opt/board/runner/exec/board-codex-home"),
        refuses: &[],
        manual: Manual::Never,
        can_be_kept_off: false,
        is_bridged: true,
        waits_for_login: None,
        shares: None,
        ends_well: false,
        names_have_levels: false,
    },
    // Seen with 0.172.0: a file for each session, by the day it began. Its databases drop old notes by themselves.
    records: Records { of_sessions: &[".codex/sessions/*/*/*/*", ".codex/shell_snapshots/*"], removes_old_ones: false, of_starts: &[] },
    check: Checked {
        login: ".codex/auth.json",
        has_stand_in: false,
        files: FileTools::Patches,
        opens_pages: false,
        vendor_opens_pages: true,
        tools: &[],
        workflow: None,
        variables: Variables::NONE,
        refuses: |_| false,
    },
};

/// The rest of how it works is in the image's configuration of it.
fn asks(ask: &Ask<'_>) -> Asked {
    let mut args = Args::of(&["exec"]);
    if ask.session.is_some() {
        args.add("resume");
    }
    args.0.extend(Args::of(&["--json", "--skip-git-repo-check"]).0);
    // A model of the workspace's own has the name of the program that runs it before its own.
    let (provider, model) = match ask.model.and_then(|model| model.split_once('/')) {
        Some((provider, model)) => (Some(provider), Some(model)),
        None => (None, ask.model),
    };
    if provider.is_some() {
        args.add("--oss");
        args.option("--local-provider", provider);
    }
    args.option("--model", model);
    let effort = ask.effort.map(|effort| format!("model_reasoning_effort=\"{effort}\""));
    args.option("-c", effort.as_deref());
    let search = match ask.level() {
        Level::Off => "disabled",
        // Pages come from the vendor's index of them, and none is fetched.
        Level::Search | Level::Sites => "cached",
        Level::Open => "live",
    };
    args.option("-c", Some(&format!("web_search=\"{search}\"")));
    // It reads the repository's manual by itself.
    args.option("-c", ask.is_check.then_some("project_doc_max_bytes=0"));
    args.0.extend(ask.session.map(str::to_owned));
    args.add("-");
    Asked { args: args.0, input: ask.prompt.to_owned(), env: Vec::new() }
}

/// The lines of `codex exec --json`.
#[derive(Default)]
struct Lines {
    /// What kind of trouble it was in before.
    trouble: Option<ErrorKind>,
}

impl Reader for Lines {
    fn line(&mut self, line: &Value, heard: &mut Heard) {
        match text(&line["type"]) {
            "thread.started" => heard.is_in(&line["thread_id"]),
            "item.started" => does(&line["item"], heard),
            "item.completed" => match text(&line["item"]["type"]) {
                "agent_message" => heard.whole(text(&line["item"]["id"]), 0, text(&line["item"]["text"])),
                "error" => self.is_in_trouble(&line["item"]["message"], heard),
                _ => {
                    does(&line["item"], heard);
                    heard.has_used(text(&line["item"]["id"]), if has_worked(&line["item"]) { Ok(()) } else { Err("") });
                }
            },
            "error" => self.is_in_trouble(&line["message"], heard),
            "turn.completed" => heard.has_answered(""),
            "turn.failed" => {
                let message = Some(text(&line["error"]["message"])).filter(|message| !message.is_empty()).unwrap_or("the turn failed");
                heard.has_failed(Wrong { kind: kind_in(message).or(self.trouble), message: message.to_owned() });
            }
            _ => {}
        }
    }
}

impl Lines {
    fn is_in_trouble(&mut self, message: &Value, heard: &mut Heard) {
        if let Some(message) = message.as_str().filter(|message| !message.is_empty()) {
            self.trouble = kind_in(message).or(self.trouble);
            heard.is_in_trouble(Wrong::new(format!("ChatGPT: {message}")));
        }
    }
}

fn does(item: &Value, heard: &mut Heard) {
    let call = text(&item["id"]);
    match text(&item["type"]) {
        "command_execution" => heard.uses(call, "shell", &json!({ "command": activity::without_shell(text(&item["command"])) })),
        "file_change" => {
            let files = item["changes"].as_array().into_iter().flatten().map(|change| text(&change["path"])).filter(|file| !file.is_empty());
            heard.edits(call, &files.collect::<Vec<_>>());
        }
        "mcp_tool_call" => heard.uses(call, &format!("mcp__{}__{}", text(&item["server"]), text(&item["tool"])), &Value::Null),
        "web_search" => heard.uses(call, "web_search", item),
        "collab_tool_call" => heard.uses(call, "agent", &Value::Null),
        _ => {}
    }
}

fn has_worked(item: &Value) -> bool {
    match text(&item["type"]) {
        "command_execution" => item["status"] == "completed" && item["exit_code"] == 0,
        "file_change" => item["status"] == "completed",
        _ => item["status"] != "failed",
    }
}

fn login(said: &Output) -> Option<Login> {
    let text = format!("{}\n{}", String::from_utf8_lossy(&said.out), said.errors);
    let is_by_key = says(&text, "api key configured");
    if said.exit == 0 && (is_by_key || says(&text, "logged in using")) {
        let method = if is_by_key { Some(Method::ApiKey) } else { says(&text, "logged in using chatgpt").then_some(Method::Subscription) };
        return Some(Login::there(method));
    }
    says(&text, "not logged in").then(|| Login::none(say!("agent.not_signed_in")))
}

/// The code for the vendor's page is alone on the line after the one that speaks of it, and ends with its line.
fn code(screen: &str) -> Option<String> {
    let mut lines = screen.split_inclusive('\n').skip_while(|line| !says(line, "one-time code")).skip(1).skip_while(|line| line.trim().is_empty());
    let code = lines.next()?.strip_suffix('\n')?.trim();
    let is_code = (4..=20).contains(&code.len()) && !code.starts_with('-') && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    is_code.then(|| code.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::cli::tests::ask;
    use crate::agents::heard::{Event, hear};
    use crate::agents::tests::said;

    #[test]
    fn its_status_is_a_sentence() {
        let read = |exit, out: &str| login(&said(exit, out)).map(|login| (login.signed_in, login.method));
        assert_eq!(read(0, "Logged in using ChatGPT\n"), Some((Some(true), Some(Method::Subscription))));
        assert_eq!(read(0, "API key configured - sk-***\nAuthentication is checked when you send a request.\n"), Some((Some(true), Some(Method::ApiKey))));
        assert_eq!(login(&Output { exit: 1, out: Vec::new(), errors: "Not logged in\n".into() }).unwrap().signed_in, Some(false));
        assert_eq!(read(1, "Logged in using ChatGPT\n"), None);
    }

    #[test]
    fn its_code_is_read_once_its_line_is_whole() {
        let screen = "Follow these steps\n 2. Enter this one-time code (expires in 15 minutes)\n   QX7P-4KD9M \n";
        assert_eq!(code(screen).as_deref(), Some("QX7P-4KD9M"));
        assert_eq!(code(&screen[..screen.len() - 4]), None);
        assert_eq!([code("QX7P-4KD9M\n"), code("one-time code\n never share it\n"), code("one-time code\nABC\n")], [None, None, None]);
    }

    #[test]
    fn its_lines_are_its_words_and_what_it_does() {
        let item = |kind: &str, item: Value| json!({ "type": kind, "item": item });
        let (events, end) = hear(
            Box::<Lines>::default(),
            &[
                json!({ "type": "thread.started", "thread_id": "th-1" }),
                item("item.started", json!({ "id": "1", "type": "command_execution", "command": "/bin/bash -lc 'git status'" })),
                item("item.completed", json!({ "id": "1", "type": "command_execution", "command": "/bin/bash -lc 'git status'", "exit_code": 0 })),
                item("item.completed", json!({ "id": "2", "type": "file_change", "changes": [{ "path": "/repo/a" }, { "path": "/repo/b" }] })),
                item("item.completed", json!({ "id": "3", "type": "agent_message", "text": "I will." })),
                json!({ "type": "error", "message": "stream disconnected, trying again" }),
                item("item.completed", json!({ "id": "4", "type": "agent_message", "text": "Done." })),
                json!({ "type": "turn.completed" }),
            ],
        );
        let does = |event: &Event| if let Event::Does(what) = event { what.text.clone() } else { String::new() };
        assert_eq!((does(&events[0]).as_str(), does(&events[1]).as_str(), events.len()), ("Running git status", "Editing 2 files", 4));
        assert_eq!((end.said.as_str(), end.word, end.session.as_deref()), ("I will.\n\nDone.", Some(Ok("Done.".into())), Some("th-1")));
    }

    #[test]
    fn it_says_before_its_end_what_went_wrong() {
        let word = |lines: &[Value]| hear(Box::<Lines>::default(), lines).1.word;
        let error = |message: &str| json!({ "type": "error", "message": message });
        let failed = json!({ "type": "turn.failed", "error": { "message": "It stopped." } });
        assert_eq!(word(&[error("unexpected status 401"), failed.clone()]), Some(Err(Wrong { kind: Some(ErrorKind::Auth), message: "It stopped.".into() })));
        assert_eq!(word(&[failed]), Some(Err(Wrong::new("It stopped."))));
        assert_eq!(word(&[error("one"), error("two")]), Some(Err(Wrong::new("ChatGPT: two"))));
    }

    #[test]
    fn what_a_run_may_do_is_in_its_arguments() {
        assert_eq!(asks(&ask()).args.join(" "), "exec --json --skip-git-repo-check -c web_search=\"live\" -");
        let local = asks(&Ask { session: Some("th-1"), model: Some("ollama/qwen3:8b"), effort: Some("low"), internet: Some((Level::Off, &[])), ..ask() });
        let all = "exec resume --json --skip-git-repo-check --oss --local-provider ollama --model qwen3:8b -c model_reasoning_effort=\"low\" -c web_search=\"disabled\" th-1 -";
        assert_eq!((local.args.join(" ").as_str(), local.input.as_str()), (all, "Hello"));
    }
}
