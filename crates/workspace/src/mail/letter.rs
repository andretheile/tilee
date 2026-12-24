//! What a mail holds: who wrote it to whom, what it says, and the files that came with it.
//!
//! How a mail is put together is a stranger's choice. It is read once from its beginning to its end, whatever it is
//! made of, and nothing of it is refused as a whole: what cannot be read is left out.

use std::borrow::Cow;

use base64::Engine as _;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use mail_parser::decoders::charsets::map::charset_decoder;
use mail_parser::parsers::MessageStream;
use mail_parser::{Addr, Address, ContentType, Header, HeaderName, HeaderValue, MessageParser};

use super::page;

/// How many files of one mail are looked at.
pub(super) const MOST_FILES: usize = 20;
/// How deep parts may stand in parts; what is deeper is taken as it is.
const DEEPEST: usize = 20;

const BASE64: GeneralPurpose =
    GeneralPurpose::new(&STANDARD, GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true).with_decode_padding_mode(DecodePaddingMode::RequireNone));

/// The lines above a mail, or above a part of one.
#[derive(Clone)]
pub(super) struct Head<'a> {
    raw: &'a [u8],
    fields: Vec<Header<'a>>,
}

impl<'a> Head<'a> {
    /// The head that a text begins with, and what stands below it.
    pub fn split(raw: &'a [u8]) -> (Self, &'a [u8]) {
        let (mut stream, mut fields) = (MessageStream::new(raw), Vec::new());
        stream.parse_headers(&MessageParser::new(), &mut fields);
        let below = raw.get(stream.offset()..).unwrap_or_default();
        (Self { raw, fields }, below)
    }

    pub fn from(&self) -> String {
        self.people(&HeaderName::From)
    }

    pub fn to(&self) -> String {
        self.people(&HeaderName::To)
    }

    pub fn cc(&self) -> String {
        self.people(&HeaderName::Cc)
    }

    pub fn subject(&self) -> String {
        self.text(&HeaderName::Subject).unwrap_or_default().to_owned()
    }

    pub fn date(&self) -> String {
        let Some(field) = self.field(&HeaderName::Date) else { return String::new() };
        match &field.value {
            HeaderValue::DateTime(date) if date.is_valid() => {
                let date = date.to_rfc822();
                // The day with two digits, as most write it.
                date.split_once(", ").map_or_else(|| date.clone(), |(weekday, rest)| format!("{weekday}, {rest:0>26}"))
            }
            // Not one that a calendar has: as it was written.
            _ => String::from_utf8_lossy(self.raw.get(field.offset_start as usize..field.offset_end as usize).unwrap_or_default()).into_owned(),
        }
    }

    fn field(&self, name: &HeaderName<'_>) -> Option<&Header<'a>> {
        self.fields.iter().find(|field| field.name == *name)
    }

    fn text(&self, name: &HeaderName<'_>) -> Option<&str> {
        self.field(name)?.value.as_text()
    }

    fn typed(&self, name: &HeaderName<'_>) -> Option<&ContentType<'a>> {
        self.field(name)?.value.as_content_type()
    }

    fn people(&self, name: &HeaderName<'_>) -> String {
        let all = |people: &[Addr<'_>]| people.iter().map(person).collect::<Vec<_>>().join(", ");
        match self.field(name).map(|field| &field.value) {
            Some(HeaderValue::Address(Address::List(people))) => all(people),
            Some(HeaderValue::Address(Address::Group(groups))) => {
                let group = |group: &mail_parser::Group<'_>| match &group.name {
                    Some(name) => format!("{name}: {};", all(&group.addresses)),
                    None => all(&group.addresses),
                };
                groups.iter().map(group).collect::<Vec<_>>().join(", ")
            }
            _ => String::new(),
        }
    }

    /// Its type, such as `text/plain`: what it is where it does not say.
    fn kind(&self) -> String {
        match self.typed(&HeaderName::ContentType) {
            Some(ContentType { c_type, c_subtype: Some(subtype), .. }) => format!("{c_type}/{subtype}").to_ascii_lowercase(),
            _ => "text/plain".to_owned(),
        }
    }

    fn attribute(&self, name: &str) -> Option<&str> {
        self.typed(&HeaderName::ContentType)?.attribute(name)
    }
}

fn person(person: &Addr<'_>) -> String {
    match (person.name.as_deref(), person.address.as_deref()) {
        (Some(name), Some(address)) if name.contains(|c| "()<>@,:;.\"[]\\".contains(c)) => format!("\"{}\" <{address}>", name.replace('\\', "\\\\").replace('"', "\\\"")),
        (Some(name), Some(address)) => format!("{name} <{address}>"),
        (name, address) => name.or(address).unwrap_or_default().to_owned(),
    }
}

/// A part of a mail that is not made of parts itself.
#[derive(Clone)]
pub(super) struct Part<'a> {
    head: Head<'a>,
    /// As it was sent.
    body: &'a [u8],
    /// Whether its end is there: a mail can break off, and it is read only so far.
    pub is_whole: bool,
}

impl Part<'_> {
    /// The name of the file; empty for one without a name.
    pub fn name(&self) -> &str {
        let given = self.head.typed(&HeaderName::ContentDisposition).and_then(|placed| placed.attribute("filename"));
        given.or_else(|| self.head.attribute("name")).unwrap_or_default()
    }

