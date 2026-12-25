//! The form of a rule, and the check of each of the five things it can ask, with the borders of days, the changes of the
//! clocks and contents of every kind. What cannot be judged is never counted as fitting.

use serde_json::json;

use super::*;
use crate::clock::day;

/// Noon on Monday, 4 January 2027.
const NOW: &str = "2027-01-04T12:00";
const WEEKDAYS: [&str; 5] = ["mon", "tue", "wed", "thu", "fri"];

fn cars() -> Value {
    json!({
        "say": "Every match has four cars", "each": { "tile": "football", "list": "matches", "day": "date", "within": 14 },
        "must": { "atLeast": 4, "in": "drivers" }, "gap": "{title}: too few cars", "gaps": "{n} matches: too few cars",
    })
}

/// A rule about the list `days` of the tile `plan`, two weeks ahead.
fn each(must: Value) -> Value {
    json!({ "say": "It fits", "each": { "tile": "plan", "list": "days", "day": "date", "within": 14 }, "must": must, "gap": "{title}: does not fit" })
}

/// Somebody collects on each of these weekdays of the next seven days.
fn daily() -> Value {
    let each = json!({ "tile": "kita", "list": "days", "day": "date", "within": 7, "every": WEEKDAYS });
    json!({ "say": "Somebody collects", "each": each, "must": { "filled": "collect" }, "gap": "Nobody collects" })
}

/// `value` with others in some places: `/each/within`; null takes one away.
fn with<const N: usize>(mut value: Value, changes: [(&str, Value); N]) -> Value {
    for (place, new) in changes {
        let (parent, key) = place.rsplit_once('/').unwrap();
        let parent = value.pointer_mut(parent).unwrap().as_object_mut().unwrap();
        if new.is_null() {
            parent.remove(key);
        } else {
            parent.insert(key.to_owned(), new);
        }
    }
    value
}

fn rule(value: Value) -> Rule {
    Rule::try_from(value).unwrap()
}

fn berlin() -> Zone {
    Zone::named("Europe/Berlin").unwrap()
}

/// The moment at which the clock in Berlin shows this.
fn at(wall: &str) -> i64 {
    berlin().moment(wall.parse().unwrap())
}

fn check_at(value: Value, contents: &Value, now: i64, zone: &Zone) -> Result<Checked, Cannot> {
    rule(value).check(|tile| contents.get(tile), now, zone)
}

fn check(value: Value, contents: Value) -> Result<Checked, Cannot> {
    check_at(value, &contents, at(NOW), &berlin())
}

fn found(value: Value, contents: Value) -> Found {
    check(value, contents).unwrap().found
}

/// What does not fit, by name.
fn names(found: &Found) -> Vec<&str> {
    found.gaps.iter().map(|gap| gap.name.as_str()).collect()
}

/// The days that do not fit; those without an entry with a minus.
fn open(found: &Found) -> Vec<String> {
    found.gaps.iter().map(|gap| format!("{}{}", if gap.missing { "-" } else { "" }, &gap.day.unwrap().to_string()[5..])).collect()
}

/// Why it cannot be checked, in one line.
fn fault(value: Value, contents: Value) -> String {
    let Cannot { why, tile, name } = check(value, contents).unwrap_err();
    format!("{why} {tile} {name}")
}

mod form {
    use super::*;

    #[track_caller]
    fn is_kept(value: Value) {
        assert_eq!(serde_json::to_value(rule(value.clone())).unwrap(), value);
    }

    #[test]
    fn it_is_written_as_it_was_read() {
        is_kept(cars());
        is_kept(with(cars(), [("/each/until", json!("end")), ("/each/where", json!({ "home": true })), ("/must/atLeast", json!(1.5))]));
        is_kept(each(json!({ "date": "arrives", "notAfter": "date" })));
        is_kept(each(json!({ "nothingIn": { "tile": "away", "list": "times", "day": "from", "before": "to", "where": { "kind": null }, "same": { "who": "driver" } } })));
        is_kept(with(
            daily(),
            [
                ("/must/filled", json!(["collect", "bring"])),
                ("/each/except", json!({ "tile": "kita", "list": "closed", "day": "from", "until": "to", "where": { "kind": "holiday" } })),
            ],
        ));
        // Also the order, since the text of a rule is compared with that of others.
        assert!(
            serde_json::to_string(&rule(cars())).unwrap().starts_with(r#"{"say":"Every match has four cars","each":{"tile":"football","list":"matches","day":"date","within":14}"#)
        );
    }

    #[test]
    fn it_is_one_whatever_way_it_is_said() {
        let same = |a: Value, b: Value| assert_eq!(rule(a), rule(b));
        same(with(cars(), [("/each/within", json!(null))]), with(cars(), [("/each/within", json!(30))]));
        same(with(cars(), [("/say", json!(" Every match has four cars ")), ("/must/atLeast", json!(4.0))]), cars());
        same(each(json!({ "filled": "bring" })), each(json!({ "filled": ["bring", "bring"] })));
        same(each(json!({ "nothingIn": { "list": "away", "day": "from" } })), each(json!({ "nothingIn": { "tile": "plan", "list": "away", "day": "from" } })));
        same(with(daily(), [("/each/every", json!(["fri", "mon", "fri"]))]), with(daily(), [("/each/every", json!(["mon", "fri"]))]));
        same(with(daily(), [("/each/every", json!("day"))]), with(daily(), [("/each/every", json!(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]))]));
        same(with(cars(), [("/each/where", json!({ "team": " " }))]), with(cars(), [("/each/where", json!({ "team": Value::Null }))]));
    }

    #[test]
    fn it_names_the_tiles_it_reads() {
        let tiles = |value: Value| rule(value).tiles().join(" ");
        assert_eq!(tiles(cars()), "football");
        assert_eq!(tiles(each(json!({ "somethingIn": { "tile": "@mira/halls", "list": "booked", "day": "on" } }))), "plan @mira/halls");
        let away = json!({ "nothingIn": { "tile": "away", "list": "times", "day": "from" } });
        assert_eq!(tiles(with(daily(), [("/each/except", json!({ "tile": "holidays", "list": "days", "day": "on" })), ("/must", away)])), "kita away holidays");
    }

