use std::fs;
use std::path::Path;

use super::*;
use crate::problem::Problem;

const PAGE: &str = "<p>1</p>";

fn text(value: &Value) -> String {
    value.to_string()
}

fn card() -> Value {
    json!({ "version": 2, "size": { "w": 4, "h": 3 }, "tags": ["water"], "credit": "Mira", "licence": "Apache-2.0", "en": { "title": "Water", "description": "How much you drank" }, "de": { "title": "Wasser", "description": "Wie viel du getrunken hast" } })
}

fn files(files: &[(&str, &str)]) -> Files {
    files.iter().map(|(name, content)| ((*name).to_owned(), content.as_bytes().to_vec())).collect()
}

/// An idea that is as it should be, but for what `change` does to its files.
fn idea(change: impl FnOnce(&mut Files)) -> Files {
    let manifest = json!({ "version": 1, "title": "Water", "size": { "w": 4, "h": 3 } });
    let mut files = files(&[(Card::FILE, &text(&card())), ("index.html", PAGE), ("widget.json", &text(&manifest)), ("example.json", "{ \"glasses\": 3 }")]);
    change(&mut files);
    files
}

fn with_card(field: &str, value: Value) -> Files {
    let mut card = card();
    card[field] = value;
    idea(|files| _ = files.insert(Card::FILE.into(), text(&card).into()))
}

fn about() -> Value {
    json!({ "version": 3, "package": "Yt_Dlp", "hosts": ["www.youtube.com", "*.googlevideo.com"], "purpose": { "en": "Fetches films", "de": "Holt Filme" } })
}

fn project(change: impl FnOnce(&mut Files)) -> Files {
    let lock = format!("certifi==2025.1.1 --hash=sha256:{0}\nyt-dlp==2025.1.1 --hash=sha256:{0} --hash=sha256:{0}\n", "ab".repeat(32));
    let mut files = files(&[(Project::FILE, &text(&about())), (Project::LOCK, &lock)]);
    change(&mut files);
    files
}

fn with_about(field: &str, value: Value) -> Files {
    let mut about = about();
    about[field] = value;
    project(|files| _ = files.insert(Project::FILE.into(), text(&about).into()))
}

fn told<T: std::fmt::Debug>(judged: Result<T, Vec<Problem>>) -> Vec<String> {
    let problems = judged.unwrap_err();
    problems.iter().map(|problem| format!("{} {}: {}", problem.file, json!(problem.reason).as_str().unwrap(), problem.message)).collect()
}

/// What is wrong with an idea, without the reasons and the sentence around.
fn idea_told(files: &Files) -> Vec<String> {
    told(Idea::of_folder("water", files, None)).iter().map(|said| said.replace("idea.json idea_json: idea.json is not accepted as it is: ", "")).collect()
}

fn project_told(files: &Files) -> Vec<String> {
    told(Project::of_folder("films", files)).iter().map(|said| said.replace("project.json project_json: project.json is not accepted as it is: ", "")).collect()
}

fn folder(at: &Path) -> Files {
    fs::read_dir(at).unwrap().map(|file| file.unwrap()).map(|file| (file.file_name().into_string().unwrap(), fs::read(file.path()).unwrap())).collect()
}

#[test]
fn the_products_own_gallery_is_as_it_should_be_and_its_index_is_the_one_made_of_it() {
    let gallery = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gallery/shared");
    let written = fs::read_to_string(gallery.join(Index::FILE)).unwrap();
    let index = Index::read(written.as_bytes()).unwrap();
    let ideas: Vec<_> = index.ideas.into_iter().map(Result::unwrap).collect();
    let projects: Vec<_> = index.projects.into_iter().map(Result::unwrap).collect();
    assert_eq!(Index::text(&ideas, &projects), written);
    for listed in &ideas {
        let files = folder(&gallery.join(listed.address("")));
        let idea = Idea::judge(listed, files.clone(), Some("Apache-2.0")).unwrap();
        assert!(idea.project().is_none_or(|name| projects.iter().any(|project| project.name == name)));
        assert_eq!(Idea::of_folder(&listed.name, &files, None), Ok((listed.clone(), idea)));
    }
    for listed in &projects {
        let files = folder(&gallery.join(listed.address("")));
        let project = Project::judge(listed, files.clone()).unwrap();
        assert_eq!(Project::of_folder(&listed.name, &files), Ok((listed.clone(), project)));
    }
    assert!(!ideas.is_empty() && !projects.is_empty());
}

