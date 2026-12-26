//! What is kept of each table that a person was asked about, and of the list of what they allowed.
//!
//! The list has a version, which rises with every change, and the last one that the workspace confirmed. What of it holds
//! is known only for the version that is confirmed.

use std::collections::BTreeSet;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_channels::Notice;
use tilee_kit::{Account, Answer, Own, Refusal, Time};
use tilee_rules::agents::TableRight;
use tilee_rules::hash::Sha256;
use tilee_rules::projects::List;
use tilee_rules::triggers::{AssistantGrants, Grant};
use tilee_storage::Record;
use tilee_workspaces::Trigger;

use super::facts::{Facts, Identity, Rights, Short, TableName};
use crate::notices::{self, Entry};

/// Of how many tables something is kept for an account.
const TABLES: usize = 200;

/// What was allowed of a table, the question that waits for its person, or both.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Table {
    table: TableName,
    /// With what the table was when they allowed it.
    allowed: Option<Allowed>,
    question: Option<Question>,
    /// The question is about another table under the name of one that they had allowed, which was this.
    before: Option<Facts>,
    decided_at: Option<Time>,
    /// `None` until the workspace says it of the list as it is.
    held: Option<Holds>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Allowed {
    privileges: Rights,
    facts: Facts,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Question {
    privileges: Rights,
    facts: Facts,
    at: Time,
}

/// Whether the workspace gives the rights that were allowed, and why not.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Holds {
    held: bool,
    reason: Option<Reason>,
    detail: Option<Short<300>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "GrantReason")]
enum Reason {
    Invalid,
    Gone,
    /// There is another table under its name.
    Changed,
    NotATable,
    HasRule,
    HasChildren,
    Cascade,
    NoDatabase,
    DatabaseStarting,
    OverAllowance,
    Failed,
}

impl Record for Table {
    const KIND: &'static str = "assistant-table";

    fn id(&self) -> &str {
        &self.table
    }
}

/// What the page reads of a table.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AssistantGrant")]
pub(super) struct Shown {
    table: TableName,
    /// Empty while nothing is allowed.
    privileges: BTreeSet<TableRight>,
    oid: Option<u32>,
    wants: Option<Rights>,
    wants_oid: Option<u32>,
    facts: Option<Facts>,
    /// Names the question as it is shown. The yes to it says it again.
    wants_digest: Option<Sha256>,
    previous_facts: Option<Facts>,
    requested_at: Option<Time>,
    decided_at: Option<Time>,
    held: Option<bool>,
    reason: Option<Reason>,
    detail: Option<Short<300>>,
}

/// What a person says yes to: what they were shown.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "GrantYes")]
pub(super) struct Yes {
    privileges: Rights,
    oid: u32,
    digest: Sha256,
}

impl Question {
    fn digest(&self) -> Sha256 {
        self.facts.digest(&self.privileges)
    }

    fn is(&self, shown: &Yes) -> bool {
        self.privileges == shown.privileges && self.facts.oid == Some(shown.oid) && self.digest() == shown.digest
    }
}

fn no_question(name: &str) -> Refusal {
    Refusal::missing("no_question", format!("nothing is asked for table \"{name}\""))
}

impl Table {
    /// The account's, by name.
    pub fn all(own: &Account<'_>) -> Answer<Vec<Self>> {
        let mut all: Vec<Self> = own.all()?;
        all.sort_by(|a, b| a.table.cmp(&b.table));
        Ok(all)
    }

    /// What is asked of it, as an entry of the list behind the bell, and since when.
    pub fn notice(&self) -> Option<(Time, Entry)> {
        let at = self.question.as_ref()?.at;
        Some((at, Notice::waiting(format!("table:{}:{at}", &*self.table), &notices::Facts::TableGrant { table: &self.table }).at(at)))
    }

    /// Asks the person for these rights on the table that the workspace describes. `true` when they allowed exactly that
    /// before, and there is nothing to ask.
    pub fn ask(own: &Own<'_>, table: TableName, privileges: Rights, facts: Facts) -> Answer<(Self, bool)> {
        if facts.identity().is_none() {
            return Err(Refusal::conflict("unavailable", "the workspace did not say what the table's columns are; its runner needs an update"));
        }
        let kept = match own.get::<Self>(&table)? {
            Some(kept) => kept,
            None if own.all::<Self>()?.len() >= TABLES => return Err(Refusal::invalid("too_many_grants", format!("at most {TABLES} tables per account"))),
            None => Self { table, allowed: None, question: None, before: None, decided_at: None, held: None },
        };
        let is_allowed = kept.allowed.as_ref().is_some_and(|allowed| allowed.privileges == privileges && allowed.facts.identity() == facts.identity());
        let question = (!is_allowed).then(|| Question { privileges, facts, at: own.now() });
        let kept = Self { question, ..kept };
        own.put(&kept)?;
        Ok((kept, is_allowed))
    }

    /// The person allows what they were shown.
    pub fn allow(own: &Own<'_>, name: &str, shown: &Yes) -> Answer<()> {
        let kept = own.get::<Self>(name)?;
        // One of which the workspace did not say which table it is can only be asked again.
        let Some((question, kept)) = kept.and_then(|kept| Some((kept.question.clone().filter(|question| question.facts.identity().is_some())?, kept))) else {
            return Err(no_question(name));
        };
        if !question.is(shown) {
            let refusal = Refusal::conflict("question_changed", "the question changed while it was shown; look at it again before you answer");
            return Err(refusal.beside("grant", Shown::from(kept)));
        }
        let Question { privileges, facts, .. } = question;
        own.put(&Self { table: kept.table, allowed: Some(Allowed { privileges, facts }), question: None, before: None, decided_at: Some(own.now()), held: None })?;
        Versions::rise(own)
    }

