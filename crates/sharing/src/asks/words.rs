//! What the hub says of a question on a phone, in the language of whom it is for. The page says the same with its own
//! catalog (`shell/src/sharing/ask-words.ts`).

use serde_json::Value;
use tilee_kit::Time;
use tilee_rules::Language::{self, De, En};
use tilee_rules::clock::{Date, Weekday, Zone, day};

use super::shown::Carried;
use super::text::{is_no, is_yes};
use super::{Ask, EVERYBODY, Ending, Entered};

/// What came of a question: "Theo said yes: Who can drive on Saturday?", or "Nobody yet: 2 said no, 1 hasn’t answered.
/// “Who can drive on Saturday?”".
pub(super) fn outcome(ask: &Ask, language: Language) -> String {
    let entered = ask.entered.map(|entered| format!(" {}", became(entered, language))).unwrap_or_default();
    let text = &ask.text;
    let is_settled = ask.ending == Some(Ending::Settled);
    let first = ask.people.iter().flatten().find(|person| person.answer == Some(0));
    if let Some(first) = first.filter(|_| is_settled && ask.need == 1) {
        let (name, answer) = (&first.name, &ask.answers[0]);
        let said = match language {
            En if is_yes(answer) => format!("{name} said yes"),
            En => format!("{name} said “{answer}”"),
            De if is_yes(answer) => format!("{name} hat Ja gesagt"),
            De => format!("{name} hat „{answer}“ gesagt"),
        };
        return format!("{said}: {text}{entered}");
    }
    let (tally, yes, need) = (tally(ask, language), ask.counts.first().copied().unwrap_or_default(), ask.need);
    let outcome = match (language, is_settled) {
        (En, true) if need == EVERYBODY => format!("Everyone has answered: {tally}."),
        (De, true) if need == EVERYBODY => format!("Alle haben geantwortet: {tally}."),
        (En, false) if need == EVERYBODY => format!("Time is up: {tally}."),
        (De, false) if need == EVERYBODY => format!("Die Zeit ist um: {tally}."),
        (En, true) => format!("Enough: {tally}."),
        (De, true) => format!("Genug: {tally}."),
        (En, false) if yes == 0 => format!("Nobody yet: {tally}."),
        (De, false) if yes == 0 => format!("Noch niemand: {tally}."),
        (En, false) => format!("{yes} of {need} so far: {tally}."),
        (De, false) => format!("{yes} von {need} bisher: {tally}."),
    };
    match language {
        En => format!("{outcome} “{text}”{entered}"),
        De => format!("{outcome} „{text}“{entered}"),
    }
}

/// How many gave each answer, and how many none.
fn tally(ask: &Ask, language: Language) -> String {
    let has = |n: usize| if n == 1 { "hat" } else { "haben" };
    let answers = ask.answers.iter().zip(&ask.counts).enumerate().filter(|(_, (_, n))| **n > 0).map(|(i, (answer, &n))| match language {
        En if i == 0 && is_yes(answer) => format!("{n} said yes"),
        En if is_no(answer) => format!("{n} said no"),
        En => format!("{n} said “{answer}”"),
        De if i == 0 && is_yes(answer) => format!("{n} {} Ja gesagt", has(n)),
        De if is_no(answer) => format!("{n} {} Nein gesagt", has(n)),
        De => format!("{n} {} „{answer}“ gesagt", has(n)),
    });
    let silent = Some(ask.asked.saturating_sub(ask.counts.iter().sum())).filter(|n| *n > 0).map(|n| match language {
        En if n == 1 => format!("{n} hasn’t answered"),
        En => format!("{n} haven’t answered"),
        De => format!("{n} {} nicht geantwortet", has(n)),
    });
    let gone = ask.gone.filter(|n| *n > 0).map(|n| match language {
        En => format!("{n} can’t be asked"),
        De if n == 1 => format!("{n} kann nicht gefragt werden"),
        De => format!("{n} können nicht gefragt werden"),
    });
    answers.chain(silent).chain(gone).collect::<Vec<_>>().join(", ")
}

/// What became of the change that the question carried.
fn became(entered: Entered, language: Language) -> &'static str {
    match (entered, language) {
        (Entered::Made, En) => "Entered in the tile.",
        (Entered::Made, De) => "In die Kachel eingetragen.",
        (Entered::Changed, En) => "Not in the tile: somebody changed the place for it meanwhile.",
        (Entered::Changed, De) => "Nicht eingetragen: Die Stelle in der Kachel wurde inzwischen geändert.",
        (Entered::Gone, En) => "Not in the tile: the place for it is gone.",
        (Entered::Gone, De) => "Nicht eingetragen: Die Stelle in der Kachel gibt es nicht mehr.",
        (Entered::NoRight, En) => "Not in the tile: you may no longer change the tile.",
        (Entered::NoRight, De) => "Nicht eingetragen: Du darfst die Kachel nicht mehr ändern.",
        (Entered::Unnamed, En) => "Not in the tile: the tile doesn’t have the name.",
        (Entered::Unnamed, De) => "Nicht eingetragen: Die Kachel hat den Namen nicht.",
        (Entered::Failed, En) => "Not in the tile: it couldn’t be saved.",
        (Entered::Failed, De) => "Nicht eingetragen: Es konnte nicht gespeichert werden.",
    }
}