    #[test]
    fn everything_else_is_refused_with_what_is_wrong() {
        let without_day = json!({ "tile": "football", "list": "matches" });
        let long = |n: usize| json!("x".repeat(n));
        let ways = [
            (json!(null), "a rule is"),
            (json!([cars()]), "a rule is"),
            (with(cars(), [("/then", json!("mail"))]), "not \"then\""),
            (with(cars(), [("/say", json!(" "))]), "say is required"),
            (with(cars(), [("/say", long(121))]), "at most 120"),
            (with(cars(), [("/say", json!("Every\u{202e}match"))]), "direction marks"),
            (with(cars(), [("/say", json!("two\nlines"))]), "one line"),
            (with(cars(), [("/gap", json!("a\u{200b}b"))]), "show nothing"),
            (with(cars(), [("/each/tile", json!("../x"))]), "name of a tile"),
            (with(cars(), [("/each/tile", json!(null))]), "name of a tile"),
            (with(cars(), [("/each/list", json!("__proto__"))]), "each.list"),
            (with(cars(), [("/each/list", json!("constructor"))]), "may not be \"constructor\""),
            (with(cars(), [("/each/day", json!("a.b"))]), "each.day"),
            (with(cars(), [("/each/day", long(41))]), "at most 40"),
            (with(cars(), [("/each/within", json!(1.5))]), "whole number"),
            (with(cars(), [("/each/within", json!(367))]), "0 to 366"),
            (with(cars(), [("/each/within", json!(1e300))]), "0 to 366"),
            (with(cars(), [("/each/day", json!(null))]), "needs each.day"),
            (with(cars(), [("/each/until", json!("a")), ("/each/before", json!("b"))]), "either \"until\""),
            (with(cars(), [("/each", without_day.clone()), ("/each/until", json!("b"))]), "day is missing"),
            (with(cars(), [("/each/where", json!({ "a": 1, "b": 2 }))]), "exactly one field"),
            (with(cars(), [("/each/where", json!({ "a": { "b": 1 } }))]), "a field and its value"),
            (with(cars(), [("/each/where", json!({ "a": "x\u{202e}" }))]), "a field and its value"),
            (with(cars(), [("/each/where", json!({ "__proto__": 1 }))]), "the field in each.where may not be"),
            (with(cars(), [("/must", json!({}))]), "exactly one of"),
            (with(cars(), [("/must/filled", json!("a"))]), "exactly one of"),
            (with(cars(), [("/must/atLeast", json!(0))]), "above 0"),
            (with(cars(), [("/must/atLeast", json!("4"))]), "above 0"),
            (with(cars(), [("/must/in", json!(null))]), "must.in"),
            (with(cars(), [("/must", json!({ "filled": ["a", "b", "c", "d"] }))]), "1 to 3"),
            (with(cars(), [("/must", json!({ "filled": [] }))]), "1 to 3"),
            (with(cars(), [("/must", json!({ "filled": "a", "or": "b" }))]), "not \"or\""),
            (with(cars(), [("/must", json!({ "date": "a", "notAfter": "a" }))]), "two fields"),
            (with(cars(), [("/must", json!({ "date": "a" }))]), "notAfter"),
            (with(cars(), [("/must", json!({ "nothingIn": { "list": "away" } }))]), "needs \"same\", \"day\" or both"),
            (with(cars(), [("/must", json!({ "nothingIn": "away" }))]), "names the other list"),
            (with(cars(), [("/must", json!({ "nothingIn": { "list": "away", "same": { "who": "a.b" } } }))]), "same"),
            (with(cars(), [("/must", json!({ "nothingIn": { "list": "away", "same": { "who": "driver", "what": "x" } } }))]), "exactly one field"),
            (with(cars(), [("/each", without_day), ("/must", json!({ "somethingIn": { "list": "halls", "day": "on" } }))]), "needs each.day"),
            (with(cars(), [("/gap", json!("{__proto__} x"))]), "must name a field"),
            (with(cars(), [("/gap", json!("{} x"))]), "must name a field"),
            (with(cars(), [("/gaps", json!("too few"))]), "with {n}"),
            (with(cars(), [("/gaps", json!("{n} of {title}"))]), "no other place"),
            (with(daily(), [("/each/every", json!([]))]), "\"day\" or a list of weekdays: \"mon\""),
            (with(daily(), [("/each/every", json!("monday"))]), "\"day\" or a list"),
            (with(daily(), [("/each/every", json!(["mon", "Tue"]))]), "\"day\" or a list"),
            (with(daily(), [("/each/within", json!(null)), ("/each/day", json!(null))]), "every needs each.day"),
            (with(daily(), [("/each/within", json!(null))]), "needs each.within"),
            (with(daily(), [("/each/every", json!(null)), ("/each/except", json!({ "list": "closed", "day": "date" }))]), "needs each.every"),
            (with(daily(), [("/each/except", json!("closed"))]), "names entries"),
            (with(daily(), [("/each/except", json!({ "list": "closed" }))]), "except.day is missing"),
            (with(daily(), [("/each/except", json!({ "list": "closed", "day": "date", "within": 3 }))]), "not \"within\""),
            (with(daily(), [("/each/except", json!({ "list": "__proto__", "day": "date" }))]), "each.except.list"),
            (with(daily(), [("/gap", json!("{title}: nobody collects"))]), "no fields in braces"),
        ];
        for (value, what) in ways {
            let why = Rule::try_from(value.clone()).expect_err(&value.to_string());
            assert!(why.contains(what), "{value}: {why}");
        }
    }
}

mod which_entries {
    use super::*;

    fn on(days: &[&str]) -> Value {
        json!({ "football": { "matches": days.iter().map(|day| json!({ "title": day, "date": day, "drivers": [] })).collect::<Vec<_>>() } })
    }

