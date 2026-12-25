//! OpenCode. It works with keys that a person puts in at a terminal, so there is no sign-in at the page, and no sign-out. The
//! program that the image has under its name gives it all that a workspace sets.

use serde_json::{Value, json};
use tilee_rules::agents::{Agent, ErrorKind};
use tilee_rules::internet::Level;

use super::checked::{Checked, FileTools, Variables};
use super::cli::{Args, Ask, Asked, Call, Cli, Login, Manual, Method, Records, Work};
use super::failures::kind_of_status;
use super::heard::{Heard, Reader, Wrong, text};
use super::screen::Screen;
use crate::said::say;
use crate::users::Output;

pub const OPENCODE: Cli = Cli {
    agent: Agent::Opencode,
    program: "opencode",
    env: &[("NO_COLOR", "1")],
    internet: &[Level::Off, Level::Open],
    separation: 2,
    login: (Call::new("opencode", &["auth", "list"], 15), login),
    models: None,
    sign_in: None,
    sign_out: None,
    work: Work {
        asks,
        reader: || Box::new(Lines),
        home: Some("/opt/board/runner/exec/board-opencode-home"),
        refuses: &["opencode.json", "opencode.jsonc", ".opencode"],
        manual: Manual::WithTheFirst,
        // It has no tools for files. Its commands run as the user of the run's.
        can_be_kept_off: false,
        is_bridged: false,
        waits_for_login: None,
        shares: None,
        ends_well: true,
        names_have_levels: false,
    },
    // Seen with 1.19.6: it has all of its sessions in one database, which no sweep takes apart.
    records: Records { of_sessions: &[], removes_old_ones: false, of_starts: &[] },
    check: Checked {
        login: ".local/share/opencode/auth.json",
        has_stand_in: false,
        files: FileTools::None,
        opens_pages: true,
        vendor_opens_pages: false,
        tools: &[],
        workflow: None,
        variables: Variables {
            begin: &["OPENCODE_"],
            known: &[
                "OPENCODE_PID",
                "OPENCODE_PERMISSION",
                "OPENCODE_DISABLE_PROJECT_CONFIG",
                "OPENCODE_DISABLE_CLAUDE_CODE",
                "OPENCODE_DISABLE_EXTERNAL_SKILLS",
                "OPENCODE_PURE",
                "OPENCODE_DISABLE_DEFAULT_PLUGINS",
                "OPENCODE_DISABLE_LSP_DOWNLOAD",
                "OPENCODE_DISABLE_MODELS_FETCH",
                "OPENCODE_DISABLE_AUTOUPDATE",
                "OPENCODE_DISABLE_TERMINAL_TITLE",
            ],
            harmless: &[],
        },
        refuses: |_| false,
    },
};

fn asks(ask: &Ask<'_>) -> Asked {
    let folder = ask.folder.to_string_lossy();
    let mut args = Args::of(&["run", "--format", "json", "--dir", &folder]);
    args.option("--session", ask.session);
    args.option("--model", ask.model);
    args.option("--variant", ask.effort);
    let web = if ask.level() == Level::Open { "allow" } else { "deny" };
    // The last rule that fits decides, so the one for everything is the first.
    let rules = [
        ("*", "deny"),
        ("bash", "allow"),
        // A command names a folder outside of the repository. The rights of the user that runs it decide.
        ("external_directory", "allow"),
        ("todowrite", "allow"),
        ("webfetch", web),
        ("websearch", web),
        // The same call three times. The model hears a no, where a question would end the run.
        ("doom_loop", "deny"),
    ];
    let rules = rules.map(|(what, may)| format!("{}:{}", json!(what), json!(may))).join(",");
    let manual =
        ask.manual.map(|(file, manual)| format!("The workspace's manual, {file} (given here: OpenCode reads no file of the repository by itself):\n\n{manual}\n\n---\n\n"));
    let env = vec![("OPENCODE_PERMISSION", format!("{{{rules}}}")), ("PWD", folder.into_owned())];
    Asked { args: args.0, input: manual.unwrap_or_default() + ask.prompt, env }
}

/// The lines of its events in JSON.
struct Lines;

impl Reader for Lines {
    fn line(&mut self, line: &Value, heard: &mut Heard) {
        let part = &line["part"];
        heard.is_in(&line["sessionID"]);
        heard.is_in(&part["sessionID"]);
        let provided = [line, part, &line["info"]].into_iter().find_map(|by| Some((by["providerID"].as_str()?, by["modelID"].as_str()?)));
        if let Some((provider, model)) = provided {
            heard.is_by(&format!("{provider}/{model}").into());
        }
        match text(&line["type"]) {
            "step_start" => heard.goes_on(),
            "text" => heard.whole(text(&part["id"]), 0, text(&part["text"])),
            "tool_use" => {
                let (call, state) = (text(&part["callID"]), &part["state"]);
                heard.uses(call, text(&part["tool"]), &state["input"]);
                heard.has_used(call, if state["status"] == "error" { Err(text(&state["error"])) } else { Ok(()) });
            }
            "step_finish" => {
                let tokens = &part["tokens"];
                heard.has_read([&tokens["input"], &tokens["cache"]["read"], &tokens["cache"]["write"]]);
                // Another step follows its use of a tool.
                if part["reason"] != "tool-calls" {
                    heard.has_answered("");
                }
            }
            "error" => {
                let (error, data) = (&line["error"], &line["error"]["data"]);
                let name = text(&error["name"]);
                let message = [&data["message"], &error["message"]].map(text).into_iter().find(|message| !message.is_empty());
                let nameless = || format!("OpenCode reported an error{}", if name.is_empty() { String::new() } else { format!(" ({name})") });
                let kind = if name == "ProviderAuthError" { Some(ErrorKind::Auth) } else { kind_of_status(&data["statusCode"]) };
                heard.has_failed(Wrong { kind, message: message.map_or_else(nameless, str::to_owned) });
            }
            _ => {}
        }
    }
}

