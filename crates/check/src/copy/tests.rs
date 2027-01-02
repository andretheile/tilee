use std::collections::BTreeMap;

use super::*;

const TILE_PAGE: &str = "<!doctype html>\n<p id=\"v\">–</p>\n<script>board.onData((data) => { v.textContent = data?.value; });</script>\n";

fn manifest(more: Value) -> String {
    let mut manifest = json!({ "version": 1, "title": "Counter", "description": "A number that goes up", "size": { "w": 3, "h": 2 }, "dataVersion": 1 });
    for (field, value) in more.as_object().unwrap() {
        manifest[field] = value.clone();
    }
    manifest.to_string()
}

/// The files of a copy in which nothing is wrong, with these in the place of its own, or without those that are `None`.
fn files(others: &[(&str, Option<&str>)]) -> Vec<File> {
    let own = manifest(json!({}));
    let mut files = BTreeMap::from([(PAGE, TILE_PAGE), (MANIFEST, &*own), (EXAMPLE, "{ \"value\": 42 }\n")]);
    for (path, content) in others {
        match content {
            Some(content) => _ = files.insert(path, content),
            None => _ = files.remove(path),
        }
    }
    files.into_iter().map(|(path, content)| File { path: path.into(), content: content.into() }).collect()
}

/// Nobody has a project.
fn none(name: &Name) -> Result<Option<Project>, Sentence> {
    Err(say!("library.problem.project_unknown", name = name.to_string()))
}

fn project() -> Project {
    let lock = format!("example-sync==1.2.0 --hash=sha256:{}\n", "a".repeat(64));
    serde_json::from_value(json!({ "name": "sync", "package": "example_sync", "lock": lock, "hosts": ["api.example.org"], "purpose": "Fetches the numbers." })).unwrap()
}

fn copy(others: &[(&str, Option<&str>)]) -> Copy {
    Copy::read(files(others), &[], "counter", none)
}

fn with_manifest(more: Value) -> Copy {
    copy(&[(MANIFEST, Some(&manifest(more)))])
}

/// What is wrong, as `file:line reason`.
fn wrong(copy: &Copy) -> Vec<String> {
    let short = |problem: &Problem| {
        let line = problem.line.map(|line| format!(":{line}")).unwrap_or_default();
        format!("{}{line} {}", problem.file, json!(problem.reason).as_str().unwrap())
    };
    copy.problems(&copy.private_lines(&Value::Null)).iter().map(short).collect()
}

#[test]
fn a_copy_says_what_others_would_get() {
    let refresh = "fetch('https://API.example.org/v1'); // http://example.org";
    let scripts = manifest(
        json!({ "refresh": { "command": "./refresh.mjs --all", "every": "1h", "secrets": ["A_TOKEN"] }, "connect": { "command": "./connect.py", "title": "Connect", "secrets": ["B_TOKEN", "A_TOKEN"] } }),
    );
    let playbook = "# Counter\n\nThe tile shows one number.\n";
    let copy = copy(&[("playbook.md", Some(playbook)), ("refresh.mjs", Some(refresh)), ("connect.py", Some("pass")), (MANIFEST, Some(&scripts))]);
    assert_eq!(wrong(&copy), [""; 0]);
    let names: Vec<_> = copy.files.iter().map(|file| &*file.path).collect();
    assert_eq!(names, ["index.html", "widget.json", "example.json", "connect.py", "refresh.mjs", "playbook.md"]);
    assert_eq!((&*copy.title, &*copy.description, copy.has_script()), ("Counter", "A number that goes up", true));
    assert_eq!(copy.contacts, ["api.example.org", "example.org"].map(String::from).into());
    assert_eq!(copy.wants_secrets, ["A_TOKEN", "B_TOKEN"].map(String::from).into());
    assert_eq!(copy.example, json!({ "value": 42 }));
    assert_eq!(copy.size(), TILE_PAGE.len() + scripts.len() + 16 + refresh.len() + 4 + playbook.len());
    // The page is no script: it reaches nobody.
    assert!(with_manifest(json!({})).contacts.is_empty());
}

#[test]
fn a_tile_without_a_title_is_called_by_its_name() {
    let copy = copy(&[(MANIFEST, Some("[]"))]);
    assert_eq!((&*copy.title, &*copy.description, wrong(&copy)), ("counter", "", vec!["widget.json widget_json".to_owned()]));
}

/// These hashes are kept with what people offered, so how they are reckoned never changes.
#[test]
fn the_hash_is_of_all_that_is_shown() {
    let copy = with_manifest(json!({}));
    assert_eq!(copy.hash(), "052ade675dc08831e0e6e0f100a8769887099c325a9f6cc432fd44b4516d7d35");
    let mut other = copy.clone();
    other.files.reverse();
    assert_ne!(other.hash(), copy.hash());
    assert_ne!(Copy { title: "Another".into(), ..copy.clone() }.hash(), copy.hash());
    assert_eq!(Copy { project: Some(project()), ..copy }.hash(), "616aae435e7d7ed0f4f5e33e3604e771ff89ce49f5a4cba1a07a72fa87219dda");
}

