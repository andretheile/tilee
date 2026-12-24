//! What the hub says of a question on a phone, in the language of whom it is for. The page says the same with its own
//! catalog (`shell/src/ask-words.ts`).

use serde_json::Value;
use tilee_kit::Time;
use tilee_rules::Language::{self, De, En};
use tilee_rules::clock::{Date, Weekday, Zone, day};

use super::shown::Carried;
use super::text::{is_no, is_yes};
use super::{Ask, EVERYBODY, Ending, Entered};

/// What came of a question: "Theo said yes: Who can drive on Saturday?", or "Nobody yet: 2 said no, 1 has not answered.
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
        En if n == 1 => format!("{n} has not answered"),
        En => format!("{n} have not answered"),
        De => format!("{n} {} nicht geantwortet", has(n)),
    });
    let gone = ask.gone.filter(|n| *n > 0).map(|n| match language {
        En => format!("{n} cannot be asked"),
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
        (Entered::Changed, En) => "Not entered: the place in the tile was changed meanwhile.",
        (Entered::Changed, De) => "Nicht eingetragen: Die Stelle in der Kachel wurde inzwischen geändert.",
        (Entered::Gone, En) => "Not entered: the place in the tile is gone.",
        (Entered::Gone, De) => "Nicht eingetragen: Die Stelle in der Kachel gibt es nicht mehr.",
        (Entered::NoRight, En) => "Not entered: you may no longer change the tile.",
        (Entered::NoRight, De) => "Nicht eingetragen: Du darfst die Kachel nicht mehr ändern.",
        (Entered::Unnamed, En) => "Not entered: the tile does not have the name.",
        (Entered::Unnamed, De) => "Nicht eingetragen: Die Kachel hat den Namen nicht.",
        (Entered::Failed, En) => "Not entered: it could not be saved.",
        (Entered::Failed, De) => "Nicht eingetragen: Es konnte nicht gespeichert werden.",
    }
}

/// When a question is settled, for a sentence that begins with that: "One says yes".
pub(super) fn settled_when(need: u32, yes: &str, language: Language) -> String {
    match (language, need) {
        (En, EVERYBODY) => "Everyone has answered".to_owned(),
        (De, EVERYBODY) => "Alle geantwortet haben".to_owned(),
        (En, 1) if is_yes(yes) => "One says yes".to_owned(),
        (De, 1) if is_yes(yes) => "Jemand Ja sagt".to_owned(),
        (En, n) if is_yes(yes) => format!("{n} say yes"),
        (De, n) if is_yes(yes) => format!("{n} Ja sagen"),
        (En, 1) => format!("One says “{yes}”"),
        (De, 1) => format!("Jemand „{yes}“ sagt"),
        (En, n) => format!("{n} say “{yes}”"),
        (De, n) => format!("{n} „{yes}“ sagen"),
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
            En => " If yours is the first yes, your name is entered in the tile.",
            De => " Ist deins das erste Ja, wird dein Name in die Kachel eingetragen.",
        });
    }
    sees
}

fn is_their_name(value: &Value) -> bool {
    value == "$name" || value == "$person"
}

