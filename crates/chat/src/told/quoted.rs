//! What somebody wrote, as it is quoted to an agent: as JSON, on one line, so that nothing in it ends the quotation or
//! looks like a line of the hub's own.

use tilee_kit::Time;
use tilee_rules::text::{first_units, is_control_or_bidi, is_space, trim, units};

/// The characters of one text, and of all that a run is told of what was said. They count as they are quoted, in UTF-16.
pub(super) const EACH: usize = 1500;
const TOTAL: usize = 6000;
/// A text that does not fit is cut, or left out if there is less room for it than this.
const ROOM: usize = 100;
/// Stands where the middle of a long text was.
const CUT: &str = " […] ";

/// One of the texts that a run is told.
pub(super) struct Entry {
    /// Its place among all messages.
    pub seq: i64,
    pub at: Time,
    /// Who wrote it, and how.
    pub who: String,
    /// Nothing for one that is not passed on.
    pub text: Option<String>,
    /// The person's own words, which get their room before all others.
    pub is_persons: bool,
}

pub(super) fn quoted(text: &str) -> String {
    as_json(&clean(text))
}

/// A text of which no more than `most` characters are quoted: its beginning, and its end, where a question stands.
pub(super) fn quoted_within(text: &str, most: usize) -> String {
    as_json(&excerpt(&clean(text), most))
}

/// Those that fit, each a line, the oldest first. The person's own words have their room first, and then the newest.
pub(super) fn lines(mut entries: Vec<Entry>) -> Vec<String> {
    entries.sort_by_key(|entry| (!entry.is_persons, -entry.seq));
    let mut left = TOTAL;
    let mut kept = Vec::new();
    for Entry { seq, at, who, text, .. } in entries {
        let whole = clean(&text.unwrap_or_default());
        let (whole, room) = (trim(&whole), EACH.min(left));
        if room < ROOM && width(whole) > room {
            continue;
        }
        let text = excerpt(whole, room);
        left = left.saturating_sub(width(&text));
        let ends = if text.is_empty() { ".".to_owned() } else { format!(": {}", as_json(&text)) };
        kept.push((seq, format!("- At {at}, {who}{ends}")));
    }
    kept.sort_by_key(|(seq, _)| *seq);
    kept.into_iter().map(|(_, line)| line).collect()
}

/// Without what does not show or turns text around. Every kind of line break is the same one.
fn clean(text: &str) -> String {
    let text = text.replace("\r\n", "\n");
    let one = |c| match c {
        '\r' | '\u{85}' | '\u{2028}' | '\u{2029}' => Some('\n'),
        '\n' | '\t' => Some(c),
        _ => Some(c).filter(|&c| !is_control_or_bidi(c)),
    };
    text.chars().filter_map(one).collect()
}

fn as_json(text: &str) -> String {
    serde_json::Value::from(text).to_string()
}

/// How long a clean text is once it is quoted, without the quotation marks.
fn width(text: &str) -> usize {
    text.chars().map(width_of).sum()
}

fn width_of(c: char) -> usize {
    if matches!(c, '"' | '\\' | '\n' | '\t') { 2 } else { c.len_utf16() }
}

fn excerpt(text: &str, most: usize) -> String {
    if width(text) <= most {
        return text.to_owned();
    }
    let half = most.saturating_sub(units(CUT)) / 2;
    let fits = |left: &mut usize, c: char| {
        *left = left.checked_sub(width_of(c))?;
        Some(c)
    };
    let start: String = first_units(text, most).chars().scan(half, fits).collect();
    let end: Vec<char> = text.chars().rev().scan(half, fits).collect();
    let end: String = end.into_iter().rev().collect();
    format!("{}{CUT}{}", start.trim_end_matches(is_space), end.trim_start_matches(is_space))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_stays_one_line_whatever_is_in_it() {
        assert_eq!(quoted("a \"b\"\r\nc\u{2028}d\u{202e}\u{7}\te"), r#""a \"b\"\nc\nd\te""#);
    }

    #[test]
    fn a_long_text_loses_its_middle_and_never_half_a_character() {
        assert_eq!(quoted_within(&"y".repeat(EACH), EACH).len(), EACH + 2);
        for text in ["\"".repeat(5000), "line\n".repeat(1000), "\u{1f600}".repeat(5000), "x".repeat(99_000)] {
            let cut = quoted_within(&format!("a{text}z?"), EACH);
            assert!((EACH - 10..=EACH + 2).contains(&units(&cut)), "{}", units(&cut));
            assert!(cut.starts_with("\"a") && cut.contains(CUT) && cut.ends_with("z?\""), "{cut}");
        }
    }

    #[test]
    fn the_persons_words_have_their_room_first_and_then_the_newest() {
        let entry = |seq, text: String, is_persons| Entry { seq, at: Time(0), who: "x wrote".into(), text: Some(text), is_persons };
        let long = |letter: &str| letter.repeat(5000);
        let told = lines(vec![
            entry(1, "mine".into(), true),
            entry(2, long("a"), false),
            entry(3, long("b"), false),
            entry(4, long("c"), false),
            entry(5, long("d"), false),
            entry(6, "e".into(), false),
        ]);
        let of = |line: &String| line.split(": \"").nth(1).and_then(|text| text.chars().next());
        // What is left for the last one is a little less than the others have.
        assert_eq!(told.iter().map(of).collect::<Vec<_>>(), [Some('m'), Some('a'), Some('b'), Some('c'), Some('d'), Some('e')]);
        assert!(told.iter().map(|line| units(line)).sum::<usize>() < TOTAL + 6 * 60);
        let hidden = Entry { text: None, ..entry(1, String::new(), false) };
        assert_eq!(lines(vec![hidden]), ["- At 1970-01-01T00:00:00.000Z, x wrote."]);
    }
}
