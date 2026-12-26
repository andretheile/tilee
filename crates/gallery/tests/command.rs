//! The program that checks galleries, as whoever writes for one runs it.

use std::fs::{self, Permissions};
use std::io::Write;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;

const PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\"></head><body><p id=\"v\"></p><script>board.onData((d) => { document.getElementById('v').textContent = String(d && d.runs); });</script></body></html>\n";

struct Said {
    code: i32,
    out: String,
    err: Vec<String>,
}

fn tilee_gallery(words: &[&str]) -> Said {
    told(words, "")
}

/// What it says with this on its standard input.
fn told(words: &[&str], input: &str) -> Said {
    let mut program = Command::new(env!("CARGO_BIN_EXE_tilee-gallery"));
    let mut runs = program.args(words).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    // One that is not asked for a document ends without reading it.
    _ = runs.stdin.take().unwrap().write_all(input.as_bytes());
    let Output { status, stdout, stderr } = runs.wait_with_output().unwrap();
    Said { code: status.code().unwrap(), out: String::from_utf8(stdout).unwrap(), err: String::from_utf8(stderr).unwrap().lines().map(str::to_owned).collect() }
}

/// The folder of a gallery that somebody writes.
struct Folder(TempDir);

impl Folder {
    fn empty() -> Self {
        Self(TempDir::new().unwrap())
    }

    /// One with an idea that runs a project.
    fn with_both() -> Self {
        let folder = Self::empty();
        folder.write("README.md", "# Ideas\n");
        folder.idea("sync-runs", &json!({ "project": "example_sync", "refresh": { "command": "./refresh.py", "every": "1h" } }));
        folder.write("tiles/sync-runs/refresh.py", "#!/usr/bin/env python3\nprint('{}')\n");
        folder.project("example_sync");
        folder
    }

    fn idea(&self, name: &str, manifest: &Value) {
        let mut described = json!({ "version": 1, "title": "Runs", "size": { "w": 3, "h": 2 }, "dataVersion": 1 });
        described.as_object_mut().unwrap().extend(manifest.as_object().unwrap().clone());
        let words = |title: &str| json!({ "title": title, "description": title });
        let card = json!({ "version": 1, "size": described["size"], "tags": [], "licence": "Apache-2.0", "en": words("Runs"), "de": words("Läufe") });
        for (file, text) in [("idea.json", card.to_string()), ("widget.json", described.to_string()), ("index.html", PAGE.into()), ("example.json", "{ \"runs\": 3 }\n".into())] {
            self.write(&format!("tiles/{name}/{file}"), &text);
        }
    }

    fn project(&self, name: &str) {
        let about = json!({ "version": 1, "package": "example-sync", "hosts": ["api.example.org"], "purpose": { "en": "Fetches runs.", "de": "Holt Läufe." } });
        self.write(&format!("projects/{name}/project.json"), &about.to_string());
        self.write(&format!("projects/{name}/lock.txt"), &format!("example-sync==1.2.0 --hash=sha256:{}\n", "a".repeat(64)));
    }

    fn look(&self, name: &str, change: impl FnOnce(&mut Value)) {
        let light = json!({ "bg": "#cfe6e6", "surface": "#f7fdfc", "fg": "#06282b", "muted": "#1e4447", "border": "#a9cfce" });
        let dark = json!({ "bg": "#04181c", "surface": "#0c2b31", "fg": "#e3fbf8", "muted": "#a4d0cd", "border": "#1d474e" });
        let words = |title: &str| json!({ "title": title, "description": title });
        let mut look = json!({ "version": 1, "licence": "Apache-2.0", "en": words("Harbour"), "de": words("Hafen"), "look": { "base": "day", "light": light, "dark": dark } });
        change(&mut look);
        self.write(&format!("looks/{name}.json"), &look.to_string());
    }