    #[test]
    fn from_today_to_the_last_day_ahead_by_the_persons_calendar() {
        let matches = on(&["2027-01-03", "2027-01-04", "2027-01-18", "2027-01-19"]);
        let first = found(cars(), matches.clone());
        assert_eq!((first.looked, first.count, first.unread), (2, 2, 0));
        assert_eq!(first.gaps[0], Gap { name: "2027-01-04".into(), day: day("2027-01-04"), text: "2027-01-04: too few cars".into(), missing: false });
        // At 23:59 in Berlin it is still the 4th, a minute later the 5th; in New York it is the 4th for six hours more.
        let late = at("2027-01-04T23:59");
        let seen = |now: i64, zone: &Zone| names(&check_at(cars(), &matches, now, zone).unwrap().found).join(" ");
        assert_eq!(seen(late, &berlin()), "2027-01-04 2027-01-18");
        assert_eq!(seen(late + 60_000, &berlin()), "2027-01-18 2027-01-19");
        assert_eq!(seen(late + 60_000, &Zone::named("America/New_York").unwrap()), "2027-01-04 2027-01-18");
    }

    #[test]
    fn days_times_and_moments_are_read_and_the_rest_is_left_out_and_counted() {
        // 23:30 in UTC is the 5th in Berlin.
        let read = [
            json!("2027-01-04"),
            json!("2027-01-04T18:30"),
            json!("2027-01-04 18:30:00"),
            json!("2027-01-04T23:30:00Z"),
            json!("2027-01-04T23:30:00+01:00"),
            json!("2027-01-04T12:30:00.123456-0500"),
            json!(1_799_143_200_000_u64),
        ];
        let odd = [
            json!("9 January"),
            json!("04.01.2027"),
            json!("2027-02-30"),
            json!("2027-01-04T25:00"),
            json!("2027-01-04T10:00+25:00"),
            json!(""),
            json!(null),
            json!(20_270_104),
            json!(1e300),
            json!(true),
            json!({ "day": 4 }),
            json!(["2027-01-04"]),
            json!("9".repeat(1000)),
        ];
        let matches: Vec<_> = read.iter().chain(&odd).enumerate().map(|(i, date)| json!({ "title": format!("m{i}"), "date": date, "drivers": [] })).collect();
        let today = found(with(cars(), [("/each/within", json!(0))]), json!({ "football": { "matches": matches } }));
        assert_eq!(names(&today), ["m0", "m1", "m2", "m4", "m5"]);
        assert_eq!((today.looked, today.unread), (5, odd.len()));
    }

    #[test]
    fn on_the_days_the_clocks_change() {
        let one_day = with(cars(), [("/each/within", json!(0))]);
        let seen = |value: Value, days: &[&str], now: &str| names(&check_at(value, &on(days), at(now), &berlin()).unwrap().found).join(" ");
        // 28 March 2027: 02:30 does not exist, and the day has 23 hours; 31 October has 25.
        let march = ["2027-03-27T22:59:00Z", "2027-03-27T23:00:00Z", "2027-03-28T02:30", "2027-03-28T21:59:00Z", "2027-03-28T22:00:00Z"];
        assert_eq!(seen(one_day.clone(), &march, "2027-03-28T12:00"), march[1..4].join(" "));
        let october = ["2027-10-30T21:59:00Z", "2027-10-30T22:00:00Z", "2027-10-31T02:30", "2027-10-31T22:59:00Z", "2027-10-31T23:00:00Z"];
        assert_eq!(seen(one_day, &october, "2027-10-31T12:00"), october[1..4].join(" "));
        // The last day ahead is counted in days, not in hours.
        assert_eq!(seen(with(cars(), [("/each/within", json!(1))]), &["2027-03-28", "2027-03-29"], "2027-03-27T23:30"), "2027-03-28");
    }

    #[test]
    fn one_that_goes_on_counts_from_today_and_one_that_ended_does_not() {
        let stays = json!({ "say": "x", "each": { "tile": "plan", "list": "days", "day": "from", "until": "to", "within": 3 }, "must": { "filled": "who" }, "gap": "{title}" });
        let days = json!({ "plan": { "days": [
            { "title": "on", "from": "2027-01-01", "to": "2027-01-04" },
            { "title": "over", "from": "2027-01-01", "to": "2027-01-03" },
            { "title": "backwards", "from": "2027-01-05", "to": "2027-01-02" },
            { "title": "one", "from": "2027-01-07", "to": null, "who": "" },
        ] } });
        let until = found(stays.clone(), days.clone());
        assert_eq!((until.looked, until.unread), (2, 1));
        assert_eq!((names(&until), open(&until)), (vec!["on", "one"], vec!["01-04".to_owned(), "01-07".to_owned()]));
        // As calendars write it: the end is the first day that is over.
        assert_eq!(names(&found(with(stays, [("/each/until", json!(null)), ("/each/before", json!("to"))]), days)), ["one"]);
    }

    #[test]
    fn only_those_whose_field_has_the_value_and_a_missing_one_counts_as_false() {
        let homes = [json!(true), json!(false), Value::Null, json!("Yes"), json!(" yes "), json!(7), json!("7"), json!({ "id": 7 })];
        let matches: Vec<_> = homes.iter().zip('a'..).map(|(home, name)| json!({ "name": name, "home": home, "date": "2027-01-05", "drivers": [] })).collect();
        let seen = |home: Value| {
            let mut value = cars();
            value["each"]["where"] = json!({ "home": home });
            names(&found(value, json!({ "football": { "matches": matches.clone() } }))).concat()
        };
        assert_eq!([json!(true), json!(false), json!(null), json!("yes"), json!(7), json!("")].map(seen), ["a", "bc", "c", "de", "fg", "c"]);
    }

    #[test]
    fn all_of_them_without_a_day() {
        let halls = json!({ "say": "x", "each": { "tile": "football", "list": "matches" }, "must": { "filled": "hall" }, "gap": "No hall" });
        let Checked { found, keys } = check(halls, json!({ "football": { "matches": [{ "id": 1, "hall": "A" }, { "id": 2, "hall": "" }, { "id": 3 }] } })).unwrap();
        assert_eq!((found.looked, found.count, keys), (3, 2, vec!["#2 ".into(), "#3 ".into()]));
        assert_eq!(found.gaps[0], Gap { name: String::new(), day: None, text: "No hall".into(), missing: false });
    }
}

