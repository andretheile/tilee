//! What the areas are told of others that are not in the hub yet: the answers of a hub where nobody uses those. Each goes
//! when its area comes.

use std::future::ready;

use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};
use tilee_sharing::{Later, Line, Look, Picture};

use crate::page::SaysBuild;

/// `workbench`, `gallery`, `tiles`, `channels` and `day`, as sharing knows them.
pub(crate) struct ForSharing(pub SaysBuild);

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

    fn asks_on_phone(&self, _: &str, _: &str) {}

    fn tells(&self, _: &str, _: Line) {}

    fn routine(&self, _: &str, _: &str) -> Later<Option<String>> {
        Box::pin(ready(Ok(None)))
    }
}
