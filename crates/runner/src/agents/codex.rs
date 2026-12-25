//! Codex.

use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;

use super::cli::{By, Call, Cli, Login, Method, SignIn, says};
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
};

fn login(said: &Output) -> Option<Login> {
    let text = format!("{}\n{}", String::from_utf8_lossy(&said.out), said.errors);
    if said.exit == 0 && says(&text, "logged in using") {
        let method = if says(&text, "logged in using chatgpt") { Some(Method::Subscription) } else { says(&text, "logged in using an api key").then_some(Method::ApiKey) };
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
    use crate::agents::tests::said;

    #[test]
    fn its_status_is_a_sentence() {
        let read = |exit, out: &str| login(&said(exit, out)).map(|login| (login.signed_in, login.method));
        assert_eq!(read(0, "Logged in using ChatGPT\n"), Some((Some(true), Some(Method::Subscription))));
        assert_eq!(read(0, "Logged in using an API key - sk-***\n"), Some((Some(true), Some(Method::ApiKey))));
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
}
