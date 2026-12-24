//! The Markdown of what an agent writes (an answer, a routine's result, what it tells its person), read into the
//! plain text that a mail or a message shows, and for Telegram into the parts of that text to format.
//!
//! Telegram gets a text and its entities and never a parse mode, so no text can break a message or be read as
//! something it did not mean: what Telegram formats is only what was found here.
//!
//! This reads what the board's chat reads, as far as a message can show it: a heading is a bold line, a list's item a
//! line with "• " (or its number, as written), then **bold**, *italic* and _italic_, `code`, fenced code with its
//! language, ~~struck~~, "> quote" and [text](address). A link is one only for an address of http or https; tables,
//! rules, images and everything else stay as they are written.
//!
//! Nothing of a text is lost. Only the marks of what was read are taken out, and a mark that is not closed (a text cut
//! at a channel's limit, or one that was never Markdown) stays. No mark reaches over the end of a line. The text never
//! grows, but for a link's address in a mail, so what is within Telegram's limit stays within it.

use std::collections::HashMap;
use std::ops::Range;

use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use serde::Serialize;
use url::Url;

use crate::text::{is_space, trim, units};

/// A text as Telegram's `sendMessage` takes it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Formatted {
    pub text: String,
    /// In the order in which they begin, the outer before the inner.
    pub entities: Vec<Entity>,
}

/// A part of the text and how it is formatted. It is never empty, and two of them overlap only if one is in the other.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Entity {
    #[serde(flatten)]
    pub format: Format,
    /// Where it begins and how long it is, in UTF-16 units as Telegram counts.
    pub offset: usize,
    pub length: usize,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Format {
    Bold,
    Italic,
    Strikethrough,
    Code,
    Pre {
        #[serde(skip_serializing_if = "Option::is_none")]
        language: Option<String>,
    },
    Blockquote,
    TextLink {
        url: String,
    },
}

/// The text a person reads, for a mail or one of the hub's own replies: a link has its address in brackets after it.
pub fn plain(source: &str) -> String {
    read(source, Out { links: Links::Written, ..Out::default() }).text
}

/// The text a person reads and what of it Telegram is to format. From the paragraph or line on that would have more
/// than the 100 entities Telegram takes, everything stays as it is written.
pub fn formatted(source: &str) -> Formatted {
    let Out { text, mut entities, .. } = read(source, Out::default());
    // Of two over the same text the outer was made last.
    entities.reverse();
    entities.sort_by_key(|entity| (entity.offset, usize::MAX - entity.length));
    Formatted { text, entities }
}

const MAX_ENTITIES: usize = 100;
/// The longest address a link is made of, in UTF-16 units.
const MAX_URL: usize = 2048;
/// How deep emphasis may be in emphasis; deeper marks stay as written.
const MAX_DEPTH: usize = 6;
/// How many runs of a mark an opening one looks at for the one that closes it, before it stays as written.
const MAX_TRIES: usize = 16;

fn read(source: &str, mut out: Out) -> Out {
    let source = source.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<Line> = source.split_inclusive('\n').map(Line::new).collect();
    let mut rest = &*lines;
    while !rest.is_empty() {
        let before = out.place();
        match block(rest, false, &mut out) {
            Ok(read) => rest = &rest[read..],
            Err(Full) => {
                out.back_to(&before);
                out.push_lines(rest);
                break;
            }
        }
    }
    out
}

/// What was read so far.
#[derive(Default)]
struct Out {
    text: String,
    /// The length of `text` in UTF-16 units.
    units: usize,
    entities: Vec<Entity>,
    links: Links,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Links {
    /// Entities, as everything that is formatted.
    #[default]
    Entities,
    /// Written after their text. Nothing is formatted.
    Written,
}

/// How far a text was at some time.
struct Place {
    text: usize,
    units: usize,
    entities: usize,
}

/// There are as many entities as there may be.
struct Full;

impl Out {
    fn place(&self) -> Place {
        Place { text: self.text.len(), units: self.units, entities: self.entities.len() }
    }

