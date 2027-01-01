// Die deutschen Sätze, die nur page/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const page = {
  // --- A Tilee of one's own (SelfHostPage.tsx) ----------------------------------------------------
  'A Tilee of your own': 'Dein eigenes Tilee',
  'It runs on a computer at your home. Your family opens it in the browser, on the phone too, and everything they put there stays on that computer.':
    'Es läuft auf einem Rechner bei dir zu Hause. Deine Familie öffnet es im Browser, auch auf dem Handy, und alles, was ihr dort ablegt, bleibt auf diesem Rechner.',
  'Download Tilee Server': 'Lade Tilee Server herunter',
  'Open this page on the computer that Tilee should run on.': 'Öffne diese Seite auf dem Computer, auf dem Tilee laufen soll.',
  'Your computer': 'Dein Rechner',
  'Download for {system}': 'Für {system} herunterladen',
  'For a Raspberry Pi and other ARM computers': 'Für Raspberry Pi und andere ARM-Rechner',
  'For one of the last three versions of macOS, with an Apple or an Intel processor and at least 8 GB of memory.':
    'Für eine der letzten drei Versionen von macOS, mit Apple- oder Intel-Prozessor und mindestens 8 GB Arbeitsspeicher.',
  'For Windows 10 or 11 with 64 bits and at least 8 GB of memory.': 'Für Windows 10 oder 11 mit 64 Bit und mindestens 8 GB Arbeitsspeicher.',
  'For Debian, Ubuntu and systems based on them, with at least 4 GB of memory. For any other Linux, use the command below.':
    'Für Debian, Ubuntu und was darauf aufbaut, mit mindestens 4 GB Arbeitsspeicher. Für jedes andere Linux gibt es unten den Befehl.',
  Then: 'Danach',
  // The words in bold are what macOS and Windows themselves have there.
  'Open the file, then “Tilee Server” in it. macOS refuses the first time, because Apple doesn’t know this app. Open the System Settings, go to {place}, scroll down to “Security” and press {button}.':
    'Öffne die Datei und darin „Tilee Server“. Beim ersten Mal weigert sich macOS, weil Apple diese App nicht kennt. Öffne die Systemeinstellungen, geh zu {place}, scrolle hinunter zu „Sicherheit“ und drücke auf {button}.',
  'Privacy & Security#macos': 'Datenschutz & Sicherheit',
  'Open Anyway#macos': 'Dennoch öffnen',
  'Open the file. Windows shows a blue window the first time, because Microsoft doesn’t know this app. Press {more}, then {button}.':
    'Öffne die Datei. Beim ersten Mal zeigt Windows ein blaues Fenster, weil Microsoft diese App nicht kennt. Drücke auf {more} und dann auf {button}.',
  'More info#windows': 'Weitere Informationen',
  'Run anyway#windows': 'Trotzdem ausführen',
  'Open the file, which installs it, then open “Tilee Server” among your apps.': 'Öffne die Datei, das installiert es, und öffne dann „Tilee Server“ bei deinen Apps.',
  'A page opens in your browser and asks a few questions, such as how your family gets to your Tilee. It installs everything else by itself. That includes Docker, a program that keeps Tilee apart from the rest of the computer and is free for private use.':
    'In deinem Browser öffnet sich eine Seite und stellt ein paar Fragen, etwa wie deine Familie zu deinem Tilee kommt. Was fehlt, installiert sie von selbst. Dazu gehört Docker, ein Programm, das Tilee vom Rest des Rechners trennt und privat kostenlos ist.',
  'At the end it shows a link. If your Tilee gets a new address on the internet, this takes up to 20 minutes, and the page shows how far it is. Open the link, choose a password, and invite the others.':
    'Am Ende zeigt sie einen Link. Eine neue Adresse im Internet braucht dafür bis zu 20 Minuten, und die Seite sagt, wie weit es ist. Öffne den Link, wähle ein Passwort und lade die anderen ein.',
  'Leave the computer on. Nobody can get in while it is off or asleep. Open “Tilee Server” again whenever you want to invite somebody, make a backup, update or remove it all.':
    'Der Rechner muss anbleiben: Ist er aus oder im Ruhezustand, kommt niemand herein. Öffne „Tilee Server“ wieder, wenn du jemanden einladen, etwas sichern, aktualisieren oder alles entfernen möchtest.',
  'In a terminal': 'Im Terminal',
  'For a rented server, or any computer with {docker} 26 or later. It asks the same questions there.':
    'Für einen gemieteten Server oder jeden Rechner mit {docker} ab Version 26. Dort kommen dieselben Fragen.',
  'More about it': 'Mehr dazu',
  'Tilee is open source, under the Apache License 2.0. The files here are built from the source on GitHub, where everybody can see how.':
    'Tilee ist quelloffen, unter der Apache-Lizenz 2.0. Die Dateien hier entstehen aus dem Quellcode auf GitHub, wo alle sehen können, wie.',
  'The guide, with every way to reach it': 'Die Anleitung, mit allen Wegen dorthin',
  // --- Shared with me (sharing/) ----------------------------------------------------------------
  'There is no tile at this address, or it isn’t shared with you.': 'Diese Kachel gibt es nicht, oder sie ist nicht mit dir geteilt.',
  // --- Tiles between servers (sharing/) -----------------------------------------------------
  '{name} offers you “{title}”': '{name} bietet dir „{title}“ an',
  'From @{address}.': 'Von @{address}.',
  // --- Jobs on a tile and in the chat (Jobs) -------------------------------------------------------
  'Clear this result': 'Dieses Ergebnis ausblenden',
  'A look by @{handle}.': 'Ein Look von @{handle}.',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  // The notebook came onto a board that was there before it (page/notices/gallery.tsx).
  'New on your board: {title}': 'Neu auf deinem Board: {title}',
  'For your own notes, which you can link to each other. It’s at the bottom of your board. If you don’t need it, just take it off.':
    'Für deine eigenen Notizen, die du miteinander verknüpfen kannst. Es liegt ganz unten auf dem Board. Brauchst du es nicht, nimm es einfach herunter.',
  // A copy for others is ready (page/notices/gallery.tsx).
  'Your copy of “{title}” is ready': 'Deine Kopie von „{title}“ ist fertig',
  'With made-up data instead of yours. Look it over, then decide who can have it.':
    'Mit ausgedachten Daten statt deiner. Sieh sie dir an und entscheide dann, wer sie nehmen darf.',
  // --- Wall mode (Look, and the wall itself) -------------------------------------------------------
  'Leave wall mode': 'Wandmodus beenden',
  'As of {time}. Waiting for a connection…': 'Stand {time}. Warte auf die Verbindung …',
  'This screen is signed out. Sign in here to see the board again.':
    'Dieser Bildschirm ist abgemeldet. Melde dich hier an, dann zeigt er das Board wieder.',
  'The screen is black at night. Tap it or press a key to see the board for a minute.':
    'Der Bildschirm ist nachts schwarz. Eine Berührung oder eine Taste zeigt das Board für eine Minute.',
  // --- Open registration & Workspace settings ---
  '{name} shared {n} tiles with you': '{name} hat {n} Kacheln mit dir geteilt',
  'Put them into a folder': 'In einen Ordner legen',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'Allow the routine “{routine}”?': 'Die Routine „{routine}“ erlauben?',
  'Suggested by the assistant, for the tile “{tile}”.': 'Vom Assistenten vorgeschlagen, für die Kachel „{tile}“.',
  'Suggested by the assistant.': 'Vom Assistenten vorgeschlagen.',
  'Suggested by the builder, for the tile “{tile}”.': 'Vom Builder vorgeschlagen, für die Kachel „{tile}“.',
  'Suggested by the builder.': 'Vom Builder vorgeschlagen.',
  'For the tile “{tile}”.': 'Für die Kachel „{tile}“.',
  '{routine} wants to do more': '{routine} bittet um mehr',
  'It has changed since you allowed it.': 'Sie hat sich geändert, seit du sie erlaubt hast.',
  'The builder wants to start {job}': 'Der Builder möchte {job} starten',
  'On the tile “{tile}”. It only runs when you start it.': 'Auf der Kachel „{tile}“. Er läuft nur, wenn du ihn startest.',
  'Allow the project {name}?': 'Das Projekt {name} erlauben?',
  'Allow the update of {name}?': 'Die Aktualisierung von {name} erlauben?',
  'Open Projects': 'Projekte öffnen',
  'The assistant wants to write to the table {table}': 'Der Assistent möchte in die Tabelle {table} schreiben',
  'You decide this in the database settings.': 'Das entscheidest du in den Einstellungen der Datenbank.',
  'Open Database': 'Datenbank öffnen',
  '{tile} has changed. Allow it at home again?': '{tile} hat sich geändert. Zu Hause wieder erlauben?',
  'Allow the change to {tile}?': 'Die Änderung in {tile} erlauben?',
  'Allow {tile} to run at home?': 'Darf {tile} zu Hause laufen?',
  'It runs at your connector “{connector}”.': 'Sie läuft an deinem Connector „{connector}“.',
  'You’ve been signed out of {agent}': 'Deine Anmeldung bei {agent} ist abgelaufen',
  'You’ll soon be signed out of {agent}': 'Deine Anmeldung bei {agent} läuft bald ab',
  'Sign in again to use the chat.': 'Melde dich neu an, um den Chat zu nutzen.',
  'Sign in again by {date} to keep using the chat.': 'Melde dich vor dem {date} wieder an, damit der Chat weiter funktioniert.',
  'This server’s terms of use have changed': 'Die Nutzungsbedingungen dieses Servers haben sich geändert',
  'This server has terms of use': 'Dieser Server hat Nutzungsbedingungen',
  'Read and accept them.': 'Lies sie und stimm ihnen dann zu.',
  'Read the terms': 'Bedingungen lesen',
  'Add e-mail address': 'E-Mail-Adresse hinzufügen',
  'So you can reset your password yourself if you forget it.': 'Damit du dein Passwort selbst zurücksetzen kannst, falls du es vergisst.',
  'Add one': 'Hinzufügen',
  'Couldn’t set up a place for your AI on this server': 'Der Platz für deine KI auf diesem Server konnte nicht eingerichtet werden',
  'Open First steps': 'Erste Schritte öffnen',
  'Your AI didn’t wake up': 'Deine KI konnte nicht geweckt werden',
  'The server is full right now.': 'Der Server ist gerade voll.',
  'The board still works. Scripts, answers and restores wait until your AI is back.':
    'Das Board funktioniert weiter. Skripte, Antworten und Wiederherstellen warten, bis deine KI wieder da ist.',
  'Your space is full': 'Dein Platz ist voll',
  'Jobs and scripts that write files wait until you free up some space.':
    'Skripte, die Dateien schreiben, und Jobs warten, bis du Platz schaffst.',
  '{routine} was skipped': '{routine} wurde übersprungen',
  '{routine} failed': '{routine} ist fehlgeschlagen',
  '{job} failed': '{job} ist fehlgeschlagen',
  'On the tile “{tile}”.': 'Auf der Kachel „{tile}“.',
  'Clear the result of {job}': 'Ergebnis von {job} wegräumen',
  '{tile} couldn’t refresh': '{tile} lässt sich nicht aktualisieren',
  'Not refreshed since {when}.': 'Seit {when} nicht mehr aktualisiert.',
  'Never refreshed.': 'Noch nie aktualisiert.',
  'The script says: “{words}”': 'Das Skript meldet: „{words}“',
  'The key or sign-in is probably wrong or missing.': 'Wahrscheinlich ist der Schlüssel oder die Anmeldung falsch oder fehlt.',
  'The service is probably down or overloaded right now.': 'Wahrscheinlich ist der Dienst gerade nicht erreichbar oder überlastet.',
  'The next try is {when}.': 'Nächster Versuch {when}.',
  'There’s a newer version of this tile. It might help.': 'Es gibt eine neuere Version dieser Kachel. Vielleicht hilft sie.',
  'The script probably no longer fits what the service sends.':
    'Das Skript passt wahrscheinlich nicht mehr zu dem, was der Dienst schickt.',
  'It started soon after a change. You can undo that change in the tile’s history.':
    'Es fing kurz nach einer Änderung an. Du kannst sie im Verlauf der Kachel zurücknehmen.',
  'Check the key': 'Schlüssel ansehen',
  'Check its history': 'Verlauf ansehen',
  'Repair it anyway': 'Trotzdem reparieren lassen',
  'The tile {name} last refreshed on {when}. Since then, its script has failed {n} times in a row. Repair it, and change only this tile.':
    'Die Kachel {name} hat sich zuletzt am {when} aktualisiert. Seitdem ist ihr Skript {n}-mal hintereinander gescheitert. Repariere sie und ändere nur diese Kachel.',
  'The tile {name} has never refreshed. Its script has failed {n} times in a row. Repair it, and change only this tile.':
    'Die Kachel {name} hat sich noch nie aktualisiert. Ihr Skript ist {n}-mal hintereinander gescheitert. Repariere sie und ändere nur diese Kachel.',
  '{tile} can’t load: a key is missing|{tile} can’t load: {n} keys are missing': '{tile} kann nicht laden: Ein Schlüssel fehlt|{tile} kann nicht laden: {n} Schlüssel fehlen',
  '{name} is sharing “{title}” with you': '{name} teilt „{title}“ mit dir',
  'A tile on your board isn’t shared with you': 'Auf deinem Board liegt eine Kachel, die nicht mit dir geteilt ist',
  '“{title}” is now in the gallery for everyone': '„{title}“ ist jetzt für alle in der Galerie',
  'Your suggestion “{title}” was declined': 'Dein Vorschlag „{title}“ wurde abgelehnt',
  'Your suggestion “{title}” was closed': 'Dein Vorschlag „{title}“ wurde geschlossen',
  'Your suggestion “{title}” couldn’t be sent': 'Dein Vorschlag „{title}“ konnte nicht gesendet werden',
  'A newer version of “{title}”': 'Eine neuere Version von „{title}“',
  'Version {version}. Your copy won’t change until you agree.': 'Version {version}. Deine Kopie ändert sich erst, wenn du zustimmst.',
  'Your copy won’t change until you agree.': 'Deine Kopie ändert sich erst, wenn du zustimmst.',
  'See the update': 'Aktualisierung ansehen',
  '{routine}: {excerpt}': '{routine}: {excerpt}',
  '{routine} has something for you': '{routine} hat etwas für dich',
  'From a routine you asked to hear from.': 'Von einer Routine, die sich bei dir melden soll.',
  '{job} is done': '{job} ist fertig',
  '“{title}” is suggested for everyone': '„{title}“ ist für alle vorgeschlagen',
  '“{title}” couldn’t go to the gallery for everyone': '„{title}“ konnte nicht in die Galerie für alle',
  'The gallery already has version {version}. Suggest it again as the next version.':
    'Die Galerie hat schon Version {version}. Schlag sie noch einmal als nächste Version vor.',
  'By @{handle}.': 'Von @{handle}.',
  'Open Proposals': 'Vorschläge öffnen',
  'The workspace of @{handle} couldn’t be set up': 'Der Arbeitsbereich von @{handle} konnte nicht eingerichtet werden',
  'Remove the workspace of @{handle} by hand': 'Entferne den Arbeitsbereich von @{handle} von Hand',
  'The account was deleted {when}, but its workspace couldn’t be removed.':
    'Das Konto wurde {when} gelöscht, sein Arbeitsbereich ließ sich aber nicht entfernen.',
  'Open Accounts': 'Konten öffnen',
  '{n} person hasn’t accepted the terms of use|{n} people haven’t accepted the terms of use':
    '{n} Person hat den Nutzungsbedingungen nicht zugestimmt|{n} Personen haben den Nutzungsbedingungen nicht zugestimmt',
  'The gallery account isn’t working': 'Das Konto der Galerie funktioniert nicht',
  'Something’s wrong in “{tile}”': 'Etwas stimmt nicht in „{tile}“',
  'Something’s wrong in {file}': 'Etwas stimmt nicht in {file}',
  '“{tile}” can’t be shown': 'Die Kachel „{tile}“ kann nicht gezeigt werden',
  'One of its files is broken.': 'Eine ihrer Dateien ist kaputt.',
  'Ask the builder to fix it': 'Den Builder bitten, es zu reparieren',
  'The tile {name} can’t be shown because one of its files is broken. Fix it so the tile shows again.':
    'Die Kachel {name} kann nicht gezeigt werden: Eine ihrer Dateien ist kaputt. Repariere sie, damit die Kachel wieder erscheint.',
  'Your board won’t open': 'Dein Board lässt sich nicht öffnen',
  'It can’t show any tiles until this is fixed.': 'Bis das behoben ist, zeigt es keine Kacheln.',
  'My board won’t open: board.json is missing or broken. Fix it so my tiles show again.':
    'Mein Board kann nicht gelesen werden: board.json fehlt oder ist kaputt. Repariere es, damit meine Kacheln wieder erscheinen.',
  'Where do I change this on my board: {text}': 'Wo ändere ich das auf meinem Board: {text}',
  'Your board’s look won’t load': 'Der Look deines Boards lässt sich nicht laden',
  'You’ll see the standard look until you choose another one in {place}.':
    'Bis du in {place} einen anderen wählst, siehst du den Standard-Look.',
  '{tile} stopped': '{tile} ist stehen geblieben',
  '{tile} ran into a problem': 'In {tile} ist ein Fehler aufgetreten',
  'The refresh of {tile} didn’t run': 'Die Aktualisierung von {tile} ist nicht gelaufen',
  'The instructions for “{title}” are off':
    'Die Anweisungen für „{title}“ sind aus',
  'An administrator hid the tile they belong to. Your assistant no longer follows them.':
    'Ein Admin hat die Kachel verborgen, zu der sie gehören. Dein Assistent befolgt sie nicht mehr.',
  'The gallery removed the tile they belong to. Your assistant no longer follows them. You can switch them back on.':
    'Die Galerie hat die Kachel entfernt, zu der sie gehören. Dein Assistent befolgt sie nicht mehr. Du kannst sie wieder einschalten.',
  'Look at them':
    'Ansehen',
  'Allow this change to your settings?': 'Die Änderung deiner Einstellungen erlauben?',
  'Until then, the routine runs as before.': 'Bis dahin läuft die Routine weiter wie bisher.',
  'A setting of the project {project}. Nothing changes until you save it.':
    'Eine Einstellung des Projekts {project}. Nichts ändert sich, bis du sie speicherst.',
  '“{routine}” has prepared a question: {text}': '„{routine}“ hat eine Frage vorbereitet: {text}',
  'It will go to {names}.': 'Sie geht an {names}.',
  '{name} asks: {text}': '{name} fragt: {text}',
  // --- What must fit (day/Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  '{app} can no longer check “{rule}”': '{app} kann „{rule}“ nicht mehr prüfen',
  'None. Your builder writes one when a tile needs it.': 'Keine. Dein Builder schreibt sie, wenn eine Kachel sie braucht.',
  'From what their assistant knows. You can only read it, and you can stop any time.':
    'Aus dem, was der Assistent dieser Person weiß. Du kannst es nur ansehen und jederzeit damit aufhören.',
  // Wishes for a change of a tile, in the bell.
  'Give the others the new version of {tile}?': 'Den anderen die neue Version von {tile} geben?',
  'Only you have it so far.': 'Bisher hast nur du sie.',
  '{tile} now has what you wished for: {text}': 'Dein Wunsch ist jetzt in {tile}: {text}',
  // --- Der einfache Chat (/chat): die Anmeldung ---
  'to your chat': 'bei deinem Chat',
} as const satisfies Record<string, string>;
