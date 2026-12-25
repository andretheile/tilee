//! Grok Build.

use serde::Deserialize;
use serde_json::Value;
use tilee_rules::agents::{Agent, ErrorKind};
use tilee_rules::internet::Level;
use tilee_rules::text::line;

use super::checked::{Checked, FileTools, Variables};
use super::cli::{Args, Ask, Asked, By, Call, Cli, Login, Manual, Method, Records, SignIn, Work};
use super::heard::{Heard, Reader, Wrong, text};
use crate::said::say;
use crate::users::Output;

pub const GROK: Cli = Cli {
    agent: Agent::Grok,
    program: "grok",
    env: &[
        ("GROK_DISABLE_AUTOUPDATER", "1"),
        ("GROK_DISABLE_EXPERIMENTS", "1"),
        ("GROK_CAMPAIGNS", "0"),
        // Where the image has what it would otherwise fetch at its first run.
        ("GROK_AGENT_HOST_RUNTIME_DIR", "/opt/grok/runtime"),
        ("NO_COLOR", "1"),
    ],
    internet: &[Level::Off, Level::Search, Level::Open],
    separation: 1,
    login: (Call::new("grok", &["whoami", "--format", "json"], 30), login),
    models: None,
    sign_in: Some(SignIn {
        args: &["login", "--device-auth"],
        env: &[],
        page: &["/api/auth/login"],
        by: By::Consent,
        // It asks first whose account it is, with Cursor's marked. Down, and then Enter, once the menu shows Grok's marked.
        before: &[(|screen| is_marked(screen, "Sign in with Cursor"), "\x1b[B"), (|screen| is_marked(screen, "Sign in with Grok"), "\r")],
        worked: None,
        then: None,
        hint: None,
    }),
    sign_out: Some(Call::new("grok", &["logout"], 30)),
    work: Work {
        asks,
        reader: || Box::new(Lines),
        home: Some("/opt/board/runner/exec/board-grok-home"),
        refuses: &[".grok", ".cursor", ".mcp.json"],
        manual: Manual::WithTheFirst,
        // It has no tools for files. Its commands run as the user of the run's.
        can_be_kept_off: false,
        is_bridged: false,
        waits_for_login: None,
        shares: None,
        ends_well: true,
        names_have_levels: false,
    },
    // By the user guide of 2.0.15: a folder for each session, by the folder it worked in.
    records: Records { of_sessions: &[".grok/sessions/*/*"], removes_old_ones: false, of_starts: &[] },
    check: Checked {
        login: ".grok/auth.json",
        has_stand_in: false,
        files: FileTools::None,
        opens_pages: false,
        vendor_opens_pages: true,
        tools: &["run_terminal_command", "todo_write", "web_search"],
        workflow: None,
        variables: Variables {
            // What it is built on names its own so.
            begin: &["GROK_", "XAI_", "CURSOR_"],
            known: &["GROK_DISABLE_AUTOUPDATER", "GROK_DISABLE_EXPERIMENTS", "GROK_CAMPAIGNS", "GROK_AGENT_HOST_RUNTIME_DIR"],
            harmless: &["CURSOR_CONVERSATION_ID", "CURSOR_REQUEST_ID"],
        },
        refuses: |_| false,
    },
};

/// It has these whatever tools it is told to have, or may come to have them. They would work as its own user.
const WITHOUT: &str = "CallMcpTool,GetMcpTools,ListMcpResources,FetchMcpResource,Await,Execute,Task,StrReplace,Delete,EditNotebook";

fn asks(ask: &Ask<'_>) -> Asked {
    let searches = ask.level() != Level::Off;
    let tools = if searches { "Shell,TodoWrite,WebSearch" } else { "Shell,TodoWrite" };
    let mut args = Args::of(&["-p", "--output-format", "streaming-json", "--no-auto-update", "--always-approve", "--cwd"]);
    args.add(ask.folder.to_string_lossy());
    args.option("--tools", Some(tools));
    args.option("--disallowed-tools", Some(WITHOUT));
    if !searches {
        args.add("--disable-web-search");
    }
    args.0.extend(Args::of(&["--no-subagents", "--no-memory", "--no-plan"]).0);
    args.option("-m", ask.model);
    args.option("--reasoning-effort", ask.effort);
    args.option("--resume", ask.session);
    let manual =
        ask.manual.map(|(file, manual)| format!("The workspace's manual, {file} (given here: Grok Build reads no file of the repository by itself):\n\n{manual}\n\n---\n\n"));
    Asked { args: args.0, input: manual.unwrap_or_default() + ask.prompt, env: Vec::new() }
}

/// The lines of its `streaming-json`.
struct Lines;

