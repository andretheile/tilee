//! The tags of a page, as a browser reads them.

use std::collections::HashMap;

use tilee_rules::text;

/// A start tag with its attributes.
pub(super) struct Tag<'a> {
    pub name: String,
    /// By their names in lower case, the first of each name.
    attributes: HashMap<String, &'a str>,
}

impl<'a> Tag<'a> {
    /// The tag that a text begins with, and how long it is; none where no tag begins, or where one does not end.
    /// Its name goes to a space, a `/` or the `>`, an attribute's name to one of these or a `=`, and a value to
    /// its closing quote or, without quotes, to a space or the `>`. So a `<` in a tag is part of what it stands
    /// in: `<img src=https://example.org/a<b>` has a `src`.
    pub fn read(html: &'a str) -> Option<(Self, usize)> {
        let mut rest = html.strip_prefix('<').filter(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic()))?;
        let name = up_to(&mut rest, 0, ends_name).to_ascii_lowercase();
        let mut attributes = HashMap::new();
        loop {
            rest = rest.trim_start_matches(|c| is_space(c) || c == '/');
            if let Some(after) = rest.strip_prefix('>') {
                return Some((Self { name, attributes }, html.len() - after.len()));
            }
            // A `=` at its very beginning belongs to the name.
            let first = rest.chars().next()?.len_utf8();
            let key = up_to(&mut rest, first, |c| ends_name(c) || c == '=').to_ascii_lowercase();
            let mut value = "";
            if let Some(after) = rest.trim_start_matches(is_space).strip_prefix('=') {
                rest = after.trim_start_matches(is_space);
                if let Some(quote) = rest.chars().next().filter(|c| matches!(c, '"' | '\'')) {
                    (value, rest) = rest[1..].split_once(quote)?;
                } else {
                    value = up_to(&mut rest, 0, |c| is_space(c) || c == '>');
                }
            }
            attributes.entry(key).or_insert(text::trim(value));
        }
    }

    pub fn attribute(&self, name: &str) -> Option<&'a str> {
        self.attributes.get(name).copied()
    }

    /// Whether the element goes on to an end tag.
    pub(crate) fn has_end(&self) -> bool {
        !matches!(self.name.as_str(), "area" | "base" | "br" | "col" | "embed" | "frame" | "hr" | "img" | "input" | "link" | "meta" | "param" | "source" | "track" | "wbr")
    }

    pub fn attributes(&self) -> impl Iterator<Item = (&str, &'a str)> {
        self.attributes.iter().map(|(name, value)| (name.as_str(), *value))
    }
}

/// Every start tag that is written in a page and where it is: also in a comment and in a script. A tag that does
/// not end is none, and neither is anything after it.
pub(super) fn tags(html: &str) -> impl Iterator<Item = (usize, Tag<'_>)> {
    let mut next = 0;
    std::iter::from_fn(move || {
        let at = next + html.as_bytes()[next..].windows(2).position(|pair| pair[0] == b'<' && pair[1].is_ascii_alphabetic())?;
        let (tag, length) = Tag::read(&html[at..])?;
        next = at + length;
        Some((at, tag))
    })
}

/// What marks up a page: a start tag, or the end tag of this name.
pub(super) enum Mark<'a> {
    Start(Tag<'a>),
    End(String),
}

/// Elements whose content is text up to their end tag, and the template, which nobody sees.
const HOLDS_TEXT: [&str; 5] = ["script", "style", "template", "textarea", "title"];

/// The tags that a browser makes the page's elements of, and where they are: none of a comment, and none in a
/// script or another element that holds text.
pub(super) fn marks(html: &str) -> impl Iterator<Item = (usize, Mark<'_>)> {
    let lower = html.to_ascii_lowercase();
    let mut next = 0;
    std::iter::from_fn(move || {
        loop {
            let at = next + html[next..].find('<')?;
            let rest = &html[at..];
            if rest.starts_with("<!--") {
                next = at + rest.find("-->")?;
            } else if let Some(mut name) = lower[at..].strip_prefix("</") {
                next = at + 2;
                return Some((at, Mark::End(up_to(&mut name, 0, ends_name).to_owned())));
            } else if rest[1..].starts_with(|c: char| c.is_ascii_alphabetic()) {
                let (tag, length) = Tag::read(rest)?;
                next = at + length;
                if HOLDS_TEXT.contains(&tag.name.as_str()) {
                    next += lower[next..].find(&format!("</{}", tag.name)).unwrap_or(html.len() - next);
                }
                return Some((at, Mark::Start(tag)));
            } else {
                next = at + 1;
            }
        }
    })
}

/// Takes the beginning of `rest`: `from` bytes, and what follows them up to a character that ends it.
fn up_to<'a>(rest: &mut &'a str, from: usize, ends: impl Fn(char) -> bool) -> &'a str {
    let at = rest[from..].find(ends).map_or(rest.len(), |at| from + at);
    let (before, after) = rest.split_at(at);
    *rest = after;
    before
}

fn ends_name(c: char) -> bool {
    is_space(c) || matches!(c, '/' | '>')
}

/// HTML's own spaces.
pub(super) fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_tag_as_a_browser_does() {
        for (html, name, attributes) in [
            ("<img src=https://x.example/p<b>", "img", vec![("src", "https://x.example/p<b")]),
            ("<IMG/SRC = 'a > b'alt=\" é \"/>", "img", vec![("alt", "é"), ("src", "a > b")]),
            ("<p =a=b c d= e id=1 id=2>", "p", vec![("=a", "b"), ("c", ""), ("d", "e"), ("id", "1")]),
            ("<a-b\n>", "a-b", vec![]),
        ] {
            let (tag, length) = Tag::read(&format!("{html}<rest>"))
                .map(|(tag, length)| ((tag.name.clone(), tag.attributes().map(|(name, value)| (name.to_owned(), value.to_owned())).collect::<Vec<_>>()), length))
                .unwrap();
            let mut read = tag.1;
            read.sort();
            assert_eq!((tag.0.as_str(), length), (name, html.len()));
            assert_eq!(read, attributes.into_iter().map(|(name, value)| (name.to_owned(), value.to_owned())).collect::<Vec<_>>());
        }
        for html in ["<", "< p>", "</p>", "<!-- -->", "<p", "<p a", "<p a=", "<p a='>", "text<p>"] {
            assert!(Tag::read(html).is_none(), "{html}");
        }
    }

    #[test]
    fn finds_every_tag_that_ends() {
        let names = |html| tags(html).map(|(at, tag)| (at, tag.name)).collect::<Vec<_>>();
        assert_eq!(names("<p>1 < 2</p><!-- <br/> --><b title='<i>'>"), [(0, "p".into()), (17, "br".into()), (26, "b".into())]);
        assert_eq!(names("<p>ok</p><b<img src=https://x.example/p.png"), [(0, "p".into())]);
    }
}
