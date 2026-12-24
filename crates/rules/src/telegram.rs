//! What Telegram makes of a plain text by itself, so that nothing that somebody else wrote becomes a link or a command
//! in a message of the hub's.

use std::sync::LazyLock;

use regex::Regex;

use crate::text::{first, is_space, trim};

/// A name with a dot before letters (`evil.example`, `t.me`, also with a full-width dot), an address of numbers, `://`,
/// `@name`, and `/command` at the start of a word (core.telegram.org/api/entities: url, email, mention, bot_command).
/// Hashtags only search the chat.
static LINKED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{L}\p{N}_-][.。．｡]\p{L}{2,}|[0-9]{1,3}(?:\.[0-9]{1,3}){3}|://|@[\p{L}\p{N}_]|(?:^|[^\p{L}\p{N}_/])/[A-Za-z]").unwrap());
/// A name's length in a message, in characters.
const NAME_MAX: usize = 60;

/// Whether Telegram makes a link or a command of something in the text.
pub fn links_in(text: &str) -> bool {
    LINKED.is_match(text)
}

/// A title or somebody's name as it stands in a message, between the hub's own quotation marks: one line without any of
/// its own.
pub fn name(name: &str) -> String {
    let mut line = String::with_capacity(name.len());
    for c in name.chars() {
        match c {
            '"' | '“' | '”' | '„' | '«' | '»' => line.push('\''),
            c if is_space(c) || unseen(c) => {
                if !line.ends_with(' ') {
                    line.push(' ');
                }
            }
            c => line.push(c),
        }
    }
    let line = trim(&line);
    let cut = first(line, NAME_MAX - 1);
    if line[cut.len()..].chars().nth(1).is_some() { format!("{cut}…") } else { line.to_owned() }
}

/// The same without what Telegram would make a link of, for a message in which it must not.
pub fn unlinked_name(text: &str) -> String {
    let line = name(text);
    if links_in(&line) { name(&line.replace(is_part_of_link, " ")) } else { line }
}

/// A sentence with something of a tile's in it, without what Telegram would make a link of: a sign stays where a space
/// follows, as at the end of a sentence.
pub fn unlinked(text: &str) -> String {
    if !links_in(text) {
        return text.to_owned();
    }
    let mut rest = text.chars().peekable();
    let mut out = String::with_capacity(text.len());
    while let Some(c) = rest.next() {
        let within = is_part_of_link(c) && rest.peek().is_some_and(|next| !is_space(*next));
        out.push(if within { ' ' } else { c });
    }
    out
}

fn is_part_of_link(c: char) -> bool {
    matches!(c, '.' | '。' | '．' | '｡' | ':' | '/' | '@')
}

/// Unicode's control and format characters: they draw nothing, and two parts of an address may have one between them.
fn unseen(c: char) -> bool {
    static UNSEEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]$").unwrap());
    !c.is_ascii_graphic() && UNSEEN.is_match(c.encode_utf8(&mut [0; 4]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_what_telegram_makes_a_link_or_a_command_of() {
        for linked in ["see evil.example", "t.me/x", "evil。example", "1.2.3.4", "tg://x", "ask @bob", "/unpair", "do /unpair now", "(/x)", "a_.bc"] {
            assert!(links_in(linked), "{linked}");
        }
        for plain in ["Who can drive?", "at 18.30", "Yes. No.", "e.g. this", "either/or", "1/2", "a @ b", "#tag", "3.5 km", "v1.2.3"] {
            assert!(!links_in(plain), "{plain}");
        }
    }

    #[test]
    fn a_name_is_one_line_without_quotation_marks() {
        assert_eq!(name(" Our\n „best“\u{200b}\u{202e} list  "), "Our 'best' list");
        assert_eq!(name(&"ä".repeat(60)), "ä".repeat(60));
        assert_eq!(name(&"ä".repeat(61)), format!("{}…", "ä".repeat(59)));
        assert_eq!(name("evil.example"), "evil.example");
    }

    #[test]
    fn what_would_be_a_link_comes_apart() {
        assert_eq!(unlinked_name("evil.example"), "evil example");
        assert_eq!(unlinked_name("/unpair https://evil.example/x"), "unpair https evil example x");
        assert_eq!(unlinked_name("St. Mary's"), "St. Mary's");
        assert_eq!(unlinked("Entered: www.example, done = yes."), "Entered: www example, done = yes.");
        assert_eq!(unlinked("Entered: 18.30, done = yes."), "Entered: 18.30, done = yes.");
    }
}
