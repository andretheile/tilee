//! The programs of agents that the image leaves to each person, because Tilee may not pass them on, or because not everybody
//! wants them. Who does has them put in their own workspace at the page.
//!
//! A program comes from its vendor's own package, the very one that this version of Tilee was tried with, and is put there
//! as it is. For each the image has a folder that belongs to the runner, so that nobody else changes what is started from it, and a link
//! on the search path that leads into it. Until the program is there the link leads nowhere, and the agent is not installed.
//!
//! The folder is the container's and goes with it, as another image may want another version. That the person wants the
//! program stays in the runner's home. So it is fetched again in a new container, without anybody asking for it, and as long
//! as that takes the agent counts as installed.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Write as _};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use aws_lc_rs::digest::{Context, SHA512};
use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use serde::{Deserialize, Serialize};
use tilee_log::Log;
use tilee_net::header::USER_AGENT;
use tilee_net::{Ask, Bytes, Net, StatusCode, Url};
use tilee_rules::agents::Agent;
use tilee_rules::said::Sentence;
use tilee_rules::text::line;
use tokio::sync::{mpsc, watch};
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::{Instant, sleep, timeout};

use super::looks::Detail;
use super::{Agents, Inner};
use crate::own_file::{OwnFile, VersionOne};
use crate::said::say;
use crate::triggers::Answer;

/// Where the image has the folders, each with the name of its agent.
pub const FOLDER: &str = "/opt/board/programs";
/// Which programs the person wants, in the runner's home.
const WANTED: &str = ".board-runner/programs.json";
/// In the folder of a program: the link to what is started, to which the image's own leads. It is there once all is.
const PROGRAM: &str = "program";
/// The vendor's package, unpacked. All of its files are in a folder of this name.
const PACKAGE: &str = "package";
/// The package as it came, while it is fetched and unpacked.
const PACKED: &str = "packed.tgz";
/// A program may take so long to come, on a line that lets a video through.
const WHOLE: Duration = Duration::from_secs(60 * 60);
/// A line on which nothing came for so long is given up.
const STALLED: Duration = Duration::from_secs(60);
/// The hub hears no more often than that how far one is.
const TOLD: Duration = Duration::from_secs(1);
/// After a failure, one that was there before is fetched again within the first of these, and at last within the second.
const AGAIN: (Duration, Duration) = (Duration::from_secs(15), Duration::from_secs(15 * 60));
/// A run waits for so long for a program that comes again. The hub gives a run up of which it hears nothing for 5 minutes.
const WAITS: Duration = Duration::from_secs(4 * 60);
/// Why one could not be fetched or unpacked: so much of it is for the person.
const WHY: usize = 160;

/// A vendor's package for one kind of machine, as its registry has it. Another file of that name is not taken.
#[derive(Clone, Copy, Debug)]
pub struct Package {
    address: &'static str,
    /// In bytes, packed and unpacked.
    packed: u64,
    unpacked: u64,
    /// As the registry writes it.
    sha512: &'static str,
    /// What is started, in the package.
    program: &'static str,
}

/// The packages for this machine: Anthropic's of Claude Code and OpenAI's of Codex, each of the version that
/// `docker/workspace.Dockerfile` builds in where it builds one in. A new version is new here too.
pub fn packages() -> BTreeMap<Agent, Package> {
    let of = |agent| Some((agent, package(agent, std::env::consts::ARCH)?));
    [Agent::Claude, Agent::Codex].into_iter().filter_map(of).collect()
}

