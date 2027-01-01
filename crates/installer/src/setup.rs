//! One round: Docker is there or gets there, then the ready server's program says and asks what it has to.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use serde_json::json;
use tilee_setup::{Event, Question};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::Child;
use tokio::sync::mpsc;

use crate::ai::Ai;
use crate::computer::{self, Computer, Docker, Found, Installed, System};
use crate::official::{self, Unsigned};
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
                self.talk.tell(Event::Failed { text: format!("{why:#}") });
                None
            }
        }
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
        let is_ready = task.does != "docker"
            || task.with.is_empty()
            || said.step("Having Docker start in the background", "Lasse Docker im Hintergrund starten", installer.computer.keeps_docker_in_background()).await.is_some();
        let docker = if is_ready { docker(&installer.computer, &said).await } else { None };
        let ended = match docker {
            Some(_) if task.does == "docker" => {
                if !task.with.is_empty() {
                    said.say(
                        "Docker starts by itself from now on when you sign in to this computer, and its window stays closed.",
                        "Docker startet ab jetzt von selbst, wenn du dich an diesem Rechner anmeldest, und sein Fenster bleibt zu.",
                    );
                }
                Ended::With(0)
            }
            Some(docker) => {
                let had_tilee = docker.has_tilee().await;
                let ended = server(installer, &docker, task, &said, had_tilee == Some(true)).await;
                if docker.has_tilee().await == Some(true) && !installer.is_kept.swap(true, Ordering::Relaxed) {
                    stays(&installer.computer, &said, had_tilee != Some(true)).await;
                }
                ended
            }
            None => Ended::With(1),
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

/// There is something to look after from now on, so whoever wants to do that has to find this program again.
async fn stays(computer: &Computer, said: &Said<'_>, is_new: bool) {
    match computer.keeps_program().await {
        Ok(true) => said.say(
            "Tilee Server is in your Start menu from now on. Open it there to invite somebody, update or change something.",
            "Tilee Server steht ab jetzt in deinem Startmenü. Öffne es dort, um jemanden einzuladen, zu aktualisieren oder etwas zu ändern.",
        ),
        Ok(false) if is_new && computer.system == System::Mac => said.say(
            "Open Tilee Server again whenever you want to invite somebody, update or change something.",
            "Öffne Tilee Server wieder, wenn du jemanden einladen, aktualisieren oder etwas ändern willst.",
        ),
        Ok(false) => {}
        // It works without that, from the file that was downloaded.
        Err(why) => eprintln!("tilee-server: the Start menu: {why:#}"),
    }
}

/// Docker, answering; None when it did not get that far, which was said.
async fn docker(computer: &Computer, said: &Said<'_>) -> Option<Docker> {
    loop {
        match computer.docker().await {
            Found::Ready(docker) => return Some(docker),
            Found::Nothing => install(computer, said).await?,
            Found::NotAllowed(_) => {
                said.say(
                    "Docker runs on this computer, and your account may not use it. Your computer can allow it; it asks for your password. Whoever may use Docker can do as much here as an administrator.",
                    "Docker läuft auf diesem Rechner, aber dein Konto darf es nicht benutzen. Dein Rechner kann es erlauben; er fragt nach deinem Passwort. Wer Docker benutzen darf, kann hier so viel wie ein Administrator.",
                );
                said.choose("Allow it?", "Erlauben?", &[("Allow it", "Erlauben")]).await;
                said.step("Allowing it", "Erlaube es", computer.allow()).await?;
            }
            Found::Stopped(_) if computer.can_start() => {
                if computer.system != System::Linux {
                    said.say(
                        "If a window of Docker's own opens meanwhile, close it: you need no account there, and it goes on here.",
                        "Geht zwischendurch ein eigenes Fenster von Docker auf, dann schließe es: Ein Konto brauchst du dort nicht, und weiter geht es hier.",
                    );
                }
                let started = said.step("Starting Docker (the first time this takes some minutes)", "Starte Docker (das erste Mal dauert ein paar Minuten)", start(computer)).await;
                if started.is_none() && !not_started(computer, said).await {
                    return None;
                }
            }
            Found::Stopped(_) => {
                said.say(
                    "Docker is on this computer and does not run. Start it, then go on here.",
                    "Docker ist auf diesem Rechner, läuft aber nicht. Starte es und mach dann hier weiter.",
                );
                said.choose("Does Docker run now?", "Läuft Docker jetzt?", &[("Go on", "Weiter")]).await;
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

/// Whether to try once more.
async fn not_started(computer: &Computer, said: &Said<'_>) -> bool {
    let (english, german) = match computer.system {
        System::Windows => (
            "Docker was started and does not answer. Open Docker Desktop and see what it says there: often the computer wants a restart, or “virtualisation” has to be switched on in its firmware (BIOS).",
            "Docker wurde gestartet, antwortet aber nicht. Öffne Docker Desktop und sieh nach, was dort steht: Oft möchte der Rechner einen Neustart, oder in seiner Firmware (BIOS) muss die „Virtualisierung“ eingeschaltet werden.",
        ),
        System::Mac => (
            "Docker was started and does not answer. Open Docker Desktop and see what it says there. Often a restart of the computer helps.",
            "Docker wurde gestartet, antwortet aber nicht. Öffne Docker Desktop und sieh nach, was dort steht. Oft hilft ein Neustart des Rechners.",
        ),
        System::Linux => (
            "Docker does not start. Often a restart of the computer helps. In a terminal, “systemctl status docker” says what is in its way.",
            "Docker startet nicht. Oft hilft ein Neustart des Rechners. Im Terminal sagt „systemctl status docker“, woran es liegt.",
        ),
    };
    said.say(english, german);
    if computer.system != System::Windows {
        return said.choose("How do you want to go on?", "Wie möchtest du weitermachen?", &[("Try again", "Noch einmal versuchen"), ("Stop here", "Hier aufhören")]).await == 1;
    }
    let answers = [
        ("Try again", "Noch einmal versuchen"),
        ("Restart the computer, then go on by itself", "Rechner neu starten, danach geht es von selbst weiter"),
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

async fn restart(computer: &Computer, said: &Said<'_>) {
    if said.step("Restarting the computer", "Starte den Rechner neu", computer.restart()).await.is_some() {
        said.say("Sign in again afterwards: this page opens by itself.", "Melde dich danach wieder an: Diese Seite öffnet sich von selbst.");
    }
}

async fn install(computer: &Computer, said: &Said<'_>) -> Option<()> {
    if computer.system == System::Linux {
        said.say(
            "Tilee runs inside Docker, an open-source program that keeps it apart from the rest of this computer, and Docker is not here yet. It can be installed for you now, from docker.com. Your computer asks for your password. Your account may then use Docker, which is as much as an administrator can do here.",
            "Tilee läuft in Docker, einem quelloffenen Programm, das es vom Rest dieses Rechners trennt, und Docker ist hier noch nicht. Es lässt sich jetzt für dich installieren, von docker.com. Dein Rechner fragt nach deinem Passwort. Dein Konto darf Docker danach benutzen, und das ist hier so viel, wie ein Administrator kann.",
        );
    } else {
        said.say(
            &format!("Tilee runs inside Docker, a program that keeps it apart from the rest of this computer. It is installed for you now, from docker.com (about 1 GB), and starts with this computer from then on. It is free for yourself, for learning and for small businesses; by installing it you accept its terms: {TERMS} Next, your computer asks whether that is allowed, or for your password. You need no account with Docker."),
            &format!("Tilee läuft in Docker, einem Programm, das es vom Rest dieses Rechners trennt. Es wird jetzt für dich installiert, von docker.com (etwa 1 GB), und startet dann immer mit diesem Rechner. Es ist kostenlos für dich selbst, zum Lernen und für kleine Unternehmen; mit dem Installieren nimmst du seine Bedingungen an: {TERMS} Als Nächstes fragt dein Rechner, ob das erlaubt ist, oder nach deinem Passwort. Ein Konto bei Docker brauchst du nicht."),
        );
    }
    let answers = [("Install Docker", "Docker installieren"), ("I install it myself", "Ich installiere es selbst")];
    if said.choose("Install Docker?", "Docker installieren?", &answers).await != 1 {
        said.say("How it is done is told at https://docs.docker.com/get-started/get-docker/ .", "Wie das geht, steht unter https://docs.docker.com/get-started/get-docker/ .");
        said.choose("Is Docker there now?", "Ist Docker jetzt da?", &[("Go on", "Weiter")]).await;
        return Some(());
    }
    let folder = Folder::new()?;
    let name = match computer.system {
        System::Mac => "Docker.dmg",
        System::Windows => "Docker Desktop Installer.exe",
        System::Linux => "get-docker.sh",
    };
    let file = folder.0.join(name);
    said.step("Fetching Docker", "Hole Docker", download(said.talk, computer.download(), &file)).await?;
    let installed = said
        .step(
            "Installing Docker (look out for a window of your computer that asks for your leave)",
            "Installiere Docker (achte auf ein Fenster deines Rechners, das um Erlaubnis fragt)",
            computer.install(&file),
        )
        .await?;
    // Without it Docker shows its own window, which can be closed.
    if let Ok(Err(why)) = tokio::time::timeout(Duration::from_secs(10), computer.quiets_docker()).await {
        eprintln!("tilee-server: Docker's settings: {why:#}");
    }
    match installed {
        Installed::Yes => Some(()),
        Installed::AfterRestart => {
            said.say(
                "Docker is installed. The computer has to be restarted once, then it goes on here.",
                "Docker ist installiert. Der Rechner muss einmal neu starten, dann geht es hier weiter.",
            );
            let answers = [("Restart now", "Jetzt neu starten"), ("I restart it later, and open this again then", "Ich starte ihn später neu und öffne das hier dann wieder")];
            if said.choose("Save what is open elsewhere first.", "Speichere erst, was sonst noch offen ist.", &answers).await == 1 {
                restart(computer, said).await;
            }
            None
        }
    }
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

/// Fetches a file and says how much of it is there.
pub(crate) async fn download(talk: &Talk, address: &str, file: &Path) -> Result<()> {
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
            talk.tell(json!({ "type": "progress", "text": format!("{there} MB") }));
        }
    };
    if !ended.success() {
        let mut said = Vec::new();
        if let Some(complaint) = &mut complaint {
            complaint.read_to_end(&mut said).await?;
        }
        bail!("{}", computer::last_lines(&said));
    }
    Ok(())
}

/// The ready server's program from its start to its end.
async fn server(installer: &Installer, docker: &Docker, task: &Task, said: &Said<'_>, had_tilee: bool) -> Ended {
    let image = image();
    // One that is here may be of an earlier release: it would set up that one, and lacks what came since.
    if !installer.has_newest(docker).await {
        // Without a connection it still looks after a Tilee that is here.
        let is_enough = had_tilee && docker.has_image(&image).await;
        let is_unsigned = AtomicBool::new(false);
        let fetches = async {
            let fetched = installer.fetches_newest(docker).await;
            is_unsigned.store(fetched.as_ref().is_err_and(|why| why.is::<Unsigned>()), Ordering::Relaxed);
            match fetched {
                Err(_) if is_enough => Ok(false),
                fetched => fetched.map(|()| true),
            }
        };
        match said.step("Fetching the newest setup", "Hole die neueste Einrichtung", fetches).await {
            Some(true) => {}
            Some(false) if is_unsigned.load(Ordering::Relaxed) => said.say(
                "Its signature is not good, or could not be checked. The one that is here goes on.",
                "Ihre Unterschrift stimmt nicht oder ließ sich nicht prüfen. Die vorhandene macht weiter.",
            ),
            Some(false) => said.say("It cannot be fetched now. The one that is here goes on.", "Sie lässt sich gerade nicht holen. Die vorhandene macht weiter."),
            None => {
                if is_unsigned.load(Ordering::Relaxed) {
                    said.stop(
                        "The signature of the setup is not good, or could not be checked. So it was not started.",
                        "Die Unterschrift der Einrichtung stimmt nicht oder ließ sich nicht prüfen. Deshalb wurde sie nicht gestartet.",
                    );
                } else {
                    said.stop("Is this computer connected to the internet?", "Ist dieser Rechner mit dem Internet verbunden?");
                }
                return Ended::With(1);
            }
        }
    }
    match speak(installer, docker, &image, task, said).await {
        Ok(ended) => ended,
        Err(why) => {
            said.talk.tell(Event::Stop { text: format!("{why:#}") });
            Ended::With(1)
        }
    }
}

/// Starts the ready server's program with these words behind it. It speaks this language, "de" or "en"; with "" the one that
/// it spoke last.
pub(crate) async fn starts_program(installer: &Installer, docker: &Docker, language: &str, words: &[&str]) -> Result<Child> {
    let image = image();
    let socket = format!("{}:/var/run/docker.sock", docker.socket(installer.computer.system).await);
    let language = format!("TILEE_LANGUAGE={language}");
    let address = format!("TILEE_ADDRESS={}", computer::address_at_home().unwrap_or_default());
    // For whoever tries images of their own: scripts/server says what it does.
    let images = format!("TILEE_IMAGES={}", std::env::var("TILEE_IMAGES").unwrap_or_default());
    // An older image does not know this one, and never asks for it.
    let computer = &installer.computer;
    let on = |on: bool| if on { "1" } else { "" };
    let brings_ai = format!("TILEE_BRINGS_AI={}", on(computer.brings_ai()));
    let person = format!("TILEE_PERSON={}", computer.name_of_person());
    // Where it does not, the page offers to change that (panels.js), if Docker's settings are there.
    let desktop = computer.desktop_starts().await;
    let starts = format!("TILEE_DOCKER_STARTS={}", on(desktop.is_some() || computer.docker_starts(desktop)));
    let env = ["TILEE_TALK=1", &language, &address, &images, &brings_ai, &person, &starts];
    // Never by its name from a registry: this one is here, or it is not the one that was checked.
    let mut args = vec!["run", "--rm", "--interactive", "--pull", "never", "--log-driver", "none", "--volume", &socket];
    args.extend(env.iter().flat_map(|setting| ["--env", setting]));
    args.push(&image);
    args.extend(words);
    docker.command(&args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().context("docker")
}

async fn speak(installer: &Installer, docker: &Docker, image: &str, task: &Task, said: &Said<'_>) -> Result<Ended> {
    let words: Vec<&str> = std::iter::once(&task.does).filter(|does| !does.is_empty()).chain(&task.with).map(String::as_str).collect();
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
            Question::Ai(wanted) => {
                said.leads_back.store(asked_before, Ordering::Relaxed);
                let answer = ai.answer(wanted, said).await;
                (!said.went_back.load(Ordering::Relaxed)).then_some(answer)
            }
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
        // What is left goes once nobody holds it.
        let images = [image, official::PUBLISHED, "board-server:latest"];
        let is_done = said.step("Clearing up", "Räume auf", docker.forgets(&images)).await.is_some();
        return Ok(if is_done { Ended::Gone } else { Ended::With(1) });
    }
    if is_newer {
        said.stop(
            "Your Tilee is newer than this program and asks something that it does not know. Download Tilee Server again: https://tilee.app/selfhost",
            "Dein Tilee ist neuer als dieses Programm und fragt etwas, das es nicht kennt. Lade Tilee Server noch einmal herunter: https://tilee.app/selfhost",
        );
        return Ok(Ended::With(1));
    }
    Ok(if answers.is_some() { Ended::With(code) } else { Ended::Back })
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
    let copied = said.step("Putting the backup into your folder", "Lege die Sicherung in deinen Ordner", async {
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
