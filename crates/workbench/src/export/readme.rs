//! The text that an archive begins with. It says what is in it, how to put a tile into another board, and which files are
//! missing: in English, and once more in German.

use serde::Deserialize;
use tilee_rules::text::{self, is_hidden_in_name};
use tilee_rules::tile_files::Clash;

/// So many files that were left out are named, and the others counted.
const NAMED: usize = 200;

pub(super) struct Readme<'a> {
    /// What this Tilee is called, and where it is.
    pub server: &'a str,
    pub host: &'a str,
    pub handle: &'a str,
    pub day: &'a str,
    pub source: &'a Source,
    pub left: &'a Left,
}

/// Where the files of an archive are from.
pub(super) enum Source {
    Workspace,
    /// The board is kept there.
    Hub,
    /// The workspace could not be asked. The hub has no scripts, and these tiles have some.
    HubInstead {
        scripts: Vec<String>,
    },
}

/// The files that are not in an archive and should be.
#[derive(Default)]
pub(super) struct Left {
    named: Vec<(String, Why)>,
    more: u32,
}

/// Why a file is not in it. A workspace says one of the first; the others are found here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Why {
    Secret,
    TooLarge,
    TooMany,
    Total,
    Name,
    Link,
    SameName,
    #[serde(skip_deserializing)]
    Damaged,
    #[serde(skip_deserializing)]
    Device,
}

impl From<Clash> for Why {
    fn from(clash: Clash) -> Self {
        match clash {
            Clash::Device => Self::Device,
            Clash::SameName => Self::SameName,
        }
    }
}

impl Why {
    fn in_english(self) -> &'static str {
        match self {
            Self::Secret => "it holds the value of a secret",
            Self::TooLarge => "it is larger than 5 MB",
            Self::TooMany => "the archive takes at most 2,000 files of a workspace",
            Self::Total => "the archive takes at most 32 MB of a workspace’s files",
            Self::Name => "its name is not one the archive takes",
            Self::Link => "it is a link or another repository, not a file",
            Self::SameName => "another file or folder has the same name in another case or form",
            Self::Damaged => "the server’s copy of it is damaged",
            Self::Device => "its name is one Windows keeps for a device (such as CON, NUL or COM1)",
        }
    }

    fn in_german(self) -> &'static str {
        match self {
            Self::Secret => "sie enthält den Wert eines Secrets",
            Self::TooLarge => "sie ist größer als 5 MB",
            Self::TooMany => "das Archiv nimmt höchstens 2.000 Dateien eines Arbeitsbereichs auf",
            Self::Total => "das Archiv nimmt höchstens 32 MB an Dateien eines Arbeitsbereichs auf",
            Self::Name => "ihr Name ist keiner, den das Archiv aufnimmt",
            Self::Link => "sie ist ein Link oder ein anderes Repository, keine Datei",
            Self::SameName => "eine andere Datei oder ein anderer Ordner hat denselben Namen in anderer Schreibung",
            Self::Damaged => "die Kopie auf dem Server ist beschädigt",
            Self::Device => "ihr Name ist einer, den Windows für ein Gerät freihält (etwa CON, NUL oder COM1)",
        }
    }
}

/// A name or a sentence of a workspace's as somebody else may read it: on one line, and with nothing in it that does not show.
pub(super) fn shown(text: &str, most: usize) -> String {
    text::cut(text.replace(is_hidden_in_name, "?").trim(), most).into_owned()
}

impl Left {
    /// So many more were left out, which nobody names.
    pub(crate) fn and_more(more: u32) -> Self {
        Self { named: Vec::new(), more }
    }

    pub fn add(&mut self, path: &str, why: Why) {
        if self.named.len() < NAMED {
            self.named.push((shown(path, 200), why));
        } else {
            self.more = self.more.saturating_add(1);
        }
    }

    pub fn count(&self) -> usize {
        self.named.len() + self.more as usize
    }

    /// The end of the text, when there are any.
    fn told(&self, title: &str, why: fn(Why) -> &'static str, more: &str) -> String {
        let mut told = if self.count() == 0 { String::new() } else { format!("\n{title}\n") };
        self.named.iter().for_each(|(path, reason)| told += &format!("  {path}: {}\n", why(*reason)));
        if self.more > 0 {
            told += &format!("  {more}\n");
        }
        told
    }
}

