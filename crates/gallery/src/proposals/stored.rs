//! What is stored of the proposals, of tiles and of looks. Each has its files exactly as its person saw them, and none is
//! changed: what an entry has become since is another proposal.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{Connection, OptionalExtension as _, Params, Row, params};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::to_string;
use tilee_check::Problem;
use tilee_check::gallery::{Card, Worded, Words};
use tilee_kit::secrets::random;
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_net::RepositoryFailure;
use tilee_rules::names::TileName;
use tilee_rules::projects::{Hosts, Name};
use tilee_rules::taken::{File, PAGE};
use tilee_storage::Text;

use super::folder::Kind;
use crate::{json, tile};

type Result<T> = rusqlite::Result<T>;

/// So many of an account wait at once, and so many on the whole server.
const WAITING: u32 = 5;
const WAITING_ON_HUB: u32 = 200;
/// The administrators see so many, the newest.
const LISTED: u32 = 200;
/// A send that takes longer than this broke off, and another one may begin. It has to be longer than a send may take.
pub const LEASE: Duration = Duration::from_mins(5);
/// The gallery is asked at most this often how something stands.
pub(crate) const ASKED_EVERY: Duration = Duration::from_mins(1);
/// So many are asked about in one go.
const ASKED_AT_ONCE: u32 = 10;

pub struct Stored<'a> {
    db: &'a Connection,
    now: Time,
    /// Where people see the repository of the gallery.
    at: &'a str,
}

/// What a proposal is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProposalOf")]
pub enum Thing {
    Tile,
    Look,
}

/// Where a proposal stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProposalState")]
pub enum State {
    /// For an administrator.
    Waiting,
    Sending,
    /// Its pull request is open at the gallery.
    Sent,
    /// The gallery took it.
    Merged,
    /// The gallery closed it and did not take it.
    Closed,
    /// An administrator did not send it.
    Declined,
    /// It was not as it has to be when it was to be sent.
    Refused,
}

/// A proposal as its person sees it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProposalView")]
pub struct Told {
    pub id: String,
    /// What it is of.
    pub of: Thing,
    pub state: State,
    /// What it is called in the gallery, and its version there.
    pub name: String,
    pub version: u32,
    pub made_at: Time,
    /// Where its pull request is.
    link: Option<String>,
    /// What the administrator who did not send it wrote.
    pub reason: Option<String>,
    /// Why it was refused.
    problems: Vec<Problem>,
    /// The version of the entry that it was made of.
    entry_version: u32,
    /// The gallery has this version already, and so it could not be sent.
    pub gallery_has: Option<u32>,
}

/// A proposal with what an administrator sees besides.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AdminProposal")]
pub struct Proposal {
    #[serde(flatten)]
    pub told: Told,
    pub title: String,
    /// What its person was called here when they proposed it. The gallery is told that name.
    pub handle: String,
    /// What it was made of, and which tile that is of its person's while they offer it.
    pub entry: Option<String>,
    #[serde(skip)]
    pub tile: Option<String>,
    pub hash: String,
    /// Which text its person said yes to.
    pub consent: String,
    sent_at: Option<Time>,
    /// When the gallery last said how it stands there, and since when it has not.
    checked_at: Option<Time>,
    pub check_failed_at: Option<Time>,
    /// Why the last try to send or to merge it came to nothing.
    pub failure: Option<Failure>,
    /// The version that the gallery had when it was sent.
    replaces: Option<u32>,
    pub project: Option<AboutProject>,
    /// Whose it is. Of a deleted account only what was sent stays.
    #[serde(skip)]
    pub account: Option<Arc<str>>,
    #[serde(skip)]
    pub branch: Option<String>,
    #[serde(skip)]
    pub pull: Option<u32>,
    #[serde(skip)]
    pub ended_at: Option<Time>,
    /// Another one of the same entry took its place at the gallery.
    #[serde(skip)]
    pub is_replaced: bool,
    #[serde(skip)]
    asked_at: Option<Time>,
}

/// The project that a proposed tile runs, and how that stood beside the gallery's.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProposalProject")]
pub struct AboutProject {
    pub kind: Kind,
    pub name: Name,
    /// The version that the gallery had, and the one that the tile needs there.
    pub from: Option<u32>,
    pub to: u32,
    /// When the gallery had the very project: what that was, which it still has to be.
    pub lock_sha256: String,
    pub hosts: Hosts,
    /// What the person's yes to the project named.
    pub digest: String,
}

