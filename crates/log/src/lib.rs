//! One line per event on standard output, as the provisioner and the runner write them
//! (`provisioner/src/log.ts`): `<ISO time> <level> <event> key=value ...`. What anybody on the internet can
//! cause goes through [`Log::seldom`], which writes one line a minute for each event and counts the others.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use tilee_clock::Time;

/// At most this many characters of one value.
const VALUE_LIMIT: usize = 600;
const SELDOM: Duration = Duration::from_secs(60);

type Fields<'a> = &'a [(&'a str, &'a dyn std::fmt::Display)];

/// Where a line goes that is ready.
pub type Write = Arc<dyn Fn(String) + Send + Sync>;

#[derive(Clone)]
pub struct Log(Arc<Inner>);

struct Inner {
    write: Write,
    /// For each event written seldom: when it was written last, and how many were left out since.
    left_out: Mutex<HashMap<&'static str, (Instant, u64)>>,
}

impl Log {
    pub fn to_stdout() -> Self {
        Self::new(Box::new(|line| println!("{line}")))
    }

    pub fn new(write: Box<dyn Fn(String) + Send + Sync>) -> Self {
        Self(Arc::new(Inner { write: write.into(), left_out: Mutex::default() }))
    }

    /// The same log, in which `with` sees to each line before it is written.
    #[must_use]
    pub fn through(&self, with: impl Fn(String, &Write) + Send + Sync + 'static) -> Self {
        let write = Arc::clone(&self.0.write);
        Self::new(Box::new(move |line| with(line, &write)))
    }

    pub fn info(&self, event: &str, fields: Fields<'_>) {
        (self.0.write)(line(SystemTime::now().into(), "info", event, fields));
    }

    pub fn warn(&self, event: &str, fields: Fields<'_>) {
        (self.0.write)(line(SystemTime::now().into(), "warn", event, fields));
    }

    /// A warning that comes at most once a minute; `more` then says how many of it were not written.
    pub fn seldom(&self, event: &'static str, fields: Fields<'_>) {
        let more = {
            let mut left_out = self.0.left_out.lock().unwrap_or_else(PoisonError::into_inner);
            match left_out.get_mut(event) {
                Some((at, count)) if at.elapsed() < SELDOM => {
                    *count += 1;
                    return;
                }
                Some(entry) => std::mem::replace(entry, (Instant::now(), 0)).1,
                None => {
                    left_out.insert(event, (Instant::now(), 0));
                    0
                }
            }
        };
        if more == 0 {
            return self.warn(event, fields);
        }
        let mut all = fields.to_vec();
        all.push(("more", &more));
        self.warn(event, &all);
    }
}

fn line(at: Time, level: &str, event: &str, fields: Fields<'_>) -> String {
    let mut line = format!("{at} {level:<5} {event}");
    for (key, value) in fields {
        let mut text: String = value.to_string();
        if let Some((end, _)) = text.char_indices().nth(VALUE_LIMIT) {
            text.truncate(end);
            text.push('…');
        }
        let plain = !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || "_./:@+-".contains(c));
        // Rust's quoting escapes line breaks and control characters, so that a value stays on its line.
        let _ = if plain { write!(line, " {key}={text}") } else { write!(line, " {key}={text:?}") };
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_stays_on_its_line() {
        let written = line(Time(0), "warn", "hub.away", &[("machine", &"east"), ("reason", &"a\nb \"c\""), ("empty", &"")]);
        assert_eq!(written, r#"1970-01-01T00:00:00.000Z warn  hub.away machine=east reason="a\nb \"c\"" empty="""#);
    }

    #[test]
    fn what_comes_often_is_counted() {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = lines.clone();
        let log = Log::new(Box::new(move |line| sink.lock().unwrap().push(line)));
        for _ in 0..5 {
            log.seldom("handshake.refused", &[]);
        }
        log.seldom("other", &[]);
        assert_eq!(lines.lock().unwrap().len(), 2);
        assert_eq!(log.0.left_out.lock().unwrap()["handshake.refused"].1, 4);
    }
}
