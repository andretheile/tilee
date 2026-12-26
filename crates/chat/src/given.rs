//! The files and pictures that an agent gave its person, which a page shows under the words that name them. Another area has
//! them ([`Chat::shows_files`]).

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_kit::live::Event;
use tilee_kit::{Answer, By, Caller, Everyone, Own};

use crate::Chat;
use crate::message::Message;

/// Who has the files that agents give.
pub trait HasFiles: Send + Sync {
    /// Those of an account that a text names, in their order. They are looked up where something is said, so a text that names
    /// none has to cost nothing.
    fn named(&self, everyone: &Everyone<'_>, account: &str, text: &str) -> Answer<Vec<FileShown>>;

    /// Where a browser gets one, for as long as this session acts for the account.
    fn address(&self, account: &Arc<str>, id: &str, session: &Arc<str>) -> String;
}

/// A file as a page shows it.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
pub struct FileShown {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// Whether it is shown, and not only something to be saved.
    #[serde(rename = "picture")]
    pub is_picture: bool,
    /// Its type, such as `image/png`.
    #[serde(rename = "type")]
    pub kind: String,
    /// Its time is over: the page says that there was one.
    #[serde(rename = "expired", skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub is_over: bool,
}

/// A file with its address, which only a session gets.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GivenFileShown")]
pub(crate) struct Addressed<'a> {
    #[serde(flatten)]
    file: &'a FileShown,
    url: Option<String>,
}

fn addressed<'a>(has: &dyn HasFiles, files: &'a [FileShown], caller: Option<&Caller>) -> Vec<Addressed<'a>> {
    let session = caller.and_then(|caller| if let By::Session { session, .. } = &caller.by { Some((&caller.account, session)) } else { None });
    let url = |file: &FileShown| session.filter(|_| !file.is_over).map(|(account, session)| has.address(account, &file.id, session));
    files.iter().map(|file| Addressed { file, url: url(file) }).collect()
}

impl Chat {
    /// Says once who has the files that agents give, so that a page shows them under what names them.
    pub fn shows_files(&self, has: Arc<dyn HasFiles>) {
        _ = self.asks.files.set(has);
    }

    /// Shows the account's pages something that was said, to each with the addresses of its files that are for that one.
    pub(crate) fn show_message(&self, own: &Own<'_>, message: &Message) {
        let shown = json!({ "conversation": message.conversation, "message": message });
        let event = match self.asks.files.get().filter(|_| !message.files.is_empty()) {
            None => Event::new("chat", &shown),
            Some(has) => {
                let (has, files) = (Arc::clone(has), message.files.clone());
                Event::for_each("chat", move |caller| {
                    let mut shown = shown.clone();
                    shown["message"]["files"] = json!(addressed(&*has, &files, caller));
                    shown
                })
            }
        };
        self.tell(own, event);
    }

    /// Adds the files that messages name to them, as they are kept without.
    pub(crate) async fn add_files(&self, caller: &Caller, messages: &mut [Value]) -> Answer<()> {
        let Some(has) = self.asks.files.get() else { return Ok(()) };
        // What a person writes shows nothing of what is theirs already.
        let by_agent = |message: &Value| message["role"] == "agent" || message["notice"] == "told";
        let mut messages: Vec<_> = messages.iter_mut().filter(|message| by_agent(message)).collect();
        let texts: Vec<_> = messages.iter().map(|message| message["text"].as_str().unwrap_or_default().to_owned()).collect();
        let (finds, account) = (Arc::clone(has), Arc::clone(&caller.account));
        let find = move |everyone: &Everyone<'_>| texts.iter().map(|text| finds.named(everyone, &account, text)).collect::<Answer<Vec<_>>>();
        for (message, files) in messages.iter_mut().zip(self.kit.look_at_all(find).await?) {
            if !files.is_empty() {
                message["files"] = json!(addressed(&**has, &files, Some(caller)));
            }
        }
        Ok(())
    }
}
