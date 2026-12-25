//! While the files of a workspace are written to an archive, or read from one, nobody starts or stops it. Whoever does that
//! holds it, with a file that says until when.

//!
//! A hold is only changed in a change of what is between the accounts, which one process at a time makes. So of two who
//! want one in the same moment, one gets it; and the hub, which looks at it in such a change too, begins nothing after that.

use std::os::unix::fs::DirBuilderExt as _;
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{fs, io};

use serde::{Deserialize, Serialize};
use tilee_kit::{Answer, Everyone, Refusal, Time};

/// The longest that somebody holds one without saying so again.
pub(crate) const LONGEST: Duration = Duration::from_secs(60 * 60);
/// For clocks that differ.
const SPARE: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Hold {
    since: Time,
    pub until: Time,
    why: String,
    /// A word that only the one who holds it has.
    pub owner: String,
}

impl Hold {
    /// Why nobody may start or stop the workspace now, for whoever is refused it.
    pub fn why(&self) -> String {
        let what = if self.why == "import" { "read (scripts/import-workspace)" } else { "written (scripts/export-workspace)" };
        format!("it is held while its archive is {what}, until {} unless that ends sooner", self.until)
    }
}

fn file(data: &Path, account: &str) -> PathBuf {
    data.join("holds").join(format!("{account}.json"))
}

/// Who holds the account's workspace now.
pub(crate) fn on(data: &Path, account: &str, now: Time) -> Option<Hold> {
    let hold: Hold = serde_json::from_slice(&fs::read(file(data, account)).ok()?).ok()?;
    (hold.until > now && hold.until <= now + LONGEST + SPARE).then_some(hold)
}

/// Holds it for so long, to write its archive (`export`) or to read one (`import`), or goes on to; or who holds it instead.
/// `renews`: only one that this owner has now, as somebody may have released it.
pub(crate) fn take(everyone: &Everyone<'_>, data: &Path, account: &str, owner: &str, why: &str, long: Duration, renews: bool) -> Answer<Result<Hold, Option<Hold>>> {
    let now = everyone.now();
    let held = on(data, account, now);
    if held.as_ref().map_or(renews, |hold| hold.owner != owner) {
        return Ok(Err(held));
    }
    let hold = Hold { since: held.map_or(now, |hold| hold.since), until: now + long.min(LONGEST), why: why.to_owned(), owner: owner.to_owned() };
    let file = file(data, account);
    let written = fs::DirBuilder::new().recursive(true).mode(0o700).create(data.join("holds")).and_then(|()| tilee_disk::replace(&file, &serde_json::to_vec(&hold)?));
    written.map_err(Refusal::broken)?;
    Ok(Ok(hold))
}

/// Ends the hold of this owner, or anybody's. Whether there was one.
pub(crate) fn release(everyone: &Everyone<'_>, data: &Path, account: &str, owner: Option<&str>) -> Answer<bool> {
    let held = on(data, account, everyone.now());
    if held.as_ref().is_some_and(|hold| owner.is_some_and(|owner| hold.owner != owner)) {
        return Ok(false);
    }
    match fs::remove_file(file(data, account)) {
        Ok(()) => Ok(held.is_some()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(Refusal::broken(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_until_its_time_and_no_longer_than_one_may() {
        let data = tempfile::tempdir().unwrap();
        std::fs::create_dir(data.path().join("holds")).unwrap();
        let now: Time = "2026-06-01T12:00:00.000Z".parse().unwrap();
        let holds = |text: &str| {
            std::fs::write(data.path().join("holds/1.json"), text).unwrap();
            on(data.path(), "1", now).map(|hold| hold.why())
        };
        let until = |time: &str, why: &str| holds(&format!(r#"{{"since":"2026-06-01T11:00:00.000Z","until":"2026-06-01T{time}:00.000Z","why":"{why}","owner":"x"}}"#));
        assert_eq!(until("12:30", "import").unwrap(), "it is held while its archive is read (scripts/import-workspace), until 2026-06-01T12:30:00.000Z unless that ends sooner");
        assert!(until("13:00", "export").unwrap().contains("written (scripts/export-workspace)"));
        assert_eq!((until("12:00", "export"), until("13:02", "export"), holds("{"), on(data.path(), "2", now)), (None, None, None, None));
    }
}
