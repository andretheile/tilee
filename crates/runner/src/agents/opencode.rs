//! OpenCode. It works with keys that a person puts in at a terminal, so there is no sign-in at the page, and no sign-out. The
//! program that the image has under its name gives it all that a workspace sets.

use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;

use super::cli::{Call, Cli, Login, Method};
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
};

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
    use crate::agents::tests::said;

    #[test]
    fn its_list_ends_with_how_many_keys_it_has() {
        let read = |exit, out: &str| login(&said(exit, out)).map(|login| login.signed_in);
        assert_eq!(read(0, "┌  Credentials ~/.local/share/opencode/auth.json\n│\n●  OpenRouter \x1b[90mapi\n│\n└  \x1b[1m1\x1b[0m credentials\n"), Some(Some(true)));
        assert_eq!(read(0, "┌  Credentials\n│\n└  0 credentials\n"), Some(Some(false)));
        assert_eq!([read(1, "└  1 credentials"), read(0, "")], [None, None]);
    }
}
