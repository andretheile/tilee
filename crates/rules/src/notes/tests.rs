use serde::Deserialize;
use serde_json::{Value, json};

use super::source::InTile;
use super::*;

/// The cases that `bin/board` is held to as well.
#[derive(Deserialize)]
struct Cases {
    sources: Vec<(String, bool, Option<Tile>)>,
    far: Vec<(String, Option<Named>)>,
    pages: Vec<PageCase>,
}

#[derive(Deserialize)]
struct Tile {
    tile: String,
    thing: Option<String>,
    stamp: Option<String>,
}

#[derive(Deserialize)]
struct Named {
    owner: String,
    entry: String,
}

#[derive(Deserialize)]
struct PageCase {
    file: String,
    page: bool,
    id: Option<PageId>,
    title: String,
    kind: PageKind,
    about: String,
    facts: Vec<Value>,
    corrected: String,
}

fn cases() -> Cases {
    serde_json::from_str(include_str!("../../../../docs/test-vectors/notes.json")).unwrap()
}

const EMIL: &str = "---
id: p-emil0001
title: Emil
kind: person
---
Your son, five years old.

- 2026-12-10: Swims on Thursdays. [[swimming|his course]] <!-- f-emil0001 you 8e21f0ab -->
- 2026-12-12: Has a cold. [[@nora/p-12345678|her notes]] <!-- f-emil0002 mail - other -->
";
const SWIMMING: &str = "---
id: p-swim0001
title: Swimming course
kind: plan
---
- 2026-12-11: Costs 80 euros. needs [[p-emil0001|his health]] [[gone|no page]] <!-- f-swim0001 web -->
";
const TRAIN: &str = "---
id: p-trai0001
title: Train
kind: topic
---
- 2026-12-01: Leaves at 15:04. <!-- f-trai0001 you -->
- 2026-12-20: Leaves at 15:09. <!-- f-trai0002 you -->
- No id
";

/// A folder of notes, and what the runner does with it.
#[derive(Default)]
struct Folder {
    files: std::collections::BTreeMap<String, String>,
    left: Vec<Left>,
    gone: Gone,
}

impl Folder {
    fn new(files: &[(&str, &str)]) -> Self {
        Self { files: files.iter().map(|(path, text)| ((*path).to_owned(), (*text).to_owned())).collect(), ..Self::default() }
    }

    fn read(&self) -> Notes {
        let mut files = self.files.clone();
        let marks = files.remove(MARKS_FILE).unwrap_or_default();
        Notes::read(Found { is_there: true, files: files.into_iter().collect(), left: self.left.clone(), more: 0, marks })
    }

    fn carry_out(&mut self, step: Step) {
        match step {
            Step::Write { path, text } => _ = self.files.insert(path, text),
            Step::Remove { path } => _ = self.files.remove(&path),
            Step::Clear => self.files.clear(),
        }
    }

    fn change(&mut self, change: Value) -> Answer {
        self.change_shown(change, None)
    }

    fn change_shown(&mut self, change: Value, shown: Option<&HashSet<EntryId>>) -> Answer {
        let change: Change = serde_json::from_value(change).unwrap();
        let before = self.read();
        let step = match before.change(&change, "2026-12-22".parse().unwrap()) {
            Ok(step) => step,
            Err(refused) => return refused.into(),
        };
        self.carry_out(step);
        if let Some(step) = self.read().tidy(&change, &mut self.gone) {
            self.carry_out(step);
        }
        self.read().answer(&change, &before, shown)
    }

    fn page(&self, path: &str) -> PageShown {
        self.read().page(path).unwrap()
    }

    /// The fact as a change names it.
    fn fact(&self, path: &str, id: &str) -> Value {
        json!({ "id": id, "sha": shown(&self.page(path), id).sha })
    }

    fn checks(&self) -> Checks {
        self.read().outline(&HashSet::new()).check
    }

    fn marks(&self) -> Vec<String> {
        Marks::read(&self.files[MARKS_FILE]).all.into_iter().map(|mark| mark.id.into()).collect()
    }
}

fn facts(page: &PageShown) -> impl Iterator<Item = &FactShown> {
    page.parts.iter().filter_map(|part| match part {
        PartShown::Fact { fact } => Some(fact),
        PartShown::Text { .. } => None,
    })
}

fn shown<'a>(page: &'a PageShown, id: &str) -> &'a FactShown {
    facts(page).find(|fact| fact.id.as_deref() == Some(id)).unwrap()
}

fn refusal(answer: Answer) -> Option<Refusal> {
    match answer {
        Answer::Refused(refused) => Some(refused.error.code),
        _ => None,
    }
}

fn page_of(answer: Answer) -> PageShown {
    match answer {
        Answer::Page { page: Some(page), .. } => page,
        other => panic!("{other:?}"),
    }
}

fn sha(text: &str) -> Sha256 {
    Sha256::of(text)
}

fn ids<const N: usize>(ids: [&str; N]) -> HashSet<EntryId> {
    ids.map(|id| id.try_into().unwrap()).into()
}