fn package(agent: Agent, machine: &str) -> Option<Package> {
    Some(match (agent, machine) {
        (Agent::Claude, "x86_64") => Package {
            address: "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.326.tgz",
            packed: 171_802_778,
            unpacked: 371_430_490,
            sha512: "RvNuaeMGfPGUyUGttVvhHgVUZ3B2L+Pgf336ImZLsPP2UQHYblewi47CPFLObqz+K6D++PLP1eAsDBLYko3w+g==",
            program: "claude",
        },
        (Agent::Claude, "aarch64") => Package {
            address: "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.326.tgz",
            packed: 172_607_583,
            unpacked: 370_272_266,
            sha512: "lZCCWXarB/1IeHkotI937eEdN4BCbVdWDdmejtlkbUO9M29rHjITtXW9BWCDFlxvo0GXsFogN0SFIJWgMelKLw==",
            program: "claude",
        },
        (Agent::Codex, "x86_64") => Package {
            address: "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-x64.tgz",
            packed: 174_429_086,
            unpacked: 449_349_826,
            sha512: "YJq6Wz3PFXV5LZ0OQc3/o+gpM3pLmQ/8n8uM2zF/m0O/8zED+uSPT8Ln1KGRrqR8Q6eon9YdWlhueAunVTZ+eg==",
            program: "vendor/x86_64-unknown-linux-musl/bin/codex",
        },
        (Agent::Codex, "aarch64") => Package {
            address: "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-arm64.tgz",
            packed: 178_904_250,
            unpacked: 446_234_372,
            sha512: "qLH5VdeTkPlknWgKkU11IlGMyyxKXp9vcj65libT3Zp4P3Kt7gEbK4YDXlDBqWtA09+fGnIUpWERs6BaNo86DA==",
            program: "vendor/aarch64-unknown-linux-musl/bin/codex",
        },
        _ => return None,
    })
}

/// What there is of them here.
pub struct Programs {
    folder: PathBuf,
    net: Net,
    /// Only those that the image leaves to the person.
    each: BTreeMap<Agent, One>,
    wanted: Mutex<BTreeSet<Agent>>,
    file: OwnFile<Kept>,
    log: Log,
}

struct One {
    package: Package,
    stands: watch::Sender<Stands>,
    /// What brings it, or did last.
    brings: Mutex<Option<JoinHandle<()>>>,
}

/// How it is with one.
#[derive(Clone, Debug)]
enum Stands {
    Absent,
    /// It was asked for and could not be had.
    Failed(Sentence),
    /// It is fetched for the first time, or again.
    Comes {
        again: bool,
        percent: u8,
        trouble: Option<Sentence>,
    },
    Here,
}

/// The names of the agents whose program the person wants.
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    version: VersionOne,
    programs: BTreeSet<String>,
}

/// One, as the hub gets it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Shown {
    stands: &'static str,
    /// How much of it has come.
    percent: Option<u8>,
    download_megabytes: u64,
    disk_megabytes: u64,
}

/// What a program that is not there, or not yet, changes in what is said of its agent.
pub(super) struct Instead {
    pub is_installed: bool,
    pub detail: Option<Detail>,
}

impl Programs {
    /// `folder`: where the image has a folder for each that it leaves to the person.
    pub fn open(folder: PathBuf, home: &Path, packages: BTreeMap<Agent, Package>, net: Net, log: Log) -> io::Result<Self> {
        let (file, kept) = OwnFile::<Kept>::open(home.join(WANTED), &log)?;
        let wanted: BTreeSet<Agent> = kept.ok().flatten().unwrap_or_default().programs.iter().filter_map(|name| name.parse().ok()).collect();
        let offered = packages.into_iter().filter(|(agent, _)| folder.join(agent.as_str()).is_dir());
        let each = offered.map(|(agent, package)| {
            let stands = match (folder.join(agent.as_str()).join(PROGRAM).exists(), wanted.contains(&agent)) {
                (true, _) => Stands::Here,
                (false, true) => Stands::Comes { again: true, percent: 0, trouble: None },
                (false, false) => Stands::Absent,
            };
            (agent, One { package, stands: watch::Sender::new(stands), brings: Mutex::default() })
        });
        Ok(Self { each: each.collect(), folder, net, wanted: Mutex::new(wanted), file, log })
    }

    /// None at all, as where the image has every program itself.
    #[cfg(test)]
    pub fn none(home: &Path) -> Self {
        let net = Net::new(tilee_net::Parts::default()).unwrap();
        Self::open(home.join("programs"), home, BTreeMap::new(), net, Log::new(Box::new(drop))).unwrap()
    }

