//! What is done at every start: what ended meanwhile is forgotten, and whoever runs the server reads in its log when
//! something that they set does nothing, or something that they may need is missing.

use std::sync::Arc;
use std::time::Duration;

use tilee_kit::{Answer, Everyone};
use tilee_storage::Kind;

use crate::entry::Entry;
use crate::joining::Registration;
use crate::store;
use crate::texts::Texts;

/// The addresses at which the page shows a text, in the languages that it has. An account may be older than that.
const IMPRINT: [&str; 2] = ["imprint", "impressum"];
const TERMS: [&str; 2] = ["terms", "nutzungsbedingungen"];

/// How often it is looked what ended while the hub runs.
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

pub(crate) fn begin(entry: &Arc<Entry>, registration: Registration) {
    let kit = Arc::clone(&entry.kit);
    entry.kit.work.every("ended", DAY, move || kit.change_all(|everyone| Ok(store::forget_ended(everyone)?))).soon();
    note(entry, registration);
}

fn note(entry: &Arc<Entry>, registration: Registration) {
    let (log, Texts { privacy, imprint, terms }) = (&entry.kit.log, &entry.texts);
    if entry.post.is_set_up() && !privacy {
        log.warn("mail.no-privacy-notice", &[("set", &"PRIVACY_FILE"), ("so", &"no page that asks for an address links a privacy notice")]);
    }
    if registration == Registration::Open && !imprint {
        log.warn("imprint.none", &[("set", &"IMPRINT_FILE"), ("so", &"anybody may register here and no page links an imprint, which your law may ask for")]);
    }
    if registration == Registration::Open && terms.is_none() {
        log.warn("terms.none", &[("set", &"TERMS_FILE"), ("so", &"anybody may register here and nobody accepts terms of use")]);
    }
    let this = Arc::clone(entry);
    entry.kit.work.begin(async move {
        let noted = Arc::clone(&this.kit).look_at_all(move |everyone| this.note_accounts(everyone));
        _ = noted.await;
    });
}

impl Entry {
    fn note_accounts(&self, everyone: &Everyone<'_>) -> Answer<()> {
        let log = &self.kit.log;
        for handle in &self.kit.settings.admins {
            match everyone.called(handle)? {
                Some(account) if account.kind == Kind::Page => {
                    log.warn("admins.page-account", &[("ADMINS", handle), ("so", &"it is a page account and ignored, as only persons are administrators")]);
                }
                Some(_) => {}
                None => log.info("admins.no-account", &[("ADMINS", handle)]),
            }
        }
        for (event, text, addresses) in [("imprint.handle", "imprint", IMPRINT), ("terms.handle", "terms of use", TERMS)] {
            for handle in addresses {
                if everyone.called(handle)?.is_some() {
                    log.warn(event, &[("account", &handle), ("so", &format_args!("/{handle} shows the {text}, and the account has no page there"))]);
                }
            }
        }
        Ok(())
    }
}