mod the_five_things {
    use super::*;

    fn on(title: &str, field: &str, value: Value) -> Value {
        json!({ "title": title, "date": "2027-01-05", field: value })
    }

    #[test]
    fn a_field_is_filled_in() {
        let values = [
            ("text", json!("Kim")),
            ("zero", json!(0)),
            ("list", json!(["Kim"])),
            ("yes", json!(true)),
            ("blank", json!("  ")),
            ("none", json!(null)),
            ("no", json!(false)),
            ("empty", json!([])),
            ("bare", json!({})),
        ];
        let days: Vec<_> = values.into_iter().map(|(title, who)| on(title, "who", who)).collect();
        assert_eq!(names(&found(each(json!({ "filled": "who" })), json!({ "plan": { "days": days } }))), ["blank", "none", "no", "empty", "bare"]);
        // Several: each of them.
        let days = json!([{ "title": "a", "date": "2027-01-05", "bring": "kim", "collect": "alex" }, on("b", "bring", json!("kim")), on("c", "collect", json!("kim"))]);
        assert_eq!(names(&found(each(json!({ "filled": ["bring", "collect"] })), json!({ "plan": { "days": days } }))), ["b", "c"]);
    }

    #[test]
    fn a_list_or_a_number_is_at_least_so_much() {
        let values = [
            ("four", json!(["a", "b", "c", "d"])),
            ("three", json!(["a", "b", "c"])),
            ("holes", json!(["a", "b", "", null, "c"])),
            ("4", json!(4)),
            ("3.9", json!(3.9)),
            ("text", json!("4")),
            ("comma", json!("3,5")),
            ("words", json!("Kim, Alex")),
            ("infinite", json!("inf")),
            ("yes", json!(true)),
            ("none", json!(null)),
        ];
        let matches: Vec<_> = values.into_iter().map(|(title, drivers)| on(title, "drivers", drivers)).collect();
        let found = found(cars(), json!({ "football": { "matches": matches } }));
        assert_eq!(names(&found), ["three", "holes", "3.9", "comma", "none"]);
        // Words cannot be counted: neither enough nor too few.
        assert_eq!((found.looked, found.unread), (8, 3));
    }

    #[test]
    fn one_date_is_not_after_another() {
        // The same day fits; two times are held against each other.
        let dates = [
            ("2027-01-05", "2027-01-05"),
            ("2027-01-06", "2027-01-05"),
            ("2027-01-05T10:00", "2027-01-05T09:00"),
            ("2027-01-05T10:00", "2027-01-05"),
            ("", "2027-01-05"),
            ("soon", "2027-01-05"),
        ];
        let days: Vec<_> = dates.iter().enumerate().map(|(i, (arrives, date))| json!({ "title": format!("p{i}"), "arrives": arrives, "date": date })).collect();
        let found = found(each(json!({ "date": "arrives", "notAfter": "date" })), json!({ "plan": { "days": days } }));
        assert_eq!((names(&found), found.looked, found.unread), (vec!["p1", "p2"], 4, 2));
    }

    #[test]
    fn another_list_has_something_for_each_it_names() {
        let days = json!([on("has", "teams", json!("u9")), on("half", "teams", json!(["u9", "u11"])), on("nobody", "teams", json!(null)), { "title": "other day", "date": "2027-01-06", "teams": "u9" }]);
        let seen =
            |other: Value, booked: Value| names(&found(each(json!({ "somethingIn": other })), json!({ "plan": { "days": days }, "halls": { "booked": booked } }))).join(", ");
        let both = json!({ "tile": "halls", "list": "booked", "day": "on", "same": { "team": "teams" } });
        assert_eq!(seen(both.clone(), json!([{ "on": "2027-01-05", "team": "U9" }])), "half, nobody, other day");
        assert_eq!(seen(both, json!([])), "has, half, nobody, other day");
        assert_eq!(seen(json!({ "tile": "halls", "list": "booked", "day": "on" }), json!([{ "on": "2027-01-05" }])), "other day");
        assert_eq!(seen(json!({ "tile": "halls", "list": "booked", "same": { "team": "teams" } }), json!([{ "team": "u9" }])), "half, nobody");
    }

    mod another_list_has_nothing_for_it {
        use super::*;

        fn away() -> Value {
            each(json!({ "nothingIn": { "tile": "away", "list": "times", "day": "from", "until": "to", "same": { "who": "driver" } } }))
        }

        fn run(value: Value, days: &Value, times: Value) -> Found {
            found(value, json!({ "plan": { "days": days }, "away": { "times": times } }))
        }

        #[test]
        fn on_the_days_it_takes_the_first_and_the_last_included() {
            let days: Vec<_> = ["2027-01-05", "2027-01-06", "2027-01-08", "2027-01-09"].map(|date| json!({ "title": date, "date": date, "driver": "kim" })).into();
            let times = json!([{ "who": "kim", "from": "2027-01-06", "to": "2027-01-08" }, { "who": "alex", "from": "2027-01-05", "to": "2027-01-20" }]);
            assert_eq!(names(&run(away(), &json!(days), times.clone())), ["2027-01-06", "2027-01-08"]);
            let before = with(away(), [("/must/nothingIn/until", json!(null)), ("/must/nothingIn/before", json!("to"))]);
            assert_eq!(names(&run(before, &json!(days), times)), ["2027-01-06"]);
            assert_eq!(run(away(), &json!(days), json!([])).count, 0);
        }

        #[test]
        fn whatever_way_somebody_is_named() {
            let drivers = [json!(7), json!("7"), json!(["alex", 7]), json!({ "id": 7, "name": "Kim" }), json!("ALEX "), json!(null), json!("8"), json!("e\u{301}va")];
            let days: Vec<_> = drivers.into_iter().enumerate().map(|(i, driver)| on(&format!("d{i}"), "driver", driver)).collect();
            let seen = |who: Value| names(&run(away(), &json!(days), json!([{ "who": who, "from": "2027-01-05", "to": null }]))).join(" ");
            assert_eq!([json!("7"), json!(["alex", "sam"]), json!("\u{c9}va")].map(seen), ["d0 d1 d2 d3", "d2 d4", "d7"]);
        }

