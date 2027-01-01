// Die deutschen Sätze, die nur page/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const page = {
  // --- A Tilee of one's own (SelfHostPage.tsx) ----------------------------------------------------
  'A Tilee of your own': 'Dein eigenes Tilee',
  'It runs on a computer at your home. Your family opens it in the browser, on the phone too, and everything they put there stays on that computer.':
    'Es läuft auf einem Rechner bei dir zu Hause. Deine Familie öffnet es im Browser, auch auf dem Handy, und alles, was ihr dort ablegt, bleibt auf diesem Rechner.',
  'Download Tilee Server': 'Lade Tilee Server herunter',
  'Open this page on the computer that is to run it.': 'Öffne diese Seite auf dem Rechner, auf dem es laufen soll.',
  'Your computer': 'Dein Rechner',
  'Download for {system}': 'Für {system} herunterladen',
  'For a Raspberry Pi and other ARM computers': 'Für Raspberry Pi und andere ARM-Rechner',
  'For one of the last three versions of macOS, with an Apple or an Intel processor and at least 8 GB of memory.':
    'Für eine der letzten drei Versionen von macOS, mit Apple- oder Intel-Prozessor und mindestens 8 GB Arbeitsspeicher.',
  'For Windows 10 or 11 with 64 bits and at least 8 GB of memory.': 'Für Windows 10 oder 11 mit 64 Bit und mindestens 8 GB Arbeitsspeicher.',
  'For Debian, Ubuntu and what is made of them, with at least 4 GB of memory. For any other Linux there is the command below.':
    'Für Debian, Ubuntu und was darauf aufbaut, mit mindestens 4 GB Arbeitsspeicher. Für jedes andere Linux gibt es unten den Befehl.',
  Then: 'Danach',
  // The words in bold are what macOS and Windows themselves have there.
  'Open the file, then “Tilee Server” in it. The first time macOS refuses, because Apple does not know this app. Open the System Settings, go to {place}, scroll down to “Security” and press {button}.':
    'Öffne die Datei und darin „Tilee Server“. Beim ersten Mal weigert sich macOS, weil Apple diese App nicht kennt. Öffne die Systemeinstellungen, geh zu {place}, scrolle hinunter zu „Sicherheit“ und drücke auf {button}.',
  'Privacy & Security#macos': 'Datenschutz & Sicherheit',
  'Open Anyway#macos': 'Dennoch öffnen',
  'Open the file. The first time Windows shows a blue window, because Microsoft does not know this app. Press {more}, then {button}.':
    'Öffne die Datei. Beim ersten Mal zeigt Windows ein blaues Fenster, weil Microsoft diese App nicht kennt. Drücke auf {more} und dann auf {button}.',
  'More info#windows': 'Weitere Informationen',
  'Run anyway#windows': 'Trotzdem ausführen',
  'Open the file, which installs it, then open “Tilee Server” among your apps.': 'Öffne die Datei, das installiert es, und öffne dann „Tilee Server“ bei deinen Apps.',
  'A page opens in your browser and asks a few questions, such as how your family gets to your Tilee. Everything it needs it installs by itself. That includes Docker, a program that keeps Tilee apart from the rest of the computer and is free for private use.':
    'In deinem Browser öffnet sich eine Seite und stellt ein paar Fragen, etwa wie deine Familie zu deinem Tilee kommt. Was fehlt, installiert sie von selbst. Dazu gehört Docker, ein Programm, das Tilee vom Rest des Rechners trennt und privat kostenlos ist.',
  'In the end it shows a link. A new address on the internet takes up to 20 minutes for that, and the page says how far it is. Open the link, choose a password, and invite the others.':
    'Am Ende zeigt sie einen Link. Eine neue Adresse im Internet braucht dafür bis zu 20 Minuten, und die Seite sagt, wie weit es ist. Öffne den Link, wähle ein Passwort und lade die anderen ein.',
  'The computer has to stay on: nobody gets in while it is off or asleep. Open “Tilee Server” again whenever you want to invite somebody, make a backup, update or remove it all.':
    'Der Rechner muss anbleiben: Ist er aus oder im Ruhezustand, kommt niemand herein. Öffne „Tilee Server“ wieder, wenn du jemanden einladen, etwas sichern, aktualisieren oder alles entfernen möchtest.',
  'In a terminal': 'Im Terminal',
  'For a rented server, or any computer with {docker} 26 or later. It asks the same questions there.':
    'Für einen gemieteten Server oder jeden Rechner mit {docker} ab Version 26. Dort kommen dieselben Fragen.',
  'More about it': 'Mehr dazu',
  'Tilee is open source, under the Apache License 2.0. The files here are built from the source on GitHub, where everybody can see how.':
    'Tilee ist quelloffen, unter der Apache-Lizenz 2.0. Die Dateien hier entstehen aus dem Quellcode auf GitHub, wo alle sehen können, wie.',
  'The guide, with every way to reach it': 'Die Anleitung, mit allen Wegen dorthin',
  // --- Shared with me (sharing/) ----------------------------------------------------------------
  'This tile is not shared with you, or there is none at this address.': 'Diese Kachel ist nicht mit dir geteilt, oder unter dieser Adresse gibt es keine.',
  // --- Tiles between servers (sharing/) -----------------------------------------------------
  '{name} offers you “{title}”': '{name} bietet dir „{title}“ an',
  'From @{address}.': 'Von @{address}.',
  // --- Jobs on a tile and in the chat (Jobs) -------------------------------------------------------
  'Put this result away': 'Dieses Ergebnis ausblenden',
  'A look by @{handle}.': 'Ein Look von @{handle}.',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  // The notebook came onto a board that was there before it (page/notices/gallery.tsx).
  'New on your board: {title}': 'Neu auf deinem Board: {title}',
  'For your own notes, which you can link with each other. It is the last one on the board. If you do not need it, take it off, and it stays off.':
    'Für deine eigenen Notizen, die du miteinander verknüpfen kannst. Es steht als Letztes auf dem Board. Brauchst du es nicht, nimm es vom Board, und es bleibt weg.',
  // A copy for others is ready (page/notices/gallery.tsx).
  'Your copy of “{title}” is ready': 'Deine Kopie von „{title}“ ist fertig',
  'With made-up data in place of yours. Look at it, then say who may take it.': 'Mit ausgedachten Daten statt deiner. Sieh sie dir an und sag dann, wer sie nehmen darf.',
  // --- Wall mode (Look, and the wall itself) -------------------------------------------------------
  'Leave the wall mode': 'Wandmodus beenden',
  'As of {time}. Waiting for the connection…': 'Stand {time}. Warte auf die Verbindung …',
  'This screen is not signed in. Somebody has to sign in here, then it shows the board again.':
    'Dieser Bildschirm ist nicht angemeldet. Jemand muss sich hier anmelden, dann zeigt er wieder das Board.',
  'The screen is black at night. A touch or a key shows the board for a minute.':
    'Der Bildschirm ist nachts schwarz. Eine Berührung oder eine Taste zeigt das Board für eine Minute.',
  // --- Open registration & Workspace settings ---
  '{name} shared {n} tiles with you': '{name} hat {n} Kacheln mit dir geteilt',
  'Put them into a folder': 'In einen Ordner legen',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  '{routine} waits for your yes': '{routine} wartet auf dein Ja',
  'A routine the assistant proposed for the tile “{tile}”.': 'Eine Routine, die der Assistent für die Kachel „{tile}“ vorgeschlagen hat.',
  'A routine the assistant proposed.': 'Eine Routine, die der Assistent vorgeschlagen hat.',
  'A routine the builder proposed for the tile “{tile}”.': 'Eine Routine, die der Builder für die Kachel „{tile}“ vorgeschlagen hat.',
  'A routine the builder proposed.': 'Eine Routine, die der Builder vorgeschlagen hat.',
  'A routine for the tile “{tile}”.': 'Eine Routine für die Kachel „{tile}“.',
  '{routine} asks for more': '{routine} bittet um mehr',
  'It was changed and waits for your yes again.': 'Sie wurde geändert und wartet wieder auf dein Ja.',
  'The builder asks to start {job}': 'Der Builder bittet, {job} zu starten',
  'On the tile “{tile}”. Nothing runs until you start it.': 'Auf der Kachel „{tile}“. Nichts läuft, bevor du es startest.',
  'A project waits for your yes: {name}': 'Ein Projekt wartet auf dein Ja: {name}',
  'An update of {name} waits for your yes': 'Eine Aktualisierung von {name} wartet auf dein Ja',
  'Open Projects': 'Projekte öffnen',
  'The assistant asks to write to the table {table}': 'Der Assistent bittet, in die Tabelle {table} zu schreiben',
  'Say yes or no in the database settings.': 'Sag Ja oder Nein in den Einstellungen der Datenbank.',
  'Open Database': 'Datenbank öffnen',
  '{tile} changed: allow it at home again': '{tile} hat sich geändert: Erlaube sie zu Hause noch einmal',
  'A change of {tile} waits for your yes': 'Eine Änderung in {tile} wartet auf dein Ja',
  '{tile} waits for your yes to run at home': '{tile} wartet auf dein Ja, um zu Hause zu laufen',
  'It runs at your connector “{connector}”.': 'Sie läuft an deinem Connector „{connector}“.',
  'Your sign-in to {agent} has ended': 'Deine Anmeldung bei {agent} ist abgelaufen',
  'Your sign-in to {agent} ends soon': 'Deine Anmeldung bei {agent} läuft bald ab',
  'Sign in again to use the chat.': 'Melde dich neu an, um den Chat zu nutzen.',
  'Sign in again before {date}, so that the chat keeps working.': 'Melde dich vor dem {date} neu an, damit der Chat weiter funktioniert.',
  'The terms of use of this server have changed': 'Die Nutzungsbedingungen dieses Servers haben sich geändert',
  'This server has terms of use': 'Dieser Server hat Nutzungsbedingungen',
  'Read them, then accept them.': 'Lies sie und nimm sie dann an.',
  'Read the terms': 'Bedingungen lesen',
  'Add e-mail address': 'E-Mail-Adresse hinzufügen',
  'So that you can set a new password yourself if you forget yours.': 'Damit du selbst ein neues Passwort setzen kannst, falls du deins vergisst.',
  'Add one': 'Hinzufügen',
  'Your AI’s place on this server could not be set up': 'Der Ort für deine KI auf diesem Server konnte nicht eingerichtet werden',
  'Open First steps': 'Erste Schritte öffnen',
  'Your AI could not be woken': 'Deine KI konnte nicht geweckt werden',
  'The server is full at the moment.': 'Der Server ist gerade voll.',
  'The board still works; scripts, answers and restores wait until it is back.':
    'Das Board funktioniert weiter; Skripte, Antworten und Wiederherstellungen warten, bis sie zurück ist.',
  'Your space is full': 'Dein Platz ist voll',
  'Scripts that write files and jobs wait until you make room.': 'Skripte, die Dateien schreiben, und Jobs warten, bis du Platz schaffst.',
  '{routine} was skipped': '{routine} wurde übersprungen',
  '{routine} failed': '{routine} ist fehlgeschlagen',
  '{job} failed': '{job} ist fehlgeschlagen',
  'On the tile “{tile}”.': 'Auf der Kachel „{tile}“.',
  'Put the result of {job} away': 'Ergebnis von {job} wegräumen',
  '{tile} could not refresh': '{tile} konnte nicht aktualisieren',
  'Not refreshed since {when}.': 'Seit {when} nicht mehr aktualisiert.',
  'Not refreshed once yet.': 'Noch nie aktualisiert.',
  'The script said: “{words}”': 'Das Skript meldet: „{words}“',
  'The service probably refuses its key or its sign-in, or it is missing.': 'Vermutlich lehnt der Dienst den Schlüssel oder die Anmeldung ab, oder sie fehlen.',
  'The service probably cannot be reached now or has too much to do.': 'Vermutlich ist der Dienst gerade nicht erreichbar oder überlastet.',
  'The next try is {when}.': 'Nächster Versuch {when}.',
  'There is a newer version of this tile, which may help.': 'Es gibt eine neuere Version dieser Kachel, die vielleicht hilft.',
  'Its script probably no longer fits what the service answers.': 'Vermutlich kommt ihr Skript mit der Antwort des Dienstes nicht mehr zurecht.',
  'That began shortly after a change, which its history can take back.': 'Das begann kurz nach einer Änderung, die du im Verlauf zurücknehmen kannst.',
  'Look at the key': 'Schlüssel ansehen',
  'Look at its history': 'Verlauf ansehen',
  'Have it repaired all the same': 'Trotzdem reparieren lassen',
  'The tile {name} last refreshed on {when}; since then its script has failed {n} times in a row. Repair it and change only this tile.':
    'Die Kachel {name} hat sich zuletzt am {when} aktualisiert; seitdem ist ihr Skript {n}-mal in Folge gescheitert. Repariere sie und ändere nur diese Kachel.',
  'The tile {name} has not refreshed once yet; its script has failed {n} times in a row. Repair it and change only this tile.':
    'Die Kachel {name} hat sich noch kein einziges Mal aktualisiert; ihr Skript ist {n}-mal in Folge gescheitert. Repariere sie und ändere nur diese Kachel.',
  '{tile} cannot load: a key is missing|{tile} cannot load: {n} keys are missing': '{tile} kann nicht laden: Ein Schlüssel fehlt|{tile} kann nicht laden: {n} Schlüssel fehlen',
  '{name} shares “{title}” with you': '{name} teilt „{title}“ mit dir',
  'A tile on your board is not shared with you': 'Eine Kachel auf deinem Board ist nicht mit dir geteilt',
  '“{title}” is in the gallery for everyone now': '„{title}“ ist jetzt für alle in der Galerie',
  'Your proposal of “{title}” was declined': 'Dein Vorschlag „{title}“ wurde abgelehnt',
  'Your proposal of “{title}” was closed': 'Dein Vorschlag „{title}“ wurde geschlossen',
  'Your proposal of “{title}” could not be sent': 'Dein Vorschlag „{title}“ konnte nicht gesendet werden',
  'A newer version of “{title}”': 'Eine neuere Version von „{title}“',
  'Version {version}. Your copy on the board stays as it is until you say yes.': 'Version {version}. Deine Kopie auf dem Board bleibt, wie sie ist, bis du Ja sagst.',
  'Your copy on the board stays as it is until you say yes.': 'Deine Kopie auf dem Board bleibt, wie sie ist, bis du Ja sagst.',
  'Look at the update': 'Aktualisierung ansehen',
  '{routine}: {excerpt}': '{routine}: {excerpt}',
  '{routine} has something for you': '{routine} hat etwas für dich',
  'From a routine you chose to be told about.': 'Von einer Routine, über die du Bescheid bekommen willst.',
  '{job} is done': '{job} ist fertig',
  '“{title}” is proposed for everyone': '„{title}“ ist für alle vorgeschlagen',
  '“{title}” could not go to the gallery for everyone': '„{title}“ konnte nicht in die Galerie für alle',
  'The gallery has version {version} of it already. Propose it again as the next version.': 'Die Galerie hat schon ihre Version {version}. Schlag sie noch einmal als nächste Version vor.',
  'By @{handle}.': 'Von @{handle}.',
  'Open Proposals': 'Vorschläge öffnen',
  'The workspace of @{handle} could not be made': 'Der Arbeitsbereich von @{handle} konnte nicht eingerichtet werden',
  'Remove the workspace of @{handle} by hand': 'Entferne den Arbeitsbereich von @{handle} von Hand',
  'The account was deleted {when}, and its workspace could not be removed.': 'Das Konto wurde {when} gelöscht, und sein Arbeitsbereich ließ sich nicht entfernen.',
  'Open Accounts': 'Konten öffnen',
  '{n} person has not accepted the terms of use|{n} people have not accepted the terms of use': '{n} Person hat die Nutzungsbedingungen nicht angenommen|{n} Personen haben die Nutzungsbedingungen nicht angenommen',
  'The gallery account does not work': 'Das Konto der Galerie funktioniert nicht',
  'Something is wrong in “{tile}”': 'Etwas stimmt nicht in „{tile}“',
  'Something is wrong in {file}': 'Etwas stimmt nicht in {file}',
  'The tile “{tile}” can’t be shown': 'Die Kachel „{tile}“ kann nicht gezeigt werden',
  'A file of it is broken.': 'Eine ihrer Dateien ist kaputt.',
  'Ask the builder to fix it': 'Den Builder bitten, es zu reparieren',
  'The tile {name} cannot be shown: one of its files is broken. Fix it so that the tile shows again.':
    'Die Kachel {name} kann nicht gezeigt werden: Eine ihrer Dateien ist kaputt. Repariere sie, damit die Kachel wieder erscheint.',
  'Your board could not be read': 'Dein Board konnte nicht gelesen werden',
  'It shows no tiles until it is fixed.': 'Es zeigt keine Kacheln, bis das behoben ist.',
  'My board cannot be read: board.json is missing or broken. Fix it so that my tiles show again.':
    'Mein Board kann nicht gelesen werden: board.json fehlt oder ist kaputt. Repariere es, damit meine Kacheln wieder erscheinen.',
  'Where do I change this on my board: {text}': 'Wo ändere ich das auf meinem Board: {text}',
  'Your board’s look could not be read': 'Der Look deines Boards konnte nicht gelesen werden',
  'It shows the standard look until you choose one in {place}.': 'Es zeigt den Standard-Look, bis du einen in {place} wählst.',
  '{tile} stopped': '{tile} ist stehen geblieben',
  '{tile} ran into an error': 'In {tile} ist ein Fehler aufgetreten',
  'The refresh of {tile} did not run': 'Die Aktualisierung von {tile} ist nicht gelaufen',
  'The instructions for “{title}” are off':
    'Die Anweisungen für „{title}“ sind aus',
  'An administrator of this server hid the tile they came with, so your assistant no longer follows them.':
    'Ein Admin dieses Servers hat die Kachel verborgen, mit der sie kamen, deshalb befolgt dein Assistent sie nicht mehr.',
  'The gallery took the tile they came with away, so your assistant no longer follows them. You can switch them on again.':
    'Die Galerie hat die Kachel entfernt, mit der sie kamen, deshalb befolgt dein Assistent sie nicht mehr. Du kannst sie wieder einschalten.',
  'Look at them':
    'Ansehen',
  'A change of your settings waits for your yes': 'Eine Änderung deiner Einstellungen wartet auf dein Ja',
  'The routine goes on as it is until then.': 'Bis dahin läuft die Routine weiter wie bisher.',
  'A setting of the project {project}. Nothing changes until you set it.': 'Eine Einstellung des Projekts {project}. Nichts ändert sich, bis du sie setzt.',
  '“{routine}” prepared a question: {text}': '„{routine}“ hat eine Frage vorbereitet: {text}',
  'It goes to {names}.': 'Sie geht an {names}.',
  '{name} asks: {text}': '{name} fragt: {text}',
  // --- What must fit (day/Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  '{app} can no longer check “{rule}”': '{app} kann „{rule}“ nicht mehr prüfen',
  'None. Your builder writes them when a tile needs them.': 'Keine. Dein Builder schreibt sie, wenn eine Kachel sie braucht.',
  'From what their assistant knows. You can only look, and stop any time.': 'Aus dem, was der Assistent dieser Person weiß. Du kannst nur ansehen, und jederzeit aufhören.',
  // Wishes for a change of a tile, in the bell.
  'The new version of {tile} waits for your yes': 'Die neue Version von {tile} wartet auf dein Ja',
  'Only you have it. The others still have the one before.': 'Nur du hast sie. Die anderen haben noch die bisherige.',
  'What you wished for is in {tile}: {text}': 'Dein Wunsch ist jetzt in {tile}: {text}',
  // --- Der einfache Chat (/chat): die Anmeldung ---
  'to your chat': 'bei deinem Chat',
} as const satisfies Record<string, string>;
