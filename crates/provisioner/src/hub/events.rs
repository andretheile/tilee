//! The events in a stream of bytes, as the format of server-sent events has them. The bytes come from another program,
//! so what is kept of a line and of an event is bounded: beyond that the event is given up, and the next one is read
//! again.

/// A job takes a few hundred.
const LONGEST_LINE: usize = 8192;
const MOST_DATA: usize = 4096;

#[derive(PartialEq, Eq, Debug)]
pub(super) enum Event {
    Read { name: String, data: String },
    GivenUp(&'static str),
}

#[derive(Default)]
pub(super) struct Events {
    line: Vec<u8>,
    /// The last byte was a carriage return, and a line feed after it ends no other line.
    after_return: bool,
    name: String,
    data: Option<String>,
    given_up: Option<&'static str>,
}

impl Events {
    /// Reads on, and tells each event that is whole with these bytes.
    pub fn read(&mut self, bytes: &[u8], mut on_event: impl FnMut(Event)) {
        for &byte in bytes {
            let after_return = std::mem::replace(&mut self.after_return, byte == b'\r');
            match byte {
                b'\n' if after_return => {}
                b'\n' | b'\r' => {
                    let line = std::mem::take(&mut self.line);
                    if let Some(event) = self.end_of_line(&String::from_utf8_lossy(&line)) {
                        on_event(event);
                    }
                }
                // The rest of it changes nothing any more.
                _ if self.line.len() == LONGEST_LINE => _ = self.given_up.get_or_insert("a line longer than the bound"),
                _ => self.line.push(byte),
            }
        }
    }

    fn end_of_line(&mut self, line: &str) -> Option<Event> {
        if line.is_empty() {
            let (name, data) = (std::mem::take(&mut self.name), self.data.take());
            return match self.given_up.take() {
                Some(reason) => Some(Event::GivenUp(reason)),
                None => data.map(|data| Event::Read { name, data }),
            };
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => value.clone_into(&mut self.name),
            "data" => {
                let data = self.data.get_or_insert_default();
                if data.len() + value.len() >= MOST_DATA {
                    self.given_up.get_or_insert("an event with more data than the bound");
                } else {
                    if !data.is_empty() {
                        data.push('\n');
                    }
                    data.push_str(value);
                }
            }
            // A line that begins with a colon has no name: it only shows that the hub is there.
            _ => {}
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(chunks: &[&str]) -> Vec<Event> {
        let (mut events, mut all) = (Events::default(), vec![]);
        chunks.iter().for_each(|chunk| events.read(chunk.as_bytes(), |event| all.push(event)));
        all
    }

    fn event(name: &str, data: &str) -> Event {
        Event::Read { name: name.into(), data: data.into() }
    }

    #[test]
    fn events_are_read_in_pieces_and_with_any_end_of_a_line() {
        assert_eq!(read(&["event: job\nda", "ta: {\"a\"", ":1}\n", "\n"]), [event("job", r#"{"a":1}"#)]);
        assert_eq!(read(&["event:job\r", "\ndata:x\r\n\r\ndata: y\r\rid: 7\nretry: 1\ndata\n\n"]), [event("job", "x"), event("", "y"), event("", "")]);
        assert_eq!(read(&["data: a\ndata: b\n\n"]), [event("", "a\nb")]);
        // The keep-alive, an event without data, and one that is not whole yet.
        assert_eq!(read(&[": keep-alive\n\nevent: job\n\ndata: x\n"]), []);
    }

    #[test]
    fn what_goes_beyond_the_bounds_is_given_up_and_the_next_event_read() {
        let long = "x".repeat(3 * LONGEST_LINE);
        let line = Event::GivenUp("a line longer than the bound");
        assert_eq!(read(&["data: ", &long, &long, "\n\ndata: next\n\n"]), [line, event("", "next")]);
        let many = format!("data: {}\n", "x".repeat(100)).repeat(50);
        let data = Event::GivenUp("an event with more data than the bound");
        assert_eq!(read(&[&many, "\n", "data: next\n\n"]), [data, event("", "next")]);

        let mut events = Events::default();
        (0..100).for_each(|_| events.read(long.as_bytes(), |_| ()));
        assert_eq!(events.line.len(), LONGEST_LINE);
    }
}