    /// The person does not. What they allowed before stays, and is given back.
    pub fn decline(own: &Own<'_>, name: &str) -> Answer<Option<Self>> {
        let kept = own.get::<Self>(name)?.filter(|kept| kept.question.is_some()).ok_or_else(|| no_question(name))?;
        if kept.allowed.is_none() {
            own.delete::<Self>(name)?;
            return Ok(None);
        }
        let kept = Self { question: None, ..kept };
        own.put(&kept)?;
        Ok(Some(kept))
    }

    /// The person takes back every right on it, and the question goes, too.
    pub fn take_back(own: &Own<'_>, name: &str) -> Answer<()> {
        if !own.delete::<Self>(name)? {
            return Err(Refusal::missing("not_found", format!("the assistant has nothing on table \"{name}\"")));
        }
        Versions::rise(own)
    }
}

impl From<Table> for Shown {
    fn from(Table { table, allowed, question, before, decided_at, held }: Table) -> Self {
        let wants_digest = question.as_ref().map(Question::digest);
        let (wants, facts, requested_at) = question.map_or((None, None, None), |Question { privileges, facts, at }| (Some(privileges), Some(facts), Some(at)));
        let holds = held.as_ref();
        Self {
            table,
            oid: allowed.as_ref().and_then(|allowed| allowed.facts.oid),
            privileges: allowed.map(|allowed| allowed.privileges.into()).unwrap_or_default(),
            wants,
            wants_oid: facts.as_ref().and_then(|facts| facts.oid),
            facts,
            wants_digest,
            previous_facts: before,
            requested_at,
            decided_at,
            held: holds.map(|holds| holds.held),
            reason: holds.and_then(|holds| holds.reason),
            detail: held.and_then(|holds| holds.detail),
        }
    }
}

/// The versions of the list.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Versions {
    version: u64,
    /// -1 when there is none yet.
    confirmed: i64,
    confirmed_at: Option<Time>,
}

impl Record for Versions {
    const KIND: &'static str = "assistant-tables";

    /// There is one of an account.
    fn id(&self) -> &str {
        ""
    }
}

impl Versions {
    pub fn of(own: &Account<'_>) -> Answer<Self> {
        Ok(own.get("")?.unwrap_or(Self { version: 0, confirmed: -1, confirmed_at: None }))
    }

    pub(crate) fn are_confirmed(&self) -> bool {
        i64::try_from(self.version) == Ok(self.confirmed)
    }

    /// The list is another. What of it holds is not known.
    fn rise(own: &Own<'_>) -> Answer<()> {
        let now = Self::of(own)?;
        own.put(&Self { version: now.version + 1, ..now })?;
        for table in own.all::<Table>()?.into_iter().filter(|table| table.held.is_some()) {
            own.put(&Table { held: None, ..table })?;
        }
        Ok(())
    }
}

/// What the workspace gets: every table of which something is allowed. `None` for an account that never had one, where
/// nothing can hold.
pub(super) fn list(own: &Account<'_>) -> Answer<Option<Trigger>> {
    let Some(Versions { version, .. }) = own.get("")? else { return Ok(None) };
    let given = |Table { table, allowed, .. }: Table| {
        let Allowed { privileges, facts } = allowed?;
        let Identity { oid, shape } = facts.identity()?;
        Some(Grant { table: table.to_string(), oid, privileges: privileges.into(), shape })
    };
    let grants: Vec<_> = Table::all(own)?.into_iter().filter_map(given).collect();
    Ok(Some(Trigger::new(AssistantGrants { version, grants })))
}

/// What a workspace says of the list that it got.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Report {
    version: u64,
    results: List<Said, TABLES>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Said {
    table: TableName,
    oid: u32,
    held: bool,
    reason: Option<Reason>,
    detail: Option<Short<300>>,
    /// What is there now under its name.
    now: Option<Facts>,
}

/// What became of a report.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Heard {
    /// It was about another list than there is now.
    OfAnother,
    /// It says what of the list holds.
    Confirms { is_news: bool },
    /// A table is another one now. The person is asked again, and the list is without it.
    ChangesList,
}

impl Report {
    pub fn hear(self, own: &Own<'_>) -> Answer<Heard> {
        if self.version != Versions::of(own)?.version {
            return Ok(Heard::OfAnother);
        }
        let versions = own.get::<Versions>("")?;
        let mut is_news = versions.as_ref().is_some_and(|versions| !versions.are_confirmed());
        let mut is_other = false;
        for Said { table, oid, held, reason, detail, now } in self.results.iter().cloned() {
            let Some(kept) = own.get::<Table>(&table)? else { continue };
            let Some(allowed) = kept.allowed.clone().filter(|allowed| allowed.facts.oid == Some(oid)) else { continue };
            let is = match now.filter(|now| !held && reason == Some(Reason::Changed) && now.exists && now.oid.is_some()) {
                Some(facts) => {
                    is_other = true;
                    let question = Question { privileges: allowed.privileges, facts, at: own.now() };
                    Table { allowed: None, before: Some(allowed.facts), question: Some(question), ..kept.clone() }
                }
                None if held => Table { held: Some(Holds { held, reason: None, detail: None }), ..kept.clone() },
                None => Table { held: Some(Holds { held, reason: reason.or(Some(Reason::Failed)), detail }), ..kept.clone() },
            };
            if is != kept {
                is_news = true;
                own.put(&is)?;
            }
        }
        if let Some(versions) = versions {
            own.put(&Versions { confirmed: i64::try_from(self.version).unwrap_or(i64::MAX), confirmed_at: Some(own.now()), ..versions })?;
        }
        if is_other {
            Versions::rise(own)?;
            return Ok(Heard::ChangesList);
        }
        Ok(Heard::Confirms { is_news })
    }
}
