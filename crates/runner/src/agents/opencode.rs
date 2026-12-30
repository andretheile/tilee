//! OpenCode. It works with the keys of providers, which a person pastes at the page or puts in at a terminal; to sign out is to
//! remove them all. The program that the image has under its name gives it all that a workspace sets.
//!
//! It works with the server's own model, too, as an agent of its own: then the hub is its only provider, which it asks with
//! the key of the run, and nothing of the person's keys is in it.

use serde_json::{Value, json};
use tilee_rules::agents::{Agent, ErrorKind, ServedModel};
use tilee_rules::internet::Level;
use tilee_rules::said::Sentence;

use super::checked::{Checked, FileTools, Variables};
use super::cli::{Args, Ask, Asked, Call, Cli, Login, Manual, Method, Records, SignIn, Work};
use super::failures::kind_of_status;
use super::heard::{Heard, Reader, Wrong, text};
use super::screen::Screen;
use crate::said::say;
use crate::users::Output;

/// What the image has for its keys: it asks for one with questions at a terminal alone.
const KEYS: &str = "/opt/board/runner/exec/board-opencode-login";

pub const OPENCODE: Cli = Cli {
    agent: Agent::Opencode,
    program: "opencode",
    env: &[("NO_COLOR", "1")],
    internet: &[Level::Off, Level::Open],
    separation: 2,
    login: Some((Call::new("opencode", &["auth", "list"], 15), login)),
    models: None,
    sign_in: SignIn::Key(Call::new(KEYS, &["keep-key"], 30)),
    sign_out: Some(Call::new(KEYS, &["sign-out"], 30)),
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

/// The provider that the hub is for it.
const HUB: &str = "server";

pub const SERVER: Cli = Cli {
    agent: Agent::Server,
    login: None,
    sign_in: SignIn::None,
    sign_out: None,
    work: Work { asks: asks_the_server, reader: || Box::new(OfTheServer), ..OPENCODE.work },
    ..OPENCODE
};

fn asks_the_server(ask: &Ask<'_>) -> Asked {
    let mut asked = asks(ask);
    let Some((ServedModel { name, context, answer, key }, hub)) = ask.served else { return asked };
    let mut args = Args(asked.args);
    let model = format!("{HUB}/{}", &**name);
    args.option("--model", Some(&model));
    // Without one it has the model think of a title first, which nobody sees and everybody waits for.
    args.option("--title", ask.session.is_none().then_some("Tilee"));
    let of_model = json!({ "name": name, "tool_call": true, "limit": { "context": context, "output": answer } });
    // The hub says by itself that it is still there, and how long an answer may take.
    let options = json!({ "baseURL": format!("{hub}{}", ServedModel::AT), "apiKey": key, "timeout": false, "headerTimeout": false, "chunkTimeout": false });
    let provider = json!({ "npm": "@ai-sdk/openai-compatible", "name": Agent::Server.label(), "options": options, "models": { &**name: of_model } });
    let config = json!({ "enabled_providers": [HUB], "model": model, "small_model": model, "provider": { HUB: provider } });
    // Its commands get none of its own variables, so the key stays with it.
    asked.env.push(("OPENCODE_CONFIG_CONTENT", config.to_string()));
    Asked { args: args.0, ..asked }
}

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
                heard.has_failed(Wrong::of(kind, message.map_or_else(nameless, str::to_owned)));
            }
            _ => {}
        }
    }
}

/// The same with the server's own model, where the hub says what is wrong.
struct OfTheServer;

impl Reader for OfTheServer {
    fn line(&mut self, line: &Value, heard: &mut Heard) {
        if line["type"] == "error"
            && let Some(wrong) = refused(&line["error"])
        {
            heard.has_failed(wrong);
        }
        Lines.line(line, heard);
    }
}

