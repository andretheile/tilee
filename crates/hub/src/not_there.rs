//! What sharing asks of other areas. Of those that are not in the hub yet it gets the answers of a hub where nobody uses
//! them.

use std::sync::Arc;

use tilee_boards::{Boards, View};
use tilee_day::Day;
use tilee_gallery::Gallery;
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};
use tilee_rules::manifest::Manifest;
use tilee_sharing::{Later, Look, Picture};
use tilee_tiles::{Backdrop, Tiles};
use tilee_workbench::Workbench;

use crate::page::SaysBuild;

/// `workbench`, `gallery`, `tiles` and `day`, as sharing knows them; and what the page says.
pub(crate) struct ForSharing {
    pub says_build: SaysBuild,
    pub boards: Boards,
    pub tiles: Arc<Tiles>,
    pub day: Day,
    pub workbench: Arc<Workbench>,
    pub gallery: Gallery,
}

impl tilee_sharing::Needs for ForSharing {
    fn is_arriving(&self, owner: &str, name: &str, says: &Manifest) -> bool {
        self.workbench.is_arriving(owner, name) || says.from.as_ref().is_some_and(|from| self.gallery.is_taking(owner, &from.entry))
    }

    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>> {
        Workbench::pushed(everyone, owner)
    }

    fn complete(&self, looks: Vec<Look>) -> Later<Vec<Look>> {
        let (boards, tiles) = (self.boards.clone(), Arc::clone(&self.tiles));
        Box::pin(async move { complete(&boards, &tiles, looks).await })
    }

    fn picture(&self, account: &str) -> Later<Option<Picture>> {
        let (tiles, account) = (Arc::clone(&self.tiles), account.to_owned());
        Box::pin(async move { Ok(tiles.backdrop(&account).await?.map(|Backdrop { version, address }| Picture { version, address })) })
    }

    fn greets(&self, stream: Stream) -> Stream {
        self.says_build.greets(stream)
    }

    fn routine(&self, person: &str, routine: &str) -> Later<Option<String>> {
        let (day, person, routine) = (self.day.clone(), person.to_owned(), routine.to_owned());
        Box::pin(async move { day.routine_title(&person, &routine).await })
    }
}

async fn complete(boards: &Boards, tiles: &Tiles, mut looks: Vec<Look>) -> Answer<Vec<Look>> {
    let mut asked = Vec::with_capacity(looks.len());
    for look in &looks {
        asked.push((look.tile.clone(), boards.board(&look.tile.owner, View::Published).await?));
    }
    for (look, now) in looks.iter_mut().zip(tiles.to_others(&asked).await?) {
        look.revision = now.revision;
        if let Some(site) = &mut look.site {
            site.address = now.site;
        }
    }
    Ok(looks)
}