/// The same as it is stored.
#[derive(Serialize, Deserialize)]
pub struct StoredProject {
    #[serde(flatten)]
    pub about: AboutProject,
    pub files: Vec<File>,
}

/// What the gallery is to get, as it is kept.
pub struct New<'a> {
    pub of: Thing,
    /// What it is to be called in the gallery, and its version there.
    pub name: &'a str,
    pub version: u32,
    pub title: &'a str,
    pub files: &'a [File],
    pub project: Option<StoredProject>,
    pub hash: String,
    /// Which text its person said yes to.
    pub consent: &'a str,
}

/// Why something was not done at the gallery.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "ProposalFailure")]
pub struct Failure {
    pub code: String,
    pub status: Option<u16>,
    pub detail: String,
    pub at: Time,
}

/// What the next proposal of an entry starts from.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProposalCard")]
pub struct NextCard {
    pub name: String,
    /// The gallery took it by this name.
    pub name_fixed: bool,
    pub version: u32,
    credit: Option<String>,
    en: Words,
    de: Option<Words>,
}

/// What became of proposing an entry, and what the next proposal of it starts from.
#[derive(Default, Serialize, JsonSchema)]
pub struct Proposed {
    /// The last proposal of it, for whoever offers it. Null for none.
    #[schemars(extend("null" = true))]
    proposal: Option<Told>,
    /// What the next one starts from. Null before the first.
    #[serde(rename = "proposalCard")]
    #[schemars(extend("null" = true))]
    card: Option<NextCard>,
}

/// What a proposal kept of what its person typed, in the file that says it in the gallery.
#[derive(Deserialize)]
struct Typed {
    credit: Option<String>,
    #[serde(flatten)]
    words: Worded<Words>,
}

/// The files of a proposal, and those of the project that goes with it.
pub struct Files {
    pub files: Vec<File>,
    pub project: Vec<File>,
}

/// Who proposes something, and what of.
pub struct Offered<'a> {
    pub account: &'a str,
    /// Who said yes, also where they act for the account.
    pub person: &'a str,
    pub entry: &'a str,
    pub version: u32,
}

impl Thing {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Tile => "tile",
            Self::Look => "look",
        }
    }
}

impl FromSql for Thing {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let text = value.as_str()?;
        [Self::Tile, Self::Look].into_iter().find(|thing| thing.as_str() == text).ok_or(FromSqlError::InvalidType)
    }
}

impl State {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Waiting => "waiting",
            Self::Sending => "sending",
            Self::Sent => "sent",
            Self::Merged => "merged",
            Self::Closed => "closed",
            Self::Declined => "declined",
            Self::Refused => "refused",
        }
    }
}

impl FromSql for State {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let all = [Self::Waiting, Self::Sending, Self::Sent, Self::Merged, Self::Closed, Self::Declined, Self::Refused];
        let text = value.as_str()?;
        all.into_iter().find(|state| state.as_str() == text).ok_or(FromSqlError::InvalidType)
    }
}

impl Failure {
    /// The gallery has the version of the idea that was to be sent, or a later one.
    pub const VERSION: &str = "version";

    pub fn new(RepositoryFailure { code, status, detail }: RepositoryFailure, at: Time) -> Self {
        Self { code: code.into(), status, detail, at }
    }

    fn version(&self) -> Option<u32> {
        if self.code == Self::VERSION { self.detail.parse().ok() } else { None }
    }
}

impl Proposal {
    const COLUMNS: &str = "id, user_id, handle, entry_id, entry_version, name, idea_version, title, hash, consent, made_at, state, reason, problems, failure, \
                           replaces, branch, pull, sent_at, ended_at, asked_at, checked_at, check_failed_at, replaced_by, \
                           json_remove(project, '$.files') AS project, kind, \
                           (SELECT widget FROM library_entries WHERE id = entry_id) AS tile";

