//! A hub that follows the product's own gallery, in a folder, and one that a stand-in serves.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_check::gallery::{Files, Idea, Index, Project};
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Kit, Log, Tuning};
use tilee_net::{Lookup, Net, Parts, Reach};
use tilee_stand_ins::{Certificate, Reply, Web};

use super::kept::{Asked, ListedIdea};
use super::*;

const ADDRESS: &str = "https://ideas.example.org/gallery";

/// A gallery as somebody writes it: its files by their names.
#[derive(Clone, Default)]
struct Written(BTreeMap<String, Files>);

impl Written {
    /// With an idea, which may run a project.
    fn idea(mut self, name: &str, version: u32, project: Option<&str>) -> Self {
        let size = json!({ "w": 3, "h": 2 });
        let mut manifest = json!({ "version": 1, "title": "Runs", "size": size });
        let words = json!({ "title": format!("Runs {version}"), "description": "How far you ran" });
        let card = json!({ "version": version, "size": size, "tags": [], "licence": "Apache-2.0", "en": words });
        let mut files = Files::new();
        if let Some(project) = project {
            manifest["project"] = json!(project);
            manifest["refresh"] = json!({ "command": "./refresh.py", "every": "1h" });
            files.insert("refresh.py".into(), "#!/usr/bin/env python3\nprint('{}')\n".into());
        }
        for (file, text) in [("idea.json", card.to_string()), ("widget.json", manifest.to_string()), ("index.html", "<p>1</p>".into()), ("example.json", "{}".into())] {
            files.insert(file.into(), text.into());
        }
        self.0.insert(format!("tiles/{name}"), files);
        self
    }

    fn project(mut self, name: &str, version: u32) -> Self {
        let about = json!({ "version": version, "package": "example-sync", "hosts": ["api.example.org"], "purpose": { "en": "Fetches runs." } });
        let lock = format!("example-sync==1.2.0 --hash=sha256:{}\n", "a".repeat(64));
        self.0.insert(format!("projects/{name}"), Files::from([("project.json".into(), about.to_string().into()), ("lock.txt".into(), lock.into())]));
        self
    }

    /// All its files with their addresses, and its index.
    fn files(&self) -> Files {
        let (mut ideas, mut projects, mut all) = (Vec::new(), Vec::new(), Files::new());
        for (folder, files) in &self.0 {
            match folder.split_once('/').unwrap() {
                ("tiles", name) => ideas.push(Idea::of_folder(name, files, None).unwrap().0),
                (_, name) => projects.push(Project::of_folder(name, files).unwrap().0),
            }
            all.extend(files.iter().map(|(file, bytes)| (format!("{folder}/{file}"), bytes.clone())));
        }
        all.insert(Index::FILE.into(), Index::text(&ideas, &projects).into());
        all
    }
}

/// What is there around a hub.
struct World {
    web: Web,
    certificate: Certificate,
    /// What the gallery at the address serves.
    served: Arc<Mutex<Files>>,
    /// The files that take this long.
    slow: Arc<Mutex<Option<Duration>>>,
    /// The product's own gallery.
    folder: TempDir,
    data: TempDir,
}

struct Hub {
    kit: Arc<Kit>,
    followed: Arc<[Followed]>,
    log: Arc<Mutex<Vec<String>>>,
}

impl World {
    async fn new() -> Self {
        let certificate = Certificate::of(&["ideas.example.org", "other.example.org"]);
        let (served, slow) = (Arc::<Mutex<Files>>::default(), Arc::<Mutex<Option<Duration>>>::default());
        let (all, slowly) = (Arc::clone(&served), Arc::clone(&slow));
        let web = Web::start(Some(&certificate), move |asked| {
            let file = asked.path.strip_prefix("/gallery/").and_then(|file| all.lock().unwrap().get(file).cloned());
            let slowly = slowly.lock().unwrap().filter(|_| !asked.path.ends_with(Index::FILE));
            async move {
                tokio::time::sleep(slowly.unwrap_or_default()).await;
                file.map_or_else(|| Reply::status(500), Reply::ok)
            }
        });
        Self { web: web.await, certificate, served, slow, folder: TempDir::new().unwrap(), data: TempDir::new().unwrap() }
    }

    /// The gallery at the address has this now.
    fn serves(&self, written: &Written) {
        *self.served.lock().unwrap() = written.files();
    }

