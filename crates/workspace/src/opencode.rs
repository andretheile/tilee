//! OpenCode (2.6.7): what stands in front of its program, and the keys of its person.
//!
//! It has its keys and its conversations in one database in its home, which its own program alone reads and writes. So
//! whatever is asked of them here is asked of that program, for which each call starts a server that ends with it.

use std::ffi::OsString;
use std::io::Write as _;
use std::os::unix::process::CommandExt as _;
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

use rustix::process::{Pid, Signal, kill_process};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::folder::random_hex;
use crate::login::{Login, SignedOut};
use crate::refusal::{Refusal, Result};

const PROGRAM: &str = "/opt/opencode/opencode";

/// What keeps the repository out of OpenCode: no project configuration with its plugins, tools, agents and commands, no
/// instructions or skills made for Claude Code, nothing fetched, no update, none of its vendor's free models, and the image's
/// configuration, which nobody in the workspace can change. The runner gives every start of its own the same.
const SWITCHES: [(&str, &str); 7] = [
    ("OPENCODE_DISABLE_PROJECT_CONFIG", "true"),
    ("OPENCODE_DISABLE_CLAUDE_CODE", "true"),
    ("OPENCODE_DISABLE_MODELS_FETCH", "true"),
    ("OPENCODE_DISABLE_AUTOUPDATE", "true"),
    ("OPENCODE_DISABLE_FREE_MODELS", "true"),
    ("OPENCODE_DISABLE_FILEWATCHER", "true"),
    ("XDG_CONFIG_HOME", "/opt/board/opencode/xdg"),
];

/// So many seconds it gets, one time after the other, to take over the conversations of version 1.
const TAKES_OVER: [u64; 6] = [1, 2, 4, 8, 16, 32];

/// Where version 1 had its keys. The database has them from its first start on, and this file is not read again.
const KEYS_OF_1: Login = Login { folders: &[".local", "share", "opencode"], file: "auth.json", max: 0, decide: |_| Ok(()) };

/// `opencode`: every start of it by its name, a person's in a terminal too. It becomes the real program, which lies on no
/// search path. Without the switches `opencode auth login` in the repository would load its plugins beside the person's keys.
pub fn start(args: &[OsString]) -> ExitCode {
    let opencode = OpenCode { program: Path::new(PROGRAM), home: None };
    if let Some(session) = goes_on_with(args)
        && opencode.has_lost(session)
    {
        eprintln!("opencode: Session not found: {session}");
        return ExitCode::FAILURE;
    }
    let error = opencode.command().args(args).exec();
    eprintln!("opencode: {PROGRAM}: {error} (this image has no OpenCode: build it with WITH_OPENCODE=1)");
    ExitCode::from(127)
}