#[test]
fn a_file_that_does_not_belong_there_is_named() {
    let large = format!("\"{}\"", "x".repeat(taken::FILE_MAX_BYTES));
    assert_eq!(
        wrong(&copy(&[("notes.txt", Some("x")), ("refresh.sh.bak", Some("x")), ("refresh.py", Some("x"))])),
        ["notes.txt not_allowed", "refresh.py not_allowed", "refresh.sh.bak not_allowed"]
    );
    assert_eq!(wrong(&copy(&[(EXAMPLE, Some(&large))])), ["example.json too_large"]);
    let half = "y".repeat(200 * 1024);
    let scripts = manifest(json!({ "refresh": { "command": "./refresh.mjs", "every": "1h" }, "connect": { "command": "./connect.mjs", "title": "Connect" } }));
    let three = copy(&[(MANIFEST, Some(&scripts)), (PAGE, Some(&half)), ("refresh.mjs", Some(&half)), ("connect.mjs", Some(&half))]);
    assert!(wrong(&three).contains(&". too_large_total".to_owned()));
    // A name is shown in one line, and is there once.
    let twice = [("a\nb", "1"), ("a b", "2")].map(|(path, content)| File { path: path.into(), content: content.into() });
    let read = Copy::read(files(&[]).into_iter().chain(twice).collect(), &[], "counter", none);
    assert_eq!(wrong(&read), ["a b not_allowed"]);
}

#[test]
fn a_file_that_is_missing_or_no_json_is_named() {
    assert_eq!(wrong(&copy(&[(PAGE, None), (MANIFEST, None), (EXAMPLE, None)])), ["index.html missing", "widget.json missing", "example.json missing"]);
    assert_eq!(wrong(&copy(&[(EXAMPLE, Some("{\n  \"value\": 4,\n}\n"))])), ["example.json:3 invalid_json"]);
    assert_eq!(wrong(&copy(&[(MANIFEST, Some("{\n  \"title\": \"x\",\n  oops\n}"))])), ["widget.json:3 invalid_json"]);
}

#[test]
fn what_the_workspace_left_out_is_told_and_nothing_else_is_taken_from_it() {
    let said = json!([
        { "file": "index.html", "line": null, "reason": "link" },
        { "file": "pictures/", "line": 4, "reason": "not_allowed" },
        { "file": "refresh.mjs", "line": 3, "reason": "secret_value", "secret": "WEATHER_API_KEY" },
        { "file": "connect.mjs", "line": -3, "reason": "secret_value", "secret": "not a name" },
        { "file": "a", "line": 1, "reason": "email" }, { "file": 7, "reason": "link" }, { "file": " \n", "reason": "link" }, null
    ]);
    let left = Left::read(&said);
    assert_eq!(
        json!(left),
        json!([
            { "file": "index.html", "line": null, "reason": "link" },
            { "file": "pictures/", "line": 4, "reason": "not_allowed" },
            { "file": "refresh.mjs", "line": 3, "reason": "secret_value", "secret": "WEATHER_API_KEY" },
            { "file": "connect.mjs", "line": null, "reason": "secret_value" },
        ])
    );
    assert_eq!(Left::read(&json!(left)), left);
    assert_eq!((Left::read(&Value::Null).len(), Left::read(&json!(vec![said[0].clone(); 300])).len()), (0, MOST));

    let copy = Copy::read(files(&[(PAGE, None)]), &left, "counter", none);
    assert_eq!(wrong(&copy), ["index.html link", "connect.mjs secret_value", "pictures/ not_allowed", "refresh.mjs:3 secret_value"]);
    let problems = copy.problems(&[]);
    assert_eq!(problems[1].message, "This file contains the value of your key ?.");
    assert_eq!(problems[2].message, "An offer holds files only, no folders.");
    assert_eq!(json!(problems[3].said), json!({ "code": "library.problem.secret_value", "values": { "secret": "WEATHER_API_KEY" } }));
}

