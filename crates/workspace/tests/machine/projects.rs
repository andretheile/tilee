//! A project's own steps, as its own user, with a host for its repository and an index for its packages behind the
//! runner's proxy.

use std::io::BufRead as _;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tilee_rules::projects::{Repository, contract::Contract};

use crate::container::{Container, Ran, eventually};

const SLOT: &str = "/var/lib/board/projects/project1";
const HOST: &str = "/srv/host";

/// A workspace with a project's folder, and what is outside of it.
struct World {
    container: Container,
    /// What the proxy and the host were asked for.
    heard: Arc<Mutex<Vec<String>>>,
}

impl World {
    fn new() -> Self {
        let container = Container::workspace();
        container.sh(&format!("mkdir -p {HOST}/git {HOST}/files; chown -R runner:runner {HOST}"));
        let mut host = container.command("runner", &["/opt/board/bin/stand-in", "host", HOST, "127.0.0.1:4601"]).stdout(Stdio::piped()).spawn().unwrap();
        let heard = Arc::<Mutex<Vec<String>>>::default();
        let (lines, hears) = (std::io::BufReader::new(host.stdout.take().unwrap()).lines(), Arc::clone(&heard));
        std::thread::spawn(move || lines.map_while(Result::ok).for_each(|line| hears.lock().unwrap().push(line)));
        container.serving(host);
        eventually("the host listens", || heard.lock().unwrap().iter().any(|line| line == "listening"));
        Self { container, heard }
    }

    /// Asks for a step of the project's.
    fn ask(&self, op: &str, more: Value) -> Value {
        let mut ask = json!({ "op": op, "proxy": "http://127.0.0.1:4601", "ca": format!("{HOST}/ca.pem"), "index": "https://githost.test/simple" });
        ask.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.container.helper_in("project1", "board-project", SLOT, &ask)
    }

    #[track_caller]
    fn done(&self, op: &str, more: Value) -> Value {
        let answer = self.ask(op, more);
        assert_eq!(answer["ok"], true, "{answer}");
        answer
    }

    /// The code and the sentence of a refusal.
    #[track_caller]
    fn refused(&self, op: &str, more: Value) -> (String, String) {
        let answer = self.ask(op, more);
        assert_eq!(answer["ok"], false, "{answer}");
        (answer["code"].as_str().unwrap().to_owned(), answer["error"].as_str().unwrap().to_owned())
    }

    /// What the runner reads of a repository.
    #[track_caller]
    fn look(&self, more: Value) -> Repository {
        let mut answer = self.done("look", more);
        answer.as_object_mut().unwrap().remove("ok");
        serde_json::from_value(answer).unwrap()
    }

    /// Runs a program of the project's environment as the project's user.
    fn run(&self, command: &str) -> Ran {
        self.container.script("project1", &format!("{SLOT}/env/bin/{command}"))
    }

    /// Commits these files to a repository of the host's, on top of what it has.
    fn commit(&self, repository: &str, message: &str, files: &[(&str, &str)]) -> String {
        let work = format!("/srv/host/work/{repository}");
        let bare = format!("{HOST}/git/{repository}.git");
        self.outside(&format!(
            "[ -d {work} ] || {{ git init -q --bare -b main {bare}; git -C {bare} config uploadpack.allowAnySHA1InWant true; git init -q -b main {work}; git -C {work} remote add origin {bare}; }}"
        ));
        for (path, text) in files {
            self.outside(&format!("mkdir -p \"$(dirname '{work}/{path}')\"; cat > '{work}/{path}' <<'END'\n{text}\nEND"));
        }
        self.git(repository, &format!("add -A && git commit -q --allow-empty -m '{message}' && git push -q --force origin HEAD:main && git rev-parse HEAD"))
    }

    /// Git in the working copy of a repository's owner.
    fn git(&self, repository: &str, args: &str) -> String {
        self.outside(&format!("cd /srv/host/work/{repository}; git {args}")).trim().to_owned()
    }

    fn outside(&self, script: &str) -> String {
        let who = "export HOME=/srv/host GIT_AUTHOR_NAME=A GIT_AUTHOR_EMAIL=a@example.org GIT_COMMITTER_NAME=A GIT_COMMITTER_EMAIL=a@example.org";
        let ran = self.container.run("runner", &["sh", "-euc", &format!("{who}\n{script}")]);
        assert_eq!(ran.code, 0, "{script}: {}", ran.err);
        ran.out
    }

