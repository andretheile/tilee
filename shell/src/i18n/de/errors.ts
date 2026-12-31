// Die Fehler des Servers in den Worten der Seite (i18n/errors.ts). Wie wir schreiben, steht in ../de.ts.

export const errors = {
  // --- Addresses and codes: signing in, registering, a forgotten password, the account's address (entry/)
  'Accept the terms of use to create your board.': 'Akzeptiere die Nutzungsbedingungen, um dein Board anzulegen.',
  'The terms of use changed while this page was open: read them again, then accept them.': 'Die Nutzungsbedingungen haben sich geändert, während diese Seite offen war: Lies sie noch einmal und akzeptiere sie dann.',
  'Many people are asking for a code right now, more than this server can send. Try again in an hour.': 'Gerade fragen viele Leute nach einem Code, mehr als dieser Server verschicken kann. Versuch es in einer Stunde nochmal.',
  "That code isn't right.": 'Der Code stimmt nicht.',
  'Too many handles were checked. Wait a minute.': 'Es wurden zu viele Benutzernamen geprüft. Warte eine Minute.',
  'This invitation asks for your e-mail address first. Load the page again.': 'Diese Einladung fragt zuerst nach deiner E-Mail-Adresse. Lade die Seite neu.',
  'This request must come through the board’s own address.': 'Diese Anfrage muss über die eigene Adresse des Boards kommen.',
  // --- The server's own AI -----------------------------------------------------------------
  'Nobody signs in to the AI of this server: whoever runs the server decides who may use it.': 'Bei der KI dieses Servers meldet sich niemand an: Wer den Server betreibt, entscheidet, wer sie nutzen darf.',
  'This AI model of the server is not there for you, or not any longer. Choose another one.':
    'Dieses KI-Modell des Servers ist nicht für dich da, oder nicht mehr. Wähle ein anderes.',
  'What you can spend on this AI model this month does not reach for this. Choose another one, or wait until next month.':
    'Was du diesen Monat für dieses KI-Modell ausgeben kannst, reicht dafür nicht. Wähle ein anderes, oder warte bis zum nächsten Monat.',
  'OpenRouter does not take this key. Copy it once more from openrouter.ai, under Keys.':
    'OpenRouter nimmt diesen Schlüssel nicht. Kopier ihn noch einmal von openrouter.ai, unter „Keys“.',
  'A paid model needs a key from OpenRouter.': 'Ein bezahltes Modell braucht einen Schlüssel von OpenRouter.',
  'OpenRouter does not answer at the moment. Try again in a few minutes.': 'OpenRouter antwortet gerade nicht. Versuch’s in ein paar Minuten nochmal.',
  'OpenRouter does not have this model any longer.': 'OpenRouter hat dieses Modell nicht mehr.',
  'Another AI model of this server is called that already.': 'Ein anderes KI-Modell dieses Servers heißt schon so.',
  'This model was set up with the server itself (MODEL_URL), and is taken away there.':
    'Dieses Modell wurde mit dem Server selbst eingerichtet (MODEL_URL) und wird auch dort entfernt.',
  'The AI of this server is not there at the moment, or is just starting. Try again in a few minutes.':
    'Die KI dieses Servers ist gerade nicht da oder startet noch. Versuch’s in ein paar Minuten nochmal.',
  'The computer that has the AI of this server is switched off or asleep. Try again once it is back.':
    'Der Computer mit der KI dieses Servers ist ausgeschaltet oder im Ruhezustand. Versuch’s nochmal, sobald er wieder da ist.',
  'The AI of this server broke off. Try again.': 'Die KI dieses Servers hat abgebrochen. Versuch’s nochmal.',
  'The AI of this server did not take this. Mostly it is too long for it.': 'Die KI dieses Servers hat das nicht angenommen. Meistens ist es zu lang für sie.',
  'The AI of this server does not answer as it should. Whoever runs the server finds the reason in its log.':
    'Die KI dieses Servers antwortet nicht, wie sie soll. Den Grund findet im Protokoll, wer den Server betreibt.',
  'The AI of this server is still busy with other questions of yours. Try again once they are answered.':
    'Die KI dieses Servers ist noch mit anderen Fragen von dir beschäftigt. Versuch’s nochmal, sobald sie beantwortet sind.',
  'There is no such conversation. It may have been deleted.': 'Diese Unterhaltung gibt es nicht. Vielleicht wurde sie gelöscht.',
  'This conversation is as long as one can be. Go on in a new one.': 'Diese Unterhaltung ist so lang, wie eine sein kann. Mach in einer neuen weiter.',
  'You have as many conversations as this server keeps for one person. Delete some that you no longer need.':
    'Du hast so viele Unterhaltungen, wie dieser Server für eine Person aufhebt. Lösch welche, die du nicht mehr brauchst.',
  'An answer is being written in this conversation. Wait for it, or stop it first.': 'In dieser Unterhaltung wird gerade eine Antwort geschrieben. Warte darauf oder stopp sie zuerst.',
  'This server has no AI of its own.': 'Dieser Server hat keine eigene KI.',
  // --- Tiles between servers (sharing/) -----------------------------------------------------
  // Warum es nicht geht (errors.ts)
  'Name somebody on another server by their full address, such as {example}.': 'Gib für jemanden auf einem anderen Server die volle Adresse an, etwa {example}.',
  'Only a tile with a page of its own can go to another server.': 'Nur eine Kachel mit eigener Seite kann auf einen anderen Server.',
  'That server did not answer as a Tilee that shares with others. Check the address, or ask the person for it.':
    'Dieser Server hat nicht wie ein Tilee geantwortet, das mit anderen teilt. Prüf die Adresse oder frag die Person danach.',
  'That server shows another key than before. The administrator of this server has to look at it first.':
    'Dieser Server zeigt einen anderen Schlüssel als bisher. Das muss sich zuerst der Admin dieses Servers ansehen.',
  'This server runs a changed Tilee, and those cannot share with others.': 'Auf diesem Server läuft ein verändertes Tilee, und die können nicht mit anderen teilen.',
  'That server says it runs a changed Tilee, and those cannot share with others.': 'Dieser Server gibt an, dass dort ein verändertes Tilee läuft, und die können nicht mit anderen teilen.',
  'The administrator of this server does not allow sharing with that one.': 'Der Admin dieses Servers erlaubt es nicht, mit jenem zu teilen.',
  'This tile is shared with that person or offered to them already.': 'Diese Kachel ist mit dieser Person schon geteilt oder ihr schon angeboten.',
  'This tile is shared with as many people on other servers as it can be.': 'Diese Kachel ist mit so vielen Leuten auf anderen Servern geteilt, wie es geht.',
  'That took too long, so nothing was shared. Look at it once more.': 'Das hat zu lange gedauert, darum wurde nichts geteilt. Schau es dir noch einmal an.',
  'The tile or the other server changed meanwhile, so nothing was shared. Look at it once more.':
    'Die Kachel oder der andere Server hat sich inzwischen geändert, darum wurde nichts geteilt. Schau es dir noch einmal an.',
  // --- The share dialog (sharing/) ----------------------------------------------------------
  'That address is on another server. Here you can only name people who have an account on this one.':
    'Diese Adresse gehört zu einem anderen Server. Hier kannst du nur Leute angeben, die auf diesem ein Konto haben.',
  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'This is no longer kept.': 'Das ist nicht mehr aufgehoben.',
  'The tile does not read this kind of file by itself any more.': 'Die Kachel liest solche Dateien nicht mehr selbst.',
  'This look is no longer there.': 'Diesen Look gibt es nicht mehr.',
  'Your board has as many looks of its own as it can have. Remove one in the settings, under Look, then try again.':
    'Dein Board hat so viele eigene Looks, wie es haben kann. Entferne einen in den Einstellungen unter Aussehen und versuch es dann noch einmal.',
  'You changed this look since you took it, so it was not replaced.': 'Du hast diesen Look geändert, seit du ihn genommen hast, darum wurde er nicht ersetzt.',
  'The gallery has a look with exactly these colours, corners and font already.': 'In der Galerie gibt es schon einen Look mit genau diesen Farben, Ecken und dieser Schrift.',
  // --- Chat: an empty conversation -----------------------------------------------------------------
  'An admin of this server has switched the builder off for your account. The assistant reads and changes your data and Today, and the gallery has tiles to take.':
    'Ein Admin dieses Servers hat den Builder für dein Konto ausgeschaltet. Der Assistent liest und ändert deine Daten und Heute, und in der Galerie gibt es Kacheln zum Übernehmen.',
  // --- The tiles' instructions for the assistant (Playbooks) --------------------------
  'These instructions are being switched already. Wait for it.': 'Diese Anweisungen werden gerade schon umgeschaltet. Warte darauf.',
  // --- Sign-ins through other services: the buttons, a failure, the sign-up, Settings, confirming (SignIns.tsx)
  'This server offers no sign-in through another service.': 'Dieser Server bietet keine Anmeldung über einen anderen Dienst an.',
  'This server offers no sign-in through this service.': 'Dieser Server bietet keine Anmeldung über diesen Dienst an.',
  "Confirm that it's you first: sign in again with the service you use for this board.": 'Bestätige zuerst, dass du es bist: Melde dich nochmal bei dem Dienst an, den du für dieses Board nutzt.',
  'Your board has a password: enter it instead.': 'Dein Board hat ein Passwort: Gib stattdessen das ein.',
  'Your board has no sign-in with this service.': 'Dein Board hat keine Anmeldung bei diesem Dienst.',
  'Your board has a sign-in with this service already. Remove it first to add another.': 'Dein Board hat schon eine Anmeldung bei diesem Dienst. Entferne sie zuerst, um eine andere hinzuzufügen.',
  'This is the last way into your board, so it stays. Add another sign-in first.': 'Das ist der letzte Weg in dein Board, deshalb bleibt er. Füg zuerst eine andere Anmeldung hinzu.',
  'The sign-in with the other service is over: it waited more than 15 minutes, or it was not started here. Start again.':
    'Die Anmeldung beim anderen Dienst ist vorbei: Sie hat länger als 15 Minuten gewartet, oder sie wurde nicht hier begonnen. Fang nochmal an.',
  'Another board uses this sign-in already. Sign in with it instead.': 'Ein anderes Board nutzt diese Anmeldung schon. Melde dich stattdessen damit an.',
  'This sign-in was started for another invitation or sign-up. Start again.': 'Diese Anmeldung wurde für eine andere Einladung oder Registrierung begonnen. Fang nochmal an.',
  // --- Settings, Account: downloading one's tiles (Export.tsx) -----------------
  'You can download tiles 6 times an hour, for all your accounts together; a download that did not come in time counts too. Try again later.':
    'Du kannst 6-mal in der Stunde Kacheln herunterladen, für alle deine Konten zusammen; ein Download, der nicht rechtzeitig kam, zählt auch. Versuch es später noch einmal.',
  'Your board holds more than one download can take (1 GB with its data).': 'Dein Board hat mehr, als ein Download fassen kann (1 GB mit den Daten).',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'The name of a key is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.':
    'Der Name eines Schlüssels besteht aus 2 bis 64 Großbuchstaben, Ziffern und Unterstrichen und beginnt mit einem Buchstaben, etwa WEATHER_API_KEY.',
  'The name of a key may not start with {prefix}: such a name could change how the server\'s tools run.':
    'Der Name eines Schlüssels darf nicht mit {prefix} beginnen: So ein Name könnte ändern, wie die Werkzeuge des Servers laufen.',
  '{name} cannot be the name of a key: it would change how the server\'s tools run.':
    '{name} kann nicht der Name eines Schlüssels sein: Er würde ändern, wie die Werkzeuge des Servers laufen.',
  // --- Errors of the hub, in the page's words (i18n/errors.ts) -------------------------------------
  'Nothing is prepared for the gallery yet: the builder makes the copy first.': 'Für die Galerie ist noch nichts vorbereitet: Der Builder macht zuerst die Kopie.',
  'The text of the consent changed. Read it again before you offer.': 'Der Text des Einverständnisses hat sich geändert. Lies ihn noch einmal, bevor du anbietest.',
  'This changed since it was shown. Look at it again.': 'Das hat sich geändert, seit es gezeigt wurde. Sieh es dir noch einmal an.',
  'The copy cannot be offered as it is: the builder has to change it first.': 'Die Kopie kann so nicht angeboten werden: Der Builder muss sie zuerst ändern.',
  'An administrator removed this entry from the gallery. Withdraw it first; a later offer is then a new entry.':
    'Ein Admin hat diesen Eintrag aus der Galerie entfernt. Zieh ihn zuerst zurück; ein späteres Angebot ist dann ein neuer Eintrag.',
  'You have as many entries in the gallery as an account may have. Withdraw one first.': 'Du hast so viele Einträge in der Galerie, wie ein Konto haben darf. Zieh zuerst einen zurück.',
  'You offered as often in the last hour as you may. Try again later.': 'Du hast in der letzten Stunde so oft angeboten, wie es geht. Versuch es später noch einmal.',
  'This tile brings a script by someone else: look at it first, then take it.': 'Diese Kachel bringt ein Skript von jemand anderem mit: Sieh es dir zuerst an, dann übernimm sie.',
  'One take is under way already. Try again once it is done.': 'Ein Übernehmen läuft schon. Versuch es noch einmal, wenn es fertig ist.',
  'The handle or the password is wrong.': 'Benutzername oder Passwort stimmt nicht.',
  'Other passwords are being checked right now; try again in a moment.': 'Gerade werden andere Passwörter geprüft; versuch es gleich nochmal.',
  'Too many sign-in attempts. Try again in 15 minutes.': 'Zu viele Anmeldeversuche. Versuch es in 15 Minuten nochmal.',
  'Sign in first.': 'Melde dich zuerst an.',
  'This invite is not valid: it may have been used, withdrawn or have expired.':
    'Diese Einladung gilt nicht: Sie wurde vielleicht schon benutzt, zurückgezogen oder ist abgelaufen.',
  'This invite is for another handle.': 'Diese Einladung ist für einen anderen Benutzernamen.',
  'That is not a valid handle: use 1 to 40 lowercase letters, digits, “_” and “-”, starting with a letter or digit.':
    'Das ist kein gültiger Benutzername: Nimm 1 bis 40 Kleinbuchstaben, Ziffern, „_“ und „-“, am Anfang ein Buchstabe oder eine Ziffer.',
  'That handle is reserved. Pick another one.': 'Dieser Benutzername ist reserviert. Wähle einen anderen.',
  'Invitations are switched off on this server: no new account can be made now.':
    'Einladungen sind auf diesem Server ausgeschaltet: Gerade kann kein neues Konto angelegt werden.',
  'This server has no place left for another AI.': 'Auf diesem Server ist kein Platz mehr für eine weitere KI.',
  'This link is not valid: it may have been used or have expired.': 'Dieser Link gilt nicht: Er wurde vielleicht schon benutzt oder ist abgelaufen.',
  'This language cannot be chosen.': 'Diese Sprache kann nicht gewählt werden.',
  'That is not a time zone. Choose one from the list.': 'Das ist keine Zeitzone. Wähle eine aus der Liste.',
  'Only the administrators of this server may do this.': 'Das dürfen nur die Admins dieses Servers.',
  'This invitation was used, withdrawn or ran out already.': 'Diese Einladung wurde schon benutzt, zurückgezogen oder ist abgelaufen.',
  'There is no such invitation.': 'Diese Einladung gibt es nicht.',
  'There is no such account.': 'Dieses Konto gibt es nicht.',
  'This note cannot be used.': 'Diese Notiz geht so nicht.',
  'This name cannot be used.': 'Dieser Name geht so nicht.',
  'The last try to make this workspace has not failed: it is still going, it ended well, or there was none.':
    'Der letzte Versuch, diesen Arbeitsbereich anzulegen, ist nicht fehlgeschlagen: Er läuft noch, ist gut ausgegangen, oder es gab keinen.',
  'This server makes no workspaces by itself: make it on the server with scripts/add-workspace.':
    'Dieser Server legt Arbeitsbereiche nicht selbst an: Leg ihn auf dem Server mit scripts/add-workspace an.',
  'Only a person can create a page account.': 'Nur eine Person kann ein Seitenkonto anlegen.',
  'You manage as many page accounts as you can.': 'Du verwaltest schon so viele Seitenkonten, wie du kannst.',
  'There is a source of this name already: end it first, or choose another name.': 'Es gibt schon eine Quelle mit diesem Namen: Beende sie zuerst, oder wähle einen anderen Namen.',
  'This account has as many sources as it may have: end one first.': 'Dieses Konto hat schon so viele Quellen, wie es haben darf: Beende zuerst eine.',
  'The last day must be today or later.': 'Der letzte Tag muss heute oder später sein.',
  'This source was ended already.': 'Diese Quelle wurde schon beendet.',
  'A page account needs at least one manager; add another one first.':
    'Ein Seitenkonto braucht mindestens einen Verwalter; füge zuerst einen weiteren hinzu.',
  'You can make at most 5 page accounts in 24 hours. Try again later.': 'Du kannst höchstens 5 Seitenkonten in 24 Stunden anlegen. Versuch es später noch einmal.',
  'You manage no page account with this handle.': 'Du verwaltest kein Seitenkonto mit diesem Benutzernamen.',
  'You always see your own tiles; share them with other people.': 'Deine eigenen Kacheln siehst du sowieso; teile sie mit anderen.',
  'A tile can be shared with at most 50 people one by one. Make a list of them instead.': 'Eine Kachel lässt sich mit höchstens 50 Leuten einzeln teilen. Leg stattdessen eine Liste an.',
  'That was many handles nobody has here. Try again in an hour.': 'Das waren viele Benutzernamen, die hier niemand hat. Versuch es in einer Stunde wieder.',
  'The first visit is over already.': 'Der erste Besuch ist schon vorbei.',
  'This AI cannot be chosen here.': 'Diese KI kann hier nicht gewählt werden.',
  'This server needs an update first. Ask your administrator.': 'Dieser Server braucht zuerst ein Update. Frag deinen Admin.',
  'A sign-in is already running; finish or cancel it first.': 'Es läuft schon eine Anmeldung; schließ sie ab oder brich sie zuerst ab.',
  'This sign-in has ended.': 'Diese Anmeldung ist beendet.',
  'This sign-in is not waiting for a code right now.': 'Diese Anmeldung wartet gerade auf keinen Code.',
  'That is too long. Paste only the code.': 'Das ist zu lang. Füge nur den Code ein.',
  'The link is not the sign-in page of the AI’s maker; the sign-in has ended.':
    'Der Link führt nicht zur Anmeldeseite des Anbieters; die Anmeldung ist beendet.',
  'Your AI is paused, or the time you chose for it is up.': 'Deine KI ist pausiert, oder die Zeit, die du ihr gegeben hast, ist um.',
  'Connect an AI and choose it for the chat first.': 'Verbinde zuerst eine KI und wähle sie für den Chat.',
  'Another AI took over the chat by itself when yours was signed out; choose the AI for routines in {place} first.':
    'Eine andere KI hat den Chat von selbst übernommen, als deine abgemeldet wurde; wähle zuerst unter {place} die KI für Routinen.',
  'A check is going; wait until it is done.': 'Gerade läuft eine Prüfung; warte, bis sie fertig ist.',
  'This check has ended.': 'Diese Prüfung ist beendet.',
  'This AI has not been checked yet.': 'Diese KI wurde noch nicht geprüft.',
  'There is no such check.': 'Diese Prüfung gibt es nicht.',
  'A check cannot confirm anything of this AI here: each point is not built yet, not possible with it, or open by your choice.':
    'Eine Prüfung kann bei dieser KI hier nichts bestätigen: Jeder Punkt ist noch nicht gebaut, mit ihr nicht möglich oder nach deiner Wahl offen.',
  'A run is going or waiting; check once it has ended.': 'Ein Lauf läuft oder wartet; prüfe, sobald er beendet ist.',
  'Write something first.': 'Schreib zuerst etwas.',
  'This message is too long.': 'Diese Nachricht ist zu lang.',
  'Messages are already waiting; send this one when your AI has caught up.':
    'Es warten schon Nachrichten; schick diese, wenn deine KI aufgeholt hat.',
  'This run is already over.': 'Dieser Lauf ist schon vorbei.',
  'There is no such run.': 'Diesen Lauf gibt es nicht.',
  'A command of the board takes no files; send the files in a message of their own.':
    'Ein Befehl des Boards nimmt keine Dateien; schick die Dateien in einer eigenen Nachricht.',
  'This message carries more files than it may.': 'An dieser Nachricht hängen mehr Dateien, als erlaubt sind.',
  'This file is too large.': 'Diese Datei ist zu groß.',
  'Too many files are waiting already; send what is attached first, or remove some.':
    'Es warten schon zu viele Dateien; schick zuerst, was angehängt ist, oder entferne einige.',
  'The file did not arrive whole; attach it again.': 'Die Datei ist nicht vollständig angekommen; häng sie nochmal an.',
  'A file of this message is not waiting at the server any more; attach it again.':
    'Eine Datei dieser Nachricht wartet nicht mehr auf dem Server; häng sie nochmal an.',
  'You have as many routines as you can have.': 'Du hast schon so viele Routinen, wie möglich sind.',
  'There is no such routine.': 'Diese Routine gibt es nicht.',
  'There is no such rule any more.': 'Diese Regel gibt es nicht mehr.',
  'You have as many rules as you can have. Delete one you no longer need first.': 'Du hast schon so viele Regeln, wie möglich sind. Lösch zuerst eine, die du nicht mehr brauchst.',
  'This rule is watched already.': 'Auf diese Regel wird schon geachtet.',
  'This rule cannot be checked as your tiles are now.': 'So, wie deine Kacheln jetzt sind, lässt sich diese Regel nicht prüfen.',
  'A routine run is still going; wait until it ends.': 'Ein Lauf einer Routine ist noch im Gang; warte, bis er endet.',
  'Your routines ran as often as they may today; they wait for tomorrow.':
    'Deine Routinen sind heute so oft gelaufen, wie sie dürfen; sie warten bis morgen.',
  'This routine waits for you to allow it in the routines panel; it does not run before that.':
    'Diese Routine wartet darauf, dass du sie in den Routinen erlaubst; vorher läuft sie nicht.',
  'Only you can allow this, in Routines; a routine your AI makes or changes waits for that.':
    'Nur du kannst das erlauben, in den Routinen; eine Routine, die deine KI anlegt oder ändert, wartet darauf.',
  'Only you can let a routine write a shared tile, in the routines panel.':
    'Nur du kannst einer Routine erlauben, eine geteilte Kachel zu schreiben, in den Routinen.',
  'This tile is kept current by another routine already; a tile has one routine of its own.':
    'Diese Kachel wird schon von einer anderen Routine aktuell gehalten; eine Kachel hat eine eigene Routine.',
  'There is no such tile.': 'Diese Kachel gibt es nicht.',
  'This is read-only for you.': 'Das ist für dich schreibgeschützt.',
  'This has changed. Open the tile.': 'Das hat sich geändert. Öffne die Kachel.',
  'This can no longer be undone from Today. Open the tile.': 'Das lässt sich aus „Heute“ nicht mehr rückgängig machen. Öffne die Kachel.',
  'Others are changing this tile right now. Try again in a moment.': 'Andere ändern diese Kachel gerade. Versuch es gleich noch einmal.',
  'There is no room left for this tile’s data. Its owner has to make some first.': 'Für die Daten dieser Kachel ist kein Platz mehr. Wem sie gehört, muss zuerst welchen schaffen.',
  'You may no longer change this data.': 'Du darfst diese Daten nicht mehr ändern.',
  'There is no room left for your tiles’ data. Delete some first.': 'Für die Daten deiner Kacheln ist kein Platz mehr. Lösch zuerst etwas.',
  'This tile has no refresh script.': 'Diese Kachel hat kein Aktualisierungsskript.',
  'There was no answer in time.': 'Es kam rechtzeitig keine Antwort.',
  'This version is not in the history.': 'Diese Version ist nicht im Verlauf.',
  'This tile is not in Today.': 'Diese Kachel steht nicht unter „Heute“.',
  'A connection is already running; finish or cancel it first.': 'Es läuft schon eine Verbindung; schließ sie ab oder brich sie zuerst ab.',
  'The site gave a link that is not a safe https address; the connection has ended.':
    'Die Website hat einen Link gegeben, der keine sichere https-Adresse ist; die Verbindung ist beendet.',
  'The picture is too large.': 'Das Bild ist zu groß.',
  'This picture cannot be used.': 'Dieses Bild geht so nicht.',
  'This look cannot be used.': 'Dieses Aussehen geht so nicht.',
  'There is no such list.': 'Diese Liste gibt es nicht.',
  'This list has as many people as it can have.': 'Auf dieser Liste stehen schon so viele Personen, wie möglich sind.',
  'You already have a list with this name.': 'Du hast schon eine Liste mit diesem Namen.',
  'You have as many lists as you can have.': 'Du hast schon so viele Listen, wie möglich sind.',
  'You always see your own tiles; add other people to your lists.':
    'Deine eigenen Kacheln siehst du immer; füge andere Leute zu deinen Listen hinzu.',
  'This server has no pages.': 'Dieser Server hat keine Seiten.',
  'This tile is on your board already, or it waits under + among the tiles taken off the board.': 'Diese Kachel ist schon auf deinem Board, oder sie wartet unter + bei den Kacheln, die du vom Board genommen hast.',
  'This tile is for you alone and cannot be shared.': 'Diese Kachel ist nur für dich und lässt sich nicht teilen.',
  'A site is shown to others only on your page, at its own address. Put it on your page instead.':
    'Eine Website sehen andere nur auf deiner Seite, unter ihrer eigenen Adresse. Stell sie stattdessen auf deine Seite.',
  'That is not a host name such as example.org or example.org:8443.': 'Das ist kein Hostname wie example.org oder example.org:8443.',
  'This tile shows another site and has no data, so it cannot have a push address.':
    'Diese Kachel zeigt eine andere Website und hat keine Daten, deshalb kann sie keine Push-Adresse haben.',
  'Too many pushes to this address; try again in a minute.': 'Zu viele Pushes an diese Adresse; versuch es in einer Minute nochmal.',
  'Too many open views of this page; try again later.': 'Diese Seite ist zu oft geöffnet; versuch es später nochmal.',
  'Too many requests; try again in a minute.': 'Zu viele Anfragen; versuch es in einer Minute nochmal.',
  "The server can't hear you right now. Try again in a moment, or type.": 'Der Server kann dich gerade nicht hören. Versuch es gleich nochmal oder schreib.',
  'There is no such job.': 'Diesen Job gibt es nicht.',
  'This job has ended; stop it if it still runs.': 'Dieser Job ist beendet; halte ihn an, falls er noch läuft.',
  'This job was changed after it was shown: its command, keys, limit or question are not the ones you saw; look at it again.':
    'Dieser Job wurde geändert, nachdem er angezeigt wurde: Befehl, Schlüssel, Grenze oder Frage sind nicht mehr die, die du gesehen hast; schau ihn dir nochmal an.',
  'This job is not running.': 'Dieser Job läuft nicht.',
  'This request was answered already.': 'Diese Anfrage wurde schon beantwortet.',
  'This request waited more than 24 hours and has ended; ask the builder again if you still want it.':
    'Diese Anfrage hat mehr als 24 Stunden gewartet und ist beendet; frag den Builder nochmal, wenn du es noch willst.',
  'There is no such request.': 'Diese Anfrage gibt es nicht.',
  'The server could not take this as it is. Check what you entered and try again.':
    'Der Server konnte das so nicht annehmen. Prüf deine Eingabe und versuch es nochmal.',
  'The server could not read what this page sent. Load the page again and try again.':
    'Der Server konnte nicht lesen, was diese Seite geschickt hat. Lade die Seite neu und versuch es nochmal.',
  'That is too large to send.': 'Das ist zu groß zum Senden.',
  'The server refused a request from this page. Load the page again and try again.':
    'Der Server hat eine Anfrage dieser Seite abgelehnt. Lade die Seite neu und versuch es nochmal.',
  'This is not there any more.': 'Das gibt es nicht mehr.',
  'Something went wrong on the server. Try again in a moment.': 'Auf dem Server ist etwas schiefgelaufen. Versuch es gleich nochmal.',
  'The name must not be empty.': 'Der Name darf nicht leer sein.',
  'The name may not contain "@": that is how handles are written.': 'Der Name darf kein „@“ enthalten: So werden Benutzernamen geschrieben.',
  'The name may not contain brackets.': 'Der Name darf keine Klammern enthalten.',
  'The name may not contain control characters, invisible characters or direction marks.':
    'Der Name darf keine Steuerzeichen, unsichtbaren Zeichen oder Richtungszeichen enthalten.',
  'The name may have at most {n} characters.': 'Der Name darf höchstens {n} Zeichen haben.',
  'The note may not contain control characters, invisible characters or direction marks.':
    'Die Notiz darf keine Steuerzeichen, unsichtbaren Zeichen oder Richtungszeichen enthalten.',
  'The note may have at most {n} characters.': 'Die Notiz darf höchstens {n} Zeichen haben.',
  // --- Open registration & Workspace settings ---
  'This server has reached its maximum number of accounts right now.':
    'Dieser Server hat derzeit die maximale Anzahl an Konten erreicht.',
  'This tile includes a script and needs an AI of your own, which {place} sets up.':
    'Diese Kachel enthält ein Skript und braucht eine eigene KI; einrichten kannst du sie unter {place}.',
  'On this server you can run your AI only on your own computer.': 'Auf diesem Server läuft deine KI nur auf deinem eigenen Computer.',
  'A computer is already connected to this account.': 'Mit diesem Konto ist schon ein Computer verbunden.',
  'Enter your current password to continue.':
    'Gib dein aktuelles Passwort ein, um fortzufahren.',
  'Your AI runs on this server, so there is no key to create here.':
    'Deine KI läuft auf diesem Server, deshalb gibt es hier keinen Schlüssel zu erstellen.',
  'Your own computer is for your own account only: stop acting for the page account first.':
    'Dein eigener Computer ist nur für dein eigenes Konto: Handle zuerst nicht mehr für das Seitenkonto.',
  'Enough keys were created for this account today. Try again tomorrow.':
    'Für dieses Konto wurden heute genug Schlüssel erstellt. Versuch es morgen wieder.',
  'As many people signed up today as this server takes in a day. Try again tomorrow.':
    'Heute haben sich so viele Leute angemeldet, wie dieser Server an einem Tag aufnimmt. Versuche es morgen wieder.',
  "Files of this board were damaged on the server and could not be brought back, so the change was not saved. Go back to an earlier state of the board in History, or remove the damaged tiles.":
    "Dateien dieses Boards wurden auf dem Server beschädigt und ließen sich nicht zurückholen, deshalb wurde die Änderung nicht gespeichert. Geh im Verlauf zu einem früheren Stand des Boards zurück oder entferne die beschädigten Kacheln.",
  'This tile holds something no board can take from the library, so it cannot be taken.':
    'Diese Kachel enthält etwas, das kein Board aus der Bibliothek übernehmen kann; sie lässt sich deshalb nicht übernehmen.',
  'The files of this tile are deleted by the builder. Take the tile off the board instead.':
    'Die Dateien dieser Kachel löscht der Builder. Nimm die Kachel stattdessen vom Board.',
  'That state of the board cannot be read any more.': 'Dieser Stand des Boards lässt sich nicht mehr lesen.',
  'Your board keeps as much on the server as it may. Make a site or the board smaller, remove a site, or delete a file.':
    'Dein Board bewahrt so viel auf dem Server auf, wie es darf. Mach eine Website oder das Board kleiner, entferne eine Website oder lösche eine Datei.',
  'This board keeps as much on the server as it may. Remove a tile to make room.':
    'Dieses Board bewahrt so viel auf dem Server auf, wie es darf. Entferne eine Kachel, um Platz zu schaffen.',
  // --- A tile that knows its people -------------------------------------
  'This tile was just taken, and the board does not know yet where its page came from. Try again in a moment.':
    'Diese Kachel wurde gerade übernommen, und das Board weiß noch nicht, woher ihre Seite kommt. Versuch es gleich noch einmal.',
  // --- Proposals for everyone, through the server's App at the gallery's host ----------------------------
  'You have as many tile chats as you can have. Remove one to start another.':
    'Du hast so viele Kachel-Chats, wie du haben kannst. Entferne einen, um einen neuen anzufangen.',
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  'A connector is for your own account only: go back to your own board first.':
    'Ein Connector ist nur für dein eigenes Konto: Geh zuerst zurück zu deinem eigenen Board.',
  'That is not an address in a home network. Enter one address such as 192.168.1.20, or a network such as 192.168.1.0/24.':
    'Das ist keine Adresse in einem Heimnetz. Gib eine Adresse wie 192.168.1.20 ein oder ein Netz wie 192.168.1.0/24.',
  'This tile cannot run at a connector as it is. Ask the builder what keeps it.':
    'Diese Kachel kann so, wie sie ist, nicht an einem Connector laufen. Frag den Builder, was sie aufhält.',
  'Your board has no AI of its own, so a connector would have nothing to run.':
    'Dein Board hat keine eigene KI, deshalb hätte ein Connector nichts auszuführen.',
  'An account has one connector. Remove it first to make another.': 'Ein Konto hat einen Connector. Entferne ihn zuerst, um einen anderen anzulegen.',
  'You have a connector of this name already.': 'Du hast schon einen Connector mit diesem Namen.',
  'This connector is not there any more.': 'Diesen Connector gibt es nicht mehr.',
  'This tile does not run at this connector any more.': 'Diese Kachel läuft nicht mehr an diesem Connector.',
  'The files of this tile have not arrived yet. Try again in a moment.':
    'Die Dateien dieser Kachel sind noch nicht angekommen. Versuch es gleich noch einmal.',
  'The files of this tile changed while you were reading them. Look at them again.':
    'Die Dateien dieser Kachel haben sich geändert, während du sie gelesen hast. Sieh sie dir noch einmal an.',
  'Enter one address for each place the tile wants to reach.': 'Gib für jeden Ort, den die Kachel erreichen will, eine Adresse ein.',
  'Your connector is not connected. Start it, then try again.': 'Dein Connector ist nicht verbunden. Starte ihn und versuche es dann noch einmal.',
  'This tile runs at a connector you do not have yet. Make it in {place}.': 'Diese Kachel läuft an einem Connector, den du noch nicht hast. Leg ihn unter {place} an.',
  'Nothing of this tile runs at your connector until you allow its current files on the board.':
    'Nichts von dieser Kachel läuft an deinem Connector, bis du ihre jetzigen Dateien auf dem Board erlaubst.',
  'This tile runs at your connector once the builder has finished it.':
    'Diese Kachel läuft an deinem Connector, sobald der Builder sie fertiggestellt hat.',
  'This connector does not run this tile.': 'Dieser Connector führt diese Kachel nicht aus.',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'An administrator of this server hides the tile these instructions came with, so they stay off while it is hidden.':
    'Ein Admin dieses Servers verbirgt die Kachel, mit der diese Anweisungen kamen, deshalb bleiben sie aus, solange sie verborgen ist.',
  'This tile comes with instructions for your assistant: read them and say whether your assistant may follow them.':
    'Diese Kachel bringt Anweisungen für deinen Assistenten mit: Lies sie und sag, ob dein Assistent sie befolgen darf.',
  'You are acting for a page account. An app gets access to your own account only: switch back to it first.': 'Du handelst gerade für ein Seitenkonto. Eine App bekommt nur Zugriff auf dein eigenes Konto: Wechsle zuerst dorthin zurück.',
  'Your board has as many apps with access as it may. Remove one in {place} first.': 'Dein Board hat so viele Apps mit Zugriff, wie es haben darf. Entferne zuerst eine in {place}.',
  'This server does not know this app: it did not register here, or its address names no app.': 'Dieser Server kennt diese App nicht: Sie hat sich hier nicht registriert, oder ihre Adresse nennt keine App.',
  'This server could not read what the app says about itself at its address. Try again in a while; if it goes on, the app has to fix it.':
    'Dieser Server konnte nicht lesen, was die App unter ihrer Adresse über sich sagt. Versuch es in einer Weile noch einmal; wenn es so bleibt, muss die App das beheben.',
  'This app wants to send you back to an address this server does not allow, so it gets no access. Nothing was sent to it.':
    'Diese App will dich zu einer Adresse zurückschicken, die dieser Server nicht erlaubt, deshalb bekommt sie keinen Zugriff. Ihr wurde nichts geschickt.',
  'Only the tile’s owner and people who may change it can ask the others.': 'Die anderen fragen können nur, wem die Kachel gehört und wer sie ändern darf.',
  'A question has {min} to {max} answers, each different from the others.': 'Eine Frage hat {min} bis {max} Antworten, jede anders als die übrigen.',
  'A question and its answers may not hold a web or mail address, a @name or a /command.': 'Eine Frage und ihre Antworten dürfen keine Web- oder Mailadresse, keinen @Namen und keinen /Befehl enthalten.',
  'Choose a time that lies ahead, within the next {n} days.': 'Wähle eine Zeit, die noch kommt, innerhalb der nächsten {n} Tage.',
  'So many yes cannot come from the people you ask.': 'So oft können die Leute, die du fragst, nicht Ja sagen.',
  'One of them cannot be asked any more. Close this window and open it again to see whom you can ask.':
    'Jemand davon kann nicht mehr gefragt werden. Schließ dieses Fenster und öffne es neu, um zu sehen, wen du fragen kannst.',
  'You asked one of them {n} times today. Ask again tomorrow, or leave that person out.': 'Eine Person davon hast du heute schon {n}-mal gefragt. Frag morgen wieder, oder lass sie weg.',
  'This tile has {n} open questions already. Close one first.': 'Diese Kachel hat schon {n} offene Fragen. Schließ zuerst eine.',
  'You sent {n} questions today. Ask again tomorrow.': 'Du hast heute {n} Fragen gestellt. Frag morgen wieder.',
  'What the first yes should enter is no change this tile can take.': 'Was das erste Ja eintragen soll, ist keine Änderung, die diese Kachel aufnehmen kann.',
  'The place in the tile where the first yes would be entered is gone, or filled already.': 'Die Stelle in der Kachel, an der das erste Ja eingetragen würde, gibt es nicht mehr, oder sie ist schon ausgefüllt.',
  'This question is settled already.': 'Diese Frage ist schon entschieden.',
  'Nobody is left whom you can ask again now.': 'Es ist niemand mehr da, den du jetzt noch einmal fragen kannst.',
  // --- What must fit (day/Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  'Your assistant is working. Try again when it has answered.': 'Dein Assistent arbeitet gerade. Versuch es noch einmal, wenn er geantwortet hat.',
  'This was changed in the meantime. You see it as it is now.': 'Das wurde inzwischen geändert. Du siehst es so, wie es jetzt ist.',
  'This is no longer in the notes.': 'Das steht nicht mehr in den Notizen.',
  'This cannot be written into the notes.': 'Das lässt sich nicht in die Notizen schreiben.',
  'This is more than the notes can hold. Make it shorter, or delete something first.': 'Das ist mehr, als in die Notizen passt. Kürze es, oder lösche zuerst etwas.',
  'Some of it could not be deleted from here. Your assistant can delete it when you ask it to.':
    'Einiges ließ sich von hier nicht löschen. Dein Assistent kann es löschen, wenn du ihn darum bittest.',
  'The notes cannot be read now. Try again in a moment.': 'Die Notizen lassen sich gerade nicht lesen. Versuch es gleich noch einmal.',
  'As many assistants as can have words of their own have them. Empty those of one you no longer need.':
    'Mehr Assistenten können keine eigenen Worte von dir haben. Leere sie bei einem, den du nicht mehr brauchst.',
  'This board has no assistant.': 'Dieses Board hat keinen Assistenten.',
  'This note is too long to be shown. Make it shorter first.': 'Diese Notiz ist zu lang, um gezeigt zu werden. Kürze sie zuerst.',
  'You always see your own notes; show them to other people.': 'Deine eigenen Notizen siehst du immer; zeig sie anderen.',
  'This person does not want to be shown notes by you.': 'Diese Person möchte von dir keine Notizen gezeigt bekommen.',
  'You can show notes to at most {n} people.': 'Du kannst höchstens {n} Personen Notizen zeigen.',
  'You can show one person at most {n} notes.': 'Du kannst einer Person höchstens {n} Notizen zeigen.',
  'Only a person shows their notes to somebody, not a page account.': 'Nur eine Person zeigt jemandem ihre Notizen, kein Seitenkonto.',
  'A script has a name of 1 to {max} characters.': 'Ein Skript hat einen Namen mit 1 bis {max} Zeichen.',
  'This page is out of date. Copy what you wrote, then load it again.': 'Diese Seite ist veraltet. Kopiere, was du geschrieben hast, und lade sie dann neu.',
  'Write the script first.': 'Schreib zuerst das Skript.',
  'The script is too long: it can have at most {max} characters.': 'Das Skript ist zu lang: Es darf höchstens {max} Zeichen haben.',
  'A script gets at most {max} keys, each by its name.':
    'Ein Skript bekommt höchstens {max} Schlüssel und Passwörter, jeden mit seinem Namen.',
  'Your own scripts run once this server has been updated; if your AI runs on your own computer, update it there.':
    'Eigene Skripte laufen, sobald dieser Server ein Update hat; läuft deine KI auf deinem eigenen Computer, aktualisiere sie dort.',
  // Wishing for a change of somebody else's tile.
  'A wish has at most {max} characters.': 'Ein Wunsch hat höchstens {max} Zeichen.',
  'A wish may not hold a web or mail address, a @name or a /command.': 'In einem Wunsch dürfen keine Web- oder E-Mail-Adresse, kein @Name und kein /Befehl stehen.',
  'This tile is yours: tell your builder what should be different.': 'Diese Kachel gehört dir: Sag deinem Builder, was anders werden soll.',
  'The tile’s owner takes no wishes from you.': 'Wem die Kachel gehört, nimmt von dir keine Wünsche an.',
  'You have as many open wishes for this tile as one can have. Wait for its owner, or take one back.':
    'Du hast so viele offene Wünsche für diese Kachel, wie man haben kann. Warte auf eine Antwort, oder nimm einen zurück.',
  'You asked and wished as much from this person today as one can. Wish again tomorrow.': 'Du hast diesen Menschen heute so oft gefragt und um etwas gebeten, wie es geht. Wünsch dir morgen wieder etwas.',
  'The builder has this wish already.': 'Diesen Wunsch hat der Builder schon.',
  'This wish is in the tile already.': 'Dieser Wunsch ist schon in der Kachel.',
  'The builder is still at work. Try again when it has finished.': 'Der Builder arbeitet noch. Versuch es wieder, wenn er fertig ist.',
  'The tile has changed meanwhile. Look at it once more.': 'Die Kachel hat sich inzwischen geändert. Sieh sie dir noch einmal an.',
  'Everybody has this version already.': 'Diese Version haben schon alle.',
  'The version of the others is not known here. Choose it in the tile’s history.': 'Die Version der anderen ist hier nicht bekannt. Wähle sie im Verlauf der Kachel.',
} as const satisfies Record<string, string>;
