//! Grok Build.

use serde::Deserialize;
use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;

use super::cli::{By, Call, Cli, Login, Method, SignIn};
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
};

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
    use super::*;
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
}
