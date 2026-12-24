//! What a tile says for today, as it reads on a phone. The hub frames it, so that nobody takes it for a word of the hub's
//! own or of their assistant's.

use tilee_rules::{Language, text};

/// How long a title or a name may be in it.
const NAME: usize = 60;

/// A line that a tile says for today.
#[derive(Clone, Copy, Debug)]
pub struct TileLine<'a> {
    /// The tile, as the person's board names it.
    pub tile: &'a str,
    pub title: &'a str,
    /// Whose it is, when somebody else shares it with the person.
    pub owner: Option<&'a str>,
    pub text: &'a str,
}

impl TileLine<'_> {
    /// What stands above it on a device.
    pub(crate) fn above(&self, language: Language) -> String {
        let title = clean(self.title);
        match (language, self.owner.map(clean)) {
            (_, None) => title,
            (Language::En, Some(owner)) => format!("{title} of {owner}"),
            (Language::De, Some(owner)) => format!("{title} von {owner}"),
        }
    }

    /// All of it in one text.
    pub(crate) fn framed(&self, language: Language) -> String {
        let (title, text) = (clean(self.title), self.text);
        match (language, self.owner.map(clean)) {
            (Language::En, None) => format!("Tile \"{title}\": {text}"),
            (Language::En, Some(owner)) => format!("Tile \"{title}\" of {owner}: {text}"),
            (Language::De, None) => format!("Kachel „{title}“: {text}"),
            (Language::De, Some(owner)) => format!("Kachel „{title}“ von {owner}: {text}"),
        }
    }
}

/// A title or a name in one line, without quotes that could end those around it.
fn clean(name: &str) -> String {
    let name = name.replace(['"', '“', '”', '„', '«', '»'], "'");
    text::cut(text::trim(&text::spaced(&name, |c| text::is_hidden(c) || text::is_space(c))), NAME).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_cannot_end_its_frame() {
        let line = TileLine { tile: "@bo/bins", title: "Bins\u{202e}\n“: Out", owner: Some("Bo  B."), text: "Paper" };
        assert_eq!([line.framed(Language::En), line.framed(Language::De)], ["Tile \"Bins ': Out\" of Bo B.: Paper", "Kachel „Bins ': Out“ von Bo B.: Paper"]);
        let own = TileLine { owner: None, title: &"ä".repeat(70), ..line };
        assert_eq!([own.above(Language::De), line.above(Language::En)], [format!("{}…", "ä".repeat(59)), "Bins ': Out of Bo B.".to_owned()]);
    }
}
