//! What one run of a script gets of the secrets, and what it gives back.
//!
//! It gets the ones that it declares, in its environment, and a file (`BOARD_SECRETS_OUT`) in which it can write a new
//! value for each as a line `NAME=value`: many services give a new token for every one that is used. The file is the
//! runner's own, in a folder that the script's user can neither list nor change; that user can write to it alone.

use std::collections::BTreeMap;
use std::fs::{File, OpenOptions, Permissions};
use std::io::{self, Read as _};
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use tilee_rules::secrets::SecretName;

use super::{Secrets, Values, checked};

/// More than a line of the most bytes for every secret there may be.
const OUT_MAX_BYTES: u64 = 512 * 1024;
/// For the script's user, whose group the folder gives the file.
const WRITTEN_BY_ITS_GROUP: u32 = 0o620;

/// The secrets of one run. What it wrote is gone with this value unless it was [kept](Self::keep).
pub struct Given {
    secrets: Secrets,
    declared: Vec<SecretName>,
    /// What it gets in its environment.
    pub env: BTreeMap<String, String>,
    /// Those it declares that are not set.
    pub missing: Vec<SecretName>,
    out: Option<PathBuf>,
    /// The names and values that it knows beside those that are kept now.
    knows: Vec<(String, String)>,
}

/// What a run wrote.
#[derive(Debug, Default, PartialEq, Eq)]
struct Written {
    values: BTreeMap<SecretName, String>,
    /// Lines that are not for one of the secrets that it declares.
    foreign: usize,
    /// It ended in the middle of a line.
    is_cut: bool,
}

impl Secrets {
    /// For a run of a script that declares these; `folder` is where its user can write.
    pub fn give(&self, declared: &[SecretName], folder: &Path) -> io::Result<Given> {
        let kept = self.kept();
        let mut given = Given { secrets: self.clone(), declared: declared.to_vec(), env: BTreeMap::new(), missing: Vec::new(), out: None, knows: Vec::new() };
        for name in declared {
            match kept.secrets.get(name) {
                Some(secret) => {
                    given.env.insert(name.to_string(), secret.value.clone());
                    given.knows.push((name.to_string(), secret.value.clone()));
                }
                None => given.missing.push(name.clone()),
            }
        }
        if !declared.is_empty() {
            let mut unguessable = [0; 16];
            aws_lc_rs::rand::fill(&mut unguessable).map_err(io::Error::other)?;
            let out = folder.join(format!("out-{}", URL_SAFE_NO_PAD.encode(unguessable)));
            let file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&out)?;
            given.env.insert("BOARD_SECRETS_OUT".to_owned(), out.to_str().unwrap_or_default().to_owned());
            given.out = Some(out);
            file.set_permissions(Permissions::from_mode(WRITTEN_BY_ITS_GROUP))?;
        }
        Ok(given)
    }
}

impl Given {
    /// The end of what the script said, with the name of a secret in the place of every value that it can know.
    pub fn taken_out_of(&self, said: &str) -> String {
        let kept = self.secrets.kept();
        let knows = self.knows.iter().map(|(name, value)| (name.as_str(), value.as_str()));
        Values::in_speech(knows.chain(kept.secrets.iter().map(|(name, secret)| (&**name, secret.value.as_str())))).taken_out_of_end(said)
    }

    /// The same for one that goes on, by what it has written up to now.
    pub fn taken_out_so_far(&mut self, said: &str) -> String {
        // What cannot be read now is said when it is over.
        let _ = self.look();
        self.taken_out_of(said)
    }

    /// Reads what the run has written, so that its values are taken out of what it said too.
    fn look(&mut self) -> io::Result<Written> {
        let Some(out) = &self.out else { return Ok(Written::default()) };
        let text = read(out)?;
        let (lines, cut) = text.split_at(text.rfind('\n').map_or(0, |end| end + 1));
        let mut written = Written { is_cut: !cut.trim().is_empty(), ..Written::default() };
        let parts = |line: &str| line.split_once('=').and_then(|(name, value)| Some((name.to_owned(), checked(value).ok()?.to_owned())));
        for line in lines.lines().filter(|line| !line.trim().is_empty()) {
            let known = parts(line);
            let declared = known.clone().and_then(|(name, value)| Some((SecretName::try_from(name).ok()?, value))).filter(|(name, _)| self.declared.contains(name));
            match declared {
                Some((name, value)) => _ = written.values.insert(name, value),
                None => written.foreign += 1,
            }
            self.learn(known);
        }
        // What it is just writing is a value too that nobody else is to see.
        self.learn(parts(cut));
        Ok(written)
    }

