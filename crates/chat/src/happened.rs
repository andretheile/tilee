//! What happens to an account that its person has to know although nobody asked for it: it stands in the chat with their
//! assistant.

use std::any::Any;
use std::sync::Arc;

use tilee_boards as boards;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_workbench::NewConnector;
use tilee_workspaces::{Ended, Paired, RequestEnded};

use crate::Chat;
use crate::conversation::Conversation;
use crate::message::Notice;

impl Chat {
    pub(crate) fn says_what_happens(&self) {
        // Somebody else may have the password, and have connected something of theirs.
        self.says_of(|Paired { account }: &Paired| (account, say!("workspace.connected")));
        self.says_of(|NewConnector { account, name }: &NewConnector| (account, say!("workspace.connector_connected", name = &**name)));
        self.says_of(|RequestEnded { account, why }: &RequestEnded| {
            let what = match why {
                Ended::Failed => say!("workspace.request_failed"),
                Ended::Expired => say!("workspace.request_expired"),
            };
            (account, what)
        });
        self.says_of(|boards::Notice { account, what }: &boards::Notice| (account, what.clone()));
    }

    /// Whose such news is, and what stands in their chat then.
    fn says_of<N: Any + Send + Sync>(&self, what: impl Fn(&N) -> (&Arc<str>, Sentence) + Send + Sync + 'static) {
        let chat = self.clone();
        self.kit.on(move |news: &N| {
            let (account, what) = what(news);
            let (chat, account) = (chat.clone(), Arc::clone(account));
            let kit = Arc::clone(&chat.kit);
            kit.work.begin(async move {
                let says = chat.clone();
                let change = chat.kit.change(&account, move |own| says.notice(own, Conversation::Assistant, Notice::Workspace, what));
                if let Err(refusal) = change.await {
                    chat.kit.log.warn("notice-not-kept", &[("account", &format_args!("@{account}")), ("error", &refusal)]);
                }
            });
        });
    }
}