/// When a question is settled, for a sentence that begins with that: "As soon as one person says yes".
pub(super) fn settled_when(need: u32, yes: &str, language: Language) -> String {
    match (language, need) {
        (En, EVERYBODY) => "When everyone has answered".to_owned(),
        (De, EVERYBODY) => "Wenn alle geantwortet haben".to_owned(),
        (En, 1) if is_yes(yes) => "As soon as one person says yes".to_owned(),
        (De, 1) if is_yes(yes) => "Sobald jemand Ja sagt".to_owned(),
        (En, n) if is_yes(yes) => format!("As soon as {n} people say yes"),
        (De, n) if is_yes(yes) => format!("Sobald {n} Leute Ja sagen"),
        (En, 1) => format!("As soon as one person says “{yes}”"),
        (De, 1) => format!("Sobald jemand „{yes}“ sagt"),
        (En, n) => format!("As soon as {n} people say “{yes}”"),
        (De, n) => format!("Sobald {n} Leute „{yes}“ sagen"),
    }
}

/// Who gets to know the answer of whoever is asked, for them; and whether their yes enters their name. `asker` and `owner`
/// are the names as they are to stand there.
pub(super) fn who_sees(ask: &Ask, asker: &str, owner: &str, language: Language) -> String {
    let mut sees = match language {
        En if ask.by_owner || ask.is_own() => format!("{asker} sees your answer."),
        En => format!("{asker} and {owner} see your answer."),
        De if ask.by_owner || ask.is_own() => format!("{asker} sieht deine Antwort."),
        De => format!("{asker} und {owner} sehen deine Antwort."),
    };
    if ask.change.iter().flat_map(|change| &change.values).any(|(_, value)| is_their_name(value)) {
        sees.push_str(match language {
            En => " If you’re the first to say yes, your name goes into the tile.",
            De => " Wenn du als Erstes Ja sagst, kommt dein Name in die Kachel.",
        });
    }
    sees
}

fn is_their_name(value: &Value) -> bool {
    value == "$name" || value == "$person"
}

/// What the first yes enters: "The first “yes” goes into the tile: Thursday, who = their name."
pub(super) fn enters(change: &Carried, yes: &str, language: Language) -> String {
    let said = |value: &Value| {
        let words = match value {
            value if is_their_name(value) => ("their name", "der Name"),
            Value::String(text) if text == "$today" => ("the day somebody says yes", "der Tag, an dem jemand Ja sagt"),
            Value::Bool(true) => ("yes", "ja"),
            Value::Bool(false) => ("no", "nein"),
            Value::Null => ("empty", "leer"),
            Value::String(text) if text.is_empty() => ("empty", "leer"),
            Value::String(text) => return readable(text, language),
            other => return tilee_rules::json::stringify(other),
        };
        if language == En { words.0 } else { words.1 }.to_owned()
    };
    let item = Some(readable(&change.item, language)).filter(|item| !item.is_empty());
    let what = item.into_iter().chain(change.values.iter().map(|(key, value)| format!("{key} = {}", said(value)))).collect::<Vec<_>>().join(", ");
    match language {
        En if is_yes(yes) => format!("The first “yes” goes into the tile: {what}."),
        En => format!("The first “{yes}” goes into the tile: {what}."),
        De if is_yes(yes) => format!("Das erste „Ja“ kommt in die Kachel: {what}."),
        De => format!("Das erste „{yes}“ kommt in die Kachel: {what}."),
    }
}

/// A text out of a tile as a person reads it: a day by its weekday, "Thursday 7 January".
fn readable(text: &str, language: Language) -> String {
    let Some(day) = day(text) else { return text.to_owned() };
    let (weekday, month) = names(day);
    match language {
        En => format!("{} {} {}", weekday[0], day.day(), month[0]),
        De => format!("{}, {}. {}", weekday[1], day.day(), month[1]),
    }
}

/// A moment on somebody's clock: "Sat 26 Dec, 18:00".
pub(super) fn moment(at: Time, zone: &Zone, language: Language) -> String {
    let wall = zone.wall(at.0);
    let (weekday, month) = names(wall.date());
    let (day, time) = (wall.day(), wall.strftime("%H:%M"));
    match language {
        En => format!("{} {day} {}, {time}", &weekday[0][..3], month[2]),
        De => format!("{}., {day}. {}, {time}", &weekday[1][..2], month[3]),
    }
}