#[test]
fn an_index_lists_ideas_and_projects_by_name_with_each_file_at_its_address() {
    let (water, _) = Idea::of_folder("water", &idea(|_| ()), None).unwrap();
    let air = Listed { name: "air".into(), ..water.clone() };
    let (films, _) = Project::of_folder("films", &project(|_| ())).unwrap();
    let written = Index::text(&[water.clone(), air.clone()], std::slice::from_ref(&films));
    assert_eq!(Index::read(written.as_bytes()), Ok(Index { ideas: vec![Ok(air), Ok(water.clone())], projects: vec![Ok(films.clone())] }));
    assert_eq!((water.address("idea.json"), films.address("lock.txt")), ("tiles/water/idea.json".into(), "projects/films/lock.txt".into()));
    assert_eq!(water.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["idea.json", "index.html", "widget.json", "example.json"]);
    assert_eq!(water.size(), idea(|_| ()).values().map(Vec::len).sum::<usize>());
}

#[test]
fn what_is_listed_is_kept_in_its_form_and_has_one_digest() {
    let hash = "ab".repeat(32);
    let kept = json!({ "name": "water", "version": 2, "en": { "title": "Water", "description": "How much" }, "files": [{ "path": "idea.json", "sha256": hash, "size": 9 }] });
    let water: Listed = serde_json::from_value(kept.clone()).unwrap();
    assert_eq!(json!(water).to_string(), kept.to_string());
    let films = json!({ "name": "films", "version": 1, "files": [{ "path": "project.json", "sha256": hash, "size": 9 }, { "path": "lock.txt", "sha256": hash, "size": 9 }] });
    let films: Listed = serde_json::from_value(films).unwrap();
    assert_eq!(films.words, None);
    // As the hub has them on record.
    assert_eq!(&*water.digest(), "2df518d6dc338bfa14f389b617200ef0581fb96429045ecee7881440799fc96e");
    assert_eq!(&*films.digest(), "c88bd352242f1afbb7196c7221254c7590ac7b7ec6aa0a9c5f9871c8849a6228");
}

