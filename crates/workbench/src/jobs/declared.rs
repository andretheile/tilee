//! The jobs that the tiles of a board have.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_boards::Board;
use tilee_kit::{Answer, Refusal, Time};
use tilee_rules::clock::Zone;
use tilee_rules::jobs::{self, Ask, Refusal as Wrong, Shown, TODAY_SLACK_DAYS};
use tilee_rules::manifest::Job;
use tilee_rules::names::TileName;

/// A job of a tile, as its `widget.json` has it.
#[derive(Clone, Copy)]
pub(super) struct Declared<'a> {
    pub tile: &'a TileName,
    pub name: &'a str,
    pub job: &'a Job,
    /// The project of its tile, whose user runs it.
    project: Option<&'a str>,
}

/// What a person is shown of a job before they start it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "JobDefinition")]
pub(super) struct Definition {
    command: String,
    secrets: Vec<String>,
    limit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ask: Option<Ask>,
}

pub(super) fn all(board: &Board) -> impl Iterator<Item = Declared<'_>> {
    board.tiles.iter().flat_map(|(tile, found)| {
        let project = found.manifest.project.as_deref();
        found.manifest.jobs.iter().map(move |(name, job)| Declared { tile, name, job, project })
    })
}

pub(super) fn find<'a>(board: &'a Board, tile: &str, name: &str) -> Option<Declared<'a>> {
    let (tile, found) = board.tiles.get_key_value(tile)?;
    let (name, job) = found.manifest.jobs.get_key_value(name)?;
    Some(Declared { tile, name, job, project: found.manifest.project.as_deref() })
}

impl Declared<'_> {
    pub(crate) fn definition(&self) -> Definition {
        let Job { command, secrets, limit, ask, .. } = self.job;
        Definition {
            command: command.clone(),
            secrets: secrets.iter().map(ToString::to_string).collect(),
            limit: limit.to_string(),
            project: self.project.map(str::to_owned),
            ask: ask.clone(),
        }
    }

    /// Says in one word what the person was shown. The runner starts a job only when it has this digest there too.
    pub fn digest(&self) -> String {
        let Job { command, secrets, limit, ask, .. } = self.job;
        jobs::digest(Shown { command, limit_ms: limit.ms(), secrets, project: self.project, ask: ask.as_ref() })
    }

    /// Refuses what is no answer to the job's question. The runner checks it again, against the `widget.json` it has.
    pub fn takes(&self, input: Option<&str>, now: Time) -> Answer<()> {
        let ask = self.job.ask.as_ref();
        // The hub does not know the person's zone here.
        let Err(wrong) = jobs::check_answer(ask, input.map(Into::into).as_ref(), Zone::utc().day(now.0), TODAY_SLACK_DAYS) else { return Ok(()) };
        let given = input.unwrap_or_default();
        let (label, answers) = match ask {
            Some(Ask::Choice { label, choices, .. }) => (label.as_str(), format!("one of {}", choices.iter().map(|choice| choice.value.as_str()).collect::<Vec<_>>().join(", "))),
            Some(Ask::Date { label, .. }) => (label.as_str(), "a day YYYY-MM-DD".to_owned()),
            None => Default::default(),
        };
        Err(Refusal::invalid(
            "invalid_input",
            match wrong {
                Wrong::NotAsked => "this job asks nothing, so it takes no input".to_owned(),
                Wrong::Missing => format!("this job asks \"{label}\": the input is {answers}"),
                Wrong::TooEarly => format!("\"{given}\" is before the first day this job's question takes"),
                Wrong::TooLate => format!("\"{given}\" is after the last day this job's question takes"),
                Wrong::NotAChoice | Wrong::NotADay => format!("\"{given}\" is not an answer to \"{label}\": the input is {answers}"),
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use tilee_rules::hash::sha256;
    use tilee_rules::manifest::Manifest;
    use tilee_rules::problems::Problems;

    use super::*;

    #[derive(Deserialize)]
    struct Case {
        widget: Value,
        text: String,
    }

    /// The runner starts a job only when it comes to the same digest, so both hold themselves to these cases.
    #[test]
    fn a_digest_is_over_the_text_that_the_runner_writes_too() {
        let mut cases: Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/job-digest.json")).unwrap();
        for Case { widget, text } in serde_json::from_value::<Vec<Case>>(cases["jobs"].take()).unwrap() {
            let mut problems = Problems::default();
            let manifest = Manifest::read(&widget.to_string(), "widget.json", &mut problems).unwrap();
            assert!(problems.list().is_empty(), "{widget}");
            let tile = TileName::try_from("importer").unwrap();
            let job = Declared { tile: &tile, name: "run", job: &manifest.jobs["run"], project: manifest.project.as_deref() };
            assert_eq!(job.digest(), sha256(text));
        }
    }
}