    /// The product has this now.
    fn brings(&self, written: &Written) {
        for (file, bytes) in written.files() {
            let path = self.folder.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
    }

    /// The names of the files that were asked for since the last time.
    fn asked(&self, before: &mut usize) -> Vec<String> {
        let asked = self.web.asked();
        let names = asked[*before..].iter().map(|asked| asked.path.replacen("/gallery/", "", 1)).collect();
        *before = asked.len();
        names
    }

    /// A hub that follows these, and has read what the product brings.
    async fn hub(&self, galleries: &str) -> Hub {
        self.hub_with(galleries, &[]).await
    }

    async fn hub_with(&self, galleries: &str, waits: &[(&str, Duration)]) -> Hub {
        let env: Env =
            [("MODE", "server"), ("DATA_DIR", self.data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example"), ("GALLERIES", galleries)].into_iter().collect();
        let address = self.web.address;
        let lookup = Lookup::new(move |_, _| async move { Ok(vec![address]) });
        let net = Net::new(Parts { reach: Reach::only(|address| address.is_loopback()), lookup, authorities: vec![self.certificate.pem()], ..Parts::default() }).unwrap();
        let log = Arc::new(Mutex::new(Vec::new()));
        let lines = Arc::clone(&log);
        let waits = waits.iter().map(|(name, wait)| ((*name).to_owned(), *wait)).collect();
        let tuning = Tuning::trial(HashMap::new(), waits, HashMap::new());
        let kit = Kit::open(&env, tuning, Clock::new(), Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
        let followed: Arc<[Followed]> = Followed::read_all(&env).unwrap().into();
        begin(&kit, net, &followed, self.folder.path().to_owned());
        kit.work.settled().await;
        Hub { kit, followed, log }
    }
}

impl Hub {
    /// Asks the galleries with an address.
    async fn asks(&self) {
        assert!(self.kit.work.round("galleries").await);
    }

    async fn look<T: Send + 'static>(&self, look: impl FnOnce(&Kept<'_>, &[Followed]) -> tilee_kit::Answer<T> + Send + 'static) -> T {
        let followed = Arc::clone(&self.followed);
        self.kit.look_at_all(move |all| look(&Kept::of(all), &followed)).await.unwrap()
    }

    /// The ideas that are listed: where from, their name and version, and why they are left out.
    async fn ideas(&self) -> Vec<String> {
        let ideas = self.look(|kept, followed| kept.ideas(followed)).await;
        let line = |idea: &ListedIdea| {
            let left_out = idea.left_out.map(|why| format!(" {why:?}")).unwrap_or_default();
            format!("{} {} {}{left_out}", idea.source, idea.name, idea.version)
        };
        ideas.iter().map(line).collect()
    }

    /// What was not taken, with what is wrong with it.
    async fn not_taken(&self) -> Vec<String> {
        let line = |one: &NotTaken| {
            let faults: Vec<_> = one.faults.iter().map(|fault| format!("{}: {}", fault.file, fault.message)).collect();
            format!("{} {}{} {}", one.name, one.version, if one.beside_listed { " beside" } else { "" }, faults.join("; "))
        };
        let mut all = self.look(|kept, followed| kept.not_taken(Kind::Idea, followed)).await;
        all.extend(self.look(|kept, followed| kept.not_taken(Kind::Project, followed)).await);
        all.iter().map(line).collect()
    }

    /// How it went when the last gallery was asked.
    async fn went(&self) -> Asked {
        self.look(|kept, followed| Ok(kept.state(&followed.last().unwrap().id)?.asked.unwrap())).await
    }

    async fn sql(&self, sql: &'static str) {
        self.kit.change_all(move |all| Ok(all.db().execute(sql, [])?)).await.unwrap();
    }
}

#[tokio::test]
async fn what_the_product_brings_is_listed_from_the_start_and_judged_once() {
    let world = World::new().await;
    world.brings(&Written::default().idea("runs", 2, Some("sync")).idea("water", 1, None).project("sync", 1));
    let hub = world.hub("").await;
    assert_eq!(hub.ideas().await, ["build runs 2", "build water 1"]);
    let projects = hub.look(|kept, followed| kept.projects(followed)).await;
    assert_eq!((projects[0].name.as_str(), projects[0].ideas.as_slice(), projects[0].hidden), ("sync", &["runs".to_owned()][..], false));
    assert_eq!((hub.log.lock().unwrap().len(), world.web.asked().len()), (1, 0), "{:?}", hub.log.lock().unwrap());
    hub.kit.close().await;

    let again = world.hub("product").await;
    assert_eq!(again.ideas().await, ["build runs 2", "build water 1"]);
    assert!(again.log.lock().unwrap()[0].ends_with("gallery.round gallery=product from=build listed=0 failed=0 partly=\"\""), "{:?}", again.log.lock().unwrap());
    again.kit.close().await;

    // The next build brings no gallery.
    fs::remove_file(world.folder.path().join(Index::FILE)).unwrap();
    assert_eq!(world.hub("product").await.ideas().await, [""; 0]);
}

#[tokio::test]
async fn a_gallery_is_asked_for_what_is_new() {
    let (world, mut asked) = (World::new().await, 0);
    let first = Written::default().idea("runs", 1, Some("sync")).project("sync", 1);
    world.serves(&first);
    let hub = world.hub(ADDRESS).await;
    assert_eq!(world.asked(&mut asked), [""; 0]);
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["fetch runs 1"]);
    let project = ["index.json", "projects/sync/project.json", "projects/sync/lock.txt"];
    let idea = ["tiles/runs/idea.json", "tiles/runs/index.html", "tiles/runs/widget.json", "tiles/runs/example.json", "tiles/runs/refresh.py"];
    assert_eq!(world.asked(&mut asked), [&project[..], &idea[..]].concat());
    hub.asks().await;
    assert_eq!(world.asked(&mut asked), ["index.json"]);

    world.serves(&first.idea("runs", 2, Some("sync")).idea("water", 1, None));
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["fetch runs 2", "fetch water 1"]);
    assert_eq!(world.asked(&mut asked).len(), 1 + 5 + 4);
    let Asked { at, answered, failed, why, wanted } = hub.went().await;
    assert!(at.is_some() && answered >= at);
    assert_eq!((failed, why, wanted), (None, None, None));
}

