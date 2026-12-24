//! What the areas are told of others that are not in the hub yet: the answers of a hub where nobody uses those. Each goes
//! when its area comes.

use std::future::ready;

use tilee_day::Day;
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};
use tilee_meaning::{Text, Thing};
use tilee_sharing::{Later, Look, Picture};

use crate::page::SaysBuild;

/// `workbench`, `gallery` and `tiles`, as sharing knows them; and what the page and `day` say already.
pub(crate) struct ForSharing(pub SaysBuild, pub Day);

impl tilee_sharing::Needs for ForSharing {
    fn is_arriving(&self, _: &Everyone<'_>, _: &str, _: &str) -> Answer<bool> {
        Ok(false)
    }

    fn pushed(&self, _: &Everyone<'_>, _: &str) -> Answer<Vec<String>> {
        Ok(Vec::new())
    }

    fn complete(&self, looks: Vec<Look>) -> Later<Vec<Look>> {
        Box::pin(ready(Ok(looks)))
    }

    fn picture(&self, _: &str) -> Later<Option<Picture>> {
        Box::pin(ready(Ok(None)))
    }

    fn greets(&self, stream: Stream) -> Stream {
        self.0.greets(stream)
    }

    fn routine(&self, person: &str, routine: &str) -> Later<Option<String>> {
        let (day, person, routine) = (self.1.clone(), person.to_owned(), routine.to_owned());
        Box::pin(async move { day.routine_title(&person, &routine).await })
    }
}

/// `gallery`, as the search by meaning knows it.
pub(crate) struct NoLibrary;

impl tilee_meaning::Library for NoLibrary {
    fn all(&self) -> Later<Vec<Thing>> {
        Box::pin(ready(Ok(Vec::new())))
    }

    fn read<'a>(&'a self, _: &'a Thing) -> Later<Option<Text>> {
        Box::pin(ready(Ok(None)))
    }
}
