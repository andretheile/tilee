//! A tile's instructions for the assistant, which the person reads and says yes to on the page.

use serde::Deserialize;
use serde_json::{Map, Value};
use tilee_rules::hash::Sha256;
use tilee_rules::names::TileName;
use tilee_rules::playbook::{MAX_BYTES, problems};

use super::NotMade;
use crate::board::Board;
use crate::repo::{Place, Turn, Write};
use crate::said::say;
use crate::triggers::Answer;

/// The text that the person said yes to, which its hash names.
#[derive(Debug, Deserialize)]
#[serde(try_from = "Sent")]
pub struct Instructions(String);

#[derive(Deserialize)]
struct Sent {
    text: String,
    sha256: Sha256,
}

impl TryFrom<Sent> for Instructions {
    type Error = String;

    fn try_from(Sent { text, sha256 }: Sent) -> Result<Self, String> {
        if Sha256::of(&text) != sha256 {
            return Err("the instructions are not those of the hash".into());
        }
        match problems(&text).first() {
            Some(problem) => Err(format!("the instructions are not of their form: {}", problem.fault)),
            None => Ok(Self(text)),
        }
    }
}

impl Instructions {
    pub fn write_for(&self, tile: &TileName) -> Write {
        Write::shared(path(tile), self.0.as_str())
    }
}

pub fn path(tile: &TileName) -> String {
    format!("playbooks/{tile}.md")
}

/// Whether they are on, and what they are then.
#[derive(Deserialize)]
pub struct Set {
    widget: TileName,
    on: bool,
    /// What is switched on.
    #[serde(flatten)]
    instructions: Map<String, Value>,
}

impl Board {
    pub(super) async fn set_playbook(self, Set { widget, on, instructions }: Set) -> Answer {
        let instructions = match on.then(|| Instructions::deserialize(Value::Object(instructions))).transpose() {
            Ok(instructions) => instructions,
            Err(error) => return Answer::failed(error.to_string()),
        };
        let turn = self.turn().await;
        let made = match &instructions {
            Some(instructions) => switch_on(&turn, &widget, instructions).await,
            None => switch_off(&turn, &widget).await,
        };
        self.finish(turn, made.map(|()| Answer::yes()), |error| say!("playbook.failed", error = error)).await
    }
}

/// That is always safe: whatever is there goes.
async fn switch_off(turn: &Turn<'_>, tile: &TileName) -> Result<(), NotMade> {
    let path = path(tile);
    turn.remove(&path).await?;
    turn.commit_file(&path, &format!("Switch off the assistant's instructions for widgets/{tile}/")).await?;
    Ok(())
}

/// Only for a tile that is there, and never in the place of another text.
async fn switch_on(turn: &Turn<'_>, tile: &TileName, Instructions(text): &Instructions) -> Result<(), NotMade> {
    let (folder, path) = (format!("widgets/{tile}"), path(tile));
    if !turn.find(Place::Folder, &[&folder]).await?.iter().any(tilee_workspace::find::Found::is_folder) {
        return Err(say!("playbook.no_tile", name = &**tile).into());
    }
    for place in [Place::Folder, Place::Commit(&turn.head().await?)] {
        let is_there = !turn.find(place, &[&path]).await?.is_empty();
        if is_there && turn.text(place, &path, MAX_BYTES as u64).await?.as_ref() != Some(text) {
            return Err(say!("playbook.changed", name = &**tile).into());
        }
    }
    turn.write(&path, text).await?;
    turn.commit_file(&path, &format!("Switch on the assistant's instructions for widgets/{tile}/")).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tilee_rules::said::Sentence;

    use super::*;
    use crate::repo::tests::Workspace;

    const TEXT: &str = "# Clock\n\nSay the time when somebody asks for it.\n";

    fn sent(text: &str, hash_of: &str) -> Result<Instructions, serde_json::Error> {
        serde_json::from_value(json!({ "text": text, "sha256": Sha256::of(hash_of) }))
    }

    #[test]
    fn only_what_the_person_read_is_taken() {
        assert_eq!(sent(TEXT, TEXT).unwrap().0, TEXT);
        for (text, hash_of, why) in [(TEXT, "another", "not those of the hash"), ("\ttab\n", "\ttab\n", "not of their form: a tab")] {
            let error = sent(text, hash_of).unwrap_err().to_string();
            assert!(error.contains(why), "{error}");
        }
    }

    #[tokio::test]
    async fn they_are_never_put_in_the_place_of_others() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let before = workspace.commits().len();
        let on = async || {
            let made = switch_on(&workspace.repository.turn().await, &"clock".try_into().unwrap(), &sent(TEXT, TEXT).unwrap()).await;
            made.map_err(|why| json!(why.answer(Sentence::plain))["messageSaid"]["code"].as_str().unwrap().to_owned())
        };
        let off = async || switch_off(&workspace.repository.turn().await, &"clock".try_into().unwrap()).await.is_ok();
        assert_eq!(on().await, Err("playbook.no_tile".into()));
        workspace.write("widgets/clock/widget.json", "{}");
        workspace.write("playbooks/clock.md", "Somebody's.\n");
        assert_eq!(on().await, Err("playbook.changed".into()));
        // The same text, which somebody wrote and did not commit.
        workspace.write("playbooks/clock.md", TEXT);
        assert_eq!((on().await, on().await), (Ok(()), Ok(())));
        assert_eq!(workspace.git(&["show", "--format=%s", "--name-only"]), "Switch on the assistant's instructions for widgets/clock/\n\nplaybooks/clock.md\n");
        std::fs::remove_file(workspace.path("playbooks/clock.md")).unwrap();
        std::os::unix::fs::symlink("/etc/passwd", workspace.path("playbooks/clock.md")).unwrap();
        assert_eq!(on().await, Err("playbook.changed".into()));

        assert!(off().await && off().await);
        assert!(!workspace.path("playbooks/clock.md").exists());
        assert_eq!((workspace.commits().len(), workspace.commits()[0].as_str()), (before + 2, "Switch off the assistant's instructions for widgets/clock/"));
    }
}