/// Every why with the words of its notes.
fn short(checks: &Checks) -> Vec<(Reason, Vec<&str>)> {
    checks.items.iter().map(|check| (check.why, check.notes.iter().map(|note| note.fact.as_ref().map_or(&*note.title, |fact| &fact.text)).collect())).collect()
}

#[test]
fn a_note_says_where_it_comes_from() {
    for (text, is_source, tile) in cases().sources {
        assert_eq!(Source::try_from(&*text).is_ok(), is_source, "{text}");
        let read = InTile::read(&text);
        assert_eq!(read, tile.as_ref().map(|Tile { tile, thing, stamp }| InTile { tile, thing: thing.as_deref(), stamp: stamp.as_deref() }), "{text}");
    }
    for (text, far) in cases().far {
        let read = Far::try_from(&*text).ok().map(|far| (String::from(far.owner), String::from(far.entry)));
        assert_eq!(read, far.map(|far| (far.owner, far.entry)), "{text}");
    }
    for (source, is_others) in
        [("you", false), ("corrected", false), ("mail", true), ("web", true), ("service:notes", true), ("tile:kita", false), ("tile:@nora/kita", true), ("@nora/f-12345678", true)]
    {
        assert_eq!(Source::is(source).is_others(), is_others, "{source}");
    }
}

#[test]
fn a_page_is_read_and_written_as_in_a_workspace() {
    for PageCase { file, page: is_page, id, title, kind, about, facts, corrected } in cases().pages {
        let mut page = Page::read(&file, true);
        assert_eq!((page.is_page, &page.id, page.title("people/old_notes"), page.kind, page.about()), (is_page, &id, title, kind, about), "{file}");
        let read = page.facts().map(|fact| {
            let mut read =
                json!({ "id": fact.id, "date": fact.date, "text": fact.text, "links": fact.links, "source": fact.source, "run": fact.run, "other": fact.author != Author::Own });
            if fact.author == Author::Confirmed {
                read["confirmed"] = true.into();
            }
            read
        });
        assert_eq!(read.collect::<Vec<_>>(), facts, "{file}");
        for at in 0..page.parts.len() {
            if matches!(&page.parts[at], Part::Fact(fact) if fact.id.is_some()) {
                page.change(at, |fact| {
                    (fact.text, fact.source, fact.run, fact.author) = ("Other words".to_owned(), Some(Source::is("corrected")), None, Author::Own);
                    Ok(())
                })
                .unwrap();
            }
        }
        assert_eq!(page.text(), corrected, "{file}");
    }
}

#[test]
fn a_page_put_right_has_an_id_everywhere_and_says_the_same() {
    for PageCase { file, .. } in cases().pages {
        let read = Page::read(&file, true);
        let mut right = read.clone();
        right.repair("emil");
        let once = Page::read(&right.text(), true);
        let ids: HashSet<_> = once.facts().map(|fact| fact.id.clone().unwrap()).collect();
        assert_eq!(ids.len(), once.facts().count(), "{file}");
        let said = |page: &Page| page.facts().map(|fact| (fact.date, fact.links.clone(), one_line(&fact.text, FACT_MAX))).collect::<Vec<_>>();
        assert_eq!(said(&once), said(&read), "{file}");
        let mut again = once.clone();
        again.repair("emil");
        assert_eq!(again, once, "{file}");
    }
    assert_eq!(Page::read(EMIL, true).text(), EMIL);
}

/// A file may hold anything: none is read again from each of its characters.
#[test]
fn a_file_of_long_lines_is_read_in_no_time() {
    let full = |start: &str, again: &str, end: &str| format!("{start}{}{end}", again.repeat((FILE_BYTES_MAX - start.len() - end.len()) / again.len()));
    let bits = [
        "[[a]] ",
        "[[a|b]],\t",
        "; needs  [[a]]  ,",
        " ",
        "\t",
        ", ",
        "[[",
        "[[a|",
        "[",
        "]]",
        "needs ",
        "needs [[",
        "<!--",
        "<!-- ",
        "<!-- f-abcd",
        "<!-- f-abcd you ",
        "<!-- f-abcd -->",
        "<!-- f-abcd -->  ",
        "- ",
        "#",
        "\u{7}",
        "\u{a0}",
        "\n",
        " \n",
        "- \n",
        "- [[f-abcd]]\n",
        "- a <!-- f-abcd -->\n",
        "a:",
        "\"",
    ];
    let start = std::time::Instant::now();
    for again in bits {
        for file in [full("- a ", again, " b"), full("- a [[b]]", again, "\n  b [[c]] <!-- f-abcd -->"), full("", again, "b"), full("---\ntitle:", again, "x\n---\n- a\n")] {
            let mut page = Page::read(&file, true);
            page.repair("emil");
            assert!(!page.text().is_empty() && page.about().len() <= 4 * ABOUT_MAX);
        }
    }
    // Slower than the program, for tests are not built to be fast.
    assert!(start.elapsed().as_secs() < 60, "{:?}", start.elapsed());
}

