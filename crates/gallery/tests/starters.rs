//! The product's own starters and ideas.

use std::fs;
use std::path::Path;

use serde_json::Value;
use tilee_document::page_problems;
use tilee_gallery::Starters;
use tilee_rules::Language;
use tilee_rules::clock::Zone;

fn product() -> Starters {
    Starters::read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gallery"), "Tilee")
}

#[test]
fn every_starter_and_idea_of_the_product_is_right() {
    let gallery = product();
    assert_eq!(gallery.faults(), [] as [&str; 0]);
    assert!(gallery.iter().count() >= 12 && gallery.ideas().len() >= 24);
}

#[test]
fn a_hub_takes_the_starters_of_the_benchmark() {
    let daily = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../eval/daily");
    let read = Starters::read(&daily, "Tilee");
    // It has no ideas in words, which a gallery has.
    assert!(read.faults().iter().all(|fault| fault.starts_with("ideas.json")), "{:?}", read.faults());
    assert_eq!(read.iter().count(), fs::read_dir(daily.join("starters")).unwrap().count());
    for starter in read.iter() {
        assert_eq!(page_problems(&starter.files()[0].content), [] as [&str; 0], "{}", starter.name());
    }
}

#[test]
fn a_starter_has_every_word_that_its_page_uses_and_no_other() {
    for starter in product().iter() {
        let page = &starter.files()[0];
        assert_eq!(page.path, "index.html");
        assert_eq!(page_problems(&page.content), [] as [&str; 0], "{}", starter.name());
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gallery/starters").join(&**starter.name());
        if !folder.join("index.html").exists() {
            // It has the page of another starter.
            continue;
        }
        let written = fs::read_to_string(folder.join("index.html")).unwrap();
        let strings: Value = serde_json::from_str(&fs::read_to_string(folder.join("strings.json")).unwrap()).unwrap();
        // A key may be put together: T[`day${n}`].
        let made: Vec<_> = written.split("T[`").skip(1).filter_map(|rest| rest.split_once("${")).map(|(start, _)| start).collect();
        for key in strings["en"].as_object().unwrap().keys() {
            let named = written.match_indices(&format!("T.{key}")).any(|(at, found)| !written[at + found.len()..].starts_with(|c: char| c.is_ascii_alphanumeric()));
            assert!(named || written.contains(&format!("{{{{t.{key}}}}}")) || made.iter().any(|start| key.starts_with(start)), "{}: no page uses {key}", starter.name());
        }
    }
}

#[test]
fn a_starter_shows_a_small_example_of_today_in_each_language() {
    // 2026-11-27 in Berlin, a Friday.
    let now = 1_795_768_200_000;
    let zone = Zone::named("Europe/Berlin").unwrap();
    for starter in product().iter() {
        for language in Language::ALL {
            let example = starter.example(language, now, &zone).to_string();
            assert!(!["today", "week", "month", "year", "hour"].iter().any(|from| example.contains(&format!("\"@{from}"))), "{}", starter.name());
            assert!(example.len() < 200_000);
            assert!(!starter.title(language).is_empty() && !starter.description(language).is_empty() && starter.bytes(language) > 1000);
        }
    }
    let weather = product().get("weather").unwrap().example(Language::En, now, &zone);
    assert_eq!(weather["daily"][1]["date"], "2026-11-28");
}

#[test]
fn a_starter_is_found_by_its_name() {
    let gallery = product();
    let todo = gallery.get("todo").unwrap();
    assert_eq!((&**todo.name(), todo.id().as_str(), todo.title(Language::De)), ("todo", "st_todo", "Aufgaben"));
    for none in ["", "st_todo", "no-such-starter", "../todo"] {
        assert!(gallery.get(none).is_none());
    }
}