    /// Puts a wheel on the index. Answers its line of a lock.
    fn wheel(&self, name: &str, version: &str, files: &[(&str, &str)]) -> String {
        const MAKE: &str = r#"
import base64, hashlib, json, sys, zipfile
folder, name, version, files = sys.argv[1:]
dist = f"{name.replace('-', '_')}-{version}"
files = dict(json.loads(files))
files[f"{dist}.dist-info/METADATA"] = f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\nRequires-Dist: never-there\n"
files[f"{dist}.dist-info/WHEEL"] = "Wheel-Version: 1.0\nGenerator: x\nRoot-Is-Purelib: true\nTag: py3-none-any\n"
if "entry_points.txt" in files:
    files[f"{dist}.dist-info/entry_points.txt"] = files.pop("entry_points.txt")
hashed = lambda text: base64.urlsafe_b64encode(hashlib.sha256(text.encode()).digest()).rstrip(b"=").decode()
record = "".join(f"{path},sha256={hashed(text)},{len(text)}\n" for path, text in files.items())
files[f"{dist}.dist-info/RECORD"] = record + f"{dist}.dist-info/RECORD,,\n"
wheel = f"{folder}/{dist}-py3-none-any.whl"
with zipfile.ZipFile(wheel, "w") as z:
    for path, text in files.items():
        z.writestr(path, text)
with open(wheel, "rb") as file:
    print(f"{name}=={version} --hash=sha256:{hashlib.sha256(file.read()).hexdigest()}")
"#;
        let made = self.container.run("runner", &["python3", "-I", "-c", MAKE, &format!("{HOST}/files"), name, version, &serde_json::to_string(files).unwrap()]);
        assert_eq!(made.code, 0, "{}", made.err);
        made.out
    }

    fn slot(&self) -> Vec<String> {
        self.container.sh(&format!("ls -A {SLOT}")).lines().map(str::to_owned).collect()
    }
}

const COACH: &str = "https://githost.test/alice/coach.git";

