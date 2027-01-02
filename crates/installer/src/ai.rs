//! This computer as the server's AI. The program `tilee-ai` (crates/ai) does all of it, and a release has it for each system:
//! it is fetched when somebody wants that, says which open models fit this computer, and once the server runs it is given the
//! code by which it connects. From then on it goes on by itself, without the installer, which keeps what it fetched so that
//! another model of those that are here can be chosen without a connection.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use tilee_setup::{ELSEWHERE, Fits, ForAi, Looking, Looks};

use crate::computer::{Computer, System, command, last_lines};
use crate::setup::{Folder, NoConnection, Said, downloads};

/// Where a release has its files, each version below its own tag.
const RELEASES: &str = "https://github.com/andretheile/tilee/releases/download";

fn gigabytes(model: &Fits, german: bool) -> String {
    let said = format!("{:.1} GB", model.bytes as f64 / 1e9);
    if german { said.replace('.', ",") } else { said }
}

/// What it takes to have this model here, in both languages.
fn takes(model: &Fits) -> (String, String) {
    if model.here {
        ("already on this computer".to_owned(), "schon auf diesem Rechner".to_owned())
    } else {
        (format!("{} to download", gigabytes(model, false)), format!("{} zum Herunterladen", gigabytes(model, true)))
    }
}

/// `tilee-ai`, once it was needed.
pub struct Ai<'a> {
    computer: &'a Computer,
    /// With a folder for what it says, which goes with the round.
    fetched: Option<(PathBuf, Folder)>,
    /// What was chosen.
    model: Option<Fits>,
}

impl<'a> Ai<'a> {
    pub fn new(computer: &'a Computer) -> Self {
        Self { computer, fetched: None, model: None }
    }

    /// Does what the server's program needs done here, and gives back the answer: something, or nothing when it was not wanted
    /// or did not work, which was said.
    pub async fn answer(&mut self, wanted: ForAi, said: &Said<'_>) -> String {
        let done = match wanted {
            ForAi::Choose { version } => self.choose(&version, said).await,
            ForAi::Offer { version, of } => self.offer(&version, of == "chat", said).await,
            ForAi::Connect { version, model, code } => self.connect(&version, &model, &code, said).await,
            ForAi::Remove { version, server } => self.remove(&version, &server, said).await,
            ForAi::Unknown => None,
        };
        done.unwrap_or_default()
    }

    /// Has the person choose a model that this computer can run. Nothing of it is fetched before.
    async fn choose(&mut self, version: &str, said: &Said<'_>) -> Option<String> {
        loop {
            let looks = said.step("Checking this computer's graphics card", "Prüfe die Grafikkarte dieses Rechners", self.looks(version, said)).await?;
            if looks.offline && looks.models.is_empty() {
                said.say(
                    "A new model has to be downloaded, and there is no internet connection right now. Nothing was changed.",
                    "Ein neues Modell muss erst heruntergeladen werden, und gerade gibt es keine Internetverbindung. Es wurde nichts geändert.",
                );
                return None;
            }
            let Some(card) = looks.card else {
                said.say(
                    "This computer has no graphics card that can run a model. It needs one with 8 GB, or a Mac with an M chip and 16 GB. Another computer can become the AI later. You set that up on the page, in Settings, Server AI.",
                    "Dieser Rechner hat keine Grafikkarte, auf der ein Modell läuft. Nötig ist eine mit 8 GB oder ein Mac mit M-Chip und 16 GB. Ein anderer Rechner kann später die KI werden. Das richtest du auf der Seite ein, in den Einstellungen unter Server AI.",
                );
                return None;
            };
            if looks.models.is_empty() {
                said.say(
                    &format!("{card} has too little free memory for a model right now. Close other programs that use it, such as a game."),
                    &format!("{card} hat gerade zu wenig freien Speicher für ein Modell. Beende andere Programme, die ihn benutzen, etwa ein Spiel."),
                );
                if said
                    .choose("How do you want to go on?", "Wie möchtest du weitermachen?", &[("Check again", "Noch einmal prüfen"), ("Go on without it", "Ohne weitermachen")])
                    .await
                    == 1
                {
                    continue;
                }
                return None;
            }
            if let Some(server) = &looks.serves {
                said.say(
                    &format!("This computer is already the AI of {server}. Your choice here replaces that."),
                    &format!("Dieser Rechner ist schon die KI von {server}. Deine Wahl hier ersetzt das."),
                );
            }
            if looks.slow {
                said.say(
                    &format!("{card} is part of this computer's processor. A model can run on it, but each answer takes minutes."),
                    &format!("{card} ist Teil des Prozessors dieses Rechners. Ein Modell läuft darauf, aber jede Antwort dauert Minuten."),
                );
            }
            if looks.offline {
                said.say(
                    "There is no internet connection right now. So you can choose only a model that is already on this computer.",
                    "Gerade gibt es keine Internetverbindung. Du kannst deshalb nur ein Modell wählen, das schon auf diesem Rechner ist.",
                );
            }
            let mut answers = Vec::new();
            for (n, model) in looks.models.iter().enumerate() {
                let (en, de) = takes(model);
                // Without a connection a better one may be missing from these.
                let is_best = n == 0 && !looks.slow && !looks.offline;
                answers.push((
                    format!("{}: {en}{}", model.name, if is_best { ". Recommended: the best one that fits" } else { "" }),
                    format!("{}: {de}{}", model.name, if is_best { ". Empfohlen: das beste, das passt" } else { "" }),
                ));
            }
            answers.push(("None: go on without it".to_owned(), "Keins: ohne weitermachen".to_owned()));
            let answers: Vec<_> = answers.iter().map(|(en, de)| (en.as_str(), de.as_str())).collect();
            let question = (format!("Which open model should run on {card}?"), format!("Welches offene Modell soll auf {card} laufen?"));
            let chosen = said.choose(&question.0, &question.1, &answers).await;
            self.model = chosen.checked_sub(1).and_then(|chosen| looks.models.get(chosen)).cloned();
            return self.model.as_ref().map(|model| model.name.clone());
        }
    }

