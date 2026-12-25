//! Secrets: the keys and tokens that a tile's scripts need.
//!
//! A value is entered on the page, which seals it for the runner's key; the hub passes on what it cannot read. The
//! runner keeps the values in its own home, and tells the hub their names alone. No value is ever logged or sent.

mod given;
mod values;

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use tilee_clock::Time;
use tilee_log::Log;
use tilee_rules::said::Sentence;
use tilee_rules::secrets::{MAX, SecretName, VALUE_MAX_BYTES};
use tokio::sync::mpsc::UnboundedSender;

use crate::own_file::{OwnFile, VersionOne};
use crate::reports::{Kind, Report, Reports, Whole};
use crate::said::say;
use crate::sealed::{Key, Purpose, Sealed};
use crate::triggers::{Answer, Kinds, aside};
pub use given::Given;
pub use values::Values;

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Secrets(Arc<Inner>);

struct Inner {
    /// Made with every start, so that what was sealed for an earlier one never opens again.
    key: Key,
    /// No agent and no script can read them, because each runs as another user.
    are_safe: bool,
    kept: Mutex<Kept>,
    file: OwnFile<Kept>,
    news: UnboundedSender<News>,
    reports: Reports,
    log: Log,
}

/// What the scripts have to know of the secrets.
#[derive(Debug, PartialEq, Eq)]
pub enum News {
    /// The person entered it, be it with the value that it had: whatever wants it runs again.
    Entered(SecretName),
    /// It has another value, or none any more: what runs has the one from before.
    Changed(SecretName),
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Kept {
    version: VersionOne,
    #[serde(deserialize_with = "with_a_name")]
    secrets: BTreeMap<SecretName, Secret>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Secret {
    value: String,
    updated_at: Time,
}

/// The entries that are secrets. Which names there may be has become fewer: one of these does not take the others with it.
fn with_a_name<'de, D: Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<SecretName, Secret>, D::Error> {
    let entries = BTreeMap::<String, Value>::deserialize(deserializer)?;
    Ok(entries.into_iter().filter_map(|(name, secret)| Some((SecretName::try_from(name.as_str()).ok()?, Secret::deserialize(secret).ok()?))).collect())
}

impl Secrets {
    pub fn open(file: PathBuf, are_safe: bool, news: UnboundedSender<News>, reports: Reports, log: Log) -> io::Result<Self> {
        let key = Key::new().map_err(io::Error::other)?;
        let (file, kept) = OwnFile::<Kept>::open(file, &log)?;
        let kept = kept.ok().flatten().unwrap_or_default();
        Ok(Self(Arc::new(Inner { key, are_safe, kept: Mutex::new(kept), file, news, reports, log })))
    }

    /// What the hub asks of them.
    pub fn answer(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct Set {
            name: SecretName,
            #[serde(flatten)]
            value: Sealed,
        }
        #[derive(Deserialize)]
        struct Delete {
            name: SecretName,
        }
        let this = self.clone();
        kinds.add("secret-set", move |Set { name, value }: Set| {
            let this = this.clone();
            aside(move || this.set(name, &value))
        });
        let this = self.clone();
        kinds.add("secret-delete", move |Delete { name }: Delete| {
            let this = this.clone();
            aside(move || this.delete(&name))
        });
    }

    /// What the page sealed for the runner; `None` when it was not for its key, or not for this purpose.
    pub fn unsealed(&self, sealed: &Sealed, purpose: Purpose<'_>) -> Option<String> {
        self.0.key.open(sealed, purpose)
    }

    /// What the person stored under a name.
    pub fn value(&self, name: &SecretName) -> Option<String> {
        self.kept().secrets.get(name).map(|secret| secret.value.clone())
    }

    /// Their values as they are now, to be looked for in what leaves the workspace.
    pub fn values(&self) -> Values {
        Values::in_files(self.kept().secrets.iter().map(|(name, secret)| (name, secret.value.as_str())))
    }

    /// The same for what an agent says, in which also a short one is looked for.
    pub fn values_in_speech(&self) -> Values<String> {
        Values::in_speech(self.kept().secrets.iter().map(|(name, secret)| (&**name, secret.value.as_str())))
    }