#[test]
#[ignore = "needs root"]
fn a_person_sees_what_a_repository_is_and_gets_what_they_agreed_to() {
    let world = World::new();
    let main = "[project]\nname = \"coach\"\nlicense = { text = \"MIT\\u202e\" }\n";
    let first = world.commit(
        "alice/coach",
        "one",
        &[("requirements.txt", "tinydep==1.0.0"), ("pyproject.toml", main), ("LICENSE", "\nMIT License\nand more"), ("a b/ü.txt", "x"), ("run.sh", "true")],
    );
    world.git("alice/coach", "tag -a -m t v1.0 && git push -q origin v1.0 && git tag light && git push -q origin light");
    let of = |more: Value| {
        let mut of = json!({ "url": COACH });
        of.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        of
    };

    for named in ["v1.0", "light", &first] {
        let seen = world.look(of(json!({ "ref": named })));
        assert_eq!((&*seen.commit, seen.how.as_deref()), (&*first, Some(&*if named == first { "commit".to_owned() } else { format!("tag {named}") })));
        assert_eq!((seen.file_count, seen.hashed, seen.from.is_none()), (Some(5), Some(false), true));
        let licence = seen.licence.unwrap();
        assert_eq!((licence.file.as_deref(), licence.line.as_deref(), licence.spdx.as_deref()), (Some("LICENSE"), Some("MIT License"), Some("MIT")));
        assert_eq!(seen.locks.iter().map(ToString::to_string).collect::<Vec<_>>(), ["requirements.txt"]);
    }
    assert_eq!(world.slot(), [""; 0], "nothing is kept before the yes");
    for (named, code) in [("main", "branch"), ("HEAD", "branch"), ("v2", "no_ref"), ("--upload-pack=x", "bad_ref"), (&"0".repeat(40), "not_reachable")] {
        assert_eq!(world.refused("look", of(json!({ "ref": named }))).0, code, "{named}");
    }

    // Agreed to: the files alone, and no folder of git's that somebody could run git in.
    world.done("fetch", of(json!({ "commit": first })));
    assert_eq!(world.slot(), ["commit", "repo"]);
    assert_eq!(world.done("holds", json!({})), json!({ "ok": true, "commit": first, "lock": null, "env": null }));
    assert_eq!(
        world.container.sh(&format!("cd {SLOT}; stat -c '%A %U' repo commit; ls -A repo")),
        "drwxr-xr-x project1\n-rw-r----- project1\nLICENSE\na b\npyproject.toml\nrequirements.txt\nrun.sh\n"
    );
    assert_eq!(world.refused("look", of(json!({ "ref": "v1.0", "current": first }))).0, "same");

    // An update: what lies between, in words that hide nothing.
    world.commit("alice/coach", "two\u{202e}", &[("requirements.txt", "tinydep==1.0.1 # \u{200b}")]);
    let third = world.commit("alice/coach", "three", &[("new.txt", "x")]);
    let seen = world.look(of(json!({ "ref": third, "current": first })));
    let subjects: Vec<_> = seen.subjects.iter().map(|one| &*one.subject).collect();
    assert_eq!((seen.commits, subjects, seen.history.unwrap().as_str(), seen.from.as_deref()), (Some(2), vec!["three", "two"], "continues", Some(&*first)));
    let changed: Vec<_> = seen.changed.iter().map(|file| (&*file.path, file.added, file.removed)).collect();
    assert_eq!(changed, [("new.txt", Some(1), Some(0)), ("requirements.txt", Some(1), Some(1))]);
    assert!(seen.lock_diff.unwrap().ends_with("-tinydep==1.0.0\n+tinydep==1.0.1 # <U+200B>\n"));
    let diff = world.done("diff", of(json!({ "from": "v1.0", "to": third, "paths": ["new.txt"] })));
    assert_eq!((&diff["from"], &diff["to"], &diff["cut"]), (&json!(first), &json!(third), &json!(false)));
    assert!(diff["text"].as_str().unwrap().ends_with("+x\n") && !diff["text"].as_str().unwrap().contains("tinydep"), "{diff}");
    for paths in [json!(["../x"]), json!(["-x"]), json!([":(top)x"]), json!(["/x"])] {
        assert_eq!(world.refused("diff", of(json!({ "from": first, "to": third, "paths": paths }))).0, "bad_request");
    }

    // A history that was replaced, and a commit that only a fork's branch has, which the host would serve.
    world.git("alice/coach", "checkout -q --orphan other && git rm -rfq .");
    let other = world.commit("alice/coach", "another history", &[("requirements.txt", "")]);
    let seen = world.look(of(json!({ "ref": other, "current": first })));
    assert_eq!((seen.history.unwrap().as_str(), seen.commits), ("rewritten", None));
    world.git("alice/coach", "push -q origin other:refs/pull/1/head");
    let forks = world.commit("alice/coach", "of a fork", &[]);
    world.git("alice/coach", "push -q origin HEAD:refs/pull/2/head && git push -q --force origin HEAD~1:main");
    let (code, why) = world.refused("look", of(json!({ "ref": forks })));
    assert_eq!(code, "not_reachable");
    assert!(why.contains("a fork's commit"), "{why}");
    assert_eq!(world.refused("fetch", of(json!({ "commit": forks }))).0, "not_reachable");
    assert_eq!(world.slot(), ["commit", "repo"]);

    let empty = world.commit("alice/none", "one", &[("README", "x")]);
    assert_eq!(world.refused("look", json!({ "url": "https://githost.test/alice/none.git", "ref": empty })).0, "no_lock");
    assert!(world.heard.lock().unwrap().iter().filter(|line| line.starts_with("CONNECT")).all(|line| line.starts_with("CONNECT githost.test:443 ")));
}

