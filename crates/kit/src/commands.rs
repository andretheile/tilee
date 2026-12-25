//! What an operator has the hub do on the server itself: `tilee-hub admin <command>`.
//!
//! That is a process of its own with the same [`Kit`], so it works beside the running hub and also while that is stopped. An
//! area gives its commands as it gives its routes:
//!
//! ```
//! use tilee_kit::{Commands, Failed, Order};
//!
//! pub fn commands() -> Commands {
//!     Commands::new().at("sign-out <handle>", "End every session of an account.", sign_out)
//! }
//!
//! async fn sign_out(order: Order) -> Result<(), Failed> {
//!     let account = order.account().await?;
//!     order.say(format!("Every session of \"{}\" has ended.", account.handle));
//!     Ok(())
//! }
//! ```

use std::fmt::Display;
use std::io;
use std::pin::Pin;
use std::sync::Arc;

use tilee_rules::addresses::Handle;
use tilee_rules::text::{is_hidden, spaced};
use tilee_storage::Profile;

use crate::Kit;
use crate::refusal::Refusal;
use crate::settings::{Env, Wrong};

/// Where a command is given, and where what it says goes.
pub trait Console: Send + Sync {
    /// A line of what was asked for and nothing else, as a script may read it.
    fn out(&self, line: String);
    /// A line for the person who gave the command.
    fn say(&self, line: String);
    /// What comes on standard input, up to `most` bytes and one more, by which it is known that there is more.
    fn read(&self, most: u64) -> io::Result<Vec<u8>>;
    /// The next line that somebody types there, once they are done with it, up to `most` bytes. A console that says nothing
    /// else has all of standard input already.
    fn line(&self, most: u64) -> io::Result<Vec<u8>> {
        let mut read = self.read(most)?;
        read.truncate(read.iter().position(|byte| *byte == b'\n').unwrap_or(read.len()));
        Ok(read)
    }
}

/// Why a command did not do what it was given for.
#[derive(Debug)]
pub enum Failed {
    /// It was not given as it is to be: this is what was wrong with it.
    Misgiven(String),
    /// This is why.
    Because(String),
    /// It is said already, and a script knows it by this exit code.
    With(u8),
}

impl Failed {
    pub fn because(why: impl Into<String>) -> Self {
        Self::Because(why.into())
    }
}

impl From<Refusal> for Failed {
    fn from(refusal: Refusal) -> Self {
        Self::Because(format!("{refusal:#}"))
    }
}

type Does = Arc<dyn Fn(Order) -> Pin<Box<dyn Future<Output = Result<(), Failed>> + Send>> + Send + Sync>;

/// The commands of an area.
#[derive(Default)]
pub struct Commands(Vec<Command>);

#[derive(Clone)]
struct Command {
    usage: &'static str,
    about: &'static str,
    does: Does,
}

impl Command {
    /// The words that name it.
    fn name(&self) -> impl Iterator<Item = &'static str> {
        self.usage.split(' ').take_while(|word| word.starts_with(|c: char| c.is_ascii_lowercase()))
    }

    fn is_named(&self, words: &[String]) -> bool {
        self.name().count() <= words.len() && self.name().zip(words).all(|(name, word)| name == word)
    }

    /// As the help has it: what it does stands beside it, or below it when it is long.
    fn help(&self) -> String {
        const BESIDE: usize = 31;
        const WIDTH: usize = 100;
        let mut lines = vec![format!("  {}", self.usage)];
        if lines[0].len() + 2 > BESIDE {
            lines.push(String::new());
        }
        for word in self.about.split_whitespace() {
            let line = lines.last_mut().expect("there is one");
            let begins = line.len() <= BESIDE;
            if !begins && line.len() + 1 + word.len() > WIDTH {
                lines.push(format!("{:BESIDE$}{word}", ""));
            } else if begins {
                *line = format!("{line:<BESIDE$}{word}");
            } else {
                line.push(' ');
                line.push_str(word);
            }
        }
        lines.join("\n")
    }
}

