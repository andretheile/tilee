//! One text of three: of one, and of the two that were made of it. Git merges them line by line.

use tilee_workspace::refusal::Result;

use super::Turn;
use super::files::Write;

/// Git merges only files. They are here for as long as it takes.
const FOLDER: &str = ".git/board-merge";
/// What begins and ends a place that both changed.
pub const MARKS: [&str; 2] = ["<<<<<<< the user's", ">>>>>>> the new version's"];
/// Git counts no more places, and says a larger number of what it does not merge.
const PLACES_MAX: i32 = 127;

/// A text of two others.
#[derive(Debug, PartialEq, Eq)]
pub struct Lines {
    /// Where both changed the same it has what each of them says, and what was there, between [`MARKS`]. What git takes for
    /// no text at all is the new version's.
    pub text: String,
    pub is_settled: bool,
}

impl Turn<'_> {
    pub async fn merge_lines(&self, taken: &str, yours: &str, new: &str) -> Result<Lines> {
        let paths = ["yours", "taken", "new"].map(|name| format!("{FOLDER}/{name}"));
        let files: Vec<_> = paths.iter().zip([yours, taken, new]).map(|(path, text)| Write::shared(path, text)).collect();
        self.files.write(&files).await?;
        let labels = MARKS.map(|mark| &mark[8..]);
        let merged =
            self.git.run(&["merge-file", "-p", "-q", "--diff3", "-L", labels[0], "-L", "as it was taken", "-L", labels[1], &paths[0], &paths[1], &paths[2]], Vec::new()).await;
        self.files.remove(FOLDER).await?;
        let merged = merged?;
        let text = if (0..=PLACES_MAX).contains(&merged.exit) { String::from_utf8_lossy(&merged.out).into_owned() } else { new.to_owned() };
        Ok(Lines { text, is_settled: merged.exit == 0 })
    }
}

/// Whether there is a place in it that both changed and nobody settled.
pub fn is_marked(text: &str) -> bool {
    text.lines().any(|line| MARKS.iter().any(|mark| line.starts_with(mark)))
}

#[cfg(test)]
mod tests {
    use super::super::tests::Workspace;
    use super::*;

    #[tokio::test]
    async fn what_two_changed_in_different_places_comes_together() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let turn = workspace.repository.turn().await;
        let text = |first: &str, last: &str| format!("{first}\n<p>1</p>\n<p>2</p>\n<p>3</p>\n{last}\n");
        let taken = text("<h1>", "<footer>");
        let both = turn.merge_lines(&taken, &text("<h1 class=mine>", "<footer>"), &text("<h1>", "<footer class=new>")).await.unwrap();
        assert_eq!(both, Lines { text: text("<h1 class=mine>", "<footer class=new>"), is_settled: true });
        assert!(!workspace.path(FOLDER).exists());

        let marked = turn.merge_lines(&taken, &text("<h1 class=mine>", "<footer>"), &text("<h1 class=new>", "<footer>")).await.unwrap();
        let first = "<<<<<<< the user's\n<h1 class=mine>\n||||||| as it was taken\n<h1>\n=======\n<h1 class=new>\n>>>>>>> the new version's";
        assert_eq!(marked, Lines { text: text(first, "<footer>"), is_settled: false });
        assert!(is_marked(&marked.text) && !is_marked(&both.text) && !is_marked("<<<<<<< HEAD"));
        // A picture in a page's place is nothing with lines.
        assert_eq!(turn.merge_lines("\0", "\0a", "\0b").await.unwrap(), Lines { text: "\0b".into(), is_settled: false });
    }
}