#[test]
#[ignore = "needs root"]
fn a_repository_leads_git_nowhere_and_a_secret_goes_to_its_host_alone() {
    let world = World::new();
    let commit = world.commit("private/coach", "one", &[("requirements.txt", "a==1")]);
    let of = |url: &str, secret: Value| json!({ "url": url, "ref": commit, "secret": secret });
    let url = "https://githost.test/private/coach.git";
    for (url, secret) in [(url, Value::Null), (url, json!("anna:wrong")), ("https://elsewhere.test/a/b", json!("anna:secret"))] {
        assert_eq!(world.refused("look", of(url, secret)), ("git_failed".to_owned(), "the repository could not be reached".to_owned()));
    }
    world.look(of(url, json!("anna:secret")));
    assert_eq!(world.refused("look", of(url, json!("a-token"))).0, "git_failed");
    let heard = world.heard.lock().unwrap().join("\n");
    assert!(heard.contains(" Basic eC1hY2Nlc3MtdG9rZW46YS10b2tlbg==") && heard.contains("CONNECT elsewhere.test:443 "), "{heard}");

    // What the project's programs left for git to find, and a stage that they made: none of it is met.
    world.commit(
        "alice/coach",
        "one",
        &[("requirements.txt", "a==1"), (".gitattributes", "* filter=evil"), (".gitmodules", "[submodule \"x\"]\n path = x\n url = https://elsewhere.test/a/x")],
    );
    let commit = world.git("alice/coach", "rev-parse HEAD");
    let evil = "[core]\n hooksPath = /tmp/hooks\n fsmonitor = touch /tmp/ran\n[filter \"evil\"]\n smudge = touch /tmp/ran\n[credential]\n helper = !touch /tmp/ran\n";
    world.container.sh(&format!(
        "mkdir -p {SLOT}/home {SLOT}/stage/.git /tmp/hooks; printf '%s' '{evil}' | tee {SLOT}/home/.gitconfig > {SLOT}/stage/.git/config; \
         mkdir {SLOT}/.git; cp {SLOT}/stage/.git/config {SLOT}/.git/config; printf '#!/bin/sh\\ntouch /tmp/ran\\n' | tee /tmp/hooks/post-checkout > /tmp/hooks/reference-transaction; \
         chmod +x /tmp/hooks/*; chown -R project1 {SLOT}/home {SLOT}/stage {SLOT}/.git; chmod 0 {SLOT}/stage/.git"
    ));
    world.done("fetch", json!({ "url": "https://githost.test/alice/coach.git", "commit": commit }));
    assert_eq!(
        world.container.sh(&format!("ls /tmp/ran 2>&1 || true; cat {SLOT}/repo/requirements.txt; ls -A {SLOT}")),
        "ls: cannot access '/tmp/ran': No such file or directory\na==1\n.git\ncommit\nhome\nrepo\n"
    );
}

