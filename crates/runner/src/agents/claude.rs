//! Claude Code.

use std::iter::once;

use serde::Deserialize;
use serde_json::{Value, json};
use tilee_clock::Time;
use tilee_rules::agents::{Agent, ErrorKind};
use tilee_rules::internet::Level;
use tilee_rules::text::trim;

use super::checked::{Checked, FileTools, Variables};
use super::cli::{Args, Ask, Asked, By, Call, Cli, InTerminal, Login, Manual, Method, Records, SignIn, TO_END, Work, says};
use super::failures::{kind_in, kind_of_status};
use super::heard::{Heard, Reader, Wrong, text};
use crate::said::say;
use crate::users::Output;

pub const CLAUDE: Cli = Cli {
    agent: Agent::Claude,
    program: "claude",
    env: &[],
    internet: &[Level::Off, Level::Search, Level::Sites, Level::Open],
    separation: 1,
    login: Some((Call::new("claude", &["auth", "status", "--json"], 20), login)),
    models: None,
    sign_in: SignIn::Terminal(InTerminal {
        args: &["auth", "login", "--claudeai"],
        env: &[],
        page: &["/oauth/authorize"],
        // It ends by itself after a code that it does not take.
        by: By::Code { asks: |screen| says(screen, "paste code here"), refuses: |_| false },
        before: &[],
        worked: Some((|screen| says(screen, "login successful"), TO_END)),
        then: Some("\r"),
        hint: None,
    }),
    sign_out: Some(Call::new("claude", &["auth", "logout"], 30)),
    work: Work {
        asks,
        reader: || Box::<Lines>::default(),
        home: None,
        // Nothing of the repository's is read at all.
        refuses: &[],
        manual: Manual::WithEveryPrompt,
        can_be_kept_off: true,
        is_bridged: false,
        waits_for_login: None,
        shares: None,
        ends_well: false,
        names_have_levels: false,
    },
    // Those that it removes after 30 days itself (https://code.claude.com/docs/en/claude-directory, "Application data"). Its
    // memory of a project is beside them, and is no session's.
    records: Records {
        of_sessions: &[".claude/projects/*/*", ".claude/file-history/*", ".claude/tasks/*", ".claude/session-env/*", ".claude/debug/*"],
        removes_old_ones: true,
        of_starts: &[],
    },
    check: Checked {
        login: ".claude/.credentials.json",
        has_stand_in: false,
        files: FileTools::Own,
        opens_pages: true,
        vendor_opens_pages: false,
        tools: &[],
        workflow: None,
        variables: Variables::NONE,
        refuses,
    },
};

/// They reach out of the workspace without being a search or a page: to an address that the agent chooses, to another
/// session, or into the cloud.
const NEVER: [&str; 4] = ["Monitor", "RemoteTrigger", "SendMessage", "ShareOnboardingGuide"];

