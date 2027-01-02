//! This computer as the server's AI. The program `tilee-ai` (crates/ai) does all of it, and a release has it for each system:
//! it is fetched when somebody wants that, says which open models fit this computer, and once the server runs it is given the
//! code by which it connects. From then on it goes on by itself, without the installer.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use anyhow::{Context as _, Result, bail};
use tilee_setup::{ELSEWHERE, Fits, ForAi, Looks};

use crate::computer::{Computer, System, command, last_lines};
use crate::setup::{Folder, Said, download};

/// Where a release has its files, each version below its own tag.
const RELEASES: &str = "https://github.com/andretheile/tilee/releases/download";

fn gigabytes(model: &Fits, german: bool) -> String {
    let said = format!("{:.1} GB", model.bytes as f64 / 1e9);
    if german { said.replace('.', ",") } else { said }
}

/// `tilee-ai`, once it was needed.
pub struct Ai<'a> {
    computer: &'a Computer,
    /// With the folder it was fetched to, which goes with the round.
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
            let gb = looks.models.iter().map(|model| (gigabytes(model, false), gigabytes(model, true))).collect::<Vec<_>>();
            let mut answers = Vec::new();
            for (n, (model, (en, de))) in looks.models.iter().zip(&gb).enumerate() {
                let is_best = n == 0 && !looks.slow;
                answers.push((
                    format!("{}: {en} to download{}", model.name, if is_best { ". Recommended: the best one that fits" } else { "" }),
                    format!("{}: {de} zum Herunterladen{}", model.name, if is_best { ". Empfohlen: das beste, das passt" } else { "" }),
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
        let own = (
            format!(
                "This computer's own (recommended): the open model {} on {card}, {} to download. Nobody needs a subscription or a key. No AI company sees what people write.",
                best.name,
                gigabytes(best, false)
            ),
            format!(
                "Die eigene dieses Rechners (empfohlen): das offene Modell {} auf {card}, {} zum Herunterladen. Niemand braucht ein Abo oder einen Schlüssel. Keine KI-Firma sieht, was ihr schreibt.",
                best.name,
                gigabytes(best, true)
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
        serde_json::from_str(said.lines().last().unwrap_or_default()).context("tilee-ai said something else")
    }

    /// Has the program connect to the server, which then goes on by itself.
    async fn connect(&mut self, version: &str, model: &str, code: &str, said: &Said<'_>) -> Option<String> {
        let arguments = [code, "--model", model, "--in-background"];
        let connects = self.runs(version, &arguments, said);
        said.step("Setting up this computer as the AI", "Richte diesen Rechner als KI ein", connects).await?;
        let size = self.model.as_ref().filter(|chosen| chosen.name == model);
        let (en, de) = size.map(|model| (format!(" ({})", gigabytes(model, false)), format!(" ({})", gigabytes(model, true)))).unwrap_or_default();
        said.say(
            &format!("This computer is now the server's AI. It downloads the model{en} by itself and can answer after that. The AI starts whenever you sign in to this computer."),
            &format!("Dieser Rechner ist jetzt die KI des Servers. Er holt das Modell{de} von selbst und antwortet, sobald es da ist. Die KI startet jedes Mal, wenn du dich an diesem Rechner anmeldest."),
        );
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
        if !runs.status().await.context("tilee-ai")?.success() {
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
        let program = folder.path().join(name);
        download(said.talk, &format!("{RELEASES}/v{version}/{name}"), &program).await?;
        may_run(&program)?;
        Ok((program, folder))
    }
}

#[cfg_attr(not(unix), allow(clippy::unnecessary_wraps, unused_variables, reason = "Windows has no such right"))]
fn may_run(program: &Path) -> Result<()> {
    #[cfg(unix)]
    std::fs::set_permissions(program, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(())
}
