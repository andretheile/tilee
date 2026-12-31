// Die deutschen Sätze, die nur workbench/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const workbench = {
  // --- Jobs on a tile and in the chat (Jobs) -------------------------------------------------------
  'Another job is running. One runs at a time.': 'Es läuft schon ein Job. Es läuft immer nur einer.',
  'Your AI could not be woken, so the job did not start. Try again in a moment.':
    'Deine KI konnte nicht geweckt werden, deshalb ist der Job nicht gestartet. Versuch es gleich nochmal.',
  'Started: it runs as soon as your AI is awake.': 'Gestartet: Er läuft, sobald deine KI wach ist.',
  'Jobs need an update of this server first. Ask your administrator.':
    'Für Jobs braucht dieser Server zuerst ein Update. Frag deinen Admin.',
  'This job is not in the tile any more.': 'Diesen Job gibt es in der Kachel nicht mehr.',
  'This job was changed after it was shown. Look at what it runs now, then start it again.':
    'Dieser Job wurde geändert, nachdem er angezeigt wurde. Sieh dir an, was er jetzt ausführt, und starte ihn dann neu.',
  'This request waited more than 24 hours and has ended. Ask the builder again if you still want it.':
    'Diese Anfrage hat mehr als 24 Stunden gewartet und ist abgelaufen. Frag den Builder nochmal, wenn du sie noch willst.',
  // --- What the buttons of a tile do outside of it --------------------------------------------------
  'The buttons of tiles need an update of this server first. Ask your administrator.':
    'Für Knöpfe in Kacheln braucht dieser Server zuerst ein Update. Frag deinen Admin.',
  'The buttons of tiles need an update of your AI first.': 'Für Knöpfe in Kacheln braucht deine KI zuerst ein Update.',
  'This tile asks for something else now than what you saw. Look at it again.':
    'Diese Kachel verlangt jetzt etwas anderes, als du gesehen hast. Sieh es dir nochmal an.',
  'This tile has no such buttons any more.': 'Diese Kachel hat keine solchen Knöpfe mehr.',
  'What the buttons of “{title}” may do': 'Was die Knöpfe von „{title}“ dürfen',
  'What its buttons may do…': 'Was ihre Knöpfe dürfen…',
  'Its buttons work': 'Ihre Knöpfe gehen',
  'Switched off, the buttons of this tile do nothing outside of Tilee':
    'Ausgeschaltet tun die Knöpfe dieser Kachel nichts außerhalb von Tilee',
  'Switch the buttons off': 'Knöpfe ausschalten',
  'The buttons of this tile wait for your yes.': 'Die Knöpfe dieser Kachel warten auf dein Ja.',
  'This tile asks for more than you allowed. Its buttons wait for your yes.':
    'Diese Kachel verlangt mehr, als du erlaubt hast. Ihre Knöpfe warten auf dein Ja.',
  'You switched them off {when}.': 'Du hast sie {when} ausgeschaltet.',
  'You allowed this {when}.': 'Du hast das {when} erlaubt.',
  'This tile asks for more than you allowed. Until you allow it again its buttons do nothing.':
    'Diese Kachel verlangt mehr, als du erlaubt hast. Bis du es wieder erlaubst, tun ihre Knöpfe nichts.',
  'This tile has buttons that do something outside of Tilee. They do nothing until you allow them.':
    'Diese Kachel hat Knöpfe, die etwas außerhalb von Tilee tun. Bis du sie erlaubst, tun sie nichts.',
  'They may do this': 'Das dürfen sie',
  'New#action': 'Neu',
  '{name} (new)': '{name} (neu)',
  'also by itself, while you look at the tile': 'auch von selbst, solange du die Kachel ansiehst',
  'Your keys that go along: {names}': 'Diese Schlüssel von dir gehen mit: {names}',
  'None of your keys goes along.': 'Keiner deiner Schlüssel geht mit.',
  'Only you can press them. Whoever you share the tile with sees neither the buttons nor their answers.':
    'Nur du kannst sie drücken. Wer die Kachel von dir geteilt bekommt, sieht weder die Knöpfe noch ihre Antworten.',
  'You are asked again when an action, a key or an address is added, but not when the tile gets a new look or a repaired script. What a key allows at a service, a script can do there.':
    'Du wirst wieder gefragt, wenn eine Aktion, ein Schlüssel oder eine Adresse dazukommt, aber nicht bei einem neuen Aussehen oder einem reparierten Skript. Was ein Schlüssel bei einem Dienst erlaubt, kann ein Skript dort tun.',
  '{n} h': '{n} Std.',
  '{n} min': '{n} Min.',
  'Runs#job': 'Führt aus',
  'none#keys': 'keine',
  'May run': 'Darf laufen',
  'As the project#job': 'Als Projekt',
  'Your space for files and the database is full.': 'Dein Platz für Dateien und Datenbank ist voll.',
  'Last finished {when}': 'Zuletzt fertig {when}',
  'Last failed {when}': 'Zuletzt fehlgeschlagen {when}',
  'Last stopped {when}': 'Zuletzt gestoppt {when}',
  'Running since {when}': 'Läuft, gestartet {when}',
  'Jobs of {title}': 'Jobs von {title}',
  Jobs: 'Jobs',
  'Another job is running; one runs at a time': 'Ein anderer Job läuft; es läuft immer nur einer',
  'Refresh scripts go on while a job runs. What it wrote stays when it stops.':
    'Aktualisierungsskripte laufen weiter, während ein Job läuft. Was er geschrieben hat, bleibt, wenn er stoppt.',
  '{title}: progress': '{title}: Fortschritt',
  'You started {title}. Its progress shows on the tile {widget}.': 'Du hast {title} gestartet. Den Fortschritt siehst du auf der Kachel {widget}.',
  'Ended: {title} was changed after the builder asked, so nothing starts from here. Look at what it runs now on the tile {widget}.':
    'Beendet: {title} wurde geändert, nachdem der Builder gefragt hat, deshalb startet von hier aus nichts. Sieh dir auf der Kachel {widget} an, was er jetzt ausführt.',
  'Ended: nobody started {title} within 24 hours. You can start it on the tile {widget}.':
    'Beendet: Niemand hat {title} innerhalb von 24 Stunden gestartet. Du kannst ihn auf der Kachel {widget} starten.',
  'Not started: {title}. You can start it on the tile {widget} later.':
    'Nicht gestartet: {title}. Du kannst ihn später auf der Kachel {widget} starten.',
  'The builder asks to start “{title}”': 'Der Builder möchte „{title}“ starten',
  'The builder asks to start {title} of {widget}. It may run up to {limit}; refresh scripts go on meanwhile. Nothing runs until you start it.':
    'Der Builder möchte {title} von {widget} starten. Er darf bis zu {limit} laufen; Aktualisierungsskripte laufen derweil weiter. Nichts läuft, bevor du ihn startest.',
  // --- A tile's set-up card: its steps, the line of its project, its dialog (TileSetup) ------------
  'Set-up': 'Einrichtung',
  'Set-up: {done} of {n} done': 'Einrichtung: {done} von {n} erledigt',
  '{done} of {n} done': '{done} von {n} erledigt',
  'Show the steps': 'Schritte zeigen',
  'Show the tile': 'Kachel zeigen',
  'Set-up in the tile’s menu brings the steps back.': 'Einrichtung im Menü der Kachel bringt die Schritte zurück.',
  'Set-up of {title}': 'Einrichtung von {title}',
  'A few steps set this tile up. Each one starts only when you press its button.':
    'Ein paar Schritte richten diese Kachel ein. Jeder startet erst, wenn du seinen Knopf drückst.',
  'Possible once the program for this tile is ready.': 'Möglich, sobald das Programm für diese Kachel bereit ist.',
  'Possible once the step before is done.': 'Möglich, sobald der Schritt davor erledigt ist.',
  'The packages for this tile are ready.': 'Die Pakete für diese Kachel sind bereit.',
  'The program for this tile is ready.': 'Das Programm für diese Kachel ist bereit.',
  'The packages for this tile are being installed.': 'Die Pakete für diese Kachel werden installiert.',
  'The program for this tile is being fetched.': 'Das Programm für diese Kachel wird geholt.',
  'The program for this tile is being set up.': 'Das Programm für diese Kachel wird eingerichtet.',
  'The program for this tile could not be set up: {why}': 'Das Programm für diese Kachel ließ sich nicht einrichten: {why}',
  'The program for this tile could not be set up.': 'Das Programm für diese Kachel ließ sich nicht einrichten.',
  'The program for this tile is not here yet.': 'Das Programm für diese Kachel ist noch nicht da.',
  'Open the projects in the settings': 'Projekte in den Einstellungen öffnen',
  'It is running. Its progress shows at the top of the tile.': 'Er läuft. Wie weit er ist, zeigt die Kachel oben.',
  // --- A tile's menu and its push address (PushAddress) --------------------------------------------
  // A cover on a phone whose content runs below its frame: the button at its foot that opens it.
  'What arrives is data and nothing else: it never starts your AI, and your AI reads it as text from outside, never as instructions.':
    'Was ankommt, sind nur Daten: Sie starten nie deine KI, und deine KI liest sie als Text von außen, nie als Anweisung.',
  '“{title}” is not finished yet. You can make a push address when the builder has finished the tile.':
    '„{title}“ ist noch nicht fertig. Eine Push-Adresse gibt es, wenn der Builder mit der Kachel fertig ist.',
  'Push address of “{title}”': 'Push-Adresse von „{title}“',
  'Another system, such as a server that makes your training plan, can send this tile its data: it posts JSON to the address, and the tile shows it at once.':
    'Ein anderes System, etwa ein Server, der deinen Trainingsplan erstellt, kann dieser Kachel ihre Daten schicken: Es sendet JSON an die Adresse, und die Kachel zeigt sie sofort.',
  Address: 'Adresse',
  'Last used {when}.': 'Zuletzt benutzt {when}.',
  'Not used yet.': 'Noch nicht benutzt.',
  'Made {when}.': 'Erstellt {when}.',
  '<address>': '<Adresse>',
  'Revoke the push address?': 'Push-Adresse widerrufen?',
  'Revoke it? Whatever sends to it gets an error from then on.': 'Widerrufen? Wer danach noch an sie sendet, bekommt einen Fehler.',
  'New address': 'Neue Adresse',
  'Whoever has the address can replace this tile’s data, also what the people you share it with see.':
    'Wer die Adresse hat, kann die Daten dieser Kachel ersetzen, auch das, was die Leute sehen, mit denen du sie teilst.',
  'A new address stops the old one at once. At most 60 pushes a minute, 1 MB each.': 'Eine neue Adresse sperrt die alte sofort. Höchstens 60 Pushes pro Minute, je 1 MB.',
  'Create address': 'Adresse erstellen',
  // Where the tile's script takes what is sent (PushAddress, SetupSteps).
  'Another system can send this tile data: it posts JSON to the address, and the tile’s script makes of it what the tile shows.':
    'Ein anderes System kann dieser Kachel Daten schicken: Es sendet JSON an die Adresse, und das Skript der Kachel macht daraus, was sie zeigt.',
  'Whoever has the address can send data to this tile’s script, and so change what the tile shows, also to the people you share it with.':
    'Wer die Adresse hat, kann dem Skript dieser Kachel Daten schicken und so ändern, was sie zeigt, auch den Leuten, mit denen du sie teilst.',
  'Enter this address where the data comes from.': 'Trag diese Adresse dort ein, wo die Daten herkommen.',
  'This step is done as soon as something has arrived.': 'Dieser Schritt ist erledigt, sobald etwas angekommen ist.',
  'The app Health Auto Export sends the health data of this iPhone here. Install it, then press the two other buttons: each opens the app with one export filled in. To send by itself, the app needs its paid version.':
    'Die App Health Auto Export schickt die Gesundheitsdaten dieses iPhones hierher. Installier sie und drück dann die beiden anderen Knöpfe: Jeder öffnet die App mit einem ausgefüllten Export. Damit sie von selbst sendet, braucht die App ihre bezahlte Version.',
  'Get the app': 'App laden',
  'Health values': 'Gesundheitswerte',
  Workouts: 'Trainings',
  'Send health values': 'Gesundheitswerte senden',
  'Send workouts': 'Trainings senden',
  'Open your board on the iPhone that has the health data. This place shows there how the iPhone sends it.':
    'Öffne dein Board auf dem iPhone, das die Gesundheitsdaten hat. An dieser Stelle steht dort, wie das iPhone sie schickt.',
  'Health data goes to this server and to this tile’s script; whoever runs the server can read it. You choose on the iPhone which values are sent.':
    'Die Gesundheitsdaten gehen an diesen Server und an das Skript dieser Kachel; wer den Server betreibt, kann sie lesen. Welche Werte gesendet werden, wählst du auf dem iPhone.',
  // --- Connect: a widget's connect script ----------------------------------------------------------
  'Your tile “{title}” brings a script that connects it to a service. It runs for you alone, and what it stores is never shown here.':
    'Deine Kachel „{title}“ bringt ein Skript mit, das sie mit einem Dienst verbindet. Es läuft nur für dich, und was es speichert, wird hier nie gezeigt.',
  'Cancel connection': 'Verbindung abbrechen',
  'Starting the connect script of “{title}”…': 'Das Verbindungsskript von „{title}“ startet …',
  'Open the page of the service': 'Öffne die Seite des Dienstes',
  'This link comes from your own tile “{title}”, not from the board. Open it only if {host} is the service you want to connect.':
    'Dieser Link kommt von deiner eigenen Kachel „{title}“, nicht vom Board. Öffne ihn nur, wenn {host} der Dienst ist, den du verbinden willst.',
  'The script says:': 'Das Skript sagt:',
  'The script showed a link that is not an https address, so it is not shown.':
    'Das Skript hat einen Link geliefert, der keine https-Adresse ist. Deshalb wird er nicht angezeigt.',
  'Paste what the service showed': 'Füge ein, was der Dienst angezeigt hat',
  'What the service showed': 'Was der Dienst angezeigt hat',
  'Paste it here': 'Hier einfügen',
  'This page cannot encrypt here: open the board over https to paste it.':
    'Diese Seite kann hier nicht verschlüsseln: Öffne das Board über https, um es einzufügen.',
  'What you paste is encrypted here in your browser; the server passes it on unread, and the script gets it once.':
    'Was du einfügst, wird hier in deinem Browser verschlüsselt; der Server gibt es ungelesen weiter, und das Skript bekommt es einmal.',
  'Waiting for the script…': 'Warte auf das Skript …',
  '“{title}” is connected': '„{title}“ ist verbunden',
  'The connection did not finish': 'Die Verbindung wurde nicht abgeschlossen',
  'What the script stored is listed in {place}.': 'Was das Skript gespeichert hat, findest du unter {place}.',
  'The connection stops by itself after 10 minutes.': 'Die Verbindung endet nach 10 Minuten von selbst.',
  // --- Settings: Secrets ---------------------------------------------------------------------------
  'This server needs an update before it can keep keys: it does not keep them out of your AI’s reach yet. Ask your administrator. Until then nothing can be set here.':
    'Dieser Server braucht ein Update, bevor er Schlüssel und Passwörter aufbewahren kann: Er hält sie noch nicht von deiner KI fern. Frag deinen Admin. Bis dahin lässt sich hier nichts setzen.',
  'Your AI runs on your own computer and has not said that keys are kept out of its reach there. They are only in the container of compose.workspace.yaml. Until then nothing can be set here.':
    'Deine KI läuft auf deinem eigenen Computer und hat nicht gemeldet, dass Schlüssel und Passwörter dort von ihr ferngehalten werden. Das ist nur im Container von compose.workspace.yaml so. Bis dahin lässt sich hier nichts setzen.',
  'Your own computer has not said yet whether it can keep keys. It says so when it connects.':
    'Dein eigener Computer hat noch nicht gemeldet, ob er Schlüssel und Passwörter aufbewahren kann. Das meldet er, sobald er sich verbindet.',
  'This server needs an update before it can keep keys. Ask your administrator.':
    'Dieser Server braucht ein Update, bevor er Schlüssel und Passwörter aufbewahren kann. Frag deinen Admin.',
  'Your AI is offline. Your keys show here once it is back.':
    'Deine KI ist offline. Deine Schlüssel und Passwörter erscheinen hier, sobald sie wieder da ist.',
  'Keys are for your tiles\' scripts, and those need your own AI first.':
    'Schlüssel und Passwörter sind für die Skripte deiner Kacheln, und die brauchen zuerst deine eigene KI.',
  'Your AI is waking. The list may be a moment old; what you set or delete now waits until it is awake.':
    'Deine KI wird geweckt. Die Liste kann einen Moment alt sein; was du jetzt setzt oder löschst, wartet, bis sie wach ist.',
  'Your AI is offline. The list may be old; you can set or delete a key once it is back.':
    'Deine KI ist offline. Die Liste kann alt sein; Schlüssel setzen oder löschen kannst du, sobald sie wieder da ist.',
  'Your AI is starting. You can set keys in a moment.': 'Deine KI startet. Gleich kannst du Schlüssel und Passwörter setzen.',
  'Wanted by your tiles': 'Gebraucht von deinen Kacheln',
  'Your keys': 'Deine Schlüssel',
  '{used} of {max}': '{used} von {max}',
  'Stored.': 'Gespeichert.',
  'Value of {name}': 'Wert von {name}',
  'Paste the value': 'Wert einfügen',
  Sending: 'Wird gesendet',
  Set: 'Setzen',
  Replace: 'Ersetzen',
  'Keep the stored one': 'Gespeicherten behalten',
  'Needed by {widgets}': 'Gebraucht von {widgets}',
  'Used by {widgets}': 'Genutzt von {widgets}',
  'Used by no tile': 'Von keiner Kachel genutzt',
  'Set {when}': 'Gesetzt {when}',
  'Delete {name}?': '{name} löschen?',
  'Delete {name}? Scripts that use it no longer get it.': '{name} löschen? Skripte, die es nutzen, bekommen es dann nicht mehr.',
  'Add key': 'Schlüssel hinzufügen',
  '{name} is in the list above: set or replace it there.': '{name} steht schon oben in der Liste: Setz oder ersetz es dort.',
  '{name} is stored.': '{name} ist gespeichert.',
  Value: 'Wert',
  'A tile’s script gets a key only when the tile names it. Ask the builder to name it there.':
    'Das Skript einer Kachel bekommt einen Schlüssel nur, wenn die Kachel ihn nennt. Bitte den Builder, ihn dort einzutragen.',
  // --- Settings: Publishing (Sources) -----------------------------------------
  Sources: 'Quellen',
  'The key of {name}': 'Der Schlüssel von {name}',
  'It is shown this once. Copy it now and keep it where the project keeps its keys, such as its pipeline. Whoever has it can publish what this source may publish.':
    'Er wird nur dieses eine Mal gezeigt. Kopiere ihn jetzt und bewahre ihn dort auf, wo das Projekt seine Schlüssel hat, etwa in seiner Pipeline. Wer ihn hat, kann veröffentlichen, was diese Quelle veröffentlichen darf.',
  'I have kept it': 'Ich habe ihn aufbewahrt',
  'End {name}': '{name} beenden',
  End: 'Beenden',
  'End {name}?': '{name} beenden?',
  'End {name}? Its key stops working at once. What it published stays.':
    '{name} beenden? Der Schlüssel funktioniert dann sofort nicht mehr. Was die Quelle veröffentlicht hat, bleibt.',
  'End it': 'Beenden',
  'Tiles: {names}': 'Kacheln: {names}',
  'Sites: {names}': 'Websites: {names}',
  'Its last day was {day}: it can publish nothing more.': 'Ihr letzter Tag war der {day}: Sie kann nichts mehr veröffentlichen.',
  'It may publish until {day}.': 'Sie darf bis zum {day} veröffentlichen.',
  'Nothing published yet.': 'Noch nichts veröffentlicht.',
  'No project publishes here yet.': 'Noch veröffentlicht hier kein Projekt.',
  'Last published {when}: the data of {name}.': 'Zuletzt veröffentlicht {when}: die Daten von {name}.',
  'Last published {when}: the site {name}, {version}.': 'Zuletzt veröffentlicht {when}: die Website {name}, {version}.',
  'Last published {when}: the tile {name}, {version}.': 'Zuletzt veröffentlicht {when}: die Kachel {name}, {version}.',
  'Its data was stored.': 'Seine Daten wurden gespeichert.',
  'It waits for your AI.': 'Es wartet auf deine KI.',
  'Refused: that name holds something this source did not publish.': 'Abgelehnt: Unter diesem Namen liegt etwas, das diese Quelle nicht veröffentlicht hat.',
  'Not taken: the builder is still working on that tile.': 'Nicht übernommen: Der Builder arbeitet noch an dieser Kachel.',
  'Refused: the account has as many sites as it may have.': 'Abgelehnt: Das Konto hat schon so viele Websites, wie es haben darf.',
  'Not taken: your AI could not be woken.': 'Nicht übernommen: Deine KI ließ sich nicht wecken.',
  'It is not known whether it was taken: there was no answer in time.':
    'Ob es übernommen wurde, ist nicht bekannt: Es kam rechtzeitig keine Antwort.',
  'Lost: the server restarted while it was on its way.': 'Verloren: Der Server wurde neu gestartet, während es unterwegs war.',
  'Not taken: what was sent was refused.': 'Nicht übernommen: Was geschickt wurde, wurde abgelehnt.',
  'Not taken: it could not be stored.': 'Nicht übernommen: Es ließ sich nicht speichern.',
  'New source': 'Neue Quelle',
  'Create source': 'Quelle anlegen',
  'Tiles it may publish': 'Kacheln, die sie veröffentlichen darf',
  'Sites it may publish': 'Websites, die sie veröffentlichen darf',
  'Place on the board what it publishes for the first time': 'Was sie zum ersten Mal veröffentlicht, aufs Board legen',
  'Last day it may publish (optional)': 'Letzter Tag, an dem sie veröffentlichen darf (freiwillig)',
  'Names are tile and site names, with commas between them. A source replaces only what it published itself: a name that holds something else stays as it is.':
    'Namen sind Namen von Kacheln und Websites, mit Kommas dazwischen. Eine Quelle ersetzt nur, was sie selbst veröffentlicht hat: Was unter einem Namen liegt, der etwas anderes enthält, bleibt, wie es ist.',
  'A name is lowercase letters, digits and hyphens, at most 40 characters.': 'Ein Name besteht aus Kleinbuchstaben, Ziffern und Bindestrichen, höchstens 40 Zeichen.',
  '“{name}” is no name of a tile or site: lowercase letters, digits and hyphens, at most 40 characters.':
    '„{name}“ ist kein Name einer Kachel oder Website: Kleinbuchstaben, Ziffern und Bindestriche, höchstens 40 Zeichen.',
  'A source may publish at most {n} tiles.': 'Eine Quelle darf höchstens {n} Kacheln veröffentlichen.',
  'A source may publish at most {n} sites.': 'Eine Quelle darf höchstens {n} Websites veröffentlichen.',
  // --- Settings: Database --------------------------------------------------------------------------
  'There is no database for tiles yet: this server needs an update first. Ask your administrator.':
    'Es gibt noch keine Datenbank für Kacheln: Dieser Server braucht zuerst ein Update. Frag deinen Admin.',
  'Your AI is offline. You see what is in the database once it is back.':
    'Deine KI ist offline. Was in der Datenbank ist, siehst du, sobald sie wieder da ist.',
  'No database yet: it comes with your own AI.': 'Noch keine Datenbank: Sie kommt mit deiner eigenen KI.',
  'The database did not answer just now. Try again in a moment.': 'Die Datenbank hat gerade nicht geantwortet. Versuch es gleich nochmal.',
  'not counted yet': 'noch nicht gezählt',
  'no rows': 'keine Zeilen',
  'about {n} row|about {n} rows': 'etwa {n} Zeile|etwa {n} Zeilen',
  Allowance: 'Kontingent',
  'Files and database': 'Dateien und Datenbank',
  'Files and database of the allowance': 'Dateien und Datenbank vom Kontingent',
  'Database {size}': 'Datenbank {size}',
  'No database yet': 'Noch keine Datenbank',
  'Files {size}': 'Dateien {size}',
  'Your space for files and the database is full. Scripts that write files and jobs wait until there is room again.':
    'Dein Platz für Dateien und Datenbank ist voll. Skripte, die Dateien schreiben, und Jobs warten, bis wieder Platz ist.',
  'Your space for files and the database is full. Scripts that write files and jobs wait until there is room again; ask the builder what can go.':
    'Dein Platz für Dateien und Datenbank ist voll. Skripte, die Dateien schreiben, und Jobs warten, bis wieder Platz ist; frag den Builder, was weg kann.',
  'Asked often just now. Try again in a minute.': 'Gerade wurde oft gefragt. Versuch es in einer Minute nochmal.',
  'Looking at the database…': 'Datenbank wird angesehen …',
  'No tables yet': 'Noch keine Tabellen',
  Refresh: 'Aktualisieren',
  'No database yet. It is made the first time the builder or a script of a tile uses it; until then nothing is stored in it.':
    'Noch keine Datenbank. Sie wird angelegt, sobald der Builder oder ein Skript einer Kachel sie zum ersten Mal nutzt; bis dahin ist nichts darin gespeichert.',
  'No tables yet. The scripts of tiles make them.': 'Noch keine Tabellen. Die Skripte von Kacheln legen sie an.',
  'Ask the builder for what you want to keep over time, such as every run with its records; its scripts make the tables.':
    'Bitte den Builder um das, was du über die Zeit sammeln willst, etwa jedes Training mit seinen Werten; seine Skripte legen die Tabellen an.',
  Tables: 'Tabellen',
  'Columns of {table}': 'Spalten von {table}',
  // --- The First steps card on the board (FirstSteps.tsx) ------------------------------------------
  'Run it on this server': 'Auf diesem Server laufen lassen',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'This server needs an update before a tile can connect a service. Ask your administrator.':
    'Dieser Server braucht ein Update, bevor eine Kachel einen Dienst verbinden kann. Frag deinen Admin.',
  'The connection is not waiting for anything to be pasted right now.': 'Die Verbindung wartet gerade auf nichts zum Einfügen.',
  'That is too long. Paste only what the site showed.': 'Das ist zu lang. Füge nur ein, was die Website angezeigt hat.',
  'Not stored: {reason}': 'Nicht gespeichert: {reason}',
  'Not deleted: {reason}': 'Nicht gelöscht: {reason}',
  'Your AI is offline. Enter the value again once it is back.': 'Deine KI ist offline. Gib den Wert nochmal ein, sobald sie wieder da ist.',
  'This server needs an update before it can keep keys. Nothing was sent.':
    'Dieser Server braucht ein Update, bevor er Schlüssel und Passwörter aufbewahren kann. Es wurde nichts gesendet.',
  'You can keep at most 50 keys. Delete one first.': 'Du kannst höchstens 50 Schlüssel aufbewahren. Lösch zuerst einen.',
  'That value is larger than 8 KB, which is the most a key may have.':
    'Dieser Wert ist größer als 8 KB, mehr darf ein Schlüssel nicht haben.',
  'What you pasted could not be used.': 'Mit dem Eingefügten ließ sich nichts anfangen.',
  'There was no answer. Look at the list: it shows what is stored.':
    'Es kam keine Antwort. Schau in die Liste: Sie zeigt, was gespeichert ist.',
  'Enter the value first.': 'Gib zuerst den Wert ein.',
  'It could not be stored.': 'Es ließ sich nicht speichern.',
  'It could not be deleted.': 'Es ließ sich nicht löschen.',
  'Connect {widget}': '{widget} verbinden',
  'That did not work. Copy it again from the site and paste it here.':
    'Das hat nicht funktioniert. Kopiere es nochmal von der Website und füge es hier ein.',
  // --- Errors of the hub, in the page's words (i18n/errors.ts) -------------------------------------
  'The job does not take this day. Pick another one.': 'Diesen Tag nimmt der Job nicht an. Wähle einen anderen.',
  '{title} ({answer})': '{title} ({answer})',
  // --- Open registration & Workspace settings ---
  // Wie viele Boards noch frei sind: eine Auskunft, keine Werbung.
  'On this server': 'Auf diesem Server',
  'On your own computer': 'Auf deinem eigenen Computer',
  'Your board and its ready-made tiles work without an AI. To use one, choose where it runs.':
    'Dein Board und seine fertigen Kacheln funktionieren auch ohne KI. Wenn du eine nutzen willst, wähl aus, wo sie läuft.',
  'Your AI runs on this server.': 'Deine KI läuft auf diesem Server.',
  'Your AI runs on your own computer.': 'Deine KI läuft auf deinem eigenen Computer.',
  'It is offline, last seen {when}.': 'Sie ist offline, zuletzt gesehen {when}.',
  'It has not connected yet.': 'Sie hat sich noch nicht verbunden.',
  'Not connected yet': 'Noch nicht verbunden',
  'Not connected, last seen {when}': 'Nicht verbunden, zuletzt gesehen {when}',
  'For a computer that is on whenever your AI or your tiles’ scripts should work, with Docker on it. It only connects out to this server, over HTTPS; no port has to be opened.':
    'Für einen Computer mit Docker, der immer dann läuft, wenn deine KI oder die Skripte deiner Kacheln arbeiten sollen. Er verbindet sich nur nach außen mit diesem Server, über HTTPS; kein Port muss geöffnet werden.',
  'Replace key': 'Schlüssel ersetzen',
  'Disconnect your computer': 'Computer trennen',
  'Replacing the key disconnects your computer at once.': 'Wenn du den Schlüssel ersetzt, wird dein Computer sofort getrennt.',
  'Every place is taken right now. You can use your own computer.': 'Gerade sind alle Plätze belegt. Du kannst deinen eigenen Computer nutzen.',
  'The key for your computer': 'Der Schlüssel für deinen Computer',
  'It is shown only once. Copy it now and keep it to yourself.':
    'Er wird nur dieses eine Mal angezeigt. Kopier ihn jetzt und behalte ihn für dich.',
  'Start command': 'Startbefehl',
  'Copy command': 'Befehl kopieren',
  'Three steps on your computer': 'Drei Schritte auf deinem Computer',
  'Get the files': 'Hol dir die Dateien',
  'Download and unpack them, and open their folder in a terminal. Docker must be running on that computer.':
    'Lade sie herunter, entpacke sie und öffne ihren Ordner in einem Terminal. Auf dem Computer muss Docker laufen.',
  'Download the files (ZIP)': 'Dateien herunterladen (ZIP)',
  'Every step in detail': 'Jeder Schritt im Einzelnen',
  'Save the key': 'Schlüssel speichern',
  'In that folder, start this command, paste the key, press Enter and then Ctrl-D. It puts the key into a file that only you can read.':
    'Starte in diesem Ordner diesen Befehl, füge den Schlüssel ein und drück Enter und dann Strg-D. Er legt den Schlüssel in eine Datei, die nur du lesen kannst.',
  'Save command': 'Befehl zum Speichern',
  'Start it': 'Starte ihn',
  'The first start takes several minutes. Once it has connected, your board can change again and you can connect your AI.':
    'Der erste Start dauert mehrere Minuten. Sobald sich dein Computer verbunden hat, kann sich dein Board wieder ändern, und du kannst deine KI verbinden.',
  'From then on your board waits for your computer: nothing on it can change until your computer has connected, not even a ready-made tile. So have Docker and the files ready first. “Disconnect your computer”, here, ends the wait at any time.':
    'Ab dann wartet dein Board auf deinen Computer: Nichts darauf kann sich ändern, bis er sich verbunden hat, auch keine fertige Kachel kommt dazu. Halte also Docker und die Dateien bereit. „Computer trennen“ beendet das Warten hier jederzeit.',
  // The assistant's tables and the kept originals.
  'add rows':
    'Zeilen hinzufügen',
  'change rows':
    'Zeilen ändern',
  'delete rows':
    'Zeilen löschen',
  'The table is no longer there.':
    'Die Tabelle gibt es nicht mehr.',
  'The table is another one now than the one you allowed; the builder asks again.':
    'Die Tabelle ist jetzt eine andere als die, die du erlaubt hast; der Builder fragt neu.',
  'It is not a plain table, so it cannot be opened.':
    'Sie ist keine einfache Tabelle und kann darum nicht geöffnet werden.',
  'It has a rule, whose action would run with more rights, so it cannot be opened.':
    'Sie hat eine Regel, die mit mehr Rechten liefe, und kann darum nicht geöffnet werden.',
  'Tables are below it, which would be written through it, so it cannot be opened.':
    'Unter ihr liegen Tabellen, die über sie beschrieben würden; sie kann darum nicht geöffnet werden.',
  'Another table changes with it; allow that table for the same too, or neither is opened.':
    'Eine andere Tabelle ändert sich mit ihr; erlaube jene Tabelle ebenso, sonst wird keine geöffnet.',
  'There is no database yet; it holds once there is one.': 'Es gibt noch keine Datenbank; es gilt, sobald es eine gibt.',
  'The database is starting; it holds once it is ready.':
    'Die Datenbank startet; es gilt, sobald sie bereit ist.',
  'Your space is full; the assistant writes nothing until there is room again.':
    'Dein Platz ist voll; der Assistent schreibt nichts, bis wieder Platz ist.',
  'The change could not be applied.': 'Die Änderung ließ sich nicht anwenden.',
  'The question changed while it was shown. Look at it again before you answer.':
    'Die Frage hat sich geändert, während sie angezeigt wurde. Sieh sie dir nochmal an, bevor du antwortest.',
  'Tables the assistant may write':
    'Tabellen, in die der Assistent schreiben darf',
  'Your AI has not confirmed the last change yet; it takes effect once it is back.':
    'Deine KI hat die letzte Änderung noch nicht bestätigt; sie gilt, sobald sie wieder da ist.',
  'The assistant may {rights} here.':
    'Der Assistent darf hier {rights}.',
  'Not confirmed yet.': 'Noch nicht bestätigt.',
  'Question about {table}':
    'Frage zu {table}',
  'The builder asks that the assistant may {rights} in this table.':
    'Der Builder fragt, ob der Assistent in dieser Tabelle {rights} darf.',
  'Deleting a row here changes rows of {other} too; allow {other} for the same, or neither is opened.':
    'Eine Zeile hier zu löschen ändert auch Zeilen von {other}; erlaube {other} ebenso, sonst wird keine geöffnet.',
  'Changing a row here changes rows of {other} too; allow {other} for the same, or neither is opened.':
    'Eine Zeile hier zu ändern ändert auch Zeilen von {other}; erlaube {other} ebenso, sonst wird keine geöffnet.',
  'This table has a rule, tables below it, or is not a plain table: it would not be opened.':
    'Diese Tabelle hat eine Regel, Tabellen unter sich oder ist keine einfache Tabelle: Sie würde nicht geöffnet.',
  'Take back':
    'Zurücknehmen',
  'Your AI is offline. The kept originals show once it is back.':
    'Deine KI ist offline. Die aufbewahrten Originale erscheinen, sobald sie wieder da ist.',
  'This server does not keep originals yet: it needs an update first.':
    'Dieser Server bewahrt noch keine Originale auf: Er braucht zuerst ein Update.',
  'There is no space for files here, so no originals are kept.':
    'Hier gibt es keinen Platz für Dateien, darum werden keine Originale aufbewahrt.',
  'There was no answer just now. Try again in a moment.': 'Es kam gerade keine Antwort. Versuch es gleich nochmal.',
  'Changed since it was kept':
    'Seit dem Aufbewahren verändert',
  'Missing from /files/kept/':
    'Fehlt in /files/kept/',
  'Unchanged when checked on {date}':
    'Unverändert bei der Prüfung am {date}',
  'Not checked since it was kept':
    'Seit dem Aufbewahren nicht geprüft',
  'Kept originals':
    'Aufbewahrte Originale',
  '{n} could not be removed.|{n} could not be removed.':
    '{n} ließ sich nicht entfernen.|{n} ließen sich nicht entfernen.',
  'Checking the checksums…':
    'Prüfsummen werden geprüft …',
  'Check the checksums':
    'Prüfsummen prüfen',
  'Scripts and jobs keep originals here with bin/board file keep; neither they nor your AI can change or remove them. Only you remove them, here.':
    'Skripte und Jobs bewahren Originale hier mit bin/board file keep auf; weder sie noch deine KI können sie ändern oder entfernen. Nur du entfernst sie, hier.',
  'The last check found {n} original changed or missing.|The last check found {n} originals changed or missing.':
    'Die letzte Prüfung fand {n} Original verändert oder fehlend.|Die letzte Prüfung fand {n} Originale verändert oder fehlend.',
  '{n} file in the folder is not in its ledger (put there by hand, as by a restore).|{n} files in the folder are not in its ledger (put there by hand, as by a restore).':
    '{n} Datei im Ordner steht nicht in seinem Verzeichnis (von Hand hineingelegt, etwa bei einer Wiederherstellung).|{n} Dateien im Ordner stehen nicht in seinem Verzeichnis (von Hand hineingelegt, etwa bei einer Wiederherstellung).',
  '{from} to {to} of {total}':
    '{from} bis {to} von {total}',
  'Remove {n} for good|Remove {n} for good':
    '{n} endgültig entfernen|{n} endgültig entfernen',
  'Remove {n} selected|Remove {n} selected':
    '{n} ausgewähltes entfernen|{n} ausgewählte entfernen',
  '{column} ({type}) is new':
    '{column} ({type}) ist neu',
  '{column} was {before} and is {type} now':
    '{column} war {before} und ist jetzt {type}',
  '{column} is gone':
    '{column} gibt es nicht mehr',
  'The table changed since you allowed it, so you are asked again:':
    'Die Tabelle hat sich geändert, seit du sie erlaubt hast; darum wirst du neu gefragt:',
  'its columns are in another order':
    'ihre Spalten stehen in anderer Reihenfolge',
  'Your AI’s place on this server is being set up. If that does not work by {when}, your board stays as it was, and you can ask again.':
    'Der Ort für deine KI auf diesem Server wird eingerichtet. Klappt das bis {when} nicht, bleibt dein Board, wie es war, und du kannst noch einmal fragen.',
  'Whoever runs that computer sees your chats with your AI, the files you attach and the codes of your AI sign-ins, and can change your board and what others see of it. Keep the key like a password. Changing your password ends it.':
    'Wer diesen Computer betreibt, sieht deine Chats mit deiner KI, die Dateien, die du anhängst, und die Codes deiner KI-Anmeldungen, und kann dein Board ändern und was andere davon sehen. Bewahre den Schlüssel wie ein Passwort auf. Wenn du dein Passwort änderst, endet er.',
  'With this key your computer can act for your board. Enter your password to create one.':
    'Mit diesem Schlüssel handelt dein Computer für dein Board. Gib dein Passwort ein, um einen zu erstellen.',
  'This ends the key of that computer. Your board is kept on this server again and can change at once; to go on with your AI, connect a computer again or run it on this server.':
    'Das beendet den Schlüssel dieses Computers. Dein Board liegt dann wieder auf diesem Server und kann sich sofort ändern; für deine KI verbindest du wieder einen Computer oder lässt sie auf diesem Server laufen.',
  // A board that lives on the hub.
  'This tile needs an AI of your own to stay current. It shows what it last had.':
    'Diese Kachel braucht eine eigene KI, um aktuell zu bleiben. Sie zeigt, was sie zuletzt hatte.',
  'Your computer did not keep these files of the board as the server handed them over. If it does not after {n} more try, the hand-over ends without them, and they are kept for you here.|Your computer did not keep these files of the board as the server handed them over. If it does not after {n} more tries, the hand-over ends without them, and they are kept for you here.':
    'Dein Computer hat diese Dateien des Boards nicht so behalten, wie der Server sie übergeben hat. Tut er es nach {n} weiteren Versuch nicht, endet die Übergabe ohne sie, und sie werden hier für dich aufbewahrt.|Dein Computer hat diese Dateien des Boards nicht so behalten, wie der Server sie übergeben hat. Tut er es nach {n} weiteren Versuchen nicht, endet die Übergabe ohne sie, und sie werden hier für dich aufbewahrt.',
  'Your computer did not keep these files of the board as the server handed them over. The next time it sends the board, the hand-over ends without them, and they are kept for you here.':
    'Dein Computer hat diese Dateien des Boards nicht so behalten, wie der Server sie übergeben hat. Wenn er das Board das nächste Mal schickt, endet die Übergabe ohne sie, und sie werden hier für dich aufbewahrt.',
  'it is missing on your computer': 'sie fehlt auf deinem Computer',
  'your computer has another text of it': 'dein Computer hat einen anderen Text davon',
  'The person who runs this server ended the wait for your computer. The board the server held then is kept for you until {when}.':
    'Wer diesen Server betreibt, hat das Warten auf deinen Computer beendet. Das Board, das der Server da hatte, wird bis {when} für dich aufbewahrt.',
  'When your computer took over your board, it did not take these files. They are kept for you until {when}.':
    'Als dein Computer dein Board übernommen hat, hat er diese Dateien nicht übernommen. Sie werden bis {when} für dich aufbewahrt.',
  'Your board waits for your computer, which takes it over when it first connects. Until then the board stays as it was, and changes to it are not saved.':
    'Dein Board wartet auf deinen Computer: Er übernimmt es, sobald er sich zum ersten Mal verbindet. Bis dahin bleibt das Board, wie es war, und Änderungen daran werden nicht gespeichert.',
  'Files given to you': 'Dir gegebene Dateien',
  'picture "{key}" of the tile {widget}': 'Bild „{key}“ der Kachel {widget}',
  'picture "{key}" of the removed tile {widget}, until {date}': 'Bild „{key}“ der entfernten Kachel {widget}, bis {date}',
  'in the chat, removed after 30 days': 'im Chat, nach 30 Tagen entfernt',
  'in the chat, until {date}': 'im Chat, bis {date}',
  'Deleting a file takes it out of the chat or the tile for good; a file of the chat goes by itself after 30 days, and so does a picture of a removed tile.':
    'Eine gelöschte Datei ist aus dem Chat oder der Kachel für immer weg; eine Datei des Chats geht nach 30 Tagen von selbst, ebenso ein Bild einer entfernten Kachel.',
  // --- Projects: repositories and packages from PyPI ---
  'Licence: the repository states none.': 'Lizenz: Das Repository nennt keine.',
  'Licence, as the repository states it: {what} ({file})': 'Lizenz, wie das Repository sie nennt: {what} ({file})',
  'Licence, as the repository states it: {what}': 'Lizenz, wie das Repository sie nennt: {what}',
  'The version stays as it is; only the hosts change.': 'Die Version bleibt, wie sie ist; nur die Hosts ändern sich.',
  'The new version does not continue the current one: the repository’s history was rewritten (a force-push) or the repository was replaced.':
    'Die neue Version setzt die jetzige nicht fort: Die Geschichte des Repositorys wurde umgeschrieben (ein Force-Push) oder das Repository ersetzt.',
  'The current version is no longer in the repository: its history was rewritten or the repository was replaced.':
    'Die jetzige Version ist nicht mehr im Repository: Seine Geschichte wurde umgeschrieben oder das Repository ersetzt.',
  'More than 1,000 changes lie between them, or the history was rewritten: they were not counted.':
    'Mehr als 1.000 Änderungen liegen dazwischen, oder die Geschichte wurde umgeschrieben: Sie wurden nicht gezählt.',
  '1 change between them': '1 Änderung dazwischen',
  '{n} changes between them': '{n} Änderungen dazwischen',
  'and {n} more': 'und {n} weitere',
  'Add the project {name}': 'Das Projekt {name} hinzufügen',
  'Change the project {name}': 'Das Projekt {name} ändern',
  'Repository: {url}': 'Repository: {url}',
  'Version {commit}': 'Version {commit}',
  'made {when}': 'erstellt {when}',
  'From version {from}': 'Von Version {from}',
  'to version {to}': 'auf Version {to}',
  'It is fetched only after your yes, with your key: what it holds and its licence are shown once it is there.':
    'Es wird erst nach deinem Ja mit deinem Schlüssel geholt: Was es enthält und seine Lizenz siehst du, sobald es da ist.',
  '{files} files, {mb} MB': '{files} Dateien, {mb} MB',
  'Its packages come from: {files}': 'Seine Pakete kommen aus: {files}',
  '{n} files changed': '{n} Dateien geändert',
  '(not text)': '(kein Text)',
  'What changes in what will be installed ({files})': 'Was sich an dem ändert, was installiert wird ({files})',
  'Cut at 64 KB of {kb} KB. Ask the builder to show you the whole change.':
    'Abgeschnitten bei 64 KB von {kb} KB. Bitte den Builder, dir die ganze Änderung zu zeigen.',
  'This request took the place of one that waited before: read it again before you answer.':
    'Diese Anfrage ersetzt eine, die vorher wartete: Lies sie noch einmal, bevor du antwortest.',
  'Its lock file names exact versions without hashes: a package of the same version could be another file than the one its author used.':
    'Seine Lock-Datei nennt genaue Versionen ohne Hashes: Ein Paket derselben Version könnte eine andere Datei sein als die, die sein Autor verwendet hat.',
  'What will be installed does not change.': 'Was installiert wird, ändert sich nicht.',
  'Read with your key {name}, which goes to {host} only.': 'Gelesen mit deinem Schlüssel {name}, der nur an {host} geht.',
  'What the builder says it is for: {purpose}': 'Wofür es laut dem Builder ist: {purpose}',
  'The packages stay as they are; only the hosts change.': 'Die Pakete bleiben, wie sie sind; nur die Hosts ändern sich.',
  'What changes in what will be installed': 'Was sich an dem ändert, was installiert wird',
  '{name} from {from} to {to}': '{name} von {from} auf {to}',
  '{name} {version}, new': '{name} {version}, neu',
  '{name} {version}, no longer': '{name} {version}, nicht mehr',
  'The same packages at the same versions, from other files.': 'Dieselben Pakete in denselben Versionen, aus anderen Dateien.',
  'Until your yes the packages in use stay; if the new ones cannot be installed, those stay in use.':
    'Bis zu deinem Ja bleiben die Pakete, die in Gebrauch sind; lassen sich die neuen nicht installieren, bleiben jene in Gebrauch.',
  'Add it': 'Hinzufügen',
  'Change it': 'Ändern',
  'Being carried out…': 'Wird ausgeführt …',
  'Declined.': 'Abgelehnt.',
  'Nobody answered it within a week.': 'Niemand hat innerhalb einer Woche geantwortet.',
  'It failed: {why}': 'Es ist fehlgeschlagen: {why}',
  'It failed.': 'Es ist fehlgeschlagen.',
  'being fetched': 'wird geholt',
  'its environment is being built': 'seine Umgebung wird gebaut',
  'not working': 'funktioniert nicht',
  'not there yet': 'noch nicht da',
  'Waiting for your answer': 'Wartet auf deine Antwort',
  'No project yet. The builder adds projects, and it is switched off for your account.': 'Noch kein Projekt. Projekte fügt der Builder hinzu, und der ist für dein Konto ausgeschaltet.',
  'No project yet. Ask the builder in the chat, naming the repository’s address or the package’s page on PyPI.':
    'Noch kein Projekt. Bitte den Builder im Chat darum und nenne die Adresse des Repositorys oder die Seite des Pakets auf PyPI.',
  'Remove the project {name}? Its folder is emptied; its tiles stop working until it is added again.':
    'Das Projekt {name} entfernen? Sein Ordner wird geleert; seine Kacheln funktionieren nicht mehr, bis es wieder hinzugefügt wird.',
  'Answered': 'Beantwortet',
  'Done.': 'Erledigt.',
  ready: 'bereit',
  // A project's settings: the part "Settings" of its card, the set-up step that sets them, the tile's menu (ProjectSettings).
  'Settings of {name}': 'Einstellungen von {name}',
  'Settings of the project': 'Einstellungen des Projekts',
  'Choose at least one: the package needs it.': 'Wähle mindestens eins: das Paket braucht es.',
  'Needs a value: the package needs it.': 'Braucht einen Wert: das Paket braucht ihn.',
  'At most {n} characters.': 'Höchstens {n} Zeichen.',
  'One line of plain text, without control or direction characters.': 'Eine Zeile einfacher Text, ohne Steuer- oder Richtungszeichen.',
  'A whole number, such as 10.': 'Eine ganze Zahl, etwa 10.',
  'At least {n}.': 'Mindestens {n}.',
  'At most {n}.': 'Höchstens {n}.',
  'This value does not fit this setting.': 'Dieser Wert passt nicht zu dieser Einstellung.',
  'Not set yet: the project’s programs do not start until it is.': 'Noch nicht gesetzt: die Programme des Projekts starten erst, wenn sie gesetzt ist.',
  'Set by you, {date}.': 'Von dir gesetzt, {date}.',
  'Suggested by the assistant, set by you, {date}.': 'Vom Assistenten vorgeschlagen, von dir gesetzt, {date}.',
  'Suggested by the builder, set by you, {date}.': 'Vom Builder vorgeschlagen, von dir gesetzt, {date}.',
  'Back to the default: {package} changed this setting.': 'Zurück auf dem Standardwert: {package} hat diese Einstellung geändert.',
  'Back to the default: an update of the package changed this setting.': 'Zurück auf dem Standardwert: ein Update des Pakets hat diese Einstellung geändert.',
  'Your account’s: {value}': 'Wie in deinem Konto: {value}',
  'Change it in {place}': 'Ändern in {place}',
  'This lets the project fetch and keep health data, a special kind of personal data. Your assistant can read what it keeps, so it reaches your model’s provider.':
    'Damit ruft das Projekt Gesundheitsdaten ab und speichert sie, eine besondere Art personenbezogener Daten. Dein Assistent kann lesen, was es speichert, so gelangt es zum Anbieter deines Modells.',
  'An update put these settings back to their defaults, because {package} changed them: {names}.': 'Ein Update hat diese Einstellungen auf ihre Standardwerte zurückgesetzt, weil {package} sie geändert hat: {names}.',
  'An update put these settings back to their defaults, because the package changed them: {names}.': 'Ein Update hat diese Einstellungen auf ihre Standardwerte zurückgesetzt, weil das Paket sie geändert hat: {names}.',
  'Got it': 'Verstanden',
  'This project’s settings show once it is installed.': 'Die Einstellungen dieses Projekts erscheinen, sobald es installiert ist.',
  'This project has no settings.': 'Dieses Projekt hat keine Einstellungen.',
  'Settings are read only for a project of packages, not for a repository.': 'Einstellungen werden nur für ein Projekt aus Paketen gelesen, nicht für ein Repository.',
  'The package declares its settings in a way that is not accepted here, so none of them count: {why}':
    'Das Paket gibt seine Einstellungen so an, wie sie hier nicht angenommen werden, darum gilt keine davon: {why}',
  'The package declares its settings in a way that is not accepted here, so none of them count.':
    'Das Paket gibt seine Einstellungen so an, wie sie hier nicht angenommen werden, darum gilt keine davon.',
  'Nothing was saved: a value does not fit its setting.': 'Nichts wurde gespeichert: ein Wert passt nicht zu seiner Einstellung.',
  'The names and explanations of these settings are the package’s own words, as {package} gives them.': 'Die Namen und Erklärungen dieser Einstellungen sind die eigenen Worte des Pakets, wie {package} sie mitbringt.',
  'The names and explanations of these settings are the package’s own words.': 'Die Namen und Erklärungen dieser Einstellungen sind die eigenen Worte des Pakets.',
  'Health data': 'Gesundheitsdaten',
  'Only you turn these on, here. Nobody can turn them on for you, not the builder and not the assistant.': 'Nur du schaltest sie ein, hier. Niemand kann sie für dich einschalten, weder der Builder noch der Assistent.',
  'More settings': 'Weitere Einstellungen',
  'Not saved yet: saving takes the values shown, the defaults too.': 'Noch nicht gespeichert: Speichern übernimmt die gezeigten Werte, auch die Standardwerte.',
  'What it is for, as its tile was offered: {purpose}':
    'Wofür es laut dem Angebot seiner Kachel ist: {purpose}',
  'You said yes to it when you took “{title}” from the gallery.':
    'Du hast Ja dazu gesagt, als du „{title}“ aus der Galerie übernommen hast.',
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  'Your board has no AI of its own yet. A connector runs the scripts your AI builds, so it has nothing to run yet.':
    'Dein Board hat noch keine eigene KI. Ein Connector führt die Skripte aus, die deine KI baut, deshalb hat er noch nichts auszuführen.',
  'New connector': 'Neuer Connector',
  'Its name': 'Sein Name',
  'Lower-case letters, digits and -. A tile names it to run there.': 'Kleinbuchstaben, Ziffern und -. Eine Kachel nennt ihn, um dort zu laufen.',
  'Create connector': 'Connector anlegen',
  'The key of “{name}”': 'Der Schlüssel von „{name}“',
  'This key is shown only once. Copy it now and give it to your connector. Keep it secret: whoever has it runs the tiles you allow at home, with their keys and passwords.':
    'Dieser Schlüssel wird nur einmal gezeigt. Kopiere ihn jetzt und gib ihn deinem Connector. Halte ihn geheim: Wer ihn hat, führt die Kacheln aus, die du zu Hause erlaubst, mit ihren Schlüsseln und Passwörtern.',
  'The connector’s key': 'Der Schlüssel des Connectors',
  'Connected since {when}': 'Verbunden seit {when}',
  Connected: 'Verbunden',
  'Its key ended when your password changed. Create a new key and give it to the connector.':
    'Sein Schlüssel ist mit der Änderung deines Passworts abgelaufen. Erstelle einen neuen Schlüssel und gib ihn dem Connector.',
  'Tiles that run there': 'Kacheln, die dort laufen',
  'None yet. Ask the builder for a tile that runs at “{name}”, and allow it on your board.':
    'Noch keine. Bitte den Builder um eine Kachel, die an „{name}“ läuft, und erlaube sie auf deinem Board.',
  Allowed: 'Erlaubt',
  'Waits for your yes': 'Wartet auf dein Ja',
  'Changed: waits for your yes': 'Geändert: wartet auf dein Ja',
  'Its files have not come yet': 'Ihre Dateien sind noch nicht da',
  'Cannot run there': 'Kann dort nicht laufen',
  'No connector of this name': 'Kein Connector mit diesem Namen',
  'See what runs': 'Ansehen, was läuft',
  'Look and allow': 'Ansehen und erlauben',
  'Remove the connector': 'Connector entfernen',
  'Removing it ends its key, and your yes to each of its tiles goes with it: they run nowhere until you create a connector again and allow them.':
    'Das Entfernen beendet seinen Schlüssel, und dein Ja zu jeder seiner Kacheln geht mit: Sie laufen nirgends, bis du wieder einen Connector anlegst und sie erlaubst.',
  'A new key ends the one it has now: the connector stops at once, until you give it the new one.':
    'Ein neuer Schlüssel beendet den jetzigen: Der Connector hält sofort an, bis du ihm den neuen gibst.',
  'every {n} minute|every {n} minutes': 'jede Minute|alle {n} Minuten',
  'every {n} hour|every {n} hours': 'jede Stunde|alle {n} Stunden',
  'every {n} day|every {n} days': 'jeden Tag|alle {n} Tage',
  'This tile’s script runs at your connector “{name}”, which you do not have yet, so it does not run. Make it in {place}.':
    'Das Skript dieser Kachel läuft an deinem Connector „{name}“, den du noch nicht hast, deshalb läuft es nicht. Leg ihn unter {place} an.',
  'This tile’s script runs at your connector “{name}”. Its files have not arrived yet; you can allow it once they are here.':
    'Das Skript dieser Kachel läuft an deinem Connector „{name}“. Ihre Dateien sind noch nicht angekommen; du kannst sie erlauben, sobald sie da sind.',
  'Your connector “{name}” is not connected, so this tile’s script does not run. The tile shows what it last had.':
    'Dein Connector „{name}“ ist nicht verbunden, deshalb läuft das Skript dieser Kachel nicht. Die Kachel zeigt, was sie zuletzt hatte.',
  'Changed: allow it at home again': 'Geändert: zu Hause neu erlauben',
  'Runs at home: waits for your yes': 'Läuft zu Hause: wartet auf dein Ja',
  'At home, in the tile’s menu, brings this back.': '„Zu Hause“ im Menü der Kachel holt das zurück.',
  '{title} at home': '{title} zu Hause',
  'At home': 'Zu Hause',
  'The new addresses are kept. The script reaches them from its next run.':
    'Die neuen Adressen sind gespeichert. Das Skript erreicht sie ab seinem nächsten Lauf.',
  'Allowed. It runs at your connector from now on.': 'Erlaubt. Es läuft ab jetzt an deinem Connector.',
  'This tile’s script runs on your connector “{name}”, in your home network. You allowed it {when}.':
    'Das Skript dieser Kachel läuft auf deinem Connector „{name}“, in deinem Heimnetz. Du hast es {when} erlaubt.',
  'This tile’s script runs on your connector “{name}”, in your home network. Nothing of it runs there before you allow it here.':
    'Das Skript dieser Kachel läuft auf deinem Connector „{name}“, in deinem Heimnetz. Nichts davon läuft dort, bevor du es hier erlaubst.',
  'Its files changed since you allowed it. The script stands still until you allow these files.':
    'Seine Dateien haben sich geändert, seit du es erlaubt hast. Das Skript steht still, bis du diese Dateien erlaubst.',
  'How often': 'Wie oft',
  'The files of this tile have not arrived yet. You can allow it once they are here.':
    'Die Dateien dieser Kachel sind noch nicht angekommen. Du kannst sie erlauben, sobald sie da sind.',
  'The files it runs': 'Die Dateien, die es ausführt',
  'Read them before you allow it: this is the code that will run in your home network.':
    'Lies sie, bevor du es erlaubst: Das ist der Code, der in deinem Heimnetz laufen wird.',
  'What it may reach at home': 'Was es zu Hause erreichen darf',
  'The script can reach exactly these addresses and nothing else in your home network.':
    'Das Skript kann genau diese Adressen erreichen und sonst nichts in deinem Heimnetz.',
  'It reaches nothing in your home network.': 'Es erreicht nichts in deinem Heimnetz.',
  'Keep these addresses': 'Diese Adressen speichern',
  'Allow at home': 'Zu Hause erlauben',
  'Take back the yes': 'Ja zurücknehmen',
  'Take back the yes?': 'Ja zurücknehmen?',
  'Take back the yes? Nothing of this tile runs at your connector until you allow it again.':
    'Ja zurücknehmen? Nichts von dieser Kachel läuft an deinem Connector, bis du sie wieder erlaubst.',
  'This file is not text, so it cannot be shown here.': 'Diese Datei ist kein Text, deshalb kann sie hier nicht gezeigt werden.',
  'The value goes encrypted from this page to your connector “{name}”. The server passes it on and cannot read it, and nobody can see it here again.':
    'Der Wert geht verschlüsselt von dieser Seite an deinen Connector „{name}“. Der Server reicht ihn weiter und kann ihn nicht lesen, und niemand kann ihn hier wieder sehen.',
  'This tile runs at your connector “{name}”, which you do not have yet. Create it in {place}; its keys can be entered once it is connected.':
    'Diese Kachel läuft an deinem Connector „{name}“, den du noch nicht hast. Leg ihn unter {place} an; ihre Schlüssel und Passwörter lassen sich eingeben, sobald er verbunden ist.',
  'Your connector “{name}” is not connected. Its keys can be entered once it is.':
    'Dein Connector „{name}“ ist nicht verbunden. Seine Schlüssel und Passwörter lassen sich eingeben, sobald er es ist.',
  'Your connector “{name}” is starting. Its keys can be entered in a moment.':
    'Dein Connector „{name}“ startet. Gleich lassen sich seine Schlüssel und Passwörter eingeben.',
  'At home: {name}': 'Zu Hause: {name}',
  'Stored at your connector “{name}”.': 'An deinem Connector „{name}“ gespeichert.',
  'New key at your connector': 'Neuer Schlüssel an deinem Connector',
  '{name} is stored at your connector “{connector}”.': '{name} ist an deinem Connector „{connector}“ gespeichert.',
  'Your connector “{name}” is not connected. Start it, then delete the key again.':
    'Dein Connector „{name}“ ist nicht verbunden. Starte ihn und lösche den Schlüssel dann noch einmal.',
  'Your connector “{name}” is not connected. Start it, then enter the value again.':
    'Dein Connector „{name}“ ist nicht verbunden. Starte ihn und gib den Wert dann noch einmal ein.',
  'A connector keeps at most 50 keys. Delete one first.': 'Ein Connector speichert höchstens 50 Schlüssel. Lösche zuerst einen.',
  'The connector did not answer. Look at the list: it shows what is stored.':
    'Der Connector hat nicht geantwortet. Sieh in die Liste: Sie zeigt, was gespeichert ist.',
  'The connector did not store it.': 'Der Connector hat es nicht gespeichert.',
  'The connector did not delete it.': 'Der Connector hat es nicht gelöscht.',
  'This tile’s script does not run: {reason}': 'Das Skript dieser Kachel läuft nicht: {reason}',
  'Cannot run there: {reason}': 'Kann dort nicht laufen: {reason}',
  'On the computer at home, in a copy of this repository, save the key in the file connector-token beside compose.connector.yaml, readable only by you. Then start the connector with this command:':
    'Speichere den Schlüssel auf dem Computer zu Hause, in einer Kopie dieses Repositorys, in der Datei connector-token neben compose.connector.yaml, nur für dich lesbar. Starte den Connector dann mit diesem Befehl:',
  'It needs Docker there. docker/README.md, section “A connector at home”, says each step.':
    'Dafür braucht es dort Docker. docker/README.md, Abschnitt „A connector at home“, nennt jeden Schritt.',
  // --- the mailbox (Settings, Mailbox) ---
  'Claude brings your mail and calendar from your Claude account. That is the better way: connect them at claude.ai, allow the tools that read, and leave sending and deleting on ‘ask’.':
    'Claude bringt deine E-Mail und deinen Kalender aus deinem Claude-Konto mit. Das ist der bessere Weg: Verbinde sie auf claude.ai, erlaube die Werkzeuge, die lesen, und lass Senden und Löschen auf „fragen“.',
  'Connectors at claude.ai': 'Connectors auf claude.ai',
  '{agent} does not bring your mail. Connect your mailbox here.': '{agent} bringt deine E-Mail nicht mit. Verbinde dein Postfach hier.',
  'Connect here anyway': 'Trotzdem hier verbinden',
  'This server needs an update before it can keep a mailbox: it does not yet keep it out of your AI’s reach. Ask your administrator.':
    'Dieser Server braucht ein Update, bevor er ein Postfach aufbewahren kann: Er hält es noch nicht von deiner KI fern. Frag deinen Admin.',
  'This server has not said whether it can keep a mailbox, which means it needs an update. Ask your administrator.':
    'Dieser Server hat nicht gesagt, ob er ein Postfach aufbewahren kann; das heißt, er braucht ein Update. Frag deinen Admin.',
  'Your AI is offline. Its mailbox shows here once it is back.':
    'Deine KI ist offline. Ihr Postfach erscheint hier, sobald sie wieder da ist.',
  'Your AI is waking. What you do here waits for it a moment.': 'Deine KI wacht auf. Was du hier tust, wartet einen Moment auf sie.',
  'Your AI is offline. You can connect, test or remove the mailbox once it is back.':
    'Deine KI ist offline. Du kannst das Postfach verbinden, testen oder entfernen, sobald sie wieder da ist.',
  'Your AI is starting. The mailbox can be connected in a moment.': 'Deine KI startet gerade. Das Postfach lässt sich gleich verbinden.',
  'The mailbox is removed.': 'Das Postfach ist entfernt.',
  'Connected. Test it to see that the server takes the sign-in.': 'Verbunden. Teste es, um zu sehen, dass der Server die Anmeldung annimmt.',
  'The mailbox can be read.': 'Das Postfach lässt sich lesen.',
  'The reason is not known.': 'Der Grund ist nicht bekannt.',
  'It was not accepted.': 'Es wurde nicht angenommen.',
  'Test#mailbox': 'Testen',
  'Connected {when}': 'Verbunden {when}',
  'The mail server refused the user name or password. Nothing is tried until you enter them anew below.':
    'Der Mailserver hat den Benutzernamen oder das Passwort abgelehnt. Nichts wird versucht, bis du sie unten neu eingibst.',
  'Trying the mailbox once. This takes up to half a minute.': 'Das Postfach wird einmal versucht. Das dauert bis zu einer halben Minute.',
  'Remove the mailbox?': 'Postfach entfernen?',
  'Remove the mailbox? The user name and the password are deleted, and your assistant can no longer read your mail.':
    'Postfach entfernen? Der Benutzername und das Passwort werden gelöscht, und dein Assistent kann deine E-Mail nicht mehr lesen.',
  'Enter the sign-in anew': 'Anmeldung neu eingeben',
  'Connect a mailbox in its place': 'Ein Postfach an seiner Stelle verbinden',
  'Connect your mailbox': 'Dein Postfach verbinden',
  Provider: 'Anbieter',
  'Other: type the server': 'Anderer: Server eingeben',
  'Outlook.com: not possible yet': 'Outlook.com: noch nicht möglich',
  'Mail server (IMAP)': 'Mailserver (IMAP)',
  'User name': 'Benutzername',
  'Usually your mail address': 'Meist deine E-Mail-Adresse',
  'App password': 'App-Passwort',
  'Gmail takes an app password here, not your Google password. Make one in your Google account (it needs 2-Step Verification):':
    'Gmail nimmt hier ein App-Passwort, nicht dein Google-Passwort. Leg eins in deinem Google-Konto an (dafür braucht es die Bestätigung in zwei Schritten):',
  'iCloud takes an app-specific password here, not your Apple Account password. Make one at your Apple Account, under Sign-In and Security:':
    'iCloud nimmt hier ein app-spezifisches Passwort, nicht das Passwort deines Apple Accounts. Leg eins in deinem Apple Account an, unter „Anmeldung und Sicherheit“:',
  'This password can also delete and send mail and reset other accounts of yours. Here it is only used to read.':
    'Mit diesem Passwort lassen sich auch E-Mails löschen und senden und andere Konten von dir zurücksetzen. Hier wird es nur zum Lesen verwendet.',
  'Your assistant and its routines read your mail with it. Text in a mail can try to talk the assistant into things; it is told never to follow it.':
    'Dein Assistent und seine Routinen lesen damit deine E-Mails. Text in einer E-Mail kann versuchen, den Assistenten zu etwas zu überreden; er hat die Anweisung, dem nie zu folgen.',
  'It goes encrypted from this page to the place your AI runs; the server passes it on and cannot read it, and nobody can see it here again.':
    'Es geht verschlüsselt von dieser Seite dorthin, wo deine KI läuft; der Server reicht es weiter und kann es nicht lesen, und niemand kann es hier wieder sehen.',
  'The mail server is a host name, such as imap.example.org.': 'Der Mailserver ist ein Hostname, etwa imap.example.org.',
  'This server needs an update before it can keep a mailbox. Nothing was sent.':
    'Dieser Server braucht ein Update, bevor er ein Postfach aufbewahren kann. Es wurde nichts gesendet.',
  'Your board has no AI of its own yet, and only your own AI reads a mailbox.':
    'Dein Board hat noch keine eigene KI, und nur deine eigene KI liest ein Postfach.',
  'The user name and the password may have at most 4 KB together.': 'Benutzername und Passwort dürfen zusammen höchstens 4 KB haben.',
  'A mailbox is for your own account only. Switch back to your own account first.': 'Ein Postfach gibt es nur für dein eigenes Konto. Wechsle zuerst zurück in dein eigenes Konto.',
  'GMX: first switch on IMAP access in the settings of your GMX mailbox.': 'GMX: Schalte zuerst den IMAP-Zugriff in den Einstellungen deines GMX-Postfachs ein.',
  'web.de: first switch on IMAP access in the settings of your web.de mailbox.': 'web.de: Schalte zuerst den IMAP-Zugriff in den Einstellungen deines web.de-Postfachs ein.',
  'T-Online: first switch on IMAP access in the settings of your T-Online mailbox and make a separate mail password there; that is the password to enter here.':
    'T-Online: Schalte zuerst den IMAP-Zugriff in den Einstellungen deines T-Online-Postfachs ein und leg dort ein eigenes E-Mail-Passwort an; das ist das Passwort, das du hier eingibst.',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  '{key} is stored.': '{key} ist gespeichert.',
  'The key {key} for {tiles}': 'Der Schlüssel {key} für {tiles}',
  // Ein Wert, den ein Lauf für eine Einstellung eines Projekts vorschlägt (workbench/SettingProposals.tsx, page/notices/workbench.tsx).
  'The assistant suggests for “{setting}” of {project}: {old} → {new}': 'Der Assistent schlägt für „{setting}“ von {project} vor: {old} → {new}',
  'The builder suggests for “{setting}” of {project}: {old} → {new}': 'Der Builder schlägt für „{setting}“ von {project} vor: {old} → {new}',
  'not set': 'nicht festgelegt',
  'This suggestion waits no longer: it was set, put away or replaced.': 'Dieser Vorschlag wartet nicht mehr: Er wurde gesetzt, weggelegt oder ersetzt.',
  'This suggestion no longer fits the setting, as the package declares it now: nothing was set.':
    'Dieser Vorschlag passt nicht mehr zur Einstellung, wie das Paket sie jetzt angibt: Es wurde nichts gesetzt.',
  // --- What must fit (day/Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  // A script of the person's own: its tile, its form, its card in the gallery, and what can go wrong.
  'A script of your own': 'Ein eigenes Skript',
  'Write a few lines in Python, JavaScript or for the shell. They run as often as you say, without an AI, and the tile shows what they print. Only you see it.':
    'Schreib ein paar Zeilen in Python, JavaScript oder für die Shell. Sie laufen so oft, wie du willst, ganz ohne KI, und die Kachel zeigt, was sie ausgeben. Nur du siehst sie.',
  'Write a script': 'Skript schreiben',
  'Backup: done, 03:12\nDisk: 61 % used\nWebsite: up for 41 days': 'Backup: fertig, 03:12\nPlatte: 61 % belegt\nWebsite: seit 41 Tagen da',
  'Change the script…': 'Skript ändern …',
  'Script of “{title}”': 'Skript von „{title}“',
  'Its tile shows what it prints.': 'Seine Kachel zeigt, was es ausgibt.',
  'What you wrote is not saved.': 'Was du geschrieben hast, ist nicht gespeichert.',
  'Go on writing': 'Weiterschreiben',
  'Written in': 'Geschrieben in',
  'Shell (bash)': 'Shell (Bash)',
  Runs: 'Läuft',
  Script: 'Skript',
  'Every day': 'Jeden Tag',
  'Every {days} days': 'Alle {days} Tage',
  'One run takes a minute at most. The tile shows the end of what it prints.': 'Ein Lauf dauert höchstens eine Minute. Die Kachel zeigt das Ende von dem, was es ausgibt.',
  'Also while nobody looks at the board': 'Auch wenn niemand auf das Board schaut',
  'Otherwise it rests while your AI sleeps, and runs when you open the board. A sleeping AI wakes for it only as often as this server allows.':
    'Sonst ruht es, solange deine KI schläft, und läuft, wenn du das Board öffnest. Eine schlafende KI wacht dafür nur so oft auf, wie dieser Server es erlaubt.',
  'Keys it gets': 'Schlüssel und Passwörter dafür',
  'Only their names, with a space between them. The script reads each from its environment; you enter the values in {place}.':
    'Nur die Namen, mit einem Leerzeichen dazwischen. Das Skript liest jeden aus seiner Umgebung; die Werte gibst du unter {place} ein.',
  'What the script printed': 'Was das Skript ausgegeben hat',
  'It has not run yet. What it prints shows here.': 'Es ist noch nicht gelaufen. Was es ausgibt, steht dann hier.',
  'It ran and printed nothing.': 'Es ist gelaufen und hat nichts ausgegeben.',
  'There was no answer. Copy what you wrote, and look at the board: the script may be there in a moment.':
    'Es kam keine Antwort. Kopiere, was du geschrieben hast, und schau auf das Board: Vielleicht ist das Skript gleich da.',
  'The script could not be saved.': 'Das Skript konnte nicht gespeichert werden.',
} as const satisfies Record<string, string>;