/// The conversation that a run is to go on with.
fn goes_on_with(args: &[OsString]) -> Option<&str> {
    let options = args.split_first().filter(|(what, _)| *what == "run")?.1;
    options.windows(2).find(|two| two[0] == "--session")?[1].to_str()
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct KeyKept {
    /// Of how many providers there is one now.
    pub keys: usize,
}

/// One of the providers that it knows and has a key of.
#[derive(Deserialize)]
struct Provider {
    id: String,
    connections: Vec<Connection>,
}

#[derive(Deserialize)]
struct Connection {
    /// A key that comes from the environment has none.
    id: Option<String>,
}

#[derive(Deserialize)]
struct Credential {
    id: String,
}

/// A name by which OpenCode knows a provider.
fn is_provider(name: &str) -> bool {
    (1..=60).contains(&name.len()) && !name.starts_with('-') && name.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

/// One long word.
fn is_key(key: &str) -> bool {
    (8..=1500).contains(&key.len()) && key.bytes().all(|c| c.is_ascii_graphic())
}

pub(crate) struct OpenCode<'a> {
    program: &'a Path,
    /// Another one than that of whoever this runs as.
    home: Option<&'a Path>,
}

impl<'a> OpenCode<'a> {
    pub fn of(home: &'a Path) -> Self {
        Self { program: Path::new(PROGRAM), home: Some(home) }
    }

    fn command(&self) -> Command {
        let mut command = Command::new(self.program);
        command.arg0("opencode").envs(SWITCHES).envs(self.home.map(|home| ("HOME", home)));
        command
    }

    /// What it answers. Nothing is told of an answer that is none, as there may be a key in it.
    fn ask(&self, args: &[&str], input: &str) -> Result<Vec<u8>> {
        let mut child = self.command().args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        if let Some(mut to) = child.stdin.take() {
            to.write_all(input.as_bytes())?;
        }
        let said = child.wait_with_output()?;
        if said.status.success() { Ok(said.stdout) } else { Err(Refusal::new("EIO", format!("opencode {} {} ended with {}", args[0], args[1], said.status))) }
    }

    fn read<T: DeserializeOwned>(&self, args: &[&str]) -> Result<T> {
        serde_json::from_slice(&self.ask(args, "")?).map_err(|_| Refusal::new("EIO", format!("opencode {} {} answers in another form", args[0], args[1])))
    }

    /// Puts a key in for a provider, in the place of whatever it has of that one, and keeps the others: what
    /// `opencode auth login` asks for at a terminal alone.
    pub fn keep_key(&self, provider: &str, key: &str) -> Result<KeyKept> {
        if !is_provider(provider) || !is_key(key) {
            return Err(Refusal::new("EINVAL", "that is no provider, or no key"));
        }
        let id = format!("cred_{}{}", random_hex()?, random_hex()?);
        let new = json!([{ "id": id, "integrationID": provider, "label": "API key", "active": true, "value": { "type": "key", "key": key } }]);
        self.ask(&["auth", "import", "--standalone"], &new.to_string())?;
        // Until an older one is gone, that one counts. It lists none of a provider that it does not know.
        let known: Vec<Provider> = self.read(&["auth", "list", "--standalone", "--format", "json"])?;
        let Some(its) = known.iter().find(|known| known.id == provider) else {
            self.forget(&id)?;
            return Err(Refusal::new("ENOENT", format!("OpenCode knows no provider {provider}")));
        };
        for old in its.connections.iter().filter_map(|connection| connection.id.as_ref()).filter(|old| **old != id) {
            self.forget(old)?;
        }
        Ok(KeyKept { keys: known.iter().filter(|known| known.connections.iter().any(|connection| connection.id.is_some())).count() })
    }

    fn forget(&self, key: &str) -> Result<()> {
        self.ask(&["api", "credential.remove", "--standalone", "--param", &format!("credentialID={key}")], "").map(drop)
    }

    /// Forgets the keys of all providers, also of one that it does not know.
    pub fn sign_out(&self, home: &Path) -> Result<SignedOut> {
        // First, or it would take them over from there.
        let old = KEYS_OF_1.sign_out(home)?;
        let keys: Vec<Credential> = self.read(&["auth", "export", "--standalone"])?;
        keys.iter().try_for_each(|key| self.forget(&key.id))?;
        Ok(SignedOut { removed: old.removed || !keys.is_empty() })
    }

    /// Whether a conversation is not there any more. It would begin a new one under the same name, and nobody would hear that
    /// it knows nothing of what was said; version 1 refused that.
    ///
    /// Those of version 1 it takes over by itself, the oldest first, for as long as one of its servers runs. So one that is
    /// not there may come yet, and is waited for.
    fn has_lost(&self, session: &str) -> bool {
        #[derive(Deserialize)]
        struct TakesOver {
            status: String,
        }
        let is_there = || self.ask(&["api", "session.get", "--standalone", "--param", &format!("sessionID={session}")], "").is_ok();
        for seconds in TAKES_OVER {
            if is_there() {
                return false;
            }
            match self.read::<TakesOver>(&["api", "experimental.migration.v1.status", "--standalone"]) {
                Ok(it) if matches!(&*it.status, "required" | "running") => self.stays(Duration::from_secs(seconds)),
                // It may have come to its end in between.
                Ok(_) => return !is_there(),
                // Then nobody knows.
                Err(_) => return false,
            }
        }
        !is_there()
    }

    /// Lets it run for a while. It would tell of its events for as long as somebody listens.
    fn stays(&self, time: Duration) {
        let started = self.command().args(["api", "event.subscribe", "--standalone"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        let Ok(mut child) = started else { return };
        std::thread::sleep(time);
        let _ = kill_process(Pid::from_child(&child), Signal::TERM);
        let _ = child.wait();
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt as _;

    use tempfile::TempDir;

    use super::*;

    /// A home with a stand-in for the program, which has each key in a file named by its id, and knows no provider `nosuch`.
    fn stand_in() -> TempDir {
        const PROGRAM: &str = r#"#!/bin/sh
cd "$HOME" && echo "$*" >> asked
part() { sed 's/.*"'"$1"'":"\([^"]*\)".*/\1/'; }
case "$1 $2" in
  "auth import") cat > new && mv new "$(part id < new)" ;;
  "auth export") printf '['; between=; for key in cred_*; do [ -e "$key" ] || continue; printf '%s{"id":"%s"}' "$between" "$key"; between=,; done; echo ']' ;;
  "auth list")
    printf '['; between=
    for its in $(sed -n 's/.*"integrationID":"\([^"]*\)".*/\1/p' cred_* | sort -u | grep -v nosuch); do
      printf '%s{"id":"%s","name":"X","connections":[' "$between" "$its"; between=
      for key in $(grep -l "\"$its\"" cred_*); do printf '%s{"type":"credential","id":"%s"}' "$between" "$key"; between=,; done
      printf ']}'; between=,
    done; echo ']' ;;
  "api credential.remove") rm "${5#credentialID=}" ;;
  "api session.get") [ -e "${5#sessionID=}" ] ;;
  "api experimental.migration.v1.status") cat status ;;
  "api event.subscribe") mv coming ses_old; echo '{"status":"completed"}' > status; exec sleep 60 ;;
  *) exit 1 ;;
