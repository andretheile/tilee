//! One round: Docker is there or gets there, then the ready server's program says and asks what it has to.

use std::ffi::OsStr;
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context as _, Result, anyhow, bail, ensure};
use serde_json::json;
use tilee_setup::{Event, GIVEN, Question};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;

use crate::ai::Ai;
use crate::computer::{self, Computer, Docker, Found, Installed, System};
use crate::official::{self, Unsigned};
use crate::own_linux::OwnLinux;
use crate::page::Installer;
use crate::talk::{Talk, Task};

/// The volume that program keeps the server in.
pub(crate) const VOLUME: &str = "tilee";
/// The ready server's image: the newest release's once its signature is good, or another one that somebody named
/// (TILEE_SERVER_IMAGE), which is never fetched while it is here and whose maker is that person's affair.
pub(crate) fn image() -> String {
    own_image().unwrap_or_else(|| official::CHECKED.to_owned())
}
pub(crate) fn own_image() -> Option<String> {
    std::env::var("TILEE_SERVER_IMAGE").ok().filter(|image| !image.is_empty())
}
const TERMS: &str = "https://www.docker.com/legal/docker-subscription-service-agreement/";

/// How long Docker may take to answer once it was started: the first time it sets itself up.
const PATIENCE: Duration = Duration::from_secs(300);
/// How long somebody waits for a newer setup where the one that is here does what they want.
const SHORTLY: Duration = Duration::from_secs(5);

/// A file could not be fetched because nobody out there was reached. Each step that fails with it says so in the person's
/// language.
#[derive(Debug)]
pub(crate) struct NoConnection;

impl fmt::Display for NoConnection {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        to.write_str("no connection")
    }
}

/// Linux: the program that asks for an administrator's password is not here. A slim system has none, and Tilee Server is
/// installed without it too, as it is not needed where Docker runs already.
#[derive(Debug)]
pub(crate) struct NoPkexec;

impl fmt::Display for NoPkexec {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        to.write_str("no pkexec")
    }
}

/// The person's language, and what is said in it here.
pub(crate) struct Said<'a> {
    pub(crate) talk: &'a Talk,
    german: bool,
    /// Its questions lead back to the start, too: the server's program has asked before.
    leads_back: AtomicBool,
    /// Somebody took that way.
    went_back: AtomicBool,
}

impl Said<'_> {
    fn words(&self, en: &str, de: &str) -> String {
        if self.german { de } else { en }.to_owned()
    }
    pub(crate) fn say(&self, en: &str, de: &str) {
        self.talk.tell(Event::Say { text: self.words(en, de) });
    }
    fn stop(&self, en: &str, de: &str) {
        self.talk.tell(Event::Stop { text: self.words(en, de) });
    }
    /// Does something that takes a while, and shows it.
    pub(crate) async fn step<T>(&self, en: &str, de: &str, work: impl Future<Output = Result<T>>) -> Option<T> {
        self.talk.tell(Event::Step { text: self.words(en, de) });
        match work.await {
            Ok(done) => {
                self.talk.tell(Event::Done);
                Some(done)
            }
            Err(why) => {
                let text = if why.is::<NoConnection>() {
                    self.words("This needs the internet, and there is no connection right now.", "Das braucht das Internet, und gerade gibt es keine Verbindung.")
                } else if why.is::<NoPkexec>() {
                    self.words(
                        "Your computer can't ask for your password, because the program “pkexec” is missing. Install it in a terminal with “sudo apt install pkexec”. Then try again here.",
                        "Dein Rechner kann dich nicht nach deinem Passwort fragen, weil das Programm „pkexec“ fehlt. Installiere es im Terminal mit „sudo apt install pkexec“. Versuche es dann hier noch einmal.",
                    )
                } else {
                    format!("{why:#}")
                };
                self.talk.tell(Event::Failed { text });
                None
            }
        }
    }
    /// How far the step is that goes on.
    pub(crate) fn far(&self, en: &str, de: &str) {
        tells_how_far(self.talk, self.words(en, de));
    }
    /// The number of the answer, from 1; 0 for whoever went back to the start.
    pub(crate) async fn choose(&self, en: &str, de: &str, answers: &[(&str, &str)]) -> usize {
        let answers = answers.iter().map(|(en, de)| self.words(en, de)).collect();
        let question = Question::Choose { text: self.words(en, de), default: "1".to_owned(), answers };
        let Some(answer) = self.asks(question, self.leads_back.load(Ordering::Relaxed).then_some(true)).await else {
            self.went_back.store(true, Ordering::Relaxed);
            return 0;
        };
        answer.parse().unwrap_or(1)
    }
    /// The answer, or nothing from whoever took the way `back` to the start, if there is one.
    async fn asks(&self, question: Question, back: Option<bool>) -> Option<String> {
        let mut question = json!(Event::Question(question));
        if let Some(back) = back {
            question["back"] = back.into();
        }
        self.talk.ask(question).await
    }
}

/// How a round came to its end.
enum Ended {
    /// With this code of the ready server's program.
    With(i32),
    /// Tilee was deleted from this computer.
    Gone,
    /// Somebody went back to the start.
    Back,
}

pub async fn round(installer: &Installer, task: &Task) {
    loop {
        let said = Said { talk: &installer.talk, german: installer.talk.german(), leads_back: false.into(), went_back: false.into() };
        // This program was closed while it renewed the Linux.
        if let Some(linux) = installer.computer.own_linux().filter(OwnLinux::is_used) {
            let _ = linux.ends_trial().await;
        }
        let ended = match &*task.does {
            "docker" => starts_docker(&installer.computer, !task.with.is_empty(), &said).await,
            "move" => moves(installer, &said).await,
            "left" => deletes_left(installer, &said).await,
            "renew" => renews(installer, &said).await,
            _ => match docker(&installer.computer, &said, Wanted::of(task)).await {
                Some(docker) => {
                    let had_tilee = docker.has_tilee().await;
                    let ended = server(installer, &docker, task, &said, had_tilee == Some(true)).await;
                    if docker.has_tilee().await == Some(true) && !installer.is_kept.swap(true, Ordering::Relaxed) {
                        stays(&installer.computer, &said, had_tilee != Some(true)).await;
                    }
                    ended
                }
                None => Ended::With(1),
            },
        };
        let is_over = match ended {
            Ended::With(code) => {
                installer.talk.end(code, false);
                true
            }
            Ended::Gone => {
                installer.talk.end(0, true);
                true
            }
            Ended::Back => !installer.talk.begin_anew(),
        };
        installer.look.looks_again();
        if is_over {
            return;
        }
    }
}