    /// The same while the server is set up: one question whether this computer is to be the AI, with the model that fits it
    /// best. Nobody is asked where no model runs. In the plain chat alone (`is_chat`) nobody has an AI of their own.
    async fn offer(&mut self, version: &str, is_chat: bool, said: &Said<'_>) -> Option<String> {
        let Some(looks) = said.step("Checking whether this computer can be the AI", "Prüfe, ob dieser Rechner die KI sein kann", self.looks(version, said)).await else {
            said.say(
                "The setup goes on without that. You can try again later here, under “AI”.",
                "Das Einrichten geht ohne das weiter. Du kannst es später hier unter „KI“ noch einmal versuchen.",
            );
            return None;
        };
        let (Some(card), Some(best), false) = (&looks.card, looks.models.first(), looks.slow) else {
            if is_chat {
                said.say(
                    "This computer has no graphics card with enough free memory for a model. You choose another computer or a paid model later. That is on the page, in Settings, Server AI.",
                    "Dieser Rechner hat keine Grafikkarte mit genug freiem Speicher für ein Modell. Du wählst später einen anderen Rechner oder ein bezahltes Modell. Das geht auf der Seite, in den Einstellungen unter Server AI.",
                );
            } else {
                said.say(
                    "This computer has no graphics card with enough free memory for a model. Everybody connects their own AI on the page. Another computer can become the AI later, there in Settings, Server AI.",
                    "Dieser Rechner hat keine Grafikkarte mit genug freiem Speicher für ein Modell. Alle verbinden auf der Seite ihre eigene KI. Ein anderer Rechner kann später die KI werden, dort in den Einstellungen unter Server AI.",
                );
            }
            return None;
        };
        if let Some(server) = &looks.serves {
            said.say(
                &format!("This computer is already the AI of {server}. That ends if you choose it here."),
                &format!("Dieser Rechner ist schon die KI von {server}. Das endet, wenn du ihn hier wählst."),
            );
        }
        let (en, de) = takes(best);
        let own = (
            format!("This computer's own (recommended): the open model {} on {card}, {en}. Nobody needs a subscription or a key. No AI company sees what people write.", best.name),
            format!(
                "Die eigene dieses Rechners (empfohlen): das offene Modell {} auf {card}, {de}. Niemand braucht ein Abo oder einen Schlüssel. Keine KI-Firma sieht, was ihr schreibt.",
                best.name
            ),
        );
        let other = if is_chat {
            (
                "Another one: you choose it later on the page, such as a paid model of a provider.",
                "Eine andere: Du wählst sie später auf der Seite, etwa ein bezahltes Modell eines Anbieters.",
            )
        } else {
            (
                "Everybody uses their own: each person connects it on the page, such as Claude or ChatGPT.",
                "Alle nehmen ihre eigene: Jede Person verbindet sie auf der Seite, etwa Claude oder ChatGPT.",
            )
        };
        let mut answers = vec![(own.0.as_str(), own.1.as_str()), other];
        if looks.models.len() > 1 {
            answers.push((
                "This computer's own, with another model: smaller models answer faster but know less.",
                "Die eigene dieses Rechners, mit einem anderen Modell: Kleinere Modelle antworten schneller, wissen aber weniger.",
            ));
        }
        match said.choose("Which AI should people use here?", "Welche KI sollen hier alle benutzen?", &answers).await {
            1 => {
                self.model = Some(best.clone());
                Some(best.name.clone())
            }
            3 => self.choose(version, said).await,
            _ => None,
        }
    }

