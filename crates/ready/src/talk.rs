//! What is said to whoever started this, and what they are asked. Every sentence is there in English and in German.
//!
//! A person reads it in a terminal. With `TILEE_TALK=1` a program does, such as the installer with its window: each thing that
//! is said is then a line of JSON, and an answer is a line back (crates/setup has them all). The end of the answers is an
//! answer too: the person went back to the start, and what is done here ends and puts back what it had changed.

use std::fmt;
use std::io::{IsTerminal as _, Write as _};
use std::time::Duration;

use tilee_setup::{Event, Question};
use tokio::select;
use tokio::time::{sleep, timeout};

use crate::input::Input;
use crate::log::Log;
use crate::program::Program;

/// So wide is a line in a terminal.
const WIDTH: usize = 80;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Language {
    English,
    German,
}

impl Language {
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "en" => Some(Self::English),
            "de" => Some(Self::German),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::German => "de",
        }
    }
}

/// A text in both languages.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Words {
    pub en: String,
    pub de: String,
}

/// The English and the German text, each with values as in `format!`. What is itself different in both stands behind a `;`.
macro_rules! words {
    ($en:literal, $de:literal $(; $($both:ident),+)?) => {
        $crate::talk::Words {
            en: { $($(let $both = &$both.en;)+)? format!($en) },
            de: { $($(let $both = &$both.de;)+)? format!($de) },
        }
    };
}
pub(crate) use words;

impl Words {
    /// One that is the same in both.
    pub fn same(text: impl fmt::Display) -> Self {
        words!("{text}", "{text}")
    }

    /// This if it is so, and else nothing.
    pub fn only_if(self, is_so: bool) -> Self {
        if is_so { self } else { Self::same("") }
    }
}

/// Why something ended before its end.
#[derive(Debug)]
pub enum Ended {
    /// What is wrong, which the person has still to be told.
    Stop(Words),
    /// They know: it was said, or they left.
    Quietly,
    /// Nobody thought of that here.
    Unexpected(anyhow::Error),
}

impl<E: std::error::Error + Send + Sync + 'static> From<E> for Ended {
    fn from(error: E) -> Self {
        Self::Unexpected(error.into())
    }
}
/// The person was told that this did not work, and how it ended.
#[derive(Debug)]
pub struct Told<E>(pub E);

impl<E> From<Told<E>> for Ended {
    fn from(_: Told<E>) -> Self {
        Self::Quietly
    }
}

pub type Done<T = ()> = Result<T, Ended>;

/// Ends it with what is wrong.
pub fn stop<T>(why: Words) -> Done<T> {
    Err(Ended::Stop(why))
}

pub struct Talk {
    /// None before anybody has chosen one, and then both are said.
    pub language: Option<Language>,
    /// It is a program that reads this.
    pub is_program: bool,
    input: Input,
    pub log: Log,
}

impl Talk {
    pub fn new(language: Option<Language>, is_program: bool, log: Log) -> Self {
        Self { language, is_program, input: Input::new(), log }
    }

    /// The text in the language of whoever reads it.
    pub fn in_words(&self, words: &Words) -> String {
        match self.language {
            Some(Language::English) => words.en.clone(),
            Some(Language::German) => words.de.clone(),
            None => format!("{}\n{}", words.en, words.de),
        }
    }

    /// To a program.
    pub fn event(&self, event: &Event) {
        // Somebody who no longer listens has closed their input too, which ends this.
        _ = serde_json::to_string(event).map(|line| writeln!(std::io::stdout(), "{line}"));
    }

    /// To a person.
    pub fn prints(&self, text: fmt::Arguments<'_>) {
        let mut out = std::io::stdout();
        _ = out.write_fmt(text).and_then(|()| out.flush());
    }

    pub fn say(&self, words: &Words) {
        let text = self.in_words(words);
        if self.is_program { self.event(&Event::Say { text }) } else { self.prints(format_args!("{}\n", folded(&text, WIDTH))) }
    }

    /// The same as a paragraph, after an empty line.
    pub fn tell(&self, words: &Words) {
        self.gap();
        self.say(words);
    }

    pub fn gap(&self) {
        if !self.is_program {
            self.prints(format_args!("\n"));
        }
    }

    /// What is wrong, as the last thing that is said.
    pub fn says_the_end(&self, why: &Words) {
        let text = self.in_words(why);
        if self.is_program { self.event(&Event::Stop { text }) } else { eprintln!("\n{}", folded(&text, WIDTH)) }
    }

    /// The words of another program, harmless to a terminal.
    pub fn shows(&self, said: &str) {
        for line in said.lines().filter(|line| !line.trim().is_empty()) {
            if self.is_program { self.event(&Event::Output { text: harmless(line) }) } else { self.prints(format_args!("{}\n", harmless(line))) }
        }
    }