        #[test]
        fn by_the_time_where_both_say_from_when_to_when_and_else_by_the_day() {
            let value = with(away(), [("/each/until", json!("end"))]);
            let shift = |from: &str, to: Option<&str>| json!({ "title": &from[8..], "date": from, "end": to, "driver": "kim" });
            let days = json!([
                shift("2027-01-05T08:00", Some("2027-01-05T12:00")),
                shift("2027-01-05T12:00", Some("2027-01-05T14:00")),
                shift("2027-01-05T15:00", None),
                shift("2027-01-05T22:00", Some("2027-01-06T00:00")),
            ]);
            let seen = |from: &str, to: &str| names(&run(value.clone(), &days, json!([{ "who": "kim", "from": from, "to": to }]))).join(" ");
            assert_eq!(seen("2027-01-05T12:00", "2027-01-05T13:00"), "05T12:00 05T15:00");
            // A whole day is away for all of it; what ends at midnight does not reach the next.
            assert_eq!(seen("2027-01-05", "2027-01-05"), "05T08:00 05T12:00 05T15:00 05T22:00");
            assert_eq!(seen("2027-01-06", "2027-01-06"), "");
            // 13:30 in Berlin, said in UTC.
            assert_eq!(seen("2027-01-05T12:30:00Z", "2027-01-05T12:45:00Z"), "05T12:00 05T15:00");
        }

        #[test]
        fn over_the_night_the_clocks_go_back_by_the_real_time() {
            let value = with(away(), [("/each/until", json!("end"))]);
            let night = json!([{ "title": "night", "date": "2027-10-31T00:30:00Z", "end": "2027-10-31T01:15:00Z", "driver": "kim" }]);
            let count = |from: &str| {
                let contents = json!({ "plan": { "days": night }, "away": { "times": [{ "who": "kim", "from": from, "to": "2027-10-31T02:00:00Z" }] } });
                check_at(value.clone(), &contents, at("2027-10-30T12:00"), &berlin()).unwrap().found.count
            };
            assert_eq!([count("2027-10-31T01:15:00Z"), count("2027-10-31T01:10:00Z")], [0, 1]);
        }

        #[test]
        fn in_the_same_list_an_entry_is_never_in_its_own_way() {
            let days = json!([
                on("a", "driver", json!("kim")),
                on("b", "driver", json!("kim")),
                on("c", "driver", json!("alex")),
                { "title": "d", "date": "2027-01-06", "driver": "kim" },
                { "title": "e", "driver": "kim" },
            ]);
            let twice = found(each(json!({ "nothingIn": { "list": "days", "day": "date", "same": { "driver": "driver" } } })), json!({ "plan": { "days": days } }));
            assert_eq!((names(&twice), twice.looked, twice.unread), (vec!["a", "b"], 4, 1));
            let two = json!([days[1], days[2]]);
            assert_eq!(found(each(json!({ "nothingIn": { "list": "days", "same": { "driver": "driver" } } })), json!({ "plan": { "days": two } })).count, 0);
        }

        #[test]
        fn it_is_said_when_the_two_never_name_the_same_one_and_what_could_not_be_read() {
            let days = json!([on("a", "driver", json!("kim"))]);
            let time = |who: Value, from: &str| json!({ "who": who, "from": from, "to": null });
            assert!(run(away(), &days, json!([time(json!("Kim Berger"), "2027-01-05")])).alone);
            assert!(!run(away(), &days, json!([time(json!("kim"), "2027-02-05")])).alone);
            assert!(!run(away(), &json!([on("a", "driver", json!(""))]), json!([time(json!("kim"), "2027-01-05")])).alone);
            let read = run(away(), &days, json!([time(json!("kim"), "next week"), time(json!("kim"), "2027-02-05"), "x"]));
            assert_eq!((read.count, read.unread), (0, 2));
            // Away, but nobody says who: left out and counted. For nobody on purpose is no fault.
            let read = run(away(), &days, json!([{ "from": "2027-01-05", "to": null }, time(json!(null), "2027-01-05"), time(json!("kim"), "2027-02-05")]));
            assert_eq!((read.count, read.unread), (0, 1));
        }
    }
}

mod each_of_these_days_has_an_entry {
    use super::*;

    const FULL: [&str; 6] = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-11"];

    fn on(date: &str, collect: &str) -> Value {
        json!({ "date": date, "collect": collect })
    }

    fn full() -> Vec<Value> {
        FULL.map(|date| on(date, "kim")).into()
    }

    fn run(value: Value, days: impl IntoIterator<Item = Value>) -> Found {
        found(value, json!({ "kita": { "days": days.into_iter().collect::<Vec<_>>() } }))
    }

    fn days(found: &Found) -> (usize, usize, usize) {
        let Days { asked, missing, left } = found.days.unwrap();
        (asked, missing, left)
    }

    #[test]
    fn a_day_without_one_does_not_fit_nor_does_one_whose_entry_does_not() {
        let all = run(daily(), full());
        assert_eq!((all.looked, all.count, days(&all)), (6, 0, (6, 0, 0)));
        // Friday is not there, Tuesday is empty; nobody asks about Saturday, yesterday or the day after the last.
        let entered = [("03", ""), ("04", "kim"), ("05", " "), ("06", "kim"), ("07", "kim"), ("09", ""), ("11", "kim"), ("12", "")];
        let some = run(daily(), entered.map(|(day, collect)| on(&format!("2027-01-{day}"), collect)));
        assert_eq!((open(&some), some.looked, days(&some)), (vec!["01-05".into(), "-01-08".into()], 6, (6, 1, 0)));
        assert_eq!(some.gaps[1], Gap { name: String::new(), day: day("2027-01-08"), text: "Nobody collects".into(), missing: true });
        // Nothing entered at all is every day without one, and never "nothing to look at".
        let none = run(daily(), []);
        assert_eq!((none.looked, none.count, days(&none)), (6, 6, (6, 6, 0)));
        assert_eq!(open(&run(with(daily(), [("/each/within", json!(1)), ("/each/every", json!("day"))]), [])), ["-01-04", "-01-05"]);
        assert_eq!(days(&run(with(daily(), [("/each/within", json!(0)), ("/each/every", json!(["tue"]))]), [])), (0, 0, 0));
        // A rule without `every` has none of it.
        assert_eq!(found(cars(), json!({ "football": { "matches": [] } })).days, None);
    }