    fn back_to(&mut self, place: &Place) {
        self.text.truncate(place.text);
        self.units = place.units;
        self.entities.truncate(place.entities);
    }

    fn push(&mut self, text: &str) {
        self.text.push_str(text);
        self.units += units(text);
    }

    fn push_lines(&mut self, lines: &[Line]) {
        for line in lines {
            self.push(line.text);
            self.push(line.end);
        }
    }

    /// Formats all that came since `from`, unless that is nothing.
    fn format(&mut self, format: Format, from: &Place) -> Result<(), Full> {
        if self.links == Links::Written || self.units == from.units {
            return Ok(());
        }
        if self.entities.len() == MAX_ENTITIES {
            return Err(Full);
        }
        self.entities.push(Entity { format, offset: from.units, length: self.units - from.units });
        Ok(())
    }
}

// --- lines -------------------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Line<'a> {
    text: &'a str,
    /// A line feed, or nothing at the end of the last line.
    end: &'a str,
}

impl<'a> Line<'a> {
    fn new(line: &'a str) -> Self {
        let (text, end) = line.split_at(line.trim_end_matches('\n').len());
        Self { text, end }
    }

    /// The line without the up to three spaces that the mark of a block may have in front.
    fn block(self) -> Option<&'a str> {
        let text = self.text.trim_start_matches(' ');
        (self.text.len() - text.len() <= 3).then_some(text)
    }

    fn fence(self) -> Option<Fence<'a>> {
        let text = self.text.trim_start_matches(BLANK);
        let mark = text.chars().next().filter(|mark| matches!(mark, '`' | '~'))?;
        let after = text.trim_start_matches(mark);
        let length = text.len() - after.len();
        (length >= 3 && !after.contains('`')).then_some(Fence { mark, length, after: after.trim_matches(BLANK) })
    }

    fn quoted(self) -> Option<&'a str> {
        let inner = self.block()?.strip_prefix('>')?;
        Some(inner.strip_prefix(BLANK).unwrap_or(inner))
    }

    /// The text of a heading, without the marks that may close it too.
    fn heading(self) -> Option<&'a str> {
        let text = self.block()?;
        let after = text.trim_start_matches('#');
        if !(1..=6).contains(&(text.len() - after.len())) || !after.starts_with(BLANK) {
            return None;
        }
        let title = after.trim_matches(BLANK);
        let open = title.trim_end_matches('#');
        let title = if open.ends_with(BLANK) { open.trim_end_matches(BLANK) } else { title };
        (!trim(title).is_empty()).then_some(title)
    }

    fn is_rule(self) -> bool {
        let Some(text) = self.block() else { return false };
        text.starts_with(['-', '*', '_']) && {
            let mark = &text[..1];
            text.matches(mark).count() >= 3 && text.chars().all(|c| mark.starts_with(c) || BLANK.contains(&c))
        }
    }

    /// What is before the mark of a list's item, and what is after it.
    fn bullet(self) -> Option<(&'a str, &'a str)> {
        let text = self.text.trim_start_matches(BLANK);
        let item = text.strip_prefix(['-', '*', '+'])?;
        item.starts_with(BLANK).then(|| (&self.text[..self.text.len() - text.len()], item))
    }
}

const BLANK: [char; 2] = [' ', '\t'];

/// The line that begins or ends fenced code.
struct Fence<'a> {
    mark: char,
    length: usize,
    /// What is on the line after its marks: nothing if it ends the code.
    after: &'a str,
}

impl Fence<'_> {
    fn is_closed_by(&self, other: &Fence) -> bool {
        other.after.is_empty() && other.mark == self.mark && other.length >= self.length
    }

    /// The language of the code, unless Telegram would not take its name.
    fn language(&self) -> Option<String> {
        let name = self.after.split(is_space).next()?;
        let is_part = |b: u8| b.is_ascii_alphanumeric() || b"_+#.-".contains(&b);
        ((1..=32).contains(&name.len()) && name.bytes().all(is_part)).then(|| name.to_owned())
    }
}