    /// A link, and the same as a picture for the camera of a phone.
    pub async fn shows_link(&self, url: &str) {
        let draws = |form: &[&str]| Program::new("qrencode", &[form, &["-m", "2", "-o", "-", "--", url]].concat()).says();
        if self.is_program {
            return self.event(&Event::Link { url: url.to_owned(), picture: draws(&["-t", "SVG"]).await.unwrap_or_default() });
        }
        let picture = draws(&["-t", "ANSIUTF8"]).await.unwrap_or_default();
        self.prints(format_args!("\n    {url}\n\n{picture}\n"));
    }

    /// Where somebody finds a command again: by its name, or by what it is called for somebody who has all this in a window.
    pub fn finds(&self, command: &str, called: &Words) -> Words {
        let Words { en, de } = called;
        if self.is_program { words!("\"{en}\"", "„{de}“") } else { words!("the command {command}", "dem Befehl {command}") }
    }

    /// Does something that takes a while. It says what, and shows that it goes on. What the programs say meanwhile is for the
    /// log, and its end is shown when it did not work.
    pub async fn step<E>(&self, what: &Words, does: impl Future<Output = Result<(), E>>) -> Result<(), Told<E>> {
        let Words { en, de } = what;
        if self.is_program {
            self.event(&Event::Step { text: self.in_words(what) })
        } else {
            self.prints(format_args!("{} ", self.in_words(&words!("{en} …", "{de} …"))))
        }
        let place = self.log.begins(&what.en);
        let mut does = std::pin::pin!(does);
        let ended = loop {
            select! {
                ended = &mut does => break ended,
                () = sleep(Duration::from_secs(5)), if !self.is_program => self.prints(format_args!(".")),
            }
        };
        match (self.is_program, &ended) {
            (true, Ok(())) => self.event(&Event::Done),
            (true, Err(_)) => self.event(&Event::Failed { text: harmless(&self.log.since(place)) }),
            (false, Ok(())) => self.say(&words!(" done", " fertig")),
            (false, Err(_)) => {
                self.say(&words!(" that did not work:", " das hat nicht geklappt:"));
                self.shows(&indented(&self.log.since(place)));
            }
        }
        ended.map_err(Told)
    }

    /// The next line as it is, which a program answers.
    pub async fn answers(&mut self) -> Done<String> {
        self.input.line().await.ok_or(Ended::Quietly)
    }

    /// The next line, without blanks around it and without what a terminal sends for an arrow key.
    async fn answer(&mut self) -> Done<String> {
        match self.input.line().await {
            Some(line) => Ok(line.chars().filter(|c| !c.is_ascii_control()).collect::<String>().trim_matches(' ').to_owned()),
            None if self.is_program => Err(Ended::Quietly),
            None => stop(words!(
                "There is nobody to answer. Start it with docker run -it, in a terminal.",
                "Es ist niemand da, der antwortet. Starte es mit docker run -it, in einem Terminal."
            )),
        }
    }

    /// Waits until they say that it can go on.
    pub async fn waits_for(&mut self, what: &Words) -> Done {
        let text = self.in_words(what);
        if self.is_program {
            self.event(&Event::Question(Question::Next { text, default: String::new() }))
        } else {
            self.prompts(&text, "")
        }
        self.answer().await.map(drop)
    }

    /// Asks for a line. `default` is what Enter alone means.
    pub async fn asks(&mut self, what: &Words, default: &str) -> Done<String> {
        let (text, default_) = (self.in_words(what), default.to_owned());
        if self.is_program {
            self.event(&Event::Question(Question::Text { text, default: default_ }))
        } else {
            self.prompts(&text, default)
        }
        Ok(or(self.answer().await?, default))
    }

    /// Asks for what nobody else is to see: it is not shown while it is typed.
    pub async fn asks_secret(&mut self, what: &Words) -> Done<String> {
        self.asks_secret_of_lines(what, |_| true).await
    }

    /// The same for what may be pasted as several lines, until it is whole or nothing more comes. They are one line then.
    pub async fn asks_secret_of_lines(&mut self, what: &Words, is_whole: impl Fn(&str) -> bool) -> Done<String> {
        let text = self.in_words(what);
        if self.is_program {
            self.event(&Event::Question(Question::Secret { text, default: String::new() }));
            return self.answer().await;
        }
        self.prompts(&text, "");
        let hides = Hidden::new();
        let mut answer = self.answer().await?;
        while hides.0 && !is_whole(&answer) {
            let Ok(Some(line)) = timeout(Duration::from_secs(2), self.input.line()).await else { break };
            answer += &format!(" {line}");
        }
        if hides.0 {
            self.prints(format_args!("\n"));
        }
        Ok(answer)
    }

    fn prompts(&self, text: &str, default: &str) {
        let default = if default.is_empty() { String::new() } else { format!(" [{default}]") };
        self.prints(format_args!("\n{text}{default}: "));
    }

