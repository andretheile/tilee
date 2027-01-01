// Die deutschen Sätze, die nur settings/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const settings = {
  Advanced: 'Erweitert',
  'The settings could not be loaded. Check your connection, or reload the page.':
    'Die Einstellungen konnten nicht geladen werden. Prüf deine Verbindung oder lade die Seite neu.',
  // --- The account menu and the settings' entries (entry/AccountMenu.tsx, settings-place.ts) ------------
  'The data your tiles keep on this server, of what it keeps for you':
    'Wie viel deine Kacheln auf diesem Server speichern, gemessen an dem, was er für dich bereithält',
  'Tile data: {used} of {limit}': 'Kachel-Daten: {used} von {limit}',
  'Your files and database together, of the space you have': 'Deine Dateien und deine Datenbank zusammen, gemessen an deinem Platz',
  'Files and database: {used} of {limit}': 'Dateien und Datenbank: {used} von {limit}',
  // The settings' headings, and the names of their entries.
  Data: 'Daten',
  // --- Addresses and codes: signing in, registering, a forgotten password, the account's address (entry/)
  'Add one to sign in with it, and to set a new password yourself if you ever forget yours. Other people on {app} never see it.':
    'Füg eine hinzu, um dich mit ihr anzumelden und selbst ein neues Passwort festzulegen, falls du deins mal vergisst. Andere bei {app} sehen sie nie.',
  // --- Shared with me (sharing/) ----------------------------------------------------------------
  Admin: 'Admin',
  // --- History (History) ---------------------------------------------------------------------------
  'Every saved version of your board. Restoring adds a new version; tile data stays as it is.':
    'Jede gespeicherte Version deines Boards. Wiederherstellen legt eine neue Version an; die Daten der Kacheln bleiben, wie sie sind.',
  // --- Agents: the panel ---------------------------------------------------------------------------
  'You sign in with your own account on the vendor\'s own site: this board never sees your password.':
    'Du meldest dich mit deinem eigenen Konto auf der Website des Anbieters an: Dieses Board sieht dein Passwort nie.',
  // --- Settings: the window, its list and its search (settings/) --------------------------------------
  // Wo etwas ist, in einem Satz: „Einstellungen, Schlüssel und Passwörter“. Der Name des Eintrags genau wie in der Liste.
  'Search the settings': 'Einstellungen durchsuchen',
  Search: 'Suchen',
  'No setting matches “{text}”.': 'Keine Einstellung passt zu „{text}“.',
  'Back to the settings': 'Zurück zu den Einstellungen',
  'Leaves the settings': 'Verlässt die Einstellungen',
  // Weitere Wörter, unter denen die Suche einen Eintrag findet.
  'theme design style appearance dark light mode night colour color background wallpaper picture photo image font text letters bigger size corners spacing slow animations wall mode tablet kiosk screen#search':
    'Aussehen Thema Design Stil Darstellung dunkel hell Modus Dunkelmodus Nacht Farbe Hintergrund Hintergrundbild Bild Foto Schrift Schriftgröße Buchstaben Textgröße größer Ecken Abstand langsam Animationen Wandmodus Wand Tablet Kiosk Bildschirm',
  'AI agent login sign in connect disconnect account subscription plan usage limit Claude Anthropic ChatGPT OpenAI Codex Gemini Google Antigravity GitHub Copilot Grok OpenCode pause sleep workspace#search': 'KI Agent Login anmelden Anmeldung verbinden trennen Konto Abo Tarif Nutzung Limit Claude Anthropic ChatGPT OpenAI Codex Gemini Google Antigravity GitHub Copilot Grok OpenCode Pause schlafen Arbeitsbereich',
  'AI model thinking level effort speed faster smarter cost price usage tokens#search':
    'KI Modell Denken Denkstufe Geschwindigkeit schneller klüger Kosten Preis Verbrauch Tokens',
  'web sites online search the web#search': 'Web Websites online suchen',
  'schedule daily every day repeat automatic prompt reminder remind alarm#search': 'Zeitplan täglich jeden Tag regelmäßig wiederholen automatisch Auftrag Erinnerung erinnern Wecker',
  'rule rules check watch warn conflict missing clash plan plans#search': 'Regel Regeln prüfen aufpassen warnen Konflikt fehlt Überschneidung Plan Pläne',
  'Telegram mail email messages push alerts reminder remind phone device#search': 'Telegram E-Mail Nachrichten Mitteilungen Benachrichtigungen Meldung Push Hinweis Alarm Erinnerung erinnern Handy Gerät',
  'playbook instructions rules follow switch off#search': 'Playbook Anweisungen Regeln befolgen ausschalten abschalten',
  'key secret token password API credentials#search': 'Token Secret Secrets Geheimnis Passwort Kennwort API Zugangsdaten',
  'tables SQL storage space queries#search': 'Tabellen SQL Speicher Speicherplatz Abfragen',
  'repository packages PyPI Python settings Einstellungen#search': 'Repository Pakete PyPI Python settings Einstellungen',
  'repository sites push deploy#search': 'Repository Sites veröffentlichen',
  'container computer server cloud hosted pairing#search': 'Container Computer Server Cloud gehostet koppeln',
  'profile public website address link share search engines Explore#search': 'Profil öffentlich Website Adresse Link teilen Suchmaschinen Entdecken',
  'project switch managers#search': 'Projekt wechseln verwalten',
  'people groups audience share family friends contacts#search': 'Personen Gruppen Publikum teilen Freigabe Familie Freunde Kontakte',
  'privacy shown name question ask stop#search': 'Privatsphäre Name zeigen Fragen fragen keine',
  'admin users people members delete mail address handle workspace terms#search':
    'Admin Benutzer Personen Mitglieder löschen E-Mail Adresse Benutzername Arbeitsbereich Nutzungsbedingungen',
  'admin model open computer graphics card GPU Mac Ollama OpenRouter key paid price limit#search':
    'Admin Server KI Modell offenes Computer Grafikkarte GPU Mac Ollama OpenRouter Schlüssel bezahlt Preis Grenze Limit',
  'admin invite invitation link registration sign up places#search': 'Admin einladen Einladung Link Registrierung anmelden Plätze',
  'admin GitHub gallery pull request#search': 'Admin GitHub Galerie Pull-Request',
  'mail email password change forgotten code login#search': 'E-Mail Passwort Kennwort ändern vergessen Code Login',
  'clock time summer time place region#search': 'Uhr Uhrzeit Sommerzeit Ort Region',
  'password sign in login device fingerprint face security#search': 'Passwort Kennwort anmelden Login Gerät Fingerabdruck Gesicht Sicherheit',
  'password sign in service account login security#search': 'Passwort Kennwort anmelden Dienst Konto Login Sicherheit',
  'export zip backup data copy#search':
    'Export ZIP Backup Sicherung Daten Kopie herunterladen',
  'leave delete close account privacy#search': 'verlassen löschen Konto schließen kündigen Datenschutz',
  'rename called display name#search': 'umbenennen heißen Anzeigename Name ändern',
  'login log in security#search': 'Login einloggen Anmeldung Sicherheit',
  'change new password security#search': 'ändern neues Passwort Kennwort Sicherheit',
  'What other people see with what you share. Your handle stays as it is.': 'Was andere bei dem sehen, was du teilst. Dein Benutzername bleibt, wie er ist.',
  'Your handle stays as it is.': 'Dein Benutzername bleibt, wie er ist.',
  'Your account has no password so far. With one you can sign in without the other service too. Your passkeys and sign-ins stay.':
    'Dein Konto hat bisher kein Passwort. Mit einem kannst du dich auch ohne den anderen Dienst anmelden. Deine Passkeys und Anmeldungen bleiben.',
  'A new password signs you out everywhere but here. Your passkeys and your sign-ins with other services stay. They go only when you set a new password after “Forgot your password?” on the sign-in page.':
    'Ein neues Passwort meldet dich überall außer hier ab. Deine Passkeys und deine Anmeldungen über andere Dienste bleiben. Sie gehen nur, wenn du auf der Anmeldeseite nach „Passwort vergessen?“ ein neues festlegst.',
  // --- Settings: the dialog and its tabs -----------------------------------------------------------
  'undo restore back version backup older earlier recover deleted removed tile changes#search':
    'rückgängig wiederherstellen zurück Version Backup Sicherung älter früher gelöscht entfernt Kachel Änderungen',
  'Sprache Deutsch German English Englisch translate translation#search': 'language Deutsch German English Englisch übersetzen Übersetzung',
  'Signs you out in this browser. Your board and your routines go on, and your other devices stay signed in.':
    'Meldet dich in diesem Browser ab. Dein Board und deine Routinen laufen weiter, und deine anderen Geräte bleiben angemeldet.',
  'Signs you out in this browser. Your other devices stay signed in.': 'Meldet dich in diesem Browser ab. Deine anderen Geräte bleiben angemeldet.',
  'log out logout log off sign off leave switch account#search': 'ausloggen Logout abmelden verlassen Konto wechseln',
  'The private place where your AI builds your tiles and where their small scripts and your routines run: on this server, or on your own computer.':
    'Der private Ort, an dem deine KI deine Kacheln baut und an dem ihre kleinen Skripte und deine Routinen laufen: auf diesem Server oder auf deinem eigenen Computer.',
  AI: 'KI',
  'Keys and passwords that your tiles’ scripts need. A script gets only the ones its tile names.':
    'Schlüssel und Passwörter, die die Skripte deiner Kacheln brauchen. Ein Skript bekommt nur die, die seine Kachel nennt.',
  'What is kept for you over time, for tiles to ask questions of. Scripts and your AI fill it; tiles only read it, through the queries they declare.':
    'Was über die Zeit für dich gesammelt wird, damit Kacheln darin nachfragen können. Skripte und deine KI füllen sie; Kacheln lesen sie nur, über die Abfragen, die sie angeben.',
  'Your board as other people may see it, at an address of its own.': 'Dein Board, wie andere es sehen dürfen, unter einer eigenen Adresse.',
  'Who can make an account here, the places left, and links for people you invite. Each link makes one account.':
    'Wer hier ein Konto anlegen kann, die freien Plätze, und Links für Leute, die du einlädst. Jeder Link ergibt ein Konto.',
  'Who can make an account here, and links for people you invite. Each link makes one account.':
    'Wer hier ein Konto anlegen kann, und Links für Leute, die du einlädst. Jeder Link ergibt ein Konto.',
  // --- Settings: Arrange each morning (day/ArrangeMorning.tsx) ---------------------------------------
  'A routine of yours that sends you a message about the day each morning and puts your tiles in the order of what matters today.':
    'Eine Routine von dir, die dir jeden Morgen eine Nachricht zum Tag schickt und deine Kacheln danach ordnet, was heute zählt.',
  'morning day summary order arrange routine automatic sort#search': 'Morgen Tag Überblick Reihenfolge anordnen Routine automatisch sortieren',
  // --- The tiles' instructions for the assistant (Playbooks) --------------------------
  'Tiles can carry instructions that your assistant follows when it works with them. Here are all of them; each one can be switched off.':
    'Kacheln können Anweisungen mitbringen, die dein Assistent befolgt, wenn er mit ihnen arbeitet. Hier stehen alle; jede lässt sich ausschalten.',
  // --- Settings: Notifications (Channels) --------------------------
  'Besides the board, your assistant can reach you here. Only this is ever sent: the answers to what you write from there, the results of the routines you choose in the routines panel, questions from people you share tiles with, and what the assistant sends on purpose, where you allow it below.': 'Außer auf dem Board kann dein Assistent dich hier erreichen. Gesendet wird immer nur das: die Antworten auf das, was du von dort schreibst, die Ergebnisse der Routinen, die du in der Routinen-Übersicht auswählst, Fragen von Leuten, mit denen du Kacheln teilst, und was der Assistent dir absichtlich schickt, wo du es unten erlaubst.',
  // --- Settings: Publishing (Sources) -----------------------------------------
  'A project of your own, such as a website with its own build, can publish tiles and sites into this account. Each source gets a key that can do that and nothing else: it reads nothing, and it replaces only what it published itself.':
    'Ein eigenes Projekt, etwa eine Website mit eigenem Build, kann Kacheln und Websites in dieses Konto veröffentlichen. Jede Quelle bekommt einen Schlüssel, der genau das kann und sonst nichts: Er liest nichts, und er ersetzt nur, was die Quelle selbst veröffentlicht hat.',
  // --- Passkeys: signing in, Settings, the notice (Passkeys.tsx) ---------------
  'A passkey signs you in with your device: your fingerprint, your face or its PIN, and no password to type. Your password stays and works as before. A password set after “Forgot your password?” removes every passkey and every sign-in with another service.':
    'Ein Passkey meldet dich mit deinem Gerät an: mit deinem Fingerabdruck, deinem Gesicht oder seiner PIN, ohne ein Passwort zu tippen. Dein Passwort bleibt und funktioniert wie bisher. Ein Passwort, das du nach „Passwort vergessen?“ festlegst, entfernt alle Passkeys und alle Anmeldungen über andere Dienste.',
  // --- Sign-ins through other services: the buttons, a failure, the sign-up, Settings, confirming (SignIns.tsx)
  'You sign in here with an account you have at another service. That service learns that you signed in here, and when; this server keeps only which service it is and the id it gives you.':
    'Du meldest dich hier mit einem Konto an, das du bei einem anderen Dienst hast. Dieser Dienst erfährt, dass du dich hier angemeldet hast, und wann; dieser Server speichert nur, welcher Dienst es ist, und die Kennung, die er dir gibt.',
  'Sign in with an account you have at another service instead of typing your password. That service learns that you signed in here, and when; this server keeps only which service it is and the id it gives you. Your password stays and works as before. A password set after “Forgot your password?” removes every sign-in with another service and every passkey.':
    'Melde dich mit einem Konto an, das du bei einem anderen Dienst hast, statt dein Passwort zu tippen. Dieser Dienst erfährt, dass du dich hier angemeldet hast, und wann; dieser Server speichert nur, welcher Dienst es ist, und die Kennung, die er dir gibt. Dein Passwort bleibt und funktioniert wie bisher. Ein Passwort, das du nach „Passwort vergessen?“ festlegst, entfernt alle Anmeldungen über andere Dienste und alle Passkeys.',
  // --- Settings, Account: downloading one's tiles (Export.tsx) -----------------
  // --- Settings: Database --------------------------------------------------------------------------
  'The number of rows is the database’s own estimate.': 'Die Zeilenzahl schätzt die Datenbank selbst.',
  'Files: {used} of {limit} (no database yet)': 'Dateien: {used} von {limit} (noch keine Datenbank)',
  // --- Routines: a proposal and what changed -------------------------------------------------------
  'Discard your changes?': 'Änderungen verwerfen?',
  'Keep editing': 'Weiter bearbeiten',
  // --- Routines: the panel -------------------------------------------------------------------------
  'Prompts your assistant runs by itself on a schedule. Their answers appear in the assistant’s conversation.':
    'Aufträge, die dein Assistent nach Zeitplan von selbst ausführt. Die Antworten erscheinen in der Unterhaltung mit dem Assistenten.',
  'Times are in {zone}.': 'Die Zeiten gelten für {zone}.',
  // --- Settings, Accounts: every account on the server (Accounts.tsx) -----------------------------
  'Only administrators see this list and its e-mail addresses. Invitations and their notes are in {place}.':
    'Nur Admins sehen diese Liste und ihre E-Mail-Adressen. Einladungen und ihre Notizen findest du unter {place}.',
  'AI models that this server has for the people here, who then need no subscription of their own: on computers of yours, or paid ones with your key. You say who may use which. One on a computer answers one question after another.':
    'KI-Modelle, die dieser Server für die Leute hier hat, die dann kein eigenes Abo brauchen: auf Computern von dir oder bezahlte mit deinem Schlüssel. Du sagst, wer welches nutzen darf. Eins auf einem Computer beantwortet eine Frage nach der anderen.',
  // --- Page accounts -------------------------------------------------------------------------------
  'An account for a thing rather than a person, such as a project, with its own board and page. Nobody signs in to it: the people who manage it switch into it.':
    'Ein Konto für eine Sache statt für eine Person, etwa ein Projekt, mit eigenem Board und eigener Seite. Niemand meldet sich darin an: Wer es verwaltet, wechselt hinein.',
  // --- A tile that knows its people -------------------------------------
  'A tile that is shared with you by name, and whose owner let it know its people, asks you once whether it may show your name. Here are your answers, and the marks you set there. What a tile kept in its data while it showed your name stays there after a no.':
    'Eine Kachel, die mit dir namentlich geteilt ist und deren Besitzerin oder Besitzer sie ihre Menschen kennen lässt, fragt dich einmal, ob sie deinen Namen zeigen darf. Hier sind deine Antworten und die Markierungen, die du dort gesetzt hast. Was eine Kachel in ihren Daten festgehalten hat, während sie deinen Namen zeigte, bleibt dort nach einem Nein.',
  // --- Projects: repositories and packages from PyPI ---
  'A project is a program from a repository or as packages from PyPI, such as your own sync or someone’s open-source tool, that tiles can use. Each runs as a user of its own and reaches only the hosts listed here. Nothing is added or changed without your yes here; at most {n} projects.':
    'Ein Projekt ist ein Programm aus einem Repository oder als Pakete von PyPI, etwa deine eigene Synchronisierung oder das Open-Source-Werkzeug von jemandem, das Kacheln nutzen können. Jedes läuft als eigener Benutzer und erreicht nur die hier genannten Hosts. Ohne dein Ja hier wird nichts hinzugefügt oder geändert; höchstens {n} Projekte.',
  'Tiles and looks that people of this server propose for the gallery shared with everyone. Look at each before you send it: it is proposed publicly there, named as proposed by its person’s handle.':
    'Kacheln und Looks, die Leute dieses Servers für die Galerie vorschlagen, die mit allen geteilt wird. Sieh dir alles an, bevor du es schickst: Es wird dort öffentlich vorgeschlagen, mit dem Benutzernamen der Person, die es vorgeschlagen hat.',
  // --- Proposals for everyone, through the server's App at the gallery's host ----------------------------
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  'home network smart home plug Raspberry Pi local device#search': 'Connector Heimnetz Smart Home smarte Steckdose Raspberry Pi lokal Gerät',
  'A connector is a small program on a computer in your home, such as a Raspberry Pi, that runs the scripts of the tiles you allow there. Only it reaches your home network, a smart plug for example, and it runs nothing of a tile before you allow that tile on your board.':
    'Ein Connector ist ein kleines Programm auf einem Computer bei dir zu Hause, etwa einem Raspberry Pi, das die Skripte der Kacheln ausführt, die du dort erlaubst. Nur er erreicht dein Heimnetz, zum Beispiel eine smarte Steckdose, und er führt nichts von einer Kachel aus, bevor du diese Kachel auf deinem Board erlaubt hast.',
  // --- the mailbox (Settings, Mailbox) ---
  'Your mail, for your assistant and its routines to read. Only read: nothing is sent, moved or deleted.':
    'Deine E-Mail, damit dein Assistent und seine Routinen sie lesen. Nur lesen: Nichts wird gesendet, verschoben oder gelöscht.',
  'mail email inbox IMAP Gmail Outlook calendar#search': 'E-Mail Mail Posteingang IMAP Gmail Outlook Kalender',
  'Your assistant reads it in its chat and in routines, while its internet is “{off}” or “{search}” ({place}).':
    'Dein Assistent liest es in seinem Chat und in Routinen, solange sein Internet auf „{off}“ oder „{search}“ steht ({place}).',
  'For your calendar, put the Calendar tile from the gallery on your board.': 'Für deinen Kalender setz die Kachel „Kalender“ aus der Galerie auf dein Board.',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'AI apps of yours, such as Claude or ChatGPT, that you let use your board with your assistant’s rights. Each one keeps its access until you remove it here.':
    'Deine KI-Apps, etwa Claude oder ChatGPT, die du mit den Rechten deines Assistenten auf dein Board lässt. Jede behält ihren Zugriff, bis du ihn hier entfernst.',
  'MCP Claude ChatGPT Gemini AI app phone access OAuth#search': 'MCP Claude ChatGPT Gemini KI App Handy Telefon Zugriff OAuth',
  // --- What must fit (day/Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  'Rules you told your assistant, such as “every match has four cars”. {app} checks them by itself, without AI, and says in Today when something does not fit.':
    'Regeln, die du deinem Assistenten gesagt hast, etwa „Jedes Spiel hat vier Autos“. {app} prüft sie selbst, ohne KI, und sagt in „Heute“, wenn etwas nicht passt.',
} as const satisfies Record<string, string>;