    fn of(&self, agent: Agent) -> Option<(&One, Stands)> {
        let one = self.each.get(&agent)?;
        let stands = one.stands.borrow().clone();
        Some((one, stands))
    }

    fn folder(&self, agent: Agent) -> PathBuf {
        self.folder.join(agent.as_str())
    }

    /// What the hub is told of one, and what else that changes; nothing where the image has the program itself, or nobody can
    /// have it here.
    pub(super) fn shown(&self, agent: Agent) -> Option<(Shown, Option<Instead>)> {
        let (One { package, .. }, stands) = self.of(agent)?;
        let name = agent.label();
        let (word, percent, instead) = match stands {
            Stands::Absent => ("absent", None, None),
            Stands::Here => ("here", None, None),
            Stands::Failed(why) => ("failed", None, Some(Instead { is_installed: false, detail: Some(why.into()) })),
            Stands::Comes { again: false, percent, .. } => ("comes", Some(percent), Some(Instead { is_installed: false, detail: None })),
            Stands::Comes { again: true, percent, trouble } => {
                let why = trouble.map_or_else(|| say!("program.comes_again", agent = name), |why| Sentence::joined([why, say!("program.tried_again")]));
                ("comes", Some(percent), Some(Instead { is_installed: true, detail: Some(why.into()) }))
            }
        };
        let megabytes = |bytes: u64| bytes.div_ceil(1_000_000);
        Some((Shown { stands: word, percent, download_megabytes: megabytes(package.packed), disk_megabytes: megabytes(package.unpacked) }, instead))
    }

    /// Whether one is being fetched just now.
    pub fn is_busy(&self) -> bool {
        self.each.values().any(|one| matches!(*one.stands.borrow(), Stands::Comes { trouble: None, .. }))
    }

    /// Whether one that was there is still to come again.
    pub fn comes_again(&self, agent: Agent) -> bool {
        matches!(self.of(agent), Some((_, Stands::Comes { again: true, .. })))
    }

    /// Waits until one that comes is there, though not for long, and says why it is not.
    pub async fn is_there(&self, agent: Agent) -> Result<(), Sentence> {
        let Some(one) = self.each.get(&agent) else { return Ok(()) };
        let mut stands = one.stands.subscribe();
        let settled = stands.wait_for(|stands| !matches!(stands, Stands::Comes { trouble: None, .. }));
        match timeout(WAITS, settled).await.map(|stands| stands.map(|stands| stands.clone())) {
            Ok(Ok(Stands::Comes { trouble: Some(why), .. })) => Err(why),
            Err(_) => Err(say!("program.not_there_yet", agent = agent.label())),
            Ok(_) => Ok(()),
        }
    }

    fn wanted(&self) -> MutexGuard<'_, BTreeSet<Agent>> {
        self.wanted.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps whether the person wants one. Where that fails, a new container does without it.
    fn wants(&self, agent: Agent, it: bool) {
        let mut wanted = self.wanted();
        if if it { wanted.insert(agent) } else { wanted.remove(&agent) } {
            let kept = Kept { version: VersionOne, programs: wanted.iter().map(ToString::to_string).collect() };
            if let Err(error) = self.file.write(&kept) {
                self.log.warn("program.wish-not-kept", &[("agent", &agent), ("error", &error)]);
            }
        }
    }

    /// Fetches one from its vendor, and puts it where it is started from. `told` hears how far it is.
    async fn fetch(&self, agent: Agent, told: impl Fn(u8)) -> Result<(), Sentence> {
        let Some(One { package, .. }) = self.each.get(&agent) else { return Err(say!("program.not_offered", agent = agent.label())) };
        let folder = self.folder(agent);
        let not_put = |why: String| say!("program.not_put_there", agent = agent.label(), error = line(&why, WHY));
        clear(folder.clone()).await.map_err(|error| not_put(error.to_string()))?;
        let fetched = self.download(agent, package, &folder.join(PACKED), told).await;
        let put = match fetched {
            Ok(()) => put(&folder, package.program).await.map_err(not_put),
            Err(why) => Err(why),
        };
        if put.is_err() {
            let _ = clear(folder).await;
        }
        put
    }

