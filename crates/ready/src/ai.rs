//! An AI for somebody's board, and the computer that somebody sits at as everybody's.

use std::time::Duration;

use tilee_setup::{ELSEWHERE, ForAi, Question};

use crate::keeper::Keeper;
use crate::people::{last_line, named};
use crate::program::Program;
use crate::server::{Server, version_of};
use crate::talk::{Done, Ended, Told, Words, stop, words};
use crate::way::url;

/// The providers that are asked for by name, as OpenCode calls them, and where each has its keys.
const PROVIDERS: [(&str, &str, &str); 5] = [
    ("OpenAI", "openai", "platform.openai.com/api-keys"),
    ("Anthropic", "anthropic", "console.anthropic.com/settings/keys"),
    ("Google", "google", "aistudio.google.com/apikey"),
    ("Mistral", "mistral", "console.mistral.ai/api-keys"),
    ("OpenRouter", "openrouter", "openrouter.ai/settings/keys"),
];

impl Keeper {
    /// Gives a person's OpenCode the key of a provider. It is the one agent program that is in the published image of a
    /// workspace. Its person can enter a key on the page, too; this is for whoever does it for somebody else.
    pub async fn connects_an_ai(&mut self, who: Option<&str>) -> Done {
        let who = named(who, &words!("Whose AI? Name the user name: ai ann", "Wessen KI? Nenne den Benutzernamen: ai anna"))?;
        if !self.server.has_boards() {
            return stop(words!(
                "An AI of one's own works on a board, and here is just the chat. Its AI is for everybody: you choose it on the page, in Settings, Server AI.",
                "Eine eigene KI arbeitet an einem Board, und hier gibt es nur den Chat. Dessen KI ist für alle da: Du wählst sie auf der Seite, in den Einstellungen unter Server AI."
            ));
        }
        let container = format!("board-ws-{who}");
        let Some(workspace) = self.server.container(&container).await else {
            return stop(words!(
                "{who} has no workspace yet. It is made when the invitation is accepted.",
                "{who} hat noch keinen Arbeitsbereich. Er entsteht, wenn die Einladung angenommen wird."
            ));
        };
        if !workspace.runs() {
            let wakes = self.talk.log.runs(self.server.admin(&["wake", who]));
            self.talk.step(&words!("Waking the workspace", "Wecke den Arbeitsbereich"), wakes).await?;
        }
        self.gives_a_key(who).await?;
        // The workspace looks at its agents' sign-ins when it starts, and otherwise once an hour.
        if self.talk.log.runs(self.server.admin(&["busy", who])).await.is_err() {
            self.talk.tell(&words!(
                "The key is there. The workspace is at work just now and takes notice within the hour.",
                "Der Schlüssel ist da. Der Arbeitsbereich arbeitet gerade und merkt es innerhalb einer Stunde."
            ));
            return Ok(());
        }
        let restarts = self.talk.log.runs(Program::docker(&["restart", &container]));
        self.talk.step(&words!("Starting the workspace anew, so that it takes notice", "Starte den Arbeitsbereich neu, damit er es merkt"), restarts).await?;
        if self.server.waits_until(Duration::from_secs(60), async || self.server.has_opencode(who).await).await.is_err() {
            return stop(words!("OpenCode still has no key there. Try it once more.", "OpenCode hat dort noch keinen Schlüssel. Versuche es noch einmal."));
        }
        self.talk.tell(&words!(
            "OpenCode is connected for {who}. The model is chosen on the page, in Settings, Your AI.",
            "OpenCode ist für {who} verbunden. Das Modell wählst du auf der Seite, in den Einstellungen unter Deine KI."
        ));
        Ok(())
    }

    async fn gives_a_key(&mut self, who: &str) -> Done {
        let [named @ .., open_router] = PROVIDERS;
        let first = words!("OpenRouter: one key for the models of many providers", "OpenRouter: ein Schlüssel für die Modelle vieler Anbieter");
        let other = words!("Another provider", "Ein anderer Anbieter");
        let answers: Vec<Words> = [first].into_iter().chain(named.iter().map(|(name, ..)| Words::same(name))).chain([other]).collect();
        let (provider, from) = match self.talk.chooses(&words!("Whose key do you have?", "Von wem hast du einen Schlüssel?"), 0, &answers).await? {
            0 => (open_router.1.to_owned(), format!(" (from https://{} )", open_router.2)),
            n if n <= named.len() => (named[n - 1].1.to_owned(), format!(" (from https://{} )", named[n - 1].2)),
            // OpenCode's own questions know them all, and what some want beside a key.
            _ if !self.talk.is_program => return Ok(self.server.script("ws", &[who, "--as", "opencode", "opencode", "auth", "login"]).ends_in_front().await.map_err(Told)?),
            _ => (self.asks_provider().await?, String::new()),
        };
        let von = from.replace("from", "von");
        let asks = words!("The key{from}. It stays in the workspace of {who}, on this machine", "Der Schlüssel{von}. Er bleibt im Arbeitsbereich von {who}, auf diesem Rechner");
        let key = loop {
            let key = self.talk.asks_secret(&asks).await?;
            if key.len() >= 8 && key.chars().all(|c| c.is_ascii_graphic()) {
                break key;
            }
            self.talk.say(&words!("That is no key: it is one long word.", "Das ist kein Schlüssel: Er ist ein einziges langes Wort."));
        };
        // What the page does with a pasted key, too: `opencode auth login` without its questions.
        let keeps = self.server.script("ws", &[who, "--as", "opencode", "/opt/board/runner/exec/board-opencode-login", "keep-key"]).reads(format!("{provider} {key}\n"));
        if self.talk.log.runs(keeps).await.is_err() {
            return stop(words!("The key could not be put into the workspace.", "Der Schlüssel ließ sich nicht in den Arbeitsbereich legen."));
        }
        Ok(())
    }

