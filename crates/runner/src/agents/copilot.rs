//! GitHub Copilot CLI.

use std::collections::BTreeSet;
use std::path::Path;

use serde_json::Value;
use tilee_rules::agents::{Agent, ErrorKind};
use tilee_rules::internet::Level;
use tilee_rules::said::Sentence;

use super::checked::{Checked, FileTools, Variables};
use super::cli::{Args, Ask, Asked, By, Call, Cli, Login, Manual, Records, SignIn, TO_END, Work, says};
use super::failures::kind_in;
use super::heard::{Heard, Reader, Wrong, text};
use crate::said::say;

pub const COPILOT: Cli = Cli {
    agent: Agent::Copilot,
    program: "copilot",
    env: &[("COPILOT_AUTO_UPDATE", "false"), ("COPILOT_DISABLE_LOGIN_SHELL_ENV", "1"), ("USE_TGREP", "false"), ("COPILOT_TELEMETRY_DISABLED", "true"), ("NO_COLOR", "1")],
    internet: &[Level::Off, Level::Search, Level::Sites, Level::Open],
    separation: 1,
    login: (Call::new("/opt/board/runner/exec/board-copilot-login", &["status"], 20), |said| Login::of_file(said, unknown)),
    models: None,
    sign_in: Some(SignIn {
        args: &["login", "--device-code"],
        env: &[],
        page: &["/login/device"],
        by: By::Device(code),
        // A plain file is where the login of every agent is in a workspace.
        before: &[(|screen| says(screen, "store token in plaintext config file?"), "y\r")],
        worked: Some((|screen| screen.lines().any(|line| line.trim_start().starts_with("Signed in successfully as ")), TO_END)),
        then: None,
        hint: Some(|| say!("login.hint.copilot")),
    }),
    sign_out: Some(Call::new("/opt/board/runner/exec/board-copilot-login", &["sign-out"], 30)),
    work: Work {
        asks,
        reader: || Box::<Lines>::default(),
        home: Some("/opt/board/runner/exec/board-copilot-home"),
        // It starts the language servers of this one as itself, also in a folder that nobody has told it to trust.
        refuses: &[".github/lsp.json"],
        manual: Manual::Never,
        can_be_kept_off: true,
        is_bridged: false,
        waits_for_login: None,
        shares: None,
        ends_well: false,
        names_have_levels: false,
    },
    // Seen with 1.0.116.
    records: Records { of_sessions: &[".copilot/session-state/*"], removes_old_ones: false, of_starts: &[".copilot/logs/*"] },
    check: Checked {
        login: ".copilot/config.json",
        has_stand_in: false,
        files: FileTools::Own,
        opens_pages: true,
        vendor_opens_pages: true,
        tools: &[],
        workflow: None,
        variables: Variables::NONE,
        // Outside of its folders it would ask its person, and there is none.
        refuses: |words| words.contains("was denied due to the following rules") || words.starts_with("Permission denied because no interactive user response was available"),
    },
};

/// Everybody's files of the workspace, which its own tools may use beside the repository.
const FILES: &str = "/files";
/// Its own tools must not touch these, whoever runs it.
const DENIED: [&str; 7] = ["read(/home/**)", "write(/home/**)", "read(/root/**)", "write(/root/**)", "read(/proc/**)", "write(/proc/**)", "write(/**/.git/**)"];

fn asks(ask: &Ask<'_>) -> Asked {
    let mut args = Args::of(&["--output-format", "json", "--stream", "on", "--allow-tool=shell", "--allow-tool=write", "--allow-tool=read", "--no-ask-user"]);
    args.0.extend(Args::of(&["--no-auto-update", "--sync-session=off", "--disable-client-telemetry", "--no-color", "--bash-env=off"]).0);
    // It does not start with a folder that is not there.
    args.option("--add-dir", Path::new(FILES).is_dir().then_some(FILES));
    let hidden = ask.hidden.iter().map(|folder| format!("read({folder}/**)"));
    let kept = ask.kept.iter().map(|path| format!("write({path}{})", if path.ends_with('/') { "**" } else { "" }));
    for rule in DENIED.map(str::to_owned).into_iter().chain(hidden).chain(kept) {
        args.option("--deny-tool", Some(&rule));
    }
    // It would run the JavaScript of a workflow by itself, as its own user.
    let mut without = vec!["dynamic_workflows_manage", "run_dynamic_workflow"];
    let level = ask.level();
    if level == Level::Off {
        without.extend(["web_fetch", "semantic_code_search"]);
        args.add("--disable-builtin-mcps");
    } else {
        args.0.extend(Args::of(&["--add-github-mcp-tool=web_search", "--allow-tool=github-mcp-server(web_search)", "--disable-mcp-server=githubiq"]).0);
    }
    match (level, ask.internet) {
        (Level::Search, _) => without.push("web_fetch"),
        (Level::Sites, Some((_, sites))) => {
            // A site and its subdomains are two for it.
            let hosts: BTreeSet<_> = sites.iter().flat_map(|site| [Some(&**site), site.strip_prefix("*.")]).flatten().collect();
            args.0.extend(hosts.into_iter().map(|host| format!("--allow-url={host}")));
        }
        (Level::Open, _) => args.add("--allow-all-urls"),
        _ => {}
    }
    args.option("--excluded-tools", Some(&without.join(",")));
    args.option("--model", ask.model);
    args.option("--reasoning-effort", ask.effort);
    if ask.is_check {
        args.add("--no-custom-instructions");
    }
    match ask.session {
        Some(session) => args.add(format!("--resume={session}")),
        None => args.option("--session-id", Some(&new_name())),
    }
    Asked { args: args.0, input: ask.prompt.to_owned(), env: Vec::new() }
}