    /// Has them choose one of the answers, and gives back which, from 0. `default` is what Enter alone means.
    pub async fn chooses(&mut self, what: &Words, default: usize, answers: &[Words]) -> Done<usize> {
        if !self.is_program {
            self.tell(what);
            for (n, answer) in answers.iter().enumerate() {
                let lines = folded(&self.in_words(answer), WIDTH - 6).replace('\n', "\n     ");
                self.prints(format_args!("\n  {}  {lines}\n", n + 1));
            }
        }
        let count = answers.len();
        loop {
            let answer = if self.is_program {
                let answers = answers.iter().map(|answer| self.in_words(answer)).collect();
                self.event(&Event::Question(Question::Choose { text: self.in_words(what), default: (default + 1).to_string(), answers }));
                or(self.answer().await?, &(default + 1).to_string())
            } else {
                self.asks(&words!("Number", "Nummer"), &(default + 1).to_string()).await?
            };
            if let Some(chosen) = answer.parse::<usize>().ok().and_then(|number| number.checked_sub(1)).filter(|chosen| *chosen < count) {
                return Ok(chosen);
            }
            self.say(&words!("A number from 1 to {count}, please.", "Bitte eine Zahl von 1 bis {count}."));
        }
    }

    pub async fn is_it(&mut self, what: &Words, default: bool) -> Done<bool> {
        loop {
            let answer = if self.is_program {
                let default = if default { "y" } else { "n" };
                self.event(&Event::Question(Question::Yes { text: self.in_words(what), default: default.to_owned() }));
                or(self.answer().await?, default)
            } else {
                let Words { en, de } = what;
                let default = if default { words!("y", "j") } else { words!("n", "n") };
                let default = if self.language == Some(Language::German) { default.de } else { default.en };
                self.asks(&words!("{en} (y/n)", "{de} (j/n)"), &default).await?
            };
            match &*answer.to_lowercase() {
                "y" | "j" | "yes" | "ja" => return Ok(true),
                "n" | "no" | "nein" => return Ok(false),
                _ => {}
            }
        }
    }
}

/// What is typed is not shown until this goes, where it is typed in a terminal.
struct Hidden(bool);

impl Hidden {
    fn new() -> Self {
        Self(std::io::stdin().is_terminal() && stty("-echo"))
    }
}

impl Drop for Hidden {
    fn drop(&mut self) {
        if self.0 {
            stty("echo");
        }
    }
}

fn stty(how: &str) -> bool {
    std::process::Command::new("stty").arg(how).status().is_ok_and(|ended| ended.success())
}

fn or(answer: String, default: &str) -> String {
    if answer.is_empty() { default.to_owned() } else { answer }
}

fn indented(text: &str) -> String {
    text.lines().map(|line| format!("    {line}\n")).collect()
}

/// A text in lines of this width, each broken at a blank. A word that is longer has a line of its own, as a link must stay whole.
fn folded(text: &str, width: usize) -> String {
    let fold = |line: &str| {
        let indent: String = line.chars().take_while(|c| *c == ' ').collect();
        let mut lines = vec![indent];
        for word in line.split_whitespace() {
            let last = lines.last_mut().expect("there is always one");
            let is_first = last.trim().is_empty();
            if !is_first && last.chars().count() + 1 + word.chars().count() > width {
                lines.push(word.to_owned());
            } else {
                last.push_str(if is_first { "" } else { " " });
                last.push_str(word);
            }
        }
        lines.join("\n")
    };
    text.split('\n').map(fold).collect::<Vec<_>>().join("\n")
}

/// A text from elsewhere without what a terminal could act on, such as an escape, or what turns the direction of a line.
pub fn harmless(text: &str) -> String {
    let is_harmful = |c: char| (c.is_control() && c != '\n') || matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    text.chars().map(|c| if c == '\t' { ' ' } else { c }).filter(|c| !is_harmful(*c)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_there_in_both_languages_with_its_values() {
        let (name, how) = ("ann", words!("a link", "einem Link"));
        assert_eq!(
            words!("{name} gets in with {how}.", "{name} kommt mit {how} herein."; how),
            Words { en: "ann gets in with a link.".into(), de: "ann kommt mit einem Link herein.".into() }
        );
    }

    #[test]
    fn a_line_is_broken_at_a_blank_and_never_within_a_word() {
        assert_eq!(folded("one two three four", 9), "one two\nthree\nfour");
        assert_eq!(folded("see https://tilee.example.org/a/long/link now", 10), "see\nhttps://tilee.example.org/a/long/link\nnow");
        assert_eq!(folded(" done\n\n    a b", 80), " done\n\n    a b");
    }

    #[test]
    fn nothing_from_elsewhere_moves_a_terminal() {
        assert_eq!(harmless("a\u{1b}[2Jb\u{202e}c\nd\t"), "a[2Jbc\nd ");
    }
}