    #[test]
    fn only_entries_that_where_keeps_count_and_one_that_lasts_counts_for_each_of_its_days() {
        let way = |day: &str, kind: &str, who: &str| json!({ "date": format!("2027-01-{day}"), "kind": kind, "collect": who });
        let ways = [way("04", "bring", "kim"), way("04", "collect", "kim"), way("05", "bring", "kim"), way("06", "collect", "")];
        assert_eq!(open(&run(with(daily(), [("/each/within", json!(2)), ("/each/where", json!({ "kind": "collect" }))]), ways)), ["-01-05", "01-06"]);
        // From Sunday to Wednesday, and one that began long ago and ends today.
        let to = |from: &str, to: &str, collect: &str| json!({ "date": from, "to": to, "collect": collect });
        let lasts = with(daily(), [("/each/until", json!("to")), ("/each/within", json!(4))]);
        assert_eq!(open(&run(lasts.clone(), [to("2027-01-03", "2027-01-06", "kim")])), ["-01-07", "-01-08"]);
        assert_eq!(open(&run(lasts, [to("2026-01-03", "2027-01-05", ""), to("2027-01-07", "2028-01-01", "kim")])), ["01-04", "-01-06"]);
        // Begins on a day nobody asks about: it is named by the first that is.
        let mondays = with(daily(), [("/each/until", json!("to")), ("/each/every", json!(["mon"])), ("/each/within", json!(10))]);
        assert_eq!(open(&run(mondays, [to("2027-01-09", "2027-01-12", "")])), ["-01-04", "01-11"]);
    }

    #[test]
    fn an_entry_whose_day_cannot_be_read_has_none_and_one_whose_value_cannot_is_there() {
        let outcome = run(daily(), full().into_iter().skip(1).chain([on("Monday", "kim")]));
        assert_eq!((open(&outcome), outcome.unread), (vec!["-01-04".to_owned()], 1));
        let cars = with(daily(), [("/each/within", json!(0)), ("/must", json!({ "atLeast": 2, "in": "cars" }))]);
        let outcome = run(cars, [json!({ "date": "2027-01-04", "cars": "some" })]);
        assert_eq!((outcome.count, outcome.unread, days(&outcome)), (0, 1, (1, 0, 0)));
    }

    #[test]
    fn days_that_are_left_out_are_asked_for_nothing() {
        let closed = with(daily(), [("/each/except", json!({ "list": "closed", "day": "from", "until": "to" }))]);
        let run = |days: Vec<Value>, exceptions: Value| found(closed.clone(), json!({ "kita": { "days": days, "closed": exceptions } }));
        let out = |from: &str, to: Option<&str>| json!({ "from": from, "to": to });
        // From Saturday to Tuesday, and Friday; the weekend is none of the days, and none is counted twice.
        let some = run(
            vec![on("2027-01-04", "kim"), on("2027-01-05", ""), on("2027-01-06", "kim")],
            json!([out("2027-01-02", Some("2027-01-05")), out("2027-01-05", None), out("2027-01-08", Some("2027-01-10"))]),
        );
        assert_eq!((open(&some), some.looked, days(&some)), (vec!["-01-07".into(), "-01-11".into()], 3, (3, 2, 3)));
        let all = run(vec![], json!([out("2020-01-01", Some("2030-01-01"))]));
        assert_eq!((all.looked, all.count, days(&all)), (0, 0, (0, 0, 6)));
        // One that cannot be read leaves out nothing, and is counted.
        let odd = run(full().split_off(1), json!([out("Christmas", None), out("2027-02-01", None), "x"]));
        assert_eq!((odd.count, odd.unread, days(&odd).2), (1, 2, 0));
        // The list itself has to be there; empty it leaves out nothing.
        assert_eq!(fault(closed.clone(), json!({ "kita": { "days": full() } })), "list kita closed");
        assert_eq!(fault(closed.clone(), json!({ "kita": { "days": full(), "closed": [{ "day": "2027-01-04" }] } })), "field kita from");
        assert_eq!(days(&run(full(), json!([]))), (6, 0, 0));
    }

    #[test]
    fn the_same_list_can_say_which_days_are_left_out() {
        let marked = with(daily(), [("/each/except", json!({ "list": "days", "day": "date", "where": { "closed": true } }))]);
        let closed = |date: &str| json!({ "date": date, "collect": "", "closed": true });
        assert_eq!(open(&run(marked.clone(), full().into_iter().skip(2).chain([closed("2027-01-05")]))), ["-01-04"]);
        // No entry has the mark at the moment: no day is left out, and the rule can still be checked.
        assert_eq!(open(&run(marked.clone(), full().split_off(1))), ["-01-04"]);
        // What cannot be read there counts once.
        assert_eq!(run(marked, full().into_iter().chain([closed("soon")])).unread, 1);
        // Nor twice in another list that is read for both.
        let away = json!({ "tile": "away", "list": "times", "day": "from" });
        let both = with(daily(), [("/each/except", away.clone()), ("/must", json!({ "nothingIn": away }))]);
        assert_eq!(found(both, json!({ "kita": { "days": full() }, "away": { "times": [{ "from": "soon" }, { "from": "2027-02-01" }] } })).unread, 1);
    }