impl Commands {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a command. `usage` is its name and what it takes, `sleep <handle> [--anyway]`, and `about` says what it does.
    #[must_use]
    pub fn at<F>(mut self, usage: &'static str, about: &'static str, does: impl Fn(Order) -> F + Send + Sync + 'static) -> Self
    where
        F: Future<Output = Result<(), Failed>> + Send + 'static,
    {
        self.0.push(Command { usage, about, does: Arc::new(move |order| Box::pin(does(order))) });
        self
    }

    #[must_use]
    pub fn and(mut self, others: Self) -> Self {
        self.0.extend(others.0);
        self
    }

    /// Does what `words` say, and gives the exit code: 0 when it is done, 1 when it could not be, 2 when it was not
    /// understood. `open` gives the hub that they are for, once it is needed.
    pub async fn run(&self, words: &[String], env: &Env, console: Arc<dyn Console>, open: impl FnOnce() -> Result<Arc<Kit>, Wrong>) -> u8 {
        match words.first().map(String::as_str) {
            None => {
                console.say(self.help());
                return 2;
            }
            Some("help" | "--help" | "-h") => {
                console.out(self.help());
                return 0;
            }
            Some(_) => {}
        }
        // `galleries fetch` is another command than `galleries`.
        let Some(command) = self.0.iter().filter(|command| command.is_named(words)).max_by_key(|command| command.name().count()) else {
            console.say(format!("unknown command \"{}\"\n\n{}", words[0], self.help()));
            return 2;
        };
        let kit = match open() {
            Ok(kit) => kit,
            Err(Wrong(why)) => {
                console.say(format!("Configuration error: {why}"));
                return 1;
            }
        };
        if kit.settings.is_local() {
            console.say("Failed: a hub without accounts (MODE=local) has nothing to administer".into());
            return 1;
        }
        let words = words[command.name().count()..].to_vec();
        let done = (command.does)(Order { kit: Arc::clone(&kit), env: env.clone(), usage: command.usage, words, console: Arc::clone(&console) }).await;
        kit.close().await;
        match done {
            Ok(()) => 0,
            Err(Failed::Misgiven(what)) => {
                console.say(format!("{what}\n\nUsage: {ADMIN} {}", command.usage));
                2
            }
            Err(Failed::Because(why)) => {
                console.say(format!("Failed: {why}"));
                1
            }
            Err(Failed::With(code)) => code,
        }
    }

    fn help(&self) -> String {
        let all: Vec<_> = self.0.iter().map(Command::help).collect();
        format!("Usage: {ADMIN} <command>\n\n{}\n\nIt reads the settings of the hub. Exit codes: 0 done, 1 failed, 2 not understood.", all.join("\n"))
    }
}

const ADMIN: &str = "tilee-hub admin";

/// A command as somebody gave it.
pub struct Order {
    pub kit: Arc<Kit>,
    pub env: Env,
    usage: &'static str,
    words: Vec<String>,
    console: Arc<dyn Console>,
}

impl Order {
    /// Says what was asked for, and nothing else, as a script may read it.
    pub fn out(&self, line: impl Display) {
        self.console.out(line.to_string());
    }

    /// Says something to the person who gave the command.
    pub fn say(&self, line: impl Display) {
        self.console.say(line.to_string());
    }

    /// What comes on standard input; `None` when it is more than `most` bytes.
    pub fn read(&self, most: u64) -> Result<Option<Vec<u8>>, Failed> {
        let read = self.console.read(most).map_err(|error| Failed::Because(format!("standard input cannot be read: {error}")))?;
        Ok((read.len() as u64 <= most).then_some(read))
    }

    /// What somebody answers to a question: the next line on standard input.
    pub fn line(&self) -> Result<String, Failed> {
        let line = self.console.line(200).map_err(|error| Failed::Because(format!("standard input cannot be read: {error}")))?;
        Ok(String::from_utf8_lossy(&line).trim().to_owned())
    }

    /// Whether a switch such as `--anyway` was given. It is taken out of what is left.
    pub fn takes(&mut self, switch: &str) -> bool {
        let before = self.words.len();
        self.words.retain(|word| word != switch);
        self.words.len() < before
    }

