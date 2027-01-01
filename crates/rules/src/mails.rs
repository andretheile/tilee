//! Every mail that Tilee sends, in English and in German. The file is meant to be read from top to bottom: each mail
//! with its subject and its paragraphs, the English first and the German below it ("du", and short). A text is changed
//! here and nowhere else.
//!
//! `app` is APP_NAME. A person's mail is in the language of the page that asked for it, or of the account it goes to.
//! No mail has a link that signs anyone in, or anything of the account but what is written here.

use crate::Language::{self, De, En};
use crate::checked::words;
use crate::text;

/// A mail as it is sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Letter {
    pub subject: String,
    pub text: String,
}

/// A mail to a person. `handle` is that of their account.
#[derive(Clone, Copy, Debug)]
pub enum Mail<'a> {
    /// The code that somebody asked for.
    Code {
        purpose: Purpose,
        code: &'a str,
    },
    /// Instead of a code, when the address already belongs to an account: whoever asked is told nothing on the page.
    AddressTaken {
        by_invitation: bool,
    },
    /// A workspace that was late or had failed is there after all. `origin` is the board's address.
    WorkspaceReady {
        origin: &'a str,
    },
    /// A workspace of the person's own connected with a new token for the first time.
    WorkspaceConnected {
        handle: &'a str,
        time: &'a str,
    },
    PasswordSet {
        handle: &'a str,
        with: SetWith,
    },
    /// Without the passkey's name, which whoever added it chose: a mail about the account's safety has only our own
    /// words.
    PasskeyAdded {
        handle: &'a str,
    },
    /// By the person, or one alone by the administrator.
    PasskeyRemoved {
        handle: &'a str,
    },
    /// All of them, by the administrator.
    PasskeysRemoved {
        handle: &'a str,
    },
    /// `provider` is its name as the operator wrote it. Nothing that the person or the provider sent is in the mail.
    SignInAdded {
        handle: &'a str,
        provider: &'a str,
    },
    SignInRemoved {
        handle: &'a str,
        provider: &'a str,
    },
    /// To the earlier address. `masked` is the new one with all but its first letter and its domain hidden.
    AddressChanged {
        handle: &'a str,
        masked: &'a str,
    },
    AccountDeleted {
        handle: &'a str,
        by_admin: bool,
        workspace: Workspace,
    },
    /// What the account is told: a routine's result, or what its assistant sends. `about` names the routine.
    Told {
        about: Option<&'a str>,
        text: &'a str,
    },
}

words! {
    /// What a code is for.
    #[schemars(rename = "CodePurpose")]
    Purpose, "what a code is for" {
        SignUp = "signup",
        NewPassword = "reset",
        /// To confirm an account's new address.
        Address = "address",
    }
}

/// How a new password was set, and which other ways to sign in ended with it.
#[derive(Clone, Copy, Debug)]
pub enum SetWith {
    /// A code sent to the account's address, of which the person always hears.
    Code(Option<Ended>),
    /// A link from the administrator, of which they hear when something ended.
    Link(Ended),
    /// In the settings, by whoever was signed in and knew the one before. Nothing but their other sessions ended.
    TheOldOne,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    Passkeys,
    /// The sign-ins with other services.
    SignIns,
    Both,
}

/// What happens to the workspace of an account that was deleted.
#[derive(Clone, Copy, Debug)]
pub enum Workspace {
    None,
    /// The server made it and removes its files within these days.
    Ours {
        days: u32,
    },
    /// It is the person's own.
    Theirs,
}

/// A mail to the administrators, in English only.
#[derive(Clone, Copy, Debug)]
pub enum Report<'a> {
    /// A code or a message that is empty is left out.
    WorkspaceFailed {
        handle: &'a str,
        code: &'a str,
        message: &'a str,
    },
    /// A new workspace waits, because no machine has memory for one more that is awake.
    WorkspaceWaits {
        handle: &'a str,
        message: &'a str,
    },
    WorkspaceWakeFailed {
        handle: &'a str,
        code: &'a str,
        message: &'a str,
    },
    /// The hub started under another address than before, and has passkeys.
    PasskeysMoved {
        from: &'a str,
        to: &'a str,
        passkeys: u64,
        accounts: u64,
    },
    /// The workspace of a deleted account waits to be removed by hand.
    WorkspaceToRemove {
        handle: &'a str,
        reason: &'a str,
        until: &'a str,
        command: &'a str,
    },
    /// To try the settings of the mail.
    Test,
}