fn asks(ask: &Ask<'_>) -> Asked {
    let mut args = Args::of(&["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]);
    args.0.extend(Args::of(&["--permission-mode", "bypassPermissions", "--permission-prompts", "none", "--setting-sources", "user"]).0);
    if let Some((scheme, host)) = ask.own_mcp.and_then(|url| Some((url.scheme(), url.host_str()?))) {
        let settings = json!({ "deniedMcpServers": [{ "serverUrl": format!("{scheme}://{host}:*/*") }] });
        args.option("--settings", Some(&settings.to_string()));
    }
    let manual = ask.manual.map(|(file, manual)| {
        let whole = if ask.internet.is_some() { "in full, so there is no need to open it" } else { "CLAUDE.md imports it" };
        format!("The workspace's manual, {file} ({whole}):\n\n{manual}")
    });
    args.option("--append-system-prompt", manual.as_deref());
    args.option("--model", ask.model);
    args.option("--effort", ask.effort);
    let changes = ask.kept.iter().map(|path| format!("Edit(/{path}{})", if path.ends_with('/') { "**" } else { "" }));
    let reads = ask.hidden.iter().map(|folder| format!("Read(/{folder}/**)"));
    let tools: &[&str] = match ask.internet {
        None => &[],
        Some((Level::Off, _)) => &["WebFetch", "WebSearch"],
        Some((Level::Search, _)) => &["WebFetch"],
        // Which pages it may open is decided by the image's hook for them.
        Some((Level::Sites | Level::Open, _)) => &[],
    };
    let never = NEVER.iter().filter(|_| ask.internet.is_some());
    let denied: Vec<_> = changes.chain(reads).chain(tools.iter().chain(never).map(|&tool| tool.to_owned())).collect();
    if !denied.is_empty() {
        // It takes everything up to the next option.
        args.0.extend(once("--disallowedTools".to_owned()).chain(denied));
    }
    args.option("--resume", ask.session);
    // It would keep a memory of its own, where one kind of run leaves text for the other.
    Asked { args: args.0, input: ask.prompt.to_owned(), env: vec![("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1".to_owned())] }
}

/// A command that names a file which it must not read is refused before it runs, in the same words.
fn refuses(words: &str) -> bool {
    let words = words.to_ascii_lowercase();
    words.starts_with("permission to use ") && words.contains(" has been denied")
        || ["denied by your permission settings", "covered by a read deny rule", "was blocked by a deny rule"].iter().any(|said| words.contains(said))
}

/// The lines of its `stream-json`.
#[derive(Default)]
struct Lines {
    /// The message whose pieces come.
    message: String,
    /// What Anthropic's interface answered last instead of an answer.
    refused: Refused,
    /// What it answered to something that was tried again.
    retried: Refused,
    /// The account has nothing left, and gets something again then, if that is said.
    used_up: Option<Option<Time>>,
}

#[derive(Default)]
struct Refused {
    kind: Option<ErrorKind>,
    text: String,
}

impl Refused {
    fn by(code: &Value, status: &Value, text: String) -> Self {
        Self { kind: kind_of(code).or_else(|| kind_of_status(status)), text }
    }
}

impl Reader for Lines {
    fn line(&mut self, line: &Value, heard: &mut Heard) {
        // What a helper of its says and does is none of the run's words. The run says that it has one.
        if !line["parent_tool_use_id"].is_null() {
            return;
        }
        match text(&line["type"]) {
            "system" => match text(&line["subtype"]) {
                "init" => {
                    heard.is_in(&line["session_id"]);
                    heard.is_by(&line["model"]);
                }
                "api_retry" => self.retried = Refused::by(&line["error"], &line["error_status"], String::new()),
                _ => {}
            },
            "stream_event" => {
                let event = &line["event"];
                match text(&event["type"]) {
                    "message_start" => text(&event["message"]["id"]).clone_into(&mut self.message),
                    "content_block_delta" if event["delta"]["type"] == "text_delta" => {
                        heard.piece(&self.message, event["index"].as_u64().unwrap_or_default(), text(&event["delta"]["text"]));
                    }
                    _ => {}
                }
            }
            "assistant" => self.message(line, heard),
            "user" => {
                for block in blocks(&line["message"]).iter().filter(|block| block["type"] == "tool_result") {
                    let words = blocks(block).iter().map(|part| text(&part["text"])).collect::<Vec<_>>().join("\n");
                    let words = block["content"].as_str().unwrap_or(&words);
                    heard.has_used(text(&block["tool_use_id"]), if block["is_error"] == true { Err(words) } else { Ok(()) });
                }
            }
            "rate_limit_event" if line["rate_limit_info"]["status"] == "rejected" => {
                self.used_up = Some(time(&line["rate_limit_info"]["resetsAt"]).or(self.used_up.flatten()));
            }
            "result" => {
                heard.is_in(&line["session_id"]);
                if line["is_error"] != true && line["subtype"] == "success" {
                    heard.has_answered(text(&line["result"]));
                } else {
                    heard.has_failed(self.wrong(line));
                }
            }
            _ => {}
        }
    }
}

impl Lines {
    fn message(&mut self, line: &Value, heard: &mut Heard) {
        let message = &line["message"];
        let blocks = blocks(message);
        if !line["error"].is_null() {
            // It is made by Claude Code, and says what the interface did.
            let words = blocks.iter().map(|block| text(&block["text"])).collect::<Vec<_>>().join("\n");
            self.refused = Refused::by(&line["error"], &line["api_error_status"], trim(&words).to_owned());
            return;
        }
        heard.is_by(&message["model"]);
        heard.has_read(["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].map(|kind| &message["usage"][kind]));
        let id = text(&message["id"]);
        for (block, at) in blocks.iter().zip(0..) {
            match text(&block["type"]) {
                "text" => heard.whole(id, at, text(&block["text"])),
                "tool_use" | "server_tool_use" => heard.uses(text(&block["id"]), text(&block["name"]), &block["input"]),
                _ => {}
            }
        }
    }

    fn wrong(&self, result: &Value) -> Wrong {
        let Refused { kind, text: said } = &self.refused;
        let words = trim(text(&result["result"]));
        let errors = result["errors"].as_array().into_iter().flatten().filter_map(Value::as_str);
        let words: Vec<_> = once(if words.is_empty() { said } else { words }).chain(errors).filter(|words| !words.is_empty()).collect();
        let mut message = if words.is_empty() { "Claude reported an error".to_owned() } else { words.join(" ") };
        let kind = kind.or_else(|| kind_of_status(&result["api_error_status"])).or_else(|| kind_of(&result["api_error_type"]));
        let kind = kind.or_else(|| kind_in(&message)).or_else(|| kind_in(said)).or(self.used_up.map(|_| ErrorKind::RateLimit));
        let kind = kind.or(self.retried.kind.filter(|_| result["terminal_reason"] == "api_error"));
        if let (Some(ErrorKind::RateLimit), Some(Some(again))) = (kind, self.used_up) {
            message = format!("{message} (resets at {again})");
        }
        Wrong::of(kind, message)
    }
}

/// What a message, or a part of one, consists of.
fn blocks(message: &Value) -> &[Value] {
    message["content"].as_array().map(Vec::as_slice).unwrap_or_default()
}

/// The codes of the interface, and Claude Code's own.
fn kind_of(code: &Value) -> Option<ErrorKind> {
    match text(code) {
        "authentication_failed" | "oauth_org_not_allowed" | "account_on_hold" | "cloud_credential_error" | "authentication_error" | "permission_error" => Some(ErrorKind::Auth),
        "rate_limit" | "overloaded" | "billing_error" | "rate_limit_error" | "overloaded_error" => Some(ErrorKind::RateLimit),
        _ => None,
    }
}

/// A moment in seconds, in milliseconds or as a text.
fn time(at: &Value) -> Option<Time> {
    const NO_SECONDS: f64 = 1e12;
    let of_number = || at.as_f64().map(|at| Time((if at < NO_SECONDS { at * 1000.0 } else { at }) as i64));
    of_number().or_else(|| text(at).parse().ok())
}

fn login(said: &Output) -> Option<Login> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Status {
        logged_in: bool,
        #[serde(default)]
        auth_method: Option<String>,
        #[serde(default)]
        login_expires_at: Option<String>,
    }
    let status: Status = serde_json::from_slice(&said.out).ok()?;
    if !status.logged_in {
        return Some(Login::none(say!("agent.not_signed_in")));
    }
    let by = status.auth_method.as_deref();
    let method = match by {
        Some("claude.ai" | "oauth_token") => Some(Method::Subscription),
        Some("api_key" | "api_key_helper") => Some(Method::ApiKey),
        _ => None,
    };
    Some(Login {
        expires_at: status.login_expires_at.and_then(|at| at.parse().ok()),
        detail: (by == Some("oauth_token")).then(|| say!("agent.long_lived_token")),
        ..Login::there(method)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::cli::tests::ask;
    use crate::agents::heard::{End, Event};
    use crate::agents::tests::said;

    #[test]
    fn its_status_says_how_and_until_when() {
        let read = |out: &str| login(&said(0, out)).map(|login| (login.signed_in, login.method, login.expires_at.map(|at| at.to_string()), login.detail.map(|detail| detail.text)));
        let subscription = read(r#"{ "loggedIn": true, "authMethod": "claude.ai", "email": "a@b.example", "loginExpiresAt": "2030-01-01T00:00:00.000Z" }"#);
        assert_eq!(subscription, Some((Some(true), Some(Method::Subscription), Some("2030-01-01T00:00:00.000Z".into()), None)));
        let token = read(r#"{ "loggedIn": true, "authMethod": "oauth_token", "loginExpiresAt": null }"#).unwrap();
        assert_eq!((token.1, token.3.unwrap()), (Some(Method::Subscription), "Signed in with a long-lived key from the environment.".into()));
        assert_eq!(read(r#"{ "loggedIn": true, "authMethod": "api_key" }"#).unwrap().1, Some(Method::ApiKey));
        assert_eq!(read(r#"{ "loggedIn": false }"#).unwrap().0, Some(false));
        assert_eq!([read(""), read("[]"), read(r#"{ "loggedIn": "yes" }"#)], [None, None, None]);
    }

    fn hear(lines: &[Value]) -> (Vec<Event>, End) {
        crate::agents::heard::hear(Box::<Lines>::default(), lines)
    }

    fn piece(index: u64, text: &str) -> Value {
        json!({ "type": "stream_event", "event": { "type": "content_block_delta", "index": index, "delta": { "type": "text_delta", "text": text } } })
    }

    fn message(id: &str, content: Value) -> Value {
        json!({ "type": "assistant", "message": { "id": id, "model": "claude-opus-5-6", "content": content } })
    }

    #[test]
    fn its_words_come_once_in_pieces_or_whole() {
        let (events, end) = hear(&[
            json!({ "type": "system", "subtype": "init", "session_id": "s-1", "model": "opus" }),
            json!({ "type": "stream_event", "event": { "type": "message_start", "message": { "id": "m1" } } }),
            piece(0, "Let me "),
            piece(0, "look."),
            message("m1", json!([{ "type": "text", "text": "Let me look." }])),
            message("m1", json!([{ "type": "tool_use", "id": "t1", "name": "Read", "input": { "file_path": "/repo/board.json" } }])),
            // A helper's.
            json!({ "type": "assistant", "parent_tool_use_id": "t1", "message": { "id": "m9", "content": [{ "type": "text", "text": "No." }] } }),
            json!({ "type": "assistant", "message": { "id": "m2", "usage": { "input_tokens": 2, "cache_read_input_tokens": 30, "cache_creation_input_tokens": 4, "output_tokens": 5 }, "content": [{ "type": "text", "text": "Done." }] } }),
            json!({ "type": "result", "subtype": "success", "is_error": false, "result": "", "session_id": "s-2" }),
        ]);
        let says = |text: &str| Event::Says(text.into());
        assert_eq!(events, [says("Let me "), says("look."), Event::Does(say!("activity.reading", what = "board.json")), says("\n\nDone.")]);
        assert_eq!((end.word, end.session.as_deref(), end.model.as_deref()), (Some(Ok("Done.".into())), Some("s-2"), Some("claude-opus-5-6")));
        assert_eq!(end.context, Some(36));
    }

    #[test]
    fn why_it_has_no_answer() {
        let wrong = |lines: &[Value]| hear(lines).1.word.unwrap().unwrap_err();
        let failed = |more: Value| {
            let mut result = json!({ "type": "result", "subtype": "error_during_execution", "is_error": true });
            result.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            result
        };
        let refused = |code: &str| json!({ "type": "assistant", "error": code, "message": { "content": [{ "type": "text", "text": "API Error" }] } });
        assert_eq!(wrong(&[refused("authentication_failed"), failed(json!({}))]), Wrong::of(Some(ErrorKind::Auth), "API Error"));
        assert_eq!(wrong(&[failed(json!({ "result": "You've hit your limit", "errors": ["again"] }))]).message.text, "You've hit your limit again");
        assert_eq!(wrong(&[failed(json!({ "api_error_status": 529 }))]), Wrong::of(Some(ErrorKind::RateLimit), "Claude reported an error"));
        let used_up = |at: Value| json!({ "type": "rate_limit_event", "rate_limit_info": { "status": "rejected", "resetsAt": at } });
        for at in [json!(1_900_000_000), json!("2030-03-17T17:46:40.000Z")] {
            assert_eq!(wrong(&[used_up(at), failed(json!({}))]).message.text, "Claude reported an error (resets at 2030-03-17T17:46:40.000Z)");
        }
        let retried = json!({ "type": "system", "subtype": "api_retry", "error": "overloaded", "error_status": 529 });
        assert_eq!(wrong(&[retried.clone(), failed(json!({ "terminal_reason": "api_error" }))]).kind, Some(ErrorKind::RateLimit));
        assert_eq!(wrong(&[retried, failed(json!({}))]).kind, None);
        assert_eq!(hear(&[message("m", json!([]))]).1.word, None);
    }

    #[test]
    fn what_a_run_may_do_is_in_its_arguments() {
        let ask = Ask { effort: Some("high"), ..ask() };
        let builder = asks(&ask);
        assert_eq!(
            builder.args[..13].join(" "),
            "-p --output-format stream-json --verbose --include-partial-messages --permission-mode bypassPermissions --permission-prompts none --setting-sources user --effort high"
        );
        assert_eq!((builder.args.len(), builder.input.as_str()), (13, "Hello"));
        let (kept, url) = (["/repo/widgets/".to_owned(), "/repo/board.json".to_owned()], "https://tilee.example/api/mcp".parse().unwrap());
        let assistant = asks(&Ask {
            internet: Some((Level::Search, &[])),
            kept: &kept,
            hidden: Some("/tmp/board/builder"),
            session: Some("s-1"),
            own_mcp: Some(&url),
            manual: Some(("ASSISTANT.md", "# M")),
            ..ask
        });
        let after = |option: &str| &assistant.args[assistant.args.iter().position(|arg| arg == option).unwrap() + 1..];
        assert_eq!(after("--settings")[0], r#"{"deniedMcpServers":[{"serverUrl":"https://tilee.example:*/*"}]}"#);
        assert_eq!(after("--append-system-prompt")[0], "The workspace's manual, ASSISTANT.md (in full, so there is no need to open it):\n\n# M");
        let builder = asks(&Ask { manual: Some(("AGENTS.md", "# M")), ..ask });
        assert!(builder.args.contains(&"The workspace's manual, AGENTS.md (CLAUDE.md imports it):\n\n# M".to_owned()));
        let denied = [
            "Edit(//repo/widgets/**)",
            "Edit(//repo/board.json)",
            "Read(//tmp/board/builder/**)",
            "WebFetch",
            "Monitor",
            "RemoteTrigger",
            "SendMessage",
            "ShareOnboardingGuide",
            "--resume",
            "s-1",
        ];
        assert_eq!(after("--disallowedTools"), denied);
    }
}
