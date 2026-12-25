//! What sharing asks of other areas. Of those that are not in the hub yet it gets the answers of a hub where nobody uses
//! them.

use tilee_day::Day;
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};
use tilee_sharing::Later;

use crate::page::SaysBuild;

/// `workbench` and `day`, as sharing knows them; and what the page says.
pub(crate) struct ForSharing {
    pub says_build: SaysBuild,
    pub day: Day,
}

impl tilee_sharing::Needs for ForSharing {
    fn is_arriving(&self, _: &Everyone<'_>, _: &str, _: &str) -> Answer<bool> {
        Ok(false)
    }

    fn pushed(&self, _: &Everyone<'_>, _: &str) -> Answer<Vec<String>> {
        Ok(Vec::new())
    }

    fn greets(&self, stream: Stream) -> Stream {
        self.says_build.greets(stream)
    }

    fn routine(&self, person: &str, routine: &str) -> Later<Option<String>> {
        let (day, person, routine) = (self.day.clone(), person.to_owned(), routine.to_owned());
        Box::pin(async move { day.routine_title(&person, &routine).await })
    }
}
