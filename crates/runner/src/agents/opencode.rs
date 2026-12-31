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
    login: Some((Call::new("opencode", &["auth", "list", "--standalone", "--format", "json"], 15), login)),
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
    // Seen with 2.6.7: it has all of its sessions in one database, which no sweep takes apart.
    records: Records { of_sessions: &[], removes_old_ones: false, of_starts: &[] },
    check: Checked {
        login: ".local/share/opencode/opencode.db",
        has_stand_in: false,
        files: FileTools::None,
        opens_pages: true,
        vendor_opens_pages: false,
        tools: &[],
        workflow: None,
        variables: Variables {
            begin: &["OPENCODE_"],
            known: &[
                "OPENCODE_CONFIG_CONTENT",
                "OPENCODE_SESSION_ID",
                "OPENCODE_TERMINAL",
                "OPENCODE_DISABLE_PROJECT_CONFIG",
                "OPENCODE_DISABLE_CLAUDE_CODE",
                "OPENCODE_DISABLE_MODELS_FETCH",
                "OPENCODE_DISABLE_AUTOUPDATE",
                "OPENCODE_DISABLE_FREE_MODELS",
                "OPENCODE_DISABLE_FILEWATCHER",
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
    let Some((ServedModel { name, context, answer, key }, hub)) = ask.served else { return asks(ask) };
    let model = format!("{HUB}/{}", &**name);
    let capabilities = json!({ "tools": true, "input": ["text"], "output": ["text"] });
    let of_model = json!({ "modelID": name, "name": name, "limit": { "context": context, "output": answer }, "capabilities": capabilities });
    // The hub says by itself that it is still there, and how long an answer may take.
    let settings = json!({ "baseURL": format!("{hub}{}", ServedModel::AT), "apiKey": key, "timeout": false, "headerTimeout": false, "chunkTimeout": false });
    let provider = json!({ "name": Agent::Server.label(), "package": "@opencode/ai/providers/openai-compatible", "settings": settings, "models": { &**name: of_model } });
    let uses = |provider: &str, may: &str| json!({ "action": "provider.use", "resource": provider, "effect": may });
    let more = json!({ "policies": [uses("*", "deny"), uses(HUB, "allow")], "providers": { HUB: provider } });
    asks_with(&Ask { model: Some(&model), ..*ask }, more)
}

fn asks(ask: &Ask<'_>) -> Asked {
    asks_with(ask, json!({}))
}

/// What a run is asked, with `config` as the settings that it has beside the image's.
fn asks_with(ask: &Ask<'_>, mut config: Value) -> Asked {
    // Its server is one of its own, which ends with it.
    let mut args = Args::of(&["run", "--standalone", "--format", "json"]);
    args.option("--session", ask.session);
    // A level is a part of the model's name. It refuses one alone, and then the run goes without it.
    let model = ask.effort.map(|effort| format!("{}#{effort}", ask.model.unwrap_or_default()));
    args.option("--model", model.as_deref().or(ask.model));
    // Without one it has the model think of a title first, which nobody sees and everybody waits for.
    args.option("--title", ask.session.is_none().then_some("Tilee"));
    let web = if ask.level() == Level::Open { "allow" } else { "deny" };
    // The last rule that fits decides, so the one for everything is the first.
    let rules = [
        ("*", "deny"),
        ("shell", "allow"),
        // A command names a folder outside of the repository. The rights of the user that runs it decide.
        ("external_directory", "allow"),
        ("todowrite", "allow"),
        ("webfetch", web),
        ("websearch", web),
    ];
    config["permissions"] = rules.iter().map(|(what, may)| json!({ "action": what, "resource": "*", "effect": may })).collect();
    let manual =
        ask.manual.map(|(file, manual)| format!("The workspace's manual, {file} (given here: OpenCode reads no file of the repository by itself):\n\n{manual}\n\n---\n\n"));
    // Its commands get none of its own variables, so the key in it stays with it.
    Asked { args: args.0, input: manual.unwrap_or_default() + ask.prompt, env: vec![("OPENCODE_CONFIG_CONTENT", config.to_string())] }
}

/// The lines of its events in JSON.
struct Lines;

impl Reader for Lines {
    fn line(&mut self, line: &Value, heard: &mut Heard) {
        let part = &line["part"];
        heard.is_in(&line["sessionID"]);
        heard.is_in(&part["sessionID"]);
        match text(&line["type"]) {
            "step_start" => heard.goes_on(),
            "text" => heard.whole(text(&part["id"]), 0, text(&part["text"])),
            "tool_use" => {
                let (call, state) = (text(&part["id"]), &part["state"]);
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
            // Before it tries once more, it says "retry" with the same in it.
            "error" => {
                let error = &line["error"];
                let kind = text(&error["type"]);
                let message = match (text(&error["message"]), kind) {
                    ("", "") => "OpenCode reported an error".into(),
                    ("", kind) => format!("OpenCode reported an error ({kind})"),
                    (message, _) => message.to_owned(),
                };
                let kind = match kind {
                    "provider.auth" => Some(ErrorKind::Auth),
                    "provider.rate-limit" | "provider.quota" => Some(ErrorKind::RateLimit),
                    _ => kind_of_status(&error["status"]),
                };
                heard.has_failed(Wrong::of(kind, message));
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

/// What the hub refused, by its code: in its answer, or in the last event of one that had begun.
fn refused(error: &Value) -> Option<Wrong> {
    /// What the programs that have a model say of a conversation that has grown longer than it reads.
    const TOO_LONG: [&str; 3] = ["context size", "context length", "context window"];
    let said: Value = serde_json::from_str(error["response"]["body"].as_str()?).ok()?;
    let message = said["error"]["message"].as_str()?;
    let (kind, message) = match text(&said["error"]["code"]) {
        "model_away" => (ErrorKind::Unavailable, say!("run.server_ai.away")),
        "model_computer_off" => (ErrorKind::Unavailable, say!("run.server_ai.off")),
        "model_spent" => (ErrorKind::Unavailable, say!("run.server_ai.spent")),
        "model_not_yours" => (ErrorKind::Unavailable, say!("run.server_ai.not_yours")),
        "model_misconfigured" => (ErrorKind::Unavailable, say!("run.server_ai.misconfigured")),
        "model_broke_off" => (ErrorKind::Crash, say!("run.server_ai.broke_off")),
        _ if TOO_LONG.iter().any(|words| message.contains(words)) => (ErrorKind::Crash, say!("run.server_ai.too_long")),
        _ => (ErrorKind::Crash, Sentence::plain(message)),
    };
    Some(Wrong { kind: Some(kind), message })
}

/// It names the providers that it is connected with, each by its keys or by a variable of its environment.
fn login(said: &Output) -> Option<Login> {
    let providers: Vec<Value> = serde_json::from_slice(&said.out).ok().filter(|_| said.exit == 0)?;
    let has_key = providers.iter().filter_map(|provider| provider["connections"].as_array()).flatten().any(|connection| connection["type"] == "credential");
    Some(if has_key { Login::there(Some(Method::ApiKey)) } else { Login::none(say!("agent.opencode.no_key")) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::cli::tests::ask;
    use crate::agents::heard::hear;
    use crate::agents::tests::said;

    #[test]
    fn its_list_says_whether_it_has_a_key() {
        let read = |exit, out: &str| login(&said(exit, out)).map(|login| login.signed_in);
        let list =
            |kind: &str| json!([{ "id": "openrouter", "name": "OpenRouter", "connections": [{ "type": kind, "id": "cred_1", "label": "API key", "method": "key" }] }]).to_string();
        assert_eq!([read(0, &list("credential")), read(0, &list("env")), read(0, "[]\n")], [Some(Some(true)), Some(Some(false)), Some(Some(false))]);
        assert_eq!([read(1, &list("credential")), read(0, "")], [None, None]);
    }

    #[test]
    fn its_lines_are_its_words_and_what_it_does() {
        let line = |kind: &str, part: Value| json!({ "type": kind, "sessionID": "ses_1", "part": part });
        let lines = [
            line("step_start", json!({})),
            line("text", json!({ "id": "p1", "text": "I will." })),
            line("tool_use", json!({ "id": "t", "tool": "shell", "state": { "input": { "command": "ls" } } })),
            line("step_finish", json!({ "reason": "tool-calls", "tokens": { "input": 9, "output": 2, "cache": { "read": 0, "write": 0 } } })),
            line("step_start", json!({})),
            line("text", json!({ "id": "p2", "text": "Done." })),
        ];
        assert_eq!(hear(Box::new(Lines), &lines).1.word, None);
        let end = line("step_finish", json!({ "reason": "stop", "tokens": { "input": 3, "output": 2, "cache": { "read": 9, "write": 1 } } }));
        let (events, heard) = hear(Box::new(Lines), &[&lines[..], std::slice::from_ref(&end)].concat());
        assert_eq!((events.len(), heard.said.as_str(), heard.word), (3, "I will.\n\nDone.", Some(Ok("Done.".into()))));
        assert_eq!((heard.session.as_deref(), heard.context), (Some("ses_1"), Some(13)));

        let word = |lines: &[Value]| hear(Box::new(Lines), lines).1.word;
        assert_eq!(word(&[end.clone(), line("step_start", json!({}))]), None);
        let error = |error: Value| json!({ "type": "error", "error": error });
        let slow = json!({ "type": "provider.internal", "message": "slow down", "status": 429 });
        let again = json!({ "type": "retry", "sessionID": "ses_1", "attempt": 2, "error": slow });
        assert_eq!(word(&[again, line("text", json!({ "id": "p3", "text": "Yes." })), end.clone()]), Some(Ok("Yes.".into())));
        let wrong = Wrong::of(Some(ErrorKind::RateLimit), "slow down");
        assert_eq!(word(&[end, error(slow), error(json!({ "type": "unknown" }))]), Some(Err(wrong)));
        assert_eq!(word(&[error(json!({ "type": "provider.auth" }))]), Some(Err(Wrong::of(Some(ErrorKind::Auth), "OpenCode reported an error (provider.auth)"))));
        let refused = "Model unavailable: openrouter/x/y";
        assert_eq!(word(&[error(json!({ "type": "provider.no-route", "message": refused }))]), Some(Err(Wrong::new(refused))));
    }

    fn config(asked: &Asked) -> Value {
        assert_eq!(asked.env.iter().map(|(name, _)| *name).collect::<Vec<_>>(), ["OPENCODE_CONFIG_CONTENT"]);
        serde_json::from_str(&asked.env[0].1).unwrap()
    }

    /// Its rules in their order.
    fn rules(asked: &Asked) -> String {
        let rules = config(asked)["permissions"].as_array().unwrap().iter().map(|rule| format!("{}:{}", text(&rule["action"]), text(&rule["effect"]))).collect::<Vec<_>>();
        rules.join(" ")
    }

    #[test]
    fn what_a_run_may_do_is_in_its_arguments() {
        let builder = asks(&Ask { model: Some("openrouter/x/y"), effort: Some("low"), manual: Some(("AGENTS.md", "# M")), ..ask() });
        assert_eq!(builder.args.join(" "), "run --standalone --format json --model openrouter/x/y#low --title Tilee");
        assert_eq!(rules(&builder), "*:deny shell:allow external_directory:allow todowrite:allow webfetch:allow websearch:allow");
        assert_eq!(builder.input, "The workspace's manual, AGENTS.md (given here: OpenCode reads no file of the repository by itself):\n\n# M\n\n---\n\nHello");
        let assistant = asks(&Ask { internet: Some((Level::Off, &[])), session: Some("ses_1"), ..ask() });
        assert!(rules(&assistant).ends_with("webfetch:deny websearch:deny"));
        assert_eq!(assistant.args.join(" "), "run --standalone --format json --session ses_1");
        // It has a level of a model alone.
        assert_eq!(asks(&Ask { effort: Some("low"), ..ask() }).args[4..6], ["--model", "#low"]);
    }

    #[test]
    fn it_asks_the_hub_for_the_model_of_the_server() {
        let key = format!("bm_{}", "x".repeat(43));
        let model: ServedModel = serde_json::from_value(json!({ "name": "org/glimmer:30b", "context": 32_768, "answer": 8192, "key": key })).unwrap();
        let first = asks_the_server(&Ask { served: Some((&model, "http://hub:4400")), ..ask() });
        assert_eq!(first.args.join(" "), "run --standalone --format json --model server/org/glimmer:30b --title Tilee");
        assert!(rules(&first).starts_with("*:deny shell:allow"));
        let config = config(&first);
        // None of the person's own providers is asked.
        let uses = |provider: &str, may: &str| json!({ "action": "provider.use", "resource": provider, "effect": may });
        assert_eq!(config["policies"], json!([uses("*", "deny"), uses("server", "allow")]));
        let provider = &config["providers"]["server"];
        assert_eq!((&provider["settings"]["baseURL"], &provider["settings"]["apiKey"]), (&json!("http://hub:4400/api/model/v1"), &json!(key)));
        assert_eq!(provider["models"]["org/glimmer:30b"]["limit"], json!({ "context": 32_768, "output": 8192 }));
        let next = asks_the_server(&Ask { served: Some((&model, "http://hub:4400")), session: Some("ses_1"), ..ask() });
        assert_eq!(next.args.join(" "), "run --standalone --format json --session ses_1 --model server/org/glimmer:30b");
    }

    /// As 2.6.7 says them.
    #[test]
    fn what_the_hub_refuses_is_said_in_words_of_its_own() {
        let word = |error: Value| match hear(Box::new(OfTheServer), &[json!({ "type": "error", "error": error })]).1.word {
            Some(Err(Wrong { kind, message })) => (kind, message.said.map(|said| said.code), message.text),
            other => panic!("{other:?}"),
        };
        let refused = |status: u16, code: &str, message: &str| {
            let (kind, body) = (if status == 403 { "provider.auth" } else { "provider.invalid-request" }, json!({ "error": { "code": code, "message": message } }));
            word(json!({ "type": kind, "message": message, "status": status, "response": { "body": body.to_string() } }))
        };
        for (status, code, said) in [
            (403, "model_not_yours", "not_yours"),
            (402, "model_spent", "spent"),
            (424, "model_computer_off", "off"),
            (409, "model_misconfigured", "misconfigured"),
            // In the answer itself.
            (200, "model_away", "away"),
        ] {
            let (kind, word, _) = refused(status, code, "no");
            assert_eq!((kind, word), (Some(ErrorKind::Unavailable), Some(format!("run.server_ai.{said}"))));
        }
        let (kind, code, _) = refused(200, "model_broke_off", "no");
        assert_eq!((kind, code.as_deref()), (Some(ErrorKind::Crash), Some("run.server_ai.broke_off")));
        // A new conversation may help.
        let (kind, code, _) = refused(400, "model_refused", "the request (70000 tokens) exceeds the available context size (65536 tokens), try increasing it");
        assert_eq!((kind, code.as_deref()), (Some(ErrorKind::Crash), Some("run.server_ai.too_long")));
        assert_eq!(refused(400, "model_refused", "no"), (Some(ErrorKind::Crash), None, "no".into()));
        // What is not the hub's is told as it is.
        assert_eq!(word(json!({ "type": "provider.transport", "message": "fetch failed" })), (None, None, "fetch failed".into()));
    }
}