/// Reads the first of the lines and those that belong to it, with the end of the last one, and says how many it were.
fn block(lines: &[Line], in_quote: bool, out: &mut Out) -> Result<usize, Full> {
    let line = lines[0];
    let from = out.place();

    if let Some(fence) = line.fence() {
        let Some(length) = lines[1..].iter().position(|line| line.fence().is_some_and(|end| fence.is_closed_by(&end))) else {
            // The text was cut, or this never was a fence.
            out.push_lines(lines);
            return Ok(lines.len());
        };
        let (code, end) = (&lines[1..=length], length + 1);
        if code.iter().all(|line| trim(line.text).is_empty()) {
            out.push_lines(&lines[..=end]);
        } else {
            out.push_lines(&code[..length - 1]);
            out.push(code[length - 1].text);
            out.format(Format::Pre { language: fence.language() }, &from)?;
            out.push(lines[end].end);
        }
        return Ok(end + 1);
    }

    // Telegram has no quote in a quote.
    if !in_quote && line.quoted().is_some() {
        let quote: Vec<Line> = lines.iter().map_while(|line| Some(Line { text: line.quoted()?, end: line.end })).collect();
        // The end of its last line is no part of the quote.
        let end = quote[quote.len() - 1].end;
        let mut inner = quote.clone();
        inner[quote.len() - 1].end = "";
        let mut rest = &*inner;
        while !rest.is_empty() {
            rest = &rest[block(rest, true, out)?..];
        }
        if trim(&out.text[from.text..]).is_empty() {
            out.back_to(&from);
            out.push_lines(&lines[..quote.len()]);
        } else {
            out.format(Format::Blockquote, &from)?;
            out.push(end);
        }
        return Ok(quote.len());
    }

    if let Some(title) = line.heading() {
        Inline::read(title, out)?;
        out.format(Format::Bold, &from)?;
    } else if line.is_rule() {
        out.push(line.text);
    } else if let Some((indent, item)) = line.bullet() {
        out.push(indent);
        out.push("•");
        Inline::read(item, out)?;
    } else {
        Inline::read(line.text, out)?;
    }
    out.push(line.end);
    Ok(1)
}

// --- in a line ---------------------------------------------------------------------------------

/// The marks that come in runs: a run is closed by one of the same mark and length.
const RUNS: [u8; 4] = [b'`', b'*', b'_', b'~'];

/// One line, and where in it the marks are that may close something.
struct Inline<'a> {
    text: &'a str,
    /// The places of the runs of each of `RUNS`, in order.
    runs: [Vec<Range<usize>>; RUNS.len()],
    /// Where the bracket is that closes the one at a place.
    brackets: HashMap<usize, usize>,
}

impl<'a> Inline<'a> {
    fn read(text: &'a str, out: &mut Out) -> Result<(), Full> {
        let mut line = Self { text, runs: Default::default(), brackets: HashMap::new() };
        line.find_marks();
        line.write(0..text.len(), Within { depth: 0, link: false }, out)
    }

    fn find_marks(&mut self) {
        let bytes = self.text.as_bytes();
        let mut open = Vec::new();
        let mut at = 0;
        while at < bytes.len() {
            let next = match bytes[at] {
                b'\\' if self.escaped(at).is_some() => at + 2,
                b'[' => {
                    open.push(at);
                    at + 1
                }
                b']' => {
                    if let Some(open) = open.pop() {
                        self.brackets.insert(open, at);
                    }
                    at + 1
                }
                mark => match RUNS.iter().position(|run| *run == mark) {
                    Some(kind) => {
                        let run = self.run(at);
                        let end = run.end;
                        self.runs[kind].push(run);
                        end
                    }
                    None => at + 1,
                },
            };
            at = next;
        }
    }

