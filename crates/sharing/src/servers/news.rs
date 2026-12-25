//! What came of something that nobody here did: for the pages of whom it is about, and for the server's monitoring.

use std::sync::Arc;

use serde_json::json;
use tilee_kit::Answer;
use tilee_kit::live::{Event, Topic};
use tilee_servers::{Given, News, Part, Received};

use super::OtherServers;
use super::taken::{Holds, Taken};

impl OtherServers {
    pub(super) fn tell(self: &Arc<Self>, news: Vec<News>) {
        for one in news {
            match one {
                News::Given { share } => self.given_is(&share),
                // Whether an offer is still on its way is said with it.
                News::Heard { share } => self.changed(&share.owner, &["shares"]),
                News::Offered { share } | News::Ended { share } => self.received_is(&share),
                News::Outdated { share } => {
                    // Whoever has no page open gets it when they come to their board.
                    if self.kit.live.hearing(&Topic::Account(share.person.as_str().into())) > 0 {
                        self.aside(Arc::clone(self).fetch(share));
                    }
                }
                News::Changed { share, parts } => self.aside(Arc::clone(self).is_other(share, parts)),
                News::Met { server, standing } => self.kit.happened("server.met", [("server", json!(server)), ("standing", json!(standing))]),
                News::Doubted { server } => self.kit.happened("server.doubted", [("server", json!(server))]),
                News::Refused { server, why } => self.kit.happened("server.refused", [("server", json!(server)), ("why", json!(why))]),
            }
        }
    }

    /// Something that somebody here gave stands otherwise now.
    pub(super) fn given_is(&self, Given { owner, server, state, .. }: &Given) {
        self.kit.happened("tile.given", [("account", json!(owner)), ("server", json!(server)), ("now", json!(state))]);
        self.changed(owner, &["shares"]);
    }

    /// The same for something that somebody here was given.
    pub(super) fn received_is(&self, Received { person, server, state, .. }: &Received) {
        self.kit.happened("tile.received", [("account", json!(person)), ("server", json!(server)), ("now", json!(state))]);
        self.changed(person, &["shared", "notices"]);
    }

    /// The pages of an account ask for these again.
    fn changed(&self, account: &str, what: &[&'static str]) {
        let pages = Topic::Account(account.into());
        what.iter().for_each(|what| self.kit.live.tell(&pages, &Event::changed(what)));
    }

    /// To look at a tile is what has a newer copy fetched.
    async fn fetch(self: Arc<Self>, Received { person, server, owner, widget, .. }: Received) -> Answer<()> {
        self.records(move |servers| servers.look(&person, &server, &owner.handle, &widget)).await?;
        self.send_soon();
        Ok(())
    }

    /// A tile is another one now for the person who looks at it.
    async fn is_other(self: Arc<Self>, share: Received, parts: Vec<Part>) -> Answer<()> {
        let person = share.person.clone();
        let look = self.records(move |servers| {
            let Some(tile) = Taken::of(servers, &share)? else { return Ok(None) };
            let data = if parts.contains(&Part::Data) { servers.data(&share.person, &share.server, &share.share)? } else { None };
            // Whether it can be shown at all, what it is called and its size come with the board and the list.
            let is_another = parts.contains(&Part::Tile) || data.as_ref().is_some_and(|data| data.at.is_none());
            Ok((!is_another).then_some((tile, data, parts)))
        });
        let Some((tile, data, parts)) = look.await? else {
            self.changed(&person, &["shared"]);
            return Ok(());
        };
        let pages = Topic::Account(person.into());
        if parts.contains(&Part::Page) {
            self.kit.live.tell(&pages, &Event::new("shared-widget", &json!({ "ref": tile.address.to_string(), "revision": tile.revision })));
        }
        if data.is_some() {
            self.kit.live.tell(&pages, &Event::new("shared-data", &Holds::of(data, Some(&tile.address))));
        }
        Ok(())
    }
}
