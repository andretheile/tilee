//! What the areas are told of others that are not in the hub yet: the answers of a hub where nobody uses those. Each goes
//! when its area comes.

use std::future::ready;
use std::sync::Arc;

use tilee_kit::{Answer, Everyone};
use tilee_sharing::{Later, Line, Look};
use tilee_workbench::Workbench;

/// `workbench`, `gallery`, `tiles`, `channels` and `day`, as sharing knows them.
pub(crate) struct ForSharing(pub Arc<Workbench>);

impl tilee_sharing::Needs for ForSharing {
    fn is_arriving(&self, _: &Everyone<'_>, owner: &str, name: &str) -> Answer<bool> {
        Ok(self.0.is_arriving(owner, name))
    }

    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>> {
        Workbench::pushed(everyone, owner)
    }

    fn complete(&self, looks: Vec<Look>) -> Later<Vec<Look>> {
        Box::pin(ready(Ok(looks)))
    }

    fn asks_on_phone(&self, _: &str, _: &str) {}

    fn tells(&self, _: &str, _: Line) {}

    fn routine(&self, _: &str, _: &str) -> Later<Option<String>> {
        Box::pin(ready(Ok(None)))
    }
}
