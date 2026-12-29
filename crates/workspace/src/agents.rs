//! The agents' CLIs. Each runs as a user of its own, and what is different between them for the workspace is
//! here and nowhere else.

use serde_json::{Map, Value};

use crate::home::{Home, Place, place};
use crate::login::{Decided, Login, State, signed_out, unknown};

pub struct Cli {
    /// The user it runs as, which also names its programs (`board-<user>-home`).
    pub user: &'static str,
    /// The names of its vendor's logins in an environment, which it may have and nothing else. With a `*` at the
    /// end it is every name that starts so.
    pub keys: &'static [&'static str],
    /// How the names begin that it gives its commands of its own, such as the address and the token of its own
    /// server. No agent's command gets them.
    pub own: &'static [&'static str],
    /// The numbers beyond the first three of the descriptors that its shell tool speaks to a command by.
    pub pairs: &'static [i32],
    /// Its commands and file tools act through an environment that it starts itself, not through a shell.
    pub bridged: bool,
    /// What is put right in its home before a run.
    pub home: Option<Home>,
    /// Where it keeps its login, for one that has no command which says whether it is signed in.
    pub login: Option<Login>,
}

pub const CLIS: [&Cli; 6] = [&CLAUDE, &CODEX, &GROK, &ANTIGRAVITY, &COPILOT, &OPENCODE];

/// The CLI that runs as this user.
pub fn of_user(user: &str) -> Option<&'static Cli> {
    CLIS.into_iter().find(|cli| cli.user == user)
}

pub const CLAUDE: Cli = Cli { user: "claude", keys: &["ANTHROPIC_*", "CLAUDE_CODE_OAUTH_TOKEN"], own: &[], pairs: &[], bridged: false, home: None, login: None };

pub const CODEX: Cli = Cli {
    user: "codex",
    keys: &["OPENAI_API_KEY", "CODEX_API_KEY"],
    own: &[],
    pairs: &[],
    bridged: true,
    // `config.toml` and `environments.toml` name no program to notify, no MCP server, hook, provider or profile,
    // and the bridge as the only environment. `.env` would be loaded into Codex's own environment.
    home: Some(Home {
        cli: "Codex",
        source: "/opt/board/codex",
        places: &[place(".codex", &[("config.toml", "config.toml"), ("environments.toml", "environments.toml")], &[".env", "hooks.json", "rules", "plugins"])],
        login: None,
    }),
    login: None,
};

/// Seen with 2.0.15: it gives a command its own names and those of the harness it is built on, and hands it the
/// shell's state in and out and the command on three socket pairs, without which every command fails.
pub const GROK: Cli = Cli {
    user: "grok",
    keys: &["XAI_API_KEY"],
    own: &["GROK_", "CURSOR_"],
    pairs: &[3, 4, 5],
    bridged: false,
    // Its fixed configuration is root's (`/etc/grok/requirements.toml`), so nothing is written. The names are
    // those of the user guide of 2.0.15; `runtime` would leave an earlier version's beside a later one.
    home: Some(Home {
        cli: "Grok Build",
        source: "",
        places: &[
            place("", &[], &[".cursor", ".claude", ".codex", ".agents"]),
            place(
                ".grok",
                &[],
                &[
                    "config.toml",
                    "settings.json",
                    "managed_config.toml",
                    "requirements.toml",
                    "sandbox.toml",
                    "trusted_folders.toml",
                    "lsp.json",
                    "statusline.sh",
                    "AGENTS.md",
                    "rules",
                    "hooks",
                    "hooks-paths",
                    "disabled-hooks",
                    "skills",
                    "plugins",
                    "plugin-data",
                    "agents",
                    "personas",
                    "workflows",
                    "commands",
                    "memory",
                    "memory-v2",
                    "mcp_credentials.json",
                    "worktrees",
                    "worktree_pool",
                    "experiments_remote.json",
                    "runtime",
                ],
            ),
        ],
        login: None,
    }),
    login: None,
};

