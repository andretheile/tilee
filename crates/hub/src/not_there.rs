//! What the areas are told of others that are not in the hub yet: the answers of a hub where nobody uses those. Each goes
//! when its area comes.

use std::collections::{BTreeMap, BTreeSet};
use std::future::ready;
use std::sync::Arc;

use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};
use tilee_meaning::{Text, Thing};
use tilee_sharing::{Later, Line, Look, Picture, Writer};
use tilee_workbench::Workbench;

use crate::page::SaysBuild;

/// `workbench`, `gallery`, `tiles`, `channels` and `day`, as sharing knows them.
pub(crate) struct ForSharing {
    pub build: SaysBuild,
    pub workbench: Arc<Workbench>,
}

impl tilee_sharing::Needs for ForSharing {
    fn is_arriving(&self, _: &Everyone<'_>, owner: &str, name: &str) -> Answer<bool> {
        Ok(self.workbench.is_arriving(owner, name))
    }

    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>> {
        Workbench::pushed(everyone, owner)
    }

    fn complete(&self, looks: Vec<Look>) -> Later<Vec<Look>> {
        Box::pin(ready(Ok(looks)))
    }

    fn picture(&self, _: &str) -> Later<Option<Picture>> {
        Box::pin(ready(Ok(None)))
    }

    fn greets(&self, stream: Stream) -> Stream {
        self.build.greets(stream)
    }

    fn writers(&self, _: &str, _: BTreeSet<String>) -> Later<BTreeMap<String, Writer>> {
        Box::pin(ready(Ok(BTreeMap::new())))
    }

    fn is_for_the_board(&self, _: &str, _: &str) -> Later<bool> {
        Box::pin(ready(Ok(false)))
    }

    fn asks_on_phone(&self, _: &str, _: &str) {}

    fn tells(&self, _: &str, _: Line) {}

    fn routine(&self, _: &str, _: &str) -> Later<Option<String>> {
        Box::pin(ready(Ok(None)))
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
