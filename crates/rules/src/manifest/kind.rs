use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// What kind of tile a `widget.json` makes: what the tile has, and how far it may go.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// A page of its own (`index.html`), and contents that the hub keeps for it.
    #[default]
    Widget,
    /// Another site in a frame.
    Embed,
    /// A site of the account: `sites/<site>/`, at its public address on the owner's page.
    Site,
    /// What the account's assistant knows. The page draws it from the notes, which stay in the workspace.
    Memory,
    /// A script of the person's own. The page draws what its last run printed.
    Script,
}

/// How far a tile may go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
    /// To the people, lists, links and pages that its owner chooses.
    Anyone,
    /// Onto its owner's own page, and no other way.
    Page,
    /// Nowhere: nobody else ever gets it, whatever a share of its name says.
    Owner,
}

impl Kind {
    /// The kind that a manifest names, checked or not: a tile with a page of its own when it names none, or
    /// one nobody knows.
    pub(crate) fn of(manifest: &Map<String, Value>) -> Self {
        manifest.get("kind").and_then(|kind| Self::deserialize(kind).ok()).unwrap_or_default()
    }

    /// Whether the tile has a page of its own and contents that the hub keeps for it. Every other kind shows
    /// something that is elsewhere: no document of it is served, uploaded or searched, and nothing is stored,
    /// pushed or proposed for it.
    pub fn has_own_page(self) -> bool {
        self == Self::Widget
    }

    /// Whether the workspace runs the tile's `refresh` on its schedule.
    pub fn refreshes(self) -> bool {
        matches!(self, Self::Widget | Self::Script)
    }

    pub fn reach(self) -> Reach {
        match self {
            Self::Widget | Self::Embed => Reach::Anyone,
            Self::Site => Reach::Page,
            Self::Memory | Self::Script => Reach::Owner,
        }
    }
}