    pub fn kind(&self) -> String {
        self.head.kind()
    }

    /// Its bytes as they were before it was sent; None when they did not arrive as they were sent.
    pub fn content(&self) -> Option<Cow<'_, [u8]>> {
        let (content, is_sound) = self.decoded();
        is_sound.then_some(content)
    }

    /// How many bytes it is, as far as can be told.
    pub fn size(&self) -> usize {
        self.decoded().0.len()
    }

    /// As much as can be made out of it, and whether that is without a doubt what was sent.
    fn decoded(&self) -> (Cow<'_, [u8]>, bool) {
        let encoding = self.head.text(&HeaderName::ContentTransferEncoding).unwrap_or("7bit").trim().to_ascii_lowercase();
        match encoding.as_str() {
            "base64" => {
                let (bytes, is_sound) = from_base64(self.body);
                (bytes.into(), is_sound)
            }
            "quoted-printable" => (from_quoted_printable(self.body).into(), true),
            other => (self.body.into(), matches!(other, "7bit" | "8bit" | "binary")),
        }
    }

    /// Its words, in its own character set or, where that is not known, in UTF-8.
    fn text(&self) -> String {
        let (bytes, _) = self.decoded();
        let text = match self.head.attribute("charset").and_then(|name| charset_decoder(name.as_bytes())) {
            Some(decode) => decode(&bytes),
            None => String::from_utf8_lossy(&bytes).into_owned(),
        };
        if self.kind() == "text/html" { page::text(&text) } else { text }
    }
}

/// A mail as a person reads it.
pub(super) struct Letter<'a> {
    pub head: Head<'a>,
    /// The part that has its words.
    words: Option<Part<'a>>,
    /// The parts that are files, the first [`MOST_FILES`], in the order they stand in it. They are known by their
    /// number here. A mail in the mail is one file.
    pub files: Vec<Part<'a>>,
}

impl<'a> Letter<'a> {
    /// Reads a mail; `is_all` says that these bytes are all of it.
    pub fn read(raw: &'a [u8], is_all: bool) -> Self {
        let (head, body) = Head::split(raw);
        let mut sorted = Sorted::default();
        sorted.take(Place { is_whole: is_all, depth: 0, is_beside_a_page: false }, head.clone(), body);
        Self { head, words: sorted.words.map(|(_, part)| part), files: sorted.files }
    }

    pub fn text(&self) -> String {
        self.words.as_ref().map(Part::text).unwrap_or_default()
    }
}

/// Where in a mail a part stands.
#[derive(Clone, Copy)]
struct Place {
    is_whole: bool,
    depth: usize,
    is_beside_a_page: bool,
}

/// The parts of a mail, sorted into its words and its files.
#[derive(Default)]
struct Sorted<'a> {
    /// The best of the texts so far, and how good it is: the smaller the better.
    words: Option<((bool, bool), Part<'a>)>,
    /// Whether a plain text and a page without a name were there. They are the mail's own words, each further one is
    /// a file: no other part of it is shown.
    has_said: [bool; 2],
    files: Vec<Part<'a>>,
}