    fn read(row: &Row<'_>, at: &str) -> Result<Self> {
        let state = row.get("state")?;
        let failure: Option<Failure> = json_if_any(row, "failure")?;
        let pull: Option<u32> = row.get("pull")?;
        let time = |name| row.get::<_, Option<Text>>(name).map(|text| text.map(|Text(time)| time));
        Ok(Self {
            told: Told {
                id: row.get("id")?,
                of: row.get("kind")?,
                state,
                name: row.get("name")?,
                version: row.get("idea_version")?,
                made_at: row.get::<_, Text>("made_at")?.0,
                link: pull.map(|pull| format!("{at}/pull/{pull}")),
                reason: row.get("reason")?,
                problems: json_if_any(row, "problems")?.unwrap_or_default(),
                entry_version: row.get("entry_version")?,
                gallery_has: failure.as_ref().filter(|_| state == State::Waiting).and_then(Failure::version),
            },
            title: row.get("title")?,
            handle: row.get("handle")?,
            entry: row.get("entry_id")?,
            tile: row.get("tile")?,
            hash: row.get("hash")?,
            consent: row.get("consent")?,
            sent_at: time("sent_at")?,
            checked_at: time("checked_at")?,
            check_failed_at: time("check_failed_at")?,
            failure,
            replaces: row.get("replaces")?,
            project: json_if_any(row, "project")?,
            account: row.get("user_id")?,
            branch: row.get("branch")?,
            pull,
            ended_at: time("ended_at")?,
            is_replaced: row.get::<_, Option<String>>("replaced_by")?.is_some(),
            asked_at: time("asked_at")?,
        })
    }

    /// Whether the gallery is to be asked how it stands.
    pub fn is_due(&self, now: Time) -> bool {
        self.told.state == State::Sent && self.asked_at.is_none_or(|at| at + ASKED_EVERY <= now)
    }
}

impl<'a> Stored<'a> {
    /// `at` is where people see the gallery's repository.
    pub fn of(everyone: &'a Everyone<'_>, at: &'a str) -> Self {
        Self { db: everyone.db(), now: everyone.now(), at }
    }

    pub fn one(&self, id: &str) -> Answer<Proposal> {
        self.all("WHERE id = ?", [id])?.pop().ok_or_else(unknown)
    }

    /// Those that the administrators are shown, the newest first.
    pub fn newest(&self) -> Result<Vec<Proposal>> {
        self.all("ORDER BY made_at DESC LIMIT ?", [LISTED])
    }

    /// An account's, the oldest first.
    pub(crate) fn of_account(&self, account: &str) -> Result<Vec<Proposal>> {
        self.all("WHERE user_id = ? ORDER BY made_at", [account])
    }

    /// Those that an administrator has to answer, the newest first.
    pub fn waiting(&self) -> Result<Vec<Proposal>> {
        self.all("WHERE state = 'waiting' ORDER BY made_at DESC", [])
    }

    pub fn files(&self, id: &str) -> Answer<Files> {
        let files = |row: &Row<'_>| Ok(Files { files: json(row, 0)?, project: json_if_any::<StoredProject>(row, "project")?.map(|project| project.files).unwrap_or_default() });
        let files = self.db.prepare_cached("SELECT files, project FROM gallery_proposals WHERE id = ?")?.query_row([id], files).optional()?;
        files.ok_or_else(unknown)
    }

    /// The page of the tile in a proposal whose hash begins so, and whose it is.
    pub fn page(&self, id: &str, hash: &str) -> Result<Option<(Option<String>, TileName, String)>> {
        let sql = "SELECT p.user_id, p.name, json_extract(file.value, '$.content') FROM gallery_proposals p, json_each(p.files) file
                   WHERE p.id = ?1 AND substr(p.hash, 1, length(?2)) = ?2 AND json_extract(file.value, '$.path') = ?3";
        self.db.prepare_cached(sql)?.query_row([id, hash, PAGE], |row| Ok((row.get(0)?, tile(row, 1)?, row.get(2)?))).optional()
    }

    /// What there is of each entry of an account, of these proposals of it.
    pub(crate) fn by_entry(&self, all: Vec<Proposal>) -> Result<HashMap<String, Proposed>> {
        let mut entries = HashMap::<_, Vec<_>>::new();
        for proposal in all {
            if let Some(entry) = proposal.entry.clone() {
                entries.entry(entry).or_default().push(proposal);
            }
        }
        entries.into_iter().map(|(entry, mut all)| Ok((entry, Proposed { card: self.card(&all)?, proposal: all.pop().map(|last| last.told) }))).collect()
    }