    /// Which there are, and the key that the page seals a value with.
    pub fn report(&self) -> impl Report + use<> {
        let this = self.clone();
        Whole::new("/api/workspace/secrets", move || {
            let kept = this.kept();
            let secrets: Vec<_> = kept.secrets.iter().map(|(name, secret)| json!({ "name": name, "updatedAt": secret.updated_at })).collect();
            let mut report = json!({ "secrets": secrets, "publicKey": this.0.key.public() });
            // Without this word the hub offers no secrets.
            if this.0.are_safe {
                report["protected"] = true.into();
            }
            Some(report)
        })
    }

    fn set(&self, name: SecretName, value: &Sealed) -> Answer {
        let Some(value) = self.0.key.open(value, Purpose::Secret(&name)) else { return Answer::no(say!("secret.not_decrypted", name = &*name)) };
        let value = match checked(&value) {
            Ok(value) => value.to_owned(),
            Err(reason) => return Answer::no(say!("secret.not_stored", name = &*name, reason = reason)),
        };
        match self.store(BTreeMap::from([(name.clone(), value)]), "page") {
            Ok(()) => {
                let _ = self.0.news.send(News::Entered(name));
                Answer::yes()
            }
            Err(why) => Answer::no(why),
        }
    }

    /// Keeps these values in the place of the ones that there are; all of them, or none and why.
    fn store(&self, values: BTreeMap<SecretName, String>, by: &str) -> Result<(), Sentence> {
        let mut kept = self.kept();
        let mut next = kept.clone();
        let updated_at = SystemTime::now().into();
        let new: BTreeMap<_, _> = values.into_iter().filter(|(name, value)| next.secrets.get(name).is_none_or(|secret| secret.value != *value)).collect();
        let names: Vec<_> = new.keys().cloned().collect();
        next.secrets.extend(new.into_iter().map(|(name, value)| (name, Secret { value, updated_at })));
        if next.secrets.len() > MAX && next.secrets.len() > kept.secrets.len() {
            return Err(say!("secret.too_many", n = MAX));
        }
        self.change(&mut kept, next, names, "secrets.set", by)
    }

    fn delete(&self, name: &SecretName) -> Answer {
        let mut kept = self.kept();
        let mut next = kept.clone();
        if next.secrets.remove(name).is_none() {
            return Answer::yes_with(say!("secret.not_set", name = &**name));
        }
        self.change(&mut kept, next, vec![name.clone()], "secrets.deleted", "page").map_or_else(Answer::no, |()| Answer::yes())
    }

