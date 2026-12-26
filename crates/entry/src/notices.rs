//! What waits for a person about their own account, and what of all accounts those who run the server are told of.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_channels::{Asker, Channels, Notice};
use tilee_kit::{Answer, Everyone};
use tilee_storage::Kind;

use crate::entry::Entry;
use crate::store::overview;
use crate::texts::ToAccept;

/// What the entries say.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum Facts {
    Terms {
        state: ToAccept,
    },
    /// The person has none, with which they could set a new password themselves.
    Address,
    /// So many have not accepted the terms.
    AdminTerms {
        count: usize,
    },
}

pub(crate) fn begin(entry: &Arc<Entry>, channels: &Channels) {
    let entry = Arc::clone(entry);
    channels.lists(move |asker| {
        let this = Arc::clone(&entry);
        async move { Arc::clone(&this.kit).look_at_all(move |everyone| this.notices(everyone, &asker)).await }
    });
}

impl Entry {
    fn notices(&self, everyone: &Everyone<'_>, asker: &Asker) -> Answer<Vec<Notice<Facts>>> {
        let mut notices = Vec::new();
        // Neither is the business of a page account, nor of whoever acts for one.
        let is_own = asker.account == asker.person && everyone.account(&asker.person)?.is_some_and(|account| account.kind == Kind::Person);
        if is_own && let Some(choices) = everyone.choices(&asker.person)? {
            if let Some((terms, state)) = self.texts.to_accept(&choices) {
                notices.push(Notice::waiting(format!("terms:{terms}"), &Facts::Terms { state }));
            }
            if self.post.is_set_up() && everyone.address(&asker.person)?.is_none() {
                notices.push(Notice::waiting("address", &Facts::Address));
            }
        }
        if let Some(terms) = self.texts.terms.as_ref().filter(|_| asker.is_admin && !asker.only_waiting) {
            let without = overview::without_terms(everyone, terms, 0)?.count;
            if without > 0 {
                notices.push(Notice::for_admins(format!("admin-terms:{terms}"), &Facts::AdminTerms { count: without }));
            }
        }
        Ok(notices)
    }
}