    #[test]
    fn in_the_persons_calendar_also_where_the_clocks_change() {
        let every_day = |within: i64| with(daily(), [("/each/every", json!("day")), ("/each/within", json!(within))]);
        let seen = |within: i64, days: Value, now: i64| open(&check_at(every_day(within), &json!({ "kita": { "days": days } }), now, &berlin()).unwrap().found).join(" ");
        let late = at("2027-01-04T23:59");
        assert_eq!([seen(0, json!([]), late), seen(0, json!([]), late + 60_000)], ["-01-04", "-01-05"]);
        // The Sundays of 28 March and 31 October 2027, and what is entered at 23:30 on them.
        assert_eq!(seen(2, json!([on("2027-03-28T21:30:00Z", "kim")]), at("2027-03-27T12:00")), "-03-27 -03-29");
        assert_eq!(seen(2, json!([on("2027-10-31T22:30:00Z", "kim")]), at("2027-10-30T12:00")), "-10-30 -11-01");
    }

    #[test]
    fn a_day_keeps_its_key_whether_it_has_no_entry_or_one_that_does_not_fit() {
        let keys = |days: Value| check(with(daily(), [("/each/within", json!(1)), ("/each/until", json!("to"))]), json!({ "kita": { "days": days } })).unwrap().keys.join(", ");
        let on = |date: &str, collect: &str| json!({ "id": 7, "date": date, "collect": collect, "to": null });
        assert_eq!(keys(json!([on("2027-01-04", "kim")])), "2027-01-05");
        assert_eq!(keys(json!([on("2027-01-04", "kim"), on("2027-01-05", "")])), "2027-01-05");
        assert_eq!(keys(json!([on("2027-01-04", "kim"), on("2027-01-05", ""), on("2027-01-05", "")])), "2027-01-05, 2027-01-05 2");
        // One that began earlier has the same tomorrow.
        assert_eq!(keys(json!([{ "date": "2026-12-30", "collect": "", "to": "2027-01-08" }])), "2026-12-30");
    }

    #[test]
    fn it_is_known_what_only_came_into_view_with_the_day() {
        let earlier = day("2027-01-01").unwrap();
        assert_eq!(["2027-01-08", "2027-01-09", "2027-01-09 2", "x", "äääääääää"].map(|key| rule(daily()).was_ahead(key, earlier)), [false, true, true, false, false]);
        assert!(!rule(cars()).was_ahead("2027-01-30", earlier));
    }
}

mod what_cannot_be_checked {
    use super::*;

    #[test]
    fn a_list_a_field_or_a_date_that_is_not_there() {
        let football = |football: Value| json!({ "football": football });
        assert_eq!(fault(cars(), json!({})), "list football matches");
        for contents in [json!(null), json!([]), json!("text"), json!({ "games": [] }), json!({ "matches": { "a": 1 } }), json!({ "matches": ["a", "b"] })] {
            assert_eq!(fault(cars(), football(contents)), "list football matches");
        }
        assert_eq!(fault(cars(), football(json!({ "matches": [{ "date": "2027-01-05", "cars": [] }] }))), "field football drivers");
        assert_eq!(fault(cars(), football(json!({ "matches": [{ "day": "2027-01-05", "drivers": [] }] }))), "field football date");
        assert_eq!(fault(cars(), football(json!({ "matches": [{ "date": "5 January", "drivers": [] }] }))), "date football date");
        // Nothing entered is no fault, and one entry that has the field is enough.
        assert_eq!(found(cars(), football(json!({ "matches": [] }))).looked, 0);
        assert_eq!(
            names(&found(cars(), football(json!({ "matches": [{ "title": "a", "date": "2027-01-05", "drivers": ["x"] }, { "title": "b", "date": "2027-01-05" }] })))),
            ["a", "b"]
        );
        assert_eq!(found(cars(), football(json!({ "matches": [{ "date": "", "drivers": [] }] }))).unread, 1);
    }

    #[test]
    fn in_the_other_list_too_and_the_field_that_where_asks_for() {
        let holidays = json!({ "tile": "away", "list": "times", "day": "from", "until": "to", "same": { "who": "driver" }, "where": { "kind": "holiday" } });
        let value = each(json!({ "nothingIn": holidays }));
        let plan = json!({ "days": [{ "title": "a", "date": "2027-01-05", "driver": "kim" }] });
        let time = json!({ "who": "kim", "from": "2027-01-05", "to": null, "kind": "holiday" });
        assert_eq!(names(&found(value.clone(), json!({ "plan": plan, "away": { "times": [time] } }))), ["a"]);
        assert_eq!(fault(value.clone(), json!({ "plan": plan })), "list away times");
        for field in ["who", "from", "to", "kind"] {
            let mut time = time.clone();
            time.as_object_mut().unwrap().remove(field);
            assert_eq!(fault(value.clone(), json!({ "plan": plan, "away": { "times": [time] } })), format!("field away {field}"));
        }
        // Nothing is ticked yet: that is no missing field.
        let matches = json!({ "football": { "matches": [{ "title": "a", "date": "2027-01-05", "drivers": ["x"] }] } });
        assert_eq!(names(&found(with(cars(), [("/each/where", json!({ "done": false }))]), matches.clone())), ["a"]);
        assert_eq!(fault(with(cars(), [("/each/where", json!({ "done": true }))]), matches), "field football done");
    }

    #[test]
    fn a_list_that_is_too_long() {
        let many = |n: usize| json!({ "football": { "matches": (0..n).map(|i| json!({ "id": i, "date": "2027-01-05", "drivers": [] })).collect::<Vec<_>>() } });
        assert_eq!(fault(cars(), many(2001)), "long football matches");
        let Checked { found, keys } = check(cars(), many(2000)).unwrap();
        assert_eq!((found.looked, found.count, found.gaps.len()), (2000, 2000, 50));
        assert_eq!(keys.iter().collect::<std::collections::HashSet<_>>().len(), 2000);
    }

