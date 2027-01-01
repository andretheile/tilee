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
                "This chat is now connected to @{handle} on {app}. Your messages go to the assistant of @{handle}, and the answers come back here. Everything passes through \
                 Telegram’s servers. Is this not your account? Send /unpair. You can also disconnect later in Settings, Notifications."
            ),
            (De, Self::Paired) => format!(
                "Dieser Chat ist jetzt mit @{handle} auf {app} verbunden. Deine Nachrichten gehen an den Assistenten von @{handle}, und die Antworten kommen hier an. Alles \
                 läuft über die Server von Telegram. Das ist nicht dein Konto? Dann schick /unpair. Trennen kannst du auch später unter Einstellungen, Mitteilungen."
            ),
            (En, Self::Start) => {
                format!("This chat is connected to @{handle} on {app}. Write to your assistant here. Is this not your account? Send /unpair.")
            }
            (De, Self::Start) => {
                format!("Dieser Chat ist mit @{handle} auf {app} verbunden. Schreib hier deinem Assistenten. Das ist nicht dein Konto? Dann schick /unpair.")
            }
            (En, Self::Occupied) => {
                format!("This chat is already connected to @{handle} on {app}, so the code wasn’t used. Send /unpair first. Then you can connect this chat to another account.")
            }
            (De, Self::Occupied) => format!(
                "Dieser Chat ist schon mit @{handle} auf {app} verbunden, deshalb wurde der Code nicht verwendet. Schick zuerst /unpair. Dann kannst du den Chat mit einem \
                 anderen Konto verbinden."
            ),
            (En, Self::Unpaired) => {
                format!("This chat is no longer connected to @{handle} on {app}.")
            }
            (De, Self::Unpaired) => {
                format!("Dieser Chat ist nicht mehr mit @{handle} auf {app} verbunden.")
            }
            (En, Self::Tries) => "This chat has sent too many codes. Try again in 10 minutes.".into(),
            (De, Self::Tries) => "Dieser Chat hat zu viele Codes geschickt. Versuch es in 10 Minuten noch einmal.".into(),
            (En, Self::Late(time)) => format!("Your message from {time} UTC reached {app} too late, so it wasn’t sent to your assistant. Send it again if it still matters."),
            (De, Self::Late(time)) => {
                format!("Deine Nachricht von {time} UTC kam zu spät bei {app} an und ging nicht an deinen Assistenten. Schick sie noch einmal, wenn sie noch wichtig ist.")
            }
            (En, Self::Unsupported) => "You can only send text, pictures and files to your assistant here.".into(),
            (De, Self::Unsupported) => "Du kannst deinem Assistenten hier nur Text, Bilder und Dateien schicken.".into(),
            (En, Self::BoardOnly(command)) => format!("{command} changes a setting. You can only do that on the board."),
            (De, Self::BoardOnly(command)) => format!("{command} ändert eine Einstellung. Das geht nur auf dem Board."),
            (En, Self::TooLong) => format!("Not sent: a message can have at most {MESSAGE} characters."),
            (De, Self::TooLong) => format!("Nicht gesendet: Eine Nachricht darf höchstens {MESSAGE} Zeichen haben."),
            (En, Self::UnknownTopic) => "This topic doesn’t belong to any of your tile chats, so your message wasn’t sent. Write in General to reach your assistant.".into(),
            (De, Self::UnknownTopic) => "Dieses Thema gehört zu keinem deiner Kachel-Chats, deshalb wurde deine Nachricht nicht gesendet. Schreib deinem Assistenten in \
                                         „Allgemein“."
                .into(),
            (En, Self::Refused(why)) => format!("Not sent to your assistant: {}", reason(&why, En)),
            (De, Self::Refused(why)) => format!("Nicht an deinen Assistenten gesendet: {}", reason(&why, De)),
        })
    }
}

fn reason(code: &str, language: Language) -> String {
    let (en, de) = match code {
        "workspace_offline" => ("your AI is offline. Send it again later.", "Deine KI ist offline. Schick die Nachricht später noch einmal."),
        "no_active_agent" => ("no AI is chosen for the chat. Choose one on the board.", "Für den Chat ist keine KI ausgewählt. Wähle eine auf dem Board."),
        "not_signed_in" => ("your AI is signed out. Sign in again on the board.", "Deine KI ist abgemeldet. Melde sie auf dem Board neu an."),
        "agent_unavailable" => ("your AI is paused or signed out. You can change that on the board.", "Deine KI ist pausiert oder abgemeldet. Das änderst du auf dem Board."),
        "queue_full" => ("too many messages are waiting. Send this one again later.", "Es warten zu viele Nachrichten. Schick diese später noch einmal."),
        "command_with_attachments" => ("commands can’t have files. Send the file separately.", "Befehle können keine Dateien haben. Schick die Datei einzeln."),
        "no_files" => (
            "your AI can’t get files right now. Attach one on the board to see why.",
            "Deine KI kann gerade keine Dateien bekommen. Häng auf dem Board eine an, dann siehst du den Grund.",
        ),
        "too_large" => {
            let most = super::FILE_MOST / (1024 * 1024);
            return match language {
                En => format!("the file is larger than {most} MB."),
                De => format!("Die Datei ist größer als {most} MB."),
            };
        }
        "uploads_full" => ("too many files are waiting for your AI. Try again later.", "Es warten zu viele Dateien auf deine KI. Versuch es später noch einmal."),
        "file_failed" => ("the file couldn’t be loaded from Telegram. Send it again.", "Die Datei ließ sich nicht von Telegram laden. Schick sie noch einmal."),
        _ => ("something went wrong. Try again later or write on the board.", "Etwas ist schiefgegangen. Versuch es später noch einmal oder schreib auf dem Board."),
    };
    if language == En { en } else { de }.to_owned()
}

/// What a chat that the hub does not know is told, whatever it sent. Nobody knows its language.
pub(crate) fn to_stranger(app: &str) -> String {
    format!(
        "{app}: This bot only answers people who connected it to their account in Settings, Notifications.\n\
         {app}: Dieser Bot antwortet nur Leuten, die ihn unter Einstellungen, Mitteilungen, mit ihrem Konto verbunden haben."
    )
}

/// To a chat whose message was larger than the hub takes.
pub fn too_large(app: &str) -> String {
    format!(
        "{app}: This message was too long. Send it again in smaller parts.\n\
         {app}: Diese Nachricht war zu lang. Schick sie noch einmal in kleineren Teilen."
    )
}

/// On the screen of somebody who presses buttons too often.
pub fn too_many(language: Language) -> &'static str {
    match language {
        En => "Too many at once. Try again in a moment.",
        De => "Zu viele auf einmal. Versuch es gleich noch einmal.",
    }
}