/// The subject and the paragraphs of a mail, with the values in their places.
macro_rules! mail {
    ($subject:literal, $($paragraph:expr),+ $(,)?) => {
        (format!($subject), vec![$(paragraph!($paragraph)),+])
    };
}

macro_rules! paragraph {
    ($text:literal) => {
        format!($text)
    };
    ($text:expr) => {
        $text
    };
}

impl Mail<'_> {
    pub fn letter(&self, app: &str, language: Language) -> Letter {
        let (subject, paragraphs) = match *self {
            Mail::Code { purpose, code } => {
                let (first, last) = code.split_at_checked(4).unwrap_or((code, ""));
                let code = format!("{first} {last}");
                match language {
                    En => {
                        let what = match purpose {
                            Purpose::SignUp => format!("to confirm your e-mail address for {app}"),
                            Purpose::NewPassword => format!("to set a new password for your {app} account"),
                            Purpose::Address => format!("to confirm this address for your {app} account"),
                        };
                        let kept = if purpose == Purpose::NewPassword { " Your password stays as it is." } else { "" };
                        mail!(
                            "{code} is your {app} code",
                            "Hello,",
                            "here is the code {what}:",
                            "    {code}",
                            "Enter it on the page where you asked for it. It works for 10 minutes.",
                            "If you didn't ask for it, you can ignore this e-mail.{kept}",
                            "Never give this code to anyone. {app} will never ask you for it, not by phone, not in a chat and not by e-mail.",
                        )
                    }
                    De => {
                        let what = match purpose {
                            Purpose::SignUp => format!("deine E-Mail-Adresse für {app} bestätigst"),
                            Purpose::NewPassword => format!("ein neues Passwort für dein Konto bei {app} festlegst"),
                            Purpose::Address => format!("diese Adresse für dein Konto bei {app} bestätigst"),
                        };
                        let kept = if purpose == Purpose::NewPassword { " Dein Passwort bleibt, wie es ist." } else { "" };
                        mail!(
                            "{code} ist dein Code für {app}",
                            "Hallo,",
                            "hier ist der Code, mit dem du {what}:",
                            "    {code}",
                            "Gib ihn auf der Seite ein, auf der du ihn angefordert hast. Er gilt 10 Minuten.",
                            "Wenn du ihn nicht angefordert hast, kannst du diese E-Mail ignorieren.{kept}",
                            "Gib diesen Code niemandem weiter. {app} fragt dich nie danach, nicht am Telefon, nicht im Chat und nicht per E-Mail.",
                        )
                    }
                }
            }

            Mail::AddressTaken { by_invitation: true } => match language {
                En => mail!(
                    "About your {app} invitation",
                    "Someone used a {app} invitation to register with this address, which already belongs to an account. If that was you, sign in with this address and your password, or choose \"Forgot your password?\" on the sign-in page. If it wasn't you, you can ignore this e-mail.",
                ),
                De => mail!(
                    "Deine Einladung zu {app}",
                    "Jemand hat eine Einladung zu {app} benutzt, um sich mit dieser Adresse zu registrieren. Zu dieser Adresse gibt es aber schon ein Konto. Warst du das, dann melde dich mit dieser Adresse und deinem Passwort an, oder wähle auf der Anmeldeseite „Passwort vergessen?“. Wenn nicht, kannst du diese E-Mail ignorieren.",
                ),
            },

            Mail::AddressTaken { by_invitation: false } => match language {
                En => mail!(
                    "About your {app} account",
                    "Someone tried to create a {app} account with this address, which already belongs to an account. If that was you, sign in with this address and your password, or choose \"Forgot your password?\" on the sign-in page. If it wasn't you, you can ignore this e-mail.",
                ),
                De => mail!(
                    "Dein Konto bei {app}",
                    "Jemand hat versucht, mit dieser Adresse ein Konto bei {app} zu erstellen. Zu dieser Adresse gibt es aber schon ein Konto. Warst du das, dann melde dich mit dieser Adresse und deinem Passwort an, oder wähle auf der Anmeldeseite „Passwort vergessen?“. Wenn nicht, kannst du diese E-Mail ignorieren.",
                ),
            },

            Mail::WorkspaceReady { origin } => match language {
                En => mail!("Your {app} board is ready", "Your board on {app} is ready now. Sign in at {origin} to connect your AI and start."),
                De => mail!("Dein Board bei {app} ist bereit", "Dein Board bei {app} ist jetzt bereit. Melde dich unter {origin} an, um deine KI zu verbinden und loszulegen."),
            },

            Mail::WorkspaceConnected { handle, time } => match language {
                En => mail!(
                    "A computer was connected to your {app} board",
                    "A computer of your own was connected to your board @{handle} at {time} (UTC), with a key made in Settings, Your AI.",
                    "Whoever runs that computer sees your chats with your AI, the files you attach and the codes of your AI sign-ins, and can change your board and what others see of it.",
                    "If this was not you, choose \"Forgot your password?\" on the sign-in page at once: a new password ends the key. Then look in Settings, Your AI.",
                ),
                De => mail!(
                    "Mit deinem Board bei {app} wurde ein Computer verbunden",
                    "Mit deinem Board @{handle} wurde um {time} (UTC) ein eigener Computer verbunden, mit einem Schlüssel aus Einstellungen, Deine KI.",
                    "Wer diesen Computer betreibt, sieht deine Chats mit deiner KI, die Dateien, die du anhängst, und die Codes deiner KI-Anmeldungen, und kann dein Board ändern und was andere davon sehen.",
                    "Warst du das nicht, wähle sofort auf der Anmeldeseite „Passwort vergessen?“: Ein neues Passwort beendet den Schlüssel. Sieh dann unter Einstellungen, Deine KI, nach.",
                ),
            },

            Mail::PasswordSet { handle, with: SetWith::Code(ended) } => {
                let (subject, mut paragraphs) = match language {
                    En => mail!(
                        "Your {app} password was changed",
                        "The password of the {app} account @{handle} was changed just now, with a code sent to this address. If that wasn't you, ask the person who runs {app} for help at once.",
                    ),
                    De => mail!(
                        "Dein Passwort für {app} wurde geändert",
                        "Das Passwort des Kontos @{handle} bei {app} wurde gerade geändert, mit einem Code an diese Adresse. Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.",
                    ),
                };
                if let Some(ended) = ended {
                    let (what, place) = ended.named(language);
                    paragraphs.push(match language {
                        En => format!("Its {what} were removed with it, as with every new password. Add them again in {place} if you want them."),
                        De => format!("Seine {what} wurden dabei entfernt, wie bei jedem neuen Passwort. Füge sie unter {place} wieder hinzu, wenn du sie möchtest."),
                    });
                }
                (subject, paragraphs)
            }

            Mail::PasswordSet { handle, with: SetWith::Link(ended) } => {
                let (what, place) = ended.named(language);
                match language {
                    En => mail!(
                        "Your {app} password was set anew",
                        "The password of the {app} account @{handle} was set anew just now, with a link from the person who runs {app}. Its {what} were removed with it, as with every new password: add them again in {place} if you want them.",
                        "If that wasn't you, ask the person who runs {app} for help at once.",
                    ),
                    De => mail!(
                        "Dein Passwort für {app} wurde neu festgelegt",
                        "Das Passwort des Kontos @{handle} bei {app} wurde gerade neu festgelegt, mit einem Link von der Person, die {app} betreibt. Seine {what} wurden dabei entfernt, wie bei jedem neuen Passwort: Füge sie unter {place} wieder hinzu, wenn du sie möchtest.",
                        "Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.",
                    ),
                }
            }

            Mail::PasswordSet { handle, with: SetWith::TheOldOne } => match language {
                En => mail!(
                    "Your {app} password was changed",
                    "The password of the {app} account @{handle} was changed just now, in its settings.",
                    somebody(Somebody::KnowsThePassword, app, language),
                ),
                De => mail!(
                    "Dein Passwort für {app} wurde geändert",
                    "Das Passwort des Kontos @{handle} bei {app} wurde gerade geändert, in seinen Einstellungen.",
                    somebody(Somebody::KnowsThePassword, app, language),
                ),
            },

            Mail::PasskeyAdded { handle } => match language {
                En => mail!(
                    "A passkey was added to your {app} account",
                    "A passkey was added to the {app} account @{handle} just now. It signs in without a password, on the device that holds it.",
                    somebody(Somebody::KnowsThePassword, app, language),
                ),
                De => mail!(
                    "Zu deinem Konto bei {app} wurde ein Passkey hinzugefügt",
                    "Zum Konto @{handle} bei {app} wurde gerade ein Passkey hinzugefügt. Mit ihm meldet man sich ohne Passwort an, auf dem Gerät, auf dem er liegt.",
                    somebody(Somebody::KnowsThePassword, app, language),
                ),
            },

            Mail::PasskeyRemoved { handle } => match language {
                En => mail!(
                    "A passkey was removed from your {app} account",
                    "A passkey was removed from the {app} account @{handle} just now. You sign in with your password, or with another passkey.",
                    somebody(Somebody::IsSignedIn, app, language),
                ),
                De => mail!(
                    "Von deinem Konto bei {app} wurde ein Passkey entfernt",
                    "Vom Konto @{handle} bei {app} wurde gerade ein Passkey entfernt. Du meldest dich mit deinem Passwort an, oder mit einem anderen Passkey.",
                    somebody(Somebody::IsSignedIn, app, language),
                ),
            },

            Mail::PasskeysRemoved { handle } => match language {
                En => mail!(
                    "The passkeys of your {app} account were removed",
                    "The person who runs {app} removed the passkeys of the account @{handle} just now. You sign in with your password; add a passkey again in Settings, Signing in, if you want one.",
                    "If you didn't ask for this, ask the person who runs {app} why.",
                ),
                De => mail!(
                    "Die Passkeys deines Kontos bei {app} wurden entfernt",
                    "Die Person, die {app} betreibt, hat gerade die Passkeys des Kontos @{handle} entfernt. Du meldest dich mit deinem Passwort an; füge unter Einstellungen, Anmelden, wieder einen hinzu, wenn du einen möchtest.",
                    "Hast du nicht darum gebeten, dann frag die Person, die {app} betreibt, warum.",
                ),
            },

            Mail::SignInAdded { handle, provider } => match language {
                En => mail!(
                    "Sign-in with {provider} was added to your {app} account",
                    "Sign-in with {provider} was added to the {app} account @{handle} just now. Whoever signs in to that {provider} account can sign in to {app} without a password.",
                    somebody(Somebody::KnowsThePassword, app, language),
                ),
                De => mail!(
                    "Zu deinem Konto bei {app} wurde die Anmeldung mit {provider} hinzugefügt",
                    "Zum Konto @{handle} bei {app} wurde gerade die Anmeldung mit {provider} hinzugefügt. Wer bei diesem Konto von {provider} angemeldet ist, kann sich ohne Passwort bei {app} anmelden.",
                    somebody(Somebody::KnowsThePassword, app, language),
                ),
            },

            Mail::SignInRemoved { handle, provider } => match language {
                En => mail!(
                    "Sign-in with {provider} was removed from your {app} account",
                    "Sign-in with {provider} was removed from the {app} account @{handle} just now. You sign in with your password, or another way you added.",
                    somebody(Somebody::IsSignedIn, app, language),
                ),
                De => mail!(
                    "Von deinem Konto bei {app} wurde die Anmeldung mit {provider} entfernt",
                    "Vom Konto @{handle} bei {app} wurde gerade die Anmeldung mit {provider} entfernt. Du meldest dich mit deinem Passwort an, oder auf einem anderen Weg, den du hinzugefügt hast.",
                    somebody(Somebody::IsSignedIn, app, language),
                ),
            },

            Mail::AddressChanged { handle, masked } => match language {
                En => mail!(
                    "Your {app} sign-in address was changed",
                    "The e-mail address of the {app} account @{handle} was changed to {masked}. If you did this, there is nothing to do. If you didn't, ask the person who runs {app} for help at once.",
                ),
                De => mail!(
                    "Deine Anmeldeadresse bei {app} wurde geändert",
                    "Die E-Mail-Adresse des Kontos @{handle} bei {app} wurde in {masked} geändert. Wenn du das warst, musst du nichts tun. Wenn nicht, bitte sofort die Person, die {app} betreibt, um Hilfe.",
                ),
            },

            Mail::AccountDeleted { handle, by_admin, workspace } => {
                let (subject, mut paragraphs) = match (language, by_admin) {
                    (En, false) => mail!("Your {app} account was deleted", "Your {app} account @{handle} and everything in it was deleted, as you asked."),
                    (En, true) => mail!("Your {app} account was deleted", "Your {app} account @{handle} and everything in it was deleted by the person who runs {app}."),
                    (De, false) => mail!("Dein Konto bei {app} wurde gelöscht", "Dein Konto @{handle} bei {app} und alles darin wurde gelöscht, wie du es wolltest."),
                    (De, true) => mail!("Dein Konto bei {app} wurde gelöscht", "Dein Konto @{handle} bei {app} und alles darin wurde von der Person gelöscht, die {app} betreibt."),
                };
                paragraphs.extend(match (workspace, language) {
                    (Workspace::None, _) => None,
                    (Workspace::Ours { days }, En) => Some(format!("What your AI made and kept on the server is removed within {days} days.")),
                    (Workspace::Ours { days }, De) => Some(format!("Was deine KI auf dem Server angelegt und aufbewahrt hat, wird innerhalb von {days} Tagen entfernt.")),
                    (Workspace::Theirs, En) => Some("Your own computer is disconnected. The files there stay until you delete them.".to_owned()),
                    (Workspace::Theirs, De) => Some("Dein eigener Computer ist getrennt. Die Dateien dort bleiben, bis du sie löschst.".to_owned()),
                });
                (subject, paragraphs)
            }

            // It has a last paragraph of its own: why it came and how to stop it.
            Mail::Told { about, text } => {
                let (subject, why) = match language {
                    En => (
                        "from your assistant",
                        format!(
                            "Sent by your {app} board, because you switched mail on in Settings, Notifications. You switch it off there. This address doesn't receive replies."
                        ),
                    ),
                    De => (
                        "von deinem Assistenten",
                        format!(
                            "Gesendet von deinem {app}-Board, weil du unter Einstellungen, Benachrichtigungen, Mail eingeschaltet hast. Dort schaltest du es auch aus. An diese Adresse kannst du nicht antworten."
                        ),
                    ),
                };
                let about = about.map(one_line).filter(|about| !about.is_empty());
                return Letter { subject: format!("{app}: {}", about.as_deref().unwrap_or(subject)), text: format!("{}\n\n-- \n{why}\n", text::trim(text)) };
            }
        };
        letter(subject, paragraphs, app, language)
    }

    /// What the queue and the log call it. A mail instead of a code is called one too, so that neither says whether an
    /// address has an account.
    pub fn kind(&self) -> &'static str {
        match self {
            Mail::Code { .. } | Mail::AddressTaken { .. } => "code",
            Mail::WorkspaceReady { .. } => "workspace-ready",
            Mail::WorkspaceConnected { .. } => "workspace-connected",
            Mail::PasswordSet { with: SetWith::Code(None) | SetWith::TheOldOne, .. } => "password-changed",
            Mail::PasswordSet { with: SetWith::Code(Some(Ended::Passkeys)), .. } => "password-changed-passkeys",
            Mail::PasswordSet { with: SetWith::Code(Some(Ended::SignIns)), .. } => "password-changed-identities",
            Mail::PasswordSet { with: SetWith::Code(Some(Ended::Both)), .. } => "password-changed-passkeys-identities",
            Mail::PasswordSet { with: SetWith::Link(Ended::Passkeys), .. } => "passkeys-ended",
            Mail::PasswordSet { with: SetWith::Link(Ended::SignIns), .. } => "identities-ended",
            Mail::PasswordSet { with: SetWith::Link(Ended::Both), .. } => "passkeys-identities-ended",
            Mail::PasskeyAdded { .. } => "passkey-added",
            Mail::PasskeyRemoved { .. } => "passkey-removed",
            Mail::PasskeysRemoved { .. } => "passkeys-removed-admin",
            Mail::SignInAdded { .. } => "identity-added",
            Mail::SignInRemoved { .. } => "identity-removed",
            Mail::AddressChanged { .. } => "address-changed",
            Mail::AccountDeleted { .. } => "account-deleted",
            Mail::Told { .. } => "told",
        }
    }
}

