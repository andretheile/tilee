//! What waits for a person, what is broken and what is new: the list behind the bell. It is made anew whenever somebody
//! looks at it, of what every area says of its own; what is kept here is only what the person saw and put away.

use std::collections::{HashMap, HashSet};
use std::marker::PhantomData;
use std::pin::Pin;
use std::sync::{Arc, PoisonError, RwLock};

use futures_util::future::try_join_all;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_kit::typed::Form;
use tilee_kit::{Answer, Caller, Everyone, Kit, Time};
use tilee_rules::Language;
use tilee_storage::{Kind, Result, Text};

/// The event that says that an account's list changed.
pub const NOTICES: &str = "notices";
/// For how many days something is new.
const NEW_FOR: i64 = 30;
/// What begins so is a problem that only the page knows, and that it leaves out itself once it was put away.
const OF_PAGE: &str = "page:";
/// How many of these are kept as put away.
const OF_PAGE_KEPT: i64 = 100;

/// Who looks at the list.
#[derive(Clone, Debug)]
pub struct Asker {
    /// Whose board it is about.
    pub account: Arc<str>,
    /// Who looks: the account itself, or a person who acts for it. What is only a person's own, such as their e-mail
    /// address, stands in the list when both are the same.
    pub person: Arc<str>,
    /// That person is one of those who run the server.
    pub is_admin: bool,
    /// What the person reads.
    pub language: Language,
    /// Only what waits is asked for. Whatever else would take time to find out can be left out.
    pub only_waiting: bool,
}

impl Asker {
    /// The person behind a request, who looks at everything.
    pub(crate) fn of(everyone: &Everyone<'_>, admins: &[String], caller: &Caller) -> Result<Self> {
        Self::new(everyone, admins, &caller.account, caller.person().unwrap_or(&caller.account), false)
    }

    /// An account's own person, asked for what waits for them.
    pub(crate) fn waiting(everyone: &Everyone<'_>, admins: &[String], account: &Arc<str>) -> Result<Self> {
        Self::new(everyone, admins, account, account, true)
    }

    fn new(everyone: &Everyone<'_>, admins: &[String], account: &Arc<str>, person: &Arc<str>, only_waiting: bool) -> Result<Self> {
        let is_admin = everyone.account(person)?.is_some_and(|known| known.kind == Kind::Person && admins.contains(&known.handle));
        Ok(Self { account: Arc::clone(account), person: Arc::clone(person), is_admin, language: everyone.language(person)?, only_waiting })
    }
}

/// The parts of the list, in its order: what waits for the person's yes or sign-in, what is broken, what is new, and what
/// is for those who run the server.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "NoticeGroup")]
enum Group {
    Waiting,
    Problems,
    New,
    Admin,
}

/// The list as the page gets it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "NoticesResponse")]
pub struct List {
    /// Part by part, and the newest first in each.
    #[schemars(with = "Vec<Entry>")]
    notices: Vec<Value>,
    /// The page's own problems that the person put away.
    page_dismissed: Vec<String>,
    /// How much waits for the person.
    waiting: u32,
}

/// An entry behind the bell. What it is about, and so what else it has, depends on its kind.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NoticeEntry")]
struct Entry<'a> {
    /// Each area says which there are of its own ([`Notices::say`]).
    #[serde(flatten)]
    #[schemars(skip)]
    facts: &'a Value,
    /// The same thing in another version, or a problem that happens again, has another one.
    key: &'a str,
    group: Group,
    at: Option<Time>,
    /// Only of what is new.
    #[serde(skip_serializing_if = "Option::is_none")]
    unread: Option<bool>,
    /// Whether the person can put it away before what it is about is done.
    dismissable: bool,
}

/// A tile, as an entry names it.
#[derive(Clone, Copy, Debug, Serialize, JsonSchema)]
pub struct NoticeTile<'a> {
    pub widget: &'a str,
    /// `null` when it is not on the account's board.
    pub title: Option<&'a str>,
}

/// An entry of the list.
///
/// Its `key` names the thing and its version, or when it happened: what a person put away stays away as long as the key is
/// the same. Its facts are what the page makes its sentence and its button of. `F` is all that an area says in its entries:
/// an enum with the `kind` of each. A person's devices are told of what waits with the same facts.
#[derive(Clone, Debug)]
pub struct Notice<F = Value> {
    key: String,
    group: Group,
    at: Option<Time>,
    /// Written already, so that they may borrow from what the area has at hand.
    facts: Value,
    of: PhantomData<fn(F)>,
}

impl<F: Serialize> Notice<F> {
    /// It waits for the person's answer.
    pub fn waiting(key: impl Into<String>, facts: &F) -> Self {
        Self::new(Group::Waiting, key, facts)
    }

    /// It is broken.
    pub fn problem(key: impl Into<String>, facts: &F) -> Self {
        Self::new(Group::Problems, key, facts)
    }

