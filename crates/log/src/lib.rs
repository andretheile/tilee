//! One line per event on standard output, as the provisioner and the runner write them
//! (`provisioner/src/log.ts`): `<ISO time> <level> <event> key=value ...`. What anybody on the internet can
//! cause goes through [`Log::seldom`], which writes one line a minute for each event and counts the others.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// At most this many characters of one value.
const VALUE_LIMIT: usize = 600;
const SELDOM: Duration = Duration::from_secs(60);

type Fields<'a> = &'a [(&'a str, &'a dyn std::fmt::Display)];
type Sink = Box<dyn Fn(String) + Send + Sync>;

#[derive(Clone)]
pub struct Log(Arc<Inner>);

struct Inner {
    write: Sink,
    /// For each event written seldom: when it was written last, and how many were left out since.
    left_out: Mutex<HashMap<&'static str, (Instant, u64)>>,
}

impl Log {
    pub fn to_stdout() -> Self {
        Self::new(Box::new(|line| println!("{line}")))
    }

    pub fn new(write: Sink) -> Self {
        Self(Arc::new(Inner { write, left_out: Mutex::default() }))
    }

    pub fn info(&self, event: &str, fields: Fields<'_>) {
        (self.0.write)(line(SystemTime::now(), "info", event, fields));
    }

    pub fn warn(&self, event: &str, fields: Fields<'_>) {
        (self.0.write)(line(SystemTime::now(), "warn", event, fields));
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

fn line(at: SystemTime, level: &str, event: &str, fields: Fields<'_>) -> String {
    let mut line = format!("{} {level:<5} {event}", iso(at));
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

/// A time as `2026-12-23T20:15:00.123Z`.
pub fn iso(at: SystemTime) -> String {
    let since = at.duration_since(UNIX_EPOCH).unwrap_or_default();
    let (days, seconds) = (since.as_secs() / 86_400, since.as_secs() % 86_400);
    let (year, month, day) = civil(days);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", seconds / 3600, seconds / 60 % 60, seconds % 60, since.subsec_millis())
}

/// The day of the calendar that is `days` after 1970-01-01. It counts years from the first of March, so
/// that a leap day is a year's last (Howard Hinnant, "chrono-Compatible Low-Level Date Algorithms").
fn civil(days: u64) -> (u64, u64, u64) {
    let days = days + 719_468;
    let (era, of_era) = (days / 146_097, days % 146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let from_march = (5 * of_year + 2) / 153;
    let day = of_year - (153 * from_march + 2) / 5 + 1;
    let month = if from_march < 10 { from_march + 3 } else { from_march - 9 };
    (era * 400 + year_of_era + u64::from(month <= 2), month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_written_as_the_other_programs_write_them() {
        let at = |seconds: u64| iso(UNIX_EPOCH + Duration::from_millis(seconds * 1000 + 7));
        assert_eq!(at(0), "1970-01-01T00:00:00.007Z");
        assert_eq!(at(951_782_399), "2000-02-28T23:59:59.007Z");
        assert_eq!(at(951_868_799), "2000-02-29T23:59:59.007Z");
        assert_eq!(at(1_798_055_438), "2026-12-23T19:50:38.007Z");
    }

    #[test]
    fn a_value_stays_on_its_line() {
        let written = line(UNIX_EPOCH, "warn", "hub.away", &[("machine", &"east"), ("reason", &"a\nb \"c\""), ("empty", &"")]);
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