    /// The mark from which the backslash at a place takes its meaning.
    fn escaped(&self, at: usize) -> Option<&'a str> {
        self.text.get(at + 1..at + 2).filter(|mark| "*_`~[]#>".contains(mark))
    }

    /// The run of a mark that begins at a place.
    fn run(&self, at: usize) -> Range<usize> {
        let bytes = &self.text.as_bytes()[at..];
        at..at + bytes.iter().take_while(|byte| **byte == bytes[0]).count()
    }

    /// The run that closes `opening`, before `end`.
    fn closing(&self, opening: &Range<usize>, end: usize) -> Option<Range<usize>> {
        let mark = self.text.as_bytes()[opening.start];
        let runs = &self.runs[RUNS.iter().position(|run| *run == mark)?];
        let next = runs.partition_point(|run| run.start < opening.end);
        let closes = |run: &&Range<usize>| {
            run.len() == opening.len() && (mark == b'`' || !self.before(run.start).is_none_or(is_space) && !(mark == b'_' && self.after(run.end).is_some_and(is_word)))
        };
        runs[next..].iter().take(MAX_TRIES).take_while(|run| run.start < end).find(closes).cloned()
    }

    fn before(&self, at: usize) -> Option<char> {
        self.text[..at].chars().next_back()
    }

    fn after(&self, at: usize) -> Option<char> {
        self.text[at..].chars().next()
    }

    /// Writes a part of the line without the marks that are read in it.
    fn write(&self, part: Range<usize>, within: Within, out: &mut Out) -> Result<(), Full> {
        let Range { start: mut at, end } = part;
        while at < end {
            let next = self.text[at..end].find(['\\', '`', '*', '_', '~', '!', '[']).map_or(end, |next| at + next);
            out.push(&self.text[at..next]);
            if next == end {
                break;
            }
            at = match self.text.as_bytes()[next] {
                b'\\' => match self.escaped(next).filter(|_| next + 1 < end) {
                    Some(mark) => {
                        out.push(mark);
                        next + 2
                    }
                    None => self.write_as_is(next..next + 1, out),
                },
                b'!' => self.write_image(next, end, out),
                b'[' => self.write_link(next, end, within, out)?,
                b'`' => self.write_code(next, end, within, out)?,
                _ => self.write_emphasis(next, end, within, out)?,
            };
        }
        Ok(())
    }

    // Each of these writes what begins at `at` and says where it ends.

    fn write_as_is(&self, part: Range<usize>, out: &mut Out) -> usize {
        out.push(&self.text[part.clone()]);
        part.end
    }

    /// An image is not shown: it stays as written, and nothing in it is read.
    fn write_image(&self, at: usize, end: usize, out: &mut Out) -> usize {
        let image = self.brackets.get(&(at + 1)).and_then(|close| self.address(close + 1, end));
        self.write_as_is(at..image.map_or(at + 1, |(_, end)| end), out)
    }

    fn write_link(&self, at: usize, end: usize, within: Within, out: &mut Out) -> Result<usize, Full> {
        let link = self.brackets.get(&at).filter(|close| **close > at + 1).and_then(|close| Some((*close, self.address(close + 1, end)?)));
        let Some((close, (url, after))) = link else {
            return Ok(self.write_as_is(at..at + 1, out));
        };
        if within.link || within.depth == MAX_DEPTH || !is_link(url) {
            return Ok(self.write_as_is(at..after, out));
        }
        let from = out.place();
        self.write(at + 1..close, Within { depth: within.depth + 1, link: true }, out)?;
        match out.links {
            Links::Entities => out.format(Format::TextLink { url: url.to_owned() }, &from)?,
            Links::Written if out.text[from.text..] == *url => {}
            Links::Written => {
                out.push(" (");
                out.push(url);
                out.push(")");
            }
        }
        Ok(after)
    }

    /// Code is taken as it is. There is none in a link, where Telegram takes none.
    fn write_code(&self, at: usize, end: usize, within: Within, out: &mut Out) -> Result<usize, Full> {
        let opening = self.run(at);
        let code = self.closing(&opening, end).filter(|closing| !within.link && !trim(&self.text[opening.end..closing.start]).is_empty());
        let Some(closing) = code else {
            return Ok(self.write_as_is(opening, out));
        };
        let from = out.place();
        out.push(&self.text[opening.end..closing.start]);
        out.format(Format::Code, &from)?;
        Ok(closing.end)
    }

    fn write_emphasis(&self, at: usize, end: usize, within: Within, out: &mut Out) -> Result<usize, Full> {
        let opening = self.run(at);
        let mark = self.text.as_bytes()[at];
        let has_meaning = if mark == b'~' { opening.len() == 2 } else { opening.len() <= 3 };
        // An underscore in a word is a part of it.
        let opens = !self.after(opening.end).is_none_or(is_space) && !(mark == b'_' && self.before(at).is_some_and(is_word));
        let closing = if has_meaning && opens && within.depth < MAX_DEPTH { self.closing(&opening, end) } else { None };
        let Some(closing) = closing else {
            return Ok(self.write_as_is(opening, out));
        };
        let from = out.place();
        self.write(opening.end..closing.start, Within { depth: within.depth + 1, ..within }, out)?;
        if mark == b'~' {
            out.format(Format::Strikethrough, &from)?;
        } else {
            if opening.len() >= 2 {
                out.format(Format::Bold, &from)?;
            }
            if opening.len() != 2 {
                out.format(Format::Italic, &from)?;
            }
        }
        Ok(closing.end)
    }

    /// The address in the brackets that open at a place, and where they end.
    fn address(&self, at: usize, end: usize) -> Option<(&'a str, usize)> {
        let inside = self.text.get(at..end)?.strip_prefix('(')?;
        let (mut depth, mut length) = (0, 0);
        for (i, c) in inside.char_indices() {
            match c {
                '(' => depth += 1,
                ')' if depth == 0 => return Some((&inside[..i], at + i + 2)),
                ')' => depth -= 1,
                c if is_space(c) => return None,
                _ => {}
            }
            length += c.len_utf16();
            if length > MAX_URL {
                return None;
            }
        }
        None
    }
}