impl Report<'_> {
    /// Every [`Self::kind`] there is.
    pub const KINDS: [&'static str; 6] = ["workspace-failed", "workspace-waits", "workspace-wake-failed", "passkeys-address", "workspace-removal", "test"];

    pub fn letter(&self, app: &str) -> Letter {
        let (subject, mut paragraphs) = match *self {
            Report::WorkspaceFailed { handle, code, message } => {
                mail!("{app}: the workspace of @{handle} could not be made", "{code}", "{message}", "Try again in Settings, Accounts, or on the server with provision {handle}.",)
            }
            Report::WorkspaceWaits { handle, message } => mail!(
                "{app}: the workspace of @{handle} waits for memory",
                "{message}",
                "It is made as soon as another workspace sleeps, and the person is told that it takes longer. So are any more that come meanwhile, of which you get no mail.",
                "If that takes too long, give the workspaces more memory (PROVISION_MEMORY_BUDGET), as far as the machine has it, or offer fewer of them (MAX_WORKSPACES).",
            ),
            Report::WorkspaceWakeFailed { handle, code, message } => mail!(
                "{app}: the workspace of @{handle} could not be woken",
                "{code}",
                "{message}",
                "The person was told and can try again; on the server, hub admin workspaces and board-provisioner status say more.",
            ),
            Report::PasskeysMoved { from, to, passkeys, accounts } => mail!(
                "{app}: passkeys made for {from} no longer work",
                "The hub started under {to} (PUBLIC_ORIGIN); before, it ran under {from}. A passkey belongs to the address it was made for: {passkeys} passkeys of {accounts} accounts were made for another address and no longer sign in.",
                "Their people sign in with their password, are told why on the page, and can add new passkeys. Nothing has to be done; hub admin passkeys lists them.",
            ),
            Report::WorkspaceToRemove { handle, reason, until, command } => mail!(
                "{app}: remove the workspace of the deleted account @{handle}",
                "The account @{handle} was deleted. The provisioner did not remove its workspace ({reason}), so it waits for you: its person was told that its files are removed within 7 days, by {until}.",
                "On the server: {command}",
                "Then choose \"Removed\" under \"Workspaces to remove\" in Settings, Accounts.",
            ),
            Report::Test => mail!("{app}: a test mail", "This is a test mail from {app}'s hub, sent with the admin command mail-test. It reached you, so the hub's mail works.",),
        };
        paragraphs.retain(|paragraph| !text::trim(paragraph).is_empty());
        letter(subject, paragraphs, app, En)
    }

    /// The handle of the account that it is about, if it is about one.
    pub fn about(&self) -> Option<&str> {
        match self {
            Report::WorkspaceFailed { handle, .. }
            | Report::WorkspaceWaits { handle, .. }
            | Report::WorkspaceWakeFailed { handle, .. }
            | Report::WorkspaceToRemove { handle, .. } => Some(handle),
            Report::PasskeysMoved { .. } | Report::Test => None,
        }
    }

    /// What the queue and the log call it.
    pub fn kind(&self) -> &'static str {
        match self {
            Report::WorkspaceFailed { .. } => "workspace-failed",
            Report::WorkspaceWaits { .. } => "workspace-waits",
            Report::WorkspaceWakeFailed { .. } => "workspace-wake-failed",
            Report::PasskeysMoved { .. } => "passkeys-address",
            Report::WorkspaceToRemove { .. } => "workspace-removal",
            Report::Test => "test",
        }
    }
}

