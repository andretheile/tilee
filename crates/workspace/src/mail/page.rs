//! The words of a mail that was written as a web page: no script, no style and no address, a line for each block.

use mail_parser::decoders::html::add_html_token;

/// What of a page shows nothing, or not as words.
const HIDDEN: [&str; 5] = ["head", "title", "template", "noscript", "svg"];
/// What is not made of tags inside.
const RAW: [&str; 2] = ["script", "style"];
const BLOCKS: [&str; 24] = [
    "p",
    "div",
    "br",
    "tr",
    "li",
    "ul",
    "ol",
    "table",
    "blockquote",
    "section",
    "article",
    "header",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "pre",
    "dt",
    "dd",
    "body",
];
/// The longest name of a character, such as `&CounterClockwiseContourIntegral;`.
const LONGEST_NAME: usize = 40;

pub(super) fn text(page: &str) -> String {
    let mut out = String::new();
    let mut rest = page;
    // How many of the hidden ones are open.
    let mut hidden = 0_usize;
    while let Some(at) = rest.find('<') {
        if hidden == 0 {
            say(&mut out, &rest[..at]);
        }
        rest = &rest[at..];
        let Some(tag) = Tag::read(rest) else {
            if hidden == 0 {
                out.push('<');
            }
            rest = &rest[1..];
            continue;
        };
        rest = tag.rest;
        let name = tag.name.as_str();
        if RAW.contains(&name) && !tag.is_end {
            rest = end_of(rest, name);
        } else if HIDDEN.contains(&name) && !tag.is_empty {
            hidden = if tag.is_end { hidden.saturating_sub(1) } else { hidden + 1 };
        } else if BLOCKS.contains(&name) {
            if name == "body" {
                // It shows, also when the head before it was never closed.
                hidden = 0;
            }
            if hidden == 0 {
                out.push_str(if name == "li" && !tag.is_end { "\n- " } else { "\n" });
            }
        }
    }
    if hidden == 0 {
        say(&mut out, rest);
    }
    out
}

/// Adds words, with one blank for each run of blanks and line ends, and the characters that are written by name.
fn say(out: &mut String, words: &str) {
    let mut rest = words;
    while let Some(c) = rest.chars().next() {
        if matches!(c, ' ' | '\t' | '\r' | '\n') {
            if !out.ends_with([' ', '\n']) {
                out.push(' ');
            }
            rest = rest.trim_start_matches([' ', '\t', '\r', '\n']);
            continue;
        }
        let named = rest.bytes().take(LONGEST_NAME).position(|b| b == b';').filter(|_| c == '&');
        let end = match named {
            Some(end) => {
                add_html_token(out, &rest.as_bytes()[..=end], false);
                end + 1
            }
            None => {
                let end = rest[c.len_utf8()..].find([' ', '\t', '\r', '\n', '&']).map_or(rest.len(), |end| c.len_utf8() + end);
                out.push_str(&rest[..end]);
                end
            }
        };
        rest = &rest[end..];
    }
}

struct Tag<'a> {
    /// In small letters; empty for a comment and what else is no element.
    name: String,
    is_end: bool,
    /// It closes itself.
    is_empty: bool,
    /// What follows it.
    rest: &'a str,
}

impl<'a> Tag<'a> {
    /// The tag that a text begins with; None when it is a mere `<`. One that never ends takes the rest with it.
    fn read(text: &'a str) -> Option<Self> {
        let after = |text: &'a str, end: &str| Some(Self { name: String::new(), is_end: false, is_empty: true, rest: text.split_once(end).map_or("", |(_, rest)| rest) });
        if let Some(comment) = text.strip_prefix("<!--") {
            return after(comment, "-->");
        }
        if text.starts_with("<!") || text.starts_with("<?") {
            return after(text, ">");
        }
        let is_end = text.starts_with("</");
        let named = &text[1 + usize::from(is_end)..];
        if !named.starts_with(|c: char| c.is_ascii_alphabetic()) {
            return None;
        }
        let length = named.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(named.len());
        // A `>` in the value of an attribute does not end it.
        let (mut quote, mut before) = (None, ' ');
        let mut end = None;
        for (at, c) in named.char_indices().skip(length) {
            match quote {
                Some(mark) if c == mark => quote = None,
                Some(_) => {}
                None if matches!(c, '"' | '\'') && before == '=' => quote = Some(c),
                None if c == '>' => {
                    end = Some(at);
                    break;
                }
                None => {}
            }
            if !c.is_ascii_whitespace() {
                before = c;
            }
        }
        let rest = end.map_or("", |at| &named[at + 1..]);
        Some(Self { name: named[..length].to_ascii_lowercase(), is_end, is_empty: before == '/', rest })
    }
}

/// What follows the end of an element that is not made of tags inside.
fn end_of<'a>(text: &'a str, name: &str) -> &'a str {
    let ends = |at: usize| text.get(at + 2..at + 2 + name.len()).is_some_and(|word| word.eq_ignore_ascii_case(name));
    text.match_indices("</").find(|(at, _)| ends(*at)).map_or("", |(at, _)| &text[at..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_read_as_its_words() {
        let page = "<!DOCTYPE html><html><head><title>No</title><style>p > a {color: red}</style></head><body>\r\n<!-- <p>no</p> -->\
            <p title=\"a > b\">Gr&uuml;&#223;e\n  aus <b>K&#xf6;ln</b> &amp;&nbsp;Bonn</p><script>if (a < b) alert('</p>')</SCRIPT ><ul><li>Regen<li>Sonne</ul>\
            1 < 2 &unknown; <svg><text>no</text></svg><svg/>end<br/>";
        assert_eq!(text(page).trim(), "Grüße aus Köln &\u{a0}Bonn\n\n\n- Regen\n- Sonne\n1 < 2 &unknown; end");
        // What never ends hides what follows it, and a page shows itself also when its head was never closed.
        assert_eq!(text("a<!-- b"), "a");
        assert_eq!(text("a<b c='"), "a");
        assert_eq!(text("<head>no<body>yes").trim(), "yes");
    }
}