    /// What the next proposal starts from after these of the same entry: what was typed the last time, and its version.
    fn card(&self, before: &[Proposal]) -> Result<Option<NextCard>> {
        let Some(last) = before.last() else { return Ok(None) };
        let said = "SELECT json_extract(value, '$.content') FROM gallery_proposals p, json_each(files)
                    WHERE p.id = ? AND json_extract(value, '$.path') = iif(p.kind = 'look', p.name || '.json', ?)";
        let Typed { credit, words } = self.db.prepare_cached(said)?.query_one([&last.told.id, Card::FILE], |row| json(row, 0))?;
        let merged = before.iter().rfind(|one| one.told.state == State::Merged);
        let name = merged.unwrap_or(last).told.name.clone();
        Ok(Some(NextCard { version: next_version(before, &name, None), name, name_fixed: merged.is_some(), credit, en: words.en, de: words.de }))
    }

    // The person

    /// Keeps a proposal, in the place of the one of its entry that waits, and gives the ids of both. What was sent stays
    /// until this one is sent as well, and what came to nothing goes. `there` is the version that the gallery has of a tile
    /// of this name, if it said one.
    pub fn propose(&self, of: &Offered<'_>, new: &New<'_>, there: Option<u32>) -> Answer<(String, Option<String>)> {
        let Offered { account, person, entry, version } = *of;
        let before = self.of_entry(entry)?;
        if before.iter().any(|one| one.told.state == State::Sending) {
            return Err(Refusal::conflict("proposal_sending", "the administrator is sending this entry's proposal right now; propose again once it is sent"));
        }
        let card = self.card(&before)?;
        if let Some(card) = card.as_ref().filter(|card| card.name_fixed && card.name != new.name) {
            let why = format!("the gallery took this entry as {}; a new version keeps that name", card.name);
            return Err(Refusal::conflict("name_fixed", why).beside("card", card));
        }
        // A look has its number from here ([`Self::next_look`]). Of a tile its person says it, so that they know what theirs
        // takes the place of: somebody else may have put that there.
        let next = next_version(&before, new.name, there);
        if new.of == Thing::Tile && new.version != next {
            let why = format!("the next version of {} in the gallery is {next}; it takes the place of what is there", new.name);
            return Err(Refusal::conflict("version", why).beside("version", next));
        }
        let replaced = before.into_iter().map(|one| one.told).find(|one| one.state == State::Waiting).map(|one| one.id);
        self.change("DELETE FROM gallery_proposals WHERE entry_id = ? AND state IN ('waiting', 'declined', 'refused')", [entry])?;
        let too_many = |code, why| Err(Refusal::new(StatusCode::TOO_MANY_REQUESTS, code, why));
        if self.count("user_id = ? AND state IN ('waiting', 'sending')", [account])? >= WAITING {
            let why = format!("at most {WAITING} proposals of an account wait at once; take one back, or wait until the administrator answers");
            return too_many("too_many_proposals", why);
        }
        if self.count("state IN ('waiting', 'sending')", [])? >= WAITING_ON_HUB {
            return too_many("proposals_full", format!("at most {WAITING_ON_HUB} proposals wait on this server at once; try again later"));
        }
        let id = format!("gp_{}", random::<9>());
        self.change(
            "INSERT INTO gallery_proposals
               (id, user_id, handle, entry_id, entry_version, kind, name, idea_version, title, files, project, hash, consent, made_by, made_at, state)
             VALUES (?1, ?2, (SELECT handle FROM users WHERE id = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 'waiting')",
            params![
                id,
                account,
                entry,
                version,
                new.of.as_str(),
                new.name,
                new.version,
                new.title,
                to_string(new.files)?,
                new.project.as_ref().map(to_string).transpose()?,
                new.hash,
                new.consent,
                person,
                self.at()
            ],
        )?;
        Ok((id, replaced))
    }

    /// What the next proposal of a look that somebody shares is called in the gallery, and its version there. Once the gallery
    /// took it, it keeps its name; until then it has the first of these names that nothing else has, there or on the way.
    pub fn next_look(&self, entry: &str, names: impl Iterator<Item = TileName>, has: impl Fn(&str) -> Result<bool>) -> Answer<(TileName, u32)> {
        let before = self.of_entry(entry)?;
        if let Some(NextCard { name, name_fixed: true, version, .. }) = self.card(&before)? {
            return Ok((TileName::try_from(name).map_err(Refusal::broken)?, version));
        }
        for name in names {
            let is_met = before.iter().any(|one| one.told.name == *name && one.told.gallery_has.is_some());
            let on_its_way = "kind = 'look' AND name = ? AND entry_id IS NOT ? AND state IN ('waiting', 'sending', 'sent', 'merged')";
            if !is_met && !has(&name)? && self.count(on_its_way, [&*name, entry])? == 0 {
                return Ok((name, 1));
            }
        }
        Err(Refusal::conflict("name_taken", "the gallery already has too many looks of this name; give it another title"))
    }

    /// Takes back what waits of an entry, and gives its id.
    pub fn withdraw(&self, entry: &str) -> Answer<String> {
        let mut open = self.all("WHERE entry_id = ? AND state IN ('waiting', 'sending', 'sent') ORDER BY made_at", [entry])?;
        let last = open.pop().ok_or_else(|| Refusal::missing("no_proposal", "this entry has no proposal that waits"))?;
        if last.told.state != State::Waiting {
            return Err(Refusal::conflict("not_waiting", "the administrator is sending it, or sent it: it can no longer be taken back here"));
        }
        self.change("DELETE FROM gallery_proposals WHERE id = ?", [&last.told.id])?;
        Ok(last.told.id)
    }

    // The administrators

    pub fn decline(&self, id: &str, reason: Option<&str>) -> Answer<Proposal> {
        let done = self.change(
            "UPDATE gallery_proposals SET state = 'declined', reason = ?2, ended_at = ?3, failure = NULL WHERE id = ?1 AND state = 'waiting'",
            params![id, reason, self.at()],
        )?;
        let proposal = self.one(id)?;
        if done > 0 { Ok(proposal) } else { Err(not_now(proposal.told.state)) }
    }

    /// Takes a proposal that waits, for whoever sends it. Nobody else sends it meanwhile. A send that broke off is taken
    /// over after a while.
    pub fn claim(&self, id: &str) -> Answer<Proposal> {
        let sql = "UPDATE gallery_proposals SET state = 'sending', sending_at = ?2 WHERE id = ?1 AND (state = 'waiting' OR (state = 'sending' AND sending_at < ?3))";
        let done = self.change(sql, params![id, self.at(), Text(self.now - LEASE)])?;
        let proposal = self.one(id)?;
        if done > 0 { Ok(proposal) } else { Err(not_now(proposal.told.state)) }
    }

    /// Ends a send that did not go through: the proposal waits again. It goes when its account or its entry went meanwhile,
    /// and then this is false.
    pub fn back(&self, id: &str, failure: Option<&Failure>) -> Answer<bool> {
        let sql = "DELETE FROM gallery_proposals WHERE id = ? AND (user_id IS NULL OR entry_id IS NULL
                     OR entry_id NOT IN (SELECT id FROM library_entries UNION ALL SELECT id FROM look_offers))";
        if self.change(sql, [id])? > 0 {
            return Ok(false);
        }
        let failure = failure.map(to_string).transpose()?;
        self.change("UPDATE gallery_proposals SET state = 'waiting', sending_at = NULL, failure = ? WHERE id = ? AND state = 'sending'", params![failure, id])?;
        Ok(true)
    }

