//! The program that has the model on this computer: llama.cpp's server, at a release with its checksum. Only this computer
//! reaches it, and only with a key that is made anew for each start.

use std::io;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use aws_lc_rs::rand;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use tilee_net::{Answer, Ask, Failure, Net, StatusCode, Url, header};
use tilee_setup::of_windows;
use tokio::fs;
use tokio::net::TcpListener;
use tokio::process::{Child, Command};
use tokio::time::{sleep, timeout};

use crate::fetch::{NotFetched, Source, fetch};

/// Of llama.cpp. `docs/running-a-server.md`, "Raising a version", says how it is raised, together with that of the compose files.
pub const RELEASE: &str = "b13741";

/// What was built of it for this kind of computer: with Vulkan, which the drivers of every maker's cards have, and on a
/// Mac with Metal.
const ARCHIVE: Option<Source<'static>> = if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
    Some(Source {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b13741/llama-b13741-bin-win-vulkan-x64.zip",
        size: 31_199_912,
        sha256: "8e1d647036d8b755c55bcba6d0fd826a0cfed07acfe918573f5dd42f0866b615",
    })
} else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
    Some(Source {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b13741/llama-b13741-bin-macos-arm64.tar.gz",
        size: 17_927_335,
        sha256: "b8925d2e3b7141f6ae73d07787c4e0cc6ec5634bad25f077845159291c2e32c1",
    })
} else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
    Some(Source {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b13741/llama-b13741-bin-ubuntu-vulkan-x64.tar.gz",
        size: 29_542_080,
        sha256: "329922722501b6cbb219a92077085ffb51e6bf315ae893700eece3811adaf391",
    })
} else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
    Some(Source {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b13741/llama-b13741-bin-ubuntu-vulkan-arm64.tar.gz",
        size: 24_972_138,
        sha256: "a1c41b3a324d28ec5480566153e48f8438f13fcf1ab8131b117a2823269c7c5e",
    })
} else {
    None
};

/// After so long without a question it gives the graphics card back, for a game for example. The next question has it load
/// the model again, which takes some seconds.
const IDLE: Duration = Duration::from_secs(15 * 60);
/// How long it may take to load a model, from a slow disk too.
const LOADS: Duration = Duration::from_secs(10 * 60);
/// No answer takes longer, as no run of an agent does.
const ANSWERS: Duration = Duration::from_secs(20 * 60);

/// How many short questions it answers at the same time as a long one. They share the room that one conversation has, so this
/// takes hardly more of the card's memory; what does not fit beside the long one waits until it is done.
pub const BESIDE: u8 = 1;

/// Where a model can be: a graphics card, or the part of a Mac's memory that its own may use.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    /// By which the engine knows it, such as `Vulkan0`.
    pub id: String,
    pub name: String,
    /// In MiB.
    pub all: u64,
    pub free: u64,
}

/// llama.cpp's server, unpacked.
#[derive(Clone, Debug)]
pub struct Engine {
    program: PathBuf,
}

/// How it is started.
#[derive(Clone, Copy, Debug)]
pub struct Start<'a> {
    pub file: &'a Path,
    pub context: u32,
    /// Nothing for the processor alone.
    pub card: Option<&'a Card>,
    /// What it says goes there. It says nothing of what is asked or answered.
    pub log: &'a Path,
}

/// Ends an engine that was left behind, as this program was ended too hard to do so itself. It would have the graphics card
/// until it is idle for long enough, and no room would be left for the next one. For whoever has the folder alone.
pub async fn ends_left_over(log: &Path) -> Result<()> {
    let of = log.with_extension("pid");
    let Some(pid) = fs::read_to_string(&of).await.ok().and_then(|text| text.trim().parse::<u32>().ok()).map(|pid| pid.to_string()) else { return Ok(()) };
    let says = |program: PathBuf, arguments: &[&str]| Command::new(program).args(arguments).stdin(Stdio::null()).output();
    // The number may be another program's by now.
    let is_its_own = if cfg!(windows) {
        let filter = format!("PID eq {pid}");
        let there = says(of_windows("tasklist.exe"), &["/FI", &filter, "/FO", "CSV", "/NH"]).await?.stdout;
        String::from_utf8_lossy(&there).contains("\"llama-server.exe\"")
    } else {
        String::from_utf8_lossy(&says("ps".into(), &["-o", "comm=", "-p", &pid]).await?.stdout).trim().ends_with("llama-server")
    };
    if is_its_own {
        if cfg!(windows) { says(of_windows("taskkill.exe"), &["/F", "/PID", &pid]) } else { says("kill".into(), &["-9", &pid]) }.await?;
        // The system takes a moment to give the card's memory back.
        sleep(Duration::from_secs(1)).await;
    }
    Ok(fs::remove_file(of).await?)
}

