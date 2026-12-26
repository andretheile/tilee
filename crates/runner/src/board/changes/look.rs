//! A look of the person's own, which the page has written or taken away.

use serde::Deserialize;
use serde_json::{Map, Value};
use tilee_rules::json;
use tilee_rules::names::TileName;
use tilee_rules::snapshot::Path;
use tilee_rules::theme::take_off;

use super::NotMade;
use super::edits::text_to_change;
use crate::board::Board;
use crate::repo::Turn;
use crate::said::say;
use crate::triggers::Answer;

const THEME: &str = "theme.json";

#[derive(Deserialize)]
pub struct Look {
    name: TileName,
    /// What its file is to say; nothing when the look goes.
    text: Option<String>,
    /// The board's theme from now on, if that is to be another one as well.
    #[serde(default)]
    wear: Option<Map<String, Value>>,
}

impl Board {
    pub(super) async fn put_look(self, Look { name, text, wear }: Look) -> Answer {
        let path = Path::Look(name.clone()).to_string();
        let turn = self.turn().await;
        let made = match text {
            Some(text) => write(&turn, &path, &text, wear).await,
            None => remove(&turn, &path, &name).await,
        };
        self.finish(turn, made.map(|()| Answer::yes()), |error| say!("edit.cannot_read", file = path, error = error)).await
    }
}

/// The board wears it in the same commit, if it is to, so that whoever goes back a step has neither.
async fn write(turn: &Turn<'_>, path: &str, text: &str, wear: Option<Map<String, Value>>) -> Result<(), NotMade> {
    let theme = match wear {
        Some(theme) => json::file_text(&Value::Object(theme), text_to_change(turn, THEME).await?.as_deref()),
        None => None,
    };
    turn.write(path, text).await?;
    let mut changed = vec![path];
    if let Some(theme) = theme {
        turn.write(THEME, &theme).await?;
        changed.push(THEME);
    }
    turn.commit_files(&changed, &format!("Write {path}")).await?;
    Ok(())
}

/// A board that wears it takes it off in the same commit, so that no state of the board names a look that is gone.
async fn remove(turn: &Turn<'_>, path: &str, name: &TileName) -> Result<(), NotMade> {
    let theme = text_to_change(turn, THEME).await?.and_then(|theme| take_off(&theme, name));
    turn.remove(path).await?;
    let mut changed = vec![path];
    if let Some(theme) = theme {
        turn.write(THEME, &theme).await?;
        changed.push(THEME);
    }
    turn.commit_files(&changed, &format!("Remove {path}")).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::tests::Workspace;

    #[tokio::test]
    async fn a_look_goes_with_its_name_in_the_theme_and_nothing_else() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let name: TileName = "cookbook".try_into().unwrap();
        let (path, turn) = ("looks/cookbook.json", workspace.repository.turn().await);
        assert!(write(&turn, path, "{}\n", None).await.is_ok());
        workspace.write("theme.json", r#"{"style":"day","look":"cookbook"}"#);
        workspace.commit("Wear it");
        workspace.write("board.json", "somebody's");
        assert!(remove(&turn, path, &name).await.is_ok());
        assert!(!workspace.path(path).exists());
        assert_eq!(workspace.read("theme.json"), "{\n  \"style\": \"day\"\n}\n");
        assert_eq!(workspace.git(&["show", "--format=%s", "--name-only"]), "Remove looks/cookbook.json\n\nlooks/cookbook.json\ntheme.json\n");
        assert_eq!(workspace.git(&["status", "--porcelain"]), " M board.json\n");

        // Another look is worn, and this one is gone already.
        workspace.write("theme.json", r#"{"look":"harbour"}"#);
        let before = workspace.commits().len();
        assert!(remove(&turn, path, &name).await.is_ok());
        assert_eq!((workspace.read("theme.json"), workspace.commits().len()), (r#"{"look":"harbour"}"#.to_owned(), before));

        // What is not known cannot be changed, and then the look stays too.
        assert!(write(&turn, path, "{}\n", None).await.is_ok());
        std::fs::remove_file(workspace.path("theme.json")).unwrap();
        std::os::unix::fs::symlink("/etc/passwd", workspace.path("theme.json")).unwrap();
        assert!(remove(&turn, path, &name).await.is_err());
        assert!(workspace.path(path).exists());
    }

    #[tokio::test]
    async fn a_look_comes_and_is_worn_in_one_commit() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        workspace.write("theme.json", "{\n  \"$note\": \"mine\",\n  \"style\": \"terminal\"\n}\n");
        workspace.commit("Another look");
        let turn = workspace.repository.turn().await;
        let theme = serde_json::json!({ "style": "day", "look": "cookbook" });
        let before = workspace.commits().len();
        assert!(write(&turn, "looks/cookbook.json", "{}\n", theme.as_object().cloned()).await.is_ok());
        assert_eq!(workspace.git(&["show", "--format=%s", "--name-only"]), "Write looks/cookbook.json\n\nlooks/cookbook.json\ntheme.json\n");
        assert_eq!(workspace.commits().len(), before + 1);
        let worn: Value = serde_json::from_str(&workspace.read("theme.json")).unwrap();
        assert_eq!((&worn["style"], &worn["look"]), (&theme["style"], &theme["look"]));
    }
}