    fn write(&self, file: &str, text: &str) {
        let path = self.0.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn read(&self, file: &str) -> String {
        fs::read_to_string(self.0.path().join(file)).unwrap()
    }

    fn names(&self, folder: &str) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(self.0.path().join(folder)).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    fn path(&self) -> &str {
        self.0.path().to_str().unwrap()
    }

    /// What is wrong with it as a checkout of a repository.
    fn faults(&self) -> Vec<String> {
        let said = tilee_gallery(&["check", "--dir", self.path()]);
        assert_eq!((said.code, said.out.contains("no faults")), if said.err.is_empty() { (0, true) } else { (1, false) });
        said.err
    }

    fn git(&self, words: &[&str]) -> String {
        let settings = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];
        let output = Command::new("git").arg("-C").arg(self.path()).args(settings).args(words).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    fn commit(&self) -> String {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-qm", "A change"]);
        self.git(&["rev-parse", "HEAD"])
    }
}

/// Whether each fault begins with one of these, in their order.
#[track_caller]
fn begin(faults: &[String], with: &[&str]) {
    assert!(faults.len() == with.len() && faults.iter().zip(with).all(|(fault, start)| fault.starts_with(start)), "{faults:#?}");
}

#[test]
fn what_comes_with_the_product_has_no_fault_and_nothing_to_note_about_a_starter() {
    let said = tilee_gallery(&["check"]);
    assert_eq!(said.code, 0);
    assert!(said.err.iter().all(|line| line.starts_with("note: tiles/")), "{:#?}", said.err);
    assert!(said.out.contains(" starters, ") && said.out.contains(" ideas in words\n") && said.out.trim_end().ends_with("no faults"), "{}", said.out);
}

#[test]
fn what_is_published_has_an_index_and_nothing_that_is_not_served() {
    let (folder, site) = (Folder::with_both(), Folder::empty());
    let out = format!("{}/site", site.path());
    let said = tilee_gallery(&["index", folder.path(), "--out", &out]);
    assert_eq!((said.code, said.err), (0, vec![]));
    assert_eq!(site.names("site"), ["index.json", "projects", "tiles"]);
    assert_eq!(site.read("site/tiles/sync-runs/refresh.py"), folder.read("tiles/sync-runs/refresh.py"));
    let index: Value = serde_json::from_str(&site.read("site/index.json")).unwrap();
    let files: Vec<_> = index["ideas"][0]["files"].as_array().unwrap().iter().map(|file| file["path"].as_str().unwrap()).collect();
    assert_eq!(files, ["idea.json", "index.html", "widget.json", "example.json", "refresh.py"].map(|file| format!("tiles/sync-runs/{file}")));
    assert_eq!(index["projects"][0]["files"][1]["path"], "projects/example_sync/lock.txt");

    let check = || tilee_gallery(&["check", "--dir", &out, "--published"]);
    assert_eq!(check().code, 0);
    site.write("site/tiles/sync-runs/example.json", "{ \"runs\": 4 }\n");
    begin(&check().err, &["index.json is not the one of this gallery"]);
    fs::remove_file(site.0.path().join("site/index.json")).unwrap();
    begin(&check().err, &["index.json is missing"]);
    // Nothing is written over what is there already.
    assert_eq!(tilee_gallery(&["index", folder.path(), "--out", &out]).code, 2);
}

#[test]
fn an_index_is_written_only_for_a_gallery_without_faults_and_never_kept_in_its_repository() {
    let folder = Folder::with_both();
    assert_eq!(folder.faults(), [""; 0]);
    folder.write("tiles/sync-runs/example.json", "{");
    let said = tilee_gallery(&["index", folder.path()]);
    assert_eq!(said.code, 1);
    begin(&said.err, &["tiles/sync-runs/example.json:1: This file is not valid JSON"]);
    assert_eq!(folder.names(""), ["README.md", "projects", "tiles"]);

    let folder = Folder::with_both();
    assert_eq!(tilee_gallery(&["index", folder.path()]).code, 0);
    begin(&folder.faults(), &["index.json is in the folder: it is made when the gallery is published"]);
}

#[test]
fn what_does_not_belong_into_a_gallery_is_named_with_the_place_where_it_belongs() {
    let folder = Folder::with_both();
    for own in ["LICENSE", ".github/workflows/check.yml", ".nojekyll"] {
        folder.write(own, "\n");
    }
    assert_eq!(folder.faults(), [""; 0]);
    folder.write("packing-list/idea.json", "{}");
    folder.write("source.json", "{}");
    folder.write("projects/lock.txt", "");
    folder.write("tiles/playbook.md", "");
    begin(
        &folder.faults(),
        &[
            "packing-list/ is at the top of the gallery: the folder of an idea belongs into tiles/ (tiles/packing-list/)",
            "source.json is at the top of the gallery, which has only tiles/, projects/, looks/, README.md, LICENSE and what begins with a dot",
            "projects/lock.txt: projects/ has only folders",
            "tiles/playbook.md: tiles/ has only folders",
        ],
    );
}

#[test]
fn nothing_is_read_through_a_link_or_out_of_a_folder_in_a_folder() {
    let (folder, elsewhere) = (Folder::with_both(), Folder::empty());
    elsewhere.write("secret.txt", "what nobody may see");
    elsewhere.idea("other", &json!({}));
    let link = |to: &str, at: &str| symlink(elsewhere.0.path().join(to), folder.0.path().join(at)).unwrap();
    link("tiles/other", "tiles/other");
    link("secret.txt", "tiles/sync-runs/playbook.md");
    folder.write("tiles/sync-runs/assets/more.txt", "");
    let said = tilee_gallery(&["check", "--dir", folder.path()]);
    begin(&said.err, &["tiles/other: tiles/ has only folders", "tiles/sync-runs/assets: this folder has files only", "tiles/sync-runs/playbook.md: this folder has files only"]);
    assert!(!said.out.contains("nobody may see"));

    let folder = Folder::empty();
    symlink(elsewhere.0.path().join("tiles"), folder.0.path().join("tiles")).unwrap();
    begin(&folder.faults(), &["tiles is at the top of the gallery"]);
}

#[test]
fn a_gallery_has_every_project_that_its_ideas_run_and_no_other() {
    let folder = Folder::with_both();
    folder.project("unused_sync");
    begin(&folder.faults(), &["projects/unused_sync: no idea runs this project"]);

    let folder = Folder::with_both();
    folder.write("projects/example_sync/lock.txt", "example-sync>=1.2\n");
    begin(
        &folder.faults(),
        &["projects/example_sync/lock.txt: lock.txt is not a lock", "tiles/sync-runs/widget.json: widget.json names the project example_sync of the gallery, which does not pass"],
    );

    fs::remove_dir_all(folder.0.path().join("projects")).unwrap();
    begin(&folder.faults(), &["tiles/sync-runs/widget.json: widget.json names the project example_sync, which the gallery does not have"]);
}

#[test]
fn looks_are_published_in_a_list_of_their_own_and_the_index_stays_as_it_was() {
    let folder = Folder::with_both();
    let index = |out: &Folder| out.read("site/index.json");
    let publish = |out: &Folder| tilee_gallery(&["index", folder.path(), "--out", &format!("{}/site", out.path())]);
    let (without, with) = (Folder::empty(), Folder::empty());
    assert_eq!(publish(&without).code, 0);
    folder.look("harbour", |_| ());
    folder.look("cookbook", |look| look["credit"] = "Mira".into());
    let said = publish(&with);
    assert_eq!((said.code, said.err, said.out.trim_end().ends_with(": 1 idea, 1 project and 2 looks, no faults")), (0, vec![], true));
    // A hub from before there were looks reads an index that knows nothing of them.
    assert_eq!(index(&with), index(&without));
    assert_eq!(
        (without.names("site"), with.names("site/looks")),
        (vec!["index.json".into(), "projects".into(), "tiles".into()], vec!["cookbook.json".into(), "harbour.json".into()])
    );
    let looks: Value = serde_json::from_str(&with.read("site/looks.json")).unwrap();
    assert_eq!(
        (&looks["format"], &looks["looks"][0]["name"], &looks["looks"][0]["credit"], &looks["looks"][1]["name"]),
        (&json!(1), &json!("cookbook"), &json!("Mira"), &json!("harbour"))
    );

    let check = || tilee_gallery(&["check", "--dir", &format!("{}/site", with.path()), "--published"]);
    assert_eq!(check().code, 0);
    fs::remove_file(with.0.path().join("site/looks/harbour.json")).unwrap();
    begin(&check().err, &["looks.json is not the one of this gallery"]);
    fs::remove_file(with.0.path().join("site/looks.json")).unwrap();
    begin(&check().err, &["looks.json is missing"]);

    folder.write("looks.json", "{}");
    begin(&folder.faults(), &["looks.json is in the folder: it is made when the gallery is published"]);
}

#[test]
fn a_look_is_one_file_of_a_name_and_what_is_wrong_with_it_is_said() {
    let folder = Folder::empty();
    folder.look("harbour", |look| look["look"]["light"]["muted"] = "#7f9a9c".into());
    folder.look("quay", |look| _ = look.as_object_mut().unwrap().remove("de"));
    let said = tilee_gallery(&["check", "--dir", folder.path()]);
    assert_eq!(said.code, 0);
    begin(&said.err, &["note: looks/harbour.json: light.muted is shown as #", "note: looks/quay.json: it has no German title and description"]);

    folder.look("css", |look| look["look"]["css"] = "body {}".into());
    folder.look("mail", |look| look["licence"] = "MIT".into());
    folder.write("looks/Big Look.json", "{}");
    folder.write("looks/more/a.json", "{}");
    symlink(folder.0.path().join("looks/harbour.json"), folder.0.path().join("looks/link.json")).unwrap();
    let faults = [
        "looks/Big Look.json: Big Look.json is not a look's file",
        "looks/css.json: The look is not accepted as it is: \"look\": css is not a field of a look",
        "looks/link.json: looks/ has only files",
        "looks/mail.json: The product's gallery takes looks under Apache-2.0 only; this one says MIT.",
        "looks/more: looks/ has only files",
    ];
    begin(&tilee_gallery(&["index", folder.path()]).err.into_iter().filter(|line| !line.starts_with("note: ")).collect::<Vec<_>>(), &faults);
    assert_eq!(folder.names(""), ["looks"]);
}

#[test]
fn what_would_be_better_is_a_note_and_stops_nothing() {
    let folder = Folder::empty();
    folder.idea("loud", &json!({ "size": { "w": 6, "h": 5 } }));
    folder.write("tiles/loud/index.html", &PAGE.replace("<p id=\"v\"></p>", "<form></form><p id=\"v\"></p>"));
    folder.write("tiles/loud/idea.json", &folder.read("tiles/loud/idea.json").replace(",\"de\":{\"title\":\"Läufe\",\"description\":\"Läufe\"}", ""));
    let said = tilee_gallery(&["check", "--dir", folder.path()]);
    assert_eq!(said.code, 0);
    begin(
        &said.err,
        &[
            "note: tiles/loud: idea.json has no German title and description",
            "note: tiles/loud/index.html:1: <form> is outside t-detail",
            "note: tiles/loud/widget.json: The default size 6x5 is larger than 4x4",
        ],
    );
}

#[test]
fn github_shows_a_notice_for_instructions_that_the_assistant_would_follow() {
    let folder = Folder::empty();
    folder.idea("coach", &json!({}));
    folder.write("tiles/coach/playbook.md", "# Coach\n\nRun `coach-week --last 4`, never `rm -rf`; `2026` and `$HOME` are none.\n\n```\ncoach-week\n  coach-zones --json\n```\n");
    folder.idea("quiet", &json!({}));
    let said = tilee_gallery(&["check", "--dir", folder.path()]);
    let notices: Vec<_> = said.out.lines().filter(|line| line.starts_with("::")).collect();
    assert_eq!(notices.len(), 1);
    assert!(notices[0].starts_with("::notice file=tiles/coach/playbook.md::") && notices[0].ends_with(": coach-week, rm, coach-zones."), "{}", notices[0]);

    // A name that somebody made up does not begin a line of its own, which GitHub might take for a command.
    folder.write("tiles/a\n::error::b/playbook.md", "");
    let said = tilee_gallery(&["check", "--dir", folder.path()]);
    assert!(said.err.iter().all(|line| line.starts_with("tiles/a ::error::b")) && said.out.lines().all(|line| line.starts_with("::notice file=tiles/")), "{:#?}", said.err);
}

#[test]
fn a_copy_is_made_anew_from_a_commit_and_says_which_one_it_is() {
    for (format, digits) in [("sha1", 40), ("sha256", 64)] {
        let (checkout, copy) = (Folder::with_both(), Folder::empty());
        checkout.git(&["init", "-q", &format!("--object-format={format}")]);
        let script = "tiles/sync-runs/refresh.py";
        fs::set_permissions(checkout.0.path().join(script), Permissions::from_mode(0o755)).unwrap();
        let commit = checkout.commit();
        assert_eq!(commit.len(), digits);
        copy.idea("gone", &json!({}));
        copy.project("gone_sync");
        copy.look("gone", |_| ());
        copy.write("looks.json", "{}");
        copy.write("source.json", "{ \"repository\": \"https://ideas.example.org/gallery.git\", \"commit\": \"\" }");

        let said = tilee_gallery(&["pull", checkout.path(), "--into", copy.path()]);
        assert_eq!((said.code, said.err), (0, vec![]));
        assert_eq!(copy.names(""), ["index.json", "projects", "source.json", "tiles"]);
        assert_eq!((copy.names("tiles"), copy.names("projects")), (vec!["sync-runs".into()], vec!["example_sync".into()]));
        checkout.look("harbour", |_| ());
        checkout.commit();
        assert_eq!(tilee_gallery(&["pull", checkout.path(), "--into", copy.path()]).code, 0);
        assert_eq!((copy.names("looks"), copy.read("looks.json").contains("\"name\": \"harbour\"")), (vec!["harbour.json".into()], true));
        checkout.git(&["reset", "-q", "--hard", "HEAD~1"]);
        assert_eq!(tilee_gallery(&["pull", checkout.path(), "--into", copy.path()]).code, 0);
        assert_eq!(copy.names(""), ["index.json", "projects", "source.json", "tiles"]);
        assert_eq!(copy.read("source.json"), format!("{{\n  \"repository\": \"https://ideas.example.org/gallery.git\",\n  \"commit\": \"{commit}\"\n}}\n"));
        assert_eq!(fs::metadata(copy.0.path().join(script)).unwrap().permissions().mode() & 0o111, 0o111);
    }
}

#[test]
fn a_copy_stays_as_it_was_when_something_speaks_against_a_new_one() {
    let (checkout, copy) = (Folder::with_both(), Folder::empty());
    let pull = |into: &str| tilee_gallery(&["pull", checkout.path(), "--into", into]);
    begin(&pull(copy.path()).err, &[&format!("{} is not a checkout", checkout.path())]);
    checkout.git(&["init", "-q"]);
    checkout.write(".gitignore", "*.tmp\n");
    checkout.commit();
    assert_eq!(pull(copy.path()).code, 0);
    let before = copy.read("index.json");

    // A file that is changed, one that is new, and one that git ignores.
    for (file, text) in [("tiles/sync-runs/example.json", "{}"), ("tiles/sync-runs/connect.py", ""), ("notes.tmp", "")] {
        checkout.write(file, text);
        begin(&pull(copy.path()).err, &[&format!("{} has files that are not its commit's", checkout.path())]);
        checkout.git(&["checkout", "-q", "."]);
        checkout.git(&["clean", "-fdxq"]);
    }
    checkout.write("tiles/sync-runs/index.html", "<script>fetch('https://x.example.net')</script>");
    checkout.commit();
    begin(&pull(copy.path()).err, &["tiles/sync-runs/index.html:1: The page opens a connection of its own"]);
    checkout.git(&["reset", "-q", "--hard", "HEAD~1"]);
    assert_eq!(copy.read("index.json"), before);

    let other = Folder::empty();
    other.write("precious.txt", "keep me\n");
    begin(&pull(other.path()).err, &[&format!("{} has no source.json", other.path())]);
    assert_eq!(other.names(""), ["precious.txt"]);
    assert_eq!(tilee_gallery(&["pull", checkout.path(), "--into", copy.path(), "--repository", "https://name:word@example.org/x"]).code, 2);
    assert_eq!(copy.read("index.json"), before);
}

#[test]
fn the_starters_are_as_a_hub_gives_and_shows_them_with_the_examples_of_a_moment() {
    let of = |words: &[&str]| -> Value { serde_json::from_str(&tilee_gallery(&[&["starters"], words].concat()).out).unwrap() };
    let starters = of(&["--at", "2026-12-31T23:30:00.000Z", "--zone", "Europe/Berlin"]);
    let paths = |name: &str| -> Vec<_> { starters[name]["files"].as_array().unwrap().iter().map(|file| file["path"].as_str().unwrap().to_owned()).collect() };
    assert_eq!((paths("todo"), paths("weather")), (vec!["index.html".into(), "widget.json".into()], vec!["index.html".into(), "widget.json".into(), "refresh.mjs".into()]));
    let page = |language: &str| starters["shopping"]["pages"][language].as_str().unwrap();
    assert!(page("de").contains("Einkaufsliste") && !page("en").contains("Einkaufsliste") && !page("en").contains("{{t."));
    let last_day = |starters: &Value| starters["habits"]["examples"]["en"].to_string().contains("2027-01-01");
    assert!(last_day(&starters), "the year has begun in Berlin: {}", starters["habits"]["examples"]["en"]);
    assert!(!last_day(&of(&["--at", "2026-12-31T23:30:00.000Z"])));
    assert_eq!(of(&[]).as_object().unwrap().len(), starters.as_object().unwrap().len());
}

#[test]
fn a_document_is_as_the_tiles_origin_of_a_hub_answers_it() {
    let mut tile = json!({
        "boardOrigin": "https://board.example", "tilesOrigin": "https://tiles.example", "name": "runs", "page": PAGE, "language": "de",
        "theme": { "mode": "dark" }, "look": "", "pictures": { "cover": "https://tiles.example/f/x" }
    });
    let said = told(&["document"], &tile.to_string());
    let answer: Value = serde_json::from_str(&said.out).unwrap();
    assert!(answer["headers"]["content-security-policy"].as_str().unwrap().contains("frame-ancestors https://board.example;"));
    let document = answer["document"].as_str().unwrap();
    assert!(document.starts_with("<!doctype html><html><head><script data-board-sdk>") && document.ends_with(PAGE.split_once("<head>").unwrap().1));
    assert!(document.contains(r#""theme":{"mode":"dark"},"pictures":{"cover":"https://tiles.example/f/x"},"lang":"de""#));
    tile["colour"] = "red".into();
    let refused = told(&["document"], &tile.to_string());
    assert!(refused.code == 2 && refused.err[0].contains("unknown field `colour`"), "{:?}", refused.err);
}

#[test]
fn a_command_that_is_not_understood_says_how_it_is_given() {
    for words in [
        &[][..],
        &["publish"],
        &["starters", "todo"],
        &["starters", "--at", "noon"],
        &["starters", "--zone", "Mars/Olympus"],
        &["document"],
        &["check", "folder"],
        &["check", "--dir"],
        &["check", "--published"],
        &["check", "--out", "x"],
        &["index"],
        &["pull", "a", "b"],
    ] {
        let said = tilee_gallery(words);
        assert_eq!((said.code, said.out.as_str()), (2, ""), "{words:?}");
        assert!(said.err.last().unwrap().starts_with("usage: tilee-gallery check "));
    }
    assert!(!Path::new("x").exists());
    let said = tilee_gallery(&["check", "--dir", "/nowhere"]);
    assert_eq!((said.code, said.err.len()), (1, 1));
}
