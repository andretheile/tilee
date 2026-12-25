//! What an operator does about the gallery on the server itself. What others wrote is printed with its control characters
//! written out, so that it does nothing to the terminal.

mod followed;
mod library;
mod mirror;

use std::fmt::Display;

use tilee_kit::settings::Wrong;
use tilee_kit::{Commands, Failed, Order};

use crate::followed::LeftOut;
use crate::takedowns::{Down, Subject, lift, take_down};

pub fn commands() -> Commands {
    library::commands().and(mirror::commands()).and(followed::commands())
}

/// Takes something down, and says it when that could not be noted.
async fn takes_down(order: &Order, subject: Subject) -> Result<Down, Failed> {
    let down = take_down(&order.kit, subject).await?;
    if let Some(unnoted) = &down.unnoted {
        order.say(unnoted);
    }
    Ok(down)
}

async fn lifts(order: &Order, subject: Subject) -> Result<Vec<Subject>, Failed> {
    Ok(lift(&order.kit, subject).await?)
}

fn wrong(Wrong(why): Wrong) -> Failed {
    Failed::Because(why)
}

/// What is said behind a line, in brackets: `  [HIDDEN; project garmin]`.
fn marks(marks: impl IntoIterator<Item = Option<String>>) -> String {
    let marks: Vec<_> = marks.into_iter().flatten().collect();
    if marks.is_empty() { String::new() } else { format!("  [{}]", marks.join("; ")) }
}

/// A mark that is there or not.
fn mark(is: bool, mark: &str) -> Option<String> {
    is.then(|| mark.to_owned())
}

/// The mark of what has a script: whom that asks.
fn script(has_script: bool, contacts: &[String]) -> Option<String> {
    has_script.then(|| format!("script, contacts {}", or(contacts, " ", "nothing it names")))
}

/// Why nobody is shown an idea because of its project.
fn left_out(why: LeftOut, project: &str) -> String {
    let why = match why {
        LeftOut::Hidden => "is hidden",
        LeftOut::Failed => "failed its check",
        LeftOut::Missing => "is not in its gallery",
    };
    format!("its project {project} {why}")
}

/// All of some, or else this.
fn or<T: Display>(all: &[T], between: &str, none: &str) -> String {
    if all.is_empty() { none.to_owned() } else { all.iter().map(T::to_string).collect::<Vec<_>>().join(between) }
}

/// `1 idea`, `2 ideas`.
fn count(of: usize, one: &str, more: &str) -> String {
    format!("{of} {}", if of == 1 { one } else { more })
}
