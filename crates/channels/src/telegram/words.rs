//! What the bot says in its own words.

use tilee_kit::Everyone;
use tilee_rules::Language::{self, De, En};
use tilee_storage::Result;

/// How long a message to an assistant may be, in characters.
pub const MESSAGE: usize = 8000;

/// Something for the chat of an account.
pub enum Says {
    Paired,
    Start,
    /// The chat has another account already.
    Occupied,
    Unpaired,
    /// Too many codes came from this chat.
    Tries,
    /// The message was written at this time of the day (UTC) and came only now.
    Late(String),
    /// It is neither text nor a file.
    Unsupported,
    /// This command changes a setting.
    BoardOnly(&'static str),
    TooLong,
    /// The topic is of no chat about a tile.
    UnknownTopic,
    /// The assistant did not get the message: the code of why.
    Refused(String),
    /// What the hub answers a command, as it is.
    Answer(String),
}

impl Says {
    pub fn text(self, everyone: &Everyone<'_>, account: &str, app: &str) -> Result<String> {
        let handle = everyone.handle(account)?.unwrap_or_default();
        let language = everyone.language(account)?;
        Ok(match (language, self) {
            (_, Self::Answer(text)) => text,
            (En, Self::Paired) => format!(
                "This chat is now paired with @{handle} on {app}. What you write here goes to the assistant of @{handle}, as if typed on that board, and its answers come \
                 back here. It all passes through Telegram’s servers. If this is not your account, send /unpair. To end it later, send /unpair, or unpair in Settings, \
                 Notifications."
            ),
            (De, Self::Paired) => format!(
                "Dieser Chat ist jetzt mit @{handle} auf {app} verbunden. Was du hier schreibst, geht an den Assistenten von @{handle}, als wäre es auf diesem Board getippt, \
                 und seine Antworten kommen hierher zurück. Alles läuft über die Server von Telegram. Wenn das nicht dein Konto ist, schick /unpair. Beenden kannst du es \
                 später mit /unpair oder unter Einstellungen, Benachrichtigungen."
            ),
            (En, Self::Start) => {
                format!("This chat is paired with @{handle} on {app}. Write to your assistant here. If this is not your account, send /unpair.")
            }
            (De, Self::Start) => {
                format!("Dieser Chat ist mit @{handle} auf {app} verbunden. Schreib hier deinem Assistenten. Wenn das nicht dein Konto ist, schick /unpair.")
            }
            (En, Self::Occupied) => format!(
                "This chat is paired with @{handle} on {app}, so that code was not used. If this is not your account, send /unpair; then this chat can be paired with yours. \
                 Otherwise unpair it first on the board of @{handle}, in Settings, Notifications."
            ),
            (De, Self::Occupied) => format!(
                "Dieser Chat ist mit @{handle} auf {app} verbunden, deshalb wurde der Code nicht verwendet. Wenn das nicht dein Konto ist, schick /unpair; dann kann dieser \
                 Chat mit deinem verbunden werden. Sonst trenne ihn zuerst auf dem Board von @{handle}, unter Einstellungen, Benachrichtigungen."
            ),
            (En, Self::Unpaired) => {
                format!("This chat is no longer paired with @{handle} on {app}: nothing more goes from here to that board, and nothing comes back here.")
            }
            (De, Self::Unpaired) => {
                format!("Dieser Chat ist nicht mehr mit @{handle} auf {app} verbunden: von hier geht nichts mehr an dieses Board, und nichts kommt mehr hierher.")
            }
            (En, Self::Tries) => {
                "That looks like a code, but this chat has sent too many codes in the last 10 minutes, so it was not looked at and not passed on. Try again later.".into()
            }
            (De, Self::Tries) => "Das sieht aus wie ein Code, aber dieser Chat hat in den letzten 10 Minuten zu viele Codes geschickt, deshalb wurde er nicht angesehen und \
                                  nicht weitergegeben. Versuch es später noch einmal."
                .into(),
            (En, Self::Late(time)) => format!("Not passed on: your message from {time} UTC reached {app} only now, too late to act on. Send it again if it still matters."),
            (De, Self::Late(time)) => format!(
                "Nicht weitergegeben: deine Nachricht von {time} UTC ist erst jetzt bei {app} angekommen, zu spät, um sie auszuführen. Schick sie noch einmal, wenn sie noch wichtig ist."
            ),
            (En, Self::Unsupported) => "Only text, pictures and files reach your assistant from here.".into(),
            (De, Self::Unsupported) => "Von hier erreichen deinen Assistenten nur Text, Bilder und Dateien.".into(),
            (En, Self::BoardOnly(command)) => format!("{command} changes a setting, and settings are changed on the board only."),
            (De, Self::BoardOnly(command)) => format!("{command} ändert eine Einstellung, und Einstellungen änderst du nur auf dem Board."),
            (En, Self::TooLong) => format!("Not passed on: a message may have at most {MESSAGE} characters."),
            (De, Self::TooLong) => format!("Nicht weitergegeben: eine Nachricht hat höchstens {MESSAGE} Zeichen."),
            (En, Self::UnknownTopic) => "This topic belongs to none of your tile chats (one that was removed says so in its name), so nothing written here is passed on. Write in \
                                         General to reach your board’s assistant."
                .into(),
            (De, Self::UnknownTopic) => "Dieses Thema gehört zu keinem deiner Kachel-Chats (bei einem entfernten steht das in seinem Namen), deshalb wird hier Geschriebenes \
                                         nicht weitergegeben. Schreib in „Allgemein“, um den Assistenten deines Boards zu erreichen."
                .into(),
            (En, Self::Refused(why)) => format!("Not passed on to your assistant: {}", reason(&why, En)),
            (De, Self::Refused(why)) => format!("Nicht an deinen Assistenten weitergegeben: {}", reason(&why, De)),
        })
    }
}

fn reason(code: &str, language: Language) -> String {
    let (en, de) = match code {
        "workspace_offline" => (
            "your workspace is not running. Start it on the board, then send it again.",
            "dein Arbeitsbereich läuft nicht. Starte ihn auf dem Board und schick die Nachricht dann noch einmal.",
        ),
        "no_active_agent" => ("no agent is chosen for the chat yet. Choose one on the board.", "für den Chat ist noch kein Agent gewählt. Wähle einen auf dem Board."),
        "not_signed_in" => ("the agent has to be signed in again, on the board.", "der Agent muss auf dem Board neu angemeldet werden."),
        "agent_unavailable" => ("the agent is paused, or its time is up; the board says more.", "der Agent ist pausiert, oder seine Zeit ist um; mehr steht auf dem Board."),
        "queue_full" => (
            "several messages are waiting already. Send this one when your assistant has caught up.",
            "es warten schon mehrere Nachrichten. Schick diese, wenn dein Assistent aufgeholt hat.",
        ),
        "command_with_attachments" => {
            ("a command takes no files. Send the file in a message of its own.", "ein Befehl nimmt keine Dateien. Schick die Datei in einer eigenen Nachricht.")
        }
        "no_files" => (
            "files cannot reach your workspace now; the board says why when you attach one there.",
            "Dateien können deinen Arbeitsbereich gerade nicht erreichen; warum, sagt das Board, wenn du dort eine anhängst.",
        ),
        "too_large" => {
            let most = super::FILE_MOST / (1024 * 1024);
            return match language {
                En => format!("the file is larger than {most} MB."),
                De => format!("die Datei ist größer als {most} MB."),
            };
        }
        "uploads_full" => ("too many files wait for your workspace already.", "es warten schon zu viele Dateien auf deinen Arbeitsbereich."),
        "file_failed" => ("the file could not be fetched from Telegram. Send it again.", "die Datei konnte nicht von Telegram geholt werden. Schick sie noch einmal."),
        _ => (
            "it could not be passed on now. Try again later, or write on the board.",
            "sie konnte gerade nicht weitergegeben werden. Versuch es später noch einmal oder schreib auf dem Board.",
        ),
    };
    if language == En { en } else { de }.to_owned()
}

/// What a chat that the hub does not know is told, whatever it sent. Nobody knows its language.
pub(crate) fn to_stranger(app: &str) -> String {
    format!(
        "{app}: this bot answers only people who paired it with their account, in Settings, Notifications.\n\
         {app}: Dieser Bot antwortet nur Menschen, die ihn unter Einstellungen, Benachrichtigungen, mit ihrem Konto verbunden haben."
    )
}

/// To a chat whose message was larger than the hub takes.
pub fn too_large(app: &str) -> String {
    format!(
        "{app}: this message was too large to take, so it was passed over. Send it again in smaller parts.\n\
         {app}: Diese Nachricht war zu groß, um sie anzunehmen, deshalb wurde sie übergangen. Schick sie in kleineren Teilen noch einmal."
    )
}

/// On the screen of somebody who presses buttons too often.
pub fn too_many(language: Language) -> &'static str {
    match language {
        En => "Too many at once. Try again in a moment.",
        De => "Zu viele auf einmal. Versuch es gleich noch einmal.",
    }
}