/// The ideas speak to a person as the product does: "du" in German, and German quotes.
#[test]
fn the_ideas_are_written_well() {
    let gallery = product();
    for language in Language::ALL {
        let mut titles: Vec<_> = gallery.ideas().iter().map(|idea| idea.words(language).title.to_lowercase()).collect();
        titles.sort_unstable();
        titles.dedup();
        assert_eq!(titles.len(), gallery.ideas().len());
        for words in gallery.ideas().iter().map(|idea| idea.words(language)) {
            assert!(words.text.ends_with(['.', '!', '?']) && !words.title.ends_with('.'), "{}", words.title);
        }
    }
    for idea in gallery.ideas() {
        let (en, de) = (idea.words(Language::En), idea.words(Language::De));
        assert_ne!(en.ask, de.ask, "{}", idea.id);
        let german = [de.title.as_str(), &de.text, &de.ask, de.needs.as_deref().unwrap_or_default()].join(". ");
        assert!(!german.contains('"'), "{}: German quotes are „…“", idea.id);
        let words: Vec<_> = german.split(' ').collect();
        for pair in words.windows(2).filter(|pair| !pair[0].ends_with(['.', '!', '?', ':'])) {
            assert!(!["Sie", "Ihr", "Ihre", "Ihnen"].contains(&pair[1].trim_matches(|c: char| !c.is_alphabetic())), "{}: {}", idea.id, pair[1]);
        }
    }
    let needing = |id: &str| gallery.ideas().iter().any(|idea| idea.id == id && idea.words(Language::En).needs.is_some());
    for id in ["parcels", "mail-tasks", "running-week", "portfolio-drift", "price-rises", "my-day", "bins", "departures", "pull-requests", "servers-up"] {
        assert!(needing(id), "{id} is there and says what it needs");
    }
}

#[test]
fn what_has_a_fault_is_left_out_and_told() {
    let gallery = tempfile::tempdir().unwrap();
    let write = |starter: &str, file: &str, content: &str| {
        let folder = gallery.path().join("starters").join(starter);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(file), content).unwrap();
    };
    for starter in ["good", "no-script", "no-example", "bad-date", "bad-page", "Bad_Name"] {
        let refresh = if starter == "no-script" { r#""refresh":{"command":"./refresh.mjs","every":"1h"},"# } else { "" };
        write(
            starter,
            "starter.json",
            &format!(
                r#"{{"version":3,"size":{{"w":4,"h":3}},"dataVersion":2,"tags":["money"],{refresh}"en":{{"title":"A","description":"a"}},"de":{{"title":"Ä","description":"ä"}}}}"#
            ),
        );
        write(starter, "strings.json", r#"{"en":{"a":"A"},"de":{"a":"Ä"}}"#);
        write(starter, "index.html", if starter == "bad-page" { "<p>\n{{t.b}}</p>" } else { "<p>{{t.a}}</p>" });
        write(starter, "example.en.json", if starter == "bad-date" { r#"{"due":"@today+2q"}"# } else { r#"{"n":1}"# });
        write(starter, "example.de.json", r#"{"n":1}"#);
    }
    fs::remove_file(gallery.path().join("starters/no-example/example.de.json")).unwrap();
    let sharing = |page: &str| {
        format!(
            r#"{{"version":1,"page":"{page}","size":{{"w":4,"h":3}},"dataVersion":2,"tags":["money"],"en":{{"title":"B","description":"b"}},"de":{{"title":"Ö","description":"ö"}}}}"#
        )
    };
    for (starter, page) in [("same-page", "good"), ("no-page", "nothing"), ("page-outside", "../good")] {
        write(starter, "starter.json", &sharing(page));
        write(starter, "example.en.json", r#"{"n":2}"#);
        write(starter, "example.de.json", r#"{"n":2}"#);
    }
    // Without a starter.json a folder is none.
    write("notes", "README.md", "");

    let read = Starters::read(gallery.path(), "Example");
    assert_eq!(read.iter().map(|starter| &**starter.name()).collect::<Vec<_>>(), ["good", "same-page"]);
    let same = read.get("same-page").unwrap();
    assert_eq!((&same.files()[0].content, same.title(Language::En)), (&read.get("good").unwrap().files()[0].content, "B"));
    assert!(same.files()[1].content.contains("\"entry\": \"st_same-page\""));
    let files = read.get("good").unwrap().files();
    assert_eq!(files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["index.html", "widget.json"]);
    assert!(files[1].content.contains("\"by\": \"Example\""));
    let mut faults = read.faults().to_vec();
    faults.sort_unstable();
    assert_eq!(
        faults,
        [
            "Bad_Name: the folder's name is not a starter's: lowercase letters, digits and hyphens, at most 40",
            "bad-date: example.en.json: $.due is \"@today+2q\", which looks like a date token and is not one",
            "bad-page: index.html: line 2: {{t.b}} has no string in en in the strings block; it is shown as it is",
            "ideas.json is missing",
            "no-example: example.de.json is missing",
            "no-page: nothing/index.html is missing",
            "no-script: refresh.mjs is missing",
            "page-outside: starter.json: \"page\" must be the name of another starter",
        ]
    );
}