    /// What was given after a name such as `--note`. Both are taken out of what is left.
    pub fn value(&mut self, name: &str) -> Result<Option<String>, Failed> {
        let Some(at) = self.words.iter().position(|word| word == name) else { return Ok(None) };
        if at + 1 == self.words.len() || self.words[at + 2..].iter().any(|word| word == name) {
            return Err(Failed::Misgiven(format!("{name} is given once, with a value after it")));
        }
        self.words.remove(at);
        Ok(Some(self.words.remove(at)))
    }

    /// What is left, when it is so many words and none of them is a switch.
    pub fn words<const N: usize>(&self) -> Result<[&str; N], Failed> {
        if let Some(switch) = self.words.iter().find(|word| word.starts_with("--")) {
            return Err(Failed::Misgiven(format!("it does not know {switch}")));
        }
        let words: Vec<_> = self.words.iter().map(String::as_str).collect();
        words.try_into().map_err(|_| Failed::Misgiven(format!("it is given as: {}", self.usage)))
    }

    /// The handle that is the one word left.
    pub fn handle(&self) -> Result<Handle, Failed> {
        let [word] = self.words()?;
        handle(word)
    }

    /// The account of the handle that is the one word left.
    pub async fn account(&self) -> Result<Profile, Failed> {
        let [word] = self.words()?;
        self.account_of(word).await
    }