/// What the hub refused, by its code. It is in the hub's answer, or in the last event of one that had begun.
fn refused(error: &Value) -> Option<Wrong> {
    let data = &error["data"];
    let read = |text: &Value| serde_json::from_str::<Value>(text.as_str()?).ok();
    let hubs = read(&data["responseBody"]).map(|body| body["error"].clone()).or_else(|| read(&data["message"])).filter(|hubs| hubs["message"].is_string())?;
    let (kind, message) = match (text(&hubs["code"]), text(&error["name"])) {
        ("model_away", _) => (ErrorKind::Unavailable, say!("run.server_ai.away")),
        ("model_computer_off", _) => (ErrorKind::Unavailable, say!("run.server_ai.off")),
        ("model_spent", _) => (ErrorKind::Unavailable, say!("run.server_ai.spent")),
        ("model_not_yours", _) => (ErrorKind::Unavailable, say!("run.server_ai.not_yours")),
        ("model_misconfigured", _) => (ErrorKind::Unavailable, say!("run.server_ai.misconfigured")),
        ("model_broke_off", _) => (ErrorKind::Crash, say!("run.server_ai.broke_off")),
        (_, "ContextOverflowError") => (ErrorKind::Crash, say!("run.server_ai.too_long")),
        _ => (ErrorKind::Crash, Sentence::plain(text(&hubs["message"]))),
    };
    Some(Wrong { kind: Some(kind), message })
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
        let wrong = Wrong::of(Some(ErrorKind::RateLimit), "slow down");
        let refused = error(json!({ "name": "APIError", "data": { "message": "slow down", "statusCode": 429 } }));
        assert_eq!(word(&[end, refused, error(json!({ "name": "UnknownError" }))]), Some(Err(wrong)));
        assert_eq!(word(&[error(json!({ "name": "ProviderAuthError" }))]), Some(Err(Wrong::of(Some(ErrorKind::Auth), "OpenCode reported an error (ProviderAuthError)"))));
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

    #[test]
    fn it_asks_the_hub_for_the_model_of_the_server() {
        let key = format!("bm_{}", "x".repeat(43));
        let model: ServedModel = serde_json::from_value(json!({ "name": "org/glimmer:30b", "context": 32_768, "answer": 8192, "key": key })).unwrap();
        let first = asks_the_server(&Ask { served: Some((&model, "http://hub:4400")), ..ask() });
        assert_eq!(first.args.join(" "), "run --format json --dir /repo --model server/org/glimmer:30b --title Tilee");
        let config: Value = first.env.iter().find(|(name, _)| *name == "OPENCODE_CONFIG_CONTENT").map(|(_, config)| serde_json::from_str(config).unwrap()).unwrap();
        // None of the person's own providers is asked, for a title either.
        assert_eq!((&config["enabled_providers"], &config["small_model"]), (&json!(["server"]), &json!("server/org/glimmer:30b")));
        let provider = &config["provider"]["server"];
        assert_eq!((&provider["options"]["baseURL"], &provider["options"]["apiKey"]), (&json!("http://hub:4400/api/model/v1"), &json!(key)));
        assert_eq!(provider["models"]["org/glimmer:30b"]["limit"], json!({ "context": 32_768, "output": 8192 }));
        let next = asks_the_server(&Ask { served: Some((&model, "http://hub:4400")), session: Some("ses_1"), ..ask() });
        assert_eq!(next.args.join(" "), "run --format json --dir /repo --session ses_1 --model server/org/glimmer:30b");
    }

    /// As 1.19.6 says them.
    #[test]
    fn what_the_hub_refuses_is_said_in_words_of_its_own() {
        let word = |error: Value| match hear(Box::new(OfTheServer), &[json!({ "type": "error", "error": error })]).1.word {
            Some(Err(Wrong { kind, message })) => (kind.unwrap(), message.said.map(|said| said.code), message.text),
            other => panic!("{other:?}"),
        };
        let refused = |name: &str, status: u16, code: &str| json!({ "name": name, "data": { "message": "no", "statusCode": status, "responseBody": json!({ "error": { "code": code, "message": "no" } }).to_string() } });
        let (kind, code, _) = word(refused("APIError", 403, "model_not_yours"));
        assert_eq!((kind, code.as_deref()), (ErrorKind::Unavailable, Some("run.server_ai.not_yours")));
        let (kind, code, _) = word(refused("APIError", 402, "model_spent"));
        assert_eq!((kind, code.as_deref()), (ErrorKind::Unavailable, Some("run.server_ai.spent")));
        // It does not say what was asked, and a new conversation may help.
        let (kind, code, _) = word(refused("ContextOverflowError", 400, "model_refused"));
        assert_eq!((kind, code.as_deref()), (ErrorKind::Crash, Some("run.server_ai.too_long")));
        assert_eq!(word(refused("APIError", 400, "model_refused")), (ErrorKind::Crash, None, "no".into()));
        let last = |code: &str| json!({ "name": "UnknownError", "data": { "message": json!({ "message": "no", "type": "server_error", "code": code }).to_string() } });
        let (kind, code, _) = word(last("model_away"));
        assert_eq!((kind, code.as_deref()), (ErrorKind::Unavailable, Some("run.server_ai.away")));
        // What is not the hub's is told as it is.
        let wrong = hear(Box::new(OfTheServer), &[json!({ "type": "error", "error": { "name": "UnknownError", "data": { "message": "fetch failed" } } })]).1.word;
        assert_eq!(wrong, Some(Err(Wrong::new("fetch failed"))));
    }
}
