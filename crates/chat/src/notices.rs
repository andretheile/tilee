//! What there is of the chat in the list behind the bell. Each part knows its own, and says it as it stands when somebody
//! looks.

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::Waiting;
use tilee_channels::{Asker, Notice, NoticeTile};
use tilee_kit::Answer;
use tilee_rules::agents::Agent;

use crate::Chat;
use crate::agents::Moment;
use crate::conversation::{Conversation, Mode};
use crate::playbooks::Stopped;
use crate::settings::Name;

/// What the entries say.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub(crate) enum Facts<'a> {
    #[serde(rename = "signin")]
    SignIn { agent: Agent, expires_at: &'a Moment, ended: bool },
    /// Contents that the assistant proposes for a tile, from a file or a mail.
    ProposedData { tile: NoticeTile<'a>, proposed: &'a Waiting },
    /// A run proposes changes of the person's settings; they are answered under its answer in the chat.
    SettingsProposal {
        run: &'a str,
        conversation: &'a Conversation,
        /// Whose conversation it is.
        by: Mode,
        settings: Vec<Name>,
    },
    /// The hub switched off the instructions for the assistant that came with a taken tile.
    PlaybookStopped { tile: NoticeTile<'a>, why: Stopped },
}

/// One of the list.
pub(crate) type Entry = Notice<Facts<'static>>;

impl Chat {
    pub(crate) async fn notices(&self, asker: &Asker) -> Answer<Vec<Entry>> {
        let mut notices = self.ending_sign_ins(asker).await?;
        notices.extend(self.waiting_proposals(asker).await?);
        notices.extend(self.waiting_settings(asker).await?);
        notices.extend(self.stopped_playbooks(asker).await?);
        Ok(notices)
    }
}
