//! What an account's archive has of the day.

use serde::{Deserialize, Serialize};
use tilee_kit::archive::{About, Archive, Archived, How, With};
use tilee_kit::{Account, Answer, Own, Time};
use tilee_rules::json;
use tilee_storage::tiles::ArchivedEntries;

use crate::{fits, routines};

/// The most that the entries of an archive take.
const LARGEST: usize = 1024 * 1024;

/// What was put into Today, the routines, and the rules of what must fit that the person watches. What tiles said for a day
/// and what the checks found stays out: it is said and found again.
#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<Entries>().with::<routines::Archived>().with::<fits::Archived>()
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entries {
    now_zone: Option<ArchivedEntries>,
}

impl Archived for Entries {
    const FIELDS: &'static [&'static str] = &["nowZone"];

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        self.now_zone = own.export_entries()?;
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        let Some(ArchivedEntries { entries, .. }) = &self.now_zone else { return Ok(()) };
        if entries.len() > LARGEST {
            return Err(format!("nowZone.entries: longer than {LARGEST} bytes"));
        }
        // Each entry is read by itself, and one that is none is left out then.
        json::parse(entries).map(drop).map_err(|_| "nowZone.entries: not JSON".into())
    }

    fn about(&self, _: With, _: Time) -> About {
        About { is_content: self.now_zone.is_some(), ..About::default() }
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        Ok(own.import_entries(self.now_zone.as_ref(), how.keep_since)?)
    }
}