/// A random UUID, the only form of a name that it takes for a new session.
fn new_name() -> String {
    let mut random = [0; 16];
    // Without any, it refuses the name that it has used already.
    let _ = aws_lc_rs::rand::fill(&mut random);
    let random = u128::from_be_bytes(random) & !(0xf << 76 | 0x3 << 62) | 0x4 << 76 | 0x2 << 62;
    let name = format!("{random:032x}");
    [&name[..8], &name[8..12], &name[12..16], &name[16..20], &name[20..]].join("-")
}

/// The lines of its events in JSON.
#[derive(Default)]
struct Lines {
    is_in_trouble: bool,
}

impl Reader for Lines {
    fn line(&mut self, line: &Value, heard: &mut Heard) {
        let data = &line["data"];
        // What a helper of its says and does is none of the run's words.
        let is_own = [&line["agentId"], &data["parentToolCallId"]].iter().all(|helper| text(helper).is_empty());
        match text(&line["type"]) {
            "session.start" | "session.resume" => {
                heard.is_in(&data["sessionId"]);
                heard.is_by(&data["selectedModel"]);
            }
            "session.model_change" => heard.is_by(&data["newModel"]),
            "assistant.message_delta" if is_own => heard.piece(text(&data["messageId"]), 0, text(&data["deltaContent"])),
            "assistant.message" if is_own => {
                heard.is_by(&data["model"]);
                heard.whole(text(&data["messageId"]), 0, text(&data["content"]));
            }
            "assistant.turn_end" if is_own => heard.is_by(&data["model"]),
            "tool.execution_start" if is_own => heard.uses(text(&data["toolCallId"]), text(&data["toolName"]), &data["arguments"]),
            "tool.execution_complete" => {
                heard.has_used(text(&data["toolCallId"]), if data["success"] == true { Ok(()) } else { Err(text(&data["error"]["message"])) });
            }
            "session.error" => {
                self.is_in_trouble = true;
                heard.is_in_trouble(wrong(text(&data["errorType"]), text(&data["message"])));
            }
            "result" => {
                heard.is_in(&line["sessionId"]);
                // Of one that did not end well, what went wrong is said before, or beside.
                if line["exitCode"] == 0 && !self.is_in_trouble { heard.has_answered("") } else { heard.has_ended() }
            }
            _ => {}
        }
    }
}

/// It may be that an organisation does not let its people use the CLI. The hub knows that by these words.
const POLICY: &str = "Access denied by policy settings";

fn wrong(kind: &str, message: &str) -> Wrong {
    let name = if kind.is_empty() { "unknown" } else { kind };
    let mut message = if message.is_empty() { format!("GitHub Copilot reported an error ({name})") } else { message.to_owned() };
    let mut is_policy = says(&message, "access denied by policy");
    if matches!(kind, "policy" | "authorization") && !is_policy {
        message = format!("{POLICY}: {message}");
        is_policy = true;
    }
    let is_signed_out = ["no authentication information found", "token may be invalid, expired", "classic personal access tokens"].iter().any(|words| says(&message, words));
    let kind = match kind {
        "authentication" => Some(ErrorKind::Auth),
        "quota" | "rate_limit" => Some(ErrorKind::RateLimit),
        _ if is_policy || is_signed_out => Some(ErrorKind::Auth),
        _ => kind_in(&message),
    };
    Wrong { kind, message }
}

fn unknown(why: &str) -> Sentence {
    match why {
        "link" => say!("agent.copilot.link"),
        "not-own" => say!("agent.copilot.not_own"),
        "user-without-token" => say!("agent.copilot.user_without_token"),
        _ => say!("agent.copilot.unknown"),
    }
}