/// It runs, and ends with this.
pub struct Running {
    child: Child,
    net: Net,
    at: Url,
    key: String,
}

/// How quick it is, in tokens a second.
#[derive(Clone, Copy, Debug)]
pub struct Speed {
    pub reads: f64,
    pub writes: f64,
}

impl Card {
    /// It shares the computer's memory, of which it calls much its own, and is many times slower than a real one.
    pub fn is_part_of_processor(&self) -> bool {
        let name = self.name.to_lowercase();
        // Intel's are named after what they are, but for the cards of the Arc line, and AMD's have no model of their own, or
        // one that ends with an M. Those of its largest processors end with an S, and are as good as a card.
        let of_intel = name.contains("intel") && !name.contains("arc");
        let of_amd = name.contains("radeon") && !["rx ", "pro ", "vii", "instinct", "8050s", "8060s"].iter().any(|card| name.contains(card));
        of_intel || of_amd || name.contains("llvmpipe")
    }
}

impl Engine {
    /// Whether the one of this version is in this folder, so that nothing has to be fetched.
    pub fn is_in(folder: &Path) -> bool {
        folder.join(RELEASE).exists()
    }

    /// Fetches it, unless it is there already, with so many `tries` in a row (`fetch`). `comes` hears how many bytes are there,
    /// and of how many.
    pub async fn get(net: &Net, folder: &Path, tries: u32, mut comes: impl FnMut(u64, u64)) -> Result<Self> {
        let Some(source) = ARCHIVE else { bail!("there is no build of llama.cpp for this kind of computer that Tilee knows") };
        let to = folder.join(RELEASE);
        if !fs::try_exists(&to).await? {
            let archive = folder.join(source.url.rsplit('/').next().unwrap_or_default());
            comes(0, source.size);
            fetch(net, &source, &archive, tries, |bytes| comes(bytes, source.size)).await.map_err(|why| why.of("llama.cpp, the program that runs the model"))?;
            // It is there whole or not at all.
            let new = folder.join("new");
            _ = fs::remove_dir_all(&new).await;
            fs::create_dir_all(&new).await?;
            unpack(&archive, &new).await?;
            fs::rename(&new, &to).await?;
            fs::remove_file(&archive).await?;
        }
        Self::in_folder(&to)
    }

    /// The one in this folder, or in one within that.
    pub fn in_folder(folder: &Path) -> Result<Self> {
        let name = format!("llama-server{}", std::env::consts::EXE_SUFFIX);
        let inside = std::fs::read_dir(folder)?.filter_map(|entry| Some(entry.ok()?.path()));
        let program = inside.map(|inside| inside.join(&name)).chain([folder.join(&name)]).find(|program| program.is_file());
        Ok(Self { program: program.with_context(|| format!("there is no {name} in {}", folder.display()))? })
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command.stdin(Stdio::null()).kill_on_drop(true);
        // Its settings are those that it is given here, whatever else is set on this computer.
        for (name, _) in std::env::vars_os() {
            if name.to_string_lossy().starts_with("LLAMA_") {
                command.env_remove(name);
            }
        }
        command
    }

    /// The graphics cards of this computer, the one to take first.
    pub async fn cards(&self) -> Result<Vec<Card>> {
        let said = timeout(Duration::from_secs(60), self.command().arg("--list-devices").output()).await.context("llama.cpp did not say which graphics cards there are")??;
        Ok(cards(&String::from_utf8_lossy(&said.stdout)))
    }

