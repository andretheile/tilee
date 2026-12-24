//! What a program finds in its environment, by who it runs as.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt as _;
use std::path::{Component, Path, PathBuf};

use crate::agents::{CLIS, of_user};
use crate::wire::Bytes;

pub(super) type Environment = BTreeMap<String, Bytes>;

/// The folder of [`super::shell`], which is there as bash, sh and zsh. It comes first on an agent's search path.
pub(super) const SHELLS: &str = "/opt/board/shim";

/// The users that run what an agent writes.
const COMMANDS: [&str; 2] = ["work", "quiet"];
/// How the name of a secret ends, more or less. A command gets none.
const SECRETS: [&str; 9] = ["TOKEN", "SECRET", "PASSWORD", "PASSWD", "APIKEY", "API_KEY", "CREDENTIAL", "CREDENTIALS", "PRIVATE_KEY"];
/// Where Node keeps compiled code, for a CLI alone ([`super::fresh::compile_cache`]).
pub(super) const CACHE: &str = "NODE_COMPILE_CACHE";
pub(super) const NO_CACHE: &str = "NODE_DISABLE_COMPILE_CACHE";

fn is_key_of(keys: &[&str], name: &str) -> bool {
    keys.iter().any(|key| key.strip_suffix('*').map_or(name == *key, |start| name.starts_with(start)))
}

/// Takes out what a program of this user may never have, whoever asks for it: the token of the workspace or of
/// a run, the login of another agent's vendor, and for an agent's commands everything that looks like a secret.
pub(super) fn keep_secrets_from(user: &str, env: &mut Environment) {
    let may_have = of_user(user).map_or(&[][..], |cli| cli.keys);
    env.retain(|name, _| {
        let is_a_vendors = CLIS.iter().any(|cli| is_key_of(cli.keys, name));
        let looks_secret = COMMANDS.contains(&user) && SECRETS.iter().any(|end| name.ends_with(end));
        name != "BOARD_TOKEN" && (!is_a_vendors || is_key_of(may_have, name)) && !looks_secret
    });
}

/// The environment of an agent's command, from the one its CLI started it with: without what is the CLI's own,
/// and with a search path that leads neither to its shells (`shells` too, where those are) nor into the home of
/// an agent (the Antigravity CLI puts a folder of its own first).
pub(super) fn of_command(mut env: Environment, shells: Option<&Path>, homes: &[PathBuf]) -> Environment {
    env.retain(|name, _| name != CACHE && name != NO_CACHE && !CLIS.iter().any(|cli| cli.own.iter().any(|start| name.starts_with(start))));
    if let Some(path) = env.get_mut("PATH") {
        let is_open = |folder: &&[u8]| {
            let folder = plain(Path::new(OsStr::from_bytes(folder)));
            !folder.as_os_str().is_empty() && folder != Path::new(SHELLS) && Some(&*folder) != shells && !homes.iter().any(|home| folder.starts_with(home))
        };
        let folders: Vec<&[u8]> = path.0.as_bytes().split(|&byte| byte == b':').filter(is_open).collect();
        *path = OsStr::from_bytes(&folders.join(&b':')).into();
    }
    env
}

/// The path without `.`, `..` and doubled lines, as the names in it say.
fn plain(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if matches!(plain.components().next_back(), Some(Component::Normal(_))) => drop(plain.pop()),
            Component::ParentDir if plain.has_root() => {}
            part => plain.push(part),
        }
    }
    plain
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(names: &[(&str, &str)]) -> Environment {
        names.iter().map(|(name, value)| ((*name).to_owned(), (*value).into())).collect()
    }

    fn left(user: &str, names: &[&str]) -> Vec<String> {
        let mut env = env(&names.iter().map(|name| (*name, "x")).collect::<Vec<_>>());
        keep_secrets_from(user, &mut env);
        env.into_keys().collect()
    }

    #[test]
    fn each_cli_has_its_own_vendors_login_and_nobody_else_does() {
        let names = ["ANTHROPIC_API_KEY", "BOARD_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "COPILOT_GITHUB_TOKEN", "GEMINI_API_KEY", "GH_TOKEN", "OPENAI_API_KEY", "PATH", "XAI_API_KEY"];
        assert_eq!(left("claude", &names), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "GH_TOKEN", "PATH"]);
        assert_eq!(left("codex", &names), ["GH_TOKEN", "OPENAI_API_KEY", "PATH"]);
        assert_eq!(left("grok", &names), ["GH_TOKEN", "PATH", "XAI_API_KEY"]);
        assert_eq!(left("agy", &names), ["GEMINI_API_KEY", "GH_TOKEN", "PATH"]);
        assert_eq!(left("copilot", &names), ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "PATH"]);
        for user in ["opencode", "script", "job", "project1"] {
            assert_eq!(left(user, &names), ["GH_TOKEN", "PATH"], "{user}");
        }
        assert_eq!(left("work", &names), ["PATH"]);
    }

    #[test]
    fn a_command_gets_nothing_that_looks_like_a_secret() {
        let names = ["AWS_SECRET", "DB_PASSWORD", "KEYBOARD", "MISTRAL_API_KEY", "MY_APIKEY", "MY_CREDENTIALS", "SSH_PRIVATE_KEY", "TOKENS", "X_TOKEN"];
        for user in COMMANDS {
            assert_eq!(left(user, &names), ["KEYBOARD", "TOKENS"]);
        }
        assert_eq!(left("script", &names).len(), names.len());
    }

    #[test]
    fn a_commands_search_path_leads_to_no_agent() {
        let path = "/opt/board/shim:/tmp/shim/../shim/:/home/agy/.gemini/antigravity-cli/bin::/home/agyx/bin:/usr/bin:/opt/board/./shim/:/home/work/bin:/";
        let of = of_command(
            env(&[
                ("PATH", path),
                ("ANTIGRAVITY_TOKEN", "x"),
                ("AGY_X", "x"),
                ("OPENCODE_PID", "1"),
                ("CURSOR_AGENT", "1"),
                ("GROK_X", "1"),
                (CACHE, "x"),
                (NO_CACHE, "1"),
                ("HOME", "/"),
            ]),
            Some(Path::new("/tmp/shim")),
            &["/home/agy".into(), "/home/claude".into()],
        );
        assert_eq!(of, env(&[("HOME", "/"), ("PATH", "/home/agyx/bin:/usr/bin:/home/work/bin:/")]));
    }
}
