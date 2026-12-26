//! How a tile gets to a workspace. The project of packages that it runs is there before it: the workspace sets that up
//! first, which takes as long as the packages take to load, and the tile follows.

use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::Applied;
use tilee_kit::{Answer, Caller};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::projects::Name;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::say;
use tilee_rules::triggers::Needed;
use tilee_workbench::projects::{Goes, Made, SetUp, TakenTile};
use tokio::time::timeout;

use super::entry::Of;
use super::{Library, Whole};

/// Packages may take this long to load.
const LOADS: Duration = Duration::from_mins(20);

/// A tile that is to get to a workspace.
pub struct Coming<'a> {
    /// Under this the pages hear how it went.
    pub id: String,
    pub whole: &'a Whole,
    pub language: Language,
    /// It is a newer version of one that is there, and runs a project that may be there in the version of then.
    pub is_newer: bool,
}

/// What the page is told that wants a tile in a workspace.
#[derive(Serialize, JsonSchema)]
pub struct OnItsWay {
    /// By this the page hears how it went.
    trigger: String,
    /// How the project stands that it runs, if it runs one.
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<Stands>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Stands {
    There,
    Installing,
}

/// What the page is told that takes something. On a board that the hub keeps the tile is there at once, and the board
/// says how that went.
#[derive(JsonSchema)]
#[schemars(rename = "TakeResponse")]
#[expect(dead_code, reason = "it only says so to the page")]
pub struct Taken {
    #[schemars(flatten)]
    on_its_way: OnItsWay,
    #[schemars(skip_serializing_if = "Option::is_none")]
    outcome: Option<Outcome>,
    #[schemars(flatten)]
    applied: Option<Applied<'static>>,
}

/// How a take went on a board that the hub keeps.
#[derive(JsonSchema)]
#[schemars(rename = "TakeOutcome", rename_all = "camelCase")]
#[expect(dead_code, reason = "it only says so to the page")]
struct Outcome {
    id: String,
    r#type: LibraryTake,
    ok: bool,
    message: String,
    #[schemars(skip_serializing_if = "Option::is_none")]
    message_said: Option<Said>,
    entry: String,
    /// What the tile is called.
    widget: TileName,
}

#[derive(JsonSchema)]
#[schemars(inline, rename_all = "kebab-case")]
#[expect(dead_code, reason = "it only says so to the page")]
enum LibraryTake {
    LibraryTake,
}

/// Why a tile did not get there because of its project.
enum Without {
    /// In the words of the workspace.
    Failed(String),
    /// It was not there within this time.
    TooSlow(Duration),
    /// The workspace left once it was there.
    Offline,
}

impl Without {
    fn says(self, name: &Name, is_newer: bool) -> Sentence {
        let name = &**name;
        let minutes = |waited: Duration| waited.as_secs() / 60;
        match (self, is_newer) {
            (Self::Failed(why), false) => say!("library.take.project_failed", name = name, why = why),
            (Self::Failed(why), true) => say!("library.update.project_failed", name = name, why = why),
            (Self::TooSlow(waited), false) => say!("library.take.project_timeout", name = name, n = minutes(waited)),
            (Self::TooSlow(waited), true) => say!("library.update.project_timeout", name = name, n = minutes(waited)),
            (Self::Offline, false) => say!("library.take.project_offline", name = name),
            (Self::Offline, true) => say!("library.update.project_offline", name = name),
        }
    }
}

impl Whole {
    /// The project that it runs, as a workspace is told it with the tile.
    pub(super) fn runs(&self) -> Option<Needed> {
        self.project.as_ref().map(|project| Needed { name: project.en.name.clone(), lock_sha256: project.en.packages.lock().sha256() })
    }
}

impl Library {
    /// Has a tile get to the caller's workspace, after the project that it runs. `sends` asks the workspace for the tile, and
    /// gives what waits until it is there, or is not. `gives_up` has the pages hear why it was never asked.
    pub(super) async fn arrives<There: Future<Output = bool> + Send + 'static>(
        &self,
        caller: &Caller,
        Coming { id, whole, language, is_newer }: Coming<'_>,
        sends: impl Future<Output = Answer<There>> + Send + 'static,
        gives_up: impl FnOnce(Sentence) + Send + 'static,
    ) -> Answer<OnItsWay> {
        let work = &self.kit.work;
        let Some(project) = whole.project.as_ref().map(|project| project.to(language).clone()) else {
            let there = sends.await?;
            work.stay(async move { _ = there.await });
            return Ok(OnItsWay { trigger: id, project: None });
        };
        let (name, within) = (project.name.clone(), self.kit.tuning.wait("project-take", LOADS));
        let project = match self.workbench.projects().set_up(caller, project, self.taken(whole, language, is_newer)).await? {
            SetUp::There => {
                let there = sends.await?;
                work.stay(async move { _ = there.await });
                Stands::There
            }
            SetUp::Goes(goes) => {
                work.stay(async move {
                    let why = match loaded(goes, within).await {
                        Ok(made) => match sends.await {
                            Ok(there) => {
                                return if there.await {
                                    made.keep()
                                };
                            }
                            Err(_) => Without::Offline,
                        },
                        Err(why) => {
                            // Its person may take it again as soon as they hear of it.
                            drop(sends);
                            why
                        }
                    };
                    gives_up(why.says(&name, is_newer));
                });
                Stands::Installing
            }
        };
        Ok(OnItsWay { trigger: id, project: Some(project) })
    }

    /// What the page of the projects says of a tile that brings one.
    fn taken(&self, Whole { entry, .. }: &Whole, language: Language, may_change: bool) -> TakenTile {
        let of_gallery = |host: &Option<String>| host.as_deref().unwrap_or(&self.stock.sources.product).to_owned();
        TakenTile {
            entry: entry.id.to_string(),
            version: entry.facts.version,
            title: entry.facts.words.to(language).title.clone(),
            gallery: if let Of::Gallery(_, host) = &entry.of { Some(of_gallery(host)) } else { None },
            may_change,
        }
    }
}

async fn loaded(project: Goes, within: Duration) -> Result<Made, Without> {
    match timeout(within, project.ended()).await {
        Ok(ended) => ended.map_err(Without::Failed),
        Err(_) => Err(Without::TooSlow(within)),
    }
}
