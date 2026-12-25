//! Claude Code.

use serde::Deserialize;
use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;

use super::cli::{By, Call, Cli, Login, Method, SignIn, TO_END, says};
use crate::said::say;
use crate::users::Output;

pub const CLAUDE: Cli = Cli {
    agent: Agent::Claude,
    program: "claude",
    env: &[],
    internet: &[Level::Off, Level::Search, Level::Sites, Level::Open],
    separation: 1,
    login: (Call::new("claude", &["auth", "status", "--json"], 20), login),
    models: None,
    sign_in: Some(SignIn {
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
};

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
    use crate::agents::tests::said;

    #[test]
    fn its_status_says_how_and_until_when() {
        let read = |out: &str| login(&said(0, out)).map(|login| (login.signed_in, login.method, login.expires_at.map(|at| at.to_string()), login.detail.map(|detail| detail.text)));
        let subscription = read(r#"{ "loggedIn": true, "authMethod": "claude.ai", "email": "a@b.example", "loginExpiresAt": "2030-01-01T00:00:00.000Z" }"#);
        assert_eq!(subscription, Some((Some(true), Some(Method::Subscription), Some("2030-01-01T00:00:00.000Z".into()), None)));
        let token = read(r#"{ "loggedIn": true, "authMethod": "oauth_token", "loginExpiresAt": null }"#).unwrap();
        assert_eq!((token.1, token.3.unwrap()), (Some(Method::Subscription), "Signed in with a long-lived token from the environment.".into()));
        assert_eq!(read(r#"{ "loggedIn": true, "authMethod": "api_key" }"#).unwrap().1, Some(Method::ApiKey));
        assert_eq!(read(r#"{ "loggedIn": false }"#).unwrap().0, Some(false));
        assert_eq!([read(""), read("[]"), read(r#"{ "loggedIn": "yes" }"#)], [None, None, None]);
    }
}
