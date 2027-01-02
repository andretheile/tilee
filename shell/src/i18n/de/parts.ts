// Was die Bausteine sagen, aus denen alle Bereiche gemacht sind (parts/). Wie wir schreiben, steht in ../de.ts.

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
  'Can’t reach the server right now. Waiting for it to come back…': 'Der Server ist gerade nicht erreichbar. Warte, bis er wieder da ist …',
  '{app} was updated. Reload the page to continue.': '{app} wurde aktualisiert. Lade die Seite neu, um weiterzumachen.',
  Connecting: 'Verbindet',
  Live: 'Live',
  Reconnecting: 'Verbindet neu',
  Offline: 'Offline',
  'Connecting to the server': 'Verbindung zum Server wird hergestellt',
  'Connected. Changes show up right away': 'Verbunden: Änderungen erscheinen sofort',
  'No connection to the server. Trying again': 'Keine Verbindung zum Server, neuer Versuch läuft',
  'No connection to the server. Trying again soon': 'Keine Verbindung zum Server, gleich ein neuer Versuch',
  // --- Jobs on a tile and in the chat (Jobs) -------------------------------------------------------
  'Waiting for your AI…': 'Warte auf deine KI …',
  // --- A tile's menu and its push address (PushAddress) --------------------------------------------
  'More…': 'Mehr …',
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
  'Couldn’t load the German texts. Check your connection and reload the page.':
    'Die deutschen Texte konnten nicht geladen werden. Prüf deine Verbindung und lade die Seite neu.',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'The server is restarting. Your change will be saved when it’s back.':
    'Der Server startet neu. Deine Änderung wird gespeichert, sobald er wieder da ist.',
  'It couldn’t be written.': 'Es ließ sich nicht schreiben.',
  // --- Open registration & Workspace settings ---
  '1 to {max} characters.': '1 bis {max} Zeichen.',
  'Up to {max} characters. Without a name, the folder is named after its cover tile.':
    'Höchstens {max} Zeichen. Ohne Namen heißt der Ordner wie die Kachel auf seiner Vorderseite.',
  // --- Projects: repositories and packages from PyPI ---
  'Sites it can reach, over https only: {hosts}': 'Es darf erreichen, nur über https: {hosts}',
  'It can’t reach any site.': 'Es darf keinen Host erreichen.',
  'New hosts: {hosts}': 'Neue Hosts: {hosts}',
  'Sites it can no longer reach: {hosts}': 'Hosts, die es nicht mehr erreichen darf: {hosts}',
  '{host} means every address that ends in .{domain}, no matter who owns it. Anyone with a site under that name can receive what the code sends there.':
    '{host} heißt jede Adresse, die auf .{domain} endet, egal, wem sie gehört. Was der Code dorthin schickt, kann jeder empfangen, der unter diesem Namen eine Seite hat.',
  'Once it runs, this code can read and change your files and the tables of your tiles and projects, and the assistant runs its commands for you. It can’t read your keys, passwords and sign-ins, or the folders of other projects.':
    'Sobald er läuft, kann dieser Code deine Dateien und die Tabellen deiner Kacheln und Projekte lesen und ändern, und der Assistent führt seine Befehle für dich aus. Deine Schlüssel, Passwörter und Anmeldungen und die Ordner anderer Projekte kann er nicht lesen.',
  'All packages it names ({n})': 'Jedes Paket, das das Lock nennt (insgesamt: {n})',
  'Package: {name} {version}': 'Paket: {name} {version}',
  'its page on PyPI': 'seine Seite auf PyPI',
  'It comes ready-made from PyPI and is checked before it’s installed (by its hash). None of it runs during installation.':
    'Es kommt fertig von PyPI und wird vor der Installation auf Echtheit geprüft (Hash). Beim Installieren wird nichts davon ausgeführt.',
  'It and {n} other package come ready-made from PyPI and are checked before they’re installed (by their hash). None of it runs during installation.|It and {n} other packages come ready-made from PyPI and are checked before they’re installed (by their hash). None of it runs during installation.':
    'Es und {n} weiteres Paket kommen fertig von PyPI und werden vor der Installation auf Echtheit geprüft (Hash). Beim Installieren wird nichts davon ausgeführt.|Es und {n} weitere Pakete kommen fertig von PyPI und werden vor der Installation auf Echtheit geprüft (Hash). Beim Installieren wird nichts davon ausgeführt.',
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
  'A notification when there’s something for you to do': 'Eine Mitteilung, wenn etwas auf dich wartet',
  'A notification for questions from people you share tiles with': 'Eine Mitteilung für Fragen von Leuten, mit denen du Kacheln teilst',
} as const satisfies Record<string, string>;
