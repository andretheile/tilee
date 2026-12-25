//! What waits for a person about their own account, and what of all accounts those who run the server are told of.

use std::sync::Arc;

use serde_json::json;
use tilee_channels::{Asker, Channels, Notice};
use tilee_kit::{Answer, Everyone};
use tilee_storage::Kind;

use crate::entry::Entry;

pub(crate) fn begin(entry: &Arc<Entry>, channels: &Channels) {
    let entry = Arc::clone(entry);
    channels.lists(move |asker| {
        let this = Arc::clone(&entry);
        async move { Arc::clone(&this.kit).look_at_all(move |everyone| this.notices(everyone, &asker)).await }
    });
}

impl Entry {
    fn notices(&self, everyone: &Everyone<'_>, asker: &Asker) -> Answer<Vec<Notice>> {
        let mut notices = Vec::new();
        // Neither is the business of a page account, nor of whoever acts for one.
        let is_own = asker.account == asker.person && everyone.account(&asker.person)?.is_some_and(|account| account.kind == Kind::Person);
        if is_own && let Some(choices) = everyone.choices(&asker.person)? {
            if let Some((terms, state)) = self.texts.to_accept(&choices) {
                notices.push(Notice::waiting(format!("terms:{terms}"), &json!({ "kind": "terms", "state": state })));
            }
            if self.post.is_set_up() && everyone.address(&asker.person)?.is_none() {
                notices.push(Notice::waiting("address", &json!({ "kind": "address" })));
            }
        }
        if let Some(terms) = self.texts.terms.as_ref().filter(|_| asker.is_admin && !asker.only_waiting) {
            let without = everyone.without_terms(terms, 0)?.count;
            if without > 0 {
                notices.push(Notice::for_admins(format!("admin-terms:{terms}"), &json!({ "kind": "admin-terms", "count": without })));
            }
        }
        Ok(notices)
    }
}
