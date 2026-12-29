//! The programs of agents that the image leaves to each person, because Tilee may not pass them on, or because not everybody
//! wants them. Who does has them put in their own workspace at the page.
//!
//! A program comes from its vendor's own package, the very one that this version of Tilee was tried with, and is put there
//! as it is. For each the image has a folder that belongs to the runner, so that nobody else changes what is started from it, and a link
//! on the search path that leads into it. Until the program is there the link leads nowhere, and the agent is not installed.
//!
//! Two of them have most of themselves packed inside, and unpack it at their first start. Whoever could change that would
//! decide what the agent is. So each does it once as its own user, in a folder for that, and the runner takes over what has
//! come out if it is what came out when this version was tried.
//!
//! The folder is the container's and goes with it, as another image may want another version. That the person wants the
//! program stays in the runner's home. So it is fetched again in a new container, without anybody asking for it, and as long
//! as that takes the agent counts as installed.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Read as _, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use aws_lc_rs::digest::{Context, SHA512};
use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use serde::{Deserialize, Serialize};
use tilee_log::Log;
use tilee_net::header::USER_AGENT;
use tilee_net::{Ask, Bytes, Net, StatusCode, Url};
use tilee_rules::agents::Agent;
use tilee_rules::hash::{Hashing, sha256};
use tilee_rules::said::Sentence;
use tilee_rules::text::line;
use tokio::sync::{mpsc, watch};
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::{Instant, sleep, timeout};

use super::cli::of;
use super::looks::Detail;
use super::{Agents, Inner};
use crate::own_file::{OwnFile, VersionOne};
use crate::said::say;
use crate::triggers::Answer;
use crate::users::{Command, User};

/// Where the image has the folders, each with the name of its agent.
pub const FOLDER: &str = "/opt/board/programs";
/// Which programs the person wants, in the runner's home.
const WANTED: &str = ".board-runner/programs.json";
/// In the folder of a program: the link to what is started, to which the image's own leads. It is there once all is.
const PROGRAM: &str = "program";
/// The vendor's package, unpacked. All of its files are in a folder of this name.
const PACKAGE: &str = "package";
/// The package as it came, while it is fetched and unpacked.
const PACKED: &str = "packed";
/// What the program had packed inside, for one that has. A link of the image leads there from where the program looks for it.
const REST: &str = "rest";
/// Where the program unpacks that: the one folder here that is the agent's own user's.
const SCRATCH: &str = "scratch";
/// A program may take so long to come, on a line that lets a video through.
const WHOLE: Duration = Duration::from_secs(60 * 60);
/// A line on which nothing came for so long is given up.
const STALLED: Duration = Duration::from_secs(60);
/// The hub hears no more often than that how far one is.
const TOLD: Duration = Duration::from_secs(1);
/// After a failure, one that was there before is fetched again within the first of these, and at last within the second.
const AGAIN: (Duration, Duration) = (Duration::from_secs(15), Duration::from_secs(15 * 60));
/// A program unpacks itself within a few seconds, and on a slow machine in so many.
const UNPACKS: Duration = Duration::from_secs(3 * 60);
/// Where nobody listens: a program that unpacks itself has nobody to ask for anything.
const NOBODY: &str = "http://127.0.0.1:9";
/// A run waits for so long for a program that comes again. The hub gives a run up of which it hears nothing for 5 minutes.
const WAITS: Duration = Duration::from_secs(4 * 60);
/// Why one could not be fetched or unpacked: so much of it is for the person.
const WHY: usize = 160;

/// A vendor's package for one kind of machine, as the vendor has it for everybody. Another file at that address is not taken.
#[derive(Clone, Copy, Debug)]
pub struct Package {
    address: &'static str,
    form: Form,
    /// In bytes, as it comes and with all that is unpacked.
    packed: u64,
    unpacked: u64,
    /// In Base64, as npm's registry writes it.
    sha512: &'static str,
    /// What is started, in the package.
    program: &'static str,
    rest: Option<Rest>,
}