#[tokio::test]
async fn what_the_index_names_no_more_goes() {
    let world = World::new().await;
    world.serves(&Written::default().idea("runs", 1, Some("sync")).idea("water", 1, None).project("sync", 1));
    let hub = world.hub(ADDRESS).await;
    hub.asks().await;
    world.serves(&Written::default().idea("runs", 1, Some("sync")));
    hub.asks().await;
    // An idea that is listed stays so, and nobody is shown it without its project.
    assert_eq!(hub.ideas().await, ["fetch runs 1 Missing"]);
    world.serves(&Written::default().idea("runs", 1, Some("sync")).project("sync", 1));
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["fetch runs 1"]);
}

#[tokio::test]
async fn a_version_that_is_not_taken_leaves_the_one_before() {
    let world = World::new().await;
    world.serves(&Written::default().idea("water", 3, None));
    let hub = world.hub(ADDRESS).await;
    hub.asks().await;
    // The page is not the one that the index names.
    world.serves(&Written::default().idea("water", 4, None));
    world.served.lock().unwrap().insert("tiles/water/index.html".into(), "<p>2</p>".into());
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["fetch water 3"]);
    assert_eq!(hub.not_taken().await, ["water 4 beside index.html: This file is not the one the gallery's index names: its hash or its size differs."]);
    let mut asked = 0;
    world.asked(&mut asked);
    hub.asks().await;
    assert_eq!(world.asked(&mut asked), ["index.json"]);

    world.serves(&Written::default().idea("water", 2, None));
    hub.asks().await;
    assert_eq!(world.asked(&mut asked), ["index.json"]);
    let said = &hub.not_taken().await[..];
    assert!(matches!(said, [one] if one.starts_with("water 2 beside idea.json: ")), "{said:?}");
    // Once the gallery left it out, a lower version is another idea.
    world.serves(&Written::default());
    hub.asks().await;
    assert_eq!((hub.ideas().await.len(), hub.not_taken().await.len()), (0, 0));
    world.serves(&Written::default().idea("water", 2, None));
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["fetch water 2"]);
}

#[tokio::test]
async fn an_idea_is_taken_as_soon_as_its_project_is_there() {
    let world = World::new().await;
    let idea = Written::default().idea("runs", 1, Some("sync"));
    world.serves(&idea);
    let hub = world.hub(ADDRESS).await;
    hub.asks().await;
    let said = &hub.not_taken().await[..];
    assert!(matches!(said, [one] if one.starts_with("runs 1 widget.json: ")), "{said:?}");
    let mut asked = 0;
    world.asked(&mut asked);
    hub.asks().await;
    assert_eq!(world.asked(&mut asked), ["index.json"]);
    world.serves(&idea.project("sync", 1));
    hub.asks().await;
    assert_eq!((hub.ideas().await, hub.not_taken().await.len()), (vec!["fetch runs 1".to_owned()], 0));
}

#[tokio::test]
async fn what_cannot_be_had_now_stays_as_it_is() {
    let world = World::new().await;
    world.serves(&Written::default().idea("runs", 1, None).idea("water", 1, None));
    let hub = world.hub(ADDRESS).await;
    hub.asks().await;
    world.serves(&Written::default().idea("runs", 2, None).idea("water", 2, None));
    world.served.lock().unwrap().remove("tiles/runs/widget.json");
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["fetch runs 1", "fetch water 2"]);
    let went = hub.went().await;
    assert_eq!(went.why.as_deref(), Some("runs: status: ideas.example.org answered 500"));
    assert!(went.failed.is_some() && went.failed == went.answered);

    world.served.lock().unwrap().clear();
    hub.asks().await;
    assert_eq!(hub.ideas().await.len(), 2);
    let failed = hub.went().await;
    assert_eq!((failed.why.as_deref(), failed.answered), (Some("status: ideas.example.org answered 500"), went.answered));
    world.served.lock().unwrap().insert(Index::FILE.into(), "[]".into());
    hub.asks().await;
    assert_eq!((hub.ideas().await.len(), hub.went().await.why.as_deref()), (2, Some("index.json is not { \"format\": 1, \"ideas\": [...], \"projects\": [...] }")));
}