/// The names of the day of the week, in English and in German; and those of the month, then its short ones.
fn names(day: Date) -> ([&'static str; 2], [&'static str; 4]) {
    let weekday = match Weekday::of(day) {
        Weekday::Mon => ["Monday", "Montag"],
        Weekday::Tue => ["Tuesday", "Dienstag"],
        Weekday::Wed => ["Wednesday", "Mittwoch"],
        Weekday::Thu => ["Thursday", "Donnerstag"],
        Weekday::Fri => ["Friday", "Freitag"],
        Weekday::Sat => ["Saturday", "Samstag"],
        Weekday::Sun => ["Sunday", "Sonntag"],
    };
    let month = match day.month() {
        1 => ["January", "Januar", "Jan", "Jan."],
        2 => ["February", "Februar", "Feb", "Feb."],
        3 => ["March", "März", "Mar", "März"],
        4 => ["April", "April", "Apr", "Apr."],
        5 => ["May", "Mai", "May", "Mai"],
        6 => ["June", "Juni", "Jun", "Juni"],
        7 => ["July", "Juli", "Jul", "Juli"],
        8 => ["August", "August", "Aug", "Aug."],
        9 => ["September", "September", "Sept", "Sept."],
        10 => ["October", "Oktober", "Oct", "Okt."],
        11 => ["November", "November", "Nov", "Nov."],
        _ => ["December", "Dezember", "Dec", "Dez."],
    };
    (weekday, month)
}

/// The page says the same: both hold themselves to `docs/test-vectors/ask-words.json`.
#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use tilee_rules::clock::moment as instant;
    use tilee_rules::item_change::{ItemChange, Word};

    use super::super::shown::tests::{ask, carried, ended};
    use super::*;

    #[derive(Deserialize)]
    struct Cases {
        outcomes: Vec<Said<Outcome>>,
        settled: Vec<Said<Settled>>,
        enters: Vec<Said<Enters>>,
        sees: Vec<Said<Sees>>,
    }

    /// A case, and what is said of it in either language.
    #[derive(Deserialize)]
    struct Said<T> {
        #[serde(flatten)]
        of: T,
        en: String,
        de: String,
    }

    impl<T> Said<T> {
        fn holds(&self, say: impl Fn(&T, Language) -> String) {
            assert_eq!([En, De].map(|language| say(&self.of, language)), [self.en.as_str(), &self.de]);
        }
    }

    #[derive(Deserialize)]
    struct Outcome {
        ending: Ending,
        need: u32,
        answers: Vec<String>,
        given: Vec<Option<usize>>,
        gone: usize,
        entered: Option<Entered>,
    }

    #[derive(Deserialize)]
    struct Settled {
        need: u32,
        yes: String,
    }

    #[derive(Deserialize)]
    struct Enters {
        item: String,
        values: Vec<(String, Value)>,
        yes: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Sees {
        asker: String,
        by_owner: bool,
        #[serde(rename = "ref")]
        address: String,
    }

    #[test]
    fn it_says_what_the_page_says() {
        let cases: Cases = serde_json::from_str(include_str!("../../../../docs/test-vectors/ask-words.json")).unwrap();
        for case in cases.outcomes {
            case.holds(|Outcome { ending, need, answers, given, gone, entered }, language| {
                let answers: Vec<_> = answers.iter().map(String::as_str).collect();
                outcome(&Ask { gone: Some(*gone), entered: *entered, ..ended(*ending, *need, &answers, given) }, language)
            });
        }
        for case in cases.settled {
            case.holds(|Settled { need, yes }, language| settled_when(*need, yes, language));
        }
        for case in cases.enters {
            case.holds(|Enters { item, values, yes }, language| {
                let set: serde_json::Map<_, _> = values.iter().cloned().collect();
                let change = ItemChange::read(&serde_json::json!({ "list": "days", "id": "thu", "set": set }), &[Word::Name, Word::Person, Word::Today]).unwrap();
                enters(&carried(&change, item), yes, language)
            });
        }
        for case in cases.sees {
            case.holds(|Sees { asker, by_owner, address }, language| {
                let question = Ask { asker: asker.clone(), by_owner: *by_owner, address: address.clone(), ..ask() };
                who_sees(&question, &question.asker, &question.owner, language)
            });
        }
    }

    #[test]
    fn it_says_a_moment_on_somebodys_clock() {
        let berlin = Zone::named("Europe/Berlin").unwrap();
        let said = |at: &str, language| moment(Time(instant(at).unwrap()), &berlin, language);
        assert_eq!([said("2027-01-06T17:00:00Z", En), said("2027-01-06T17:00:00Z", De)], ["Wed 6 Jan, 18:00", "Mi., 6. Jan., 18:00"]);
        assert_eq!([said("2027-09-30T23:05:00Z", En), said("2027-03-01T08:00:00Z", De)], ["Fri 1 Oct, 01:05", "Mo., 1. März, 09:00"]);
    }
}