    async fn download(&self, agent: Agent, package: &Package, to: &Path, told: impl Fn(u8)) -> Result<(), Sentence> {
        let name = agent.label();
        let url = Url::parse(package.address).map_err(|error| say!("program.not_fetched", agent = name, error = error.to_string()))?;
        let host = url.host_str().unwrap_or_default().to_owned();
        let not_fetched = |why: String| say!("program.not_fetched", agent = name, error = line(&why, WHY));
        // It says what fetches the file, and nothing of whose it is.
        let ask = Ask::get(url).with(USER_AGENT, "tilee-workspace");
        let mut answer = self.net.ask(ask, WHOLE).await.map_err(|failure| not_fetched(failure.to_string()))?;
        if answer.status != StatusCode::OK {
            return Err(not_fetched(format!("{host}: {}", answer.status)));
        }

        // Its bytes are written and added up beside, as both would hold everything else up.
        let (give, mut taken) = mpsc::channel::<Bytes>(32);
        let path = to.to_owned();
        let writes = spawn_blocking(move || {
            let (mut file, mut sum) = (std::fs::File::create(path)?, Context::new(&SHA512));
            while let Some(piece) = taken.blocking_recv() {
                sum.update(&piece);
                file.write_all(&piece)?;
            }
            io::Result::Ok(BASE64_STANDARD.encode(sum.finish()))
        });
        let mut came = 0;
        loop {
            let piece = timeout(STALLED, answer.piece()).await.map_err(|_| not_fetched(format!("{host} sent nothing more")))?;
            let Some(piece) = piece.map_err(|failure| not_fetched(failure.to_string()))? else { break };
            came += piece.len() as u64;
            if came > package.packed {
                break;
            }
            told((came * 100 / package.packed) as u8);
            if give.send(piece).await.is_err() {
                break;
            }
        }
        drop(give);
        let sum = writes.await.map_err(io::Error::other).flatten().map_err(|error| say!("program.not_put_there", agent = name, error = error.to_string()))?;
        if came == package.packed && sum == package.sha512 { Ok(()) } else { Err(say!("program.another", agent = name, host = host)) }
    }
}

/// Leaves nothing in the folder of a program, and first of all no program.
async fn clear(folder: PathBuf) -> io::Result<()> {
    let clear = move || {
        let none = |error: io::Error| if error.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(error) };
        std::fs::remove_file(folder.join(PROGRAM)).or_else(none)?;
        std::fs::remove_file(folder.join(PACKED)).or_else(none)?;
        std::fs::remove_dir_all(folder.join(PACKAGE)).or_else(none)
    };
    spawn_blocking(clear).await.map_err(io::Error::other)?
}

/// Unpacks the package that has come, and lets the link lead to its program.
async fn put(folder: &Path, program: &str) -> Result<(), String> {
    let words = |error: io::Error| error.to_string();
    // Everybody may read and start what is in it, and nobody but the runner changes it.
    const UNPACK: &str = "umask 022 && exec tar --extract --gzip --no-same-owner --file=\"$1\" --directory=\"$2\"";
    let mut unpack = tokio::process::Command::new("/bin/sh");
    unpack.args(["-c", UNPACK, "sh"]).arg(folder.join(PACKED)).arg(folder);
    unpack.env_clear().env("PATH", "/usr/bin:/bin").env("LANG", "C.UTF-8").stdin(Stdio::null()).kill_on_drop(true);
    let unpacked = unpack.output().await.map_err(words)?;
    if !unpacked.status.success() {
        return Err(String::from_utf8_lossy(&unpacked.stderr).trim().to_owned());
    }
    std::fs::remove_file(folder.join(PACKED)).map_err(words)?;
    let at = Path::new(PACKAGE).join(program);
    if !folder.join(&at).is_file() {
        return Err(format!("there is no {program} in its package"));
    }
    symlink(at, folder.join(PROGRAM)).map_err(words)
}

