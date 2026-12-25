//! What a file from a mail is, told by its own bytes: its name and the type that the mail gives it are the sender's words.
//!
//! Only the kinds are known here that a person means by "the file in the mail": spreadsheets, a table as text, a calendar,
//! a PDF, a picture. Everything else is none of them: an archive, a web page, a program, a document of another kind, a
//! workbook with macros or a password. Nothing is unpacked and nothing of the content is read: a mark at the start; for the
//! two kinds that share theirs with others the names of the parts inside; and for text, which has no mark, how its first
//! lines look, and there alone the name counts too.

use std::collections::HashSet;

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Xlsx,
    Xls,
    Ods,
    Csv,
    Ics,
    Pdf,
    Jpg,
    Png,
    Gif,
    Webp,
    Heic,
    Avif,
}

use Kind::{Avif, Csv, Gif, Heic, Ics, Jpg, Ods, Pdf, Png, Webp, Xls, Xlsx};

const ALL: [Kind; 12] = [Xlsx, Xls, Ods, Csv, Ics, Pdf, Jpg, Png, Gif, Webp, Heic, Avif];

/// How much of a text is looked at, and how many of its lines.
const TEXT: usize = 64 * 1024;
const LINES: usize = 50;
/// What separates the columns of a table.
const BETWEEN: [char; 3] = [';', ',', '\t'];
/// What a text that is a table may be called. Some programs call one `.xls`.
const TABLES: [&str; 5] = [".csv", ".tsv", ".tab", ".txt", ".xls"];

const ZIP: &[u8] = b"PK\x03\x04";
const ZIP_PART: &[u8] = b"PK\x01\x02";
const ZIP_END: &[u8] = b"PK\x05\x06";
const ZIP_END_LENGTH: usize = 22;
/// So many parts of a ZIP file are looked at; a workbook has a few dozen.
const PARTS: usize = 10_000;
const ODS: &[u8] = b"application/vnd.oasis.opendocument.spreadsheet";

const COMPOUND: &[u8] = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1";
/// The length of an entry in the folder of Microsoft's compound file, and that of its head.
const ENTRY: usize = 128;
const HEAD: usize = 512;

impl Kind {
    /// What a file is, if it is one of these. The name is the sender's.
    pub fn of(file: &[u8], name: &str) -> Option<Self> {
        let is_at = |at: usize, mark: &[u8]| file.get(at..).is_some_and(|rest| rest.starts_with(mark));
        match () {
            () if is_at(0, b"%PDF-") => Some(Pdf),
            () if is_at(0, b"\x89PNG\r\n\x1a\n") => Some(Png),
            () if is_at(0, b"\xff\xd8\xff") => Some(Jpg),
            () if is_at(0, b"GIF87a") || is_at(0, b"GIF89a") => Some(Gif),
            () if is_at(0, b"RIFF") && is_at(8, b"WEBP") => Some(Webp),
            () if is_at(4, b"ftyp") => match file.get(8..12)? {
                b"heic" | b"heix" | b"heim" | b"heis" | b"mif1" => Some(Heic),
                b"avif" => Some(Avif),
                _ => None,
            },
            () if is_at(0, ZIP) => of_zip(file),
            () if is_at(0, COMPOUND) => of_compound(file),
            () => of_text(file, name),
        }
    }

    /// The ends that the name of such a file may have. One with another end gets the first of them.
    const fn ends(self) -> &'static [&'static str] {
        match self {
            Xlsx => &["xlsx"],
            Xls => &["xls"],
            Ods => &["ods"],
            Csv => &["csv", "tsv"],
            Ics => &["ics"],
            Pdf => &["pdf"],
            Jpg => &["jpg", "jpeg"],
            Png => &["png"],
            Gif => &["gif"],
            Webp => &["webp"],
            Heic => &["heic", "heif"],
            Avif => &["avif"],
        }
    }

    /// The sender's name for a file, with the end of what the file is: that of another kind makes way for it, and any other
    /// end stays before it (`plan.exe.xlsx`).
    pub fn named(self, name: &str) -> String {
        let name = if name.trim().is_empty() { "attachment" } else { name.trim() };
        let (stem, end) = name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty()).unwrap_or((name, ""));
        let end = end.to_lowercase();
        if self.ends().contains(&&*end) {
            return name.to_owned();
        }
        let is_known = ["txt", "tab"].contains(&&*end) || ALL.iter().any(|kind| kind.ends().contains(&&*end));
        format!("{}.{}", if is_known { stem } else { name }, self.ends()[0])
    }
}

