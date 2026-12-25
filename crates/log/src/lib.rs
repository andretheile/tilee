//! One line per event on standard output, as the runner writes them too: `<ISO time> <level> <event> key=value ...`.
//! What anybody on the internet can cause goes through [`Log::seldom`], which writes one line a minute for each event
//! and counts the others, and what one other program can cause through a log that is [limited](Log::limited).

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use tilee_clock::Time;

/// At most this many characters of one value.
const VALUE_LIMIT: usize = 600;
const MINUTE: Duration = Duration::from_secs(60);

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

/// What a limited log has written in this minute.
struct Minute {
    from: Instant,
    written: u32,
    left_out: u64,
}

impl Minute {
    fn from(from: Instant) -> Self {
        Self { from, written: 0, left_out: 0 }
    }

    /// Whether one more line is written; and, when a minute has gone by, how many were not in the one before.
    fn one_more(&mut self, now: Instant, most: u32) -> (u64, bool) {
        let mut before = 0;
        if now.duration_since(self.from) >= MINUTE {
            before = std::mem::replace(self, Self::from(now)).left_out;
        }
        let written = self.written < most;
        self.written += u32::from(written);
        self.left_out += u64::from(!written);
        (before, written)
    }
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

    pub fn error(&self, event: &str, fields: Fields<'_>) {
        (self.0.write)(line(SystemTime::now().into(), "error", event, fields));
    }

    /// This log for what a program that is not ours can cause as often as it likes: at most `most` lines a minute, and
    /// with the first line after it how many more there were, as `log.limited`.
    #[must_use]
    pub fn limited(&self, most: u32) -> Self {
        let minute = Mutex::new(Minute::from(Instant::now()));
        self.through(move |text, write| {
            let (more, written) = minute.lock().unwrap_or_else(PoisonError::into_inner).one_more(Instant::now(), most);
            if more > 0 {
                let why = format!("lines that another program caused, beyond {most} a minute, were left out");
                write(line(SystemTime::now().into(), "warn", "log.limited", &[("dropped", &more), ("message", &why)]));
            }
            if written {
                write(text);
            }
        })
    }

    /// A warning that comes at most once a minute; `more` then says how many of it were not written.
    pub fn seldom(&self, event: &'static str, fields: Fields<'_>) {
        let more = {
            let mut left_out = self.0.left_out.lock().unwrap_or_else(PoisonError::into_inner);
            match left_out.get_mut(event) {
                Some((at, count)) if at.elapsed() < MINUTE => {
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

    #[test]
    fn a_limited_log_writes_so_many_lines_a_minute() {
        let start = Instant::now();
        let mut minute = Minute::from(start);
        let written: Vec<_> = (0..5).map(|second| minute.one_more(start + Duration::from_secs(second), 3)).collect();
        assert_eq!(written, [(0, true), (0, true), (0, true), (0, false), (0, false)]);
        assert_eq!(minute.one_more(start + MINUTE, 3), (2, true));
        assert_eq!(minute.one_more(start + MINUTE * 2, 3), (0, true));

        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = lines.clone();
        let log = Log::new(Box::new(move |line| sink.lock().unwrap().push(line)));
        let limited = log.limited(2);
        (0..9).for_each(|_| limited.info("job.received", &[]));
        log.error("other", &[]);
        assert_eq!(lines.lock().unwrap().len(), 3);
    }
}