    /// It is not as it has to be, and is not sent.
    pub fn refuse(&self, id: &str, problems: &[Problem]) -> Answer<()> {
        let sql = "UPDATE gallery_proposals SET state = 'refused', problems = ?, ended_at = ?, sending_at = NULL, failure = NULL WHERE id = ?";
        self.change(sql, params![to_string(problems)?, self.at(), id])?;
        Ok(())
    }

    /// It is at the gallery, in the place of the version that is there.
    pub fn sent(&self, id: &str, replaces: Option<u32>, (branch, pull): (&str, u32)) -> Result<()> {
        self.change(
            "UPDATE gallery_proposals SET state = 'sent', sending_at = NULL, failure = NULL, replaces = ?2, branch = ?3, pull = ?4,
               sent_at = ?5, checked_at = ?5, asked_at = ?5, check_failed_at = NULL WHERE id = ?1",
            params![id, replaces, branch, pull, self.at()],
        )
        .map(drop)
    }

    /// The others of the same entry that are open at the gallery.
    pub fn sent_before(&self, proposal: &Proposal) -> Result<Vec<Proposal>> {
        self.all("WHERE entry_id = ? AND id <> ? AND state = 'sent' AND pull IS NOT NULL", params![proposal.entry, proposal.told.id])
    }

    /// The gallery says how something that was sent stands. False when that is known already.
    pub fn stands(&self, id: &str, state: State, replaced_by: Option<&str>) -> Result<bool> {
        let sql = "UPDATE gallery_proposals SET state = ?2, checked_at = ?3, check_failed_at = NULL, ended_at = CASE WHEN ?2 <> 'sent' THEN ?3 END, replaced_by = ?4,
                     failure = CASE WHEN ?2 = 'sent' THEN failure END WHERE id = ?1 AND state = 'sent'";
        let changed = self.change(sql, params![id, state.as_str(), self.at(), replaced_by])?;
        Ok(changed > 0 && state != State::Sent)
    }

