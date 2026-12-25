//! The accounts in the log. A part of the hub knows an account by its number, and whoever reads the log by its handle.

use std::fmt::Write as _;
use std::sync::Arc;

use tilee_log::{Log, Write};
use tilee_storage::{Directory, Error};

/// How many digits the number of an account has.
const DIGITS: usize = 15;

/// The same log, which writes `@` and the number of an account as `@` and its handle.
pub(crate) fn known_to(directory: &Arc<Directory>, log: &Log) -> Log {
    let directory = Arc::clone(directory);
    log.through(move |text, write| {
        let has_names = numbers(&text).next().is_some();
        let line = Line { text, write: Arc::clone(write) };
        if has_names {
            drop(directory.look(move |everyone| {
                line.write_with(|number| everyone.handle(number).ok().flatten());
                Ok::<_, Error>(())
            }));
        }
    })
}

/// It is written when it is let go, so that none is lost when the directory is closed already.
struct Line {
    text: String,
    write: Write,
}

impl Line {
    fn write_with(mut self, name: impl Fn(&str) -> Option<String>) {
        self.text = with_names(&self.text, name);
    }
}

impl Drop for Line {
    fn drop(&mut self) {
        (self.write)(std::mem::take(&mut self.text));
    }
}

/// Where the numbers stand that come after an `@`, and what they are.
fn numbers(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.match_indices('@').filter_map(|(at, _)| {
        let rest = &text[at + 1..];
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        (digits == DIGITS).then(|| (at + 1, &rest[..DIGITS]))
    })
}

fn with_names(text: &str, name: impl Fn(&str) -> Option<String>) -> String {
    let (mut named, mut done) = (String::with_capacity(text.len()), 0);
    for (at, number) in numbers(text) {
        // One that is gone without a trace stays the number that it was.
        let _ = write!(named, "{}{}", &text[done..at], name(number).as_deref().unwrap_or(number));
        done = at + DIGITS;
    }
    named + &text[done..]
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tilee_storage::Clock;

    use super::*;

    #[test]
    fn only_a_number_after_an_at_is_an_account() {
        let name = |number: &str| (number == "812383687037029").then(|| "alice".to_owned());
        let named = |text| with_names(text, name);
        assert_eq!(named("account=@812383687037029 to=\"@812383687037029/todo\""), "account=@alice to=\"@alice/todo\"");
        for same in ["bytes=812383687037029", "@8123836870370291", "@81238368703702", "@103850539646240 is gone", "ann@tilee.example", "ü@"] {
            assert_eq!(named(same), same);
        }
    }

    #[test]
    fn a_line_is_written_also_when_the_directory_is_closed() {
        let folder = tempfile::tempdir().unwrap();
        let directory = Arc::new(Directory::alone(folder.path(), Clock::new()).unwrap());
        let lines = Arc::new(Mutex::new(Vec::new()));
        let written = Arc::clone(&lines);
        let log = known_to(&directory, &Log::new(Box::new(move |line| written.lock().unwrap().push(line))));
        log.info("one", &[("account", &"@812383687037029")]);
        directory.close();
        assert_eq!(lines.lock().unwrap().len(), 1);
        log.info("two", &[("account", &"@812383687037029")]);
        assert!(lines.lock().unwrap()[1].ends_with("two account=@812383687037029"));
    }
}
