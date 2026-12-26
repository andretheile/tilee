// Was die Bausteine sagen, aus denen alle Bereiche gemacht sind (parts/, components/). Wie wir schreiben, steht in ../de.ts.

export const parts = {
  'About “{title}”': 'Mehr zu „{title}“',
  // --- Addresses and codes: signing in, registering, a forgotten password, the account's address (entry/)
  // Das Impressum und die Datenschutzerklärung des Betreibers, verlinkt von jeder Seite.
  'The imprint of {app} at {host}.': 'Das Impressum von {app} unter {host}.',
  'The privacy notice of {app} at {host}.': 'Die Datenschutzerklärung von {app} unter {host}.',
  'The terms of use of {app} at {host}.': 'Die Nutzungsbedingungen von {app} unter {host}.',
  'Go to {app}': 'Zu {app}',
  // --- Tiles between servers (sharing/) -----------------------------------------------------
  unproven: 'nicht nachgewiesen',
  // --- The header: connection, workspace, problems, published board (Chrome) -----------------------
  'The server is not reachable right now. Waiting for it to come back…': 'Der Server ist gerade nicht erreichbar. Warte, bis er wieder da ist …',
  '{app} was updated. Reload this page to go on with the new version.': '{app} wurde aktualisiert. Lade diese Seite neu, um mit der neuen Version weiterzumachen.',
  Connecting: 'Verbindet',
  Live: 'Live',
  Reconnecting: 'Verbindet neu',
  Offline: 'Offline',
  'Connecting to the server': 'Verbindung zum Server wird hergestellt',
  'Connected: changes appear as they happen': 'Verbunden: Änderungen erscheinen sofort',
  'Lost the connection to the server; trying again': 'Verbindung zum Server verloren; neuer Versuch läuft',
  'Not connected to the server; retrying shortly': 'Nicht mit dem Server verbunden; gleich ein neuer Versuch',
  // --- Jobs on a tile and in the chat (Jobs) -------------------------------------------------------
  'Waiting for your AI…': 'Warte auf deine KI …',
  // --- A tile's menu and its push address (PushAddress) --------------------------------------------
  'More…': 'Mehr…',
  'Published by {source}, {version}': 'Veröffentlicht von {source}, {version}',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  'An invisible character, or one that changes the direction of text': 'Ein unsichtbares Zeichen oder eins, das die Richtung des Textes ändert',
  // --- Chat: formatted answers (Markdown) ----------------------------------------------------------
  'Copy code': 'Code kopieren',
  // --- Settings: Look ------------------------------------------------------------------------------
  'Week {n}': 'KW {n}',
  '{n} day left|{n} days left': 'noch {n} Tag|noch {n} Tage',
  'Last day of the year': 'Letzter Tag des Jahres',
  'New moon': 'Neumond',
  'Waxing crescent': 'Zunehmende Mondsichel',
  'First quarter': 'Erstes Viertel',
  'Waxing moon': 'Zunehmender Mond',
  'Full moon': 'Vollmond',
  'Waning moon': 'Abnehmender Mond',
  'Last quarter': 'Letztes Viertel',
  'Waning crescent': 'Abnehmende Mondsichel',
  // --- The First steps card on the board (FirstSteps.tsx) ------------------------------------------
  'Next step': 'Nächster Schritt',
  'To do': 'Offen',
  'In progress': 'Läuft',
  'Not possible yet': 'Noch nicht möglich',
  // --- Language ------------------------------------------------------------------------------------
  // Shown on a page that is in English, when the German texts did not come; it needs its German for the catalog to be complete.
  'The German texts could not be loaded. Check your connection and try again, or reload the page.': 'Die deutschen Texte konnten nicht geladen werden. Prüf deine Verbindung und versuch es nochmal oder lade die Seite neu.',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'The server is restarting. Your change is not saved yet; it is sent when the server is back.':
    'Der Server startet neu. Deine Änderung ist noch nicht gespeichert; sie wird gesendet, sobald er wieder da ist.',
  'It could not be written.': 'Es ließ sich nicht schreiben.',
  // --- Open registration & Workspace settings ---
  '1 to {max} characters.': '1 bis {max} Zeichen.',
  'At most {max} characters. Left empty, the folder has its cover tile’s name.': 'Höchstens {max} Zeichen. Leer gelassen heißt der Ordner wie seine Vorderseiten-Kachel.',
  // --- Projects: repositories and packages from PyPI ---
  'It may reach, over https only: {hosts}': 'Es darf erreichen, nur über https: {hosts}',
  'It may reach no host.': 'Es darf keinen Host erreichen.',
  'New hosts: {hosts}': 'Neue Hosts: {hosts}',
  'Hosts it may no longer reach: {hosts}': 'Hosts, die es nicht mehr erreichen darf: {hosts}',
  '{host} means every address that ends in .{domain}, whoever runs it: what the code sends there, anyone with a site under that name can receive.':
    '{host} heißt jede Adresse, die auf .{domain} endet, wer immer sie betreibt: Was der Code dorthin schickt, kann jeder empfangen, der unter diesem Namen eine Seite hat.',
  'Once it runs, this code will be able to read and change your tiles’ tables (and those of your other projects) and your files, and the assistant runs its commands for you. It runs as a user of its own and cannot read your keys and passwords, your sign-ins or other projects’ folders.':
    'Sobald er läuft, kann dieser Code die Tabellen deiner Kacheln (und die deiner anderen Projekte) und deine Dateien lesen und ändern, und der Assistent führt seine Befehle für dich aus. Er läuft als eigener Benutzer und kann deine Schlüssel und Passwörter, deine Anmeldungen und die Ordner anderer Projekte nicht lesen.',
  'Every package the lock names (in all: {n})': 'Jedes Paket, das das Lock nennt (insgesamt: {n})',
  'Package: {name} {version}': 'Paket: {name} {version}',
  'its page on PyPI': 'seine Seite auf PyPI',
  'It comes from PyPI as a ready-made package, checked against its hash before it is installed; nothing of it is built or run while it is installed.':
    'Es kommt als fertiges Paket von PyPI und wird vor der Installation mit seinem Hash geprüft; beim Installieren wird nichts davon gebaut oder ausgeführt.',
  'It and {n} other package come from PyPI as ready-made packages, each checked against its hash before it is installed; nothing of them is built or run while they are installed.|It and {n} other packages come from PyPI as ready-made packages, each checked against its hash before it is installed; nothing of them is built or run while they are installed.':
    'Es und {n} weiteres Paket kommen als fertige Pakete von PyPI, jedes vor der Installation mit seinem Hash geprüft; beim Installieren wird nichts davon gebaut oder ausgeführt.|Es und {n} weitere Pakete kommen als fertige Pakete von PyPI, jedes vor der Installation mit seinem Hash geprüft; beim Installieren wird nichts davon gebaut oder ausgeführt.',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  // Worum ein Lauf in den Einstellungen bittet: Änderungen, ein Schlüssel, eine Seite (ChangeCard.tsx, chat/AskedSettings.tsx, page/notices/chat.tsx).
  'Model of the builder': 'Modell des Builders',
  'Model of the assistant': 'Modell des Assistenten',
  'Model for routines': 'Modell für Routinen',
  'Thinking level of the builder': 'Denkstufe des Builders',
  'Thinking level of the assistant': 'Denkstufe des Assistenten',
  'Thinking level for routines': 'Denkstufe für Routinen',
  'Telegram when the assistant wants to tell you something': 'Telegram, wenn der Assistent dir etwas sagen will',
  'Telegram for questions from people you share tiles with': 'Telegram für Fragen von Leuten, mit denen du Kacheln teilst',
  'Mail from your board': 'Mail von deinem Board',
  'Mail when the assistant wants to tell you something': 'Mail, wenn der Assistent dir etwas sagen will',
  'A notification when the assistant wants to tell you something': 'Eine Mitteilung, wenn der Assistent dir etwas sagen will',
  'A notification when something waits for you': 'Eine Mitteilung, wenn etwas auf dich wartet',
  'A notification for questions from people you share tiles with': 'Eine Mitteilung für Fragen von Leuten, mit denen du Kacheln teilst',
} as const satisfies Record<string, string>;
