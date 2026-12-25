//! A text as somebody reads it who sees the page or runs the script.

const WIDE_AT: char = '＠';
const FIRM_SPACE: char = '\u{a0}';

/// A text that was made from a file's, and still knows on which line of the file each of its places is.
pub(super) struct Reading {
    pub text: String,
    /// Where in the text each line of the file begins, from the second one on.
    lines: Vec<usize>,
}

/// What a piece of a text stands for, and how many bytes long the piece is.
type Piece = (Option<char>, usize);

impl Reading {
    /// The text of a file as it is written.
    pub fn written(content: &str) -> Self {
        Self { text: content.to_owned(), lines: content.match_indices('\n').map(|(at, _)| at + 1).collect() }
    }

    /// The text with a character in the place of each entity of HTML and each escape of JSON, JavaScript and CSS,
    /// or nothing when it has none. The entities are read twice, because a string may hold one that only shows
    /// when the string is a page's: `"\u0026#64;"` is `&#64;`, which `innerHTML` shows as `@`.
    pub fn resolved(&self) -> Option<Self> {
        self.text.contains(['&', '\\', WIDE_AT]).then(|| self.with(|rest| entity(rest).or_else(|| escape(rest))).with(entity))
    }

    /// The text as it is compared, whatever case it is written in.
    pub fn folded(&self) -> Self {
        self.with(|rest| rest.chars().next().map(|c| (Some(folded(c)), c.len_utf8())))
    }

    /// The line of the file, from 1, on which a place of the text is.
    pub fn line(&self, at: usize) -> usize {
        self.lines.partition_point(|line| *line <= at) + 1
    }

    /// The text anew, with what `piece` finds at the beginning of the rest of it replaced.
    fn with(&self, piece: impl Fn(&str) -> Option<Piece>) -> Self {
        let mut made = Self { text: String::with_capacity(self.text.len()), lines: Vec::with_capacity(self.lines.len()) };
        let mut lines = self.lines.iter().peekable();
        let mut at = 0;
        while let Some(c) = self.text[at..].chars().next() {
            let (stands_for, length) = piece(&self.text[at..]).unwrap_or((Some(c), c.len_utf8()));
            made.text.extend(stands_for);
            at += length;
            while lines.next_if(|line| **line <= at).is_some() {
                made.lines.push(made.text.len());
            }
        }
        made
    }
}

/// A character as it is compared: in lower case where that is one character too, the wide `＠` as `@`, and the
/// space at which no line breaks as every other one.
pub(super) fn folded(c: char) -> char {
    let mut lower = c.to_lowercase();
    match (lower.next(), lower.next()) {
        _ if c == WIDE_AT => '@',
        _ if c == FIRM_SPACE => ' ',
        (Some(lower), None) => lower,
        _ => c,
    }
}

/// An entity of HTML as a browser reads it: a number, with a `;` after it or not, or a name with its `;`.
fn entity(text: &str) -> Option<Piece> {
    let after = text.strip_prefix('&')?;
    if let Some(number) = after.strip_prefix('#') {
        let (digits, radix) = number.strip_prefix(['x', 'X']).map_or((number, 10), |hex| (hex, 16));
        let rest = digits.trim_start_matches(|c: char| c.is_digit(radix));
        let code = u32::from_str_radix(&digits[..digits.len() - rest.len()], radix).ok()?;
        let c = char::from_u32(code).filter(|c| *c != '\0')?;
        return Some((Some(c), text.len() - rest.strip_prefix(';').unwrap_or(rest).len()));
    }
    let name = &after[..after.bytes().take(8).take_while(u8::is_ascii_alphabetic).count()];
    let stands_for = after[name.len()..].starts_with(';').then(|| named(name))??;
    Some(((stands_for != SOFT_HYPHEN).then_some(stands_for), name.len() + 2))
}

/// Shown only where a word breaks, so nobody sees it.
const SOFT_HYPHEN: char = '\u{ad}';

/// The entities that somebody might write in the place of a character.
fn named(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => FIRM_SPACE,
        "commat" => '@',
        "period" => '.',
        "hyphen" | "dash" => '-',
        "lowbar" => '_',
        "num" => '#',
        "excl" => '!',
        "colon" => ':',
        "semi" => ';',
        "comma" => ',',
        "sol" => '/',
        "bsol" => '\\',
        "lpar" => '(',
        "rpar" => ')',
        "lsqb" => '[',
        "rsqb" => ']',
        "lcub" => '{',
        "rcub" => '}',
        "plus" => '+',
        "equals" => '=',
        "percnt" => '%',
        "dollar" => '$',
        "ast" => '*',
        "grave" => '`',
        "verbar" => '|',
        "tilde" => '~',
        "hat" => '^',
        "middot" => '·',
        "ndash" => '–',
        "mdash" => '—',
        "hellip" => '…',
        "szlig" => 'ß',
        "auml" => 'ä',
        "ouml" => 'ö',
        "uuml" => 'ü',
        "Auml" => 'Ä',
        "Ouml" => 'Ö',
        "Uuml" => 'Ü',
        "eacute" => 'é',
        "egrave" => 'è',
        "aacute" => 'á',
        "agrave" => 'à',
        "ccedil" => 'ç',
        "euro" => '€',
        "deg" => '°',
        "times" => '×',
        "shy" => SOFT_HYPHEN,
        _ => return None,
    })
}