impl Ended {
    /// What ended with a new password, when this many of each did.
    pub fn of(passkeys: usize, sign_ins: usize) -> Option<Self> {
        match (passkeys, sign_ins) {
            (0, 0) => None,
            (_, 0) => Some(Self::Passkeys),
            (0, _) => Some(Self::SignIns),
            _ => Some(Self::Both),
        }
    }

    /// What it is called after "its", and the place in the settings to add it again.
    fn named(self, language: Language) -> (&'static str, &'static str) {
        match (self, language) {
            (Self::Passkeys, En) => ("passkeys", "Settings, Signing in,"),
            (Self::Passkeys, De) => ("Passkeys", "Einstellungen, Anmelden,"),
            (Self::SignIns, En) => ("sign-ins with other services", "Settings"),
            (Self::SignIns, De) => ("Anmeldungen über andere Dienste", "Einstellungen"),
            (Self::Both, En) => ("passkeys and its sign-ins with other services", "Settings"),
            (Self::Both, De) => ("Passkeys und seine Anmeldungen über andere Dienste", "Einstellungen"),
        }
    }
}

/// Who it was, if it was not the person themself.
enum Somebody {
    KnowsThePassword,
    IsSignedIn,
}

/// What to do when it was somebody else.
fn somebody(who: Somebody, app: &str, language: Language) -> String {
    let who = match (who, language) {
        (Somebody::KnowsThePassword, En) => "someone knows your password",
        (Somebody::KnowsThePassword, De) => "kennt jemand dein Passwort",
        (Somebody::IsSignedIn, En) => "someone is signed in to your account",
        (Somebody::IsSignedIn, De) => "ist jemand bei deinem Konto angemeldet",
    };
    match language {
        En => format!(
            "If that wasn't you, {who}: choose \"Forgot your password?\" on the sign-in page at once. A new password signs out every session and removes every passkey and every sign-in with another service from the account. Or ask the person who runs {app} for help."
        ),
        De => format!(
            "Warst du das nicht, dann {who}: Wähle sofort auf der Anmeldeseite „Passwort vergessen?“. Ein neues Passwort meldet alle Sitzungen ab und entfernt alle Passkeys und alle Anmeldungen über andere Dienste vom Konto. Oder bitte die Person, die {app} betreibt, um Hilfe."
        ),
    }
}