#[test]
fn an_index_of_another_form_is_not_taken() {
    let refused = |index: &str| Index::read(index.as_bytes()).unwrap_err();
    let form = "index.json is not { \"format\": 1, \"ideas\": [...], \"projects\": [...] }";
    for other in [
        "[]",
        "{}",
        r#"{ "format": 2, "ideas": [] }"#,
        r#"{ "format": 1 }"#,
        r#"{ "format": 1, "ideas": {} }"#,
        r#"{ "format": 1, "ideas": [], "projects": 1 }"#,
        r#"{ "format": 1, "ideas": [], "more": 1 }"#,
    ] {
        assert_eq!(refused(other), form, "{other}");
    }
    assert_eq!(refused("{"), "index.json is not JSON in UTF-8");
    assert_eq!(Index::read(b"\xff"), Err("index.json is not JSON in UTF-8".into()));
    assert_eq!(Index::read(&vec![b' '; Index::MAX_BYTES + 1]), Err("index.json is larger than 1 MB".into()));
    assert_eq!(refused(&text(&json!({ "format": 1, "ideas": vec![1; 501] }))), "index.json lists 501 ideas; a hub takes at most 500 from one gallery");
    assert_eq!(refused(&text(&json!({ "format": 1, "ideas": [], "projects": vec![1; 101] }))), "index.json lists 101 projects; a hub takes at most 100 from one gallery");
    assert_eq!(refused(r#"{ "format": 1, "ideas": [{ "name": "a" }, { "name": "a", "version": 1 }] }"#), "index.json lists a twice");
    assert_eq!(refused(r#"{ "format": 1, "ideas": [], "projects": [{ "name": "a" }, { "name": "a" }] }"#), "index.json lists the project a twice");
    assert_eq!(Index::read(br#"{ "format": 1, "ideas": [] }"#), Ok(Index { ideas: vec![], projects: vec![] }));
}

type Change<'a> = &'a dyn Fn(&mut Value);

#[test]
fn what_an_index_describes_wrongly_is_left_out_alone() {
    let (water, _) = Idea::of_folder("water", &idea(|_| ()), None).unwrap();
    let (films, _) = Project::of_folder("films", &project(|_| ())).unwrap();
    let written: Value = serde_json::from_str(&Index::text(&[water], &[films])).unwrap();
    let not_listed = |all: &str, change: Change| {
        let mut index = written.clone();
        change(&mut index[all][0]);
        let index = Index::read(text(&index).as_bytes()).unwrap();
        let mut all = if all == "ideas" { index.ideas } else { index.projects };
        let not = all.remove(0).unwrap_err();
        let [problem] = &not.problems[..] else { panic!("{not:?}") };
        assert_eq!((problem.file.as_str(), problem.reason), (Index::FILE, Reason::Index));
        let (_, problem) = problem.message.split_once("as it should: ").unwrap();
        (not.name.clone(), problem.to_owned())
    };
    let ideas: [(Change, &str); 17] = [
        (&|idea| idea["version"] = json!(0), "\"version\" must be a whole number from 1"),
        (&|idea| idea["version"] = json!(1_000_001), "\"version\" must be a whole number from 1"),
        (&|idea| idea["hidden"] = json!(true), "it has a field \"hidden\", which the index does not have for an idea"),
        (&|idea| _ = idea.as_object_mut().unwrap().remove("en"), "\"en\" is required: the card's title and description in English"),
        (&|idea| idea["de"] = json!("Wasser"), "\"de\" must be { \"title\", \"description\" }"),
        (&|idea| idea["en"]["title"] = json!(" "), "\"en\".title must be 1 to 80 characters"),
        (&|idea| idea["en"]["title"] = json!("Wa\u{202e}ter"), "\"en\".title has a control character, one that changes the direction of text, or another that does not show"),
        (&|idea| idea["en"]["title"] = json!("\u{3164}"), "\"en\".title has a control character, one that changes the direction of text, or another that does not show"),
        (
            &|idea| idea["en"]["description"] = json!("Wa\u{ad}ter"),
            "\"en\".description has a control character, one that changes the direction of text, or another that does not show",
        ),
        (&|idea| idea["files"] = json!([]), "\"files\" must list 1 to 8 files"),
        (&|idea| idea["files"][0]["mode"] = json!(1), "each file is { \"path\", \"sha256\", \"size\" }"),
        (&|idea| idea["files"][0]["path"] = json!("tiles/other/idea.json"), "\"tiles/other/idea.json\" is not in its folder, tiles/water/"),
        (&|idea| idea["files"][1]["path"] = json!("tiles/water/../x"), "\"tiles/water/../x\" is not a file an idea may have"),
        (&|idea| idea["files"][1]["path"] = json!("tiles/water/idea.json"), "tiles/water/idea.json is named twice"),
        (&|idea| idea["files"][1]["sha256"] = json!("AB"), "the sha256 of tiles/water/index.html must be 64 lowercase hexadecimal digits"),
        (&|idea| idea["files"][0]["size"] = json!(16 * 1024 + 1), "tiles/water/idea.json is larger than an idea's file may be"),
        (&|idea| idea["files"][0]["path"] = json!("tiles/water/playbook.md"), "the files must include idea.json"),
    ];
    for (change, problem) in ideas {
        assert_eq!(not_listed("ideas", change), (Some("water".into()), problem.into()));
    }
    let large = |idea: &mut Value| (1..4).for_each(|file| idea["files"][file]["size"] = json!(200 * 1024));
    assert_eq!(not_listed("ideas", &large).1, "the files are larger together than an entry may be");
    assert_eq!(not_listed("ideas", &|idea| *idea = json!(1)), (None, "an idea of the index must be an object".into()));
    assert_eq!(not_listed("ideas", &|idea| idea["name"] = json!("../x")).0, None);
    assert_eq!(not_listed("projects", &|project| project["name"] = json!("board")).0, None);
    assert_eq!(not_listed("projects", &|project| project["en"] = json!(1)).1, "it has a field \"en\", which the index does not have for a project");
    assert_eq!(not_listed("projects", &|project| project["files"][0]["path"] = json!("projects/films/main.py")).1, "\"projects/films/main.py\" is not a file a project may have");
    assert_eq!(not_listed("projects", &|project| _ = project["files"].as_array_mut().unwrap().pop()).1, "\"files\" must list project.json and lock.txt");
}

#[test]
fn only_the_very_files_that_are_listed_are_judged() {
    let (listed, water) = Idea::of_folder("water", &idea(|_| ()), None).unwrap();
    assert_eq!(Idea::judge(&listed, idea(|files| _ = files.insert("more.txt".into(), vec![])), None), Ok(water));
    let changed = idea(|files| {
        files.insert("index.html".into(), "<p>2</p>".into());
        files.remove("example.json");
    });
    assert_eq!(
        told(Idea::judge(&listed, changed, None)),
        [
            "index.html hash: This file is not the one the gallery's index names: its hash or its size differs.",
            "example.json missing: The gallery's index names this file, and it could not be read.",
        ]
    );
    let (listed, _) = Project::of_folder("films", &project(|_| ())).unwrap();
    let changed = project(|files| files.get_mut(Project::LOCK).unwrap().push(b'\n'));
    assert_eq!(told(Project::judge(&listed, changed)), ["lock.txt hash: This file is not the one the gallery's index names: its hash or its size differs."]);
}

#[test]
fn an_index_says_what_the_folder_says() {
    let (mut listed, _) = Idea::of_folder("water", &idea(|_| ()), None).unwrap();
    listed.version = 3;
    listed.words.as_mut().unwrap().de = None;
    assert_eq!(
        told(Idea::judge(&listed, idea(|_| ()), None)),
        [
            "idea.json index: The gallery's index does not describe this idea as it should: its version is 3, and idea.json says 2",
            "idea.json index: The gallery's index does not describe this idea as it should: its German title and description are not those of idea.json",
        ]
    );
    let (mut listed, _) = Project::of_folder("films", &project(|_| ())).unwrap();
    listed.version = 4;
    assert_eq!(
        told(Project::judge(&listed, project(|_| ()))),
        ["project.json index: The gallery's index does not describe this project as it should: its version is 4, and project.json says 3"]
    );
}

#[test]
fn a_card_has_its_fields_and_no_other() {
    let version = "\"version\" must be a whole number from 1";
    let size = "\"size\" must be { \"w\": 1 to 12, \"h\": 1 to 48 }, the tile's size";
    let tags = "\"tags\" must be at most 12 different words of lowercase letters, digits and hyphens";
    let licence = "\"licence\" must name the licence by its SPDX identifier, such as Apache-2.0";
    let credit = "\"credit\" is a name as its maker wants to be credited, never a handle, a mail address or an address of a site";
    for (field, value, problem) in [
        ("version", json!("2"), version),
        ("size", json!({ "w": 13, "h": 3 }), size),
        ("size", json!({ "w": 4, "h": 3, "d": 1 }), size),
        ("tags", json!(["a", "a"]), tags),
        ("tags", json!(["-a"]), tags),
        ("tags", json!("a"), tags),
        ("licence", json!("Apache 2"), licence),
        ("credit", json!(1), "\"credit\" must be a name, or left out"),
        ("credit", json!("x".repeat(61)), "\"credit\" must be 1 to 60 characters, or left out"),
        ("credit", json!("Mi\u{200f}ra"), "\"credit\" has a control character, one that changes the direction of text, or another that does not show"),
        ("credit", json!("@mira"), credit),
        ("credit", json!("mira.dev"), credit),
        ("colour", json!("red"), "it has a field \"colour\", which idea.json does not have"),
        ("en", Value::Null, "\"en\" must be { \"title\", \"description\" }"),
        ("de", json!({ "title": "Wasser" }), "\"de\".description must be 1 to 500 characters"),
    ] {
        assert_eq!(idea_told(&with_card(field, value)), [problem], "{field}");
    }
    let credited = |credit: Value| Idea::of_folder("water", &with_card("credit", credit), None).unwrap().1.card.credit;
    assert_eq!((credited(Value::Null), credited(json!("J. R. Müller"))), (None, Some("J. R. Müller".into())));
    assert_eq!(idea_told(&idea(|files| _ = files.insert(Card::FILE.into(), b"[]".to_vec()))), ["it must be an object"]);
}

#[test]
fn a_card_is_written_as_it_is_read() {
    let (_, idea) = Idea::of_folder("water", &idea(|_| ()), None).unwrap();
    let text = idea.card.text();
    assert!(text.starts_with("{\n  \"version\": 2,\n  \"size\": {\n") && text.ends_with("}\n"));
    assert_eq!(parse(&text).unwrap(), card());
    assert_eq!(idea.card_text, card().to_string());
    let plain = Card { credit: None, words: Worded { de: None, ..idea.card.words.clone() }, ..idea.card.clone() };
    assert!(!plain.text().contains("credit") && !plain.text().contains("\"de\""));
    assert_eq!((idea.card.words.to(Language::De).title.as_str(), plain.words.to(Language::De).title.as_str()), ("Wasser", "Water"));
}

#[test]
fn an_idea_is_a_tile_that_others_may_get() {
    let of = |name: &str, content: &str| idea_told(&idea(|files| _ = files.insert(name.into(), content.into())));
    assert_eq!(of("index.html", "<script>fetch('/x')</script>").len(), 1);
    assert_eq!(of("example.json", "{ \"mail\": \"ann@example.org\" }"), ["example.json email: An email address is in this line."]);
    assert_eq!(of("widget.json", r#"{ "version": 1, "title": "Water", "size": { "w": 5, "h": 3 } }"#), ["\"size\" is 4 by 3, and widget.json gives the tile 5 by 3"]);
    let from = r#"{ "version": 1, "title": "Water", "size": { "w": 4, "h": 3 }, "from": { "source": "ci", "version": "1" } }"#;
    assert_eq!(of("widget.json", from), ["widget.json from: widget.json says where it was taken from (\"from\"); an idea leaves that out, and a take writes it."]);
    let mut mailed = card();
    mailed["en"]["description"] = json!("Write to ann@example.org");
    assert_eq!(of(Card::FILE, &text(&mailed)), ["idea.json email: An email address is in this line."]);
    assert_eq!(
        told(Idea::of_folder("water", &idea(|_| ()), Some("MIT"))),
        ["idea.json licence: The product's gallery takes ideas under Apache-2.0 only; idea.json says Apache-2.0."]
    );
}

#[test]
fn an_idea_names_a_project_and_then_may_have_jobs() {
    let manifest = json!({ "version": 1, "title": "Water", "size": { "w": 4, "h": 3 }, "project": "films", "jobs": { "all": { "command": "./job.py", "title": "All" } } });
    let files = idea(|files| {
        files.insert("widget.json".into(), text(&manifest).into());
        files.insert("job.py".into(), b"print(1)".to_vec());
    });
    let (_, water) = Idea::of_folder("water", &files, None).unwrap();
    assert_eq!(water.project(), Some("films"));
    assert_eq!(Idea::of_folder("water", &idea(|_| ()), None).unwrap().1.project(), None);
}

#[test]
fn a_folder_holds_its_files_and_nothing_else() {
    let files = idea(|files| {
        files.remove(Card::FILE);
        files.insert("style.css".into(), vec![]);
        files.insert("index.html".into(), b"\xff".to_vec());
    });
    assert_eq!(
        told(Idea::of_folder("Water", &files, None)),
        [
            ". name: Water is not an idea's name: lowercase letters, digits and hyphens, at most 40 characters.",
            "style.css not_allowed: Only idea.json, index.html, widget.json, example.json, scripts named refresh.*, connect.* or job.* and playbook.md may be in an idea's folder.",
            "index.html not_text: This file is not text.",
            "idea.json missing: idea.json is missing: it holds the card's texts, the version and the licence.",
        ]
    );
    let large = "x".repeat(16 * 1024 + 1);
    assert_eq!(
        idea_told(&idea(|files| _ = files.insert(Card::FILE.into(), large.clone().into()))),
        ["idea.json too_large: idea.json is not accepted as it is: it is larger than 16 KB"]
    );
    // How large its instructions may be, they say themselves, with how large they are.
    assert_eq!(idea_told(&idea(|files| _ = files.insert("playbook.md".into(), large.clone().into()))).len(), 1);
    let files = project(|files| {
        files.remove(Project::LOCK);
        files.insert("main.py".into(), vec![]);
        files.insert(Project::FILE.into(), large.into());
    });
    let only = "A project's folder holds exactly project.json and lock.txt: no other file, no folder and no link.";
    let too_large = "project.json too_large: This file is larger than 8 KB, the most a project's project.json may be.";
    assert_eq!(told(Project::of_folder("films", &files)), [format!("main.py not_allowed: {only}"), too_large.into(), format!("lock.txt missing: {only}")]);
}

#[test]
fn a_project_reaches_hosts_that_everybody_has() {
    let told = |host: &str| project_told(&with_about("hosts", json!([host]))).remove(0);
    for address in ["1.2.3.4", "127.0.0.1", "[::1]", "a.org:443"] {
        assert!(told(address).contains(" is an address; "), "{address}");
    }
    for no_name in ["", "com", "A.org", "https", "a..org", "*.*.org", "a.org/x"] {
        assert!(told(no_name).contains(" is not a host's name: "), "{no_name}");
    }
    for private in ["db.internal", "nas.local", "a.home.arpa", "x.example", "*.corp.lan", "a.onion"] {
        assert!(told(private).contains(" is a name of a private network, "), "{private}");
    }
    assert_eq!(project_told(&with_about("hosts", json!(["a.org", "a.org"]))), ["\"hosts\" names a host twice"]);
    assert_eq!(project_told(&with_about("hosts", json!([1]))), ["\"hosts\": each host is a name of at most 253 characters"]);
    for none in [json!(vec!["a.org"; 21]), Value::Null] {
        assert_eq!(project_told(&with_about("hosts", none)), ["\"hosts\" must be a list of at most 20 hosts the project may reach (an empty list for none)"]);
    }
}

#[test]
fn a_project_says_what_it_is_for_and_which_package_it_runs() {
    let purpose = "\"purpose\" must be { \"en\": \"<what the project is for>\", \"de\": \"<the same in German>\" }, the German wanted";
    for (field, value, problem) in [
        ("version", json!(1.5), "\"version\" must be a whole number from 1"),
        ("package", json!("-x"), "\"package\" must be the name of the main package, as a line of lock.txt names it"),
        ("package", json!("requests"), "\"package\" is requests, which is not a line of lock.txt"),
        ("purpose", json!("films"), purpose),
        ("purpose", json!({ "en": "Fetches films", "fr": "x" }), purpose),
        ("purpose", json!({ "de": "Holt Filme" }), "\"purpose\".en must be 1 to 300 characters"),
        ("purpose", json!({ "en": "x".repeat(301) }), "\"purpose\".en must be 1 to 300 characters"),
        ("purpose", json!({ "en": "Fetches\nfilms" }), "\"purpose\".en has a control character, one that changes the direction of text, or another that does not show"),
        ("secrets", json!([]), "it has a field \"secrets\", which project.json does not have"),
    ] {
        assert_eq!(project_told(&with_about(field, value)), [problem], "{field}");
    }
    let mailed = json!({ "en": "Write to ann@example.org" });
    assert_eq!(project_told(&with_about("purpose", mailed)), ["project.json email: An email address is in this line."]);
    let no_lock = project(|files| _ = files.insert(Project::LOCK.into(), b"yt-dlp\n".to_vec()));
    assert_eq!(project_told(&no_lock).len(), 1);
    assert!(project_told(&no_lock)[0].starts_with("lock.txt lock: lock.txt is not a lock that is accepted here: line 1 of the lock is not "));
}

#[test]
fn a_tile_gets_its_project_in_the_language_of_whoever_takes_it() {
    let (_, films) = Project::of_folder("films", &project(|_| ())).unwrap();
    let for_tile = |language| films.for_tile("films".try_into().unwrap(), language);
    let german = for_tile(Language::De);
    assert_eq!((german.purpose.as_str(), for_tile(Language::En).purpose.as_str()), ("Holt Filme", "Fetches films"));
    // The package has the name that the lock has for it.
    assert_eq!((&*german.packages.main().name, german.gallery_version), ("yt-dlp", Some(3)));
    assert_eq!(parse(&films.about.text()).unwrap(), about());
}