/// It ends with how many keys it has: `└  1 credentials`.
fn login(said: &Output) -> Option<Login> {
    // It colours them, whatever it is told.
    let screen = Screen::of(&said.out);
    let words: Vec<_> = screen.text().split_ascii_whitespace().collect();
    let counts = words.windows(2).filter(|two| two[1].starts_with("credential"));
    let count: usize = counts.filter_map(|two| two[0].parse().ok()).next_back().filter(|_| said.exit == 0)?;
    Some(if count > 0 { Login::there(Some(Method::ApiKey)) } else { Login::none(say!("agent.opencode.no_key")) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::cli::tests::ask;
    use crate::agents::heard::hear;
    use crate::agents::tests::said;

    #[test]
    fn its_list_ends_with_how_many_keys_it_has() {
        let read = |exit, out: &str| login(&said(exit, out)).map(|login| login.signed_in);
        assert_eq!(read(0, "┌  Credentials ~/.local/share/opencode/auth.json\n│\n●  OpenRouter \x1b[90mapi\n│\n└  \x1b[1m1\x1b[0m credentials\n"), Some(Some(true)));
        assert_eq!(read(0, "┌  Credentials\n│\n└  0 credentials\n"), Some(Some(false)));
        assert_eq!([read(1, "└  1 credentials"), read(0, "")], [None, None]);
    }

    #[test]
    fn its_lines_are_its_words_and_what_it_does() {
        let line = |kind: &str, part: Value| json!({ "type": kind, "sessionID": "ses_1", "part": part });
        let lines = [
            line("step_start", json!({})),
            line("text", json!({ "id": "p1", "text": "I will." })),
            line("tool_use", json!({ "callID": "t", "tool": "bash", "state": { "input": { "command": "ls" } } })),
            line("step_finish", json!({ "reason": "tool-calls", "tokens": { "input": 9, "output": 2, "cache": { "read": 0, "write": 0 } } })),
            line("step_start", json!({ "providerID": "openrouter", "modelID": "x/y" })),
            line("text", json!({ "id": "p2", "text": "Done." })),
        ];
        assert_eq!(hear(Box::new(Lines), &lines).1.word, None);
        let end = line("step_finish", json!({ "reason": "stop", "tokens": { "input": 3, "output": 2, "cache": { "read": 9, "write": 1 } } }));
        let (events, heard) = hear(Box::new(Lines), &[&lines[..], std::slice::from_ref(&end)].concat());
        assert_eq!((events.len(), heard.said.as_str(), heard.word), (3, "I will.\n\nDone.", Some(Ok("Done.".into()))));
        assert_eq!((heard.session.as_deref(), heard.model.as_deref()), (Some("ses_1"), Some("openrouter/x/y")));
        assert_eq!(heard.context, Some(13));

        let word = |lines: &[Value]| hear(Box::new(Lines), lines).1.word;
        assert_eq!(word(&[end.clone(), line("step_start", json!({}))]), None);
        let error = |error: Value| json!({ "type": "error", "error": error });
        let wrong = Wrong { kind: Some(ErrorKind::RateLimit), message: "slow down".into() };
        let refused = error(json!({ "name": "APIError", "data": { "message": "slow down", "statusCode": 429 } }));
        assert_eq!(word(&[end, refused, error(json!({ "name": "UnknownError" }))]), Some(Err(wrong)));
        assert_eq!(
            word(&[error(json!({ "name": "ProviderAuthError" }))]),
            Some(Err(Wrong { kind: Some(ErrorKind::Auth), message: "OpenCode reported an error (ProviderAuthError)".into() }))
        );
    }

    #[test]
    fn what_a_run_may_do_is_in_its_arguments() {
        let builder = asks(&Ask { model: Some("openrouter/x/y"), effort: Some("low"), manual: Some(("AGENTS.md", "# M")), ..ask() });
        assert_eq!(builder.args.join(" "), "run --format json --dir /repo --model openrouter/x/y --variant low");
        assert_eq!(builder.env[0].1, r#"{"*":"deny","bash":"allow","external_directory":"allow","todowrite":"allow","webfetch":"allow","websearch":"allow","doom_loop":"deny"}"#);
        assert_eq!(builder.input, "The workspace's manual, AGENTS.md (given here: OpenCode reads no file of the repository by itself):\n\n# M\n\n---\n\nHello");
        let assistant = asks(&Ask { internet: Some((Level::Off, &[])), session: Some("ses_1"), ..ask() });
        assert!(assistant.env[0].1.contains(r#""webfetch":"deny","websearch":"deny""#) && assistant.args.contains(&"--session".to_owned()));
    }
}