/// What the first yes enters: "The first yes is entered: Thursday, who = their name."
pub(super) fn enters(change: &Carried, yes: &str, language: Language) -> String {
    let said = |value: &Value| {
        let words = match value {
            value if is_their_name(value) => ("their name", "der Name"),
            Value::String(text) if text == "$today" => ("the day of the yes", "der Tag des Ja"),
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
        En if is_yes(yes) => format!("The first yes is entered: {what}."),
        En => format!("The first “{yes}” is entered: {what}."),
        De if is_yes(yes) => format!("Das erste Ja wird eingetragen: {what}."),
        De => format!("Das erste „{yes}“ wird eingetragen: {what}."),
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

/// The page says the same: both hold themselves to `hub/test/ask-words.test.ts`, from which these are.
#[cfg(test)]
mod tests {
    use serde_json::json;
    use tilee_rules::clock::moment as instant;
    use tilee_rules::item_change::{ItemChange, Word};

    use super::super::shown::tests::{ask, carried, ended};
    use super::*;

    #[test]
    fn it_says_what_came_of_a_question() {
        let (yes, no, open) = (Some(0), Some(1), None);
        let words = &["Yes", "No"];
        let with_gone = |gone, given: &[_]| Ask { gone: Some(gone), ..ended(Ending::Short, 1, words, given) };
        for (question, en, de) in [
            (ended(Ending::Settled, 1, words, &[yes, open, no]), "Theo said yes: Who can drive?", "Theo hat Ja gesagt: Who can drive?"),
            (ended(Ending::Settled, 1, &["I can", "Not me"], &[yes, open]), "Theo said “I can”: Who can drive?", "Theo hat „I can“ gesagt: Who can drive?"),
            (ended(Ending::Time, 1, words, &[no, no, open]), "Nobody yet: 2 said no, 1 has not answered.", "Noch niemand: 2 haben Nein gesagt, 1 hat nicht geantwortet."),
            (with_gone(1, &[no]), "Nobody yet: 1 said no, 1 cannot be asked.", "Noch niemand: 1 hat Nein gesagt, 1 kann nicht gefragt werden."),
            (with_gone(2, &[]), "Nobody yet: 2 cannot be asked.", "Noch niemand: 2 können nicht gefragt werden."),
            (
                ended(Ending::Time, 2, words, &[yes, no, open]),
                "1 of 2 so far: 1 said yes, 1 said no, 1 has not answered.",
                "1 von 2 bisher: 1 hat Ja gesagt, 1 hat Nein gesagt, 1 hat nicht geantwortet.",
            ),
            (
                ended(Ending::Settled, 2, words, &[yes, yes, no, open, open]),
                "Enough: 2 said yes, 1 said no, 2 have not answered.",
                "Genug: 2 haben Ja gesagt, 1 hat Nein gesagt, 2 haben nicht geantwortet.",
            ),
            (
                ended(Ending::Settled, EVERYBODY, &["Yes", "No", "Later"], &[yes, no, Some(2)]),
                "Everyone has answered: 1 said yes, 1 said no, 1 said “Later”.",
                "Alle haben geantwortet: 1 hat Ja gesagt, 1 hat Nein gesagt, 1 hat „Later“ gesagt.",
            ),
            (
                ended(Ending::Time, EVERYBODY, words, &[yes, open, open]),
                "Time is up: 1 said yes, 2 have not answered.",
                "Die Zeit ist um: 1 hat Ja gesagt, 2 haben nicht geantwortet.",
            ),
        ] {
            // Where nobody's name says it, the question stands behind it.
            let whole = |said: &str, quoted: &str| if said.ends_with('?') { said.to_owned() } else { format!("{said} {quoted}") };
            assert_eq!([outcome(&question, En), outcome(&question, De)], [whole(en, "“Who can drive?”"), whole(de, "„Who can drive?“")]);
        }
    }

    #[test]
    fn it_says_what_became_of_the_change() {
        for (entered, en, de) in [
            (Entered::Made, "Entered in the tile.", "In die Kachel eingetragen."),
            (Entered::Changed, "Not entered: the place in the tile was changed meanwhile.", "Nicht eingetragen: Die Stelle in der Kachel wurde inzwischen geändert."),
            (Entered::Gone, "Not entered: the place in the tile is gone.", "Nicht eingetragen: Die Stelle in der Kachel gibt es nicht mehr."),
            (Entered::NoRight, "Not entered: you may no longer change the tile.", "Nicht eingetragen: Du darfst die Kachel nicht mehr ändern."),
            (Entered::Unnamed, "Not entered: the tile does not have the name.", "Nicht eingetragen: Die Kachel hat den Namen nicht."),
            (Entered::Failed, "Not entered: it could not be saved.", "Nicht eingetragen: Es konnte nicht gespeichert werden."),
        ] {
            let question = Ask { entered: Some(entered), ..ended(Ending::Settled, 1, &["Yes", "No"], &[Some(0)]) };
            assert_eq!([outcome(&question, En), outcome(&question, De)], [format!("Theo said yes: Who can drive? {en}"), format!("Theo hat Ja gesagt: Who can drive? {de}")]);
        }
    }

    #[test]
    fn it_says_when_a_question_is_settled() {
        let all = |yes, language| [1, 2, EVERYBODY].map(|need| settled_when(need, yes, language));
        assert_eq!(all("Yes", En), ["One says yes", "2 say yes", "Everyone has answered"]);
        assert_eq!(all("Ja", De), ["Jemand Ja sagt", "2 Ja sagen", "Alle geantwortet haben"]);
        assert_eq!(all("I can", En), ["One says “I can”", "2 say “I can”", "Everyone has answered"]);
        assert_eq!(all("I can", De), ["Jemand „I can“ sagt", "2 „I can“ sagen", "Alle geantwortet haben"]);
    }

    #[test]
    fn it_says_what_a_yes_enters() {
        let entered = |set: Value, item: &str, yes, language| {
            let change = ItemChange::read(&json!({ "list": "days", "id": "thu", "set": set }), &[Word::Name, Word::Person, Word::Today]).unwrap();
            enters(&carried(&change, item), yes, language)
        };
        let words = json!({ "who": "$name", "by": "$person", "on": "$today", "text": "With the van", "seats": 4 });
        let values = json!({ "done": true, "open": false, "note": "", "gone": null });
        assert_eq!(
            [entered(words.clone(), "2027-01-07", "Yes", En), entered(values.clone(), "Friday", "Yes", En)],
            [
                "The first yes is entered: Thursday 7 January, who = their name, by = their name, on = the day of the yes, text = With the van, seats = 4.",
                "The first yes is entered: Friday, done = yes, open = no, note = empty, gone = empty."
            ]
        );
        assert_eq!(
            [entered(words, "2027-01-07", "Ja", De), entered(values, "Friday", "Ja", De)],
            [
                "Das erste Ja wird eingetragen: Donnerstag, 7. Januar, who = der Name, by = der Name, on = der Tag des Ja, text = With the van, seats = 4.",
                "Das erste Ja wird eingetragen: Friday, done = ja, open = nein, note = leer, gone = leer."
            ]
        );
        assert_eq!(entered(json!({ "day": "2027-03-09" }), "", "I can", En), "The first “I can” is entered: day = Tuesday 9 March.");
        assert_eq!(entered(json!({ "day": "2027-03-09" }), "", "I can", De), "Das erste „I can“ wird eingetragen: day = Dienstag, 9. März.");
    }

    #[test]
    fn it_says_who_sees_an_answer() {
        let by_theo = Ask { asker: "Theo".into(), by_owner: false, ..ask() };
        let own = Ask { address: "rides".into(), ..by_theo.clone() };
        for (question, en, de) in [
            (ask(), "Anna sees your answer.", "Anna sieht deine Antwort."),
            (by_theo, "Theo and Anna see your answer.", "Theo und Anna sehen deine Antwort."),
            (own, "Theo sees your answer.", "Theo sieht deine Antwort."),
        ] {
            assert_eq!([En, De].map(|language| who_sees(&question, &question.asker, &question.owner, language)), [en, de]);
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