    async fn looks(&mut self, version: &str, said: &Said<'_>) -> Result<Looks> {
        let said = self.runs(version, &["looks"], said).await?;
        let mut looks: Looks = serde_json::from_str(said.lines().last().unwrap_or_default()).context("tilee-ai said something else")?;
        if looks.offline {
            looks.models.retain(|model| model.here);
        }
        Ok(looks)
    }

    /// Has the program connect to the server, which then goes on by itself.
    async fn connect(&mut self, version: &str, model: &str, code: &str, said: &Said<'_>) -> Option<String> {
        let arguments = [code, "--model", model, "--in-background"];
        let connects = self.runs(version, &arguments, said);
        said.step("Setting up this computer as the AI", "Richte diesen Rechner als KI ein", connects).await?;
        let chosen = self.model.as_ref().filter(|chosen| chosen.name == model);
        if chosen.is_some_and(|model| model.here) {
            said.say(
                "This computer is now the server's AI. It can answer once the model is loaded, which takes a few minutes at most. The AI starts whenever you sign in to this computer.",
                "Dieser Rechner ist jetzt die KI des Servers. Er antwortet, sobald das Modell geladen ist. Das dauert höchstens ein paar Minuten. Die KI startet jedes Mal, wenn du dich an diesem Rechner anmeldest.",
            );
        } else {
            let (en, de) = chosen.map(|model| (format!(" ({})", gigabytes(model, false)), format!(" ({})", gigabytes(model, true)))).unwrap_or_default();
            said.say(
                &format!("This computer is now the server's AI. It downloads the model{en} by itself and can answer after that. The AI starts whenever you sign in to this computer."),
                &format!("Dieser Rechner ist jetzt die KI des Servers. Er holt das Modell{de} von selbst und antwortet, sobald es da ist. Die KI startet jedes Mal, wenn du dich an diesem Rechner anmeldest."),
            );
        }
        if self.computer.system == System::Windows {
            said.say("Its window “Tilee AI” in the taskbar shows the progress. Leave it open.", "Ihr Fenster „Tilee AI“ in der Taskleiste zeigt, wie weit sie ist. Lass es offen.");
        }
        Some("y".to_owned())
    }

    async fn remove(&mut self, version: &str, server: &str, said: &Said<'_>) -> Option<String> {
        let serves = said.step("Checking whether this computer is the AI", "Prüfe, ob dieser Rechner die KI ist", self.runs(version, &["serves"], said)).await?;
        if serves.trim() != server {
            return Some(ELSEWHERE.to_owned());
        }
        let removes = self.runs(version, &["remove"], said);
        said.step("Deleting the model from this computer", "Lösche das Modell von diesem Rechner", removes).await?;
        if let Err(why) = self.computer.forgets_ai() {
            eprintln!("tilee-server: the program of the AI stays here: {why:#}");
        }
        Some("y".to_owned())
    }