impl Agents {
    /// The person wants the program of an agent, which is fetched beside everything else.
    pub(super) async fn install(self, agent: Agent) -> Answer {
        let Some((_, stands)) = self.0.programs.of(agent) else { return Answer::no(say!("program.not_offered", agent = agent.label())) };
        if matches!(stands, Stands::Absent | Stands::Failed(_)) {
            self.brings(agent, false);
        }
        Answer::yes()
    }

    /// Fetches the programs again that were in the container before this one.
    pub(super) fn bring_again(&self) {
        for agent in Agent::ALL.into_iter().filter(|agent| self.0.programs.comes_again(*agent)) {
            self.brings(agent, true);
        }
    }

    fn brings(&self, agent: Agent, again: bool) {
        let Some(one) = self.0.programs.each.get(&agent) else { return };
        let mut brings = one.brings.lock().unwrap_or_else(PoisonError::into_inner);
        one.stands.send_replace(Stands::Comes { again, percent: 0, trouble: None });
        self.changed();
        *brings = Some(tokio::spawn(self.clone().bring(agent, again)));
    }

    /// Fetches one. The first time the person hears that it failed, and may ask for it again; one that was there before is
    /// fetched until it is there.
    async fn bring(self, agent: Agent, again: bool) {
        let Inner { programs, log, .. } = &*self.0;
        let Some(one) = programs.each.get(&agent) else { return };
        let stands = |stands| {
            one.stands.send_replace(stands);
            self.changed();
        };
        let mut pause = AGAIN.0;
        loop {
            let began = Instant::now();
            log.info("program.fetch", &[("agent", &agent), ("from", &one.package.address), ("again", &again)]);
            let last = Mutex::new((0, began));
            let told = |percent| {
                let mut last = last.lock().unwrap_or_else(PoisonError::into_inner);
                if percent > last.0 && last.1.elapsed() >= TOLD {
                    *last = (percent, Instant::now());
                    stands(Stands::Comes { again, percent, trouble: None });
                }
            };
            let fetched = match programs.fetch(agent, told).await {
                Ok(()) => {
                    self.look(agent).await;
                    self.is_installed(agent).then_some(()).ok_or_else(|| say!("program.does_not_start", agent = agent.label()))
                }
                Err(why) => Err(why),
            };
            let why = match fetched {
                Ok(()) => {
                    programs.wants(agent, true);
                    log.info("program.there", &[("agent", &agent), ("ms", &began.elapsed().as_millis())]);
                    return stands(Stands::Here);
                }
                Err(why) => why,
            };
            log.warn("program.not-there", &[("agent", &agent), ("error", &why.text)]);
            let _ = clear(programs.folder(agent)).await;
            if !again {
                self.look(agent).await;
                return stands(Stands::Failed(why));
            }
            stands(Stands::Comes { again, percent: 0, trouble: Some(why) });
            sleep(pause).await;
            pause = (pause * 2).min(AGAIN.1);
            stands(Stands::Comes { again, percent: 0, trouble: None });
        }
    }