    pub async fn start(&self, net: &Net, start: Start<'_>) -> Result<Running> {
        // Somebody else may take it before the engine does, which then ends and is started again.
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?.local_addr()?.port();
        let mut bytes = [0; 32];
        rand::fill(&mut bytes).ok().context("the system gives no random bytes")?;
        let key = URL_SAFE_NO_PAD.encode(bytes);
        let log = std::fs::File::create(start.log)?;
        let mut command = self.command();
        command.arg("--model").arg(start.file).args(["--host", "127.0.0.1", "--no-webui", "--no-slots"]);
        // While it reads a question, an answer beside it stands still for as long as one piece of that takes: seconds with the
        // 2048 tokens that it takes by itself.
        command.args(["--parallel", &(1 + BESIDE).to_string(), "--kv-unified", "--batch-size", "512"]);
        command.args(["--port", &port.to_string(), "--ctx-size", &start.context.to_string(), "--sleep-idle-seconds", &IDLE.as_secs().to_string()]);
        match start.card {
            Some(card) => {
                command.args(["--device", &card.id, "--n-gpu-layers", "all"]);
                // What it remembers of the conversations before, so that it need not read them again. A small Mac has one memory
                // for that and all else.
                let is_small = cfg!(target_os = "macos") && card.all < 14_000;
                command.args(["--cache-ram", if is_small { "1024" } else { "4096" }]);
                // Windows keeps in the computer's memory all of a file that is mapped into it, which is as much again as the
                // card has of the model. So it is read piece by piece.
                if cfg!(windows) {
                    command.args(["--load-mode", "none"]);
                }
            }
            None => _ = command.args(["--device", "none", "--cache-ram", "1024"]),
        }
        // Not among its arguments, which every program on this computer can read.
        command.env("LLAMA_API_KEY", &key).stdout(log.try_clone()?).stderr(log);
        let child = command.spawn().with_context(|| format!("{} does not start", self.program.display()))?;
        if let Some(pid) = child.id() {
            fs::write(start.log.with_extension("pid"), pid.to_string()).await?;
        }
        Ok(Running { child, net: net.clone(), at: format!("http://127.0.0.1:{port}/").parse()?, key })
    }
}

impl Running {
    /// Waits until it has the model. It fails when the engine ends before, or takes too long.
    pub async fn is_ready(&mut self) -> Result<()> {
        let mut health = self.at.clone();
        health.set_path("health");
        let ready = async {
            loop {
                let answer = self.net.ask_configured(Ask::get(health.clone()), Duration::from_secs(5)).await;
                if answer.is_ok_and(|answer| answer.status == StatusCode::OK) {
                    return;
                }
                sleep(Duration::from_millis(300)).await;
            }
        };
        tokio::select! {
            ready = timeout(LOADS, ready) => ready.context("llama.cpp took too long to load the model"),
            ended = self.child.wait() => bail!("llama.cpp ended while it loaded the model ({})", ended?),
        }
    }

    /// Waits until it ends by itself.
    pub async fn ends(&mut self) -> io::Result<()> {
        self.child.wait().await.map(drop)
    }

    /// Where it is asked, by whoever answers for it.
    pub fn asker(&self) -> Asker {
        Asker::new(&self.net, self.at.clone(), Some(self.key.clone()))
    }
}

/// Asks the program that has the model: the engine, or one that this computer had before.
#[derive(Clone)]
pub struct Asker {
    net: Net,
    at: Url,
    key: Option<String>,
}

impl Asker {
    pub fn new(net: &Net, at: Url, key: Option<String>) -> Self {
        Self { net: net.clone(), at, key }
    }

    /// Asks for an answer in the form of OpenAI's chat completions.
    pub async fn ask(&self, body: String) -> Result<Answer, Failure> {
        let mut at = self.at.clone();
        at.set_path("v1/chat/completions");
        let mut ask = Ask::post(at, "application/json", body);
        if let Some(Ok(key)) = self.key.as_ref().map(|key| format!("Bearer {key}").try_into()) {
            ask.headers.insert(header::AUTHORIZATION, key);
        }
        self.net.ask_configured(ask, ANSWERS).await
    }

    /// Has it read and write a little, as a try of the whole and to see how quick it is.
    pub async fn tries(&self) -> Result<Speed> {
        // Some 1,300 tokens, as a small part of what an agent is told.
        let text: String = (1..=100).map(|line| format!("{line}. A line of a list that somebody wrote.\n")).collect();
        let body = json!({ "messages": [{ "role": "user", "content": format!("{text}\nHow many lines does the list have?") }], "max_tokens": 48 });
        let answer = self.ask(body.to_string()).await?;
        let (status, said) = (answer.status, answer.bytes(256 * 1024).await?);
        let said: Value = serde_json::from_slice(&said).unwrap_or_default();
        let speed = |name: &str| said["timings"][name].as_f64();
        match (status, speed("prompt_per_second"), speed("predicted_per_second")) {
            (StatusCode::OK, Some(reads), Some(writes)) => Ok(Speed { reads, writes }),
            _ => bail!("llama.cpp did not answer a first question (status {})", status.as_u16()),
        }
    }
}