/// An escape of JSON, JavaScript or CSS, or the wide `＠`, which reads as `@`.
fn escape(text: &str) -> Option<Piece> {
    if text.starts_with(WIDE_AT) {
        return Some((Some('@'), WIDE_AT.len_utf8()));
    }
    let after = text.strip_prefix('\\')?;
    let next = after.chars().next()?;
    let (c, length) = by_number(after).unwrap_or_else(|| {
        let c = match next {
            'n' => '\n',
            't' => '\t',
            'r' => '\r',
            'b' => '\u{8}',
            'f' => '\u{c}',
            'v' => '\u{b}',
            '0' => '\0',
            _ => next,
        };
        (c, next.len_utf8())
    });
    Some((Some(c), 1 + length))
}

/// The character that an escape gives by its number, and how long that is after the `\`: `u0040`, `u{40}`, `x40`,
/// and in CSS two to six digits with one space after them that belongs to them (`40 `). A single digit is
/// JavaScript's (`\0`), and so is a letter that is one (`\b`).
fn by_number(after: &str) -> Option<(char, usize)> {
    let in_unicode = after.strip_prefix('u');
    if let Some((unit, 4)) = in_unicode.map(|text| hex(text, 4)) {
        // Half of a character beyond U+FFFF, with its other half right after it.
        let other = after[5..].strip_prefix("\\u").map(|text| hex(text, 4)).filter(|(_, length)| *length == 4).map_or(0, |(unit, _)| unit);
        let c = char::decode_utf16([unit, other].map(|unit| unit as u16)).next()?.unwrap_or(char::REPLACEMENT_CHARACTER);
        return Some((c, if c.len_utf16() == 2 { 11 } else { 5 }));
    }
    if let Some((code, length @ 1..)) = in_unicode.and_then(|text| text.strip_prefix('{')).map(|text| hex(text, 6))
        && after[2 + length..].starts_with('}')
    {
        return Some((char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER), 3 + length));
    }
    if let Some((code, 2)) = after.strip_prefix('x').map(|text| hex(text, 2)) {
        return Some((char::from_u32(code)?, 3));
    }
    let (code, length @ 2..) = hex(after, 6) else { return None };
    let space = if after[length..].starts_with("\r\n") { 2 } else { usize::from(after[length..].starts_with([' ', '\t', '\n', '\r', '\u{c}'])) };
    Some((char::from_u32(code).filter(|c| *c != '\0')?, length + space))
}

/// The number that a text begins with, of at most so many hexadecimal digits, and how many it has.
fn hex(text: &str, most: usize) -> (u32, usize) {
    let length = text.bytes().take(most).take_while(u8::is_ascii_hexdigit).count();
    (u32::from_str_radix(&text[..length], 16).unwrap_or(0), length)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resolved(text: &str) -> String {
        Reading::written(text).resolved().map_or_else(|| text.to_owned(), |reading| reading.text)
    }

    #[test]
    fn reads_entities_as_a_browser_does() {
        for (written, read) in [
            ("a&#64;b &#x40; &#X40 &#0064;c", "a@b @ @ @c"),
            // As many digits as there are: U+040E, then "xample".
            ("&#x40example", "\u{40e}xample"),
            ("Tom &amp; Jerry&apos;s &Auml;pfel", "Tom & Jerry's Äpfel"),
            ("a&shy;b", "ab"),
            ("&amp;#64;", "@"),
            ("&amp &nothing; &#0; &#xd800; &#99999999999; &", "&amp &nothing; &#0; &#xd800; &#99999999999; &"),
        ] {
            assert_eq!(resolved(written), read, "{written}");
        }
    }

    #[test]
    fn reads_the_escapes_of_json_javascript_and_css() {
        for (written, read) in [
            (r"\u0040 \u{40} \x40 \u{1f600}", "@ @ @ 😀"),
            (r"\ud83d\ude00 \ud83d. \ude00", "😀 \u{fffd}. \u{fffd}"),
            // One space after a number of CSS is part of it.
            (r"\40 example \000040example \40  x", "@example @example @ x"),
            ("\\40\r\nx", "@x"),
            (r#"\n\t\"\\\0\q\é"#, "\n\t\"\\\0qé"),
            (r"\u00 \u{} \u{110000} \xg", "u00 u{} \u{fffd} xg"),
            (r"\u0026#64; \x26commat;", "@ @"),
            ("a＠b \\", "a@b \\"),
        ] {
            assert_eq!(resolved(written), read, "{written}");
        }
        assert!(Reading::written("nothing to resolve").resolved().is_none());
    }

    #[test]
    fn keeps_the_lines_of_the_file() {
        let reading = Reading::written("one\n&#64;two\\n three\\40\nfour&shy;\nfive @").resolved().unwrap();
        assert_eq!(reading.text, "one\n@two\n three@four\nfive @");
        let line = |of: &str| reading.line(reading.text.find(of).unwrap());
        assert_eq!(["one", "\n", "@two", " three", "@four", "four", "five"].map(line), [1, 1, 2, 2, 2, 3, 4]);
    }

    #[test]
    fn folds_a_character_that_has_one_in_lower_case() {
        let reading = Reading::written("ÄB\nȺ\nİ\nK＠").folded();
        assert_eq!(reading.text, "äb\nⱥ\nİ\nk@");
        assert_eq!(reading.line(reading.text.find('@').unwrap()), 4);
    }
}