    /// The person wants the program of an agent no more, whether it is there or still on its way. Its login goes first, by the
    /// CLI's own sign-out, as nothing else would take it away later.
    pub(super) async fn remove(self, agent: Agent) -> Answer {
        let (programs, name) = (&self.0.programs, agent.label());
        let Some((one, stands)) = programs.of(agent) else { return Answer::no(say!("program.not_offered", agent = name)) };
        if self.0.signing_in.is_going() {
            return Answer::no(say!("login.busy"));
        }
        match stands {
            // Its login may be there, and only the program itself takes that away.
            Stands::Comes { again: true, .. } => return Answer::no(say!("program.comes_again", agent = name)),
            Stands::Comes { again: false, .. } => {
                let brings = one.brings.lock().unwrap_or_else(PoisonError::into_inner).take();
                if let Some(brings) = brings {
                    brings.abort();
                    let _ = brings.await;
                }
            }
            Stands::Here if self.look(agent).await != Some(false) => {
                if let Err(why) = self.signs_out(agent).await {
                    return why;
                }
            }
            Stands::Here | Stands::Absent | Stands::Failed(_) => {}
        }
        programs.wants(agent, false);
        let cleared = clear(programs.folder(agent)).await;
        self.look(agent).await;
        one.stands.send_replace(Stands::Absent);
        self.changed();
        match cleared {
            Ok(()) => Answer::yes(),
            Err(error) => Answer::failed(format!("{name}'s program could not be removed: {error}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;
    use std::sync::Arc;

    use serde_json::{Value, json};
    use tempfile::TempDir;
    use tilee_net::{Lookup, Parts};
    use tilee_stand_ins::{Asked, Certificate, Reply, Web};

    use super::super::Starts;
    use super::*;
    use crate::repo::Repository;
    use crate::reports::Reports;
    use crate::triggers::Kinds;
    use crate::users::Users;

    const CLAUDE: &str = r#"#!/bin/sh
case "$*" in
  --version) echo '2.1.326 (Claude Code)' ;;
  'auth status --json') if [ -e in ]; then echo '{ "loggedIn": true, "authMethod": "claude.ai" }'; else echo '{ "loggedIn": false }'; fi ;;
  'auth logout') rm in ;;
esac
"#;

    /// A person's home, which outlives its container.
    struct Stand {
        home: TempDir,
        package: Package,
        certificate: Certificate,
        registry: Web,
    }

    /// The agents of one container.
    struct Container {
        folder: TempDir,
        agents: Agents,
        kinds: Kinds,
        _hub: Web,
    }

    impl Stand {
        /// `program`: what the vendor's package has. `answers`: what its registry does with it.
        async fn new<F: Future<Output = Reply> + Send + 'static>(program: &str, answers: impl Fn(Asked, Vec<u8>) -> F + Send + Sync + 'static) -> Self {
            let home = tempfile::tempdir().unwrap();
            let vendor = tempfile::tempdir().unwrap();
            let file = vendor.path().join("package/bin/claude");
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, program).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            // As npm packs it, the files alone and no folders.
            let packed = std::process::Command::new("tar").args(["czf", "-", "package/bin/claude"]).current_dir(vendor.path()).output().unwrap().stdout;
            let sum = aws_lc_rs::digest::digest(&SHA512, &packed);
            let package = Package {
                address: "https://registry.npmjs.org/claude/-/claude-1.tgz",
                packed: packed.len() as u64,
                unpacked: 5_000_001,
                sha512: BASE64_STANDARD.encode(sum).leak(),
                program: "bin/claude",
            };
            let certificate = Certificate::of(&["registry.npmjs.org"]);
            let registry = Web::start(Some(&certificate), move |asked| answers(asked, packed.clone())).await;
            Self { home, package, certificate, registry }
        }