    #[test]
    fn the_agent_that_proposed_it_is_told_what_the_tile_has_instead() {
        let told = |value: Value, contents: Value| rule(value).try_out(|tile| contents.get(tile), at(NOW), &berlin()).unwrap_err();
        let football = |matches: Value| json!({ "football": { "title": "x", "matches": matches, "teams": [] } });
        assert_eq!(
            told(cars(), json!({ "football": { "title": "x", "games": [], "7": [] } })),
            "the data of \"football\" has no list \"matches\" of entries; its lists are \"7\", \"games\""
        );
        assert_eq!(told(cars(), json!({})), "the data of \"football\" has no list \"matches\" of entries; its lists are none");
        assert_eq!(
            told(cars(), football(json!([{ "title": "a", "date": "2027-01-05" }, { "cars": 4 }]))),
            "no entry there has the field \"drivers\" (\"football\"); the entries have \"title\", \"date\", \"cars\""
        );
        let example = "\"date\" of \"football\" holds no date the hub can read (YYYY-MM-DD, with a time or without), but for example \"5 January\"";
        assert_eq!(told(cars(), football(json!([{ "date": "", "drivers": 1 }, { "date": "5 January", "drivers": 1 }]))), example);
        let entries = json!([{ "date": "2027-01-05", "drivers": [] }]);
        assert_eq!(told(cars(), football(entries.clone())), "gap: no entry has the field \"title\"; the entries have \"date\", \"drivers\"");
        let (named, contents) = (with(cars(), [("/gap", json!("{date}: too few cars"))]), football(entries));
        assert!(rule(named).try_out(|tile| contents.get(tile), at(NOW), &berlin()).is_ok());
        let many: Vec<_> = (0..40).map(|i| json!({ format!("f{i}"): 1 })).collect();
        assert!(told(cars(), football(json!(many))).ends_with("\"f29\", …"));
    }
}

mod the_line {
    use super::*;

    #[test]
    fn it_has_the_fields_it_names_as_one_short_line_of_plain_text() {
        let text = |gap: &str, entry: Value| {
            let mut entry = entry;
            entry["date"] = json!("2027-01-05");
            entry["drivers"] = json!([]);
            found(with(cars(), [("/gap", json!(gap))]), json!({ "football": { "matches": [entry] } })).gaps.remove(0).text
        };
        assert_eq!(text("{title}: too few cars", json!({ "title": "Training" })), "Training: too few cars");
        assert_eq!(text("{title}: too few cars", json!({})), "too few cars");
        assert_eq!(text("{title}, {n}", json!({ "title": "a\u{202e}b\nc", "n": 5 })), "a b c, 5");
        assert_eq!(text("{title}: x", json!({ "title": "x".repeat(5000) })).chars().count(), 43);
        assert_eq!(text("{title}: $0 {date}", json!({ "title": "{date}$0" })), "{date}$0: $0 2027-01-05");
    }

    #[test]
    fn in_today_it_says_how_many_and_when() {
        let line = |value: Value, days: &[&str], language: Language| {
            let matches: Vec<_> = days.iter().map(|day| json!({ "title": "Training", "date": format!("2027-01-{day}"), "drivers": [] })).collect();
            let found = found(value.clone(), json!({ "football": { "matches": matches } }));
            rule(value).line(&found, language, 80)
        };
        let said = |value: Value, days: &[&str], language: Language| line(value, days, language).unwrap();
        assert_eq!(line(cars(), &[], Language::En), None);
        assert_eq!(said(cars(), &["09"], Language::En), "Training: too few cars (9 Jan)");
        assert_eq!(said(cars(), &["09", "16", "16"], Language::De), "3 matches: too few cars (9. Jan., 16. Jan.)");
        assert_eq!(said(cars(), &["09", "10", "11", "12"], Language::En), "4 matches: too few cars (9 Jan, 10 Jan, 11 Jan …)");
        // Without a line for several: the sentence where the one for an entry has its fields, and else that one.
        let no_line = with(cars(), [("/gaps", json!(null))]);
        assert_eq!(said(no_line.clone(), &["09", "10"], Language::En), "Every match has four cars: 2 do not fit (9 Jan, 10 Jan)");
        assert_eq!(said(no_line.clone(), &["09", "09"], Language::De), "Every match has four cars: 2 passen nicht (9. Jan.)");
        assert_eq!(said(with(no_line, [("/gap", json!("Too few cars"))]), &["09", "10"], Language::En), "Too few cars (9 Jan, 10 Jan)");
        let long = said(with(cars(), [("/say", json!("x".repeat(120))), ("/gaps", json!(null))]), &["09", "10"], Language::En);
        assert_eq!((long.chars().count(), long.ends_with("x… (9 Jan, 10 Jan)")), (80, true));
    }
}

/// What a tile of somebody else holds may cost the hub no time: full lists that all belong to one person.
#[test]
fn full_lists_are_quick() {
    let began = std::time::Instant::now();
    let moment = |i: i64| at("2027-01-05T00:00") + i * 600_000;
    let days: Vec<_> = (0..2000).map(|i| json!({ "date": moment(2 * i), "end": moment(2 * i + 1), "driver": "kim" })).collect();
    let times: Vec<_> = (0..2000).map(|i| json!({ "who": "kim", "from": moment(2 * i + 1), "to": moment(2 * i + 2) })).collect();
    let away = each(json!({ "nothingIn": { "tile": "away", "list": "times", "day": "from", "until": "to", "same": { "who": "driver" } } }));
    let two = found(with(away, [("/each/until", json!("end")), ("/each/within", json!(60))]), json!({ "plan": { "days": days }, "away": { "times": times } }));
    assert_eq!((two.looked, two.count), (2000, 0));

    let year =
        [("/each/within", json!(366)), ("/each/every", json!("day")), ("/each/until", json!("to")), ("/each/except", json!({ "list": "closed", "day": "from", "until": "to" }))];
    let days = vec![json!({ "date": "2027-01-04", "to": "2028-01-04", "collect": "kim" }); 2000];
    let closed = vec![json!({ "from": "2027-01-04", "to": "2028-01-03" }); 2000];
    let all = found(with(daily(), year), json!({ "kita": { "days": days, "closed": closed } }));
    assert_eq!((all.looked, all.days), (2001, Some(Days { asked: 2, missing: 1, left: 365 })));
    assert!(began.elapsed().as_secs() < 5, "{:?}", began.elapsed());
}