esac
"#;
        let home = tempfile::tempdir().unwrap();
        let program = home.path().join("opencode");
        fs::write(&program, PROGRAM).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        home
    }

    fn keys(home: &Path) -> Vec<String> {
        let files = fs::read_dir(home).unwrap().map(|file| file.unwrap());
        let mut keys: Vec<_> = files.filter(|file| file.file_name().to_string_lossy().starts_with("cred_")).map(|file| fs::read_to_string(file.path()).unwrap()).collect();
        keys.sort_by_key(|key| key.split_once("\"key\":").map(|(_, key)| key.to_owned()));
        keys
    }

    #[test]
    fn a_key_goes_beside_those_of_the_other_providers() {
        let home = stand_in();
        let program = home.path().join("opencode");
        let opencode = OpenCode { program: &program, home: Some(home.path()) };
        let keep = |provider: &str, key: &str| opencode.keep_key(provider, key).map(|kept| kept.keys);
        assert_eq!((keep("openrouter", "sk-or-made-up").unwrap(), keep("mistral", "made-up-2").unwrap(), keep("mistral", "made-up-3").unwrap()), (1, 2, 2));
        let kept = keys(home.path());
        assert!(kept.len() == 2 && kept[0].contains("\"made-up-3\"") && kept[1].contains("\"sk-or-made-up\""), "{kept:?}");
        // No list of processes has shown one.
        assert!(!fs::read_to_string(home.path().join("asked")).unwrap().contains("made-up"));

        for (provider, key) in [("../mistral", "made-up-3"), ("", "made-up-3"), ("--help", "made-up-3"), ("mistral", "two words"), ("mistral", "short")] {
            assert_eq!(keep(provider, key).unwrap_err().code, "EINVAL");
        }
        assert_eq!(keep("nosuch", "made-up-4").unwrap_err().code, "ENOENT");
        assert_eq!(keys(home.path()).len(), 2);
    }

    #[test]
    fn a_sign_out_forgets_all_keys_also_those_of_version_1() {
        let home = stand_in();
        let program = home.path().join("opencode");
        let opencode = OpenCode { program: &program, home: Some(home.path()) };
        assert_eq!(opencode.sign_out(home.path()).unwrap(), SignedOut { removed: false });
        opencode.keep_key("mistral", "made-up-2").unwrap();
        fs::write(home.path().join("cred_of_1"), r#"{"integrationID":"nosuch"}"#).unwrap();
        let old = home.path().join(".local/share/opencode/auth.json");
        fs::create_dir_all(old.parent().unwrap()).unwrap();
        fs::write(&old, "{}").unwrap();
        assert_eq!(opencode.sign_out(home.path()).unwrap(), SignedOut { removed: true });
        assert!(keys(home.path()).is_empty() && !old.exists());
    }

    #[test]
    fn a_conversation_that_is_gone_is_told_from_one_that_is_yet_to_come() {
        let args = |line: &str| line.split(' ').map(OsString::from).collect::<Vec<_>>();
        assert_eq!(goes_on_with(&args("run --standalone --session ses_1 --title x")), Some("ses_1"));
        assert_eq!([goes_on_with(&args("run --standalone")), goes_on_with(&args("auth list --session ses_1")), goes_on_with(&[])], [None; 3]);

        let home = stand_in();
        let (at, program) = (|name: &str| home.path().join(name), home.path().join("opencode"));
        let opencode = OpenCode { program: &program, home: Some(home.path()) };
        fs::write(at("status"), r#"{"status":"completed"}"#).unwrap();
        fs::write(at("ses_here"), "").unwrap();
        assert_eq!(["ses_here", "ses_gone"].map(|session| opencode.has_lost(session)), [false, true]);
        fs::write(at("status"), r#"{"status":"running","progress":{"label":"Migrating sessions"}}"#).unwrap();
        fs::write(at("coming"), "").unwrap();
        assert!(!opencode.has_lost("ses_old"));
        // Without the program nobody knows, and it is said that it is missing.
        assert!(!OpenCode { program: &at("none"), home: None }.has_lost("ses_old"));
    }
}