    /// It is new. Whoever lists it leaves out what is older than [`Notice::new_since`].
    pub fn news(key: impl Into<String>, facts: &F) -> Self {
        Self::new(Group::New, key, facts)
    }

    /// It is for those who run the server.
    pub fn for_admins(key: impl Into<String>, facts: &F) -> Self {
        Self::new(Group::Admin, key, facts)
    }

    fn new(group: Group, key: impl Into<String>, facts: &F) -> Self {
        Self { key: key.into(), group, at: None, facts: json!(facts), of: PhantomData }
    }
}

impl<F> Notice<F> {
    /// Since when, or when it happened.
    #[must_use]
    pub fn at(self, at: Time) -> Self {
        Self { at: Some(at), ..self }
    }

    /// As the list keeps those of all areas.
    fn of_any(self) -> Notice {
        let Self { key, group, at, facts, .. } = self;
        Notice { key, group, at, facts, of: PhantomData }
    }
}

impl Notice {
    /// From when on something is new at this moment.
    #[must_use]
    pub fn new_since(now: Time) -> Time {
        now.days_before(NEW_FOR)
    }

    pub(crate) fn key(&self) -> &str {
        &self.key
    }

    pub(crate) fn facts(&self) -> &Value {
        &self.facts
    }

    pub(crate) fn waits(&self) -> bool {
        self.group == Group::Waiting
    }

    /// What waits for an answer stays until there is one, but that somebody has no e-mail address they may leave so.
    fn can_go(&self) -> bool {
        matches!(self.group, Group::New | Group::Problems) || self.facts["kind"] == "address"
    }

    fn shown(&self, seen: bool) -> Value {
        let Self { key, group, at, facts, .. } = self;
        json!(Entry { facts, key, group: *group, at: *at, unread: (*group == Group::New).then_some(!seen), dismissable: self.can_go() })
    }
}

type Listed = Pin<Box<dyn Future<Output = Answer<Vec<Notice>>> + Send>>;

/// What an area lists.
#[derive(Clone)]
struct Lists {
    lists: Arc<dyn Fn(Asker) -> Listed + Send + Sync>,
    /// Adds its kinds to the page's type of an entry.
    says: fn(&mut Form),
}

/// What all areas list.
#[derive(Default)]
pub struct Notices(RwLock<Vec<Lists>>);