/// Starts Docker, and where somebody wants that has it do so by itself from now on, without its window.
async fn starts_docker(computer: &Computer, in_background: bool, said: &Said<'_>) -> Ended {
    if in_background
        && said.step("Setting Docker to start in the background", "Stelle Docker auf den Start im Hintergrund ein", computer.keeps_docker_in_background()).await.is_none()
    {
        return Ended::With(1);
    }
    if docker(computer, said, Wanted::Present).await.is_none() {
        return Ended::With(1);
    }
    if in_background {
        said.say(
            "Docker now starts by itself when you sign in to this computer. Its window stays closed.",
            "Docker startet jetzt von selbst, wenn du dich an diesem Rechner anmeldest. Sein Fenster bleibt zu.",
        );
    }
    Ended::With(0)
}

/// There is something to look after from now on, so whoever wants to do that has to find this program again.
async fn stays(computer: &Computer, said: &Said<'_>, is_new: bool) {
    match computer.keeps_program().await {
        Ok(true) => said.say(
            "Tilee Server is now in your Start menu. Open it there to invite somebody, to update or to change something.",
            "Tilee Server steht jetzt in deinem Startmenü. Öffne es dort, um jemanden einzuladen, zu aktualisieren oder etwas zu ändern.",
        ),
        Ok(false) if is_new && computer.system == System::Mac => said.say(
            "Open Tilee Server again to invite somebody, to update or to change something.",
            "Öffne Tilee Server wieder, wenn du jemanden einladen, aktualisieren oder etwas ändern willst.",
        ),
        Ok(false) => {}
        // It works without that, from the file that was downloaded.
        Err(why) => eprintln!("tilee-server: the Start menu: {why:#}"),
    }
}

/// Which Tilee somebody wants Docker for. Where Docker Desktop is on a Windows that makes a difference: a new one needs
/// none.
#[derive(Clone, Copy, PartialEq)]
enum Wanted {
    /// The one that is here.
    Present,
    /// That one, or a new one where there is none.
    Any,
    /// A new one, whatever may be in a Docker Desktop that does not run.
    New,
}

impl Wanted {
    fn of(task: &Task) -> Self {
        match (&*task.does, task.with.is_empty()) {
            ("", true) => Self::Any,
            ("", false) => Self::New,
            _ => Self::Present,
        }
    }
}

/// Docker, answering; None when it did not get that far, which was said.
async fn docker(computer: &Computer, said: &Said<'_>, wanted: Wanted) -> Option<Docker> {
    loop {
        let found = computer.docker().await;
        if computer.own_linux().is_some_and(|linux| !linux.is_used()) {
            let is_for_it = match &found {
                Found::Nothing => true,
                Found::Ready(docker) if wanted == Wanted::Any => !docker.has_any_tilee().await,
                _ => wanted == Wanted::New,
            };
            if is_for_it {
                return linux(computer, said, false).await;
            }
        }
        match found {
            Found::Ready(docker) => return Some(docker),
            Found::Nothing => install(computer, said).await?,
            Found::NotAllowed(_) => {
                said.say(
                    "Docker runs on this computer, but your account isn't allowed to use it. Your computer can allow it and asks for your password. An account that may use Docker has the rights of an administrator here.",
                    "Docker läuft auf diesem Rechner, aber dein Konto darf es nicht benutzen. Dein Rechner kann es erlauben und fragt nach deinem Passwort. Ein Konto, das Docker benutzen darf, hat hier die Rechte eines Administrators.",
                );
                said.choose("Allow it?", "Erlauben?", &[("Allow it", "Erlauben")]).await;
                said.step("Allowing it", "Erlaube es", computer.allow()).await?;
            }
            Found::Stopped(_) if computer.can_start() => {
                if computer.system != System::Linux && !computer.uses_own_linux() {
                    said.say(
                        "If Docker opens its own window, close it. You don't need an account there.",
                        "Öffnet Docker ein eigenes Fenster, dann schließe es. Ein Konto brauchst du dort nicht.",
                    );
                }
                let started = said.step("Starting Docker (the first time takes a few minutes)", "Starte Docker (das erste Mal dauert ein paar Minuten)", start(computer)).await;
                if started.is_none() && !not_started(computer, said, computer.uses_own_linux()).await {
                    return None;
                }
            }
            Found::Stopped(_) => {
                said.say(
                    "Docker is on this computer but isn't running. Start it, then go on here.",
                    "Docker ist auf diesem Rechner, läuft aber nicht. Starte es und mach dann hier weiter.",
                );
                said.choose("Is Docker running now?", "Läuft Docker jetzt?", &[("Go on", "Weiter")]).await;
            }
        }
    }
}

