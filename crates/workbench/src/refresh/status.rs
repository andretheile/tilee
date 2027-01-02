//! How the refresh scripts of tiles did when they ran last, as the workspace's runner or a connector says it. It is kept,
//! so that the board shows it while neither is there.

use std::collections::BTreeMap;
use std::num::NonZeroU32;
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::{Answer, Own, Refusal, Sent};
use tilee_rules::manifest::Every;
use tilee_rules::names::TileName;
use tilee_rules::problems::Problems;
use tilee_rules::said::Said;
use tilee_rules::secrets::{MAX, SecretName};
use tilee_rules::{json, say, text};
use tilee_storage::{Account, Record, Time};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "RefreshStatus")]
pub(super) struct Status {
    /// Whether it went well; `None` while it has not run.
    pub ok: Option<bool>,
    pub last_run: Option<Time>,
    pub last_success: Option<Time>,
    pub next_run: Option<Time>,
    /// The end of what it said when it failed.
    pub message: String,
    /// The message's code, when it is the runner's own sentence and not the script's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_said: Option<Said>,
    /// The end of what it printed, for a tile that shows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// The secrets it wants that were not set.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing_secrets: Vec<SecretName>,
    /// When it ended its window for the day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_ended: Option<Time>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failing: Option<Failing>,
    /// It runs again, because its person entered a secret that it wants.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retrying: bool,
}

/// How often in a row it failed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "RefreshFailing")]
pub(super) struct Failing {
    times: NonZeroU32,
    since: Time,
}

/// Of a message and of an output, the end is what helps.
const MESSAGE: usize = 500;
const OUTPUT: usize = 4000;
const SELDOM: u64 = 6 * 60 * 60 * 1000;
/// The builder commits a change when it is done with it, and the script may run before: its run has at most so long.
const COMMITTED: Duration = Duration::from_secs(20 * 60);
/// How many tiles a board has at most.
const TILES: usize = 200;

/// What a runner says of the scripts that it runs, by their tiles.
#[derive(Deserialize)]
pub(super) struct Report {
    widgets: BTreeMap<TileName, Run>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Default)]
struct Run {
    ok: Option<bool>,
    last_run: Option<Time>,
    last_success: Option<Time>,
    next_run: Option<Time>,
    message: String,
    message_said: Value,
    output: String,
    missing_secrets: Vec<SecretName>,
    window_ended: Option<Time>,
    failing: Option<Failing>,
    retrying: bool,
}

impl Report {
    pub async fn read(sent: Sent, most: usize) -> Answer<Self> {
        let report: Self = sent.json(most).await?;
        if report.widgets.len() > TILES {
            return Err(Refusal::invalid("invalid_body", format!("widgets: at most {TILES} widgets")));
        }
        if let Some((tile, _)) = report.widgets.iter().find(|(_, run)| run.missing_secrets.len() > MAX) {
            return Err(Refusal::invalid("invalid_body", format!("widgets.{tile}.missingSecrets: missingSecrets holds at most {MAX} names")));
        }
        Ok(report)
    }

    /// Of the tiles whose scripts the runner is to run.
    pub fn of(self, takes: impl Fn(&TileName) -> bool) -> Vec<Refreshed> {
        self.widgets.into_iter().filter(|(tile, _)| takes(tile)).map(|(tile, run)| Refreshed { tile, status: run.into() }).collect()
    }
}

impl From<Run> for Status {
    fn from(run: Run) -> Self {
        // A message that was cut is not what its code says.
        let message_said = Said::from_outside(&run.message_said).filter(|_| text::units(&run.message) <= MESSAGE);
        let mut missing_secrets = Vec::with_capacity(run.missing_secrets.len());
        for secret in run.missing_secrets {
            if !missing_secrets.contains(&secret) {
                missing_secrets.push(secret);
            }
        }
        Self {
            ok: run.ok,
            last_run: run.last_run,
            last_success: run.last_success,
            next_run: run.next_run,
            message: text::last_units(&run.message, MESSAGE).to_owned(),
            message_said,
            output: Some(text::last_units(&run.output, OUTPUT).to_owned()).filter(|output| !output.is_empty()),
            missing_secrets,
            window_ended: run.window_ended,
            failing: run.failing.filter(|_| run.ok == Some(false)),
            retrying: run.retrying,
        }
    }
}