/// The paragraphs with an empty line after each, and the last one of nearly every mail.
fn letter(subject: String, paragraphs: Vec<String>, app: &str, language: Language) -> Letter {
    let replies = match language {
        En => format!("This address doesn't receive replies. Questions? Ask the person who invited you to {app}."),
        De => format!("An diese Adresse kannst du nicht antworten. Fragen? Wende dich an die Person, die dich zu {app} eingeladen hat."),
    };
    Letter { subject, text: format!("{}\n\n{replies}\n", paragraphs.join("\n\n")) }
}

/// A title as a subject has it: in place of what would break the header, a space.
fn one_line(title: &str) -> String {
    let breaks = |c: char| c < ' ' || matches!(c, '\u{7f}' | '\u{2028}' | '\u{2029}');
    let parts: Vec<&str> = title.split(breaks).filter(|part| !part.is_empty()).collect();
    text::trim(&parts.join(" ")).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One of each, with the longest text it can have.
    const MAILS: [Mail; 18] = [
        Mail::Code { purpose: Purpose::NewPassword, code: "12345678" },
        Mail::AddressTaken { by_invitation: true },
        Mail::AddressTaken { by_invitation: false },
        Mail::WorkspaceReady { origin: "https://board.example.org" },
        Mail::WorkspaceConnected { handle: "anna", time: "2026-12-24 07:30:00" },
        Mail::PasswordSet { handle: "anna", with: SetWith::Code(Some(Ended::Both)) },
        Mail::PasswordSet { handle: "anna", with: SetWith::Link(Ended::Passkeys) },
        Mail::PasswordSet { handle: "anna", with: SetWith::TheOldOne },
        Mail::PasskeyAdded { handle: "anna" },
        Mail::PasskeyRemoved { handle: "anna" },
        Mail::PasskeysRemoved { handle: "anna" },
        Mail::SignInAdded { handle: "anna", provider: "Example ID" },
        Mail::SignInRemoved { handle: "anna", provider: "Example ID" },
        Mail::AddressChanged { handle: "anna", masked: "a•••@example.org" },
        Mail::AccountDeleted { handle: "anna", by_admin: false, workspace: Workspace::Theirs },
        Mail::AccountDeleted { handle: "anna", by_admin: true, workspace: Workspace::Ours { days: 7 } },
        Mail::Told { about: None, text: "The bins go out today." },
        Mail::Told { about: Some("Bins"), text: "The bins go out today." },
    ];

    #[test]
    fn a_code_is_in_two_halves() {
        let letter = Mail::Code { purpose: Purpose::NewPassword, code: "12345678" }.letter("Tilee", En);
        assert_eq!(letter.subject, "1234 5678 is your Tilee code");
        assert_eq!(
            letter.text,
            "Hello,\n\nhere is the code to set a new password for your Tilee account:\n\n    1234 5678\n\nEnter it on the page where you asked for it. It works for 10 minutes.\n\nIf you didn't ask for it, you can ignore this e-mail. Your password stays as it is.\n\nNever give this code to anyone. Tilee will never ask you for it, not by phone, not in a chat and not by e-mail.\n\nThis address doesn't receive replies. Questions? Ask the person who invited you to Tilee.\n"
        );
    }

    #[test]
    fn every_mail_names_the_app_and_says_that_nobody_reads_a_reply() {
        for mail in MAILS {
            for (language, replies) in [(En, "This address doesn't receive replies."), (De, "An diese Adresse kannst du nicht antworten.")] {
                let Letter { subject, text } = mail.letter("Example", language);
                assert!(text.contains(replies) && text.contains("Example"), "{text}");
                assert!(subject.contains("Example") && !subject.contains('\n'), "{subject}");
                assert!(!text.contains("Tilee"), "{text}");
            }
            assert_ne!(mail.letter("Example", En).text, mail.letter("Example", De).text, "{mail:?}");
        }
    }

    #[test]
    fn no_mail_has_a_link_but_the_one_to_the_board_that_is_ready() {
        for mail in MAILS {
            for language in Language::ALL {
                let has_link = mail.letter("Example", language).text.contains("https://");
                assert_eq!(has_link, matches!(mail, Mail::WorkspaceReady { .. }), "{mail:?}");
            }
        }
    }

    #[test]
    fn every_report_has_its_kind() {
        let reports = [
            Report::WorkspaceFailed { handle: "anna", code: "", message: "" },
            Report::WorkspaceWaits { handle: "anna", message: "" },
            Report::WorkspaceWakeFailed { handle: "anna", code: "", message: "" },
            Report::PasskeysMoved { from: "a.example.org", to: "b.example.org", passkeys: 2, accounts: 1 },
            Report::WorkspaceToRemove { handle: "anna", reason: "", until: "", command: "" },
            Report::Test,
        ];
        assert_eq!(reports.map(|report| report.kind()), Report::KINDS);
        assert!(MAILS.iter().all(|mail| !Report::KINDS.contains(&mail.kind())));
    }

    #[test]
    fn a_new_password_ends_the_other_ways_to_sign_in() {
        assert_eq!([Ended::of(0, 0), Ended::of(2, 0), Ended::of(0, 1), Ended::of(1, 1)], [None, Some(Ended::Passkeys), Some(Ended::SignIns), Some(Ended::Both)]);
        let text = |with| Mail::PasswordSet { handle: "anna", with }.letter("Tilee", En).text;
        assert!(
            text(SetWith::Code(Some(Ended::Passkeys)))
                .contains("\n\nIts passkeys were removed with it, as with every new password. Add them again in Settings, Signing in, if you want them.\n\n")
        );
        assert!(
            text(SetWith::Link(Ended::SignIns))
                .contains(" Its sign-ins with other services were removed with it, as with every new password: add them again in Settings if you want them.\n\n")
        );
        assert!(!text(SetWith::Code(None)).contains("removed"));
    }

    #[test]
    fn what_a_person_is_told_is_sent_as_it_is_under_one_line() {
        let told = |about| Mail::Told { about, text: " {app} says {about}\n" }.letter("Tilee", En);
        assert!(told(None).text.starts_with("{app} says {about}\n\n-- \nSent by your Tilee board, "));
        assert_eq!(told(None).subject, "Tilee: from your assistant");
        assert_eq!(told(Some("Bins\r\nBcc: ben@example.org ")).subject, "Tilee: Bins Bcc: ben@example.org");
        assert_eq!(told(Some(" \n\u{2028} ")).subject, "Tilee: from your assistant");
    }

    #[test]
    fn a_report_leaves_out_what_is_empty() {
        let report = Report::WorkspaceFailed { handle: "anna", code: "no_space", message: " " }.letter("Tilee");
        assert_eq!(report.subject, "Tilee: the workspace of @anna could not be made");
        assert!(report.text.starts_with("no_space\n\nTry again in Settings, Accounts, or on the server with provision anna.\n\nThis address"), "{}", report.text);
    }
}