impl Readme<'_> {
    pub fn text(&self) -> String {
        format!("{}\n{}\n\n{}", self.in_english(), "-".repeat(70), self.in_german())
    }

    /// What is told of the tiles when the workspace could not be asked: `missing`, and then those with a script.
    fn told_of_source(&self, missing: &str, with_scripts: &str) -> String {
        match self.source {
            Source::Workspace | Source::Hub => String::new(),
            Source::HubInstead { scripts } if scripts.is_empty() => format!("\n{missing}\n"),
            Source::HubInstead { scripts } => format!("\n{missing}\n{with_scripts}: {}.\n", scripts.join(", ")),
        }
    }

    fn in_english(&self) -> String {
        let Self { server, host, handle, day, .. } = self;
        let instead = self.told_of_source(
            "Made from what the server holds, because your workspace could not be reached: each tile’s page (index.html) and its widget.json are in it. Missing are the other files of the tiles’ folders, such as scripts.",
            "Tiles whose widget.json names a script",
        );
        let left = self.left.told("Left out:", Why::in_english, &format!("and {} more", self.left.more));
        format!(
            "\
The tiles of @{handle} on {server} ({host}), {day}
(Deutsch weiter unten.)

This folder holds the code of your tiles as your board was on {day}. It is laid out as a workspace’s board is:

  board.json         where the tiles are on the board
  theme.json         the board’s look
  widgets/<name>/    one folder for each tile (those in the board’s folders too), with every file in it
  data/<name>.json   each tile’s data, as the server kept it

The data of a tile you share with others holds what they wrote into it too.

To put a tile into another board, here or on another server, copy its folder into that board’s widgets/ folder and add the tile to its board.json, or ask the builder there to place it. To bring its data along, run this in that workspace:

  bin/board data set <name> data/<name>.json

Not in it: keys and other secrets, the sign-ins of agents, tokens, the board’s history, the workspace’s database and file space, and tiles other people share with you.
{instead}{left}"
        )
    }

    fn in_german(&self) -> String {
        let Self { server, host, handle, day, .. } = self;
        let instead = self.told_of_source(
            "Aus dem gemacht, was der Server hat, weil dein Arbeitsbereich nicht erreichbar war: Die Seite jeder Kachel (index.html) und ihre widget.json sind darin. Es fehlen die anderen Dateien der Kachel-Ordner, etwa Skripte.",
            "Kacheln, deren widget.json ein Skript nennt",
        );
        let left = self.left.told("Weggelassen:", Why::in_german, &format!("und {} weitere", self.left.more));
        format!(
            "\
Die Kacheln von @{handle} auf {server} ({host}), {day}

Dieser Ordner enthält den Code deiner Kacheln, so wie dein Board am {day} war. Er ist aufgebaut wie das Board eines Arbeitsbereichs:

  board.json         wo die Kacheln auf dem Board liegen
  theme.json         das Aussehen des Boards
  widgets/<name>/    ein Ordner für jede Kachel (auch für die in den Ordnern eines Boards), mit jeder Datei darin
  data/<name>.json   die Daten jeder Kachel, wie der Server sie gespeichert hat

Die Daten einer Kachel, die du mit anderen teilst, enthalten auch, was diese hineingeschrieben haben.

Um eine Kachel in ein anderes Board zu bringen, hier oder auf einem anderen Server, kopiere ihren Ordner in den Ordner widgets/ jenes Boards und trage die Kachel in dessen board.json ein, oder bitte den Builder dort, sie zu platzieren. Ihre Daten bringst du mit, wenn du in jenem Arbeitsbereich dies ausführst:

  bin/board data set <name> data/<name>.json

Nicht darin: Schlüssel und andere Secrets, die Anmeldungen der Agenten, Tokens, der Verlauf des Boards, die Datenbank und der Dateispeicher des Arbeitsbereichs, und Kacheln, die andere mit dir teilen.
{instead}{left}"
        )
    }
}