impl NotFetched {
    /// What could not be fetched, for whoever reads it.
    pub fn of(self, what: &str) -> anyhow::Error {
        anyhow::Error::new(self).context(format!("{what} could not be fetched"))
    }
}

/// Every system that this is built for has a `tar`, and that of Windows and macOS reads a zip too.
async fn unpack(archive: &Path, to: &Path) -> Result<()> {
    let tar = if cfg!(windows) { of_windows("tar.exe") } else { "tar".into() };
    let said = Command::new(tar).arg("-xf").arg(archive).arg("-C").arg(to).stdin(Stdio::null()).output().await.context("tar, which unpacks llama.cpp, does not start")?;
    if !said.status.success() {
        bail!("llama.cpp could not be unpacked: {}", String::from_utf8_lossy(&said.stderr).trim());
    }
    Ok(())
}

/// What `--list-devices` says: a line for each, such as `Vulkan0: AMD Radeon RX 9070 XT (16304 MiB, 15210 MiB free)`.
fn cards(said: &str) -> Vec<Card> {
    let card = |line: &str| {
        let (id, rest) = line.trim().split_once(": ")?;
        let (name, memory) = rest.strip_suffix(" MiB free)")?.rsplit_once(" (")?;
        let (all, free) = memory.split_once(" MiB, ")?;
        Some(Card { id: id.to_owned(), name: name.to_owned(), all: all.parse().ok()?, free: free.parse().ok()? })
    };
    let mut cards: Vec<_> = said.lines().filter_map(card).filter(|card| !card.id.starts_with("CPU") && !card.id.starts_with("BLAS")).collect();
    cards.sort_by_key(|card| (card.is_part_of_processor(), std::cmp::Reverse(card.free)));
    cards
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[cfg(target_os = "linux")]
    async fn one_that_was_left_behind_is_ended_and_no_other_program() {
        let folder = tempfile::tempdir().unwrap();
        let (log, own) = (folder.path().join("llama.cpp.log"), folder.path().join("llama-server"));
        ends_left_over(&log).await.unwrap();
        std::fs::copy("/bin/sleep", &own).unwrap();
        for (program, ends) in [(own.as_path(), true), (Path::new("/bin/sleep"), false)] {
            let mut left = Command::new(program).arg("600").kill_on_drop(true).spawn().unwrap();
            std::fs::write(log.with_extension("pid"), left.id().unwrap().to_string()).unwrap();
            ends_left_over(&log).await.unwrap();
            assert_eq!(left.try_wait().unwrap().is_some(), ends, "{}", program.display());
            assert!(!log.with_extension("pid").exists());
        }
    }

    #[test]
    fn a_real_card_comes_before_what_is_part_of_the_processor() {
        let said = "load_backend: loaded Vulkan backend\nAvailable devices:\n  Vulkan0: AMD Radeon Graphics (RADV RAPHAEL_MENDOCINO) (31744 MiB, 30100 MiB free)\n  Vulkan1: AMD Radeon RX 9070 XT (RADV NAVI48) (16304 MiB, 15210 MiB free)\n";
        let found = cards(said);
        assert_eq!(found[0], Card { id: "Vulkan1".into(), name: "AMD Radeon RX 9070 XT (RADV NAVI48)".into(), all: 16_304, free: 15_210 });
        assert_eq!(found[1].id, "Vulkan0");
        assert_eq!(cards("Available devices:\n  MTL0: Apple M4 (10922 MiB, 10922 MiB free)\n")[0].free, 10_922);
        assert!(cards("Available devices:\n  (none)\n").is_empty());
    }

    #[test]
    fn cards_are_told_by_their_names() {
        let is_part = |name: &str| Card { id: "Vulkan0".into(), name: name.into(), all: 0, free: 0 }.is_part_of_processor();
        for real in ["AMD Radeon(TM) 8060S Graphics", "NVIDIA GeForce RTX 4070", "AMD Radeon RX 7800 XT", "Intel(R) Arc(TM) B580 Graphics", "AMD Radeon PRO W7800", "Apple M4 Pro"]
        {
            assert!(!is_part(real), "{real}");
        }
        for part in ["Intel(R) UHD Graphics 770", "Intel(R) Iris(R) Xe Graphics", "AMD Radeon(TM) Graphics", "AMD Radeon 780M Graphics", "llvmpipe (LLVM 20.1.2, 256 bits)"] {
            assert!(is_part(part), "{part}");
        }
    }
}