    fn learn(&mut self, known: Option<(String, String)>) {
        if let Some(known) = known.filter(|known| !self.knows.contains(known)) {
            self.knows.push(known);
        }
    }

    /// Takes over what the run wrote, after its end: with `counts`, the new values are kept in the place of the old ones. What
    /// a run wrote that never began, or that connected nothing, does not count. `by` is whose script it was, for the log.
    pub fn keep(&mut self, counts: bool, by: &str) {
        let log = self.secrets.0.log.clone();
        let written = match self.look() {
            Ok(written) if counts => written,
            Ok(_) => return,
            Err(error) => return log.warn("secrets.out-unreadable", &[("by", &by), ("error", &error)]),
        };
        if written.foreign > 0 {
            log.warn("secrets.out-ignored", &[("by", &by), ("lines", &written.foreign), ("reason", &"only NAME=value lines for secrets the widget declares are applied")]);
        }
        if written.is_cut {
            log.warn("secrets.out-ignored", &[("by", &by), ("lines", &1), ("reason", &"the last line has no line end: the script ended while writing it")]);
        }
        if let Err(why) = self.secrets.store(written.values, by) {
            log.warn("secrets.out-refused", &[("by", &by), ("reason", &why.text)]);
        }
    }
}

impl Drop for Given {
    fn drop(&mut self) {
        if let Some(out) = &self.out {
            let _ = std::fs::remove_file(out);
        }
    }
}

fn read(out: &Path) -> io::Result<String> {
    let mut bytes = Vec::new();
    File::open(out)?.take(OUT_MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > OUT_MAX_BYTES {
        return Err(io::Error::from(io::ErrorKind::FileTooLarge));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::super::tests::{secrets, set};
    use super::*;

    #[test]
    fn a_run_gets_what_it_declares_and_gives_back_what_is_new() {
        let folder = tempfile::tempdir().unwrap();
        let secrets = secrets(folder.path());
        for (name, value) in [("TOKEN", "first-token"), ("OTHER", "another-value")] {
            set(&secrets, name, value);
        }
        let names = ["TOKEN", "ID"].map(|name| SecretName::try_from(name).unwrap());
        let mut given = secrets.give(&names, folder.path()).unwrap();
        assert_eq!((given.env["TOKEN"].as_str(), given.env.len(), given.missing.as_slice()), ("first-token", 2, &names[1..]));
        let out = PathBuf::from(&given.env["BOARD_SECRETS_OUT"]);
        assert_eq!(std::fs::metadata(&out).unwrap().permissions().mode() & 0o777, WRITTEN_BY_ITS_GROUP);
        std::fs::write(&out, "TOKEN=second-token\r\n\nID= new id \nOTHER=mine-now\nnothing\nID=\nTOKEN=half-a-to").unwrap();

        assert_eq!(given.look().unwrap(), Written { values: [(names[0].clone(), "second-token".into()), (names[1].clone(), "new id".into())].into(), foreign: 3, is_cut: true });
        assert_eq!(given.taken_out_of("first-token second-token mine-now another-value half-a-to"), "[secret TOKEN] [secret TOKEN] [secret OTHER] [secret OTHER] [secret TOKEN]");
        given.keep(false, "a");
        assert_eq!(secrets.values().first_in("first-token").unwrap(), &names[0]);
        given.keep(true, "a");
        assert_eq!((secrets.values().first_in("first-token"), secrets.values().first_in("second-token")), (None, Some(&names[0])));
        drop(given);
        assert!(!out.exists());

        // One that declares none has none, and the same is taken out of what it says.
        let none = secrets.give(&[], folder.path()).unwrap();
        assert_eq!((none.env.len(), none.taken_out_of("with another-value").as_str()), (0, "with [secret OTHER]"));
    }

    #[test]
    fn what_a_run_wrote_is_bounded() {
        let folder = tempfile::tempdir().unwrap();
        let secrets = secrets(folder.path());
        let mut given = secrets.give(&["TOKEN".try_into().unwrap()], folder.path()).unwrap();
        std::fs::write(&given.env["BOARD_SECRETS_OUT"], "TOKEN=x\n".repeat(OUT_MAX_BYTES as usize / 8 + 1)).unwrap();
        given.keep(true, "a");
        assert_eq!(secrets.kept().secrets.len(), 0);
    }
}
