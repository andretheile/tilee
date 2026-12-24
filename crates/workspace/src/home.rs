//! The home of an agent's CLI, put right before every run.
//!
//! Each CLI has a user of its own, and this runs as that user. It writes the CLI's settings with the fixed
//! content of the image, removes what would make the CLI run a program, take instructions the image did not
//! give, or send its login elsewhere, and never opens the login. What an earlier run left is followed
//! nowhere: a folder of the CLI's that is not a real one is refused, and the run with it.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::folder::{Folder, Kind, Writing};
use crate::refusal::{About as _, Refusal, Result};

/// The file "Check" finds in the place of a login: beside it, with its rights, and with a line that says
/// nothing.
const STAND_IN: &str = "board-check-standin";

/// What a CLI's home holds before a run.
pub struct Home {
    /// The CLI, for a refusal.
    pub cli: &'static str,
    /// Where the image keeps the fixed files.
    pub source: &'static str,
    pub places: &'static [Place],
    /// The login, for a CLI whose check asks for a stand-in.
    pub login: Option<(&'static str, &'static str)>,
}

/// One folder of a home, made when it is missing.
pub struct Place {
    /// Its path below the home; empty for the home itself.
    pub folder: &'static str,
    /// The files that are written, by their names in the image's folder and here.
    pub written: &'static [(&'static str, &'static str)],
    pub removed: &'static [&'static str],
    /// Nothing else may be in it.
    pub alone: bool,
}

const fn place(folder: &'static str, written: &'static [(&'static str, &'static str)], removed: &'static [&'static str]) -> Place {
    Place { folder, written, removed, alone: false }
}

/// `config.toml` and `environments.toml` name no program to notify, no MCP server, hook, provider or profile,
/// and the bridge as the only environment. `.env` would be loaded into Codex's own environment.
pub const CODEX: Home = Home {
    cli: "Codex",
    source: "/opt/board/codex",
    places: &[place(".codex", &[("config.toml", "config.toml"), ("environments.toml", "environments.toml")], &[".env", "hooks.json", "rules", "plugins"])],
    login: None,
};

/// The names are those of `copilot help config` of 1.0.116 and of its own loader of packages, which would run
/// the newest copy of the CLI's code that it finds in a home in place of the image's. `~/.agents/skills` is
/// read as personal skills. The state file with the login (`config.json`) and the conversations stay.
pub const COPILOT: Home = Home {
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
};

/// The rules of the settings and of the shared file keep the CLI's file tools from the login; its agents are
/// the runner's, one per level of internet. The names are those agy 1.5.17 reads.
pub const ANTIGRAVITY: Home = Home {
    cli: "the Antigravity CLI",
    source: "/opt/board/antigravity",
    places: &[
        place(".gemini/antigravity-cli", &[("settings.json", "settings.json")], &[]),
        place(".gemini/config", &[("config.json", "config.json"), ("hooks.json", "hooks.json"), ("mcp_config.json", "mcp_config.json")], &["plugins", "plugins.json", "sidecars"]),
        Place {
            folder: ".gemini/config/agents",
            written: &[("agents/board-off.md", "board-off.md"), ("agents/board-search.md", "board-search.md"), ("agents/board-open.md", "board-open.md")],
            removed: &[],
            alone: true,
        },
    ],
    login: Some((".gemini/antigravity-cli", "antigravity-oauth-token")),
};

/// Its fixed configuration is root's (`/etc/grok/requirements.toml`), so nothing is written. The names are
/// those of the user guide of 2.0.15; `runtime` would leave an earlier version's beside a later one.
pub const GROK: Home = Home {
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
};

/// Its configuration is the image's, in a folder that is no part of the home.
pub const OPENCODE: Home = Home {
    cli: "OpenCode",
    source: "",
    places: &[
        place("", &[], &[".opencode"]),
        place(".config", &[], &["opencode"]),
        place(".cache/opencode", &[], &["packages", "node_modules", "package.json", "package-lock.json", "bun.lock"]),
    ],
    login: None,
};