fn number<const N: usize>(file: &[u8], at: usize) -> Option<[u8; N]> {
    file.get(at..)?.first_chunk().copied()
}

fn small(file: &[u8], at: usize) -> Option<usize> {
    number(file, at).map(|bytes| usize::from(u16::from_le_bytes(bytes)))
}

fn of_zip(file: &[u8]) -> Option<Kind> {
    let parts = parts_of(file)?;
    if parts.contains(&b"[Content_Types].xml"[..]) && parts.contains(&b"xl/workbook.xml"[..]) {
        let has = |part: &[u8], word: &[u8]| part.windows(word.len()).any(|some| some.eq_ignore_ascii_case(word));
        return (!parts.iter().any(|part| has(part, b"vbaProject") || has(part, b"macrosheets"))).then_some(Xlsx);
    }
    // OpenDocument has its type in its first part, which is not packed: a head of 30 bytes, the part's name, what a ZIP
    // file may have there besides, the type.
    let after = file.get(38 + small(file, 28)?..)?.strip_prefix(ODS)?;
    (file.get(30..38)? == b"mimetype" && after.first() != Some(&b'-')).then_some(Ods)
}

/// The names of the parts of a ZIP file, from the list at its end.
fn parts_of(file: &[u8]) -> Option<HashSet<&[u8]>> {
    // A comment may follow the end.
    let last = file.len().checked_sub(ZIP_END_LENGTH)?;
    let first = last.saturating_sub(usize::from(u16::MAX));
    let end = (first..=last).rev().find(|&at| file[at..].starts_with(ZIP_END))?;
    let count = small(file, end + 10)?;
    let mut at = usize::try_from(u32::from_le_bytes(number(file, end + 16)?)).ok()?;
    let mut parts = HashSet::new();
    for _ in 0..count.min(PARTS) {
        let part = file.get(at..end).filter(|part| part.starts_with(ZIP_PART))?;
        let [name, more, comment] = [28, 30, 32].map(|at| small(part, at));
        let name = name?;
        parts.insert(part.get(46..46 + name)?);
        at += 46 + name + more? + comment?;
    }
    Some(parts)
}

/// Word's and PowerPoint's old files, mails, installers, and a workbook with a password come in the same container.
fn of_compound(file: &[u8]) -> Option<Kind> {
    let has = |name: &str| {
        let name: Vec<u8> = name.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
        // An entry has its name, how long that is, and whether it is a folder (1) or a stream (2).
        file.chunks_exact(ENTRY).skip(HEAD / ENTRY).any(|entry| entry.starts_with(&name) && small(entry, 64) == Some(name.len()) && matches!(entry[66], 1 | 2))
    };
    let is_another = || ["WordDocument", "PowerPoint Document", "EncryptedPackage", "__properties_version1.0"].into_iter().any(has);
    ((has("Workbook") || has("Book")) && !is_another()).then_some(Xls)
}

