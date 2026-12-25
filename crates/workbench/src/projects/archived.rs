//! Projects are in no archive. That one is on record is its person's yes to the code of others, for this workspace. So a
//! restore finds the record where it was, with what the settings are set to, and the workspace fetches the code again.
//! Another workspace in the place of this one comes without: its person adds the projects there.

use serde::{Deserialize, Serialize};
use tilee_kit::archive::{self, About, How, With};
use tilee_kit::{Account, Answer, Own, Time};
use tilee_storage::Record as _;

use super::record::Project;
use super::request::Request;
use super::settings;

/// How much an archive leaves out.
#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Archived {
    #[serde(skip)]
    projects: usize,
    #[serde(skip)]
    settings: usize,
}

impl archive::Archived for Archived {
    const FIELDS: &'static [&'static str] = &[];

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        (self.projects, self.settings) = (own.all::<Project>()?.len(), settings::count(own)?);
        Ok(())
    }

    fn about(&self, _: With, _: Time) -> About {
        let count = |number: usize| u64::try_from(number).unwrap_or(u64::MAX);
        About { stays: vec![("projects", count(self.projects)), ("projectSettings", count(self.settings))], is_content: self.projects > 0, ..About::default() }
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        if how.is_restore {
            return Ok(());
        }
        let mut are_others = false;
        for project in own.all::<Project>()? {
            are_others |= settings::forget(own, &project.about.name)?;
            own.delete::<Project>(project.id())?;
        }
        for request in own.all::<Request>()? {
            own.delete::<Request>(request.id())?;
        }
        if are_others { settings::are_others(own) } else { Ok(()) }
    }
}