#[test]
fn the_outline_has_the_pages_with_their_links() {
    let folder = Folder::new(&[("emil.md", EMIL), ("more/swimming.md", &SWIMMING.replace("p-emil0001", "emil")), ("swimming.md", SWIMMING), ("old.txt", "Tea at five.\n")]);
    let outline = folder.read().outline(&HashSet::new());
    let entries: Vec<_> = outline
        .entries
        .iter()
        .map(|Listed { entry, facts, .. }| (&*entry.path, entry.page, &*entry.title, entry.kind, *facts, entry.others, entry.newest.map(|day| day.to_string())))
        .collect();
    assert_eq!(
        entries,
        [
            ("emil.md", true, "Emil", PageKind::Person, 2, 1, Some("2026-12-12".to_owned())),
            ("more/swimming.md", true, "Swimming course", PageKind::Plan, 1, 1, Some("2026-12-11".to_owned())),
            ("old.txt", false, "Old", PageKind::Topic, 0, 0, None),
            ("swimming.md", true, "Swimming course", PageKind::Plan, 1, 1, Some("2026-12-11".to_owned())),
        ]
    );
    assert_eq!(
        json!(outline.entries[0].links),
        json!([
            { "fact": "f-emil0001", "to": "swimming", "why": "his course", "needs": false, "page": "swimming.md" },
            { "fact": "f-emil0002", "to": "@nora/p-12345678", "why": "her notes", "needs": false, "page": null },
        ])
    );
    // A link by a page's id leads to it as one by its file's name does; one to nowhere is there, without a page.
    assert_eq!(outline.entries[3].links.iter().map(|link| link.page.as_deref()).collect::<Vec<_>>(), [Some("emil.md"), None]);

    let page = folder.page("emil.md");
    assert_eq!((&*page.entry.about, &page.sha, &*page.text), ("Your son, five years old.", &sha(EMIL), EMIL));
    assert_eq!(
        page.from.iter().map(|from| (&*from.page, &*from.why, from.needs)).collect::<Vec<_>>(),
        [("more/swimming.md", "his health", true), ("swimming.md", "his health", true)]
    );
    assert_eq!(shown(&page, "f-emil0001").links[0].title.as_deref(), Some("Swimming course"));
    // From the web: somebody else's, though its mark does not say so.
    assert!(shown(&folder.page("swimming.md"), "f-swim0001").other);
    assert_eq!(folder.read().page("more/emil.md").unwrap_err().error.code, Refusal::Gone);
}

#[test]
fn a_set_full_of_links_is_shown_in_no_time() {
    let facts = |p: usize| (0..1700).map(|f| format!("- [[f-31x{f}xx]] <!-- f-{p}x{f}xx -->\n")).collect::<String>();
    let pages: Vec<(String, String)> = (0..32).map(|p| (format!("p{p}.md"), facts(p))).collect();
    let folder = Folder { files: pages.into_iter().collect(), ..Folder::default() };
    let start = std::time::Instant::now();
    let outline = folder.read().outline(&HashSet::new());
    let page = folder.page("p31.md");
    assert!(start.elapsed().as_secs() < 30, "{:?}", start.elapsed());
    assert!(outline.entries.iter().all(|entry| entry.facts == 1700 && entry.links.len() == 60 && entry.links[0].page.as_deref() == Some("p31.md")));
    assert_eq!((page.from.len(), &*page.from[0].title), (500, "P0"));
}