    /// Runs `tilee-ai` of the server's version, and gives back what it said.
    async fn runs(&mut self, version: &str, arguments: &[&str], said: &Said<'_>) -> Result<String> {
        if self.fetched.is_none() {
            self.fetched = Some(self.fetch(version, said).await?);
        }
        let (program, folder) = self.fetched.as_ref().context("it was fetched")?;
        // Into files, not into pipes: the program that it leaves behind may hold those open, and this would wait for their end.
        let [says, complains] = ["said", "complained"].map(|name| folder.path().join(name));
        let mut runs = command(program);
        runs.args(arguments).stdin(Stdio::null()).stdout(std::fs::File::create(&says)?).stderr(std::fs::File::create(&complains)?).kill_on_drop(true);
        let (mut runs, mut shown) = (runs.spawn().context("tilee-ai")?, None);
        let ended = loop {
            if let Ok(ended) = tokio::time::timeout(Duration::from_millis(500), runs.wait()).await {
                break ended.context("tilee-ai")?;
            }
            let does = std::fs::read_to_string(&says).unwrap_or_default().lines().rev().find_map(|line| serde_json::from_str::<Looking>(line).ok());
            if does != shown {
                shown = does;
                shows(does, said);
            }
        };
        if !ended.success() {
            bail!("{}", last_lines(&std::fs::read(&complains)?));
        }
        Ok(String::from_utf8_lossy(&std::fs::read(&says)?).into_owned())
    }

    async fn fetch(&self, version: &str, said: &Said<'_>) -> Result<(PathBuf, Folder)> {
        let folder = Folder::new().context("a folder for it")?;
        if let Some(named) = &self.computer.named_ai {
            return Ok((named.clone(), folder));
        }
        let name = self.computer.ai().context("there is no tilee-ai for this kind of computer")?;
        if version.is_empty() || !version.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c)) {
            bail!("no version: {version:?}");
        }
        let all = self.computer.folder_of_ai();
        let program = all.join(version).join(name);
        if program.is_file() {
            return Ok((program, folder));
        }
        let new = folder.path().join(name);
        if let Err(why) = downloads(&format!("{RELEASES}/v{version}/{name}"), &new, |megabytes| fetches(&megabytes.to_string(), &megabytes.to_string(), said)).await {
            // One of another version still knows the models that are here.
            let before = versions(&all).into_iter().map(|version| version.join(name)).find(|program| program.is_file());
            return before.filter(|_| why.is::<NoConnection>()).map(|before| (before, folder)).ok_or(why);
        }
        may_run(&new)?;
        keeps(&new, &program).with_context(|| program.display().to_string())?;
        for other in versions(&all).iter().filter(|other| !program.starts_with(other)) {
            let _ = std::fs::remove_dir_all(other);
        }
        Ok((program, folder))
    }
}

/// Shows what `tilee-ai` does while it looks at this computer, which can take a while the first time.
fn shows(does: Option<Looking>, said: &Said<'_>) {
    match does {
        Some(Looking::Fetches { bytes, of }) => {
            let [here, all] = [bytes, of].map(|bytes| bytes / 1_000_000);
            fetches(&format!("{here} of {all}"), &format!("{here} von {all}"), said);
        }
        Some(Looking::Asks) => said.far("Looking for a graphics card", "Suche eine Grafikkarte"),
        Some(Looking::Unknown) | None => {}
    }
}

fn fetches(megabytes: &str, megabytes_in_german: &str, said: &Said<'_>) {
    said.far(&format!("Downloading the program for it: {megabytes} MB"), &format!("Hole das Programm dafür: {megabytes_in_german} MB"));
}

/// The folders in this one, each with the program of one version.
fn versions(all: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(all).into_iter().flatten().filter_map(|entry| Some(entry.ok()?.path())).collect()
}

/// Puts a program where it stays, all of it or nothing. That may be on another disk.
fn keeps(program: &Path, to: &Path) -> Result<()> {
    std::fs::create_dir_all(to.parent().context("a folder")?)?;
    let part = to.with_extension("part");
    std::fs::copy(program, &part)?;
    Ok(std::fs::rename(&part, to)?)
}

impl Computer {
    /// Where `tilee-ai` stays once it was fetched.
    fn folder_of_ai(&self) -> PathBuf {
        self.running().with_file_name("ai")
    }

    /// Deletes it, if it is there.
    pub(crate) fn forgets_ai(&self) -> Result<()> {
        match std::fs::remove_dir_all(self.folder_of_ai()) {
            Err(why) if why.kind() != std::io::ErrorKind::NotFound => Err(why.into()),
            _ => Ok(()),
        }
    }
}

#[cfg_attr(not(unix), allow(clippy::unnecessary_wraps, unused_variables, reason = "Windows has no such right"))]
fn may_run(program: &Path) -> Result<()> {
    #[cfg(unix)]
    std::fs::set_permissions(program, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(())
}
