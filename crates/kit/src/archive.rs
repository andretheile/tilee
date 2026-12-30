//! An account's archive: all that belongs to its workspace's content and is kept by the hub, in one file (`hub.json`). It is
//! written on one server and read on that one again, or on another.
//!
//! The file is one object. Each area has fields of its own in it, whose form nobody else knows: a type of the area that is
//! [`Archived`]. An area gives its types as it gives its routes, by a function `archive() -> Archive`:
//!
//! ```ignore
//! pub fn archive() -> Archive {
//!     Archive::new().with::<Routines>().with::<Rules>()
//! }
//! ```
//!
//! What is in a file that is read may be made up by anybody. So the types hold only what the hub itself would take:
//! `#[serde(deny_unknown_fields)]`, the types of `tilee_rules`, and [`Archived::is_right`] for what a form cannot say.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_storage::{Account, Everyone, Own, Time};

use crate::secrets::{Key, random, random_secret};
use crate::sent::misfit;
use crate::{Answer, Refusal};

/// Fields of the file that an area has.
///
/// It is made in two steps, and put into an account in two, as an account's own things are in a file of their own
/// ([`crate::Kit::change`]) and what is between the accounts is in another ([`crate::Kit::change_all`]). An area that has
/// something in only one of them leaves the other step out.
pub trait Archived: Default + Serialize + DeserializeOwned + Send + Sync + 'static {
    /// Their names. Each is there in every file.
    const FIELDS: &'static [&'static str];
    /// Whether a file that an older hub wrote has none of them. Then it is as if [`Default`] was in it, and what the account
    /// has stays.
    const IS_NEWER: bool = false;

    /// Takes in what is between the accounts.
    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, with: With) -> Answer<()> {
        _ = (everyone, account, with);
        Ok(())
    }

    /// Takes in what is the account's own.
    fn take_own(&mut self, own: &Account<'_>, with: With) -> Answer<()> {
        _ = (own, with);
        Ok(())
    }

    /// Why no export has written this, although it has the right form.
    fn is_right(&self) -> Result<(), String> {
        Ok(())
    }

    /// What of it lets others in.
    fn secrets(&self) -> Vec<&Secret> {
        Vec::new()
    }

    /// `with` is what may be believed of it, or was written.
    fn about(&self, with: With, now: Time) -> About {
        _ = (with, now);
        About::default()
    }

    /// What will not be again as it was, and what will be again that is no more.
    fn says(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Says> {
        _ = (everyone, how);
        Ok(Says::default())
    }

    /// Puts it in the place of what there is of the account between the accounts.
    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        _ = (everyone, how);
        Ok(())
    }

    /// Puts it in the place of what the account has itself.
    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        _ = (own, how);
        Ok(())
    }
}

/// What is taken along that lets somebody in: only into a file that is encrypted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct With {
    /// The secrets of public links and push addresses.
    pub tokens: bool,
    /// The agents' sessions, and until when a sign-in holds.
    pub logins: bool,
}

/// The secret of a public link or of a push address: `null` in an archive that anybody can read who has the file.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(try_from = "Option<String>")]
pub struct Secret(Option<String>);

impl TryFrom<Option<String>> for Secret {
    type Error = &'static str;

    fn try_from(secret: Option<String>) -> Result<Self, Self::Error> {
        let is_one = |secret: &String| secret.len() == 43 && secret.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
        if secret.as_ref().is_none_or(is_one) { Ok(Self(secret)) } else { Err("not a token") }
    }
}

impl Secret {
    #[must_use]
    pub fn of(secret: String, with: With) -> Self {
        Self(with.tokens.then_some(secret))
    }

    /// The secret itself, as far as it is believed.
    #[must_use]
    pub fn believed(&self, with: With) -> Option<&str> {
        self.0.as_deref().filter(|_| with.tokens)
    }

    /// What lets others in once the archive is put into the account: this secret, or one made anew where it is not believed
    /// or `leads` somewhere already.
    pub fn from_now_on(&self, how: &How, leads: impl FnOnce(&str) -> Answer<bool>) -> Answer<String> {
        match self.believed(how.with) {
            Some(secret) if !leads(secret)? => Ok(secret.to_owned()),
            _ => Ok(random_secret()),
        }
    }
}

