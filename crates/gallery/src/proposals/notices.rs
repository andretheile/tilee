//! What the proposals add elsewhere: to the lists of notices of their people and of the administrators, and to a board
//! that its person can propose tiles.

use std::sync::{Arc, Weak};

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use tilee_boards::{Boards, Part, Shown, To, Types, View};
use tilee_channels::{Asker, Notice};
use tilee_kit::Answer;

use super::Proposals;
use super::app::App;
use super::stored::{Proposal, State};
use crate::On;

/// So many of a kind are told of.
const TOLD: usize = 50;

pub fn begin(proposals: &Arc<Proposals>, On { channels, boards, .. }: &On<'_>) {
    boards.adds(SaysThatOneCan);
    let (on, boards) = (Arc::downgrade(proposals), Boards::clone(boards));
    channels.lists(move |asker| {
        let (on, boards) = (Weak::clone(&on), boards.clone());
        async move { if let Some(proposals) = on.upgrade() { proposals.notices(&boards, &asker).await } else { Ok(Vec::new()) } }
    });
}

/// Tells a page that tiles can be proposed.
struct SaysThatOneCan;

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OnBoard {
    /// The person can propose tiles to the gallery.
    #[schemars(extend("const" = true))]
    gallery_proposals: bool,
}

impl Part for SaysThatOneCan {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async move {
            if let To::Page { .. } = shown.to {
                shown.answer.add(OnBoard { gallery_proposals: true });
            }
            Ok(())
        })
    }

    fn says(&self, types: &mut Types<'_>) {
        types.answer_may_have::<OnBoard>();
    }
}

impl Proposals {
    async fn notices(&self, boards: &Boards, asker: &Asker) -> Answer<Vec<Notice>> {
        if asker.only_waiting {
            return Ok(Vec::new());
        }
        let account = Arc::clone(&asker.account);
        let mut theirs = self.look(move |stored| Ok(stored.of_account(&account)?)).await?;
        theirs.reverse();
        let since = Notice::new_since(self.kit.clock.now());
        let news = theirs.iter().filter(|one| !one.is_replaced && one.told.state != State::Sent).filter_map(|one| Some((one, one.ended_at.filter(|at| *at >= since)?)));
        let mut all: Vec<_> = news
            .take(TOLD)
            .map(|(Proposal { told, title, .. }, at)| {
                let facts = json!({ "kind": "proposal", "of": told.of, "proposal": told.id, "title": title, "version": told.version, "state": told.state, "reason": told.reason });
                Notice::news(format!("proposal:{}:{}", told.id, told.state.as_str()), &facts).at(at)
            })
            .collect();
        // Only its person can propose the next version. Each try that failed is another problem.
        let failed: Vec<_> = theirs.iter().filter_map(|one| Some((one, one.told.gallery_has?, one.failure.as_ref()?.at))).take(TOLD).collect();
        if !failed.is_empty() {
            let board = boards.board(&asker.account, View::Draft).await?;
            for (Proposal { told, title, tile, .. }, has, at) in failed {
                let shown = tile.as_deref().and_then(|tile| Some(json!({ "widget": tile, "title": board.tiles.get(tile)?.manifest.title_in(asker.language) })));
                let facts = json!({ "kind": "proposal-failed", "of": told.of, "proposal": told.id, "title": title, "has": has, "tile": shown });
                all.push(Notice::problem(format!("proposal-failed:{}:{at}", told.id), &facts).at(at));
            }
        }
        if asker.is_admin {
            for Proposal { told, title, handle, .. } in self.look(|stored| Ok(stored.waiting()?)).await?.into_iter().take(TOLD) {
                let facts = json!({ "kind": "admin-proposal", "of": told.of, "proposal": told.id, "title": title, "handle": handle });
                all.push(Notice::for_admins(format!("admin-proposal:{}", told.id), &facts).at(told.made_at));
            }
            if let App { failure: Some(failure), .. } = self.kit.look_at_all(App::of).await? {
                let facts = json!({ "kind": "admin-gallery-account", "failure": failure });
                all.push(Notice::for_admins(format!("admin-gallery-account:{}", failure.code), &facts).at(failure.at));
            }
        }
        Ok(all)
    }
}