#[test]
fn a_manifest_may_say_only_what_goes_with_the_tile() {
    for (more, reasons) in [
        (json!({ "colour": "red" }), &["widget_json"][..]),
        (json!({ "kind": "embed", "embed": { "url": "https://example.org/" } }), &["embed"]),
        (json!({ "kind": "site", "site": "simulator" }), &["embed"]),
        (json!({ "kind": "memory" }), &["embed"]),
        (json!({ "queries": { "all": { "sql": "select 1" } } }), &["queries"]),
        (json!({ "intake": { "command": "./intake.mjs", "accepts": ["csv"] } }), &["not_allowed"]),
        (json!({ "actions": { "command": "./action.mjs", "hosts": ["example.org"], "can": { "a": { "title": "A" } } } }), &["not_allowed"]),
        (json!({ "jobs": { "all": { "command": "./job.mjs", "title": "All" } } }), &["jobs"]),
        (json!({ "project": "sync" }), &["project"]),
        (json!({ "title": "Coun\u{202e}ter" }), &["control_characters"]),
        (json!({ "de": { "title": "Zähler", "description": "Eine\u{200f} Zahl" } }), &["control_characters"]),
        (json!({ "refresh": { "command": "./refresh.mjs", "every": "1h" } }), &["script_missing"]),
        (json!({ "connect": { "command": "../../bin/evil", "title": "Connect" } }), &["script_missing"]),
        (json!({ "from": { "entry": "st_todo", "version": 1, "by": "Tilee" } }), &[]),
    ] {
        let wrong = wrong(&with_manifest(more.clone()));
        for reason in reasons {
            assert!(wrong.contains(&format!("widget.json {reason}")), "{more}: {wrong:?}");
        }
        assert!(!reasons.is_empty() || wrong.is_empty(), "{more}: {wrong:?}");
    }
}

#[test]
fn a_tile_may_have_jobs_when_its_project_goes_with_it() {
    let read = |jobs: Value, files_of: &[(&str, Option<&str>)], project: &dyn Fn(&Name) -> Result<Option<Project>, Sentence>| {
        let manifest = manifest(json!({ "project": "sync", "jobs": jobs }));
        Copy::read(files(&[files_of, &[(MANIFEST, Some(&*manifest))]].concat()), &[], "counter", project)
    };
    let one = json!({ "all": { "command": "./job.mjs --all", "title": "All", "secrets": ["A_TOKEN"] }, "new": { "command": "job.mjs", "title": "New" } });
    let goes = |name: &Name| Ok((&**name == "sync").then(project));
    let copy = read(one.clone(), &[("job.mjs", Some("x"))], &goes);
    assert_eq!(wrong(&copy), [""; 0]);
    assert_eq!((copy.project, copy.wants_secrets), (Some(project()), ["A_TOKEN".to_owned()].into()));
    assert_eq!(wrong(&read(one.clone(), &[], &goes)), ["widget.json script_missing", "widget.json script_missing"]);
    let two = json!({ "all": { "command": "./job.mjs", "title": "All" }, "new": { "command": "./job.py", "title": "New" } });
    assert_eq!(wrong(&read(two, &[("job.mjs", Some("x")), ("job.py", Some("x"))], &goes)), ["widget.json jobs"]);
    // A gallery's own project stays there, and is all right too.
    assert_eq!(read(one.clone(), &[("job.mjs", Some("x"))], &|_| Ok(None)).project, None);
    assert_eq!(wrong(&read(one, &[("job.mjs", Some("x"))], &none)), ["widget.json project", "widget.json jobs", "job.mjs not_allowed"]);
}

#[test]
fn a_project_is_written_down_with_the_hash_of_its_lock() {
    let project = project();
    let written = json!(project);
    assert_eq!(written["lockSha256"], json!(sha256(written["lock"].as_str().unwrap())));
    assert_eq!((&written["package"], written.get("galleryVersion")), (&json!("example-sync"), None));
    assert_eq!(serde_json::from_value::<Project>(written).unwrap(), project);
}

#[test]
fn all_that_is_wrong_comes_in_the_order_of_the_files() {
    let people: String = (0..300).map(|n| format!("person{n}@example.org\n")).collect();
    let copy = copy(&[(PAGE, Some(&people)), ("playbook.md", Some("# Counter\n\n\tindented\nann@example.org\n"))]);
    let private = copy.private_lines(&Value::Null);
    assert_eq!((private.len(), copy.problems(&private).len()), (101, MOST));
    assert_eq!(
        copy.problems(&private[100..]).iter().map(|problem| (problem.line, problem.reason)).collect::<Vec<_>>(),
        [(Some(3), Reason::Playbook), (Some(4), Reason::Playbook), (Some(4), Reason::Email)]
    );
    let owner = copy.private_lines(&json!({ "name": "Person7@Example.org" }));
    assert!(owner.iter().any(|problem| problem.reason == Reason::OwnerData && problem.line == Some(8)));
}

#[test]
fn a_cover_is_warned_of_and_stops_nothing() {
    let copy = copy(&[(PAGE, Some("<input>")), (MANIFEST, Some(&manifest(json!({ "size": { "w": 12, "h": 9 } }))))]);
    assert_eq!(wrong(&copy), [""; 0]);
    assert_eq!(copy.warnings().iter().map(|warning| warning.reason).collect::<Vec<_>>(), [Reason::CoverField, Reason::CoverSize]);
    assert_eq!(Copy::read(vec![], &[], "counter", none).warnings(), []);
}