impl<'a> Sorted<'a> {
    fn take(&mut self, place: Place, head: Head<'a>, body: &'a [u8]) {
        let kind = head.kind();
        if let Some(parts) = kind.strip_prefix("multipart/").filter(|_| place.depth < DEEPEST).and_then(|_| Parts::of(body, head.attribute("boundary")?)) {
            for (part, is_ended) in parts {
                let (head, body) = Head::split(part);
                let is_whole = is_ended || (place.depth > 0 && place.is_whole);
                self.take(Place { is_whole, depth: place.depth + 1, is_beside_a_page: kind == "multipart/related" }, head, body);
            }
            return;
        }
        let has = |name: &HeaderName<'_>| head.field(name).is_some();
        let is_attached = head.typed(&HeaderName::ContentDisposition).is_some_and(ContentType::is_attachment);
        // A page shows it by itself.
        let is_shown = place.is_beside_a_page && !is_attached && kind.starts_with("image/") && has(&HeaderName::ContentId);
        let part = Part { head, body, is_whole: place.is_whole };
        let mut is_file = !is_shown;
        if !is_attached && let Some(is_page) = ["text/plain", "text/html"].iter().position(|text| *text == kind) {
            let is_named = !part.name().is_empty();
            let rank = (is_named, is_page == 1);
            if self.words.as_ref().is_none_or(|(best, _)| rank < *best) {
                self.words = Some((rank, part.clone()));
            }
            if !is_named {
                is_file = std::mem::replace(&mut self.has_said[is_page], true);
            }
        }
        if is_file && self.files.len() < MOST_FILES {
            self.files.push(part);
        }
    }
}

/// The parts between the lines that a boundary makes, each with whether such a line ends it.
struct Parts<'a> {
    rest: Option<&'a [u8]>,
    mark: Vec<u8>,
}

impl<'a> Parts<'a> {
    /// None when there is no such line.
    fn of(body: &'a [u8], boundary: &str) -> Option<Self> {
        let mark = [b"--", boundary.trim_end().as_bytes()].concat();
        let (_, rest) = until(body, &mark);
        rest.map(|rest| Self { rest, mark })
    }
}

impl<'a> Iterator for Parts<'a> {
    type Item = (&'a [u8], bool);

    fn next(&mut self) -> Option<Self::Item> {
        let (part, rest) = until(self.rest?, &self.mark);
        self.rest = rest.flatten();
        // What follows the last line of all is no part.
        Some((part, rest.is_some()))
    }
}

/// What stands before the first line that is `mark`; then what follows that line, unless it is the last of them,
/// which ends in two more dashes.
fn until<'a>(text: &'a [u8], mark: &[u8]) -> (&'a [u8], Option<Option<&'a [u8]>>) {
    let mut at = 0;
    for line in text.split_inclusive(|&b| b == b'\n') {
        let (from, to) = (at, at + line.len());
        at = to;
        let is_last = match line.strip_prefix(mark).map(<[u8]>::trim_ascii_end) {
            Some(b"") => false,
            Some(b"--") => true,
            _ => continue,
        };
        // The end of the line before belongs to the mark.
        let before = text[..from].strip_suffix(b"\n").map_or(&text[..from], |before| before.strip_suffix(b"\r").unwrap_or(before));
        return (before, Some((!is_last).then_some(&text[to..])));
    }
    (text, None)
}

/// What is there of a text in base64, and whether it is all there.
fn from_base64(text: &[u8]) -> (Vec<u8>, bool) {
    let mut letters: Vec<u8> = text.iter().copied().filter(|b| !b.is_ascii_whitespace()).collect();
    let end = letters.iter().rposition(|&b| b != b'=').map_or(0, |last| last + 1);
    letters.truncate(end);
    let of_it = |b: &u8| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/');
    // One letter alone is not a byte.
    let is_sound = letters.iter().all(of_it) && letters.len() % 4 != 1;
    if !is_sound {
        letters.retain(of_it);
        letters.truncate(letters.len() - usize::from(letters.len() % 4 == 1));
    }
    (BASE64.decode(letters).unwrap_or_default(), is_sound)
}

