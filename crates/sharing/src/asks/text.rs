//! The texts of a question. Each is somebody's own words or a tile's, and is shown as text and never followed. The page has
//! the same rules (`shell/src/rules/ask.ts`), so that what its window shows is what is sent.

use serde_json::Value;
use tilee_rules::item_change::ItemChange;
use tilee_rules::text::{code_points, composed, first, first_units, is_hidden, is_space, spaced, trim};

/// What a thing in a tile is called by: its text or its name, or else its day.
const NAMES: [&str; 6] = ["text", "title", "name", "label", "date", "day"];
const NAME_MAX: usize = 60;

/// A text as one line, without what draws nothing or turns the direction.
fn one_line(text: &str) -> String {
    trim(&spaced(&composed(text), |c| is_hidden(c) || is_space(c))).to_owned()
}

/// The same, unless it is empty or longer than `most` characters.
pub(super) fn line(text: &str, most: usize) -> Option<String> {
    Some(one_line(text)).filter(|line| !line.is_empty() && code_points(line) <= most)
}

/// Whether an answer is the plain yes, in either language.
pub(super) fn is_yes(answer: &str) -> bool {
    ["yes", "ja"].iter().any(|yes| answer.eq_ignore_ascii_case(yes))
}

pub(super) fn is_no(answer: &str) -> bool {
    ["no", "nein"].iter().any(|no| answer.eq_ignore_ascii_case(no))
}

/// What the thing that a change is about is called in the tile; nothing when it is not there or has no name.
pub(super) fn item_name(data: &Value, change: &ItemChange) -> String {
    let named = change.item(data).and_then(|item| {
        let texts = NAMES.iter().filter_map(|key| item.get(*key)?.as_str());
        texts.map(|text| one_line(first_units(text, 1000))).find(|line| !line.is_empty())
    });
    let Some(name) = named else { return String::new() };
    if code_points(&name) > NAME_MAX { format!("{}…", first(&name, NAME_MAX - 1)) } else { name }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_text_is_one_line_without_what_does_not_show() {
        assert_eq!(line("  Who can\n\tdrive\u{202e} on\u{200b}Saturday? ", 160).as_deref(), Some("Who can drive on Saturday?"));
        assert_eq!(line("u\u{308}ber", 4).as_deref(), Some("über"));
        assert_eq!(line("über", 3), None);
        assert_eq!(line(" \u{200b}\n", 10), None);
    }

    #[test]
    fn a_thing_is_called_by_its_text_or_else_by_its_day() {
        let change = |id: &str| ItemChange::read(&json!({ "list": "days", "id": id, "set": { "done": true } }), &[]).unwrap();
        let data = json!({ "days": [
            { "id": 1, "name": "Thursday", "date": "2027-01-07" },
            { "id": "2", "title": " ", "date": "2027-01-08" },
            { "id": "3", "text": "x".repeat(80) },
            { "id": "4", "label": 7 },
        ] });
        let name = |id: &str| item_name(&data, &change(id));
        assert_eq!([name("1"), name("2"), name("4"), name("5")], ["Thursday", "2027-01-08", "", ""]);
        assert_eq!(name("3"), format!("{}…", "x".repeat(59)));
        assert_eq!(item_name(&json!([]), &change("1")), "");
    }
}
