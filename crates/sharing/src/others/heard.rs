//! What the pages of those who have a tile hear when it holds something else, or looks different.

use std::cell::LazyCell;
use std::sync::Arc;

use serde::Serialize;
use serde_json::json;
use serde_json::value::{RawValue, to_raw_value};
use tilee_boards::{Board, Stored, TileId, View, Written};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Everyone, Time};
use tilee_rules::Language;
use tilee_storage::sharing::Told;
use tilee_storage::tiles::Kind;
use tilee_tiles::ShownAnew;

use crate::others::Look;
use crate::tells::{Again, Tells};
use crate::{Actor, Sharing, handle_of, news, reference};

pub(crate) fn begin(sharing: &Arc<Sharing>) {
    let weak = Arc::downgrade(sharing);
    sharing.kit.on(move |written: &Written| {
        if let Some(this) = weak.upgrade() {
            this.written(written);
        }
    });
    let weak = Arc::downgrade(sharing);
    sharing.kit.on(move |Stored { account, view, before, now, .. }: &Stored| {
        if let Some(this) = weak.upgrade().filter(|_| *view == View::Published) {
            let (account, before, now) = (Arc::clone(account), Arc::clone(before), Arc::clone(now));
            this.clone().aside("shares.settle-failed", async move { this.published_anew(&account, &before, &now).await });
        }
    });
    let weak = Arc::downgrade(sharing);
    sharing.kit.on(move |ShownAnew(tile): &ShownAnew| {
        if let Some(this) = weak.upgrade() {
            let tile = tile.clone();
            this.clone().aside("shares.not-told", async move { this.shown_anew(tile).await });
        }
    });
}

/// What a tile holds now, as somebody else's page hears it: with the tile's address on a board, and its name on its owner's
/// page. Behind a public link it is not said whose tile it is.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Holds<'a> {
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
    address: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    data: &'a RawValue,
    updated_at: Time,
    by: Option<&'a Told>,
}

impl Sharing {
    /// This is called where the change is kept, and asks at once who has the tile: so they hear of changes in the order in
    /// which these were made.
    fn written(self: &Arc<Self>, written: &Written) {
        let (this, tile, updated_at, by) = (Arc::clone(self), written.tile.clone(), written.updated_at, written.writer.told.clone());
        let Ok(data) = to_raw_value(&written.data) else { return };
        // A page says when its person had the tile before them; a script's word counts for nothing. What somebody wrote whom
        // the tile may not name would be told to them as somebody else's, so it counts as a look too.
        let has_looked = written.kind == Kind::Person && (written.looked || written.writer.kept.is_none());
        if let Some(person) = written.person.clone().filter(|_| has_looked) {
            let tile = tile.clone();
            self.aside("tile-news.look-lost", self.kit.change_all(move |everyone| news::looked(everyone, &person, &[tile], Some(updated_at))));
        }
        self.aside("shared-data.not-told", self.kit.look_at_all(move |everyone| this.tell_of(everyone, &tile, &data, updated_at, by.as_ref())));
    }

    /// Whoever may be told who wrote it hears one event and everybody else another, and not one each: every connection then
    /// sends the same bytes.
    fn tell_of(&self, everyone: &Everyone<'_>, tile: &TileId, data: &RawValue, updated_at: Time, by: Option<&Told>) -> Answer<()> {
        // A tile that has just left the board is still shared for a moment.
        if self.boards.here(&tile.owner, View::Published).is_some_and(|board| !board.tiles.contains_key(&tile.name)) {
            return Ok(());
        }
        let viewers = self.viewers(everyone, &tile.owner, &tile.name)?;
        if !viewers.is_empty() {
            let address = reference(&handle_of(everyone, &tile.owner)?, &tile.name);
            let event = |by| Event::new("shared-data", &Holds { address: Some(&address), name: None, data, updated_at, by });
            let (named, unnamed) = (LazyCell::new(|| event(by)), LazyCell::new(|| event(None)));
            for (viewer, admission) in viewers {
                self.kit.live.tell(&Topic::Account(viewer.into()), if admission.named { &named } else { &unnamed });
            }
        }
        let event = |name, by| Event::new("data", &Holds { address: None, name, data, updated_at, by });
        let (named, unnamed) = (LazyCell::new(|| event(Some(&*tile.name), by)), LazyCell::new(|| event(Some(&*tile.name), None)));
        for (visit, admission) in self.visits.seeing(everyone, tile)? {
            visit.line.tell(if admission.named { &named } else { &unnamed });
        }
        if let Some(link) = everyone.audience(&tile.owner, &tile.name)?.link {
            self.kit.live.tell(&Topic::Link(link.hash.into()), &event(None, None));
        }
        Ok(())
    }