    async fn asks_provider(&mut self) -> Done<String> {
        loop {
            let asks = words!(
                "The provider's name at OpenCode, such as groq or deepseek (https://models.dev has them all)",
                "Wie der Anbieter bei OpenCode heißt, etwa groq oder deepseek (https://models.dev hat alle)"
            );
            let name = self.talk.asks(&asks, "").await?.to_lowercase();
            if (1..=60).contains(&name.len()) && !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return Ok(name);
            }
        }
    }

    /// Makes the computer that the person sits at the server's AI, or takes that away again: `set` or `remove`, and asked for
    /// without either.
    pub async fn computer_as_ai(&mut self, what: Option<&str>) -> Done {
        if !self.brings_ai {
            return stop(words!(
                "That is for the program with the window, on the computer that is to be the AI.",
                "Das ist für das Programm mit dem Fenster, auf dem Rechner, der die KI sein soll."
            ));
        }
        let is_set = match what {
            Some("set") => true,
            Some("remove") => false,
            _ => {
                let answers = [
                    words!("Set it up, or choose another model", "Einrichten oder ein anderes Modell wählen"),
                    words!("Take it away: the model is deleted from this computer", "Wegnehmen: Das Modell wird von diesem Rechner gelöscht"),
                ];
                self.talk.chooses(&words!("This computer as the AI", "Dieser Rechner als KI"), 0, &answers).await? == 0
            }
        };
        if is_set {
            return match self.chooses_model(|version| ForAi::Choose { version }).await? {
                Some(model) => self.connects_computer(&model).await,
                None => Ok(()),
            };
        }
        let answer = self.takes_computer_away().await?;
        self.talk.tell(&match &*answer {
            "" => return Err(Ended::Quietly),
            ELSEWHERE => words!("This computer is not the AI of this server, and stays as it is.", "Dieser Rechner ist nicht die KI dieses Servers und bleibt, wie er ist."),
            _ => words!(
                "This computer is no longer the AI. Everybody can connect one of their own on the page, in Settings, Your AI.",
                "Dieser Rechner ist nicht mehr die KI. Alle können auf der Seite eine eigene verbinden, in den Einstellungen unter Deine KI."
            ),
        });
        Ok(())
    }

    fn version(&self) -> String {
        version_of(&self.server.folder).map(|version| version.to_string()).unwrap_or_default()
    }

    /// Nothing when that did not work.
    pub async fn takes_computer_away(&mut self) -> Done<String> {
        let (version, server) = (self.version(), url(&self.server.settings()));
        self.has_done(Question::Ai(ForAi::Remove { version, server })).await
    }

    /// The open model that the computer is to have, if the person wants one.
    pub async fn chooses_model(&mut self, asks: impl FnOnce(String) -> ForAi) -> Done<Option<String>> {
        let model = self.has_done(Question::Ai(asks(self.version()))).await?;
        let is_name = (1..=100).contains(&model.len()) && model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
        Ok(is_name.then_some(model))
    }

    /// Makes the computer one that has the server's AI, with this model.
    pub async fn connects_computer(&mut self, model: &str) -> Done {
        let code = self.talk.log.hears(self.server.admin(&["model-computer"])).await.map(|said| last_line(&said)).ok().filter(|code| code.starts_with("http"));
        let is_connected = match code {
            Some(code) => !self.has_done(Question::Ai(ForAi::Connect { version: self.version(), model: model.to_owned(), code })).await?.is_empty(),
            None => false,
        };
        if !is_connected {
            self.talk.tell(&words!(
                "The server runs without that AI. Try it again with \"This computer as the AI\".",
                "Der Server läuft ohne diese KI. Versuche es noch einmal mit „Dieser Rechner als KI“."
            ));
            return Err(Ended::Quietly);
        }
        self.talk.tell(&words!(
            "Everybody you invite can use it. In Settings, Server AI on the page you can keep it to some of them.",
            "Alle, die du einlädst, können sie benutzen. Auf der Seite kannst du sie in den Einstellungen unter Server AI auf einige beschränken."
        ));
        Ok(())
    }
}

impl Server {
    /// OpenCode is signed in at a provider in this person's workspace.
    async fn has_opencode(&self, who: &str) -> bool {
        let agents = self.admin(&["agents", who]).says().await.unwrap_or_default();
        agents.lines().any(|line| line.starts_with("opencode ") && !line.contains("signed-out") && !line.contains("not-installed"))
    }

    /// The computers that have an AI model for the server, as people read them.
    pub async fn ai_computers(&self) -> String {
        self.admin(&["model-computer", "show"]).says().await.unwrap_or_default().lines().collect::<Vec<_>>().join(", ")
    }
}