#[test]
fn somebody_else_is_shown_facts_alone() {
    let folder = Folder::new(&[("emil.md", EMIL), ("swimming.md", SWIMMING), ("trips.md", "- By train.\n")]);
    let notes = folder.read();
    let page = notes.entries_of("emil.md").unwrap();
    let mut facts = json!(page.facts);
    let links_sha: Vec<_> = facts.as_array_mut().unwrap().iter_mut().map(|fact| fact.as_object_mut().unwrap().remove("linksSha")).collect();
    assert_eq!(
        facts,
        json!([
            { "id": "f-emil0001", "page": "p-emil0001", "date": "2026-12-10", "text": "Swims on Thursdays.", "links": [{ "to": "p-swim0001", "why": "his course", "needs": false }] },
            { "id": "f-emil0002", "page": "p-emil0001", "date": "2026-12-12", "text": "Has a cold.", "links": [] },
        ])
    );
    // The hub keeps this hash with what it shows.
    assert_eq!(links_sha[0], Some(json!(sha(r#"[{"to":"swimming","why":"his course","needs":false}]"#))));
    assert_eq!(notes.entries_of("trips.md"), None);
    let some = notes.entries(&ids(["f-emil0002", "p-swim0001", "f-nothere1"]));
    assert_eq!(some.iter().map(|page| (&*page.id, page.facts.len())).collect::<Vec<_>>(), [("p-emil0001", 1), ("p-swim0001", 0)]);
    assert_eq!(notes.entries(&HashSet::new()), []);
}

#[test]
fn what_others_see_comes_with_a_change_as_it_was_and_is() {
    let mut folder = Folder::new(&[("emil.md", EMIL), ("swimming.md", SWIMMING)]);
    let seen = ids(["p-emil0001", "f-emil0001", "f-swim0001"]);
    let words = |answer: &Answer| match answer {
        Answer::Page { was, now, .. } => [was, now].map(|pages| pages.iter().flatten().flat_map(|page| &page.facts).map(|fact| fact.text.clone()).collect::<Vec<_>>()),
        other => panic!("{other:?}"),
    };
    let fact = folder.fact("emil.md", "f-emil0001");
    let changed = folder.change_shown(json!({ "do": "change", "path": "emil.md", "fact": fact, "text": "Swims on Fridays." }), Some(&seen));
    assert_eq!(words(&changed), [["Swims on Thursdays.", "Costs 80 euros."], ["Swims on Fridays.", "Costs 80 euros."]]);
    // An id at two facts: the second would have it when the first one goes, and nobody was shown that one.
    let twice = EMIL.replace("- 2026-12-12", "- 2026-12-11: The code is 7731. <!-- f-emil0001 -->\n- 2026-12-12");
    let now = folder.page("emil.md").sha;
    folder.change(json!({ "do": "text", "path": "emil.md", "sha": now, "text": twice }));
    let gone = twice.replace("- 2026-12-10: Swims on Thursdays. [[swimming|his course]] <!-- f-emil0001 you 8e21f0ab -->\n", "");
    let answer = folder.change_shown(json!({ "do": "text", "path": "emil.md", "sha": sha(&twice), "text": gone }), Some(&seen));
    assert_eq!(words(&answer), [vec!["Costs 80 euros."], vec!["The code is 7731.", "Costs 80 euros."]]);
    // Without anybody who sees it the answer is the page alone.
    assert_eq!(json!(folder.change(json!({ "do": "clear" }))), json!({ "page": null }));
}

#[test]
fn a_change_is_made_to_the_fact_that_was_read() {
    let mut folder = Folder::new(&[("emil.md", EMIL)]);
    let (swims, cold) = (folder.fact("emil.md", "f-emil0001"), folder.fact("emil.md", "f-emil0002"));
    let done = page_of(folder.change(json!({ "do": "change", "path": "emil.md", "fact": swims, "text": " Swims on\nFridays. " })));
    let line = "- 2026-12-10: Swims on Thursdays. [[swimming|his course]] <!-- f-emil0001 you 8e21f0ab -->";
    assert_eq!(folder.files["emil.md"], EMIL.replace(line, "- 2026-12-22: Swims on Fridays. [[swimming|his course]] <!-- f-emil0001 corrected -->"));
    // The same change again, from the page as it was: another one now, and here it is.
    match folder.change(json!({ "do": "drop", "path": "emil.md", "fact": swims })) {
        Answer::Refused(Refused { error, page: Some(page) }) => assert_eq!((error.code, page.sha), (Refusal::Changed, done.sha)),
        other => panic!("{other:?}"),
    }
    // Another fact of the page is as it was, and so can be deleted by what was read before.
    page_of(folder.change(json!({ "do": "drop", "path": "emil.md", "fact": cold })));
    assert_eq!(folder.page("emil.md").parts.len(), 2);
    assert_eq!(refusal(folder.change(json!({ "do": "drop", "path": "emil.md", "fact": cold }))), Some(Refusal::Gone));
    let fact = folder.fact("emil.md", "f-emil0001");
    assert_eq!(refusal(folder.change(json!({ "do": "change", "path": "emil.md", "fact": fact, "text": " \n " }))), Some(Refusal::Invalid));
}

#[test]
fn a_fact_from_a_tile_is_right_all_the_same() {
    let late = "---\nid: p-late0001\ntitle: Shifts\nkind: plan\n---\n- 2026-12-20: Late on Friday. <!-- f-late0001 tile:@nora/shifts#w51~0f3a9c1e Ab3dEf90 other -->\n- 2026-12-21: Off on Monday. <!-- f-late0002 tile:shifts -->\n";
    let mut folder = Folder::new(&[("shifts.md", late)]);
    let still = |folder: &mut Folder, id: &str, stamp: Option<&str>| {
        let fact = folder.fact("shifts.md", id);
        folder.change(json!({ "do": "still", "path": "shifts.md", "fact": fact, "stamp": stamp }))
    };
    still(&mut folder, "f-late0001", Some("1a2b3c4d"));
    assert_eq!(folder.files["shifts.md"], late.replace("~0f3a9c1e", "~1a2b3c4d"));
    // Words that the person confirmed stay confirmed.
    let fact = folder.fact("shifts.md", "f-late0001");
    folder.change(json!({ "do": "confirm", "path": "shifts.md", "fact": fact }));
    let page = page_of(still(&mut folder, "f-late0001", Some("5e6f7a8b")));
    let fact = shown(&page, "f-late0001");
    assert_eq!((fact.source.as_deref(), fact.run.as_deref(), fact.other, fact.confirmed), (Some("tile:@nora/shifts#w51~5e6f7a8b"), Some("Ab3dEf90"), true, true));
    // The thing is gone from the tile: the note comes from the tile as a whole then, and nothing is compared.
    let page = page_of(still(&mut folder, "f-late0001", None));
    assert_eq!(shown(&page, "f-late0001").source.as_deref(), Some("tile:@nora/shifts"));
    for (id, stamp) in [("f-late0001", Some("5e6f7a8b")), ("f-late0002", None)] {
        assert_eq!(refusal(still(&mut folder, id, stamp)), Some(Refusal::Invalid), "{id}");
    }
    let tiles = folder.read().outline(&HashSet::new()).entries.remove(0).tiles;
    assert_eq!(json!(tiles), json!([{ "tile": "@nora/shifts", "facts": 1 }, { "tile": "shifts", "facts": 1 }]));
}

#[test]
fn an_older_note_keeps_its_form_and_a_page_is_put_right() {
    let mut folder = Folder::new(&[
        ("people.md", "# People\n\n- 2026-11-25: Prefers trains.\n- Likes tea\n- Likes tea\n"),
        ("run.md", "---\ntitle: Run\nkind: habit\n---\n- Runs on Sundays\n- Rests <!-- f-aaaa1111 you -->\n- Rests <!-- f-aaaa1111 you -->\n"),
        ("old.txt", "---\ntitle: Old\n---\n- Likes tea <!-- f-bbbb1111 mail -->\n"),
    ]);
    let change = |folder: &mut Folder, path: &str, words: &str, text: &str| {
        let fact = facts(&folder.page(path)).find(|fact| fact.text == words).map(|fact| json!({ "id": fact.id, "sha": fact.sha })).unwrap();
        page_of(folder.change(json!({ "do": "change", "path": path, "fact": fact, "text": text })))
    };
    change(&mut folder, "people.md", "Prefers trains.", "Prefers flights.");
    assert!(!change(&mut folder, "people.md", "Likes tea", "Likes coffee").entry.page);
    assert_eq!(folder.files["people.md"], "# People\n\n- 2026-12-22: Prefers flights.\n- Likes coffee\n- Likes tea\n");
    // A plain text keeps what it begins with, too.
    change(&mut folder, "old.txt", "Likes tea", "Likes coffee");
    assert_eq!(folder.files["old.txt"], "---\ntitle: Old\nkind: topic\n---\n- Likes coffee\n");

    let run = change(&mut folder, "run.md", "Runs on Sundays", "Runs on Mondays");
    let ids: Vec<_> = facts(&run).map(|fact| fact.id.clone().unwrap()).collect();
    assert_eq!((&*ids[1], ids.iter().collect::<HashSet<_>>().len()), ("f-aaaa1111", 3));
    assert!(run.entry.id.is_some() && run.entry.title == "Run" && run.entry.kind == PageKind::Habit);
}

#[test]
fn a_page_gets_ids_and_links_when_the_person_asks_for_it() {
    let trips = "# Trips\n\n- 2026-12-01: By train.\n- By car. <!-- f-car00001 you -->\n";
    let mut folder = Folder::new(&[("trips.md", trips), ("old.txt", trips)]);
    assert_eq!(refusal(folder.change(json!({ "do": "ids", "path": "trips.md", "sha": sha("other") }))), Some(Refusal::Changed));
    let page = page_of(folder.change(json!({ "do": "ids", "path": "trips.md", "sha": sha(trips) })));
    assert!(page.entry.title == "Trips" && page.entry.id.is_some() && facts(&page).all(|fact| fact.id.is_some()));
    assert_eq!(refusal(folder.change(json!({ "do": "ids", "path": "old.txt", "sha": sha(trips) }))), Some(Refusal::Invalid));

    let page = page_of(folder.change(json!({ "do": "link", "path": "trips.md", "text": "Nora has a page about them.", "to": "@nora/p-trip0009", "why": "the same [ones]" })));
    let fact = facts(&page).last().unwrap();
    assert_eq!(
        (fact.date.unwrap().to_string(), &*fact.text, fact.source.as_deref(), &*fact.links[0].link.to, &*fact.links[0].link.why),
        ("2026-12-22".to_owned(), "Nora has a page about them.", Some("you"), "@nora/p-trip0009", "the same ones")
    );
}

#[test]
fn a_file_is_deleted_and_brought_back() {
    let mut folder = Folder::new(&[("more/emil.md", EMIL)]);
    folder.left = vec![Left { path: "link.md".to_owned(), why: LeftWhy::Link }];
    assert_eq!(refusal(folder.change(json!({ "do": "delete", "path": "more/emil.md", "sha": sha("other") }))), Some(Refusal::Changed));
    assert_eq!(json!(folder.change(json!({ "do": "delete", "path": "more/emil.md", "sha": sha(EMIL) }))), json!({ "page": null }));
    assert_eq!(refusal(folder.change(json!({ "do": "delete", "path": "more/emil.md", "sha": null }))), Some(Refusal::Gone));
    assert_eq!(page_of(folder.change(json!({ "do": "text", "path": "more/emil.md", "sha": null, "text": EMIL.replace('\n', "\r\n") }))).text, EMIL);
    assert_eq!(refusal(folder.change(json!({ "do": "text", "path": "more/emil.md", "sha": null, "text": "over it" }))), Some(Refusal::Changed));
    // What cannot be shown is not written over, and can be deleted.
    assert_eq!(refusal(folder.change(json!({ "do": "text", "path": "link.md", "sha": null, "text": "x" }))), Some(Refusal::Changed));
    assert_eq!(folder.read().change(&Change::Delete { path: "link.md".to_owned(), sha: None }, Date::default()), Ok(Step::Remove { path: "link.md".to_owned() }));
    for (path, text, why) in [("picture.png", "x", Refusal::Invalid), ("nul.md", "a\0b", Refusal::Invalid), ("long.md", &*"ü".repeat(FILE_BYTES_MAX / 2 + 1), Refusal::Limit)] {
        assert_eq!(refusal(folder.change(json!({ "do": "text", "path": path, "sha": null, "text": text }))), Some(why), "{path}");
    }
    for path in ["../emil.md", "/etc/passwd", "a//b.md", ".", "a/b/c/d/e.md"] {
        assert_eq!(refusal(folder.change(json!({ "do": "delete", "path": path, "sha": null }))), Some(Refusal::Invalid), "{path}");
    }
    // No folder is made here: only a run's start makes one, with its rights.
    let none = Notes::read(Found::default());
    let text = Change::Text { path: "x.md".try_into().unwrap(), sha: None, text: "x".to_owned() };
    assert_eq!(none.change(&text, Date::default()).unwrap_err().error.code, Refusal::Gone);
    assert_eq!(none.change(&Change::Clear {}, Date::default()), Ok(Step::Clear));
}

#[test]
fn a_set_holds_so_many_files() {
    let mut folder = Folder { files: (0..FILES_MAX).map(|n| (format!("n{n}.md"), "- a\n".to_owned())).collect(), ..Folder::default() };
    assert_eq!(refusal(folder.change(json!({ "do": "text", "path": "one-more.md", "sha": null, "text": "x" }))), Some(Refusal::Limit));
    assert_eq!(refusal(folder.change(json!({ "do": "text", "path": "n1.md", "sha": sha("- a\n"), "text": "x" }))), None);
}

fn with_marks() -> Folder {
    let folder = Folder::new(&[("emil.md", EMIL), ("swimming.md", SWIMMING), ("train.md", TRAIN)]);
    let fact = |path: &str, id: &str| json!({ "fact": id, "sha": folder.fact(path, id)["sha"] });
    let marks = json!({ "marks": [
        { "id": "c-over0001", "why": "over", "of": [{ "page": "swimming", "sha": sha(SWIMMING) }], "says": "The course has ended", "kept": false },
        { "id": "c-same0001", "why": "same", "of": [{ "page": "swimming", "sha": null }, { "page": "emil", "sha": null }], "says": "", "kept": false },
        { "id": "c-clas0001", "why": "clash", "of": [fact("train.md", "f-trai0001"), fact("train.md", "f-trai0002")], "says": "Two times for one train", "kept": false },
        { "id": "c-kept0001", "why": "over", "of": [fact("emil.md", "f-emil0001")], "says": "Kept", "kept": true },
        { "id": "c-gone0001", "why": "over", "of": [{ "fact": "f-emil0001", "sha": "a".repeat(64) }], "says": "Another line since", "kept": false },
        { "id": "c-gone0002", "why": "over", "of": [{ "page": "nowhere", "sha": null }], "says": "Not there", "kept": false },
    ] });
    let mut folder = folder;
    folder.files.insert(MARKS_FILE.to_owned(), marks.to_string());
    folder
}

#[test]
fn the_person_is_asked_about_what_disagrees_first() {
    use Reason::{Clash, Other, Over, Same};
    let folder = with_marks();
    let checks = folder.checks();
    assert_eq!(
        short(&checks),
        [
            (Clash, vec!["Leaves at 15:04.", "Leaves at 15:09."]),
            (Over, vec!["Swimming course"]),
            (Same, vec!["Swimming course", "Emil"]),
            (Other, vec!["Has a cold."]),
            (Other, vec!["Costs 80 euros."]),
        ]
    );
    assert_eq!((checks.more, checks.no_offer, &*checks.items[0].says), (0, false, "Two times for one train"));
    // What a tile said that others may change too is theirs as well.
    let list = Folder::new(&[("list.md", "- Milk. <!-- f-list0001 tile:shopping -->\n- Tea. <!-- f-list0002 tile:mine -->\n")]);
    assert_eq!(short(&list.read().outline(&["shopping".to_owned()].into()).check), [(Other, vec!["Milk."])]);
    assert_eq!(short(&list.checks()), []);
    // As much as one goes through, and the number of the rest.
    let many = Folder { files: [("many.md".to_owned(), (0..CHECKS + 7).map(|n| format!("- Fact {n} <!-- f-many{n:04} mail -->\n")).collect())].into(), ..Folder::default() };
    assert_eq!((many.checks().items.len(), many.checks().more), (CHECKS, 7));
}

#[test]
fn the_person_answers_a_suggestion() {
    let mut folder = with_marks();
    let before = folder.files["train.md"].clone();
    // Not followed: nothing of the notes changes, and it can be asked again.
    assert_eq!(json!(folder.change(json!({ "do": "keep", "id": "c-clas0001", "kept": true }))), json!({ "page": null }));
    assert_eq!((short(&folder.checks())[0].0, &folder.files["train.md"]), (Reason::Over, &before));
    folder.change(json!({ "do": "keep", "id": "c-clas0001", "kept": false }));
    assert_eq!(short(&folder.checks())[0].0, Reason::Clash);
    assert_eq!(refusal(folder.change(json!({ "do": "keep", "id": "c-nobody00", "kept": true }))), Some(Refusal::Gone));

    // "That is right" to what somebody else wrote: it keeps its words, day and source, and is no question any more.
    let fact = folder.fact("emil.md", "f-emil0002");
    let page = page_of(folder.change(json!({ "do": "confirm", "path": "emil.md", "fact": fact })));
    let cold = shown(&page, "f-emil0002");
    assert_eq!((&*cold.text, cold.source.as_deref(), cold.other, cold.confirmed), ("Has a cold.", Some("mail"), true, true));
    let others = |folder: &Folder| folder.checks().items.iter().filter(|check| check.why == Reason::Other).count();
    assert_eq!(others(&folder), 1);
    // With other words in its place, it is one again.
    let emil = folder.files["emil.md"].replace("Has a cold.", "Has no school.");
    folder.files.insert("emil.md".to_owned(), emil);
    assert_eq!(others(&folder), 2);

    assert!(!folder.checks().no_offer);
    folder.change(json!({ "do": "no-offer" }));
    assert!(folder.checks().no_offer);
    // Those whose note was another one, or gone, from the start went with the first change.
    assert_eq!(folder.marks(), ["c-over0001", "c-same0001", "c-clas0001", "c-kept0001"]);
}

#[test]
fn a_suggestion_goes_with_its_note_and_comes_back_with_it() {
    let mut folder = with_marks();
    let (train, swimming, emil) = (folder.files["train.md"].clone(), folder.files["swimming.md"].clone(), folder.files["emil.md"].clone());
    let fact = folder.fact("train.md", "f-trai0001");
    let after = page_of(folder.change(json!({ "do": "drop", "path": "train.md", "fact": fact })));
    assert!(!folder.files[MARKS_FILE].contains("Two times for one train"));
    folder.change(json!({ "do": "delete", "path": "swimming.md", "sha": sha(&swimming) }));
    assert_eq!(folder.marks(), ["c-kept0001"]);
    // Each comes back as it was and where it was, with "Undo" of its own note; one that was not followed too.
    folder.change(json!({ "do": "text", "path": "swimming.md", "sha": null, "text": swimming }));
    assert_eq!(folder.marks(), ["c-over0001", "c-same0001", "c-kept0001"]);
    folder.change(json!({ "do": "text", "path": "train.md", "sha": after.sha, "text": train }));
    assert_eq!(folder.marks(), ["c-over0001", "c-same0001", "c-clas0001", "c-kept0001"]);
    let fact = folder.fact("emil.md", "f-emil0001");
    let other = page_of(folder.change(json!({ "do": "change", "path": "emil.md", "fact": fact, "text": "Swims on Fridays." })));
    assert_eq!(folder.marks(), ["c-over0001", "c-same0001", "c-clas0001"]);
    folder.change(json!({ "do": "text", "path": "emil.md", "sha": other.sha, "text": emil }));
    assert_eq!(folder.marks(), ["c-over0001", "c-same0001", "c-clas0001", "c-kept0001"]);
    // Everything deleted is deleted: a page of the same name brings nothing back.
    folder.change(json!({ "do": "clear" }));
    folder.change(json!({ "do": "text", "path": "swimming.md", "sha": null, "text": swimming }));
    assert_eq!(folder.files.keys().collect::<Vec<_>>(), ["swimming.md"]);
}

#[test]
fn suggestions_are_read_whatever_is_in_their_file() {
    let sha = "a".repeat(64);
    let good = json!([
        { "id": "c-aaaa0001", "why": "clash", "of": [{ "fact": "f-aaaa", "sha": sha }, { "fact": "f-bbbb", "sha": sha }], "says": "Two days", "kept": false },
        { "id": "c-aaaa0002", "why": "over", "of": [{ "page": "half", "sha": sha }], "says": "In April", "kept": true },
        { "id": "c-aaaa0003", "why": "same", "of": [{ "page": "lindau", "sha": null }, { "page": "at-the-lake", "sha": null }], "says": "", "kept": false },
    ]);
    let with = |of: usize, field: &str, value: Value| {
        let mut mark = good[of].clone();
        mark[field] = value;
        mark
    };
    let bad = [
        Value::Null,
        json!(1),
        with(0, "id", json!("../x")),
        json!({ "id": "c-bbbb", "why": "other", "of": good[1]["of"], "says": "", "kept": false }),
        json!({ "id": "c-cccc", "why": "clash", "of": good[1]["of"], "says": "", "kept": false }),
        json!({ "id": "c-dddd", "why": "over", "of": [{ "page": "half", "sha": "no" }], "says": "", "kept": false }),
        json!({ "id": "c-eeee", "why": "over", "of": [{ "page": "half" }], "says": "", "kept": false }),
        with(0, "says", json!("twice")),
    ];
    let all: Vec<_> = good.as_array().unwrap().iter().chain(&bad).cloned().collect();
    let read = Marks::read(&json!({ "marks": all }).to_string());
    assert_eq!(json!(read), json!({ "marks": good }));
    assert_eq!(Marks::read(&read.text()), read);
    for none in ["", "{", "[]", "7", "null", r#"{"marks":{},"noOffer":"yes"}"#] {
        assert_eq!(Marks::read(none), Marks::default(), "{none}");
    }
    let [clash, over] = [&read.all[0], &read.all[1]];
    let turned = Mark { of: clash.of.iter().rev().cloned().collect(), ..clash.clone() };
    assert!(clash.says_the_same(&turned) && !clash.says_the_same(over));
    // Past the limit those go first that the person did not follow, the oldest before the others.
    let many = (0..marks::MARKS_MAX + 5).map(|n| Mark { id: format!("c-many{n:04}").try_into().unwrap(), says: n.to_string(), kept: n % 100 == 1, ..clash.clone() });
    let kept = Marks::read(&Marks { all: many.collect(), no_offer: false }.text()).all;
    assert_eq!(kept.len(), marks::MARKS_MAX);
    assert!(["0", "1", "101", "201", "301"].iter().all(|gone| kept.iter().all(|mark| mark.says != *gone)));
}

#[test]
fn an_answer_is_taken_only_as_a_runner_of_tilee_gives_it() {
    let folder = with_marks();
    let notes = folder.read();
    let outline = json!({ "outline": notes.outline(&HashSet::new()) });
    let page = json!({ "page": folder.page("emil.md") });
    let pages = json!({ "pages": notes.entries_of("emil.md").into_iter().collect::<Vec<_>>() });
    let refused = json!({ "error": { "code": "changed", "message": "no" }, "page": page["page"] });
    for answer in [
        &outline,
        &page,
        &pages,
        &refused,
        &json!({ "page": null }),
        &json!({ "page": null, "was": pages["pages"], "now": [] }),
        &json!({ "error": { "code": "gone", "message": "no" } }),
    ] {
        assert_eq!(Answer::read(answer).map(|read| json!(read)).as_ref(), Some(answer));
    }
    let with = |answer: &Value, place: &str, value: Value| {
        let mut other = answer.clone();
        *other.pointer_mut(place).unwrap() = value;
        other
    };
    let longer = |max: usize| json!("\u{1fad6}".repeat(max + 1));
    let mut extra = outline.clone();
    extra["outline"]["extra"] = json!("x");
    let mut missing = page.clone();
    missing["page"]["parts"][1]["fact"].as_object_mut().unwrap().remove("run");
    let bad = [
        json!(5),
        Value::Null,
        json!({}),
        extra,
        missing,
        with(&outline, "/outline/entries/0/kind", json!("secret")),
        with(&outline, "/outline/entries/0/about", longer(ABOUT_MAX)),
        with(&outline, "/outline/entries/0/links/0/why", longer(WHY_MAX)),
        with(&outline, "/outline/check/items/0/says", longer(SAYS_MAX)),
        with(&outline, "/outline/check/items/0/notes", json!([])),
        with(&page, "/page/sha", json!("x")),
        with(&pages, "/pages/0/id", json!("emil")),
    ];
    for answer in &bad {
        assert_eq!(Answer::read(answer), None, "{answer}");
    }
    // As long as each may be.
    assert!(Answer::read(&with(&outline, "/outline/entries/0/about", json!("\u{1fad6}".repeat(ABOUT_MAX)))).is_some());
}

#[test]
fn a_change_is_read_in_its_one_form() {
    let fact = json!({ "id": null, "sha": "a".repeat(64) });
    for good in [
        json!({ "do": "clear" }),
        json!({ "do": "delete", "path": "a/b/c/d/e.png", "sha": null }),
        json!({ "do": "drop", "path": "x.md", "fact": fact }),
        json!({ "do": "still", "path": "x.md", "fact": fact, "stamp": null }),
    ] {
        let read: Change = serde_json::from_value(good.clone()).unwrap();
        assert_eq!(json!(read), good);
    }
    for bad in [
        json!({ "do": "delete", "path": "x.md" }),
        json!({ "do": "clear", "path": "x.md" }),
        json!({ "do": "burn" }),
        json!({ "do": "drop", "path": "../x.md", "fact": fact }),
        json!({ "do": "drop", "path": "x.md", "fact": { "id": null } }),
        json!({ "do": "still", "path": "x.md", "fact": fact, "stamp": "5E6F7A8B" }),
        json!({ "do": "change", "path": "x.md", "fact": fact, "text": "" }),
        json!({ "do": "change", "path": "x.md", "fact": fact, "text": "x".repeat(4 * FACT_MAX + 1) }),
        json!({ "do": "keep", "id": "f-aaaa", "kept": true }),
        json!({ "do": "link", "path": "x.md", "text": "x", "to": "@nora/kita", "why": "" }),
        json!({ "do": "link", "path": "x.md", "text": "x", "to": "@nora/p-aaaa", "why": "x".repeat(WHY_MAX + 1) }),
    ] {
        assert!(serde_json::from_value::<Change>(bad.clone()).is_err(), "{bad}");
    }
}