#[derive(Clone, Copy, Debug)]
enum Form {
    /// An archive of npm's, in which all is in a folder.
    Npm,
    /// An archive of the program alone.
    Archive,
    /// The program itself.
    Program,
}

/// What a program has packed inside.
#[derive(Clone, Copy, Debug)]
struct Rest {
    /// The variable that names the folder for it.
    named_by: &'static str,
    /// With these it unpacks itself and ends, as nobody is signed in there.
    args: &'static [&'static str],
    /// The checksum of all that comes out ([`take`]).
    sha256: &'static str,
}

/// The packages for this machine, each of the version that `docker/workspace.Dockerfile` builds in where it builds one in. A
/// new version is new here too.
pub fn packages() -> BTreeMap<Agent, Package> {
    Agent::ALL.into_iter().filter_map(|agent| Some((agent, package(agent, std::env::consts::ARCH)?))).collect()
}

fn package(agent: Agent, machine: &str) -> Option<Package> {
    let is_arm = match machine {
        "x86_64" => false,
        "aarch64" => true,
        _ => return None,
    };
    let of = |x86, arm| if is_arm { arm } else { x86 };
    Some(match agent {
        Agent::Claude => Package {
            address: of(
                "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.326.tgz",
                "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.326.tgz",
            ),
            form: Form::Npm,
            packed: if is_arm { 172_607_583 } else { 171_802_778 },
            unpacked: if is_arm { 370_272_266 } else { 371_430_490 },
            sha512: of(
                "RvNuaeMGfPGUyUGttVvhHgVUZ3B2L+Pgf336ImZLsPP2UQHYblewi47CPFLObqz+K6D++PLP1eAsDBLYko3w+g==",
                "lZCCWXarB/1IeHkotI937eEdN4BCbVdWDdmejtlkbUO9M29rHjITtXW9BWCDFlxvo0GXsFogN0SFIJWgMelKLw==",
            ),
            program: "claude",
            rest: None,
        },
        Agent::Codex => Package {
            address: of("https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-x64.tgz", "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-arm64.tgz"),
            form: Form::Npm,
            packed: if is_arm { 178_904_250 } else { 174_429_086 },
            unpacked: if is_arm { 446_234_372 } else { 449_349_826 },
            sha512: of(
                "YJq6Wz3PFXV5LZ0OQc3/o+gpM3pLmQ/8n8uM2zF/m0O/8zED+uSPT8Ln1KGRrqR8Q6eon9YdWlhueAunVTZ+eg==",
                "qLH5VdeTkPlknWgKkU11IlGMyyxKXp9vcj65libT3Zp4P3Kt7gEbK4YDXlDBqWtA09+fGnIUpWERs6BaNo86DA==",
            ),
            program: of("vendor/x86_64-unknown-linux-musl/bin/codex", "vendor/aarch64-unknown-linux-musl/bin/codex"),
            rest: None,
        },
        // The same program as in the package of its release, which the image is built with.
        Agent::Copilot => Package {
            address: of(
                "https://registry.npmjs.org/@github/copilot-linux-x64/-/copilot-linux-x64-1.0.116.tgz",
                "https://registry.npmjs.org/@github/copilot-linux-arm64/-/copilot-linux-arm64-1.0.116.tgz",
            ),
            form: Form::Npm,
            packed: if is_arm { 159_755_292 } else { 165_204_075 },
            unpacked: if is_arm { 527_644_501 } else { 570_117_646 },
            sha512: of(
                "h5dg8l+18ntoh/D67b2S44GzaSt6hzhUd0mTire05hTmXBqS8QtsjMewgBL01BTdSHXiGzNhUkST9KsR9wMDEg==",
                "Ngi0nEvNu5p8bJknNyDZN5lt7ECbKmjiRaCx+K0mTnZWkPiv6hVwH0cz9ar9jiyjAqSNQXvs8cs1u/PS2qUZ4w==",
            ),
            program: "copilot",
            rest: Some(Rest {
                named_by: "COPILOT_PKG_CACHE_HOME",
                args: &["--version"],
                sha256: of("d9324a3382122b428ecc9fb99cad4665229f41a802fcc2957bb55f34b5cb4a06", "fc493870d5c4180925800e42a72d6ab8796613a3a1c23f9bf19a031f9e271be4"),
            }),
        },
        Agent::Grok => Package {
            address: of(
                "https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/agent-host-2.0.15-linux-x86_64",
                "https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/agent-host-2.0.15-linux-aarch64",
            ),
            form: Form::Program,
            packed: if is_arm { 291_950_256 } else { 324_975_224 },
            unpacked: if is_arm { 670_611_209 } else { 722_199_478 },
            sha512: of(
                "cP/122RT0FiUampV5wth4rOgI8KNuy5HjkJsD/9PtpAhsPWODDtf5yyRk58i11KS9LjM42aXvqa/oZ6TblKzmQ==",
                "kWgmMhx1wTF2YWEr11tdJwqHnYEw8CT3wi+DQk6itHUz9OWhom282EfDFXp/97CyyF3HelBnyITaMFbSL1+RMA==",
            ),
            program: "grok",
            rest: Some(Rest {
                named_by: "GROK_AGENT_HOST_RUNTIME_DIR",
                args: &["-p", "Hello", "--no-auto-update"],
                sha256: of("83486c8d432cd8cd094a7be1182a75561ac8968cfe90069951c69ef651fea143", "37ca6919253cfa5774bb77ba598a89c1d423a7550459f3d8ec9a419939c3e878"),
            }),
        },
        Agent::Antigravity => Package {
            address: of(
                "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.17-4823843970351104/linux-x64/cli_linux_x64.tar.gz",
                "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.17-4823843970351104/linux-arm/cli_linux_arm64.tar.gz",
            ),
            form: Form::Archive,
            packed: if is_arm { 93_662_528 } else { 102_886_235 },
            unpacked: if is_arm { 260_657_840 } else { 278_438_600 },
            sha512: of(
                "calnqhbgq12HGWvNZ3ITC9q1Wy/XaM0k0hsdpAH/n2AoC5dsrT3BSi1kYjOw6vjK+HxJDu1zBE1UVQy7PY1n0g==",
                "5PCG0HMLMlz9Q46pA5bueOsjoxEO9/eSgkyIF7jQQyRit7X5Gz2TP8GTKm9Lpz3lBeLpb0REjJ+yQnKS6tcW9w==",
            ),
            program: "antigravity",
            rest: None,
        },
        // The image has the program of these, as its licence lets anybody pass it on.
        Agent::Opencode | Agent::Server => return None,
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
    /// Held while something of it is copied into its folder, which goes on to its end also where nobody waits for it.
    copying: Arc<tokio::sync::Mutex<()>>,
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
            (agent, One { package, stands: watch::Sender::new(stands), brings: Mutex::default(), copying: Arc::default() })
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

    /// Fetches one from its vendor and unpacks it. `told` hears how far it is.
    async fn fetch(&self, agent: Agent, package: &Package, told: impl Fn(u8)) -> Result<(), Sentence> {
        let folder = self.folder(agent);
        clear(folder.clone()).await.map_err(|error| not_put(agent, &error))?;
        self.download(agent, package, &folder.join(PACKED), told).await?;
        put(&folder, package).await.map_err(|why| not_put(agent, &why))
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

fn not_put(agent: Agent, why: &dyn std::fmt::Display) -> Sentence {
    say!("program.not_put_there", agent = agent.label(), error = line(&why.to_string(), WHY))
}

/// Leaves nothing in the folder of a program, and first of all no program.
async fn clear(folder: PathBuf) -> io::Result<()> {
    let clear = move || {
        let none = |error: io::Error| if error.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(error) };
        std::fs::remove_file(folder.join(PROGRAM)).or_else(none)?;
        std::fs::remove_file(folder.join(PACKED)).or_else(none)?;
        std::fs::remove_dir_all(folder.join(PACKAGE)).or_else(none)?;
        std::fs::remove_dir_all(folder.join(REST)).or_else(none)
    };
    spawn_blocking(clear).await.map_err(io::Error::other)?
}

/// Unpacks the package that has come.
async fn put(folder: &Path, package: &Package) -> Result<(), String> {
    let words = |error: io::Error| error.to_string();
    let (packed, to) = (folder.join(PACKED), folder.join(PACKAGE));
    // Everybody may read and start what is in it, and nobody but the runner changes it.
    let everybodys = std::fs::Permissions::from_mode(0o755);
    std::fs::create_dir(&to).and_then(|()| std::fs::set_permissions(&to, everybodys.clone())).map_err(words)?;
    let program = to.join(package.program);
    if let Form::Program = package.form {
        std::fs::rename(&packed, &program).and_then(|()| std::fs::set_permissions(&program, everybodys)).map_err(words)?;
    } else {
        const UNPACK: &str = "umask 022 && exec tar --extract --gzip --no-same-owner --strip-components=\"$3\" --file=\"$1\" --directory=\"$2\"";
        let mut unpack = tokio::process::Command::new("/bin/sh");
        unpack.args(["-c", UNPACK, "sh"]).arg(&packed).arg(&to).arg(if let Form::Npm = package.form { "1" } else { "0" });
        unpack.env_clear().env("PATH", "/usr/bin:/bin").env("LANG", "C.UTF-8").stdin(Stdio::null()).kill_on_drop(true);
        let unpacked = unpack.output().await.map_err(words)?;
        if !unpacked.status.success() {
            return Err(String::from_utf8_lossy(&unpacked.stderr).trim().to_owned());
        }
        std::fs::remove_file(&packed).map_err(words)?;
    }
    if program.is_file() { Ok(()) } else { Err(format!("there is no {} in its package", package.program)) }
}

/// Copies what a program has unpacked, no more than `most` bytes of it, and answers the checksum of all that. It is the one of
/// `docker/copilot/build-check.mjs`: of a line for each entry with its path, its kind, its rights once nobody can change it,
/// and the checksum of what is in a file.
///
/// Whatever runs as the agent's user can have put something else there, so nothing of it is good before its checksum is, and
/// a link is taken for one and never followed.
fn take(from: &Path, to: &Path, most: u64) -> io::Result<String> {
    let mut taken = Taken { lines: Vec::new(), left: most };
    taken.folder(from, to, "")?;
    Ok(sha256(taken.lines.join("\n")))
}

struct Taken {
    lines: Vec<String>,
    left: u64,
}

impl Taken {
    fn folder(&mut self, from: &Path, to: &Path, path: &str) -> io::Result<()> {
        let mut entries = std::fs::read_dir(from)?.collect::<io::Result<Vec<_>>>()?;
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            // What a program that runs leaves beside, which is another one each time.
            let passes = [".host-", ".lock-", "inuse."].iter().any(|start| name.starts_with(start)) || ["node-compile-cache", ".session-operation-locks"].contains(&&*name);
            if passes {
                continue;
            }
            let (theirs, ours, about) = (entry.path(), to.join(&name), entry.metadata()?);
            let path = format!("{path}{name}");
            if about.is_dir() {
                self.lines.push(format!("{path}\0dir\x00555\0"));
                std::fs::create_dir(&ours)?;
                std::fs::set_permissions(&ours, std::fs::Permissions::from_mode(0o755))?;
                self.folder(&theirs, &ours, &format!("{path}/"))?;
            } else if about.is_file() {
                let is_program = about.permissions().mode() & 0o111 != 0;
                let sum = self.file(&theirs, &ours, if is_program { 0o755 } else { 0o644 })?;
                // Grok Build's mark that all is there. It has the time of each file, by which it knows them again.
                if name != ".unpacked" {
                    self.lines.push(format!("{path}\0file\0{}\0{sum}", if is_program { "555" } else { "444" }));
                }
            } else {
                return Err(io::Error::other(format!("{path} is neither a file nor a folder")));
            }
        }
        Ok(())
    }

    fn file(&mut self, from: &Path, to: &Path, rights: u32) -> io::Result<String> {
        let flags = rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK;
        let mut from = std::fs::File::options().read(true).custom_flags(flags.bits() as i32).open(from)?;
        let mut to = std::fs::File::create_new(to)?;
        let (mut sum, mut piece) = (Hashing::default(), vec![0; 1 << 20]);
        loop {
            let length = from.read(&mut piece)?;
            if length == 0 {
                break;
            }
            self.left = self.left.checked_sub(length as u64).ok_or_else(|| io::Error::other("it is more than it should be"))?;
            sum.add(&piece[..length]);
            to.write_all(&piece[..length])?;
        }
        to.set_permissions(std::fs::Permissions::from_mode(rights))?;
        to.set_modified(from.metadata()?.modified()?)?;
        Ok(sum.done().to_string())
    }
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
            let why = match self.puts(agent, one, told).await {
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

    /// Fetches one, has it unpack itself, and lets the link lead to it.
    async fn puts(&self, agent: Agent, one: &One, told: impl Fn(u8)) -> Result<(), Sentence> {
        let (programs, package) = (&self.0.programs, &one.package);
        programs.fetch(agent, package, told).await?;
        if let Some(rest) = &package.rest {
            self.unpacks(agent, one, rest).await.map_err(|why| not_put(agent, &why))?;
        }
        symlink(Path::new(PACKAGE).join(package.program), programs.folder(agent).join(PROGRAM)).map_err(|error| not_put(agent, &error))?;
        self.look(agent).await;
        self.is_installed(agent).then_some(()).ok_or_else(|| say!("program.does_not_start", agent = agent.label()))
    }

    /// Has a program unpack what it has packed inside, and takes that over.
    async fn unpacks(&self, agent: Agent, One { package, copying, .. }: &One, rest: &Rest) -> Result<(), String> {
        let (users, user, folder) = (&self.0.users, User::Agent(agent), self.0.programs.folder(agent));
        let scratch = folder.join(SCRATCH);
        let [home, unpacked] = ["home", "unpacked"].map(|name| scratch.join(name));
        let text = |path: &Path| path.to_string_lossy().into_owned();
        let empties = || {
            let args = [&text(&scratch), "-mindepth", "1", "-delete"].map(str::to_owned).into();
            users.run(user, Command { program: "/usr/bin/find".to_owned(), args, env: BTreeMap::new(), folder: "/".into() }, Vec::new())
        };
        empties().await.map_err(|refusal| refusal.to_string())?;

        let mut start = self.command(of(agent), &text(&folder.join(PACKAGE).join(package.program)), rest.args);
        // Nothing of the person's is there, and as both ask through a proxy where one is set, they reach nobody.
        let proxies = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"].map(|name| (name.to_owned(), NOBODY.to_owned()));
        start.env.extend(proxies);
        start.env.extend([("HOME".to_owned(), text(&home)), (rest.named_by.to_owned(), text(&unpacked))]);
        start.folder.clone_from(&scratch);
        // Grok Build says that nobody is signed in and ends so. Whether all is there, its checksum says.
        let said = timeout(UNPACKS, users.run(user, start, Vec::new())).await.map_err(|_| "it did not unpack itself in time")?.map_err(|refusal| refusal.to_string())?;

        let (to, most) = (folder.join(REST), package.unpacked);
        let copying = Arc::clone(copying).lock_owned().await;
        let taken = spawn_blocking(move || {
            let _copying = copying;
            // Nobody else sees any of it before it is known to be the right one.
            std::fs::DirBuilder::new().mode(0o700).create(&to)?;
            let sum = take(&unpacked, &to, most)?;
            io::Result::Ok((to, sum))
        });
        let taken = taken.await.map_err(io::Error::other).flatten();
        let _ = empties().await;
        match taken {
            Ok((rest_of_it, sum)) if sum == rest.sha256 => std::fs::set_permissions(rest_of_it, std::fs::Permissions::from_mode(0o755)).map_err(|error| error.to_string()),
            Ok((_, sum)) => {
                self.0.log.warn("program.another-rest", &[("agent", &agent), ("sha256", &sum)]);
                Err("what it unpacked is not what this server knows".to_owned())
            }
            Err(error) => Err(format!("{error}; its exit code was {}", said.exit)),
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
                    let _ = one.copying.lock().await;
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

    /// It has most of itself inside, unpacks that where it is told to, and ends as one to which nobody is signed in.
    const COPILOT: &str = r#"#!/bin/sh
rest="$COPILOT_PKG_CACHE_HOME"
if [ "$HOME" != "${HOME%/scratch/home}" ]; then
  mkdir -p "$HOME" "$rest/pkg/node-compile-cache" && echo 'the code' > "$rest/pkg/app.js" && echo x > "$rest/pkg/node-compile-cache/x" && touch "$rest/.lock-1"
  printf '#!/bin/sh\n' > "$rest/pkg/tool" && chmod 755 "$rest/pkg/tool"
  exit 1
fi
[ "$(cat "$rest/pkg/app.js")" = 'the code' ] && echo 'GitHub Copilot CLI 1.0.116.'
"#;

    /// A person's home, which outlives its container.
    struct Stand {
        agent: Agent,
        home: TempDir,
        package: Package,
        certificate: Certificate,
        registry: Web,
    }

    /// The agents of one container.
    struct Container {
        agent: Agent,
        folder: TempDir,
        agents: Agents,
        kinds: Kinds,
        _hub: Web,
    }

    impl Stand {
        /// `program`: what the vendor's package of Claude Code has. `answers`: what its registry does with it.
        async fn new<F: Future<Output = Reply> + Send + 'static>(program: &str, answers: impl Fn(Asked, Vec<u8>) -> F + Send + Sync + 'static) -> Self {
            let vendor = tempfile::tempdir().unwrap();
            let file = vendor.path().join("package/bin/claude");
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, program).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            // As npm packs it, the files alone and no folders.
            let packed = std::process::Command::new("tar").args(["czf", "-", "package/bin/claude"]).current_dir(vendor.path()).output().unwrap().stdout;
            let package = Package {
                address: "https://registry.npmjs.org/claude/-/claude-1.tgz",
                form: Form::Npm,
                packed: 0,
                unpacked: 5_000_001,
                sha512: "",
                program: "bin/claude",
                rest: None,
            };
            Self::of(Agent::Claude, package, packed, answers).await
        }

        async fn of<F: Future<Output = Reply> + Send + 'static>(
            agent: Agent,
            package: Package,
            packed: Vec<u8>,
            answers: impl Fn(Asked, Vec<u8>) -> F + Send + Sync + 'static,
        ) -> Self {
            let sum = aws_lc_rs::digest::digest(&SHA512, &packed);
            let package = Package { packed: packed.len() as u64, sha512: BASE64_STANDARD.encode(sum).leak(), ..package };
            let certificate = Certificate::of(&["registry.npmjs.org"]);
            let registry = Web::start(Some(&certificate), move |asked| answers(asked, packed.clone())).await;
            Self { agent, home: tempfile::tempdir().unwrap(), package, certificate, registry }
        }

        async fn starts(&self) -> Container {
            let folder = tempfile::tempdir().unwrap();
            let (programs, bin) = (folder.path().join("programs"), folder.path().join("bin"));
            let own = programs.join(self.agent.as_str());
            std::fs::create_dir_all(own.join(SCRATCH)).unwrap();
            std::fs::create_dir(&bin).unwrap();
            symlink(own.join(PROGRAM), bin.join(self.agent.as_str())).unwrap();
            let there = "93.184.216.34:443".parse().unwrap();
            let parts = Parts {
                lookup: Lookup::new(move |_, _| async move { Ok(vec![there]) }),
                stands: [(there, self.registry.address)].into(),
                authorities: vec![self.certificate.pem()],
                ..Parts::default()
            };
            let (home, log) = (self.home.path(), Log::new(Box::new(drop)));
            let packages = [(self.agent, self.package), (Agent::Codex, self.package)].into();
            let programs = Programs::open(programs, home, packages, Net::new(parts).unwrap(), log.clone()).unwrap();
            let (hub_web, hub) = crate::hub::tests::hub(async |_| Reply::ok("{}")).await;
            // As the image has it.
            let rest = ("COPILOT_PKG_CACHE_HOME".to_owned(), own.join(REST).display().to_string());
            let env = BTreeMap::from([("PATH".to_owned(), format!("{}:/usr/bin:/bin", bin.display())), rest]);
            let repository = Arc::new(Repository::new(Users::together(), home.join("repo"), home, log.clone()));
            let agents = Agents::open(Starts { users: Users::together(), env }, home.to_owned(), repository, programs, hub, Reports::new(log.clone()), log).unwrap();
            let mut kinds = Kinds::default();
            agents.answer(&mut kinds);
            agents.bring_again();
            for agent in Agent::ALL {
                agents.look(agent).await;
            }
            Container { agent: self.agent, folder, agents, kinds, _hub: hub_web }
        }
    }

    impl Container {
        async fn asks(&self, kind: &str, agent: &str) -> Value {
            json!(self.kinds.carry_out(serde_json::from_value(json!({ "id": "t", "type": kind, "agent": agent })).unwrap()).await)
        }

        fn state(&self) -> Value {
            json!(self.agents.states().unwrap())[self.agent.as_str()].clone()
        }

        async fn until(&self, stands: &str) -> Value {
            loop {
                let state = self.state();
                if state["program"]["stands"] == stands {
                    return state;
                }
                sleep(Duration::from_millis(5)).await;
            }
        }

        fn has(&self) -> Vec<String> {
            let folder = self.folder.path().join("programs").join(self.agent.as_str());
            assert_eq!(std::fs::read_dir(folder.join(SCRATCH)).unwrap().count(), 0);
            let mut names: Vec<_> = std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
            names.retain(|name| name != SCRATCH);
            names.sort();
            names
        }
    }

    #[tokio::test]
    async fn a_person_puts_a_program_there_and_a_new_container_has_it_again() {
        let stand = Stand::new(CLAUDE, async |_, packed| Reply::ok(packed)).await;
        let container = stand.starts().await;
        let absent = container.state();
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
        let absent = container.state();
        assert_eq!((&absent["installed"], &absent["program"]["stands"]), (&json!(false), &json!("absent")));
        assert!(container.has().is_empty() && !stand.home.path().join("in").exists());
        assert_eq!(stand.starts().await.state()["program"]["stands"], "absent");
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
        assert_eq!((container.state()["program"]["stands"].as_str(), container.agents.is_busy()), (Some("absent"), None));

        std::fs::write(stand.home.path().join(WANTED), r#"{ "version": 1, "programs": ["claude", "of-a-newer-version"] }"#).unwrap();
        let container = stand.starts().await;
        let comes = container.state();
        assert_eq!((&comes["installed"], &comes["signedIn"], &comes["detailSaid"]["code"]), (&json!(true), &json!(null), &json!("program.comes_again")));
        assert_eq!(container.asks("program-remove", "claude").await["ok"], false);
        tokio::time::pause();
        let stop = super::super::Stop::new();
        let refused = container.agents.take(Agent::Claude, &stop).await.err().unwrap();
        assert!(["program.not_there_yet", "program.not_fetched"].contains(&refused.said.unwrap().code.as_str()));
    }

    #[tokio::test]
    async fn one_that_has_most_of_itself_inside_is_whole_only_with_the_known_rest() {
        let program = "#!/bin/sh\n";
        let lines = ["pkg\0dir\x00555\0".to_owned(), format!("pkg/app.js\0file\x00444\0{}", sha256("the code\n")), format!("pkg/tool\0file\x00555\0{}", sha256(program))];
        let stand = async |known: String, most| {
            let rest = Rest { named_by: "COPILOT_PKG_CACHE_HOME", args: &["--version"], sha256: known.leak() };
            let address = "https://registry.npmjs.org/copilot";
            let package = Package { address, form: Form::Program, packed: 0, unpacked: most, sha512: "", program: "copilot", rest: Some(rest) };
            Stand::of(Agent::Copilot, package, COPILOT.into(), async |_, packed| Reply::ok(packed)).await
        };

        let known = stand(sha256(lines.join("\n")), 1000).await;
        let container = known.starts().await;
        container.asks("program-install", "copilot").await;
        let here = container.until("here").await;
        assert_eq!((&here["installed"], &here["version"]), (&json!(true), &json!("1.0.116")));
        assert_eq!(container.has(), ["package", "program", "rest"]);
        let rest = container.folder.path().join("programs/copilot/rest");
        let rights = |path: &str| std::fs::metadata(rest.join(path)).unwrap().permissions().mode() & 0o777;
        assert_eq!([rights(""), rights("pkg"), rights("pkg/app.js"), rights("pkg/tool")], [0o755, 0o755, 0o644, 0o755]);
        assert_eq!([".lock-1", "pkg/node-compile-cache"].map(|left| rest.join(left).exists()), [false; 2]);

        for (known, most, why) in
            [("0".repeat(64), 1000, "what it unpacked is not what this server knows"), (sha256(lines.join("\n")), 10, "it is more than it should be; its exit code was 1")]
        {
            let other = stand(known, most).await;
            let container = other.starts().await;
            container.asks("program-install", "copilot").await;
            let failed = container.until("failed").await;
            assert_eq!(failed["detail"], format!("The program of GitHub Copilot was fetched and could not be installed ({why})."));
            assert!(container.has().is_empty());
        }
    }

    #[test]
    fn a_link_among_what_is_taken_over_is_never_followed() {
        let folder = tempfile::tempdir().unwrap();
        let [from, to] = ["from", "to"].map(|name| folder.path().join(name));
        std::fs::create_dir(&from).unwrap();
        std::fs::create_dir(&to).unwrap();
        symlink("/etc/passwd", from.join("app.js")).unwrap();
        assert_eq!(take(&from, &to, 1 << 20).unwrap_err().to_string(), "app.js is neither a file nor a folder");
        assert_eq!(std::fs::read_dir(&to).unwrap().count(), 0);
    }

    #[test]
    fn the_programs_are_those_that_the_image_is_built_with() {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docker/workspace.Dockerfile");
        let image = std::fs::read_to_string(file).unwrap();
        let of = |name: &str| image.lines().find_map(|line| line.strip_prefix(&format!("ARG {name}="))).unwrap().to_owned();
        let short = |version: String| version.split('-').next().unwrap().to_owned();
        for (agent, version, machines) in [
            (Agent::Claude, short(of("CLAUDE_CODE_VERSION")), ["linux-x64", "linux-arm64"]),
            (Agent::Codex, of("CODEX_VERSION"), ["linux-x64", "linux-arm64"]),
            (Agent::Copilot, of("COPILOT_VERSION"), ["linux-x64", "linux-arm64"]),
            (Agent::Grok, of("GROK_VERSION"), ["linux-x86_64", "linux-aarch64"]),
            (Agent::Antigravity, of("ANTIGRAVITY_RELEASE"), ["linux_x64", "linux_arm64"]),
        ] {
            for (machine, called) in ["x86_64", "aarch64"].into_iter().zip(machines) {
                let Package { address, sha512, .. } = package(agent, machine).unwrap();
                assert!(address.contains(&version) && address.contains(called), "{address} is not {agent} {version} for {machine}");
                assert_eq!(BASE64_STANDARD.decode(sha512).unwrap().len(), 64);
            }
        }
        for (machine, name) in [("x86_64", "AMD64"), ("aarch64", "ARM64")] {
            let sum = BASE64_STANDARD.decode(package(Agent::Antigravity, machine).unwrap().sha512).unwrap();
            assert_eq!(sum.iter().map(|byte| format!("{byte:02x}")).collect::<String>(), of(&format!("ANTIGRAVITY_SHA512_{name}")));
            assert_eq!(package(Agent::Copilot, machine).unwrap().rest.unwrap().sha256, of(&format!("COPILOT_TREE_SHA256_{name}")));
        }
    }
}
