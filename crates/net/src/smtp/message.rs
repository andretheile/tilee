//! The message itself: plain text in UTF-8, written so that every relay on the way can carry it.

use std::fmt::Write as _;
use std::time::SystemTime;

use aws_lc_rs::rand;
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use jiff::Timestamp;
use tilee_rules::email::EmailAddress;

use super::sender::Sender;

/// One encoded word may have 75 characters, and 45 bytes make 60 of them in base64.
const WORD_BYTES: usize = 45;
/// The longest line of quoted-printable (RFC 2045), with the `=` of a soft break.
const LINE_MOST: usize = 76;

/// A mail to one person.
#[derive(Clone, Copy, Debug)]
pub struct Mail<'a> {
    pub to: &'a EmailAddress,
    pub subject: &'a str,
    pub text: &'a str,
    pub date: SystemTime,
}

/// The message as the relay reads it, up to the dot that ends it.
pub(super) fn data(from: &Sender, mail: &Mail<'_>) -> String {
    // A line that is only a dot would end the message, so a dot in front is doubled (RFC 5321, 4.5.2).
    let doubled = written(from, mail).lines().map(|line| if line.starts_with('.') { format!(".{line}\r\n") } else { format!("{line}\r\n") }).collect::<String>();
    doubled + "."
}

fn written(from: &Sender, mail: &Mail<'_>) -> String {
    let sender = if from.name.is_empty() { from.address.to_string() } else { format!("{} <{}>", display_name(&from.name), from.address) };
    // A date beyond every calendar is no reason to lose the mail.
    let date = Timestamp::try_from(mail.date).unwrap_or_default().strftime("%a, %-d %b %Y %H:%M:%S +0000").to_string();
    let mut id = [0; 12];
    rand::fill(&mut id).expect("the system gives random bytes");
    let headers = [
        ("From", sender),
        ("To", format!("<{}>", mail.to)),
        ("Subject", words(mail.subject)),
        ("Date", date),
        ("Message-ID", format!("<{}@{}>", URL_SAFE_NO_PAD.encode(id), from.host())),
        ("MIME-Version", "1.0".into()),
        ("Content-Type", "text/plain; charset=utf-8".into()),
        ("Content-Transfer-Encoding", "quoted-printable".into()),
        // Sent by a machine (RFC 3834), so that no mailbox answers it with a notice of absence.
        ("Auto-Submitted", "auto-generated".into()),
    ];
    let headers: String = headers.iter().map(|(name, value)| format!("{name}: {value}\r\n")).collect();
    // The text is there whole, with the break of its last line too.
    format!("{headers}\r\n{}\r\n", quoted_printable(mail.text))
}

fn is_plain(text: &str) -> bool {
    text.bytes().all(|b| (b' '..=b'~').contains(&b))
}

/// A header's text, as encoded words (RFC 2047) on lines of their own where it is not plain ASCII. So nothing
/// in it can begin another header.
fn words(text: &str) -> String {
    if is_plain(text) {
        return text.to_owned();
    }
    let mut parts = vec![String::new()];
    for c in text.chars() {
        if parts.last().is_some_and(|part| part.len() + c.len_utf8() > WORD_BYTES) {
            parts.push(String::new());
        }
        parts.last_mut().expect("there is one from the start").push(c);
    }
    parts.iter().map(|part| format!("=?UTF-8?B?{}?=", STANDARD.encode(part))).collect::<Vec<_>>().join("\r\n ")
}

fn display_name(name: &str) -> String {
    if !is_plain(name) {
        words(name)
    } else if name.bytes().all(|b| b.is_ascii_alphanumeric() || b" !#$%&'*+-/=?^_`{|}~".contains(&b)) {
        name.to_owned()
    } else {
        format!("\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

fn quoted_printable(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    text.split('\n').map(quoted_line).collect::<Vec<_>>().join("\r\n")
}

fn quoted_line(line: &str) -> String {
    let mut out = String::new();
    let mut width = 0;
    for (at, byte) in line.bytes().enumerate() {
        // A space at the end of a line could get lost on the way.
        let blank = matches!(byte, b' ' | b'\t') && at + 1 < line.len();
        let plain = blank || (byte.is_ascii_graphic() && byte != b'=');
        let length = if plain { 1 } else { 3 };
        if width + length > LINE_MOST - 1 {
            out.push_str("=\r\n");
            width = 0;
        }
        width += length;
        if plain {
            out.push(byte.into());
        } else {
            write!(out, "={byte:02X}").expect("a String takes everything");
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_header_that_is_not_ascii_is_encoded_in_short_lines() {
        assert_eq!(words("About your Tilee invitation"), "About your Tilee invitation");
        let subject = words("Deine Anmeldeadresse bei Tilee wurde geändert, und das ist ein langer Betreff");
        assert!(subject.split("\r\n ").count() > 1);
        assert!(subject.split("\r\n ").all(|word| word.len() <= 75 && word.starts_with("=?UTF-8?B?")));
        assert_eq!(words("one\r\nBcc: ben@example.org").lines().count(), 1);
    }

    #[test]
    fn a_name_is_quoted_where_it_has_to_be() {
        assert_eq!(display_name("Tilee"), "Tilee");
        assert_eq!(display_name(r#"Tilee, "at home""#), r#""Tilee, \"at home\"""#);
        assert_eq!(display_name("Küche"), "=?UTF-8?B?S8O8Y2hl?=");
    }

    #[test]
    fn a_text_has_short_lines_and_loses_no_space() {
        let text = quoted_printable(&format!("{}\nends with a space \r\n=", "ä".repeat(80)));
        assert!(text.split("\r\n").all(|line| line.len() <= LINE_MOST));
        assert!(text.contains("ends with a space=20\r\n"));
        assert!(text.ends_with("=3D"));
    }
}