fn of_text(file: &[u8], name: &str) -> Option<Kind> {
    let start = &file[..file.len().min(TEXT)];
    let text = match start.strip_prefix(b"\xff\xfe") {
        Some(wide) => String::from_utf16_lossy(&wide.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect::<Vec<_>>()),
        None => String::from_utf8_lossy(start).into_owned(),
    };
    let text = text.trim_start_matches('\u{feff}').trim_start();
    if text.is_empty() || text.contains(|c: char| c.is_ascii_control() && !matches!(c, '\t' | '\n' | '\r' | '\u{c}')) {
        return None;
    }
    const CALENDAR: &str = "BEGIN:VCALENDAR";
    if text.get(..CALENDAR.len()).is_some_and(|begin| begin.eq_ignore_ascii_case(CALENDAR)) && text[CALENDAR.len()..].trim_start_matches('\r').starts_with('\n') {
        return Some(Ics);
    }
    // A web page, a drawing or other markup, a script, PostScript: never a table, whatever separates its words.
    let is_marked = ["<", "#!", "%!", "{", "["].into_iter().any(|mark| text.starts_with(mark));
    let name = name.to_ascii_lowercase();
    if is_marked || !TABLES.iter().any(|end| name.ends_with(end)) {
        return None;
    }
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<_> = text.split('\n').collect();
    // The last line of a longer file may be cut.
    if file.len() > TEXT {
        lines.pop();
    }
    let looked: Vec<_> = lines.into_iter().filter(|line| !line.trim().is_empty()).take(LINES).collect();
    let is_table = BETWEEN.into_iter().any(|between| looked.iter().filter(|line| line.contains(between)).count() * 2 >= looked.len());
    (is_table && !looked.is_empty()).then_some(Csv)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A ZIP file of parts that are not packed.
    fn zip(parts: &[(&str, &[u8])]) -> Vec<u8> {
        let (mut files, mut list) = (Vec::new(), Vec::new());
        for (name, content) in parts {
            let mut fields = [0; 26];
            fields[14..18].copy_from_slice(&u32::try_from(content.len()).unwrap().to_le_bytes());
            fields[22] = u8::try_from(name.len()).unwrap();
            let at = u32::try_from(files.len()).unwrap().to_le_bytes();
            files.extend([ZIP, &fields, name.as_bytes(), content].concat());
            list.extend([ZIP_PART, &[20, 0], &fields, &[0; 10], &at, name.as_bytes()].concat());
        }
        let [count, length, at] = [parts.len(), list.len(), files.len()].map(|n| u32::try_from(n).unwrap().to_le_bytes());
        [&files, &list, ZIP_END, &[0; 4], &count[..2], &count[..2], &length, &at, &[0; 2]].concat()
    }

    /// Microsoft's compound file with these streams: its head, a sector of its table, its folder.
    fn compound(streams: &[&str]) -> Vec<u8> {
        let mut file = COMPOUND.to_vec();
        file.resize(1024, 0);
        for (name, kind) in [("Root Entry", 5)].into_iter().chain(streams.iter().map(|name| (*name, 2))) {
            let mut entry: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let length = entry.len() + 2;
            entry.resize(ENTRY, 0);
            (entry[64], entry[66]) = (u8::try_from(length).unwrap(), kind);
            file.extend(entry);
        }
        file.resize(file.len().next_multiple_of(HEAD), 0);
        file
    }

    fn workbook(more: &[(&str, &[u8])]) -> Vec<u8> {
        zip(&[&[("[Content_Types].xml", &b"<Types/>"[..]), ("xl/workbook.xml", b"<workbook/>")], more].concat())
    }

    #[test]
    fn a_file_is_what_its_bytes_say_whatever_it_is_called() {
        for (kind, file) in [
            (Xlsx, workbook(&[])),
            (Ods, zip(&[("mimetype", ODS), ("content.xml", b"<x/>")])),
            (Xls, compound(&["Workbook"])),
            (Xls, compound(&["\u{5}SummaryInformation", "Book"])),
            (Pdf, b"%PDF-1.7\n1 0 obj\n".to_vec()),
            (Ics, b"BEGIN:VCALENDAR\r\nVERSION:2.0\r\n".to_vec()),
            (Ics, "\u{feff}Begin:vCalendar\nVERSION:2.0\n".into()),
            (Png, b"\x89PNG\r\n\x1a\n\0\0".to_vec()),
            (Jpg, b"\xff\xd8\xff\xe0\0\x10JF".to_vec()),
            (Gif, b"GIF89a....".to_vec()),
            (Webp, b"RIFF....WEBPVP8 ".to_vec()),
            (Heic, b"\0\0\0\x18ftypheic".to_vec()),
            (Avif, b"\0\0\0\x18ftypavif".to_vec()),
        ] {
            assert_eq!(Kind::of(&file, "evil.exe"), Some(kind));
        }
    }

    #[test]
    fn a_table_in_text_is_known_by_its_lines_and_its_name() {
        let wide: Vec<u8> = "\u{feff}Tag\tDienst\n1\tF\n".encode_utf16().flat_map(u16::to_le_bytes).collect();
        for (file, name) in [
            (&b"Tag;Dienst\r\n1;F\r\n2;S\r\n"[..], "plan.csv"),
            (b"Plan for January\n\nDay,Duty\n1,F\n2,S\n", "PLAN.TXT"),
            (&wide, "export.xls"),
            (b"J\xf6rg;Fr\xfch\n", "plan.csv"),
            // Its last line that is looked at is cut.
            ("1;F\n".repeat(50_000).as_bytes(), "plan.csv"),
        ] {
            assert_eq!(Kind::of(file, name), Some(Csv), "{name}");
        }
        for (text, name) in [
            ("Dear all,\nplease see\nthe plan\nbelow\n", "plan.csv"),
            ("1;F\n", "plan.sh"),
            ("1;F\n", ""),
            ("#!/bin/sh\na;b\n", "plan.csv"),
            ("<html>;\n", "plan.csv"),
            ("  <svg a=\"1;2\">", "plan.csv"),
            ("{\"a\":1,\"b\":2}", "plan.csv"),
            ("a;\0b\n", "plan.csv"),
            ("", "plan.csv"),
            ("\n\n", "plan.csv"),
        ] {
            assert_eq!(Kind::of(text.as_bytes(), name), None, "{text:?}");
        }
    }

    #[test]
    fn nothing_else_is_taken() {
        let whole = workbook(&[]);
        let far = |at: u32| [&whole[..whole.len() - 6], &at.to_le_bytes(), &[0; 2]].concat();
        for file in [
            zip(&[("plan.xlsx", b"x")]),
            zip(&[("[Content_Types].xml", b""), ("word/document.xml", b"")]),
            workbook(&[("xl/vbaProject.bin", b"x")]),
            zip(&[("mimetype", b"application/vnd.oasis.opendocument.text")]),
            zip(&[("mimetype", &[ODS, b"-template"].concat())]),
            whole[..whole.len() - 30].to_vec(),
            far(7),
            far(u32::MAX),
            ZIP.to_vec(),
            compound(&["WordDocument", "Workbook"]),
            compound(&["EncryptedPackage", "Workbook"]),
            compound(&["__properties_version1.0"]),
            COMPOUND.to_vec(),
            b"<!DOCTYPE html><table>".to_vec(),
            b"MZ\x90\0\x03".to_vec(),
            b"\x7fELF".to_vec(),
            b"\x1f\x8b\x08\0".to_vec(),
            b"x%PDF-1.7".to_vec(),
            b"\0\0\0\x18ftyp".to_vec(),
            Vec::new(),
        ] {
            assert_eq!(Kind::of(&file, "plan.xlsx"), None, "{:?}", String::from_utf8_lossy(&file[..file.len().min(60)]));
        }
    }

    #[test]
    fn its_name_ends_as_what_it_is() {
        for (name, kind, named) in [
            ("Plan Januar.xlsx", Xlsx, "Plan Januar.xlsx"),
            ("FOTO.JPEG", Jpg, "FOTO.JPEG"),
            ("plan.xls", Xlsx, "plan.xlsx"),
            ("plan.txt", Csv, "plan.csv"),
            ("plan.exe", Pdf, "plan.exe.pdf"),
            ("Plan 1.2027", Xls, "Plan 1.2027.xls"),
            (".csv", Csv, ".csv.csv"),
            ("", Png, "attachment.png"),
        ] {
            assert_eq!(kind.named(name), named);
        }
    }
}