impl Reader for Lines {
    fn line(&mut self, event: &Value, heard: &mut Heard) {
        match text(&event["type"]) {
            "text" => heard.piece("", 0, text(&event["data"])),
            "available_commands" => event["tools"].as_array().into_iter().flatten().filter_map(Value::as_str).for_each(|tool| heard.offers(tool)),
            "tool_call_update" => match text(&event["status"]) {
                "completed" => heard.has_used(text(&event["toolCallId"]), Ok(())),
                "failed" => {
                    let parts = event["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|part| Some(text(&part["content"]["text"])).filter(|words| !words.is_empty()).unwrap_or(text(&part["text"])));
                    heard.has_used(text(&event["toolCallId"]), Err(&parts.collect::<Vec<_>>().join(" ")));
                }
                _ => {}
            },
            "tool_call" => heard.uses(text(&event["toolCallId"]), text(&event["toolName"]), &event["rawInput"]),
            "end" => {
                heard.is_in(&event["sessionId"]);
                if let Some((model, _)) = event["modelUsage"].as_object().and_then(|models| models.iter().next()) {
                    heard.is_by(&model.as_str().into());
                }
                match text(&event["stopReason"]) {
                    "end_turn" => heard.has_answered(""),
                    // It could not run a command without asking, or something stopped it.
                    reason => heard.has_failed(Wrong::new(format!("Grok ended the run early ({})", line(if reason.is_empty() { "no reason" } else { reason }, 40)))),
                }
            }
            "error" => {
                let message = Some(text(&event["message"])).filter(|message| !message.is_empty()).unwrap_or("Grok reported an error");
                heard.has_failed(Wrong { kind: message.starts_with("Not signed in").then_some(ErrorKind::Auth), message: message.to_owned() });
            }
            _ => {}
        }
    }
}

fn login(said: &Output) -> Option<Login> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Status {
        is_authenticated: bool,
    }
    let status: Status = serde_json::from_slice(&said.out).ok().filter(|_| said.exit == 0)?;
    Some(if status.is_authenticated { Login::there(Some(Method::Subscription)) } else { Login::none(say!("agent.not_signed_in")) })
}

fn is_marked(screen: &str, choice: &str) -> bool {
    screen.lines().filter_map(|line| line.trim_start().strip_prefix('▶')).any(|line| line.trim_start().starts_with(choice))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::agents::cli::tests::ask;
    use crate::agents::heard::hear;
    use crate::agents::tests::said;

    #[test]
    fn only_whether_it_is_signed_in_is_read_of_its_status() {
        let read = |exit, out: &str| login(&said(exit, out)).map(|login| login.signed_in);
        assert_eq!(read(0, r#"{ "isAuthenticated": true, "email": "a@b.example" }"#), Some(Some(true)));
        assert_eq!(read(0, r#"{ "isAuthenticated": false }"#), Some(Some(false)));
        assert_eq!([read(1, r#"{ "isAuthenticated": true }"#), read(0, "{}")], [None, None]);
    }

    #[test]
    fn the_marked_choice_of_its_menu() {
        let menu = "Choose:\n  ▶ Sign in with Cursor\n    Sign in with Grok\n";
        assert_eq!((is_marked(menu, "Sign in with Cursor"), is_marked(menu, "Sign in with Grok")), (true, false));
    }

    #[test]
    fn its_lines_are_its_words_and_what_it_does() {
        let says = |text: &str| json!({ "type": "text", "data": text });
        let call = json!({ "type": "tool_call", "toolCallId": "t", "toolName": "run_terminal_command", "rawInput": { "command": "ls" } });
        let end = |reason: &str| json!({ "type": "end", "stopReason": reason, "sessionId": "0a-1", "modelUsage": { "grok-4": {} } });
        let (events, heard) = hear(Box::new(Lines), &[says("I "), says("will."), call.clone(), call, says("Done."), end("end_turn")]);
        assert_eq!((events.len(), heard.said.as_str(), heard.word), (4, "I will.\n\nDone.", Some(Ok("Done.".into()))));
        assert_eq!((heard.session.as_deref(), heard.model.as_deref()), (Some("0a-1"), Some("grok-4")));

        let wrong = |lines: &[Value]| hear(Box::new(Lines), lines).1.word.unwrap().unwrap_err();
        assert_eq!(wrong(&[end("cancelled")]).message, "Grok ended the run early (cancelled)");
        let error = |message: &str| json!({ "type": "error", "message": message });
        assert_eq!(wrong(&[error("Not signed in. Run grok login"), error("another")]), Wrong { kind: Some(ErrorKind::Auth), message: "Not signed in. Run grok login".into() });
    }

    #[test]
    fn what_a_run_may_do_is_in_its_arguments() {
        let builder = asks(&ask());
        assert_eq!(
            builder.args.join(" "),
            format!(
                "-p --output-format streaming-json --no-auto-update --always-approve --cwd /repo --tools Shell,TodoWrite,WebSearch --disallowed-tools {WITHOUT} --no-subagents --no-memory --no-plan"
            )
        );
        let assistant = asks(&Ask { internet: Some((Level::Off, &[])), session: Some("0a-1"), effort: Some("low"), ..ask() }).args.join(" ");
        assert!(
            assistant.contains("--tools Shell,TodoWrite --disallowed-tools")
                && assistant.contains(" --disable-web-search ")
                && assistant.ends_with("--reasoning-effort low --resume 0a-1")
        );
        let first = asks(&Ask { manual: Some(("AGENTS.md", "# M")), ..ask() }).input;
        assert_eq!(first, "The workspace's manual, AGENTS.md (given here: Grok Build reads no file of the repository by itself):\n\n# M\n\n---\n\nHello");
    }
}