/// What a part of a line is in.
#[derive(Clone, Copy)]
struct Within {
    /// How many marks are around it.
    depth: usize,
    link: bool,
}

/// Whether an address may be a link: of http or https, with no login in it and nothing that is no part of an address.
fn is_link(address: &str) -> bool {
    let is_part = |c: char| c > ' ' && c != '\x7f';
    let is_ours = |url: Url| matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none();
    let has_slashes = address.split_once("://").is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"));
    has_slashes && address.chars().all(is_part) && Url::parse(address).is_ok_and(is_ours)
}

fn is_word(c: char) -> bool {
    let category = CodePointMapData::<GeneralCategory>::new().get(c);
    GeneralCategoryGroup::Letter.union(GeneralCategoryGroup::Number).contains(category)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    /// What of a text is formatted, with its kind: easier to read than offsets.
    fn covered(source: &str) -> Value {
        let Formatted { text, entities } = formatted(source);
        let units: Vec<u16> = text.encode_utf16().collect();
        let part = |entity: &Entity| String::from_utf16(&units[entity.offset..entity.offset + entity.length]).expect("whole characters");
        let entities = entities.iter().map(|entity| {
            let written = serde_json::to_value(entity).unwrap();
            let mut covered = vec![written["type"].clone(), json!(part(entity))];
            covered.extend([written.get("url"), written.get("language")].into_iter().flatten().cloned());
            covered
        });
        json!(entities.collect::<Vec<_>>())
    }

    fn text(source: &str) -> String {
        formatted(source).text
    }

    fn assert_stays(source: &str) {
        assert_eq!(formatted(source), Formatted { text: source.to_owned(), entities: Vec::new() });
    }

    #[test]
    fn a_heading_is_a_bold_line() {
        assert_eq!(text("## Your day ##\nnext"), "Your day\nnext");
        assert_eq!(text("# C#\n# a # #\n# #"), "C#\na #\n#");
        assert_eq!(covered("# Title"), json!([["bold", "Title"]]));
        for none in ["#hashtag and C# code", "####### seven", "    # code", "#", "# "] {
            assert_stays(none);
        }
    }

    #[test]
    fn emphasis_and_code() {
        assert_eq!(text("a **b** c"), "a b c");
        assert_eq!(
            covered("**b** __u__ *i* _j_ ***bi*** ~~s~~ `c`"),
            json!([["bold", "b"], ["bold", "u"], ["italic", "i"], ["italic", "j"], ["italic", "bi"], ["bold", "bi"], ["strikethrough", "s"], ["code", "c"]])
        );
        assert_eq!(covered("`a **b** c`"), json!([["code", "a **b** c"]]));
        assert_eq!(text("``a ` b``"), "a ` b");
    }

    #[test]
    fn an_item_of_a_list_has_a_dot_or_its_number() {
        assert_eq!(text("- one\n* two\n+ three\n  - nested"), "• one\n• two\n• three\n  • nested");
        assert_stays("1. first\n2) second");
        assert_stays("* * *\n---\n_ _ _");
    }

    #[test]
    fn fenced_code_loses_its_fences() {
        assert_eq!(text("before\n```python\nx = 1\n\ny = **2**\n```\nafter"), "before\nx = 1\n\ny = **2**\nafter");
        assert_eq!(covered("```python\nx = 1\n```"), json!([["pre", "x = 1", "python"]]));
        assert_eq!(covered("~~~\nplain\n~~~"), json!([["pre", "plain"]]));
        assert_eq!(covered("```a<b>\nx\n```"), json!([["pre", "x"]]), "a language that Telegram would not take");
        assert_eq!(text("````\n```\n````"), "```");
        assert_stays("```\n \n```\n");
    }

    #[test]
    fn a_quote_loses_its_marks_and_has_none_in_it() {
        assert_eq!(text("> one\n> two\nafter"), "one\ntwo\nafter");
        assert_eq!(covered("> one\n> two\nafter"), json!([["blockquote", "one\ntwo"]]));
        assert_eq!(text("> > inner"), "> inner");
        assert_stays("> \n>\n");
    }

    #[test]
    fn a_link_is_one_of_http_or_https_with_no_login_and_not_too_long() {
        assert_eq!(covered("see [the plan](https://example.org/a_(b)?q=1)"), json!([["text_link", "the plan", "https://example.org/a_(b)?q=1"]]));
        assert_eq!(covered("[x](HTTP://EXAMPLE.ORG/%7e)"), json!([["text_link", "x", "HTTP://EXAMPLE.ORG/%7e"]]), "sent as it is written");
        for other in [
            "[mail](mailto:ann@example.org)",
            "[run](javascript:alert(1))",
            "[file](ftp://example.org/x)",
            "[here](/relative)",
            "[who](https://ann:pw@example.org/)",
            "[spaced](https://example.org/a b)",
            "[no host](https://)",
            "[](https://example.org)",
            "![a cat](https://example.org/cat_1_.png)",
        ] {
            assert_stays(other);
        }
        let link = |length: usize| format!("[x](https://example.org/{})", "a".repeat(length - 20));
        assert_eq!(text(&link(MAX_URL)), "x");
        assert_stays(&link(MAX_URL + 1));
    }

    #[test]
    fn a_backslash_takes_the_meaning_from_a_mark_alone() {
        assert_eq!(text("2 \\* 3 \\_x\\_"), "2 * 3 _x_");
        assert_eq!(text("\\# not a heading"), "# not a heading");
        assert_stays("C:\\Users\\ann and \\\\server\\share\\");
    }

    #[test]
    fn one_thing_is_in_another() {
        assert_eq!(covered("- the **train** at `17:42`"), json!([["bold", "train"], ["code", "17:42"]]));
        assert_eq!(covered("> run `make`\n> **now**"), json!([["blockquote", "run make\nnow"], ["code", "make"], ["bold", "now"]]));
        assert_eq!(covered("**see [this](https://example.org)**"), json!([["bold", "see this"], ["text_link", "this", "https://example.org"]]));
        assert_eq!(covered("[**big**](https://example.org)"), json!([["text_link", "big", "https://example.org"], ["bold", "big"]]));
        assert_eq!(text("[`x`](https://example.org)"), "`x`", "Telegram has no code in a link");
        assert_eq!(covered("## The *new* plan"), json!([["bold", "The new plan"], ["italic", "new"]]));
        assert_eq!(covered("> ```sh\n> ls\n> ```"), json!([["blockquote", "ls"], ["pre", "ls", "sh"]]));
    }

    #[test]
    fn what_is_no_markdown_stays_as_it_is() {
        for source in [
            "@some_name_here wrote to @other_one",
            "2 * 3 * 4 = 24",
            "snake_case_name and another_snake_case, größe_b_c",
            "a_b_c * d ~ e",
            "Price: $5 & 10% off <b>not html</b> &amp;",
            "C# and F# and 1 < 2 > 0",
            "  leading spaces and trailing  \n\n\n\nmany blank lines  ",
            "| a | b |\n|---|---|\n| 1 | 2 |",
            "file*.txt and *.md",
            "",
            "\n",
        ] {
            assert_stays(source);
            assert_eq!(plain(source), source);
        }
    }

    #[test]
    fn a_mark_that_is_not_closed_stays() {
        for source in ["cut **here", "a *b", "a `code", "a ~~b", "[link](https://example.org", "```js\nlet a = **1**;\n"] {
            assert_stays(source);
        }
        let cut = "**Done.** The list:\n\n- one\n- **two\n\n[…] The rest is on the board.";
        assert_eq!(text(cut), "Done. The list:\n\n• one\n• **two\n\n[…] The rest is on the board.");
        assert_eq!(text("**a**\n```\n**b**"), "a\n```\n**b**");
    }

    #[test]
    fn telegram_counts_in_units_of_utf_16_and_has_one_line_end() {
        let sent = json!({ "text": "😀😀 b😀ld and 👍🏽", "entities": [{ "type": "bold", "offset": 5, "length": 5 }, { "type": "italic", "offset": 15, "length": 4 }] });
        assert_eq!(serde_json::to_value(formatted("😀😀 **b😀ld** and _👍🏽_")).unwrap(), sent);
        let lines = "# T\r\n\r\n**b**\r- i\r\n```\r\nc\r\n```\r\nend";
        assert_eq!(text(lines), "T\n\nb\n• i\nc\nend");
        assert_eq!(covered(lines), json!([["bold", "T"], ["bold", "b"], ["pre", "c"]]));
    }

    #[test]
    fn past_100_entities_all_stays_as_it_is() {
        let bold: Vec<String> = (0..150).map(|i| format!("**{i}**")).collect();
        let read = formatted(&bold.join("\n"));
        let numbers: Vec<String> = (0..100).map(|i| i.to_string()).collect();
        assert_eq!((read.text, read.entities.len()), ([&numbers[..], &bold[100..]].concat().join("\n"), 100));
        assert_stays(&bold.join(" "));
        assert_eq!(plain(&bold.join(" ")).matches('*').count(), 0, "a mail has no such limit");
    }

    #[test]
    fn a_long_text_of_marks_is_read_as_fast_as_another() {
        for marks in ["*", "_*", "**a", "**a ", "`", "[[", "~~", "> ", "#", "[a](", "\\"] {
            let source = marks.repeat(50_000 / marks.len());
            let began = std::time::Instant::now();
            assert!(units(&text(&source)) <= units(&source));
            assert!(began.elapsed().as_secs() < 5, "{marks}: {:?}", began.elapsed());
        }
    }

    #[test]
    fn a_mail_has_a_links_address_after_its_text() {
        assert_eq!(
            plain("## Today\r\n\n- **Bring** the [report](https://example.org/r).\n- see <https://example.org>\n\n> quoted"),
            "Today\n\n• Bring the report (https://example.org/r).\n• see <https://example.org>\n\nquoted"
        );
        assert_eq!(plain("[https://example.org](https://example.org)"), "https://example.org");
    }
}
