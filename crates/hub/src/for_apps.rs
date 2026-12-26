//! The chat, as the apps that people connect to their board know it.

use std::sync::Arc;

use tilee_apps::{Asked, Assistant, Later, Report, Status};
use tilee_chat::{Chat, Coming, Ended, Through, Took};
use tilee_kit::{Kit, RunKind};
use tokio::sync::broadcast::{self, Sender, error::RecvError};

/// So many runs may end before somebody who waits for one looks again.
const ENDS: usize = 256;

pub(crate) struct ForApps {
    kit: Arc<Kit>,
    chat: Chat,
    /// The ids of runs that are over, as they end.
    ended: Sender<String>,
}

impl ForApps {
    pub fn new(kit: &Arc<Kit>, chat: Chat) -> Self {
        let (ended, _) = broadcast::channel(ENDS);
        let tells = ended.clone();
        // Mostly nobody waits.
        kit.on(move |news: &Ended| _ = tells.send(news.run.id.clone()));
        Self { kit: Arc::clone(kit), chat, ended }
    }
}

impl Assistant for ForApps {
    fn at_work(&self, account: &str) -> Later<Vec<RunKind>> {
        let chat = self.chat.clone();
        Box::pin(self.kit.look(account, move |own| chat.at_work(own)))
    }

    fn taken(&self, account: &str, key: &str) -> Later<Option<String>> {
        let (chat, key) = (self.chat.clone(), key.to_owned());
        Box::pin(self.kit.look(account, move |own| chat.answering(own, &key)))
    }

    fn takes(&self, account: &str, Asked { text, key, app, waits }: Asked) -> Later<Option<String>> {
        let (chat, account) = (self.chat.clone(), account.into());
        Box::pin(async move {
            Ok(match chat.takes(&account, Coming { waits: Some(waits), text, key, tile: None, through: Through::App(app) }).await? {
                Took::Run(run) => Some(run.id),
                Took::Answer(_) => None,
            })
        })
    }

    fn report(&self, account: &str, run: &str) -> Later<Option<Report>> {
        let (chat, run) = (self.chat.clone(), run.to_owned());
        Box::pin(self.kit.look(account, move |own| {
            let report = chat.report(own, &run)?;
            Ok(report.map(|report| Report { status: status(report.run.status), key: report.key, answer: report.answer, failure: report.failure, suggestion: report.suggestion }))
        }))
    }

    fn over(&self, _: &str, run: &str) -> Later<()> {
        let (mut ended, run) = (self.ended.subscribe(), run.to_owned());
        Box::pin(async move {
            loop {
                match ended.recv().await {
                    Ok(over) if over != run => {}
                    // Too many ended at once: this one may be among them.
                    Ok(_) | Err(RecvError::Lagged(_) | RecvError::Closed) => return Ok(()),
                }
            }
        })
    }
}

fn status(status: tilee_chat::Status) -> Status {
    match status {
        tilee_chat::Status::Queued => Status::Queued,
        tilee_chat::Status::Running => Status::Running,
        tilee_chat::Status::Done => Status::Done,
        tilee_chat::Status::Failed => Status::Failed,
        tilee_chat::Status::Cancelled => Status::Cancelled,
    }
}
