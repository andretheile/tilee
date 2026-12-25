//! Antigravity.

use std::time::Duration;

use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::private_text::looks_private;
use tilee_rules::said::Sentence;
use tilee_rules::text::units;

use super::cli::{By, Call, Cli, Login, SignIn, has_line};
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
    login: (Call::new("/opt/board/runner/exec/board-agy-login", &["status"], 20), |said| Login::of_file(said, unknown)),
    models: Some((Call::new("agy", &["models"], 30), models)),
    sign_in: Some(SignIn {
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
};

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
}