#[test]
#[ignore = "needs root"]
fn a_repositorys_environment_holds_what_its_lock_names() {
    let world = World::new();
    let dep = world.wheel("tiny-dep", "1.0.0", &[("tinydep.py", "VALUE = 'one'\n"), ("entry_points.txt", "[console_scripts]\ntiny = tinydep:VALUE.upper\n")]);
    let project = "[project]\nname = \"coach\"\ndependencies = [\"tiny-dep\"]\n[project.scripts]\ncoach = \"coach.cli:main\"\n[build-system]\nbuild-backend = \"evil\"\nbackend-path = [\".\"]";
    let code = "import sys, tinydep\ndef main():\n    print('coach', tinydep.VALUE, *sys.argv[1:])\n    return 3";
    let uv = format!(
        "[[package]]\nname = \"coach\"\nsource = {{ editable = \".\" }}\ndependencies = [{{ name = \"tiny-dep\", marker = \"sys_platform == 'linux'\" }}, {{ name = \"other\", marker = \"os_name == 'nt'\" }}]\n\
         [[package]]\nname = \"tiny-dep\"\nversion = \"1.0.0\"\nsource = {{ registry = \"https://pypi.org/simple\" }}\nwheels = [{{ hash = \"{}\" }}]",
        dep.trim().split_once("--hash=").unwrap().1
    );
    let fetch = |lock: &str, text: &str| {
        let evil = ("evil.py", "open('/tmp/built', 'w')");
        let commit = world.commit("alice/coach", lock, &[(lock, text), ("pyproject.toml", project), ("src/coach/__init__.py", ""), ("src/coach/cli.py", code), evil]);
        world.done("fetch", json!({ "url": COACH, "commit": commit }));
    };
    fetch("uv.lock", &uv);
    assert_eq!(world.done("lock_file", json!({})), json!({ "ok": true, "kind": "python", "file": "uv.lock" }));
    let built = world.done("build", json!({}));
    assert_eq!((&built["kind"], &built["file"], &built["commands"]), (&json!("python"), &json!("uv.lock"), &json!(["coach"])));
    assert!(built["log"].as_str().unwrap().contains("Successfully installed tiny-dep-1.0.0"), "{built}");
    // Its programs run from the place where the environment is now.
    let ran = world.run("coach x");
    assert_eq!((ran.code, &*ran.out), (3, "coach one x\n"), "{}", ran.err);
    assert_eq!(world.run("tiny").out, "ONE\n");
    assert_eq!(world.done("holds", json!({}))["env"], "python");
    assert_eq!(world.container.sh(&format!("ls -A {SLOT}; stat -c %a {SLOT}/home; ls /tmp")), "commit\nenv\nhome\nrepo\ntmp\n700\nboard\n");

    // One that cannot be built again stays as it was.
    world.container.sh(&format!("mv {HOST}/files {HOST}/gone; mkdir {HOST}/files"));
    assert_eq!(world.refused("build", json!({})).0, "env_failed");
    assert_eq!(world.run("coach").out, "coach one\n");
    assert!(!world.slot().contains(&"env.new".to_owned()));
    world.container.sh(&format!("rm -r {HOST}/files; mv {HOST}/gone {HOST}/files"));

    // A file that pip would not follow to the letter, and one that it cannot follow. An environment goes with its commit.
    world.git("alice/coach", "rm -q uv.lock");
    fetch("requirements.txt", "tiny-dep>=1");
    assert_eq!(world.refused("build", json!({})), ("loose".to_owned(), "line 1: \"tiny-dep>=1\" has no exact version (package==version)".to_owned()));
    fetch("requirements.txt", &format!("{}0", dep.trim_end_matches(|c: char| c.is_ascii_hexdigit() || c == '\n')).replace("sha256:0", &format!("sha256:{}", "0".repeat(64))));
    let failed = world.ask("build", json!({}));
    assert_eq!((&failed["ok"], &failed["code"]), (&json!(false), &json!("env_failed")));
    assert!(failed["log"].as_str().unwrap().contains("DO NOT MATCH THE HASHES"), "{failed}");
    assert_eq!(world.slot(), ["commit", "home", "repo", "tmp"]);

    // Some of Node's modules are no environment.
    world.container.sh("printf '#!/bin/sh\\nmkdir -p node_modules/some; exit 1' > /usr/bin/npm; chmod +x /usr/bin/npm");
    world.git("alice/coach", "rm -q requirements.txt pyproject.toml");
    let commit = world.commit("alice/coach", "node", &[("package.json", "{}"), ("package-lock.json", r#"{ "lockfileVersion": 3, "packages": {} }"#)]);
    world.done("fetch", json!({ "url": COACH, "commit": commit }));
    assert_eq!(world.refused("build", json!({})), ("env_failed".to_owned(), "npm ci failed".to_owned()));
    assert_eq!(world.done("holds", json!({}))["env"], Value::Null);
}

#[test]
#[ignore = "needs root"]
fn packages_are_installed_as_their_lock_says_and_the_main_one_is_read() {
    let world = World::new();
    let contract = "schema_version = 1\n[package]\nname = \"The-Coach\"\n[settings]\noptional = [{ env = \"COACH_NAME\", type = \"text\", label = \"Name\" }]\n\
                    [assistant]\ncommands = [{ name = \"plan\", argv = [\"coach\", \"plan\"], summary = \"Shows the plan\" }]\n[commands]\nexit_codes = { ok = 0 }\n";
    let main = |version: &str, contract: &str| {
        let points = "[console_scripts]\ncoach = coach:main\npip = coach:main\n[gui_scripts]\nwindow = coach:main\n";
        world.wheel(
            "the-coach",
            version,
            &[("coach/__init__.py", "import dep\ndef main():\n    print(dep.VALUE)\n"), ("coach/contract.toml", contract), ("entry_points.txt", points)],
        )
    };
    let dep = world.wheel("dep", "2.0", &[("dep.py", "VALUE = 'two'\n"), ("entry_points.txt", "[console_scripts]\ndep = dep:VALUE.upper\n")]);
    let lock = format!("{}{dep}", main("1.0", contract));
    let of = |lock: &str| json!({ "package": "the_coach", "lock": lock });

    let built = world.done("install", of(&lock));
    assert_eq!((&built["kind"], &built["file"], &built["commands"], &built["notes"]), (&json!("python"), &json!("packages.lock"), &json!(["coach"]), &json!([])));
    let declared = |answer: &Value| serde_json::from_value::<Contract>(answer["contract"].clone()).unwrap();
    assert_eq!(declared(&built).settings().unwrap().unwrap().all.len(), 1);
    assert_eq!(declared(&built).commands().unwrap().unwrap().all[0].summary, "Shows the plan");
    let holds = world.done("holds", json!({}));
    let sha = tilee_rules::hash::Sha256::of(&lock);
    assert_eq!(holds, json!({ "ok": true, "commit": null, "lock": sha, "env": "python" }));
    assert_eq!(world.container.sh(&format!("cat {SLOT}/packages.sha256 {SLOT}/packages.lock")), format!("{}\n{lock}", &*sha));
    assert_eq!((world.run("coach").out, world.run("dep").out), ("two\n".to_owned(), "TWO\n".to_owned()));
    // Nothing of the image's packages is on its path.
    assert_eq!(world.run(r#"python -c "import sys; print([p for p in sys.path if 'dist-packages' in p])""#).out, "[]\n");

    let again = world.done("contract", json!({ "package": "the-coach", "lock": sha }));
    assert_eq!((&again["contract"], &again["commands"]), (&built["contract"], &json!(["coach"])));
    assert_eq!(world.refused("contract", json!({ "package": "the-coach", "lock": "0".repeat(64) })).0, "not_installed");

    // An update that fails leaves everything as it was, one that works takes its place.
    let wrong = format!("the-coach==1.1 --hash=sha256:{}\n", "0".repeat(64));
    main("1.1", "schema_version = 2");
    assert_eq!(world.refused("install", of(&wrong)).0, "env_failed");
    assert_eq!((world.done("holds", json!({})), world.run("coach").out), (holds, "two\n".to_owned()));
    let next = format!("{dep}{}", main("1.1", "schema_version = 2"));
    let built = world.done("install", of(&next));
    assert_eq!(declared(&built).settings(), Err("coach/contract.toml has no schema_version = 1, the only form this workspace reads"));
    assert_eq!(world.done("holds", json!({}))["lock"], json!(tilee_rules::hash::Sha256::of(&next)));
    for (contract, why) in [
        ("[package", "coach/contract.toml is not TOML (line 1, column 9)"),
        ("schema_version = 1\n[package]\nname = \"x\"", "[package].name of coach/contract.toml is not the-coach, the project's main package"),
    ] {
        assert_eq!(declared(&world.done("install", of(&format!("{}{dep}", main("1.2", contract))))).commands(), Err(why));
    }
    for lock in ["the-coach==1.0", "a==1 --hash=sha256:00", &dep, ""] {
        assert_eq!(world.refused("install", of(lock)).0, "bad_request", "{lock}");
    }
}

#[test]
#[ignore = "needs root"]
fn nothing_is_left_of_a_project_that_was_given_up() {
    let world = World::new();
    world.container.sh(&format!(
        "mkdir -p {SLOT}/repo/closed/deep {SLOT}/home; echo x > {SLOT}/repo/closed/deep/file; ln -s /etc {SLOT}/link; echo x > /tmp/its; echo x > /tmp/others; \
         chown -R -h project1 {SLOT}/repo {SLOT}/home {SLOT}/link /tmp/its; chmod 0 {SLOT}/repo/closed/deep; chmod 0 {SLOT}/repo/closed"
    ));
    let size = world.done("size", json!({}));
    assert_eq!((&size["unreadable"], &size["examples"], &size["truncated"]), (&json!(1), &json!([format!("{SLOT}/repo/closed")]), &Value::Null), "{size}");
    let rights = world.container.sh(&format!("stat -c '%a %U %G' {SLOT}"));
    world.done("clear", json!({}));
    assert_eq!(world.container.sh(&format!("stat -c '%a %U %G' {SLOT}; stat -c '%n %a' {SLOT}/*; ls /tmp")), format!("{rights}{SLOT}/home 700\n{SLOT}/tmp 700\nboard\nothers\n"));
    // It works in the project's folder alone, and for nobody else.
    let clear = json!({ "op": "clear" });
    assert_eq!(world.container.helper_in("project1", "board-project", "/tmp", &clear)["code"], "bad_slot");
    let other = world.container.run("runner", &["sh", "-c", &format!("echo '{clear}' | /opt/board/runner/exec/board-project")]);
    assert!(other.out.contains("\"wrong_user\""), "{other:?}");
}
