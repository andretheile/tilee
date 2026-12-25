//! What happens when a board takes the place of the one before, whoever sends or changes it.

use std::sync::Arc;

use serde_json::json;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Everyone, Refusal};

use crate::board::Board;
use crate::shelf::Turn;
use crate::upload::Upload;
use crate::{Boards, Both, View};

/// News: a view of an account's board is another one now. What an area keeps of a tile that is on neither view any more
/// goes.
#[derive(Clone)]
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

/// News: others may see other tiles of an account now, or see them with another right. `sharing` tells it, also when it is
/// not sure.
#[derive(Clone, Debug)]
pub struct Reshared {
    pub owner: Arc<str>,
}

impl Boards {
    /// Does something to boards to its end, also when nobody waits for it any more, so that whoever has to learn of a new
    /// board does.
    pub(crate) async fn to_its_end<T: Send + 'static>(&self, work: impl Future<Output = Answer<T>> + Send + 'static) -> Answer<T> {
        let going = self.0.kit.work.going();
        let done = tokio::spawn(async move {
            let _going = going;
            work.await
        });
        done.await.unwrap_or_else(|error| Err(Refusal::broken(error)))
    }

    /// Puts what was sent or changed in the place of views, when `may` still says so in the step that does it. What that
    /// gives comes back; with `None` nothing has changed.
    pub(crate) async fn put<T: Send + 'static>(
        &self,
        turn: &Turn<'_>,
        new: Vec<(View, Upload)>,
        may: impl FnOnce(&Everyone<'_>) -> Answer<Option<T>> + Send + 'static,
    ) -> Answer<Option<T>> {
        let kit = &self.0.kit;
        let (before, views) = (turn.boards().await?, new.iter().map(|(view, _)| *view).collect::<Vec<_>>());
        let of = views.clone();
        let (page, live, was) = (Topic::Account(Arc::clone(&turn.account)), kit.live.clone(), before.clone());
        let put = turn.put(kit, new, move |everyone, new| {
            let Some(said) = may(everyone)? else { return Ok(None) };
            everyone.after(move || {
                let mut now = was.clone();
                new.into_iter().for_each(|(view, board)| *now.of_mut(view) = board);
                for view in of {
                    let changes = now.of(view).since(was.of(view));
                    for (tile, revision) in changes.tiles {
                        live.tell(&page, &Event::new("widget", &json!({ "name": tile, "revision": revision, "view": view })));
                    }
                    // A page also shows whether something is not published yet.
                    if changes.board || was.are_same() != now.are_same() {
                        live.tell(&page, &Event::new("board", &json!({ "view": view })));
                    }
                }
            });
            Ok(Some(said))
        });
        let Some(said) = put.await? else { return Ok(None) };
        let now = turn.boards().await?;
        // What a tile held is kept for a while after it left.
        let there: Vec<_> = now.draft.folders().chain(now.published.folders()).map(|tile| (**tile).to_owned()).collect();
        kit.change(&turn.account, move |own| Ok(own.keep_only(&there)?)).await?;
        for view in views {
            let [before, now, other] = [before.of(view), now.of(view), now.of(view.other())].map(Arc::clone);
            kit.tell(&Stored { account: Arc::clone(&turn.account), view, before, now, other });
        }
        Ok(Some(said))
    }
}

impl Both<Arc<Board>> {
    pub(crate) fn are_same(&self) -> bool {
        self.draft.is_same_as(&self.published)
    }
}