    /// Puts something else in the place of what is kept, once that is written; `names` are those that are another now.
    fn change(&self, kept: &mut Kept, next: Kept, names: Vec<SecretName>, event: &str, by: &str) -> Result<(), Sentence> {
        if names.is_empty() {
            return Ok(());
        }
        self.0.file.write(&next).map_err(|error| Sentence::plain(format!("the secrets could not be written: {error}")))?;
        *kept = next;
        self.0.log.info(event, &[("names", &names.iter().map(|name| &**name).collect::<Vec<_>>().join(",")), ("by", &by)]);
        for name in names {
            let _ = self.0.news.send(News::Changed(name));
        }
        self.0.reports.changed(Kind::Secrets);
        Ok(())
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.0.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A value as it is kept, without the spaces around it; or why it is not.
fn checked(value: &str) -> Result<&str, Sentence> {
    let value = value.trim();
    if value.is_empty() {
        return Err(say!("secret.value_empty"));
    }
    if value.len() > VALUE_MAX_BYTES {
        return Err(say!("secret.value_too_large"));
    }
    // No environment can hold it.
    if value.contains('\0') {
        return Err(say!("secret.value_nul"));
    }
    Ok(value)
}

#[cfg(test)]
pub mod tests {
    use std::path::Path;

    use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

    use super::*;
    use crate::sealed::tests::seal;

    pub fn with_news(folder: &Path) -> (Secrets, UnboundedReceiver<News>) {
        let log = Log::new(Box::new(drop));
        let (tell, news) = unbounded_channel();
        (Secrets::open(folder.join("secrets.json"), true, tell, Reports::new(log.clone()), log).unwrap(), news)
    }

    pub fn secrets(folder: &Path) -> Secrets {
        with_news(folder).0
    }

    pub fn set(secrets: &Secrets, name: &str, value: &str) -> Value {
        let sealed = Sealed::deserialize(seal(value, secrets.0.key.public(), "board-secret", name)).unwrap();
        serde_json::to_value(secrets.set(name.try_into().unwrap(), &sealed)).unwrap()
    }

    #[test]
    fn values_are_kept_and_only_their_names_are_told() {
        let folder = tempfile::tempdir().unwrap();
        let before = secrets(folder.path());
        assert_eq!(set(&before, "API_KEY", "  a value \n"), json!({ "ok": true, "message": "" }));
        assert_eq!(set(&before, "OTHER", "another"), json!({ "ok": true, "message": "" }));
        assert_eq!(serde_json::to_value(before.delete(&"OTHER".try_into().unwrap())).unwrap(), json!({ "ok": true, "message": "" }));
        let deleted = serde_json::to_value(before.delete(&"OTHER".try_into().unwrap())).unwrap();
        assert_eq!(deleted, json!({ "ok": true, "message": "OTHER was not set.", "messageSaid": { "code": "secret.not_set", "values": { "name": "OTHER" } } }));
        let after = secrets(folder.path());
        let kept = after.kept().clone();
        assert_eq!(kept.secrets.iter().map(|(name, secret)| (&**name, secret.value.as_str())).collect::<Vec<_>>(), [("API_KEY", "a value")]);
        assert_ne!(before.0.key.public(), after.0.key.public());
    }

    #[test]
    fn a_value_that_cannot_be_kept_is_refused_with_why() {
        let folder = tempfile::tempdir().unwrap();
        let secrets = secrets(folder.path());
        for (value, code) in [(" \n ", "secret.value_empty"), ("a\0b", "secret.value_nul")] {
            let answer = set(&secrets, "API_KEY", value);
            assert_eq!((&answer["ok"], &answer["messageSaid"]["values"]["reason"]["code"]), (&json!(false), &json!(code)));
        }
        let sealed = Sealed::deserialize(seal("value", secrets.0.key.public(), "board-secret", "ANOTHER")).unwrap();
        assert!(serde_json::to_string(&secrets.set("API_KEY".try_into().unwrap(), &sealed)).unwrap().contains("secret.not_decrypted"));
        for n in 0..MAX {
            assert_eq!(set(&secrets, &format!("KEY_{n}"), "value")["ok"], true);
        }
        assert_eq!(set(&secrets, "ONE_MORE", "value")["message"], "This workspace keeps at most 50 secrets; delete one first. Nothing was stored.");
        assert_eq!(set(&secrets, "KEY_1", "another")["ok"], true);
    }

    #[test]
    fn who_runs_scripts_hears_of_what_changes() {
        let folder = tempfile::tempdir().unwrap();
        let (secrets, mut news) = with_news(folder.path());
        let key = || SecretName::try_from("API_KEY").unwrap();
        for value in ["one", "one"] {
            set(&secrets, "API_KEY", value);
        }
        secrets.store(BTreeMap::from([(key(), "two".into())]), "a").unwrap();
        secrets.delete(&key());
        let heard: Vec<_> = std::iter::from_fn(|| news.try_recv().ok()).collect();
        assert_eq!(heard, [News::Changed(key()), News::Entered(key()), News::Entered(key()), News::Changed(key()), News::Changed(key())]);
    }

    #[test]
    fn the_file_of_an_earlier_runner_is_read() {
        let folder = tempfile::tempdir().unwrap();
        let text = json!({ "version": 1, "secrets": {
            "API_KEY": { "value": "v", "updatedAt": "2026-09-13T12:26:40.123Z" },
            // Was allowed once.
            "XAI_KEY": { "value": "v", "updatedAt": "2026-09-13T12:26:40.123Z" },
        } });
        std::fs::write(folder.path().join("secrets.json"), text.to_string()).unwrap();
        let secrets = secrets(folder.path());
        let kept = secrets.kept();
        assert_eq!(kept.secrets.iter().map(|(name, secret)| format!("{name} {}", secret.updated_at)).collect::<Vec<_>>(), ["API_KEY 2026-09-13T12:26:40.123Z"]);
    }
}