/// What an area says of its fields.
#[derive(Debug, Default)]
pub struct About {
    /// How much there is, for the person who writes or reads the archive.
    pub counts: Vec<(&'static str, Value)>,
    /// What the scripts that write and read archives are told besides.
    pub told: Vec<(&'static str, Value)>,
    /// How much the account has that is in no archive and stays on its server.
    pub stays: Vec<(&'static str, u64)>,
    /// Whether an account that has this loses something to an archive that is read into it.
    pub is_content: bool,
}

#[derive(Debug, Default)]
pub struct Says {
    pub left_out: Vec<Item>,
    pub brought_back: Vec<Item>,
}

/// A sentence for the person whose archive it is, and the tile that it is about, if it is about one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub tile: Option<String>,
    pub text: String,
}

/// How an archive is put into an account.
pub struct How {
    pub account: Arc<str>,
    /// This server wrote it itself, of this very account: everything comes back as it was. Otherwise nothing comes along
    /// that names other people or lets others in, and what the person allowed is asked of them again.
    pub is_restore: bool,
    /// What may be believed of what lets somebody in.
    pub with: With,
    /// What the account wrote since then is newer than the archive and stays.
    pub keep_since: Option<Time>,
    pub now: Time,
    /// How much an account may keep on this server, in bytes.
    pub data_limit: u64,
    /// What all areas said, for the account's record of who sees what.
    pub said: Says,
    told: Mutex<Vec<(&'static str, Value)>>,
    then: Mutex<Vec<Then>>,
    removes: Mutex<Vec<PathBuf>>,
    ids: Key,
}

type Then = Box<dyn FnOnce(&Everyone<'_>) -> Answer<()> + Send>;

impl How {
    #[must_use]
    pub fn new(kit: &crate::Kit, account: Arc<str>, is_restore: bool, with: With, keep_since: Option<Time>) -> Self {
        let (now, data_limit, ids) = (kit.clock.now(), kit.settings.data_limit, Key::of(random::<32>().as_bytes()));
        Self { account, is_restore, with, keep_since, now, data_limit, said: Says::default(), told: Mutex::default(), then: Mutex::default(), removes: Mutex::default(), ids }
    }

    /// Has the script that reads the archive be told how something went while it was put into the account.
    pub fn tell(&self, name: &'static str, what: impl Into<Value>) {
        self.told.lock().unwrap_or_else(PoisonError::into_inner).push((name, what.into()));
    }

    /// Has `what` done between the accounts once the account's own things are replaced, as a part of the same change: for what
    /// follows there from something that only [`Archived::put_own`] sees.
    pub fn then(&self, what: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) {
        self.then.lock().unwrap_or_else(PoisonError::into_inner).push(Box::new(what));
    }

    /// Has a file in the account's folder removed once all of it is kept, for what an area has there besides.
    pub fn removes(&self, path: impl Into<PathBuf>) {
        self.removes.lock().unwrap_or_else(PoisonError::into_inner).push(path.into());
    }

    /// The id that something gets here: what the archive names by an id is a new thing on this server. It is the same one
    /// wherever the archive has the old one, whichever area it is that asks.
    #[must_use]
    pub fn new_id(&self, old: &str) -> String {
        let mut id = self.ids.sign_text(old);
        id.truncate(16);
        id
    }
}

/// All that is in the file.
#[derive(Clone, Default)]
pub struct Archive(Vec<Arc<dyn Fields>>);

impl Archive {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn with<T: Archived>(mut self) -> Self {
        self.0.push(Arc::new(Of::<T>(T::default())));
        self
    }

    #[must_use]
    pub fn and(mut self, others: Self) -> Self {
        self.0.extend(others.0);
        self
    }

    /// Reads all fields out of a file. What is left over belongs to nobody.
    pub fn read(&self, mut file: Map<String, Value>) -> Result<Read, String> {
        let read = self.0.iter().map(|fields| fields.read(&mut file)).collect::<Result<_, _>>()?;
        match file.keys().next() {
            Some(unknown) => Err(format!("it has \"{unknown}\", which no export writes")),
            None => Ok(Read(read)),
        }
    }

    /// All that an account has, half of it on the thread of the directory and half on the account's.
    pub async fn take(&self, kit: &crate::Kit, account: &str, with: With) -> Answer<Read> {
        let (mut all, of): (Vec<_>, _) = (self.0.iter().map(|fields| fields.empty()).collect(), account.to_owned());
        let between = kit.look_at_all(move |everyone| {
            all.iter_mut().try_for_each(|fields| fields.take_between(everyone, &of, with))?;
            Ok(all)
        });
        let mut all = between.await?;
        let own = kit.look(account, move |own| {
            all.iter_mut().try_for_each(|fields| fields.take_own(own, with))?;
            Ok(all)
        });
        Ok(Read(own.await?.into_iter().map(Arc::from).collect()))
    }
}

/// What is in one file, or what an account has.
#[derive(Clone)]
pub struct Read(Vec<Arc<dyn Fields>>);

impl Read {
    /// The file's fields.
    pub fn write(&self) -> Answer<Map<String, Value>> {
        let mut file = Map::new();
        for fields in &self.0 {
            file.append(&mut fields.write()?);
        }
        Ok(file)
    }

    /// Why no export has written it that says of itself that it is `with` this.
    pub fn fits(&self, with: With) -> Result<(), &'static str> {
        let mut secrets = self.0.iter().flat_map(|fields| fields.secrets());
        match with.tokens {
            true if secrets.any(|secret| secret.0.is_none()) => Err("it says that it holds the tokens, and some are missing"),
            false if secrets.any(|secret| secret.0.is_some()) => Err("it says that it holds no tokens, and holds some"),
            _ => Ok(()),
        }
    }

    #[must_use]
    pub fn about(&self, with: With, now: Time) -> About {
        let mut all = About::default();
        for fields in &self.0 {
            let About { counts, told, stays, is_content } = fields.about(with, now);
            all.counts.extend(counts);
            all.told.extend(told);
            all.stays.extend(stays);
            all.is_content |= is_content;
        }
        all
    }

    pub fn says(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Says> {
        let mut all = Says::default();
        for fields in &self.0 {
            let Says { left_out, brought_back } = fields.says(everyone, how)?;
            all.left_out.extend(left_out);
            all.brought_back.extend(brought_back);
        }
        Ok(all)
    }

    /// Puts all of it into the account, or nothing. Gives what the areas tell of it.
    pub async fn put(self, kit: &Arc<crate::Kit>, how: How) -> Answer<Vec<(&'static str, Value)>> {
        let store = Arc::clone(kit);
        let change = kit.change_all(move |everyone| {
            self.0.iter().try_for_each(|fields| fields.put_between(everyone, &how))?;
            let account = Arc::clone(&how.account);
            let folder = store.settings.data_dir.join("users").join(&*account);
            // Nothing on an account's thread ever waits for this one.
            let own = store.change(&account, move |own| {
                self.0.iter().try_for_each(|fields| fields.put_own(own, &how))?;
                Ok(how)
            });
            let How { told, then, removes, .. } = own.wait()?;
            let (told, then, removes) = (all_of(told), all_of(then), all_of(removes));
            then.into_iter().try_for_each(|then| then(everyone))?;
            everyone.after(move || {
                for path in removes {
                    // It is in no table any more, so one that stays is of no use to anybody.
                    if let Err(error) = std::fs::remove_file(folder.join(&path)) {
                        store.log.warn("import.file-left", &[("file", &path.display()), ("error", &error)]);
                    }
                }
            });
            Ok(told)
        });
        change.await
    }
}

fn all_of<T>(list: Mutex<Vec<T>>) -> Vec<T> {
    list.into_inner().unwrap_or_else(PoisonError::into_inner)
}

/// [`Archived`] of whatever type.
trait Fields: Send + Sync {
    fn empty(&self) -> Box<dyn Fields>;
    fn read(&self, file: &mut Map<String, Value>) -> Result<Arc<dyn Fields>, String>;
    fn write(&self) -> Answer<Map<String, Value>>;
    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, with: With) -> Answer<()>;
    fn take_own(&mut self, own: &Account<'_>, with: With) -> Answer<()>;
    fn secrets(&self) -> Vec<&Secret>;
    fn about(&self, with: With, now: Time) -> About;
    fn says(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Says>;
    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()>;
    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()>;
}

struct Of<T>(T);

impl<T: Archived> Fields for Of<T> {
    fn empty(&self) -> Box<dyn Fields> {
        Box::new(Self(T::default()))
    }

    fn read(&self, file: &mut Map<String, Value>) -> Result<Arc<dyn Fields>, String> {
        if T::IS_NEWER && !T::FIELDS.iter().any(|name| file.contains_key(*name)) {
            return Ok(Arc::new(Self(T::default())));
        }
        let mut own = Map::new();
        for name in T::FIELDS {
            let (name, value) = file.remove_entry(*name).ok_or_else(|| format!("it has no \"{name}\""))?;
            own.insert(name, value);
        }
        let read: T = serde_path_to_error::deserialize(Value::Object(own)).map_err(misfit)?;
        read.is_right()?;
        Ok(Arc::new(Self(read)))
    }

    fn write(&self) -> Answer<Map<String, Value>> {
        let written = serde_json::to_value(&self.0).map_err(Refusal::broken)?;
        let Value::Object(fields) = written else { return Err(Refusal::impossible("what is archived is an object")) };
        let (names, wanted): (BTreeSet<_>, BTreeSet<_>) = (fields.keys().map(String::as_str).collect(), T::FIELDS.iter().copied().collect());
        if names == wanted { Ok(fields) } else { Err(Refusal::impossible("what is archived has the fields that it names")) }
    }

    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, with: With) -> Answer<()> {
        self.0.take_between(everyone, account, with)
    }

    fn take_own(&mut self, own: &Account<'_>, with: With) -> Answer<()> {
        self.0.take_own(own, with)
    }

    fn secrets(&self) -> Vec<&Secret> {
        self.0.secrets()
    }

    fn about(&self, with: With, now: Time) -> About {
        self.0.about(with, now)
    }

    fn says(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Says> {
        self.0.says(everyone, how)
    }

    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        self.0.put_between(everyone, how)
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        self.0.put_own(own, how)
    }
}