    /// The account of a handle that was given among other words.
    pub async fn account_of(&self, word: &str) -> Result<Profile, Failed> {
        let handle = handle(word)?;
        let of = handle.clone();
        let account = self.kit.look_at_all(move |everyone| Ok(everyone.called(&of)?)).await?;
        account.ok_or_else(|| Failed::Because(format!("there is no user \"{handle}\"")))
    }
}

fn handle(word: &str) -> Result<Handle, Failed> {
    let typed = word.trim().trim_start_matches('@').to_lowercase();
    Handle::try_from(typed.as_str()).map_err(|_| Failed::Because(format!("\"{word}\" is not a handle")))
}

/// Rows for whoever gave the command, a line each, in columns that are as wide as the widest cell of each. A terminal does
/// nothing but show them, whatever stands in them.
#[must_use]
pub fn columns<const N: usize>(rows: &[[String; N]]) -> Vec<String> {
    let rows: Vec<_> = rows.iter().map(|row| row.each_ref().map(|cell| spaced(cell, is_hidden))).collect();
    let widths: [usize; N] = std::array::from_fn(|at| rows.iter().map(|row| row[at].chars().count()).max().unwrap_or_default());
    let line = |row: &[String; N]| row.iter().zip(widths).map(|(cell, width)| format!("{cell:width$}")).collect::<Vec<_>>().join("  ").trim_end().to_owned();
    rows.iter().map(line).collect()
}

/// A moment as it is stored, for the one who gave the command; `never` without one.
#[must_use]
pub fn moment(at: Option<&str>) -> String {
    let Some(at) = at else { return "never".to_owned() };
    let seconds = at.split_once('.').map_or(at, |(seconds, _)| seconds);
    format!("{}Z", seconds.trim_end_matches('Z').replace('T', " "))
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::{Clock, Log, Tuning};

    #[derive(Default)]
    struct Said(Mutex<Vec<String>>);

    impl Console for Said {
        fn out(&self, line: String) {
            self.0.lock().unwrap().push(format!("out: {line}"));
        }

        fn say(&self, line: String) {
            self.0.lock().unwrap().push(format!("say: {line}"));
        }

        fn read(&self, most: u64) -> io::Result<Vec<u8>> {
            let input = b" 123\n5";
            Ok(input[..input.len().min(most as usize + 1)].to_vec())
        }
    }

    fn commands() -> Commands {
        let lists = Commands::new().at("tiles", "List the tiles.", async |order: Order| {
            let [] = order.words()?;
            order.out("todo");
            Ok(())
        });
        let hides = Commands::new()
            .at(
                "tiles hide <tile> [--anyway] [--note <text>]",
                "Hide a tile from everybody who has it, at once, and note why it was done for whoever asks for it later on.",
                async |mut order: Order| {
                    let (anyway, note) = (order.takes("--anyway"), order.value("--note")?);
                    let [tile] = order.words()?;
                    order.out(format!("{tile} {anyway} {note:?}"));
                    Err(Failed::With(3))
                },
            )
            .at("read", "Read what comes in.", async |order: Order| {
                order.out(format!("{:?} {:?}", order.read(6)?.map(|read| read.len()), order.read(5)?));
                Ok(())
            })
            .at("asks", "Ask something.", async |order: Order| {
                order.out(format!("{:?}", order.line()?));
                Ok(())
            })
            .at("who <handle>", "Say who somebody is.", async |order: Order| {
                order.out(order.account().await?.name);
                Ok(())
            });
        lists.and(hides)
    }

    async fn run(mode: &str, words: &[&str]) -> (u8, String) {
        let data = tempfile::tempdir().unwrap();
        let env: Env = [("MODE", mode), ("DATA_DIR", data.path().to_str().unwrap())].into_iter().collect();
        let (said, words): (_, Vec<_>) = (Arc::new(Said::default()), words.iter().map(|&word| word.to_owned()).collect());
        let console: Arc<dyn Console> = Arc::<Said>::clone(&said);
        let open = || Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ())));
        let code = commands().run(&words, &env, console, open).await;
        let said = said.0.lock().unwrap().join("\n");
        (code, said)
    }

    #[tokio::test]
    async fn a_command_gets_what_it_was_given() {
        assert_eq!(run("server", &["tiles"]).await, (0, "out: todo".into()));
        assert_eq!(run("server", &["tiles", "hide", "--note", "too loud", "todo", "--anyway"]).await, (3, "out: todo true Some(\"too loud\")".into()));
        assert_eq!(run("server", &["read"]).await, (0, "out: Some(6) None".into()));
        assert_eq!(run("server", &["asks"]).await, (0, "out: \"123\"".into()));
        assert_eq!(run("server", &["who", " @Ann"]).await, (1, "say: Failed: there is no user \"ann\"".into()));
        assert_eq!(run("local", &["tiles"]).await, (1, "say: Failed: a hub without accounts (MODE=local) has nothing to administer".into()));
        assert_eq!(run("cloud", &["tiles"]).await, (1, "say: Configuration error: MODE must be \"local\" or \"server\", got \"cloud\"".into()));
    }

    #[test]
    fn rows_stand_in_columns() {
        let rows = [["ID", "NAME", ""], ["1", "Zoë\u{1b}[2J", ""], ["23", "", "yes"]].map(|row| row.map(str::to_owned));
        assert_eq!(columns(&rows), ["ID  NAME", "1   Zoë [2J", "23           yes"]);
    }

    #[test]
    fn a_moment_is_easy_to_read() {
        assert_eq!([moment(Some("2026-12-24T07:50:34.123Z")), moment(Some("2026-12-24T07:50:34Z")), moment(None)], ["2026-12-24 07:50:34Z", "2026-12-24 07:50:34Z", "never"]);
    }

    #[tokio::test]
    async fn one_that_is_not_understood_is_explained() {
        let hide = "Usage: tilee-hub admin tiles hide <tile> [--anyway] [--note <text>]";
        for (words, why) in [
            (&["tiles", "hide"][..], "it is given as: tiles hide <tile> [--anyway] [--note <text>]"),
            (&["tiles", "hide", "todo", "--now"], "it does not know --now"),
            (&["tiles", "hide", "todo", "--note"], "--note is given once, with a value after it"),
        ] {
            assert_eq!(run("server", words).await, (2, format!("say: {why}\n\n{hide}")));
        }
        let help = "Usage: tilee-hub admin <command>

  tiles                        List the tiles.
  tiles hide <tile> [--anyway] [--note <text>]
                               Hide a tile from everybody who has it, at once, and note why it was
                               done for whoever asks for it later on.
  read                         Read what comes in.
  asks                         Ask something.
  who <handle>                 Say who somebody is.

It reads the settings of the hub. Exit codes: 0 done, 1 failed, 2 not understood.";
        // Neither needs a hub.
        assert_eq!(run("cloud", &["--help"]).await, (0, format!("out: {help}")));
        assert_eq!(run("cloud", &["hide"]).await, (2, format!("say: unknown command \"hide\"\n\n{help}")));
        assert_eq!(run("cloud", &[]).await, (2, format!("say: {help}")));
    }
}
