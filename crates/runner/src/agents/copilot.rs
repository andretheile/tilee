//! GitHub Copilot CLI.

use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::said::Sentence;

use super::cli::{By, Call, Cli, Login, SignIn, TO_END, says};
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
};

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
    use super::*;

    #[test]
    fn its_code_is_beside_the_word_for_it() {
        assert_eq!(code("To authenticate, visit https://github.com/login/device and enter code ABCD-12e4.").as_deref(), Some("ABCD-12E4"));
        assert_eq!(code("First copy, then enter the one-time code:\n  WDJB-MJHT\n").as_deref(), Some("WDJB-MJHT"));
        assert_eq!([code("enter code ABCD-12"), code("see ABCD-1234"), code("the code for it")], [None, None, None]);
    }
}