/// Seen with 1.5.17: its commands get ten `ANTIGRAVITY_` names, and every `AGY_` one that it was given.
pub const ANTIGRAVITY: Cli = Cli {
    user: "agy",
    keys: &["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "AGY_ADC_AUTH"],
    own: &["ANTIGRAVITY_", "AGY_"],
    pairs: &[],
    bridged: false,
    // The rules of the settings and of the shared file keep the CLI's file tools from the login; its agents are
    // the runner's, one per level of internet. The names are those agy 1.5.17 reads.
    home: Some(Home {
        cli: "the Antigravity CLI",
        source: "/opt/board/antigravity",
        places: &[
            place(".gemini/antigravity-cli", &[("settings.json", "settings.json")], &[]),
            place(
                ".gemini/config",
                &[("config.json", "config.json"), ("hooks.json", "hooks.json"), ("mcp_config.json", "mcp_config.json")],
                &["plugins", "plugins.json", "sidecars"],
            ),
            Place {
                folder: ".gemini/config/agents",
                written: &[("agents/board-off.md", "board-off.md"), ("agents/board-search.md", "board-search.md"), ("agents/board-open.md", "board-open.md")],
                removed: &[],
                alone: true,
            },
        ],
        login: Some((".gemini/antigravity-cli", "antigravity-oauth-token")),
    }),
    // agy 1.5.17 writes `{"auth_method", "token": {"access_token", "refresh_token", ...}}`. A sign-out inside a
    // session writes the file anew and keeps some fields, so it is a refresh token that makes a login.
    login: Some(Login { folders: &[".gemini", "antigravity-cli"], file: "antigravity-oauth-token", max: 64 * 1024, decide: antigravity, keys: false }),
};

/// It takes `GH_TOKEN` and `GITHUB_TOKEN` too, which a tile's script may need for GitHub itself.
pub const COPILOT: Cli = Cli {
    user: "copilot",
    keys: &["COPILOT_GITHUB_TOKEN"],
    own: &[],
    pairs: &[],
    bridged: false,
    // The names are those of `copilot help config` of 1.0.116 and of its own loader of packages, which would run
    // the newest copy of the CLI's code that it finds in a home in place of the image's. `~/.agents/skills` is
    // read as personal skills. The state file with the login (`config.json`) and the conversations stay.
    home: Some(Home {
        cli: "GitHub Copilot CLI",
        source: "/opt/board/copilot",
        places: &[
            place(
                ".copilot",
                &[("settings.json", "settings.json"), ("mcp-config.json", "mcp-config.json"), ("lsp-config.json", "lsp-config.json")],
                &[
                    "hooks",
                    "agents",
                    "skills",
                    "extensions",
                    "installed-plugins",
                    "plugin-data",
                    "copilot-instructions.md",
                    "instructions",
                    "providers.json",
                    "permissions-config.json",
                    "mcp-oauth-config",
                    "mcp-secrets",
                    "ide",
                    "pkg",
                ],
            ),
            place("", &[], &[".agents", ".cache/copilot/pkg"]),
        ],
        login: None,
    }),
    // Without a keychain it keeps its login in its state file, whose removal is the documented way to sign out.
    // The form is read from the names in the program (1.0.116), not from a file it wrote.
    login: Some(Login { folders: &[".copilot"], file: "config.json", max: 1024 * 1024, decide: copilot, keys: false }),
};

/// Its keys are in its own login file. The names that its providers read, such as `MISTRAL_API_KEY`, stay a tile's
/// own to use.
pub const OPENCODE: Cli = Cli {
    user: "opencode",
    keys: &[],
    own: &["OPENCODE_"],
    pairs: &[],
    bridged: false,
    // Its configuration is the image's, in a folder that is no part of the home.
    home: Some(Home {
        cli: "OpenCode",
        source: "",
        places: &[
            place("", &[], &[".opencode"]),
            place(".config", &[], &["opencode"]),
            place(".cache/opencode", &[], &["packages", "node_modules", "package.json", "package-lock.json", "bun.lock"]),
        ],
        login: None,
    }),
    // 1.19.6 has a command that says whether there is a key, but asks at a terminal for one to put in or to remove.
    login: Some(Login { folders: &[".local", "share", "opencode"], file: "auth.json", max: 1024 * 1024, decide: opencode, keys: true }),
};

fn object(data: &[u8]) -> std::result::Result<Map<String, Value>, State> {
    match serde_json::from_slice(data) {
        Ok(Value::Object(object)) => Ok(object),
        Ok(_) => Err(unknown("not-an-object")),
        Err(_) => Err(unknown("not-json")),
    }
}

fn opencode(data: &[u8]) -> Decided {
    if object(data)?.is_empty() { Err(signed_out("no-key")) } else { Ok(()) }
}

fn antigravity(data: &[u8]) -> Decided {
    match object(data)?.get("token") {
        None | Some(Value::Null) => Err(signed_out("no-refresh-token")),
        Some(Value::Object(token)) => match token.get("refresh_token") {
            None | Some(Value::Null) => Err(signed_out("no-refresh-token")),
            Some(Value::String(token)) if token.trim().is_empty() => Err(signed_out("no-refresh-token")),
            Some(Value::String(_)) => Ok(()),
            Some(_) => Err(unknown("refresh-token-not-text")),
        },
        Some(_) => Err(unknown("token-not-an-object")),
    }
}

fn copilot(data: &[u8]) -> Decided {
    // The program begins its file with comment lines. No text of JSON goes over a line, so what starts with
    // `//` is one.
    let is_comment = |line: &&[u8]| line.trim_ascii_start().starts_with(b"//");
    let data = data.split(|c| *c == b'\n').filter(|line| !is_comment(line)).collect::<Vec<_>>().join(&b'\n');
    let state = object(&data)?;
    let has_text = |value: &Value| value.as_str().is_some_and(|text| !text.trim().is_empty());

    let users = match state.get("loggedInUsers") {
        None | Some(Value::Null) => &[][..],
        Some(Value::Array(users)) => users,
        Some(_) => return Err(unknown("users-not-a-list")),
    };
    if !users.iter().all(|user| user.get("login").is_some_and(has_text)) {
        return Err(unknown("user-not-an-object"));
    }
    let mut token = false;
    for store in ["copilotTokens", "authTokens"].iter().filter_map(|name| state.get(*name)) {
        let Value::Object(store) = store else { return Err(unknown("tokens-not-an-object")) };
        token |= store.values().any(|value| has_text(value) || value.as_object().is_some_and(|value| value.values().any(has_text)));
    }
    match (users.is_empty(), token) {
        (false, true) => Ok(()),
        (true, false) => Err(signed_out("no-login")),
        // A keychain would hold it.
        (false, false) => Err(unknown("user-without-token")),
        (true, true) => Err(unknown("token-without-user")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_login_of_antigravity_has_a_refresh_token() {
        for (text, expected) in [
            (r#"{"token":{"refresh_token":"r"}}"#, Ok(())),
            (r#"{"token":{"refresh_token":" "}}"#, Err(signed_out("no-refresh-token"))),
            (r#"{"auth_method":"x"}"#, Err(signed_out("no-refresh-token"))),
            (r#"{"token":[]}"#, Err(unknown("token-not-an-object"))),
            (r#"{"token":{"refresh_token":1}}"#, Err(unknown("refresh-token-not-text"))),
            ("[]", Err(unknown("not-an-object"))),
            ("{", Err(unknown("not-json"))),
        ] {
            assert_eq!(antigravity(text.as_bytes()), expected, "{text}");
        }
    }

    #[test]
    fn a_login_of_copilot_has_a_user_and_a_token() {
        for (text, expected) in [
            ("// managed\n  // twice\n{\"firstLaunchAt\":\"x\"}", Err(signed_out("no-login"))),
            (r#"{"loggedInUsers":[{"login":"ada"}],"copilotTokens":{"github.com:ada":"t"}}"#, Ok(())),
            (r#"{"loggedInUsers":[{"login":"ada"}],"authTokens":{"x":{"token":"t"}}}"#, Ok(())),
            (r#"{"loggedInUsers":[{"login":"ada"}],"authTokens":{"x":""}}"#, Err(unknown("user-without-token"))),
            (r#"{"authTokens":{"x":"t"}}"#, Err(unknown("token-without-user"))),
            (r#"{"loggedInUsers":{}}"#, Err(unknown("users-not-a-list"))),
            (r#"{"loggedInUsers":["ada"]}"#, Err(unknown("user-not-an-object"))),
            (r#"{"authTokens":[]}"#, Err(unknown("tokens-not-an-object"))),
        ] {
            assert_eq!(copilot(text.as_bytes()), expected, "{text}");
        }
    }
}