/// `… enter one-time code: ABCD-1234`.
fn code(screen: &str) -> Option<String> {
    let words: Vec<_> = screen.split_ascii_whitespace().collect();
    let codes = words.windows(2).filter(|two| two[0].trim_end_matches(':').eq_ignore_ascii_case("code"));
    let is_half = |half: &str| half.len() == 4 && half.bytes().all(|b| b.is_ascii_alphanumeric());
    let whole = |word: &str| word.split_once('-').is_some_and(|(one, two)| is_half(one) && is_half(two));
    codes.map(|two| two[1].trim_end_matches(['.', ','])).find(|word| whole(word)).map(str::to_ascii_uppercase)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::agents::cli::tests::ask;
    use crate::agents::heard::hear;

    #[test]
    fn its_code_is_beside_the_word_for_it() {
        assert_eq!(code("To authenticate, visit https://github.com/login/device and enter code ABCD-12e4.").as_deref(), Some("ABCD-12E4"));
        assert_eq!(code("First copy, then enter the one-time code:\n  WDJB-MJHT\n").as_deref(), Some("WDJB-MJHT"));
        assert_eq!([code("enter code ABCD-12"), code("see ABCD-1234"), code("the code for it")], [None, None, None]);
    }

    #[test]
    fn its_lines_are_its_words_and_what_it_does() {
        let line = |kind: &str, data: Value| json!({ "type": kind, "data": data });
        let start = line("session.start", json!({ "sessionId": "s-1", "selectedModel": "gpt-5" }));
        let done = |code: u8| json!({ "type": "result", "sessionId": "s-1", "exitCode": code });
        let lines = [
            start.clone(),
            line("assistant.message_delta", json!({ "messageId": "1", "deltaContent": "I " })),
            line("assistant.message_delta", json!({ "messageId": "1", "deltaContent": "will." })),
            line("assistant.message", json!({ "messageId": "1", "content": "I will.", "model": "gpt-5.2" })),
            line("tool.execution_start", json!({ "toolCallId": "t", "toolName": "bash", "arguments": { "command": "ls" } })),
            json!({ "type": "assistant.message", "agentId": "helper", "data": { "messageId": "7", "content": "No." } }),
            line("assistant.message", json!({ "messageId": "2", "content": "Done." })),
            done(0),
        ];
        let (events, end) = hear(Box::<Lines>::default(), &lines);
        assert_eq!((events.len(), end.said.as_str(), end.word, end.model.as_deref()), (4, "I will.\n\nDone.", Some(Ok("Done.".into())), Some("gpt-5.2")));

        let word = |lines: &[Value]| hear(Box::<Lines>::default(), lines).1.word;
        let error = |kind: &str, message: &str| line("session.error", json!({ "errorType": kind, "message": message }));
        assert_eq!(word(&[start, done(1)]), None);
        assert_eq!(word(&[error("quota", "No more"), done(0)]), Some(Err(Wrong { kind: Some(ErrorKind::RateLimit), message: "No more".into() })));
        let policy = Wrong { kind: Some(ErrorKind::Auth), message: "Access denied by policy settings: no".into() };
        assert_eq!([word(&[error("policy", "no")]), word(&[error("", "Access denied by policy settings: no")])], [Some(Err(policy.clone())), Some(Err(policy))]);
        assert_eq!(word(&[error("", "")]), Some(Err(Wrong::new("GitHub Copilot reported an error (unknown)"))));
    }

    #[test]
    fn what_a_run_may_do_is_in_its_arguments() {
        let args = |internet| asks(&Ask { internet, ..ask() }).args.join(" ");
        let builder = args(None);
        assert!(
            builder.contains("--deny-tool write(/**/.git/**) --add-github-mcp-tool=web_search")
                && builder.contains("--allow-all-urls --excluded-tools dynamic_workflows_manage,run_dynamic_workflow ")
        );
        let off = args(Some((Level::Off, &[])));
        assert!(off.contains(" --disable-builtin-mcps --excluded-tools dynamic_workflows_manage,run_dynamic_workflow,web_fetch,semantic_code_search "));
        assert!(!off.contains("web_search") && !off.contains("allow-url"));
        assert!(args(Some((Level::Search, &[]))).contains("run_dynamic_workflow,web_fetch "));
        let sites = ["*.example.org", "tilee.example"].map(|site| site.try_into().unwrap());
        assert!(args(Some((Level::Sites, &sites))).contains(" --allow-url=*.example.org --allow-url=example.org --allow-url=tilee.example --excluded-tools "));
        let kept = ["/repo/widgets/".to_owned(), "/repo/board.json".to_owned()];
        let more = asks(&Ask { kept: &kept, hidden: Some("/tmp/board/builder"), session: Some("s-1"), effort: Some("low"), ..ask() }).args.join(" ");
        assert!(more.contains("--deny-tool read(/tmp/board/builder/**) --deny-tool write(/repo/widgets/**) --deny-tool write(/repo/board.json)"));
        assert!(more.ends_with("--reasoning-effort low --resume=s-1"));
    }

    #[test]
    fn a_new_session_has_a_name_of_its_own() {
        let name = new_name();
        let parts: Vec<_> = name.split('-').map(str::len).collect();
        assert_eq!((parts, &name[14..15]), (vec![8, 4, 4, 4, 12], "4"));
        assert!("89ab".contains(&name[19..20]) && name != new_name());
    }
}
