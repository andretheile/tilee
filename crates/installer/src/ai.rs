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
            let looks = said.step("Looking at this computer's graphics card", "Sehe mir die Grafikkarte dieses Rechners an", self.looks(version, said)).await?;
            let Some(card) = looks.card else {
                said.say(
                    "This computer has no graphics card that can run a model. It takes one with 8 GB, or a Mac with an M chip and 16 GB. It goes on without: another computer can become the AI later, on the page in Settings, Server AI.",
                    "Dieser Rechner hat keine Grafikkarte, auf der ein Modell läuft. Nötig ist eine mit 8 GB oder ein Mac mit M-Chip und 16 GB. Es geht ohne weiter: Ein anderer Rechner kann später die KI werden, auf der Seite in den Einstellungen unter Server AI.",
                );
                return None;
            };
            if looks.models.is_empty() {
                said.say(
                    &format!("{card} has too little free memory for a model just now. If another program uses it, such as a game, close that."),
                    &format!("{card} hat gerade zu wenig freien Speicher für ein Modell. Benutzt ihn ein anderes Programm, etwa ein Spiel, dann beende es."),
                );
                if said.choose("How do you want to go on?", "Wie möchtest du weitermachen?", &[("Look again", "Noch einmal nachsehen"), ("Without it", "Ohne")]).await == 1 {
                    continue;
                }
                return None;
            }
            if let Some(server) = &looks.serves {
                said.say(
                    &format!("This computer is the AI of {server} now. What you choose here takes the place of that."),
                    &format!("Dieser Rechner ist jetzt die KI von {server}. Was du hier wählst, tritt an deren Stelle."),
                );
            }
            if looks.slow {
                said.say(
                    &format!("{card} is part of this computer's processor. A model runs on it, but an answer takes minutes."),
                    &format!("{card} ist Teil des Prozessors dieses Rechners. Ein Modell läuft darauf, aber eine Antwort dauert Minuten."),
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
        let Some(looks) = said.step("Looking whether this computer can be the AI, too", "Sehe nach, ob dieser Rechner auch die KI sein kann", self.looks(version, said)).await
        else {
            said.say(
                "It goes on without that. You can try it again later here, under “AI”.",
                "Es geht ohne das weiter. Du kannst es später hier noch einmal versuchen, unter „KI“.",
            );
            return None;
        };
        let (Some(card), Some(best), false) = (&looks.card, looks.models.first(), looks.slow) else {
            if is_chat {
                said.say(
                    "This computer has no graphics card with enough free memory for a model. You choose the AI of the chat later on the page, in Settings, Server AI: another computer, or a paid model of a provider.",
                    "Dieser Rechner hat keine Grafikkarte mit genug freiem Speicher für ein Modell. Die KI des Chats wählst du später auf der Seite, in den Einstellungen unter Server AI: einen anderen Rechner oder ein bezahltes Modell eines Anbieters.",
                );
            } else {
                said.say(
                    "This computer has no graphics card with enough free memory for a model, so everybody connects an AI of their own on the page. Another computer can become the AI later, there in Settings, Server AI.",
                    "Dieser Rechner hat keine Grafikkarte mit genug freiem Speicher für ein Modell. Alle verbinden also auf der Seite eine eigene KI. Ein anderer Rechner kann später die KI werden, dort in den Einstellungen unter Server AI.",
                );
            }
            return None;
        };
        if let Some(server) = &looks.serves {
            said.say(
                &format!("This computer is the AI of {server} now, which it would no longer be."),
                &format!("Dieser Rechner ist jetzt die KI von {server} und wäre es dann nicht mehr."),
            );
        }
        let own = (
            format!(
                "This computer's own (recommended): the open model {} on {card}, {} to download. Nobody needs a subscription, a key or another account, and no AI company gets to see anything.",
                best.name,
                gigabytes(best, false)
            ),
            format!(
                "Die eigene dieses Rechners (empfohlen): das offene Modell {} auf {card}, {} zum Herunterladen. Niemand braucht ein Abo, einen Schlüssel oder noch ein Konto, und keine KI-Firma bekommt etwas zu sehen.",
                best.name,
                gigabytes(best, true)
            ),
        );
        let other = if is_chat {
            (
                "Another one: you choose it later on the page, such as a paid model of a provider. This computer can still become the AI later.",
                "Eine andere: Du wählst sie später auf der Seite, etwa ein bezahltes Modell eines Anbieters. Dieser Rechner kann auch später noch die KI werden.",
            )
        } else {
            (
                "One of their own: everybody connects theirs on the page. This computer can still become the AI later.",
                "Jeder eine eigene: Alle verbinden ihre auf der Seite. Dieser Rechner kann auch später noch die KI werden.",
            )
        };
        let mut answers = vec![(own.0.as_str(), own.1.as_str()), other];
        if looks.models.len() > 1 {
            answers.push((
                "This computer's own, with another model: smaller ones answer faster and know less.",
                "Die eigene dieses Rechners, mit einem anderen Modell: Kleinere antworten schneller und wissen weniger.",
            ));
        }
        match said.choose("Which AI do people use here?", "Welche KI benutzen alle hier?", &answers).await {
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
        said.step("Making this computer the AI", "Mache diesen Rechner zur KI", connects).await?;
        let size = self.model.as_ref().filter(|chosen| chosen.name == model);
        let (en, de) = size.map(|model| (format!(" ({})", gigabytes(model, false)), format!(" ({})", gigabytes(model, true)))).unwrap_or_default();
        said.say(
            &format!("This computer is the server's AI now. It fetches the model{en} by itself, and answers once that is there. It starts whenever you sign in to this computer."),
            &format!("Dieser Rechner ist jetzt die KI des Servers. Er holt das Modell{de} von selbst und antwortet, sobald es da ist. Sie startet jedes Mal, wenn du dich an diesem Rechner anmeldest."),
        );
        if self.computer.system == System::Windows {
            said.say(
                "It has a small window, “Tilee AI” in the taskbar, which says how far it is. Leave that open.",
                "Sie hat ein kleines Fenster, „Tilee AI“ in der Taskleiste, in dem steht, wie weit sie ist. Lass es offen.",
            );
        }
        Some("y".to_owned())
    }

    async fn remove(&mut self, version: &str, server: &str, said: &Said<'_>) -> Option<String> {
        let serves = said.step("Looking whether this computer is the AI", "Sehe nach, ob dieser Rechner die KI ist", self.runs(version, &["serves"], said)).await?;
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