#[tokio::test]
async fn a_slow_gallery_does_not_hold_up_the_others() {
    let world = World::new().await;
    world.serves(&Written::default().idea("runs", 1, None).idea("water", 1, None));
    *world.slow.lock().unwrap() = Some(Duration::from_secs(5));
    let hub = world.hub_with(ADDRESS, &[("gallery", Duration::from_millis(300))]).await;
    tokio::time::timeout(Duration::from_secs(3), hub.asks()).await.unwrap();
    assert_eq!(hub.ideas().await, [""; 0]);
    let why = hub.went().await.why.unwrap();
    assert!(why.starts_with("runs: timeout: ideas.example.org did not answer within ") && why.ends_with("; the round ran out of time; the rest keeps what the hub had"), "{why}");
}

#[tokio::test]
async fn something_that_the_index_does_not_describe_is_told_with_its_name_if_it_has_one() {
    let world = World::new().await;
    world.serves(&Written::default().idea("runs", 1, None));
    let mut index: Value = serde_json::from_slice(&world.served.lock().unwrap()[Index::FILE]).unwrap();
    let ideas = index["ideas"].as_array_mut().unwrap();
    let (mut other, mut nameless) = (ideas[0].clone(), ideas[0].clone());
    other["name"] = json!("water");
    nameless["name"] = json!("No name");
    ideas.extend([other, nameless]);
    world.served.lock().unwrap().insert(Index::FILE.into(), index.to_string().into());
    let hub = world.hub(ADDRESS).await;
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["fetch runs 1"]);
    let said = &hub.not_taken().await[..];
    assert!(matches!(said, [one] if one.starts_with("water 0 index.json: ")), "{said:?}");
    assert_eq!(hub.went().await.why.as_deref(), Some("1 idea of the index had no idea's name and was left out"));
}

#[tokio::test]
async fn what_other_rules_judged_is_judged_again() {
    let world = World::new().await;
    world.serves(&Written::default().idea("runs", 1, None).idea("water", 1, None));
    let hub = world.hub(ADDRESS).await;
    hub.asks().await;
    hub.sql("UPDATE gallery_ideas SET judged_by = 1").await;
    world.served.lock().unwrap().insert("tiles/water/index.html".into(), "<p>2</p>".into());
    hub.asks().await;
    // One of them passes no more.
    assert_eq!(hub.ideas().await, ["fetch runs 1"]);
    assert!(hub.not_taken().await[0].starts_with("water 1 index.html: "));
}

#[tokio::test]
async fn only_what_is_followed_is_kept() {
    let world = World::new().await;
    world.brings(&Written::default().idea("water", 1, None));
    world.serves(&Written::default().idea("runs", 1, None));
    let both = format!("product,{ADDRESS}");
    let hub = world.hub(&both).await;
    hub.asks().await;
    assert_eq!(hub.ideas().await, ["build water 1", "fetch runs 1"]);
    hub.sql("UPDATE gallery_sources SET url = 'https://other.example.org/gallery'").await;
    hub.kit.close().await;
    // What came from another address than the gallery has now is not of this gallery.
    let hub = world.hub(&both).await;
    assert_eq!((hub.ideas().await, hub.went().await.answered), (vec!["build water 1".to_owned()], None));
    hub.asks().await;
    hub.kit.close().await;
    world.hub("none").await.kit.close().await;
    assert_eq!(world.hub(ADDRESS).await.ideas().await, [""; 0]);
}

#[tokio::test]
async fn an_administrator_has_them_asked_at_once() {
    let world = World::new().await;
    world.serves(&Written::default().idea("runs", 1, None));
    let hub = world.hub(ADDRESS).await;
    let look = async || assert!(hub.kit.work.round("galleries-wanted").await);
    look().await;
    hub.kit.work.settled().await;
    assert!(world.web.asked().is_empty());
    assert_eq!(hub.kit.change_all(|all| Ok(Kept::of(all).want()?)).await.unwrap(), 1);
    look().await;
    hub.kit.work.settled().await;
    assert_eq!(hub.ideas().await, ["fetch runs 1"]);
    let before = world.web.asked().len();
    look().await;
    hub.kit.work.settled().await;
    assert_eq!(world.web.asked().len(), before);
}