async fn start(computer: &Computer) -> Result<()> {
    computer.start().await?;
    let until = tokio::time::Instant::now() + PATIENCE;
    while !matches!(computer.docker().await, Found::Ready(_) | Found::NotAllowed(_)) {
        if tokio::time::Instant::now() > until {
            bail!("Docker does not answer");
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    Ok(())
}

/// Windows: makes the small Linux with Docker in it. It is the one from then on, unless somebody `moves` there, who is to see
/// first that everything has arrived.
async fn linux(computer: &Computer, said: &Said<'_>, moves: bool) -> Option<Docker> {
    let linux = computer.own_linux()?;
    if !linux.is_prepared().await {
        if !moves {
            said.say(
                "Tilee gets its own small Linux on this computer, in the part of Windows made for that (WSL). Docker runs in it, an open-source program. Both keep Tilee apart from everything else here. They are downloaded now from alpinelinux.org, about 150 MB. From then on they start with this computer, without a window. Your computer will ask for permission or for an administrator’s password.",
                "Tilee bekommt ein kleines eigenes Linux auf diesem Rechner, in dem Teil von Windows, der dafür da ist (WSL). Darin läuft Docker, ein quelloffenes Programm. Beides trennt Tilee von allem anderen hier. Es wird jetzt von alpinelinux.org geholt, etwa 150 MB. Danach startet es immer mit diesem Rechner, ohne Fenster. Dein Rechner fragt gleich um Erlaubnis oder nach dem Passwort eines Administrators.",
            );
            said.choose("Set up Linux and Docker?", "Linux und Docker einrichten?", &[("Go on", "Weiter")]).await;
        }
        let prepared = said
            .step(
                "Preparing Windows (your computer may ask for permission in a window of its own)",
                "Bereite Windows vor (vielleicht fragt dein Rechner in einem eigenen Fenster um Erlaubnis)",
                linux.prepares(computer),
            )
            .await?;
        if prepared == Installed::AfterRestart {
            restarts(
                computer,
                said,
                "Windows is ready. Restart the computer once, then the setup goes on here.",
                "Windows ist vorbereitet. Starte den Rechner einmal neu, dann geht es hier weiter.",
            )
            .await;
            return None;
        }
    }
    loop {
        let makes = async {
            linux.makes(said.talk).await?;
            if moves { Ok(()) } else { linux.is_the_one(false).await }
        };
        if said.step("Downloading the small Linux and Docker", "Hole das kleine Linux und Docker", makes).await.is_some()
            && said.step("Starting Docker", "Starte Docker", linux.starts()).await.is_some()
        {
            return Some(linux.docker());
        }
        if !not_started(computer, said, true).await {
            return None;
        }
    }
}

/// Whether to try once more.
async fn not_started(computer: &Computer, said: &Said<'_>, in_own_linux: bool) -> bool {
    let (english, german) = match computer.system {
        _ if in_own_linux => (
            "It doesn't run. Often a restart of the computer helps. If not, switch on “virtualisation” in its firmware (BIOS).",
            "Es läuft nicht. Oft hilft ein Neustart des Rechners. Wenn nicht, schalte in seiner Firmware (BIOS) die „Virtualisierung“ ein.",
        ),
        System::Windows => (
            "Docker was started but doesn't answer. Open Docker Desktop and read what it says. Often a restart of the computer helps. If not, switch on “virtualisation” in its firmware (BIOS).",
            "Docker wurde gestartet, antwortet aber nicht. Öffne Docker Desktop und lies, was dort steht. Oft hilft ein Neustart des Rechners. Wenn nicht, schalte in seiner Firmware (BIOS) die „Virtualisierung“ ein.",
        ),
        System::Mac => (
            "Docker was started but doesn't answer. Open Docker Desktop and read what it says. Often a restart of the computer helps.",
            "Docker wurde gestartet, antwortet aber nicht. Öffne Docker Desktop und lies, was dort steht. Oft hilft ein Neustart des Rechners.",
        ),
        System::Linux => (
            "Docker doesn't start. Often a restart of the computer helps. In a terminal, “systemctl status docker” shows the reason.",
            "Docker startet nicht. Oft hilft ein Neustart des Rechners. Im Terminal zeigt „systemctl status docker“ den Grund.",
        ),
    };
    said.say(english, german);
    if computer.system != System::Windows {
        return said.choose("How do you want to go on?", "Wie möchtest du weitermachen?", &[("Try again", "Noch einmal versuchen"), ("Stop here", "Hier aufhören")]).await == 1;
    }
    let answers = [
        ("Try again", "Noch einmal versuchen"),
        ("Restart the computer, then go on automatically", "Rechner neu starten und dann automatisch weitermachen"),
        ("Stop here", "Hier aufhören"),
    ];
    match said.choose("How do you want to go on?", "Wie möchtest du weitermachen?", &answers).await {
        1 => true,
        2 => {
            restart(computer, said).await;
            false
        }
        _ => false,
    }
}

/// Windows: what comes next comes after a restart.
async fn restarts(computer: &Computer, said: &Said<'_>, english: &str, german: &str) {
    said.say(english, german);
    let answers = [("Restart now", "Jetzt neu starten"), ("I’ll restart it later and open this again", "Ich starte ihn später neu und öffne das hier wieder")];
    if said.choose("First save your work in other programs.", "Speichere zuerst deine Arbeit in anderen Programmen.", &answers).await == 1 {
        restart(computer, said).await;
    }
}

async fn restart(computer: &Computer, said: &Said<'_>) {
    if said.step("Restarting the computer", "Starte den Rechner neu", computer.restart()).await.is_some() {
        said.say("Sign in again after the restart. This page then opens by itself.", "Melde dich nach dem Neustart wieder an. Diese Seite öffnet sich dann von selbst.");
    }
}

async fn install(computer: &Computer, said: &Said<'_>) -> Option<()> {
    if computer.system == System::Linux {
        said.say(
            "Tilee runs inside Docker, an open-source program that keeps it apart from the rest of this computer. Docker isn't here yet and can be installed for you now from docker.com. Your computer asks for your password. Your account may then use Docker, which gives it the rights of an administrator here.",
            "Tilee läuft in Docker, einem quelloffenen Programm, das es vom Rest dieses Rechners trennt. Docker ist hier noch nicht und lässt sich jetzt von docker.com installieren. Dein Rechner fragt nach deinem Passwort. Dein Konto darf Docker danach benutzen und hat damit hier die Rechte eines Administrators.",
        );
    } else {
        said.say(
            &format!("Tilee runs inside Docker, a program that keeps it apart from the rest of this computer. It is installed for you now from docker.com, about 1 GB. From then on it starts with this computer. Docker is free for private use, for learning and for small businesses. By installing it you accept its terms: {TERMS} Your computer will ask for permission or for your password. You don't need an account with Docker."),
            &format!("Tilee läuft in Docker, einem Programm, das es vom Rest dieses Rechners trennt. Es wird jetzt von docker.com installiert, etwa 1 GB. Danach startet es immer mit diesem Rechner. Docker ist kostenlos für private Zwecke, zum Lernen und für kleine Unternehmen. Mit dem Installieren nimmst du seine Bedingungen an: {TERMS} Dein Rechner fragt gleich um Erlaubnis oder nach deinem Passwort. Ein Konto bei Docker brauchst du nicht."),
        );
    }
    let answers = [("Install Docker", "Docker installieren"), ("I install it myself", "Ich installiere es selbst")];
    if said.choose("Install Docker?", "Docker installieren?", &answers).await != 1 {
        said.say(
            "Docker explains how at https://docs.docker.com/get-started/get-docker/ .",
            "Wie das geht, erklärt Docker unter https://docs.docker.com/get-started/get-docker/ .",
        );
        said.choose("Is Docker installed now?", "Ist Docker jetzt installiert?", &[("Go on", "Weiter")]).await;
        return Some(());
    }
    let folder = Folder::new()?;
    let name = match computer.system {
        System::Mac => "Docker.dmg",
        System::Windows => "Docker Desktop Installer.exe",
        System::Linux => "get-docker.sh",
    };
    let file = folder.0.join(name);
    said.step("Downloading Docker", "Hole Docker", download(said.talk, computer.download(), &file)).await?;
    let installed = said
        .step(
            "Installing Docker (your computer may ask for permission in a window of its own)",
            "Installiere Docker (vielleicht fragt dein Rechner in einem eigenen Fenster um Erlaubnis)",
            computer.install(&file),
        )
        .await?;
    // Without it Docker shows its own window, which can be closed.
    if let Ok(Err(why)) = tokio::time::timeout(Duration::from_secs(10), computer.quiets_docker()).await {
        eprintln!("tilee-server: Docker's settings: {why:#}");
    }
    if installed == Installed::AfterRestart {
        restarts(
            computer,
            said,
            "Docker is installed. The computer has to be restarted once, then it goes on here.",
            "Docker ist installiert. Der Rechner muss einmal neu starten, dann geht es hier weiter.",
        )
        .await;
        return None;
    }
    Some(())
}

/// A folder that is this person's alone and goes with the work it was made for.
pub(crate) struct Folder(PathBuf);

impl Folder {
    pub(crate) fn new() -> Option<Self> {
        let folder = std::env::temp_dir().join(format!("tilee-{}", random()));
        #[allow(unused_mut, reason = "only Unix changes it")]
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&folder).ok().map(|()| Self(folder))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// What nobody guesses.
pub fn random() -> String {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).expect("the system's randomness");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn tells_how_far(talk: &Talk, text: String) {
    talk.tell(json!({ "type": "progress", "text": text }));
}

/// Fetches a file and says how much of it is there.
pub(crate) async fn download(talk: &Talk, address: &str, file: &Path) -> Result<()> {
    downloads(address, file, |megabytes| tells_how_far(talk, format!("{megabytes} MB"))).await
}

/// The same, for whoever has words of their own for that.
pub(crate) async fn downloads(address: &str, file: &Path, comes: impl Fn(u64)) -> Result<()> {
    let mut curl = computer::fetching(address, file).spawn().context("curl")?;
    let mut complaint = curl.stderr.take();
    let mut shown = 0;
    let ended = loop {
        if let Ok(ended) = tokio::time::timeout(Duration::from_secs(2), curl.wait()).await {
            break ended?;
        }
        let there = tokio::fs::metadata(file).await.map_or(0, |file| file.len()) / 1_000_000;
        if there != shown {
            shown = there;
            comes(there);
        }
    };
    if !ended.success() {
        let mut said = Vec::new();
        if let Some(complaint) = &mut complaint {
            complaint.read_to_end(&mut said).await?;
        }
        let why = anyhow!(computer::last_lines(&said));
        // curl found no address of the host or of a proxy, got no connection, or no answer in time.
        return Err(if matches!(ended.code(), Some(5..=7 | 28)) { why.context(NoConnection) } else { why });
    }
    Ok(())
}

/// The ready server's program from its start to its end.
async fn server(installer: &Installer, docker: &Docker, task: &Task, said: &Said<'_>, had_tilee: bool) -> Ended {
    let image = image();
    if !installer.has_newest(docker).await && !brings_newest(installer, docker, &image, task, said, had_tilee).await {
        return Ended::With(1);
    }
    match speak(installer, docker, &image, task, said).await {
        Ok(ended) => ended,
        Err(why) => {
            said.talk.tell(Event::Stop { text: format!("{why:#}") });
            Ended::With(1)
        }
    }
}

/// Fetches the newest one of that program, and says so. An image that is here may be of an earlier release: it would set up
/// that one, and lacks what came since. But without a connection it still looks after a Tilee that is here. Whether there is one to start now.
async fn brings_newest(installer: &Installer, docker: &Docker, image: &str, task: &Task, said: &Said<'_>, had_tilee: bool) -> bool {
    let is_enough = had_tilee && docker.has_image(image).await;
    // What somebody presses is not held up for long then, and a newer one comes meanwhile (look.rs). An update needs it.
    let is_as_good = is_enough && task.does != "update" && official::is_recent(docker, image).await;
    if is_as_good && installer.missed_newest_lately() {
        return true;
    }
    let is_unsigned = AtomicBool::new(false);
    let fetches = async {
        let within = if is_as_good { SHORTLY } else { Duration::MAX };
        let fetched = tokio::time::timeout(within, installer.fetches_newest(docker)).await.unwrap_or_else(|late| Err(late.into()));
        is_unsigned.store(fetched.as_ref().is_err_and(|why| why.is::<Unsigned>()), Ordering::Relaxed);
        match fetched {
            Err(_) if is_enough => Ok(false),
            fetched => fetched.map(|()| true),
        }
    };
    match said.step("Downloading the newest version of the setup", "Hole die neueste Version der Einrichtung", fetches).await {
        Some(true) => {}
        Some(false) if is_unsigned.load(Ordering::Relaxed) => said.say(
            "Its signature is wrong or couldn't be checked. The version that is already here is used.",
            "Ihre Signatur stimmt nicht oder ließ sich nicht prüfen. Die vorhandene Version wird benutzt.",
        ),
        Some(false) => {
            said.say("It can't be downloaded right now. The version that is already here is used.", "Sie lässt sich gerade nicht holen. Die vorhandene Version wird benutzt.")
        }
        None => {
            if is_unsigned.load(Ordering::Relaxed) {
                said.stop(
                    "The signature of the setup is wrong or couldn't be checked, so it wasn't started.",
                    "Die Signatur der Einrichtung stimmt nicht oder ließ sich nicht prüfen. Deshalb wurde sie nicht gestartet.",
                );
            } else {
                said.stop("Is this computer connected to the internet?", "Ist dieser Rechner mit dem Internet verbunden?");
            }
            return false;
        }
    }
    true
}

/// Starts the ready server's program with these words behind it. It speaks this language, "de" or "en"; with "" the one that
/// it spoke last.
pub(crate) async fn starts_program(installer: &Installer, docker: &Docker, language: &str, words: &[&str]) -> Result<Child> {
    let image = image();
    let socket = format!("{}:/var/run/docker.sock", docker.socket(installer.computer.system).await);
    let language = format!("TILEE_LANGUAGE={language}");
    let address = computer::address_at_home().unwrap_or_default();
    // Only where somebody may be asked for one.
    let name = if matches!(words, [] | ["setup"]) { computer::name_at_home(&address).await } else { None };
    let (address, name) = (format!("TILEE_ADDRESS={address}"), format!("TILEE_NAME={}", name.unwrap_or_default()));
    // For whoever tries images of their own: crates/ready says what it does.
    let images = format!("TILEE_IMAGES={}", std::env::var("TILEE_IMAGES").unwrap_or_default());
    // An older image does not know this one, and never asks for it.
    let computer = &installer.computer;
    let on = |on: bool| if on { "1" } else { "" };
    let brings_ai = format!("TILEE_BRINGS_AI={}", on(computer.brings_ai()));
    let person = format!("TILEE_PERSON={}", computer.name_of_person());
    // Where it does not, the page offers to change that (panels.js), if Docker's settings are there.
    let desktop = computer.desktop_starts().await;
    let starts = format!("TILEE_DOCKER_STARTS={}", on(desktop.is_some() || computer.docker_starts(desktop)));
    // The Docker that answers there is in Tilee's own small Linux, to which this program leads Windows' ports.
    let own_linux = format!("TILEE_OWN_LINUX={}", on(docker.is_in_own_linux()));
    let env = ["TILEE_TALK=1", &language, &address, &name, &images, &brings_ai, &person, &starts, &own_linux];
    // Never by its name from a registry: this one is here, or it is not the one that was checked.
    let mut args = vec!["run", "--rm", "--interactive", "--pull", "never", "--log-driver", "none", "--volume", &socket];
    args.extend(env.iter().flat_map(|setting| ["--env", setting]));
    args.push(&image);
    args.extend(words);
    docker.command(&args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().context("docker")
}

async fn speak(installer: &Installer, docker: &Docker, image: &str, task: &Task, said: &Said<'_>) -> Result<Ended> {
    // What stands behind no command is for this program.
    let words: Vec<&str> = if task.does.is_empty() { Vec::new() } else { std::iter::once(&task.does).chain(&task.with).map(String::as_str).collect() };
    let mut program = starts_program(installer, docker, if said.german { "de" } else { "en" }, &words).await?;
    // Closed once somebody goes back to the start: the program ends with the question that it waits at, and puts back what it
    // had changed until then.
    let mut answers = Some(program.stdin.take().context("docker's input")?);
    let (mut ai, mut asked_before, mut is_gone, mut is_newer) = (Ai::new(&installer.computer), false, false, false);
    let (heard, mut lines) = mpsc::channel(64);
    listen(program.stdout.take().context("docker's output")?, heard.clone());
    listen(program.stderr.take().context("docker's complaints")?, heard);
    // Both ends are closed once the program ended.
    while let Some(line) = lines.recv().await {
        let question = match event(&line) {
            None | Some(Event::Unknown) => continue,
            Some(Event::Gone) => {
                is_gone = true;
                // What looks at it ends now, which takes a slow computer a while.
                installer.look.lets_go();
                continue;
            }
            Some(Event::Question(question)) => question,
            Some(event) => {
                said.talk.tell(event);
                continue;
            }
        };
        if answers.is_none() {
            continue;
        }
        let answer = match question {
            Question::Take { folder } => Some(take_backup(installer, docker, image, &folder, said).await),
            Question::Give { file } => Some(yes(gives_backup(installer, docker, image, &file, said).await)),
            Question::Ai(wanted) => {
                said.leads_back.store(asked_before, Ordering::Relaxed);
                let answer = ai.answer(wanted, said).await;
                (!said.went_back.load(Ordering::Relaxed)).then_some(answer)
            }
            Question::Open { ports } => Some(yes(lets_in(&installer.computer, &ports, said).await)),
            Question::Bring { images } => Some(yes(brings(installer, docker, &images, said).await)),
            Question::Carry { volumes } => Some(yes(Box::pin(carries(installer, docker, &volumes, said)).await)),
            Question::Unknown => {
                is_newer = true;
                None
            }
            // The first one is the start itself: the menu, or where the setting up begins.
            question => said.asks(question, Some(std::mem::replace(&mut asked_before, true))).await,
        };
        let (Some(program), Some(answer)) = (&mut answers, answer) else {
            answers = None;
            continue;
        };
        // A program that has ended meanwhile says so with its last lines.
        let _ = program.write_all(format!("{answer}\n").as_bytes()).await;
        let _ = program.flush().await;
    }
    let code = program.wait().await?.code().unwrap_or(1);
    if is_gone {
        let clears = async {
            match installer.computer.own_linux().filter(|_| docker.is_in_own_linux()) {
                Some(linux) => linux.goes().await,
                // What is left goes once nobody holds it.
                None => docker.forgets(&own_images(image)).await,
            }?;
            installer.computer.forgets_ai()
        };
        let is_done = said.step("Clearing up", "Räume auf", clears).await.is_some();
        return Ok(if is_done { Ended::Gone } else { Ended::With(1) });
    }
    if is_newer {
        said.stop(
            "Your Tilee is newer than this program. Download Tilee Server again: https://tilee.app/selfhost",
            "Dein Tilee ist neuer als dieses Programm. Lade Tilee Server noch einmal herunter: https://tilee.app/selfhost",
        );
        return Ok(Ended::With(1));
    }
    Ok(if answers.is_some() { Ended::With(code) } else { Ended::Back })
}

/// By all of their names, those that only this program uses.
fn own_images(image: &str) -> [&str; 3] {
    [image, official::PUBLISHED, "board-server:latest"]
}

/// An answer to a question that the person never sees.
fn yes(is_done: bool) -> String {
    if is_done { "y" } else { "" }.to_owned()
}

/// Windows: lets the home network in at these ports of the small Linux, and at no others.
async fn lets_in(computer: &Computer, ports: &str, said: &Said<'_>) -> bool {
    let Some(linux) = computer.own_linux() else { return true };
    let ports: Vec<u16> = ports.split_whitespace().filter_map(|port| port.parse().ok()).collect();
    if linux.has_open(&ports).await {
        return true;
    }
    let (english, german) = if ports.is_empty() {
        (
            "Closing Tilee for other devices (Windows may ask for permission in a window of its own)",
            "Sperre Tilee für andere Geräte (vielleicht fragt Windows in einem eigenen Fenster um Erlaubnis)",
        )
    } else {
        (
            "Opening Tilee for other devices (Windows may ask for permission in a window of its own)",
            "Öffne Tilee für andere Geräte (vielleicht fragt Windows in einem eigenen Fenster um Erlaubnis)",
        )
    };
    said.step(english, german, linux.opens(&ports)).await.is_some()
}

// ---- Out of Docker Desktop

/// Moves the Tilee of this computer out of Docker Desktop into a small Linux of its own. Where it was, it stays as it is, and
/// goes on there when something fails.
async fn moves(installer: &Installer, said: &Said<'_>) -> Ended {
    let computer = &installer.computer;
    let Some(linux) = computer.own_linux().filter(|linux| !linux.is_used()) else { return Ended::With(1) };
    let desktop = computer.before_own_linux();
    if desktop.docker().await == Found::Nothing {
        said.stop("Docker Desktop is no longer on this computer.", "Docker Desktop ist nicht mehr auf diesem Rechner.");
        return Ended::With(1);
    }
    let Some(before) = docker(&desktop, said, Wanted::Present).await else { return Ended::With(1) };
    said.say(
        "Your Tilee gets its own small Linux on this computer, in the part of Windows made for that (WSL). Everything moves there: accounts, boards, files, settings and the address. The Linux starts with this computer, even before anybody signs in. It has no window.",
        "Dein Tilee bekommt ein kleines eigenes Linux auf diesem Rechner, in dem Teil von Windows, der dafür da ist (WSL). Alles zieht dorthin um: Konten, Boards, Dateien, Einstellungen und die Adresse. Das Linux startet mit diesem Rechner, auch wenn niemand angemeldet ist. Es hat kein Fenster.",
    );
    said.say(
        "This takes a few minutes. For part of that time nobody can open Tilee. Your computer will ask for permission. Everything also stays in Docker Desktop until you delete it there.",
        "Das dauert ein paar Minuten. Einen Teil davon kann niemand Tilee öffnen. Dein Rechner fragt um Erlaubnis. In Docker Desktop bleibt auch alles liegen, bis du es dort löschst.",
    );
    if said.choose("Move it now?", "Jetzt umziehen?", &[("Move it", "Umziehen"), ("Not now", "Jetzt nicht")]).await != 1 {
        said.say("Nothing was changed.", "Es wurde nichts geändert.");
        return Ended::With(0);
    }
    if self::linux(computer, said, true).await.is_none() {
        return Ended::With(1);
    }
    let ended = server(installer, &before, &Task { does: "move".to_owned(), with: Vec::new() }, said, true).await;
    if !linux.is_used() {
        let _ = linux.goes().await;
        return Ended::With(1);
    }
    installer.look.follows();
    said.say(
        "Your Tilee runs without Docker Desktop now. Check that everything is there. Then delete what is still in Docker Desktop, with the button in the overview.",
        "Dein Tilee läuft jetzt ohne Docker Desktop. Prüfe, ob alles da ist. Lösche dann mit dem Knopf in der Übersicht, was noch in Docker Desktop liegt.",
    );
    if !installer.is_kept.swap(true, Ordering::Relaxed) {
        stays(computer, said, false).await;
    }
    ended
}

/// Copies these images to the small Linux, or from there to the next one, and the one of the ready server itself: what was checked
/// here is not checked once more. One that is named by its digest would lose that on the way, and is fetched by it instead.
async fn brings(installer: &Installer, from: &Docker, images: &str, said: &Said<'_>) -> bool {
    let Some(linux) = installer.computer.own_linux() else { return false };
    let to = if from.is_in_own_linux() { linux.next_docker() } else { linux.docker() };
    let image = image();
    let (fetched, copied): (Vec<&str>, Vec<&str>) = images.split_whitespace().partition(|name| name.contains('@'));
    let names: Vec<&str> = ["image", "save", &image].into_iter().chain(copied).collect();
    let mut amount = Amount::of(said.talk);
    let pours = async {
        pours(from.command(&names), to.command(&["image", "load", "--quiet"]), &mut amount).await?;
        for name in fetched {
            computer::said(&mut to.command(&["pull", "--quiet", name])).await?;
        }
        Ok(())
    };
    said.step("Copying Tilee's programs", "Kopiere die Programme von Tilee", pours).await.is_some()
}

/// Copies these volumes of a Tilee that was stopped for it to the small Linux, and has it run there. Whether it does; if not,
/// nothing of it is left there, before the other one starts again.
async fn carries(installer: &Installer, from: &Docker, volumes: &str, said: &Said<'_>) -> bool {
    let computer = &installer.computer;
    let Some(linux) = computer.own_linux() else { return false };
    let to = linux.docker();
    let is_there = async {
        let mut amount = Amount::of(said.talk);
        for volume in volumes.split_whitespace() {
            copies(from, &to, volume, &mut amount).await.with_context(|| volume.to_owned())?;
        }
        Ok(())
    };
    let runs = said.step("Copying everything to its new place", "Kopiere alles an seinen neuen Ort", is_there).await.is_some()
        && matches!(speak(installer, &to, &image(), &Task { does: "arrive".to_owned(), with: Vec::new() }, said).await, Ok(Ended::With(0)))
        && linux.is_the_one(true).await.is_ok();
    if !runs {
        let _ = linux.goes().await;
    }
    runs
}

/// Copies a volume with its labels, by which the ready server's program knows its own.
async fn copies(from: &Docker, to: &Docker, volume: &str, amount: &mut Amount<'_>) -> Result<()> {
    let labels = computer::said(&mut from.command(&["volume", "inspect", "--format", "{{range $name, $value := .Labels}}{{$name}}={{$value}}{{println}}{{end}}", volume])).await?;
    let labels = labels.lines().filter(|label| !label.trim().is_empty()).flat_map(|label| ["--label", label.trim()]);
    computer::said(&mut to.command(&["volume", "create"].into_iter().chain(labels).chain([volume]).collect::<Vec<_>>())).await?;
    let (image, mount) = (image(), format!("type=volume,source={volume},target=/volume"));
    let tar = |does: &[&'static str]| -> Vec<String> {
        let contained = ["run", "--rm", "--interactive", "--network", "none", "--log-driver", "none", "--pull", "never", "--mount", &mount, "--entrypoint", "tar", &image];
        let all = ["--xattrs", "--xattrs-include=*", "--acls", "--numeric-owner", "-C", "/volume", "-f", "-"];
        contained.iter().chain(does).chain(&all).map(|word| (*word).to_owned()).chain((does[0] == "-c").then(|| ".".to_owned())).collect()
    };
    let (packs, unpacks) = (tar(&["-c", "--sparse"]), tar(&["-x", "-p"]));
    let words = |words: &[String], docker: &Docker| docker.command(&words.iter().map(String::as_str).collect::<Vec<_>>());
    pours(words(&packs, from), words(&unpacks, to), amount).await
}

/// How much of something has arrived, which the page shows every 50 MB.
struct Amount<'a> {
    talk: &'a Talk,
    bytes: u64,
}

impl<'a> Amount<'a> {
    fn of(talk: &'a Talk) -> Self {
        Self { talk, bytes: 0 }
    }

    fn comes(&mut self, bytes: usize) {
        let (before, now) = (self.bytes, self.bytes + bytes as u64);
        self.bytes = now;
        if before / 50_000_000 != now / 50_000_000 {
            self.talk.tell(json!({ "type": "progress", "text": format!("{} MB", now / 50_000_000 * 50) }));
        }
    }
}

/// Gives what one program writes to another.
async fn pours(mut from: Command, mut to: Command, amount: &mut Amount<'_>) -> Result<()> {
    let mut from = from.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let mut to = to.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn()?;
    let (mut written, mut read) = (from.stdout.take().context("its output")?, to.stdin.take().context("its input")?);
    let flows = async move {
        let mut piece = vec![0; 1 << 20];
        loop {
            let length = written.read(&mut piece).await?;
            if length == 0 {
                return read.shutdown().await;
            }
            read.write_all(&piece[..length]).await?;
            amount.comes(length);
        }
    };
    let (flowed, gave, took) = tokio::join!(flows, from.wait_with_output(), to.wait_with_output());
    for ended in [took?, gave?] {
        if !ended.status.success() {
            bail!("{}", computer::last_lines(&ended.stderr));
        }
    }
    Ok(flowed?)
}

/// Deletes the Tilee in Docker Desktop that moved into the small Linux.
async fn deletes_left(installer: &Installer, said: &Said<'_>) -> Ended {
    let computer = &installer.computer;
    let Some(linux) = computer.own_linux().filter(OwnLinux::has_left_one) else { return Ended::With(1) };
    let answers = [("Delete it there", "Dort löschen"), ("Keep it", "Behalten")];
    let question = (
        "In Docker Desktop, your Tilee is still as it was before it moved, with everybody’s data of that day. Delete it there for good? The one that runs now stays.",
        "In Docker Desktop liegt dein Tilee noch wie vor dem Umzug, mit allen Daten von diesem Tag. Dort endgültig löschen? Das jetzige bleibt.",
    );
    if said.choose(question.0, question.1, &answers).await != 1 {
        said.say("Nothing was deleted.", "Es wurde nichts gelöscht.");
        return Ended::With(0);
    }
    let desktop = computer.before_own_linux();
    if desktop.docker().await != Found::Nothing {
        let Some(docker) = docker(&desktop, said, Wanted::Present).await else { return Ended::With(1) };
        if docker.has_any_tilee().await {
            let ended = server(installer, &docker, &Task { does: "left".to_owned(), with: Vec::new() }, said, true).await;
            if !matches!(ended, Ended::With(0)) {
                return ended;
            }
        }
        if said.step("Clearing up", "Räume auf", docker.forgets(&own_images(&image()))).await.is_none() {
            return Ended::With(1);
        }
    }
    if let Err(why) = linux.is_the_one(false).await {
        said.talk.tell(Event::Stop { text: format!("{why:#}") });
        return Ended::With(1);
    }
    said.say(
        "It is deleted. If you use Docker Desktop for nothing else, you can uninstall it.",
        "Es ist gelöscht. Benutzt du Docker Desktop sonst für nichts, kannst du es deinstallieren.",
    );
    Ended::With(0)
}

// ---- Into a new Linux

/// Puts a new small Linux with its Docker in the place of the one that is there, with everybody's data. That one goes on
/// meanwhile, and again when Tilee does not work in the new one.
async fn renews(installer: &Installer, said: &Said<'_>) -> Ended {
    let computer = &installer.computer;
    let Some(linux) = computer.own_linux().filter(OwnLinux::is_used) else { return Ended::With(1) };
    let Some(before) = docker(computer, said, Wanted::Present).await else { return Ended::With(1) };
    said.say(
        "Your Tilee gets a new small Linux with a new Docker. Both are downloaded now from alpinelinux.org, about 150 MB. Accounts, boards, files, settings and the address stay. A backup is made first.",
        "Dein Tilee bekommt ein neues kleines Linux mit einem neuen Docker. Beides wird jetzt von alpinelinux.org geholt, etwa 150 MB. Konten, Boards, Dateien, Einstellungen und die Adresse bleiben. Vorher wird gesichert.",
    );
    said.say(
        "This takes a few minutes. Everybody can keep working until the change at the end. Then nobody can open Tilee for about a minute. If it doesn't work in the new Linux, the old one comes back by itself.",
        "Das dauert ein paar Minuten. Bis zum Wechsel am Ende können alle weiterarbeiten. Dann kann etwa eine Minute lang niemand Tilee öffnen. Geht im neuen Linux etwas nicht, kommt das alte von selbst zurück.",
    );
    if said.choose("Renew it now?", "Jetzt erneuern?", &[("Renew it", "Erneuern"), ("Not now", "Jetzt nicht")]).await != 1 {
        said.say("Nothing was changed.", "Es wurde nichts geändert.");
        return Ended::With(0);
    }
    let does = |does: &str| Task { does: does.to_owned(), with: Vec::new() };
    let is_ready = said.step("Downloading the new Linux and Docker", "Hole das neue Linux und Docker", linux.makes_next()).await.is_some()
        && matches!(server(installer, &before, &does("renew"), said, true).await, Ended::With(0));
    if !is_ready {
        let _ = linux.stays().await;
        said.say("The Linux wasn't renewed. Your Tilee still runs in the old one.", "Das Linux wurde nicht erneuert. Dein Tilee läuft weiter im alten.");
        return Ended::With(1);
    }
    let works = said.step("Changing to the new Linux", "Wechsle in das neue Linux", linux.changes()).await.is_some()
        && matches!(speak(installer, &linux.docker(), &image(), &does("arrive"), said).await, Ok(Ended::With(0)));
    if !works {
        let is_back = said.step("Going back to the old Linux", "Gehe zurück in das alte Linux", linux.goes_back()).await.is_some()
            && matches!(speak(installer, &before, &image(), &does("start"), said).await, Ok(Ended::With(0)));
        let _ = linux.stays().await;
        if !is_back {
            said.say(
                "Your Tilee doesn't start in the old Linux either, so nobody can open it now. Restart this computer, then press “Check everything”. Your data is also in the backup from just before.",
                "Auch im alten Linux startet dein Tilee nicht, also kann es gerade niemand öffnen. Starte diesen Rechner neu und drücke dann „Alles prüfen“. Deine Daten sind auch in der Sicherung von gerade eben.",
            );
            return Ended::With(1);
        }
        said.say(
            "Your Tilee didn't work in the new Linux, so it runs in the old one again. Nothing is lost. Please report what is shown above: https://github.com/andretheile/tilee/issues",
            "Dein Tilee lief im neuen Linux nicht, also läuft es wieder im alten. Es ist nichts verloren. Bitte melde, was oben steht: https://github.com/andretheile/tilee/issues",
        );
        return Ended::With(1);
    }
    if said.step("Deleting the old Linux", "Lösche das alte Linux", linux.stays()).await.is_none() {
        return Ended::With(1);
    }
    said.say("Your Tilee runs in the new Linux now.", "Dein Tilee läuft jetzt im neuen Linux.");
    Ended::With(0)
}

pub(crate) fn listen(output: impl tokio::io::AsyncRead + Unpin + Send + 'static, heard: mpsc::Sender<String>) {
    tokio::spawn(async move {
        let mut output = BufReader::new(output);
        let mut line = Vec::new();
        while output.read_until(b'\n', &mut line).await.is_ok_and(|read| read > 0) {
            if heard.send(String::from_utf8_lossy(&line).into_owned()).await.is_err() {
                return;
            }
            line.clear();
        }
    });
}

/// A line of the program's; what is no event are words of Docker's.
pub(crate) fn event(line: &str) -> Option<Event> {
    let line = line.trim();
    (!line.is_empty()).then(|| serde_json::from_str(line).unwrap_or_else(|_| Event::Output { text: line.to_owned() }))
}

/// Copies a backup out of Docker into one file of the person's, and gives back where it is; nothing when that failed.
async fn take_backup(installer: &Installer, docker: &Docker, image: &str, folder: &str, said: &Said<'_>) -> String {
    let day = jiff::Timestamp::now().strftime("%Y-%m-%d").to_string();
    let names = std::iter::once(format!("Tilee {day}.tar")).chain((2..).map(|n| format!("Tilee {day} ({n}).tar")));
    let file = names.map(|name| installer.backups().join(name)).find(|file| !file.exists()).unwrap_or_default();
    let copied = said.step("Saving the backup in your folder", "Speichere die Sicherung in deinem Ordner", async {
        std::fs::create_dir_all(file.parent().context("the folder")?)?;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let whole = options.open(&file)?;
        let mount = format!("type=volume,source={VOLUME},target=/tilee,readonly");
        let from = format!("/tilee/{folder}");
        let args = ["run", "--rm", "--network", "none", "--log-driver", "none", "--pull", "never", "--mount", &mount, "--entrypoint", "tar", image, "-C", &from, "-cf", "-", "."];
        let ended = docker.command(&args).stdin(Stdio::null()).stdout(Stdio::from(whole)).stderr(Stdio::piped()).spawn()?.wait_with_output().await?;
        if !ended.status.success() {
            let _ = std::fs::remove_file(&file);
            bail!("{}", computer::last_lines(&ended.stderr));
        }
        Ok(())
    });
    if copied.await.is_some() { file.display().to_string() } else { String::new() }
}

/// Copies such a file back to where the server finds it.
async fn gives_backup(installer: &Installer, docker: &Docker, image: &str, file: &str, said: &Said<'_>) -> bool {
    let copied = said.step("Copying the backup to the server", "Kopiere die Sicherung auf den Server", async {
        // One of the folder's own, whatever the page or the server says.
        ensure!(Path::new(file).file_name() == Some(OsStr::new(file)), "{file} is no file of that folder");
        let whole = std::fs::File::open(installer.backups().join(file))?;
        let mount = format!("type=volume,source={VOLUME},target=/tilee");
        let unpacks = format!("rm -rf {GIVEN} && mkdir -m 700 {GIVEN} && exec tar -x --no-same-owner -C {GIVEN} -f -");
        let args = [
            "run",
            "--rm",
            "--interactive",
            "--network",
            "none",
            "--log-driver",
            "none",
            "--pull",
            "never",
            "--mount",
            &mount,
            "--workdir",
            "/tilee",
            "--entrypoint",
            "sh",
            image,
            "-c",
            &unpacks,
        ];
        let ended = docker.command(&args).stdin(Stdio::from(whole)).stdout(Stdio::null()).stderr(Stdio::piped()).spawn()?.wait_with_output().await?;
        ensure!(ended.status.success(), "{}", computer::last_lines(&ended.stderr));
        Ok(())
    });
    copied.await.is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_no_event_is_shown_as_it_is() {
        assert_eq!(event("{\"type\":\"done\"}\n"), Some(Event::Done));
        assert_eq!(event("docker: no such image\r\n"), Some(Event::Output { text: "docker: no such image".to_owned() }));
        assert_eq!(event("42"), Some(Event::Output { text: "42".to_owned() }));
        assert_eq!(event(" \n"), None);
    }

    #[test]
    fn a_folder_goes_with_its_work() {
        let folder = Folder::new().unwrap();
        let place = folder.0.clone();
        std::fs::write(place.join("file"), "").unwrap();
        drop(folder);
        assert!(!place.exists());
        assert_eq!(random().len(), 32);
    }
}
