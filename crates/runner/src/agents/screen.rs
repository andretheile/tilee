//! What a program shows on its terminal, as the text that a person reads there.

/// So much of its end is kept.
const KEPT: usize = 256 * 1024;
/// More than any address or name that a program sets in an escape sequence.
const SEQUENCE: usize = 8 * 1024;

/// The text so far. What a program says comes in pieces, which may end anywhere: within a letter too, or a sequence that
/// moves the cursor or sets a colour.
#[derive(Default)]
pub struct Screen {
    text: String,
    /// What has come of a letter or a sequence that is not whole yet.
    begun: Vec<u8>,
}

impl Screen {
    pub fn takes(&mut self, shown: &[u8]) {
        for &byte in shown {
            let is_letter = self.begun.first().is_some_and(|first| !first.is_ascii());
            if is_letter && !(0x80..0xc0).contains(&byte) {
                self.begun.clear();
                self.text.push(char::REPLACEMENT_CHARACTER);
            }
            self.begun.push(byte);
            if let Some(means) = whole(&self.begun) {
                let bytes = std::mem::take(&mut self.begun);
                self.show(means, &bytes);
            } else if self.begun.len() > SEQUENCE {
                // It has no end.
                self.begun.clear();
            }
        }
        let more = self.text.len().saturating_sub(KEPT);
        self.text.drain(..self.text.ceil_char_boundary(more));
    }

    fn show(&mut self, means: Means, bytes: &[u8]) {
        match means {
            Means::Text => match std::str::from_utf8(bytes) {
                Ok("\r") => self.text.push('\n'),
                // A carriage return has ended the line already. How many lines are empty says nothing.
                Ok("\n") if self.text.ends_with('\n') => {}
                Ok(text) if text.contains(|c: char| c.is_control() && !matches!(c, '\n' | '\t')) => {}
                Ok(text) => self.text.push_str(text),
                Err(_) => self.text.push(char::REPLACEMENT_CHARACTER),
            },
            Means::OtherPlace => self.text.push('\n'),
            Means::Link => {
                // `ESC ] 8 ; parameters ; address`: the words after it lead there, or it is the end of such words.
                let address = String::from_utf8_lossy(bytes);
                let address = address.trim_end_matches(['\x07', '\\', '\x1b']).splitn(3, ';').nth(2).unwrap_or_default();
                self.text.push(' ');
                if !address.is_empty() {
                    self.text.push_str(address);
                    self.text.push(' ');
                }
            }
            Means::Nothing => {}
        }
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    /// What is on it has been dealt with.
    pub fn clear(&mut self) {
        self.text.clear();
    }

    /// The addresses on it, in their order. One at its very end may not be whole yet.
    pub fn addresses(&self) -> impl Iterator<Item = &str> {
        let whole = self.text.rfind(char::is_whitespace).map_or("", |end| &self.text[..end]);
        let is_end = |c: char| c.is_whitespace() || c.is_control() || "\"'<>`\\{}|^".contains(c);
        let starts = whole.match_indices("http").map(|(at, _)| &whole[at..]).filter(|rest| rest.starts_with("https://") || rest.starts_with("http://"));
        starts.map(move |rest| rest.split(is_end).next().unwrap_or_default().trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']']))
    }
}

/// What the bytes of a letter or a sequence mean.
enum Means {
    Text,
    /// The cursor goes elsewhere, where something else begins.
    OtherPlace,
    Link,
    /// A colour, a title and the like.
    Nothing,
}

/// What they mean once they are whole.
fn whole(bytes: &[u8]) -> Option<Means> {
    let is_ended = |ends: &[&[u8]]| ends.iter().any(|end| bytes.ends_with(end));
    match bytes {
        [0x1b] | [0x1b, b'['] => None,
        [0x1b, b'[', .., last @ 0x40..=0x7e] => Some(if matches!(last, b'A' | b'B' | b'E' | b'F' | b'G' | b'H' | b'f') { Means::OtherPlace } else { Means::Nothing }),
        [0x1b, b'[', ..] => None,
        [0x1b, b']', b'8', b';', ..] => is_ended(&[b"\x07", b"\x1b\\"]).then_some(Means::Link),
        [0x1b, b']', ..] => is_ended(&[b"\x07", b"\x1b\\"]).then_some(Means::Nothing),
        [0x1b, b'P' | b'X' | b'^' | b'_', ..] => is_ended(&[b"\x1b\\"]).then_some(Means::Nothing),
        // Which letters there are is said by what comes after these.
        [0x1b, 0x20..=0x2f] => None,
        [0x1b, ..] => Some(Means::Nothing),
        [first, ..] => (bytes.len() >= length(*first)).then_some(Means::Text),
        [] => None,
    }
}

/// How many bytes a letter has that begins so.
fn length(first: u8) -> usize {
    match first {
        0xc2..=0xdf => 2,
        0xe0..=0xef => 3,
        0xf0..=0xf4 => 4,
        _ => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Screen {
        fn of(shown: &[u8]) -> Self {
            let mut screen = Self::default();
            screen.takes(shown);
            screen
        }
    }

    #[test]
    fn it_is_the_text_that_a_person_reads_however_it_comes() {
        let shown = "\x1b]0;a title\x07\x1b[1;32m▶ Größe\x1b[0m\r\nnext\x1b[2;5Hthere\x1b(B\x08!\x1bP1$r\x1b\\\r\n\tend\x1b[?25l";
        let text = "▶ Größe\nnext\nthere!\n\tend";
        assert_eq!(Screen::of(shown.as_bytes()).text(), text);
        let mut screen = Screen::default();
        shown.bytes().for_each(|byte| screen.takes(&[byte]));
        assert_eq!(screen.text(), text);
        assert_eq!(Screen::of(b"a\xffb\xe2(").text(), "a\u{fffd}b\u{fffd}(");
    }

    #[test]
    fn an_address_is_read_once_it_is_whole_also_behind_words() {
        let mut screen = Screen::of(b"see (https://a.example/x?y=1). \x1b]8;id=1;https://b.example/long\x1b\\here\x1b]8;;\x1b\\ or https://c.example/ha");
        assert_eq!(screen.addresses().collect::<Vec<_>>(), ["https://a.example/x?y=1", "https://b.example/long"]);
        screen.takes(b"lf ");
        assert_eq!(screen.addresses().last(), Some("https://c.example/half"));
        screen.clear();
        assert_eq!(screen.addresses().count(), 0);
    }

    #[test]
    fn its_end_is_kept() {
        let mut screen = Screen::of("ä".repeat(KEPT).as_bytes());
        assert_eq!(screen.text().len(), KEPT);
        screen.takes(b"\x1b]0;");
        screen.takes(&vec![b'x'; SEQUENCE - 4]);
        assert!(screen.text().ends_with('ä'));
        screen.takes(b"xIt has no end.");
        assert!(screen.text().ends_with("äIt has no end."));
    }
}
