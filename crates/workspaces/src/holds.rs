//! While the files of a workspace are written to an archive, or read from one, nobody starts or stops it. Whoever does that
//! holds it, with a file that says until when.

use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use tilee_kit::Time;

/// The longest that somebody holds one without saying so again, and a minute for clocks that differ.
const LONGEST: Duration = Duration::from_secs(61 * 60);

#[derive(Deserialize)]
struct Hold {
    until: Time,
    #[serde(default)]
    why: String,
}

/// Why nobody may start or stop the account's workspace now, for whoever is refused it; `None` when they may.
pub(crate) fn on(data: &Path, account: &str, now: Time) -> Option<String> {
    let hold: Hold = serde_json::from_slice(&std::fs::read(data.join("holds").join(format!("{account}.json"))).ok()?).ok()?;
    let what = if hold.why == "import" { "read (scripts/import-workspace)" } else { "written (scripts/export-workspace)" };
    let holds = hold.until > now && hold.until <= now + LONGEST;
    holds.then(|| format!("it is held while its archive is {what}, until {} unless that ends sooner", hold.until))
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
            on(data.path(), "1", now)
        };
        let until = |time: &str, why: &str| holds(&format!(r#"{{"since":"","until":"2026-06-01T{time}:00.000Z","why":"{why}","owner":"x"}}"#));
        assert_eq!(until("12:30", "import").unwrap(), "it is held while its archive is read (scripts/import-workspace), until 2026-06-01T12:30:00.000Z unless that ends sooner");
        assert!(until("13:00", "export").unwrap().contains("written (scripts/export-workspace)"));
        assert_eq!((until("12:00", "export"), until("13:02", "export"), holds("{"), on(data.path(), "2", now)), (None, None, None, None));
    }
}