/// A text in quoted-printable; what is not such a sign stands for itself.
fn from_quoted_printable(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.iter().position(|&b| b == b'=') {
        out.extend(&rest[..at]);
        rest = &rest[at + 1..];
        let digit = |b: Option<&u8>| b.and_then(|&b| char::from(b).to_digit(16)).and_then(|digit| u8::try_from(digit).ok());
        if let (Some(high), Some(low)) = (digit(rest.first()), digit(rest.get(1))) {
            out.push(high * 16 + low);
            rest = &rest[2..];
            continue;
        }
        // At the end of a line it says that the line goes on.
        let blanks = rest.iter().take_while(|b| matches!(b, b' ' | b'\t' | b'\r')).count();
        match rest.get(blanks) {
            Some(b'\n') => rest = &rest[blanks + 1..],
            None => rest = &[],
            Some(_) => out.push(b'='),
        }
    }
    out.extend(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mail(lines: &[&str]) -> Vec<u8> {
        lines.iter().flat_map(|line| [line.as_bytes(), b"\r\n"].concat()).collect()
    }

    /// The name, the type and the content of each file; None for a content that did not arrive as it was sent.
    fn files(raw: &[u8], is_all: bool) -> Vec<(String, String, bool, Option<String>)> {
        let letter = Letter::read(raw, is_all);
        letter.files.iter().map(|file| (file.name().to_owned(), file.kind(), file.is_whole, file.content().map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))).collect()
    }

    fn file(name: &str, kind: &str, content: &str) -> (String, String, bool, Option<String>) {
        (name.to_owned(), kind.to_owned(), true, Some(content.to_owned()))
    }

    #[test]
    fn the_head_is_read_in_whatever_letters_it_was_written() {
        let raw = mail(&[
            "From: =?ISO-8859-1?Q?J=F6rg_M=FCller?= <joerg@example.org>",
            "To: \"M=?x, Anna\" <anna@example.org>,\tbob@example.org",
            "Cc: Friends: carl@example.org, dora@example.org;",
            "Subject: =?UTF-8?B?w5xiZXIg?=",
            " =?UTF-8?B?ZGFzIFdldHRlcg==?= today",
            "Date: 1 Dec 2026 09:14:00 +0100 (CET)",
            "",
            "Hi",
        ]);
        let letter = Letter::read(&raw, true);
        assert_eq!(letter.head.from(), "Jörg Müller <joerg@example.org>");
        assert_eq!(letter.head.to(), "\"M=?x, Anna\" <anna@example.org>, bob@example.org");
        assert_eq!(letter.head.cc(), "Friends: carl@example.org, dora@example.org;");
        assert_eq!(letter.head.subject(), "Über das Wetter today");
        assert_eq!(letter.head.date(), "Tue, 01 Dec 2026 09:14:00 +0100");
        assert_eq!(letter.text(), "Hi\r\n");
        assert_eq!(Letter::read(b"Date: soon\n\n", true).head.date().trim(), "soon");
        assert_eq!(Letter::read(b"", true).head.from(), "");
    }

    #[test]
    fn words_and_files_are_told_apart_where_programs_put_them() {
        let raw = mail(&[
            "MIME-Version: 1.0",
            "Content-Type: multipart/alternative; boundary=\"a\"",
            "",
            "A mail in parts.",
            "--a",
            "Content-Type: text/plain; charset=windows-1252",
            "Content-Transfer-Encoding: quoted-printable",
            "",
            "Gr=FC=DFe=20=",
            "aus K=F6ln 1=2",
            "--a",
            "Content-Type: multipart/mixed; boundary=b",
            "",
            "--b",
            "Content-Type: multipart/related; boundary=\"c d\"",
            "",
            "--c d",
            "Content-Type: text/html",
            "",
            "<p>Hi<img src=cid:logo></p>",
            // The page shows the first of the pictures, and not the second.
            "--c d",
            "Content-Type: image/png; name=logo.png",
            "Content-ID: <logo>",
            "",
            "x",
            "--c d",
            "Content-Type: image/png; name=photo.png",
            "",
            "y",
            "--c d--",
            "no part",
            "--b ",
            "Content-Type: application/pdf; name=no.pdf",
            "Content-Disposition: inline; filename*=utf-8''Pl%C3%A4ne.pdf",
            "Content-Transfer-Encoding: base64",
            "",
            "JVBE",
            " Rg==",
            "--b",
            "Content-Type: message/rfc822",
            "",
            "Subject: inner",
            "",
            "a mail in a mail",
            "--b",
            "Content-Type: text/html",
            "",
            "<p>Ann</p>",
            "--b",
            "Content-Type: text/plain",
            "Content-Disposition: attachment; filename=\"=?utf-8?Q?=C3=BC.txt?=\"",
            "",
            "",
            "text",
            "--b--",
            "--a--",
            "",
        ]);
        let letter = Letter::read(&raw, true);
        assert_eq!(letter.text(), "Grüße aus Köln 1=2");
        assert_eq!(
            files(&raw, true),
            [
                file("photo.png", "image/png", "y"),
                file("Pläne.pdf", "application/pdf", "%PDF"),
                file("", "message/rfc822", "Subject: inner\r\n\r\na mail in a mail"),
                file("", "text/html", "<p>Ann</p>"),
                file("ü.txt", "text/plain", "\r\ntext"),
            ]
        );
        // A page alone is read as its words, and a file alone is the whole mail.
        assert_eq!(Letter::read(b"Content-Type: text/html\n\n<p>Hi</p>", true).text().trim(), "Hi");
        assert_eq!(files(b"Content-Type: application/pdf; name=scan.pdf\n\n%PDF", true), [file("scan.pdf", "application/pdf", "%PDF")]);
    }

    #[test]
    fn a_file_is_whole_when_the_mail_goes_on_after_it() {
        let whole = mail(&["Content-Type: multipart/mixed; boundary=a", "", "--a", "Content-Type: a/b", "", "one", "--a", "Content-Type: a/b", "", "two", "--a--"]);
        let is_whole = |raw: &[u8], is_all: bool| files(raw, is_all).iter().map(|file| file.2).collect::<Vec<_>>();
        assert_eq!(is_whole(&whole, true), [true, true]);
        // All that is needed was fetched of a mail that is longer.
        assert_eq!(is_whole(&whole, false), [true, true]);
        assert_eq!(is_whole(&whole[..whole.len() - 7], true), [true, false]);
        // A part in a part that has no end of its own ends with the one around it.
        let within =
            mail(&["Content-Type: multipart/mixed; boundary=a", "", "--a", "Content-Type: multipart/mixed; boundary=b", "", "--b", "Content-Type: a/b", "", "one", "--a--"]);
        assert_eq!(is_whole(&within, true), [true]);
        assert_eq!(is_whole(b"Content-Type: a/b\n\none", false), [false]);
    }

    #[test]
    fn what_did_not_arrive_as_it_was_sent_is_not_guessed_at() {
        let content = |encoding: &str, body: &str| files(format!("Content-Type: a/b\nContent-Transfer-Encoding: {encoding}\n\n{body}").as_bytes(), true).remove(0).3;
        assert_eq!(content("BASE64", "YWI\n").as_deref(), Some("ab"));
        assert_eq!(content("base64", "YWI=\r\n").as_deref(), Some("ab"));
        for broken in ["YWJj!YWJj", "YWJjY", "YWI=YWJj"] {
            assert_eq!(content("base64", broken), None, "{broken}");
        }
        assert_eq!(content("8bit", "ab").as_deref(), Some("ab"));
        assert_eq!(content("x-uuencode", "ab"), None);
        assert_eq!(content("quoted-printable", "a=3Db=\r\nc= \nd=").as_deref(), Some("a=bcd"));
        // Its words are shown as far as they came.
        assert_eq!(Letter::read(b"Content-Transfer-Encoding: base64\n\nw7xhYmNk!w", false).text(), "üabcd");
    }

    #[test]
    fn parts_without_end_are_read_to_a_depth_and_a_number() {
        let deep: String = (0..5000).map(|n| format!("Content-Type: multipart/mixed; boundary=b{n}\n\n--b{n}\n")).collect();
        assert_eq!(Letter::read(deep.as_bytes(), true).files.len(), 1);
        let many = format!("Content-Type: multipart/mixed; boundary=b\n\n{}", "--b\n\n".repeat(200_000));
        assert_eq!(Letter::read(many.as_bytes(), true).files.len(), MOST_FILES);
    }
}
