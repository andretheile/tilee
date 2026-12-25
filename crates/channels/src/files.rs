//! The files that an assistant gave its person, which go along with what it says. Another area keeps them: it says what one is
//! called, and brings it when it goes ([`crate::Channels::files`]).

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, LazyLock};

use bytes::Bytes;
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use tilee_kit::{Answer, Everyone, Refusal};
use tilee_rules::Language;
use tilee_storage::Result;

use crate::{Later, Message, Shared, WhyNot};

/// How many files go along with one message.
pub const FILES_MOST: usize = 4;

static NAMED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u:\b)file:([0-9a-f]{24})(?-u:\b)").expect("this is a pattern"));

/// A file that was given from a workspace, as a text names it: `file:` and its id.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct FileRef(String);

impl FileRef {
    #[must_use]
    pub fn id(&self) -> &str {
        &self.0
    }

    /// Each that a text names, once.
    #[must_use]
    pub fn all_in(text: &str) -> Vec<Self> {
        let mut all = Vec::new();
        for named in NAMED.captures_iter(text) {
            let file = Self(named[1].to_owned());
            if !all.contains(&file) {
                all.push(file);
            }
        }
        all
    }

    /// The file with this id, if it can be one.
    pub(crate) fn of_id(id: String) -> Option<Self> {
        (id.len() == 24 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))).then_some(Self(id))
    }
}

impl TryFrom<String> for FileRef {
    type Error = &'static str;

    fn try_from(named: String) -> std::result::Result<Self, Self::Error> {
        named.strip_prefix("file:").and_then(|id| Self::of_id(id.to_owned())).ok_or("each file must be a file:<id> reference from bin/board file give")
    }
}

impl From<FileRef> for String {
    fn from(file: FileRef) -> Self {
        file.to_string()
    }
}

impl fmt::Display for FileRef {
    fn fmt(&self, to: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(to, "file:{}", self.0)
    }
}

/// What is known of a file without reading it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KnownFile {
    pub name: String,
    /// It was given in a chat and is there still, so it may go along with what is said.
    pub may_go: bool,
}

/// A file as it goes to its person.
#[derive(Clone, Debug)]
pub struct GivenFile {
    pub name: String,
    /// Its type, such as `image/png`.
    pub kind: String,
    pub bytes: Bytes,
    /// The width and height of a picture that does not move.
    pub still: Option<(u32, u32)>,
}

/// A file that did not go along with a message that went.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FileNotSent {
    #[serde(rename = "ref")]
    pub file: FileRef,
    pub reason: WhyNot,
}

/// Which files go along with a message.
#[derive(Clone, Debug, Default)]
pub enum Along {
    #[default]
    None,
    TheNamed,
    These(Vec<FileRef>),
}

/// A file that goes along, and what it is called.
pub type Named = (FileRef, String);

type Find = Box<dyn Fn(&Everyone<'_>, &str, &FileRef) -> Result<Option<KnownFile>> + Send + Sync>;
type Read = Box<dyn Fn(Arc<str>, FileRef) -> Later<Option<GivenFile>> + Send + Sync>;

/// Who has the files.
pub struct Files {
    pub find: Find,
    pub read: Read,
}

impl Shared {
    pub fn file(&self, everyone: &Everyone<'_>, account: &str, file: &FileRef) -> Result<Option<KnownFile>> {
        self.files.get().map_or(Ok(None), |files| (files.find)(everyone, account, file))
    }

    /// The files that go along with a message.
    pub(crate) fn files_along(&self, everyone: &Everyone<'_>, account: &str, message: &Message) -> Answer<Vec<Named>> {
        let may_go = |file: &FileRef| Ok::<_, Refusal>(self.file(everyone, account, file)?.filter(|known| known.may_go).map(|known| known.name));
        let mut along: Vec<Named> = Vec::new();
        match &message.along {
            Along::None => {}
            Along::TheNamed => {
                for file in FileRef::all_in(&message.text) {
                    if let Some(name) = may_go(&file)?.filter(|_| along.len() < FILES_MOST) {
                        along.push((file, name));
                    }
                }
            }
            Along::These(files) => {
                for file in files {
                    let missing = || Refusal::missing("unknown_file", format!("there is no active given file \"{file}\" for this account"));
                    let name = may_go(file)?.ok_or_else(missing)?;
                    if along.iter().all(|(other, _)| other != file) {
                        along.push((file.clone(), name));
                    }
                }
            }
        }
        Ok(along)
    }

    /// A text as it is read away from the board, where each of the person's files has its name in the place of its id.
    pub fn with_names(&self, everyone: &Everyone<'_>, account: &str, text: &str) -> Result<String> {
        let mut names = HashMap::new();
        for file in FileRef::all_in(text) {
            if let Some(known) = self.file(everyone, account, &file)? {
                names.insert(file.0, known.name);
            }
        }
        let name = |found: &Captures<'_>| names.get(&found[1]).map_or_else(|| found[0].to_owned(), |name| format!("[{name}]"));
        Ok(NAMED.replace_all(text, name).into_owned())
    }
}

/// Says below a mail's text which files belong to it. Nothing that a workspace made but text is in a mail.
pub(crate) fn below_mail(text: String, files: &[Named], language: Language) -> String {
    if files.is_empty() {
        return text;
    }
    let names: Vec<_> = files.iter().map(|(_, name)| &name[..]).collect();
    let place = match language {
        Language::En => "Files with it, on your board in the assistant's chat under this message",
        Language::De => "Dateien dazu, auf deinem Board im Chat des Assistenten unter dieser Nachricht",
    };
    format!("{text}\n\n{place}: {}", names.join(", "))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_text_names_files() {
        let (a, b) = ("a".repeat(24), "0123456789abcdef01234567".to_owned());
        let text = format!("See file:{a}, [it](file:{b}), file:{a} and äfile:{b}; not file:{a}b, xfile:{a} or file:abc.");
        assert_eq!(FileRef::all_in(&text), [FileRef(a.clone()), FileRef(b.clone())]);
        let read = |named: String| serde_json::from_value::<FileRef>(json!(named)).map_err(|error| error.to_string());
        assert_eq!(read(format!("file:{b}")), Ok(FileRef(b.clone())));
        assert_eq!(json!(FileRef(b.clone())), format!("file:{b}"));
        for wrong in [b.clone(), format!("file:{b}0"), format!("File:{b}"), format!("file:{}", b.to_uppercase()), format!("file:{b}\n")] {
            assert_eq!(read(wrong), Err("each file must be a file:<id> reference from bin/board file give".into()));
        }
    }
}
