//! What the areas are told of others that are not in the hub yet: the answers of a hub where nobody uses those. Each goes
//! when its area comes.

use std::future::ready;

use tilee_kit::{Answer, Everyone, Refusal, RunKind};
use tilee_sharing::{Later, Line, Look};

/// `workbench`, `gallery`, `tiles`, `channels` and `day`, as sharing knows them.
pub(crate) struct ForSharing;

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

    fn asks_on_phone(&self, _: &str, _: &str) {}

    fn tells(&self, _: &str, _: Line) {}

    fn routine(&self, _: &str, _: &str) -> Later<Option<String>> {
        Box::pin(ready(Ok(None)))
    }
}

/// `chat`, as the apps know it.
pub(crate) struct ForApps;

impl tilee_apps::Assistant for ForApps {
    fn at_work(&self, _: &str) -> Later<Vec<RunKind>> {
        Box::pin(ready(Ok(Vec::new())))
    }

    fn takes(&self, _: &str, _: tilee_apps::Asked) -> Later<Option<String>> {
        Box::pin(ready(Err(Refusal::workspace_offline())))
    }

    fn report(&self, _: &str, _: &str) -> Later<Option<tilee_apps::Report>> {
        Box::pin(ready(Ok(None)))
    }

    fn over(&self, _: &str, _: &str) -> Later<()> {
        Box::pin(ready(Ok(())))
    }
}