/// The runner's own word for a script that failed while its computer had no internet.
const NO_INTERNET: &str = "refresh.no_internet";

impl Status {
    /// Whether nothing is wrong with it but that there was no internet.
    pub(crate) fn only_lacks_internet(&self) -> bool {
        self.ok == Some(false) && self.missing_secrets.is_empty() && self.message_said.as_ref().is_some_and(|said| said.code == NO_INTERNET)
    }

    /// Whether its person has to look at it: it failed, or a secret is missing.
    pub(crate) fn is_trouble(&self) -> bool {
        self.ok == Some(false) || !self.missing_secrets.is_empty()
    }

    /// Names this trouble. A script that fails run after run is one, until it worked once in between.
    pub(crate) fn names_trouble(&self) -> String {
        if self.ok == Some(false) {
            return format!("since:{}", self.last_success.map(|at| at.to_string()).unwrap_or_default());
        }
        let mut missing: Vec<_> = self.missing_secrets.iter().map(|secret| &**secret).collect();
        missing.sort_unstable();
        format!("secrets:{}", missing.join(","))
    }

    /// Between when a change of the tile was made that may have broken its script; `None` while it did not fail often
    /// enough in a row for the page to offer a repair.
    pub(crate) fn broken_between(&self, every: &Every) -> Option<(Time, Time)> {
        let Failing { times, since } = self.failing.as_ref()?;
        // Of one that runs seldom, a third failure would be a day or more away.
        let often = if every.ms() > SELDOM { 2 } else { 3 };
        let worked = self.last_success?;
        (times.get() >= often).then_some((worked, *since + COMMITTED))
    }

    /// Says to whoever builds the tile that its script failed, with the end of what it said. That often quotes the service
    /// it asked, so it is marked as text from outside, on one line and quoted so that nothing in it can end the quotation.
    pub(crate) fn says_failure(&self, tile: &TileName, problems: &mut Problems) {
        if self.ok == Some(false) {
            let message = json::quoted(&text::quotable(&self.message));
            problems.warning(&format!("widgets/{tile}/widget.json"), say!("problem.refresh_failed", message = message), "");
        }
    }
}

/// The status of a tile, as it is kept.
#[derive(Serialize, Deserialize)]
pub(super) struct Refreshed {
    #[serde(rename = "widget")]
    pub tile: TileName,
    pub status: Status,
}

impl Record for Refreshed {
    const KIND: &'static str = "refreshed";

    fn id(&self) -> &str {
        &self.tile
    }
}

pub(super) type Statuses = BTreeMap<TileName, Status>;

pub(super) fn all(account: &Account<'_>) -> Answer<Statuses> {
    Ok(account.all::<Refreshed>()?.into_iter().map(|Refreshed { tile, status }| (tile, status)).collect())
}

/// What a report changed.
pub(super) struct Changed {
    pub statuses: Statuses,
    /// A tile came into trouble or out of it, or its trouble is another one.
    pub trouble: bool,
}

/// Keeps what a runner said. What it did not say anything of stays as it is.
pub(super) fn keep(own: &Own<'_>, said: Vec<Refreshed>) -> Answer<Changed> {
    let mut changed = Changed { statuses: Statuses::new(), trouble: false };
    for new in said {
        let before = own.get::<Refreshed>(&new.tile)?.map(|before| before.status);
        if before.as_ref() != Some(&new.status) {
            let trouble = |status: &Status| (status.is_trouble(), status.only_lacks_internet());
            changed.trouble |= before.as_ref().map_or((false, false), trouble) != trouble(&new.status);
            own.put(&new)?;
            changed.statuses.insert(new.tile, new.status);
        }
    }
    Ok(changed)
}

/// Forgets the tiles that there are no longer.
pub(super) fn forget(own: &Own<'_>, stays: impl Fn(&TileName) -> bool) -> Answer<()> {
    for Refreshed { tile, .. } in own.all()? {
        if !stays(&tile) {
            own.delete::<Refreshed>(&tile)?;
        }
    }
    Ok(())
}