        async fn starts(&self) -> Container {
            let folder = tempfile::tempdir().unwrap();
            let (programs, bin) = (folder.path().join("programs"), folder.path().join("bin"));
            std::fs::create_dir_all(programs.join("claude")).unwrap();
            std::fs::create_dir(&bin).unwrap();
            symlink(programs.join("claude/program"), bin.join("claude")).unwrap();
            let there = "93.184.216.34:443".parse().unwrap();
            let parts = Parts {
                lookup: Lookup::new(move |_, _| async move { Ok(vec![there]) }),
                stands: [(there, self.registry.address)].into(),
                authorities: vec![self.certificate.pem()],
                ..Parts::default()
            };
            let (home, log) = (self.home.path(), Log::new(Box::new(drop)));
            let packages = [(Agent::Claude, self.package), (Agent::Codex, self.package)].into();
            let programs = Programs::open(programs, home, packages, Net::new(parts).unwrap(), log.clone()).unwrap();
            let (hub_web, hub) = crate::hub::tests::hub(async |_| Reply::ok("{}")).await;
            let env = BTreeMap::from([("PATH".to_owned(), format!("{}:/usr/bin:/bin", bin.display()))]);
            let repository = Arc::new(Repository::new(Users::together(), home.join("repo"), home, log.clone()));
            let agents = Agents::open(Starts { users: Users::together(), env }, home.to_owned(), repository, programs, hub, Reports::new(log.clone()), log).unwrap();
            let mut kinds = Kinds::default();
            agents.answer(&mut kinds);
            agents.bring_again();
            for agent in Agent::ALL {
                agents.look(agent).await;
            }
            Container { folder, agents, kinds, _hub: hub_web }
        }
    }

    impl Container {
        async fn asks(&self, kind: &str, agent: &str) -> Value {
            json!(self.kinds.carry_out(serde_json::from_value(json!({ "id": "t", "type": kind, "agent": agent })).unwrap()).await)
        }

        fn claude(&self) -> Value {
            json!(self.agents.states().unwrap())["claude"].clone()
        }

        async fn until(&self, stands: &str) -> Value {
            loop {
                let claude = self.claude();
                if claude["program"]["stands"] == stands {
                    return claude;
                }
                sleep(Duration::from_millis(5)).await;
            }
        }

        fn has(&self) -> Vec<String> {
            let of_claude = std::fs::read_dir(self.folder.path().join("programs/claude")).unwrap();
            let mut names: Vec<_> = of_claude.map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
            names.sort();
            names
        }
    }

    #[tokio::test]
    async fn a_person_puts_a_program_there_and_a_new_container_has_it_again() {
        let stand = Stand::new(CLAUDE, async |_, packed| Reply::ok(packed)).await;
        let container = stand.starts().await;
        let absent = container.claude();
        assert_eq!((&absent["installed"], &absent["detailSaid"]["code"]), (&json!(false), &json!("agent.not_installed")));
        assert_eq!(absent["program"], json!({ "stands": "absent", "percent": null, "downloadMegabytes": 1, "diskMegabytes": 6 }));
        // The image leaves only one of them to the person.
        assert_eq!(json!(container.agents.states().unwrap())["codex"].get("program"), None);
        assert_eq!(container.asks("program-install", "codex").await["messageSaid"]["code"], "program.not_offered");

        assert_eq!(container.asks("program-install", "claude").await["ok"], true);
        let here = container.until("here").await;
        assert_eq!((&here["installed"], &here["version"], &here["signedIn"]), (&json!(true), &json!("2.1.326"), &json!(false)));
        assert_eq!(container.has(), ["package", "program"]);
        let program = container.folder.path().join("programs/claude/package/bin/claude");
        assert_eq!(std::fs::read_to_string(&program).unwrap(), CLAUDE);
        for path in [program.parent().unwrap(), &program] {
            assert_eq!(std::fs::metadata(path).unwrap().permissions().mode() & 0o777, 0o755, "{path:?}");
        }
        let asked = &stand.registry.asked()[0];
        assert_eq!((&asked.path[..], asked.header("user-agent")), ("/claude/-/claude-1.tgz", Some("tilee-workspace")));
        // It is there already.
        assert_eq!(container.asks("program-install", "claude").await["ok"], true);
        assert_eq!(stand.registry.asked().len(), 1);

        std::fs::write(stand.home.path().join("in"), "").unwrap();
        let container = stand.starts().await;
        let here = container.until("here").await;
        assert_eq!((&here["installed"], &here["signedIn"], &here["detail"]), (&json!(true), &json!(true), &json!("")));

        assert_eq!(container.asks("program-remove", "claude").await, json!({ "ok": true, "message": "" }));
        let absent = container.claude();
        assert_eq!((&absent["installed"], &absent["program"]["stands"]), (&json!(false), &json!("absent")));
        assert!(container.has().is_empty() && !stand.home.path().join("in").exists());
        assert_eq!(stand.starts().await.claude()["program"]["stands"], "absent");
        assert_eq!(stand.registry.asked().len(), 2);
    }

    #[tokio::test]
    async fn another_file_than_the_known_one_is_never_started() {
        let answers = async |_, mut packed: Vec<u8>| {
            let last = packed.len() - 1;
            packed[last] ^= 1;
            Reply::ok(packed)
        };
        let stand = Stand::new(CLAUDE, answers).await;
        let container = stand.starts().await;
        container.asks("program-install", "claude").await;
        let failed = container.until("failed").await;
        let why = "What registry.npmjs.org sent for Claude is not the program that this server knows, so it was not installed.";
        assert_eq!((&failed["installed"], &failed["detail"]), (&json!(false), &json!(why)));
        assert!(container.has().is_empty());

        let stand = Stand::new(CLAUDE, async |_, packed: Vec<u8>| Reply::ok([packed, vec![0]].concat())).await;
        let longer = stand.starts().await;
        longer.asks("program-install", "claude").await;
        assert_eq!(longer.until("failed").await["detail"], why);
    }

    #[tokio::test]
    async fn one_that_cannot_be_had_or_does_not_start_says_why() {
        let stand = Stand::new(CLAUDE, async |_, _| Reply::status(404)).await;
        let gone = stand.starts().await;
        gone.asks("program-install", "claude").await;
        let failed = gone.until("failed").await;
        assert_eq!(failed["detail"], "The program of Claude could not be fetched (registry.npmjs.org: 404 Not Found).");
        // The person may ask for it again.
        assert_eq!(gone.asks("program-install", "claude").await["ok"], true);
        gone.until("failed").await;

        let stand = Stand::new("#!/no/such/shell\n", async |_, packed| Reply::ok(packed)).await;
        let broken = stand.starts().await;
        broken.asks("program-install", "claude").await;
        assert_eq!(broken.until("failed").await["detailSaid"]["code"], "program.does_not_start");
        assert!(broken.has().is_empty());
    }

    #[tokio::test]
    async fn one_on_its_way_can_be_given_up_and_one_that_comes_again_is_waited_for() {
        let stand = Stand::new(CLAUDE, async |_, _| Reply::Silence).await;
        let container = stand.starts().await;
        container.asks("program-install", "claude").await;
        let comes = container.until("comes").await;
        assert_eq!((&comes["installed"], &comes["signedIn"], &comes["program"]["percent"], &comes["detail"]), (&json!(false), &json!(null), &json!(0), &json!("")));
        assert_eq!(container.agents.is_busy(), Some("an AI's program is being installed"));
        assert_eq!(container.asks("program-remove", "claude").await["ok"], true);
        assert_eq!((container.claude()["program"]["stands"].as_str(), container.agents.is_busy()), (Some("absent"), None));

        std::fs::write(stand.home.path().join(WANTED), r#"{ "version": 1, "programs": ["claude", "of-a-newer-version"] }"#).unwrap();
        let container = stand.starts().await;
        let comes = container.claude();
        assert_eq!((&comes["installed"], &comes["signedIn"], &comes["detailSaid"]["code"]), (&json!(true), &json!(null), &json!("program.comes_again")));
        assert_eq!(container.asks("program-remove", "claude").await["ok"], false);
        tokio::time::pause();
        let stop = super::super::Stop::new();
        let refused = container.agents.take(Agent::Claude, &stop).await.err().unwrap();
        assert!(["program.not_there_yet", "program.not_fetched"].contains(&refused.said.unwrap().code.as_str()));
    }

    #[test]
    fn the_versions_are_those_that_the_image_is_built_with() {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docker/workspace.Dockerfile");
        let image = std::fs::read_to_string(file).unwrap();
        let version = |name: &str| image.lines().find_map(|line| line.strip_prefix(&format!("ARG {name}="))).unwrap().split('-').next().unwrap().to_owned();
        for (agent, version) in [(Agent::Claude, version("CLAUDE_CODE_VERSION")), (Agent::Codex, version("CODEX_VERSION"))] {
            for (machine, short) in [("x86_64", "x64"), ("aarch64", "arm64")] {
                let Package { address, sha512, .. } = package(agent, machine).unwrap();
                assert!(address.contains(&format!("-{version}")) && address.contains(&format!("linux-{short}")), "{address} is not {agent} {version} for {machine}");
                assert_eq!(BASE64_STANDARD.decode(sha512).unwrap().len(), 64);
            }
        }
    }
}