impl Notices {
    pub fn add<F, L>(&self, lists: impl Fn(Asker) -> L + Send + Sync + 'static)
    where
        F: JsonSchema + 'static,
        L: Future<Output = Answer<Vec<Notice<F>>>> + Send + 'static,
    {
        let lists = Arc::new(move |asker| -> Listed {
            let listed = lists(asker);
            Box::pin(async move { Ok(listed.await?.into_iter().map(Notice::of_any).collect()) })
        });
        self.0.write().unwrap_or_else(PoisonError::into_inner).push(Lists { lists, says: Form::adds_kinds::<Entry<'_>, F> });
    }

    fn areas(&self) -> Vec<Lists> {
        self.0.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// Has the page's types say which kinds of entries there are.
    pub fn say(&self, form: &mut Form) {
        self.areas().iter().for_each(|area| (area.says)(form));
    }

    /// Everything there is now, also what was put away.
    pub async fn all(&self, asker: &Asker) -> Answer<Vec<Notice>> {
        let listed = self.areas().into_iter().map(|area| (area.lists)(asker.clone()));
        Ok(try_join_all(listed).await?.into_iter().flatten().collect())
    }

    /// How much waits for the person of an account.
    pub async fn waiting(&self, kit: &Kit, account: &Arc<str>) -> Answer<u32> {
        let (admins, of) = (kit.settings.admins.clone(), Arc::clone(account));
        let asker = kit.look_at_all(move |everyone| Ok(Asker::waiting(everyone, &admins, &of)?)).await?;
        let (listed, of) = (self.all(&asker).await?, Arc::clone(account));
        kit.look_at_all(move |everyone| Ok(count(&Marks::of(everyone, &of)?.left(&listed)))).await
    }
}

fn count(left: &[&Notice]) -> u32 {
    left.iter().filter(|notice| notice.waits()).count() as u32
}

/// What an account saw and put away, by its key: `notice_seen`.
pub struct Marks(HashMap<String, Mark>);

struct Mark {
    seen: bool,
    put_away: bool,
}

/// Why something cannot be put away.
pub enum Stays {
    /// It is not in the list.
    Unknown,
    Waits,
}

impl Marks {
    pub fn of(everyone: &Everyone<'_>, account: &str) -> Result<Self> {
        let mut marks = everyone.db().prepare_cached("SELECT key, seen_at IS NOT NULL, dismissed_at IS NOT NULL FROM notice_seen WHERE user_id = ?")?;
        let marks = marks.query_map([account], |row| Ok((row.get(0)?, Mark { seen: row.get(1)?, put_away: row.get(2)? })))?;
        Ok(Self(marks.collect::<rusqlite::Result<_>>()?))
    }

    fn is_put_away(&self, key: &str) -> bool {
        self.0.get(key).is_some_and(|mark| mark.put_away)
    }

    /// Without what was put away.
    pub fn left<'a>(&self, listed: &'a [Notice]) -> Vec<&'a Notice> {
        listed.iter().filter(|notice| !(notice.can_go() && self.is_put_away(&notice.key))).collect()
    }

    /// The list as the page gets it.
    pub fn shown(&self, listed: &[Notice]) -> List {
        let mut left = self.left(listed);
        left.sort_by(|a, b| a.group.cmp(&b.group).then(b.at.cmp(&a.at)).then(a.key.cmp(&b.key)));
        let mut page_dismissed: Vec<String> = self.0.iter().filter(|(key, mark)| key.starts_with(OF_PAGE) && mark.put_away).map(|(key, _)| key.clone()).collect();
        page_dismissed.sort();
        let notices = left.iter().map(|notice| notice.shown(self.0.get(&notice.key).is_some_and(|mark| mark.seen))).collect();
        List { notices, page_dismissed, waiting: count(&left) }
    }
}

/// The person saw these, and says whether any of them was new.
pub fn see(everyone: &Everyone<'_>, account: &str, listed: &[Notice], keys: &[String]) -> Result<bool> {
    let new: HashSet<&str> = listed.iter().filter(|notice| notice.group == Group::New).map(Notice::key).collect();
    let mut any = false;
    tidy(everyone, account, listed)?;
    for key in keys.iter().filter(|key| new.contains(&key[..])) {
        let mut sees = everyone
            .db()
            .prepare_cached("INSERT INTO notice_seen (user_id, key, seen_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET seen_at = COALESCE(seen_at, excluded.seen_at)")?;
        sees.execute((account, key, Text(everyone.now())))?;
        any = true;
    }
    Ok(any)
}

/// Puts one away.
pub fn put_away(everyone: &Everyone<'_>, account: &str, listed: &[Notice], key: &str) -> Result<std::result::Result<(), Stays>> {
    if !key.starts_with(OF_PAGE) {
        match listed.iter().find(|notice| notice.key == key) {
            None => return Ok(Err(Stays::Unknown)),
            Some(notice) if !notice.can_go() => return Ok(Err(Stays::Waits)),
            Some(_) => {}
        }
    }
    clear(everyone, account, listed, &[key.to_owned()])?;
    Ok(Ok(()))
}

/// Puts away what of these can be, and says whether that was any.
pub fn clear(everyone: &Everyone<'_>, account: &str, listed: &[Notice], keys: &[String]) -> Result<bool> {
    let can_go: HashSet<&str> = listed.iter().filter(|notice| notice.can_go()).map(Notice::key).collect();
    let mut any = false;
    tidy(everyone, account, listed)?;
    for key in keys.iter().filter(|key| key.starts_with(OF_PAGE) || can_go.contains(&key[..])) {
        let mut puts = everyone.db().prepare_cached(
            "INSERT INTO notice_seen (user_id, key, dismissed_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET dismissed_at = COALESCE(dismissed_at, excluded.dismissed_at)",
        )?;
        puts.execute((account, key, Text(everyone.now())))?;
        any = true;
    }
    // The hub does not know when the page's own are over, so only the last ones are kept.
    let mut caps = everyone.db().prepare_cached(
        "DELETE FROM notice_seen WHERE user_id = ?1 AND key IN (
           SELECT key FROM notice_seen WHERE user_id = ?1 AND key LIKE 'page:%' ORDER BY dismissed_at DESC, key LIMIT -1 OFFSET ?2)",
    )?;
    caps.execute((account, OF_PAGE_KEPT))?;
    Ok(any)
}

/// Forgets that something was put away, as it is over: when it happens again it is there again.
pub fn over(everyone: &Everyone<'_>, account: &str, key: &str) -> Result<()> {
    everyone.db().prepare_cached("DELETE FROM notice_seen WHERE user_id = ? AND key = ?")?.execute([account, key])?;
    Ok(())
}

/// Forgets the marks of what is not listed any more, a while after they were made.
fn tidy(everyone: &Everyone<'_>, account: &str, listed: &[Notice]) -> Result<()> {
    let keys: Vec<&str> = listed.iter().map(Notice::key).collect();
    let mut tidies = everyone.db().prepare_cached(
        "DELETE FROM notice_seen WHERE user_id = ? AND max(COALESCE(seen_at, ''), COALESCE(dismissed_at, '')) < ?
           AND key NOT LIKE 'page:%' AND key NOT IN (SELECT value FROM json_each(?))",
    )?;
    tidies.execute((account, Text(Notice::new_since(everyone.now())), json!(keys).to_string()))?;
    Ok(())
}
