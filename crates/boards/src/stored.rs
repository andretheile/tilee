//! What happens when a workspace sends a board.

use std::sync::Arc;

use serde_json::json;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Everyone, Refusal};

use crate::board::Board;
use crate::upload::Upload;
use crate::{Boards, View};

/// News: a view of an account's board is another one now. What an area keeps of a tile that is on neither view any more
/// goes.
pub struct Stored {
    pub account: Arc<str>,
    pub view: View,
    /// What it was until now; without tiles where nothing was ever sent.
    pub before: Arc<Board>,
    pub now: Arc<Board>,
    /// The board in the other view.
    pub other: Arc<Board>,
}

impl Stored {
    /// Whether the tile has a folder in one of the two views.
    #[must_use]
    pub fn has(&self, tile: &str) -> bool {
        self.now.has(tile) || self.other.has(tile)
    }
}

impl Boards {
    /// Puts what was sent in the place of a view, when `may` still says so in the step that does it.
    ///
    /// It goes on to its end also when nobody waits for it any more, so that whoever has to learn of a new board does.
    pub(crate) async fn take(&self, account: &Arc<str>, view: View, upload: Upload, may: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<()> {
        let (boards, account, going) = (self.clone(), Arc::clone(account), self.0.kit.work.going());
        let stored = tokio::spawn(async move {
            let _going = going;
            boards.replace(account, view, upload, may).await
        });
        stored.await.unwrap_or_else(|error| Err(Refusal::broken(error)))
    }

    async fn replace(&self, account: Arc<str>, view: View, upload: Upload, may: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<()> {
        let kit = &self.0.kit;
        let turn = self.0.shelf.turn(&account).await?;
        let (before, other) = (turn.board(view).await?, turn.board(view.other()).await?);
        self.0.space.fits(&account, turn.size(view).await?, upload.size()?).await?;
        let told = {
            let (live, account, before, other) = (kit.live.clone(), Arc::clone(&account), Arc::clone(&before), Arc::clone(&other));
            move |now: &Arc<Board>| {
                let page = Topic::Account(account);
                let changes = now.since(&before);
                for (tile, revision) in changes.tiles {
                    live.tell(&page, &Event::new("widget", &json!({ "name": tile, "revision": revision, "view": view })));
                }
                // A page also shows whether something is not published yet.
                if changes.board || before.is_same_as(&other) != now.is_same_as(&other) {
                    live.tell(&page, &Event::new("board", &json!({ "view": view })));
                }
            }
        };
        turn.put(kit, view, upload, move |everyone, now| {
            may(everyone)?;
            let now = Arc::clone(now);
            everyone.after(move || told(&now));
            Ok(())
        })
        .await?;
        let now = turn.board(view).await?;
        let stored = Stored { account, view, before, now, other };
        // What a tile held is kept for a while after it left.
        let there: Vec<_> = stored.now.folders().chain(stored.other.folders()).map(|tile| (**tile).to_owned()).collect();
        kit.change(&stored.account, move |own| Ok(own.keep_only(&there)?)).await?;
        drop(turn);
        kit.tell(&stored);
        Ok(())
    }
}