    /// What `before` and this board differ in is told to those who have the tiles, once what follows from it is done.
    async fn published_anew(self: &Arc<Self>, account: &Arc<str>, before: &Arc<Board>, now: &Arc<Board>) -> Answer<()> {
        let other_theme = before.theme != now.theme;
        let mut looks: Vec<Look> = now
            .tiles
            .iter()
            .filter(|(name, tile)| other_theme || before.tiles.get(*name).is_none_or(|before| before.revision != tile.revision || before.manifest != tile.manifest))
            .map(|(name, tile)| Look::of(TileId { owner: Arc::clone(account), name: name.clone() }, tile.revision.clone(), &tile.manifest))
            .collect();
        self.complete(&mut looks.iter_mut().collect::<Vec<_>>()).await?;
        let (this, owner, before, now) = (Arc::clone(self), account.to_string(), Arc::clone(before), Arc::clone(now));
        let told = self.write(Actor::Hub, account, move |everyone, board, tells| {
            this.follow(everyone, &owner, board, tells)?;
            tells.page();
            for look in looks {
                // One that came right after it is told by itself.
                if board.tiles.get(&look.tile.name).map(|tile| &tile.revision) == now.tiles.get(&look.tile.name).map(|tile| &tile.revision) {
                    this.tell_look(everyone, &before, &now, &look, tells)?;
                }
            }
            Ok(())
        });
        told.await
    }

    /// Has whoever has the tile open take it anew.
    async fn shown_anew(self: &Arc<Self>, tile: TileId) -> Answer<()> {
        let board = self.published(&tile.owner).await?;
        // One that is only on the draft is seen by nobody else.
        let Some(about) = board.tiles.get(&tile.name) else { return Ok(()) };
        let mut look = Look::of(tile, about.revision.clone(), &about.manifest);
        self.complete(&mut [&mut look]).await?;
        let (this, owner) = (Arc::clone(self), Arc::clone(&look.tile.owner));
        self.write(Actor::Hub, &owner, move |everyone, _, tells| this.tell_revision(everyone, &look, tells)).await
    }

    fn tell_look(&self, everyone: &Everyone<'_>, before: &Board, now: &Board, look: &Look, tells: &mut Tells) -> Answer<()> {
        let TileId { owner, name } = &look.tile;
        let (was, is) = (before.tiles.get(name), &now.tiles[name]);
        let described_so = was.is_some_and(|was| was.manifest == is.manifest);
        let titled_so = was.is_some_and(|was| Language::ALL.into_iter().all(|language| was.manifest.title_in(language) == is.manifest.title_in(language)));
        let viewers = self.viewers(everyone, owner, name)?.into_iter().map(|(viewer, _)| viewer);
        if !titled_so {
            // What waits for them names it.
            tells.shared(viewers);
        } else if !described_so {
            tells.again(Again::Shared, viewers);
        } else if was.is_some_and(|was| was.revision != is.revision) {
            return self.tell_revision(everyone, look, tells);
        }
        self.tell_link(everyone, look, tells)
    }

    /// Whoever has the tile hears its revision, and takes it anew if they have another one.
    fn tell_revision(&self, everyone: &Everyone<'_>, look: &Look, tells: &mut Tells) -> Answer<()> {
        let Look { tile: TileId { owner, name }, revision, .. } = look;
        let event = Event::new("shared-widget", &json!({ "ref": reference(&handle_of(everyone, owner)?, name), "revision": revision }));
        for (viewer, _) in self.viewers(everyone, owner, name)? {
            tells.event(&viewer, event.clone());
        }
        let event = Event::new("widget", &json!({ "name": name, "revision": revision }));
        for (visit, _) in self.visits.seeing(everyone, &look.tile)? {
            tells.line(visit.line.clone(), event.clone());
        }
        self.tell_link(everyone, look, tells)
    }

    fn tell_link(&self, everyone: &Everyone<'_>, look: &Look, tells: &mut Tells) -> Answer<()> {
        if let Some(link) = everyone.audience(&look.tile.owner, &look.tile.name)?.link {
            tells.link(link.hash, Event::new("widget", &json!({ "revision": look.revision })));
        }
        Ok(())
    }
}
