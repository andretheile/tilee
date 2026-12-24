//! What sharing asks of other areas. Of those that are not in the hub yet it gets the answers of a hub where nobody uses
//! them.

use std::future::ready;
use std::sync::Arc;

use tilee_boards::{Boards, View};
use tilee_day::Day;
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};
use tilee_meaning::{Text, Thing};
use tilee_sharing::{Later, Look, Picture};
use tilee_tiles::{Backdrop, Tiles};

use crate::page::SaysBuild;

/// `workbench`, `gallery`, `tiles` and `day`, as sharing knows them; and what the page says.
pub(crate) struct ForSharing {
    pub says_build: SaysBuild,
    pub boards: Boards,
    pub tiles: Arc<Tiles>,
    pub day: Day,
}

impl tilee_sharing::Needs for ForSharing {
    fn is_arriving(&self, _: &Everyone<'_>, _: &str, _: &str) -> Answer<bool> {
        Ok(false)
    }

    fn pushed(&self, _: &Everyone<'_>, _: &str) -> Answer<Vec<String>> {
        Ok(Vec::new())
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
