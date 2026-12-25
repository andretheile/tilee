//! "The rest" that a match has to stand out from: a fixed set of short texts of tiles as boards typically
//! have them, in English and German, the same for every account and every server. How high a request scores
//! against them says how high it scores against anything, which a long request does. The set is ours and
//! public, so nothing of anybody's tiles goes into the rule, and the rule is the same on a board of three
//! tiles as on one of a hundred. It was chosen by measuring.

use crate::text::document;

/// Title and description of each. Changing one changes the rule: measure again.
const TEXTS: [(&str, &str); 32] = [
    ("Clock", "The current time and date, large"),
    ("Weather", "Temperature, rain and wind for today and the next days"),
    ("Todo", "A list of tasks to tick off"),
    ("Calendar", "Upcoming appointments from the calendar"),
    ("Notes", "Short notes typed into the tile"),
    ("Shopping list", "Things to buy, grouped by shop"),
    ("Habits", "Daily habits with streaks"),
    ("Budget", "Spending this month by category against a budget"),
    ("Steps", "Steps walked today and this week from the phone"),
    ("News", "Headlines from news sites with links"),
    ("Countdown", "Days left until an event"),
    ("Timer", "A timer that counts down and rings"),
    ("Quote", "A quote that changes every day"),
    ("Photos", "Pictures that change every minute"),
    ("Departures", "The next trains and buses from a stop"),
    ("Stocks", "Share prices and the change today"),
    ("Wetter", "Temperatur, Regen und Wind für heute und die nächsten Tage"),
    ("Aufgaben", "Eine Liste von Aufgaben zum Abhaken"),
    ("Termine", "Die nächsten Termine aus dem Kalender"),
    ("Notizen", "Kurze Notizen, direkt im Feld getippt"),
    ("Einkauf", "Was eingekauft werden muss"),
    ("Ausgaben", "Was im Monat ausgegeben wurde, nach Kategorien"),
    ("Geburtstage", "Wer als Nächstes Geburtstag hat"),
    ("Training", "Trainingseinheiten der Woche mit Dauer und Distanz"),
    ("Pflanzen", "Wann welche Pflanze gegossen werden muss"),
    ("Müllabfuhr", "Welche Tonne als Nächstes abgeholt wird"),
    ("Lernkarten", "Karteikarten zum Lernen mit Wiederholung"),
    ("Zähler", "Ein Zähler, den man hoch- und runterzählt"),
    ("Server", "Ob die eigenen Dienste laufen, mit Antwortzeit"),
    ("Rezepte", "Gesammelte Rezepte mit Zutaten"),
    ("Musik", "Was gerade läuft, mit Cover"),
    ("Ziele", "Ziele des Jahres mit Fortschritt"),
];

/// The texts to compare with, as the model gets them.
pub fn reference() -> Vec<String> {
    TEXTS.iter().map(|(title, description)| document(title, description)).collect()
}