    /// The gallery did not merge it. How it stands is asked again at once.
    pub(crate) fn not_merged(&self, id: &str, failure: &Failure) -> Answer<()> {
        self.change("UPDATE gallery_proposals SET failure = ?, asked_at = NULL WHERE id = ? AND state = 'sent'", [&to_string(failure)?, id])?;
        Ok(())
    }

    /// Those that the gallery is to be asked about now, which nobody else does then.
    pub fn due(&self) -> Result<Vec<Proposal>> {
        let sql = "UPDATE gallery_proposals SET asked_at = ?1 WHERE id IN (
                     SELECT id FROM gallery_proposals WHERE state = 'sent' AND pull IS NOT NULL AND (asked_at IS NULL OR asked_at <= ?2) ORDER BY asked_at LIMIT ?3
                   ) RETURNING id";
        let ids: Vec<String> = self.db.prepare_cached(sql)?.query_map(params![self.at(), Text(self.now - ASKED_EVERY), ASKED_AT_ONCE], |row| row.get(0))?.collect::<Result<_>>()?;
        ids.iter().filter_map(|id| self.all("WHERE id = ?", [id]).map(|mut all| all.pop()).transpose()).collect()
    }

    /// The gallery did not say how it stands. What was known stays.
    pub(crate) fn not_answered(&self, id: &str) -> Result<()> {
        self.change("UPDATE gallery_proposals SET check_failed_at = COALESCE(check_failed_at, ?) WHERE id = ? AND state = 'sent'", params![self.at(), id]).map(drop)
    }

    const fn at(&self) -> Text {
        Text(self.now)
    }

    /// What was proposed of an entry, the oldest first.
    fn of_entry(&self, entry: &str) -> Result<Vec<Proposal>> {
        self.all("WHERE entry_id = ? ORDER BY made_at", [entry])
    }

    fn all(&self, which: &str, values: impl Params) -> Result<Vec<Proposal>> {
        let sql = format!("SELECT {} FROM gallery_proposals {which}", Proposal::COLUMNS);
        self.db.prepare_cached(&sql)?.query_map(values, |row| Proposal::read(row, self.at))?.collect()
    }

    fn count(&self, which: &str, values: impl Params) -> Result<u32> {
        self.db.prepare_cached(&format!("SELECT COUNT(*) FROM gallery_proposals WHERE {which}"))?.query_one(values, |row| row.get(0))
    }

    fn change(&self, sql: &str, values: impl Params) -> Result<usize> {
        self.db.prepare_cached(sql)?.execute(values)
    }
}

/// The version that comes next in the gallery under this name, after these proposals of an entry: the one after all that the
/// gallery is known to have. `there` is what it said right now. A proposal was the next version when it was made.
fn next_version(before: &[Proposal], name: &str, there: Option<u32>) -> u32 {
    let had = |one: &Told| if one.state == State::Merged { one.version } else { one.gallery_has.unwrap_or(one.version - 1) };
    before.iter().map(|one| &one.told).filter(|one| one.name == name).map(had).chain(there).max().unwrap_or(0) + 1
}

/// How many proposals there are in each state, in words.
pub fn counted(everyone: &Everyone<'_>) -> Answer<String> {
    let mut counts = everyone.db().prepare_cached("SELECT COUNT(*) || ' ' || state FROM gallery_proposals GROUP BY state ORDER BY state")?;
    let counts: Vec<String> = counts.query_map([], |row| row.get(0))?.collect::<Result<_>>()?;
    Ok(if counts.is_empty() { "none".into() } else { counts.join(", ") })
}

pub fn unknown() -> Refusal {
    Refusal::missing("unknown_proposal", "there is no such proposal")
}

fn not_now(state: State) -> Refusal {
    let (code, why) = if state == State::Sending { ("sending", "it is being sent now") } else { ("not_waiting", "it does not wait for an answer") };
    Refusal::conflict(code, why).beside("state", state)
}

pub fn json_if_any<T: DeserializeOwned>(row: &Row<'_>, name: &str) -> Result<Option<T>> {
    let column = row.as_ref().column_index(name)?;
    if row.get_ref(column)? == ValueRef::Null { Ok(None) } else { json(row, column).map(Some) }
}
