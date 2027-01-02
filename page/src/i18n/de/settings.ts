// Die deutschen Sätze, die nur settings/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const settings = {
  Advanced: 'Erweitert',
  'The settings couldn’t be loaded. Check your connection and reload the page.':
    'Die Einstellungen ließen sich nicht laden. Prüf deine Verbindung und lade die Seite neu.',
  // --- The account menu and the settings' entries (entry/AccountMenu.tsx, settings-place.ts) ------------
  'Space for your tiles’ data': 'Platz für die Daten deiner Tiles',
  'Tile data: {used} of {limit}': 'Tile-Daten: {used} von {limit}',
  'Space for your files and database': 'Platz für deine Dateien und deine Datenbank',
  'Files and database: {used} of {limit}': 'Dateien und Datenbank: {used} von {limit}',
  // The settings' headings, and the names of their entries.
  Data: 'Daten',
  // --- Addresses and codes: signing in, registering, a forgotten password, the account's address (entry/)
  'People on {app} never see it. You can sign in with it and replace a forgotten password.':
    'Andere bei {app} sehen sie nie. Du kannst dich mit ihr anmelden und ein vergessenes Passwort ersetzen.',
  // --- Shared with me (sharing/) ----------------------------------------------------------------
  Admin: 'Admin',
  // --- History (History) ---------------------------------------------------------------------------
  'Every saved version of your board. Restoring one doesn’t change tile data.':
    'Alle gespeicherten Versionen deines Boards. Tile-Daten ändern sich beim Wiederherstellen nicht.',
  // --- Agents: the panel ---------------------------------------------------------------------------
  'You sign in on the provider’s website. Only the provider sees your password.':
    'Du meldest dich auf der Website des Anbieters an. Dein Passwort sieht nur er.',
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
  'playbook instructions rules follow switch off#search': 'Playbook Anweisungen Regeln befolgen ausschalten abschalten Kachel',
  'key secret token password API credentials#search': 'Token Secret Secrets Geheimnis Passwort Kennwort API Zugangsdaten Kachel',
  'tables SQL storage space queries#search': 'Tabellen SQL Speicher Speicherplatz Abfragen Kachel',
  'repository packages PyPI Python settings Einstellungen#search': 'Repository Pakete PyPI Python settings Einstellungen Kachel',
  'repository sites push deploy#search': 'Repository Sites veröffentlichen Kachel',
  'container computer server cloud hosted pairing#search': 'Container Computer Server Cloud gehostet koppeln Kachel',
  'profile public website address link share search engines Explore#search': 'Profil öffentlich Website Adresse Link teilen Suchmaschinen Entdecken Kachel',
  'project switch managers#search': 'Projekt wechseln verwalten',
  'people groups audience share family friends contacts#search': 'Personen Gruppen Publikum teilen Freigabe Familie Freunde Kontakte',
  'privacy shown name question ask stop#search': 'Privatsphäre Name zeigen Fragen fragen keine Kachel',
  'admin users people members delete mail address username handle workspace terms#search':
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
  'Other people see this name when you share something.': 'Diesen Namen sehen andere, wenn du etwas teilst.',
  'This doesn’t change your username.': 'Dein Benutzername ändert sich dadurch nicht.',
  'Lets you sign in without the other service too.': 'Damit kannst du dich auch ohne den anderen Dienst anmelden.',
  'A new password signs you out on all other devices.': 'Ein neues Passwort meldet dich auf allen anderen Geräten ab.',
  // --- Settings: the dialog and its tabs -----------------------------------------------------------
  'undo restore back version backup older earlier recover deleted removed tile changes#search':
    'rückgängig wiederherstellen zurück Version Backup Sicherung älter früher gelöscht entfernt Tile Kachel Änderungen',
  'Sprache Deutsch German English Englisch translate translation#search': 'language Deutsch German English Englisch übersetzen Übersetzung',
  'Only in this browser. Your board and your routines keep running.': 'Nur in diesem Browser. Dein Board und deine Routinen laufen weiter.',
  'Only in this browser. Other devices stay signed in.': 'Nur in diesem Browser. Andere Geräte bleiben angemeldet.',
  'log out logout log off sign off leave switch account#search': 'ausloggen Logout abmelden verlassen Konto wechseln',
  'This is where your AI works and your tiles’ scripts run. It can be this server or your own computer.':
    'Hier arbeitet deine KI und hier laufen die Skripte deiner Tiles. Das kann dieser Server sein oder dein eigener Computer.',
  AI: 'KI',
  'Keys and passwords for your tiles. Each tile only gets its own.':
    'Schlüssel und Passwörter für deine Tiles. Jedes Tile bekommt nur seine eigenen.',
  'Data collected for your tiles. Scripts and your AI fill it.': 'Gesammelte Daten für deine Tiles. Skripte und deine KI füllen sie.',
  'A page of your own with tiles you show to others.': 'Eine eigene Seite mit Tiles, die du anderen zeigst.',
  'Decide who can create an account here. Each invitation makes one account.':
    'Leg fest, wer hier ein Konto anlegen kann. Jede Einladung ergibt ein Konto.',
  'Decide who may create an account here. Each invitation makes one account.':
    'Leg fest, wer hier ein Konto anlegen darf. Jede Einladung ergibt ein Konto.',
  // --- Settings: Arrange each morning (day/ArrangeMorning.tsx) ---------------------------------------
  'Sends you a message about the day every morning and orders your tiles to match.':
    'Schickt dir jeden Morgen eine Nachricht zum Tag und ordnet deine Tiles danach.',
  'morning day summary order arrange routine automatic sort#search': 'Morgen Tag Überblick Reihenfolge anordnen Routine automatisch sortieren Kacheln anordnen',
  // --- The tiles' instructions for the assistant (Playbooks) --------------------------
  'Some tiles come with instructions for your assistant. You can switch them off here.':
    'Manche Tiles bringen Anweisungen für deinen Assistenten mit. Hier kannst du sie ausschalten.',
  // --- Settings: Notifications (Channels) --------------------------
  'How your assistant reaches you outside the board. Choose here what it sends you.':
    'So erreicht dich dein Assistent außerhalb des Boards. Was er dir dort schickt, legst du hier fest.',
  // --- Settings: Publishing (Sources) -----------------------------------------
  'A project of yours can publish tiles and sites into this account. Its key can’t read anything.':
    'Ein eigenes Projekt kann Tiles und Websites in dieses Konto veröffentlichen. Sein Schlüssel kann nichts lesen.',
  // --- Passkeys: signing in, Settings, the notice (Passkeys.tsx) ---------------
  'Sign in with your device’s fingerprint, face or PIN. Your password stays.':
    'Melde dich mit Fingerabdruck, Gesicht oder der PIN deines Geräts an. Dein Passwort bleibt.',
  // --- Sign-ins through other services: the buttons, a failure, the sign-up, Settings, confirming (SignIns.tsx)
  'You sign in with your account at another service. That service learns when you sign in here.':
    'Du meldest dich mit deinem Konto bei einem anderen Dienst an. Der Dienst erfährt, wann du dich hier anmeldest.',
  'Sign in with your account at another service instead of typing your password. That service learns when you do.':
    'Melde dich mit deinem Konto bei einem anderen Dienst an, statt dein Passwort zu tippen. Der Dienst erfährt, wann du das tust.',
  // --- Settings, Account: downloading one's tiles (Export.tsx) -----------------
  // --- Settings: Database --------------------------------------------------------------------------
  'The number of rows is an estimate.': 'Die Zeilenzahl ist geschätzt.',
  'Files: {used} of {limit} (no database yet)': 'Dateien: {used} von {limit} (noch keine Datenbank)',
  // --- Routines: a proposal and what changed -------------------------------------------------------
  'Discard your changes?': 'Änderungen verwerfen?',
  'Keep editing': 'Weiter bearbeiten',
  // --- Routines: the panel -------------------------------------------------------------------------
  'Tasks your assistant does on a schedule. The answers appear in your chat with it.':
    'Aufträge, die dein Assistent nach Zeitplan erledigt. Die Antworten stehen im Chat mit ihm.',
  'Times are in {zone}.': 'Die Zeiten gelten für {zone}.',
  // --- Settings, Accounts: every account on the server (Accounts.tsx) -----------------------------
  'Only admins see this.': 'Das sehen nur Admins.',
  'Invitations are in {place}.': 'Einladungen findest du unter {place}.',
  'With these models, people here don’t need a subscription of their own. They run on your computers, or you pay for them. You choose who can use which.':
    'Mit diesen Modellen brauchen die Leute hier kein eigenes Abo. Sie laufen auf deinen Computern, oder du bezahlst sie. Du wählst, wer welches nutzen darf.',
  // --- Page accounts -------------------------------------------------------------------------------
  'An account for something shared, such as a project, with its own board and page. The people who manage it switch into it.':
    'Ein Konto für etwas Gemeinsames, etwa ein Projekt, mit eigenem Board und eigener Seite. Wer es verwaltet, wechselt hinein.',
  // --- A tile that knows its people -------------------------------------
  'Some shared tiles want to show your name and ask you first. You can change your answers here.':
    'Manche geteilten Tiles möchten deinen Namen zeigen und fragen dich vorher. Hier änderst du deine Antworten.',
  // --- Projects: repositories and packages from PyPI ---
  'Programs your tiles can use, from a repository or PyPI. Each one only reaches the hosts you allow here. You can have up to {n}.':
    'Programme, die deine Tiles nutzen können, aus einem Repository oder von PyPI. Jedes erreicht nur die Hosts, die du hier erlaubst. Höchstens {n}.',
  'People here suggest these tiles and looks for the public gallery. An admin has to check each one before it is sent, because the username is shown.':
    'Leute dieses Servers schlagen diese Tiles und Looks für die öffentliche Galerie vor. Ein Admin muss jeden Vorschlag vor dem Abschicken prüfen, denn der Benutzername steht dabei.',
  // --- Proposals for everyone, through the server's App at the gallery's host ----------------------------
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  'home network smart home plug Raspberry Pi local device#search': 'Connector Heimnetz Smart Home smarte Steckdose Raspberry Pi lokal Gerät Kachel',
  'A small program on a computer in your home, such as a Raspberry Pi. It lets tiles control devices on your home network. You allow each tile separately.':
    'Ein kleines Programm auf einem Computer bei dir zu Hause, etwa einem Raspberry Pi. Darüber steuern Tiles Geräte in deinem Heimnetz. Jedes Tile erlaubst du einzeln.',
  // --- the mailbox (Settings, Mailbox) ---
  'Your assistant and its routines can read your mail, but not send or delete it.':
    'Dein Assistent und seine Routinen können deine Mails lesen, aber nicht senden oder löschen.',
  'mail email inbox IMAP Gmail Outlook calendar#search': 'E-Mail Mail Posteingang IMAP Gmail Outlook Kalender',
  'Your assistant only reads it while its internet is set to “{off}” or “{search}” ({place}).':
    'Dein Assistent liest sie nur, solange sein Internet auf „{off}“ oder „{search}“ steht ({place}).',
  'For your calendar, use the Calendar tile from the gallery.': 'Für deinen Kalender gibt es das Tile „Kalender“ in der Galerie.',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'Let AI apps such as Claude or ChatGPT use your board. They can do what your assistant can.':
    'Lass KI-Apps wie Claude oder ChatGPT auf dein Board. Sie dürfen so viel wie dein Assistent.',
  'MCP Claude ChatGPT Gemini AI app phone access OAuth#search': 'MCP Claude ChatGPT Gemini KI App Handy Telefon Zugriff OAuth',
  // --- What must fit (day/Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  'Rules for your day, such as “every match has four cars”. {app} checks them without AI and tells you in Today when something doesn’t fit.':
    'Regeln für deinen Tag, etwa „Jedes Spiel hat vier Autos“. {app} prüft sie ohne KI und meldet sich in „Heute“, wenn etwas nicht passt.',
} as const satisfies Record<string, string>;