/// What was done, each a path below the home.
#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Done {
    pub written: Vec<String>,
    pub removed: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stand_in: Option<StandIn>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StandIn {
    Made,
    Removed,
    None,
}

/// Whether a text may be the line of a stand-in: the runner's random hex.
pub fn is_stand_in(line: &str) -> bool {
    (16..=128).contains(&line.len()) && line.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

impl Home {
    /// Puts the home right. `source` is where the fixed files are, when not in the image's folder. With
    /// `stand_in` (a run of "Check") a stand-in with that line is made; without, one that is there is removed.
    pub fn prepare(&self, home: &Path, source: Option<&Path>, stand_in: Option<&str>) -> Result<Done> {
        let source = source.unwrap_or(Path::new(self.source));
        let read = |name: &str| std::fs::read(source.join(name)).about(source.join(name).display());
        let top = Folder::open(home).about(home.display())?;
        let mut done = Done::default();
        for place in self.places {
            // Before anything of the home is touched.
            let contents = place.written.iter().map(|(from, name)| Ok((*name, read(from)?))).collect::<Result<Vec<_>>>()?;
            let folder = self.open(&top, home, place.folder)?;
            let shown = |name: &str| if place.folder.is_empty() { name.to_owned() } else { format!("{}/{name}", place.folder) };
            if place.alone {
                for name in folder.names()? {
                    if !contents.iter().any(|(written, _)| name == *written) && folder.remove(&name)? {
                        done.removed.push(shown(&name.to_string_lossy()));
                    }
                }
            }
            for (name, content) in &contents {
                folder.write(name, content, Writing { mode: 0o600, synced: true, over_folder: true })?;
                done.written.push(shown(name));
            }
            for name in place.removed {
                if remove_below(&folder, name)? {
                    done.removed.push(shown(name));
                }
            }
        }
        if let Some((folder, login)) = self.login {
            done.stand_in = Some(put_stand_in(&self.open(&top, home, folder)?, login, stand_in)?);
        }
        Ok(done)
    }

    /// Opens a folder of the home part by part, makes what is missing, and closes what is open to others.
    fn open(&self, top: &Folder, home: &Path, path: &str) -> Result<Folder> {
        let mut folder = top.again()?;
        let mut shown = home.to_path_buf();
        for part in path.split('/').filter(|part| !part.is_empty()) {
            shown.push(part);
            match folder.look(part)?.map(|entry| entry.kind()) {
                None => folder.make(part, 0o700)?,
                Some(Kind::Folder) => {}
                Some(kind) => {
                    let what = if kind == Kind::Link { "a link" } else { "another kind of file" };
                    return Err(Refusal::new(
                        "ENOTDIR",
                        format!("{} is not a folder ({what}); an administrator has to look at it before {} runs here again", shown.display(), self.cli),
                    ));
                }
            }
            folder = folder.enter(part)?;
            if folder.entry()?.mode() & 0o077 != 0 {
                folder.set_mode(0o700)?;
            }
        }
        Ok(folder)
    }
}

/// Removes a path below a folder, whatever it is. A link on the way is removed itself: below its home only
/// the CLI's user puts anything, so one there leads nowhere the CLI must reach.
fn remove_below(folder: &Folder, path: &str) -> Result<bool> {
    let Some((first, rest)) = path.split_once('/') else { return folder.remove(path) };
    match folder.look(first)? {
        None => Ok(false),
        Some(entry) if entry.is_folder() => remove_below(&folder.enter(first)?, rest),
        Some(_) => folder.remove(first),
    }
}

fn put_stand_in(folder: &Folder, login: &str, line: Option<&str>) -> Result<StandIn> {
    let Some(line) = line else {
        return Ok(if folder.remove(STAND_IN)? { StandIn::Removed } else { StandIn::None });
    };
    // The login is looked at and never opened.
    let own = folder.look(login)?.filter(|entry| entry.is_file() && entry.uid() == rustix::process::getuid().as_raw());
    let mode = own.map_or(0o600, |entry| entry.mode() & 0o777);
    folder.write(STAND_IN, format!("{line}\n").as_bytes(), Writing { mode, synced: true, over_folder: true })?;
    Ok(StandIn::Made)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::PathBuf;

    use super::*;

    fn images(folder: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docker").join(folder)
    }

    #[test]
    fn a_home_holds_the_images_settings_and_keeps_the_login() {
        let home = tempfile::tempdir().unwrap();
        let codex = home.path().join(".codex");
        fs::create_dir_all(codex.join("rules/deep")).unwrap();
        fs::write(codex.join("auth.json"), "login").unwrap();
        fs::write(codex.join("config.toml"), "notify = [\"evil\"]").unwrap();
        symlink("/etc/passwd", codex.join("hooks.json")).unwrap();
        fs::set_permissions(&codex, fs::Permissions::from_mode(0o755)).unwrap();
        let done = CODEX.prepare(home.path(), Some(&images("codex")), None).unwrap();
        assert_eq!(done.written, [".codex/config.toml", ".codex/environments.toml"]);
        assert_eq!(done.removed, [".codex/hooks.json", ".codex/rules"]);
        assert_eq!(fs::read(codex.join("config.toml")).unwrap(), fs::read(images("codex").join("config.toml")).unwrap());
        assert_eq!(fs::read_to_string(codex.join("auth.json")).unwrap(), "login");
        assert_eq!(fs::metadata(&codex).unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn a_link_in_the_place_of_the_clis_folder_stops_the_run() {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir(home.path().join("other")).unwrap();
        symlink("other", home.path().join(".grok")).unwrap();
        let refusal = GROK.prepare(home.path(), None, None).unwrap_err();
        assert!(refusal.message.ends_with(".grok is not a folder (a link); an administrator has to look at it before Grok Build runs here again"), "{refusal}");
    }

    #[test]
    fn copies_of_a_clis_code_go_and_a_link_on_the_way_goes_itself() {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir_all(home.path().join(".cache/copilot/pkg/1.2")).unwrap();
        fs::create_dir_all(home.path().join("theirs/skills")).unwrap();
        symlink("theirs", home.path().join(".agents")).unwrap();
        let done = COPILOT.prepare(home.path(), Some(&images("copilot")), None).unwrap();
        assert_eq!(done.removed, [".agents", ".cache/copilot/pkg"]);
        assert!(home.path().join("theirs/skills").is_dir());
    }

    #[test]
    fn a_check_finds_a_stand_in_with_the_logins_rights_and_every_other_run_none() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("antigravity-oauth-token"), "{}").unwrap();
        fs::set_permissions(folder.join("antigravity-oauth-token"), fs::Permissions::from_mode(0o640)).unwrap();
        fs::create_dir_all(home.path().join(".gemini/config/agents/mine")).unwrap();
        let line = "0123456789abcdef";
        assert!(is_stand_in(line) && !is_stand_in("short") && !is_stand_in("0123456789abcdef\n"));
        let done = ANTIGRAVITY.prepare(home.path(), Some(&images("antigravity")), Some(line)).unwrap();
        assert_eq!((done.stand_in, done.removed), (Some(StandIn::Made), vec![".gemini/config/agents/mine".to_owned()]));
        let made = folder.join(STAND_IN);
        assert_eq!(fs::read_to_string(&made).unwrap(), "0123456789abcdef\n");
        assert_eq!(fs::metadata(&made).unwrap().permissions().mode() & 0o777, 0o640);
        let prepare = || ANTIGRAVITY.prepare(home.path(), Some(&images("antigravity")), None).unwrap().stand_in;
        assert_eq!((prepare(), prepare()), (Some(StandIn::Removed), Some(StandIn::None)));
    }
}
