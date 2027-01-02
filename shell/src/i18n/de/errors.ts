// Die Fehler des Servers in den Worten der Seite (i18n/errors.ts). Wie wir schreiben, steht in ../de.ts.

export const errors = {
  // --- Addresses and codes: signing in, registering, a forgotten password, the account's address (entry/)
  'Accept the terms of use to create your board.': 'Akzeptiere die Nutzungsbedingungen, um dein Board anzulegen.',
  'The terms of use have just changed. Read them again.': 'Die Nutzungsbedingungen haben sich gerade geändert. Lies sie noch einmal.',
  'Too many people are asking for a code right now. Try again in an hour.':
    'Gerade fordern zu viele Leute einen Code an. Versuch es in einer Stunde noch einmal.',
  'That code isn’t right.': 'Der Code stimmt nicht.',
  'Too many usernames checked. Wait a minute.': 'Zu viele Benutzernamen geprüft. Warte eine Minute.',
  'This invitation asks for your e-mail address first. Load the page again.': 'Diese Einladung fragt zuerst nach deiner E-Mail-Adresse. Lade die Seite neu.',
  'This only works through the board’s address.': 'Das geht nur über die Adresse des Boards.',
  // --- The server's own AI -----------------------------------------------------------------
  'Only an admin can decide who may use this AI.': 'Wer diese KI nutzen darf, kann nur ein Admin entscheiden.',
  'This AI model is no longer available to you. Choose another one.': 'Dieses KI-Modell ist nicht mehr für dich da. Wähle ein anderes.',
  'Your budget for this AI model is used up for this month. Choose another one.':
    'Dein Budget für dieses KI-Modell reicht diesen Monat nicht mehr. Wähle ein anderes.',
  'OpenRouter doesn’t accept this key. Copy it again from openrouter.ai under Keys.':
    'OpenRouter nimmt diesen Schlüssel nicht an. Kopier ihn noch einmal von openrouter.ai unter „Keys“.',
  'A paid model needs a key from OpenRouter.': 'Ein bezahltes Modell braucht einen Schlüssel von OpenRouter.',
  'OpenRouter isn’t answering. Try again in a few minutes.': 'OpenRouter antwortet nicht. Versuch es in ein paar Minuten noch einmal.',
  'OpenRouter no longer has this model.': 'OpenRouter hat dieses Modell nicht mehr.',
  'Another model already has this name.': 'Ein anderes Modell heißt schon so.',
  'This model was set up on the server itself (MODEL_URL). You can only remove it there.':
    'Dieses Modell wurde auf dem Server selbst eingerichtet (MODEL_URL). Entfernen geht nur dort.',
  'The AI can’t be reached right now. Try again in a few minutes.':
    'Die KI ist gerade nicht erreichbar. Versuch es in ein paar Minuten noch einmal.',
  'The computer with the AI is off or asleep. Try again later.':
    'Der Computer mit der KI ist aus oder schläft. Versuch es später noch einmal.',
  'The AI stopped. Try again.': 'Die KI hat abgebrochen. Versuch es noch einmal.',
  'The AI didn’t accept this. It may be too long.': 'Die KI hat das nicht angenommen. Vielleicht ist es zu lang.',
  'The AI isn’t answering properly. The server’s log says why.':
    'Die KI antwortet nicht richtig. Der Grund steht im Protokoll des Servers.',
  'The AI is still answering other questions of yours. Try again after that.':
    'Die KI beantwortet noch andere Fragen von dir. Versuch es danach noch einmal.',
  'This conversation no longer exists.': 'Diese Unterhaltung gibt es nicht mehr.',
  'This conversation is full. Continue in a new one.': 'Diese Unterhaltung ist voll. Mach in einer neuen weiter.',
  'You can’t have more conversations. Delete an old one first.': 'Mehr Unterhaltungen gehen nicht. Lösch zuerst eine alte.',
  'An answer is being written here. Wait, or stop it.': 'Hier wird gerade eine Antwort geschrieben. Warte oder stopp sie.',
  'This server has no AI of its own.': 'Dieser Server hat keine eigene KI.',
  // --- Tiles between servers (sharing/) -----------------------------------------------------
  // Warum es nicht geht (errors.ts)
  'For other servers, enter the full address, such as {example}.': 'Gib für andere Server die volle Adresse an, etwa {example}.',
  'Only tiles with a page of their own can be shared with other servers.':
    'Nur Kacheln mit eigener Seite lassen sich mit anderen Servern teilen.',
  'There’s no Tilee at this address that can share. Check the address.':
    'Unter dieser Adresse antwortet kein Tilee, das teilen kann. Prüf die Adresse.',
  'The other server has a new key. An admin has to check it first.':
    'Der andere Server hat einen neuen Schlüssel. Ein Admin muss ihn zuerst prüfen.',
  'This server runs a modified Tilee. It can’t share with other servers.':
    'Dieser Server nutzt ein verändertes Tilee. Teilen mit anderen Servern geht damit nicht.',
  'The other server runs a modified Tilee. You can’t share with it.':
    'Der andere Server nutzt ein verändertes Tilee. Teilen geht damit nicht.',
  'Sharing with this server is blocked. Only an admin can change that.': 'Das Teilen mit diesem Server ist gesperrt. Ändern kann das nur ein Admin.',
  'This tile is already shared with this person.': 'Mit dieser Person ist die Kachel schon geteilt.',
  'This tile can’t be shared with more people on other servers.':
    'Mit mehr Leuten auf anderen Servern lässt sich diese Kachel nicht teilen.',
  'That took too long. Nothing was shared.': 'Das hat zu lange gedauert. Nichts wurde geteilt.',
  'Something has changed since. Nothing was shared, so take another look.':
    'Inzwischen hat sich etwas geändert. Nichts wurde geteilt, sieh es dir noch einmal an.',
  // --- The share dialog (sharing/) ----------------------------------------------------------
  'This address belongs to another server. Only people from this one work here.':
    'Diese Adresse gehört zu einem anderen Server. Hier gehen nur Leute von diesem.',
  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'This is no longer saved.': 'Das ist nicht mehr gespeichert.',
  'The tile can no longer read such files.': 'Die Kachel kann solche Dateien nicht mehr lesen.',
  'This look no longer exists.': 'Diesen Look gibt es nicht mehr.',
  'You can’t have more looks of your own. Remove one in the settings under “Look” first.':
    'Mehr eigene Looks gehen nicht. Entferne zuerst einen in den Einstellungen unter „Look“.',
  'You changed this look, so it wasn’t replaced.': 'Du hast diesen Look geändert. Er wurde deshalb nicht ersetzt.',
  'The gallery already has exactly this look.': 'Genau diesen Look gibt es in der Galerie schon.',
  // --- Chat: an empty conversation -----------------------------------------------------------------
  'The builder is switched off for your account. Only an admin can switch it on. You’ll find ready-made tiles in the gallery.':
    'Der Builder ist für dein Konto ausgeschaltet. Einschalten kann ihn nur ein Admin. Fertige Kacheln findest du in der Galerie.',
  // --- The tiles' instructions for the assistant (Playbooks) --------------------------
  'This is already being switched.': 'Das wird gerade schon umgeschaltet.',
  // --- Sign-ins through other services: the buttons, a failure, the sign-up, Settings, confirming (SignIns.tsx)
  'This server has no sign-in with other services.': 'Dieser Server hat keine Anmeldung über andere Dienste.',
  'This server has no sign-in with this service.': 'Dieser Server hat keine Anmeldung über diesen Dienst.',
  'To confirm, sign in to your service once more.': 'Melde dich zur Bestätigung noch einmal bei deinem Dienst an.',
  'Enter your password instead.': 'Gib stattdessen dein Passwort ein.',
  'Your account has no sign-in with this service.': 'Dein Konto hat keine Anmeldung bei diesem Dienst.',
  'There’s already a sign-in with this service. Remove it first.': 'Eine Anmeldung bei diesem Dienst gibt es schon. Entferne sie zuerst.',
  'This is your last sign-in. Add another one first.': 'Das ist deine letzte Anmeldung. Füg zuerst eine andere hinzu.',
  'The sign-in with the other service has expired. Start again.': 'Die Anmeldung beim anderen Dienst ist abgelaufen. Fang noch einmal an.',
  'This sign-in belongs to another invitation. Start again.': 'Diese Anmeldung gehört zu einer anderen Einladung. Fang noch einmal an.',
  // --- Settings, Account: downloading one's tiles (Export.tsx) -----------------
  'You can’t download more than 6 times an hour. Try again later.':
    'Mehr als 6 Downloads pro Stunde gehen nicht. Versuch es später noch einmal.',
  'Your board is too large for a download (at most 1 GB).': 'Dein Board ist zu groß für einen Download (höchstens 1 GB).',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'Use 2 to 64 capital letters, digits and underscores, such as WEATHER_API_KEY. Start with a letter.':
    'Nimm 2 bis 64 Großbuchstaben, Ziffern und Unterstriche, etwa WEATHER_API_KEY. Am Anfang steht ein Buchstabe.',
  'The name can’t start with {prefix}.': 'Der Name darf nicht mit {prefix} beginnen.',
  '{name} isn’t allowed as a name.': '{name} ist als Name nicht erlaubt.',
  // --- Errors of the hub, in the page's words (i18n/errors.ts) -------------------------------------
  'Have the builder make the copy first.': 'Lass den Builder zuerst die Kopie machen.',
  'The consent text has changed. Read it again.': 'Der Text des Einverständnisses hat sich geändert. Lies ihn noch einmal.',
  'The builder has to change the copy first.': 'Der Builder muss die Kopie zuerst ändern.',
  'An admin removed this entry. Withdraw it, then you can offer again.':
    'Ein Admin hat diesen Eintrag entfernt. Zieh ihn zurück, dann kannst du neu anbieten.',
  'You can’t have more entries in the gallery. Withdraw one first.': 'Mehr Einträge in der Galerie gehen nicht. Zieh zuerst einen zurück.',
  'Too many offers in one hour. Try again later.': 'Zu viele Angebote in einer Stunde. Versuch es später noch einmal.',
  'This tile contains someone else’s script. Look at it first.': 'Diese Kachel enthält ein fremdes Skript. Sieh es dir zuerst an.',
  'A tile is already being added. Try again after that.': 'Gerade wird schon eine Kachel hinzugefügt. Versuch es danach noch einmal.',
  'The username or the password is wrong.': 'Benutzername oder Passwort stimmt nicht.',
  'Too many sign-in attempts. Try again in 15 minutes.': 'Zu viele Anmeldeversuche. Versuch es in 15 Minuten noch einmal.',
  'Sign in first.': 'Melde dich zuerst an.',
  'This invitation is no longer valid.': 'Diese Einladung gilt nicht mehr.',
  'This invitation is for another username.': 'Diese Einladung ist für einen anderen Benutzernamen.',
  'Use 1 to 40 lowercase letters, digits, “_” and “-”. Start with a letter or a digit.':
    'Nimm 1 bis 40 Kleinbuchstaben, Ziffern, „_“ und „-“. Am Anfang steht ein Buchstabe oder eine Ziffer.',
  'This username is reserved. Choose another one.': 'Dieser Benutzername ist reserviert. Wähle einen anderen.',
  'Invitations are switched off. Nobody can create an account right now.':
    'Einladungen sind ausgeschaltet. Gerade kann niemand ein Konto anlegen.',
  'This server has no room for another AI. Only an admin can make room.':
    'Auf diesem Server ist kein Platz für eine weitere KI. Platz schaffen kann nur ein Admin.',
  'This link is no longer valid.': 'Dieser Link gilt nicht mehr.',
  'This language isn’t available here.': 'Diese Sprache gibt es hier nicht.',
  'Choose a time zone from the list.': 'Wähle eine Zeitzone aus der Liste.',
  'Only admins can do this.': 'Das dürfen nur Admins.',
  'This invitation doesn’t exist.': 'Diese Einladung gibt es nicht.',
  'This account doesn’t exist.': 'Dieses Konto gibt es nicht.',
  'This note isn’t allowed.': 'Diese Notiz ist nicht erlaubt.',
  'This name isn’t allowed.': 'Dieser Name ist nicht erlaubt.',
  'There’s no failed attempt to repeat here.': 'Hier gibt es keinen fehlgeschlagenen Versuch zum Wiederholen.',
  'This server doesn’t create workspaces. Use scripts/add-workspace on the server.':
    'Dieser Server legt keine Arbeitsbereiche an. Nimm auf dem Server scripts/add-workspace.',
  'A page account can’t create another one.': 'Ein Seitenkonto kann kein weiteres anlegen.',
  'You can’t manage more page accounts.': 'Mehr Seitenkonten kannst du nicht verwalten.',
  'There’s already a source with this name.': 'Eine Quelle mit diesem Namen gibt es schon.',
  'You can’t have more sources. End one first.': 'Mehr Quellen gehen nicht. Beende zuerst eine.',
  'The last day can’t be in the past.': 'Der letzte Tag darf nicht vergangen sein.',
  'This source has already ended.': 'Diese Quelle wurde schon beendet.',
  'A page account needs a manager. Add another one first.': 'Ein Seitenkonto braucht einen Verwalter. Füg zuerst einen anderen hinzu.',
  'You can’t create more than 5 page accounts a day.': 'Mehr als 5 Seitenkonten an einem Tag gehen nicht.',
  'You don’t manage a page account with this username.': 'Du verwaltest kein Seitenkonto mit diesem Benutzernamen.',
  'This is your own tile. Share it with others.': 'Das ist deine eigene Kachel. Teile sie mit anderen.',
  'You can share with at most 50 people individually. Use a list instead.':
    'Einzeln teilen geht mit höchstens 50 Leuten. Nimm dafür eine Liste.',
  'Too many wrong usernames. Try again in an hour.': 'Zu viele falsche Benutzernamen. Versuch es in einer Stunde noch einmal.',
  'The first visit is over.': 'Der erste Besuch ist vorbei.',
  'An admin has to update this server first.': 'Ein Admin muss diesen Server zuerst aktualisieren.',
  'A sign-in is already running. Finish or cancel it.': 'Eine Anmeldung läuft schon. Schließ sie ab oder brich sie ab.',
  'This sign-in has ended.': 'Diese Anmeldung ist beendet.',
  'No code is needed right now.': 'Gerade wird kein Code erwartet.',
  'That’s too long. Paste only the code.': 'Das ist zu lang. Füg nur den Code ein.',
  'The link doesn’t lead to the provider. The sign-in was ended.': 'Der Link führt nicht zum Anbieter. Die Anmeldung ist beendet.',
  'Your AI is paused or signed out.': 'Deine KI ist pausiert oder abgemeldet.',
  'Connect an AI for the chat first.': 'Verbinde zuerst eine KI für den Chat.',
  'Choose an AI for routines in {place} first.': 'Wähle zuerst unter {place} eine KI für Routinen.',
  'A check is running. Wait until it’s done.': 'Gerade läuft eine Prüfung. Warte, bis sie fertig ist.',
  'This check is over.': 'Diese Prüfung ist beendet.',
  'This AI hasn’t been checked yet.': 'Diese KI wurde noch nicht geprüft.',
  'This check doesn’t exist.': 'Diese Prüfung gibt es nicht.',
  'There’s nothing to check for this AI here.': 'Bei dieser KI gibt es hier nichts zu prüfen.',
  'Your AI is working right now. Check it after that.': 'Deine KI arbeitet gerade. Prüf sie danach.',
  'Write something first.': 'Schreib zuerst etwas.',
  'This message is too long.': 'Diese Nachricht ist zu lang.',
  'Other messages are still waiting. Send this one later.': 'Andere Nachrichten warten noch. Schick diese später.',
  'This run is over.': 'Dieser Lauf ist schon vorbei.',
  'This run doesn’t exist.': 'Diesen Lauf gibt es nicht.',
  'Commands can’t have files. Send the files separately.': 'Befehle gehen nicht mit Dateien. Schick die Dateien extra.',
  'This message has too many files.': 'Zu viele Dateien an dieser Nachricht.',
  'This file is too large.': 'Diese Datei ist zu groß.',
  'Too many files are waiting already. Remove some.': 'Zu viele Dateien warten schon. Entferne einige.',
  'The file didn’t arrive completely. Attach it again.': 'Die Datei kam nicht vollständig an. Häng sie noch einmal an.',
  'A file is no longer there. Attach it again.': 'Eine Datei ist nicht mehr da. Häng sie noch einmal an.',
  'You can’t have more routines.': 'Mehr Routinen gehen nicht.',
  'This routine doesn’t exist.': 'Diese Routine gibt es nicht.',
  'This rule no longer exists.': 'Diese Regel gibt es nicht mehr.',
  'You can’t have more rules. Delete one first.': 'Mehr Regeln gehen nicht. Lösch zuerst eine.',
  'This rule already exists.': 'Diese Regel gibt es schon.',
  'This rule can’t be checked with your tiles.': 'Mit deinen Kacheln lässt sich diese Regel nicht prüfen.',
  'A routine is still running. Wait until it’s done.': 'Eine Routine läuft noch. Warte, bis sie fertig ist.',
  'All of today’s runs are used up.': 'Für heute sind alle Läufe aufgebraucht.',
  'Only you can allow this routine.': 'Nur du kannst diese Routine erlauben.',
  'Only you can let a routine write to a shared tile.': 'Nur du kannst einer Routine erlauben, in eine geteilte Kachel zu schreiben.',
  'This tile already has a routine.': 'Diese Kachel hat schon eine Routine.',
  'This tile doesn’t exist.': 'Diese Kachel gibt es nicht.',
  'You can only view this.': 'Du kannst das nur ansehen.',
  'This has changed. Open the tile.': 'Das hat sich geändert. Öffne die Kachel.',
  'You can’t undo this here any more. Open the tile.': 'Hier geht das nicht mehr rückgängig. Öffne die Kachel.',
  'Others are changing this tile right now. Try again in a moment.': 'Andere ändern diese Kachel gerade. Versuch es gleich noch einmal.',
  'This tile’s space is full. Its owner has to delete something.':
    'Der Platz für diese Kachel ist voll. Wem sie gehört, muss etwas löschen.',
  'You can’t change this data any more.': 'Du darfst diese Daten nicht mehr ändern.',
  'The space for your tiles is full. Delete something first.': 'Der Platz für deine Kacheln ist voll. Lösch zuerst etwas.',
  'This tile has no refresh script.': 'Diese Kachel hat kein Aktualisierungsskript.',
  'No answer. Try again.': 'Keine Antwort. Versuch es noch einmal.',
  'This version isn’t in the history.': 'Diese Version ist nicht im Verlauf.',
  'This tile isn’t in Today.': 'Diese Kachel steht nicht unter „Heute“.',
  'A connection is already running. Finish or cancel it.': 'Eine Verbindung läuft schon. Schließ sie ab oder brich sie ab.',
  'The site’s link isn’t secure. The connection was ended.': 'Der Link der Website ist nicht sicher. Die Verbindung wurde beendet.',
  'The picture is too large.': 'Das Bild ist zu groß.',
  'This picture doesn’t work.': 'Dieses Bild geht nicht.',
  'This look doesn’t work.': 'Dieser Look geht nicht.',
  'This list doesn’t exist.': 'Diese Liste gibt es nicht.',
  'This list can’t have more people.': 'Mehr Leute gehen nicht auf diese Liste.',
  'You already have a list with this name.': 'Du hast schon eine Liste mit diesem Namen.',
  'You can’t have more lists.': 'Mehr Listen gehen nicht.',
  'This server has no pages.': 'Dieser Server hat keine Seiten.',
  'You already have this tile. It may be waiting under +.': 'Diese Kachel hast du schon. Vielleicht wartet sie unter +.',
  'This tile can’t be shared.': 'Diese Kachel lässt sich nicht teilen.',
  'Enter a host name, such as example.org or example.org:8443.': 'Gib einen Hostnamen ein, etwa example.org oder example.org:8443.',
  'This tile has no data of its own, so it has no push address.': 'Diese Kachel hat keine eigenen Daten und deshalb keine Push-Adresse.',
  'Too many pushes. Try again in a minute.': 'Zu viele Pushes. Versuch es in einer Minute noch einmal.',
  'This page is open too often. Try again later.': 'Diese Seite ist zu oft geöffnet. Versuch es später noch einmal.',
  'Too many requests. Try again in a minute.': 'Zu viele Anfragen. Versuch es in einer Minute noch einmal.',
  'I can’t hear you right now. Try again in a moment, or type.': 'Ich höre dich gerade nicht. Versuch es gleich noch einmal oder schreib.',
  'This job doesn’t exist.': 'Diesen Job gibt es nicht.',
  'This job has already ended.': 'Dieser Job ist schon beendet.',
  'This job has just changed. Look at it again.': 'Dieser Job hat sich gerade geändert. Sieh ihn dir noch einmal an.',
  'This job isn’t running.': 'Dieser Job läuft nicht.',
  'This request was already answered.': 'Diese Anfrage wurde schon beantwortet.',
  'This request expired after 24 hours. Ask the builder again.':
    'Diese Anfrage ist nach 24 Stunden abgelaufen. Frag den Builder noch einmal.',
  'This request doesn’t exist.': 'Diese Anfrage gibt es nicht.',
  'That didn’t work. Check what you entered.': 'Das hat nicht geklappt. Prüf deine Eingabe.',
  'That didn’t work. Reload the page.': 'Das hat nicht geklappt. Lade die Seite neu.',
  'That is too large to send.': 'Das ist zu groß zum Senden.',
  'The server refused this. Reload the page.': 'Der Server hat das abgelehnt. Lade die Seite neu.',
  'This no longer exists.': 'Das gibt es nicht mehr.',
  'Something went wrong on the server. Try again in a moment.': 'Auf dem Server ist etwas schiefgelaufen. Versuch es gleich noch einmal.',
  'The name can’t be empty.': 'Der Name darf nicht leer sein.',
  'The name can’t contain “@”.': 'Der Name darf kein „@“ enthalten.',
  'The name can’t contain brackets.': 'Der Name darf keine Klammern enthalten.',
  'The name contains invisible characters.': 'Der Name enthält unsichtbare Zeichen.',
  'The name can have at most {n} characters.': 'Der Name darf höchstens {n} Zeichen haben.',
  'The note contains invisible characters.': 'Die Notiz enthält unsichtbare Zeichen.',
  'The note can have at most {n} characters.': 'Die Notiz darf höchstens {n} Zeichen haben.',
  // --- Open registration & Workspace settings ---
  'This server has no free accounts right now.': 'Auf diesem Server ist kein Konto mehr frei.',
  'You need an AI of your own for this tile. Set it up in {place}.':
    'Für diese Kachel brauchst du eine eigene KI. Du richtest sie unter {place} ein.',
  'Here your AI only runs on your own computer.': 'Hier läuft deine KI nur auf deinem eigenen Computer.',
  'A computer is already connected to this account.': 'Mit diesem Konto ist schon ein Computer verbunden.',
  'Enter your password to continue.': 'Gib zuerst dein Passwort ein.',
  'Your AI runs on this server. You don’t need a key.': 'Deine KI läuft auf diesem Server. Du brauchst keinen Schlüssel.',
  'Your computer belongs to your own account. Switch to it first.': 'Dein Computer gehört zu deinem eigenen Konto. Wechsle zuerst dorthin.',
  'Enough keys were created today. Try again tomorrow.': 'Heute wurden schon genug Schlüssel erstellt. Versuch es morgen noch einmal.',
  'This server takes no more new accounts today. Try again tomorrow.':
    'Heute nimmt dieser Server keine neuen Konten mehr an. Versuch es morgen noch einmal.',
  'Some files of this board are damaged. Go back to an earlier version in the history, or remove the affected tiles.':
    'Einige Dateien dieses Boards sind beschädigt. Geh im Verlauf zu einem früheren Stand zurück oder entferne die betroffenen Kacheln.',
  'This tile can’t be added.': 'Diese Kachel lässt sich nicht hinzufügen.',
  'Only the builder deletes these files. Take the tile off the board instead.':
    'Diese Dateien löscht nur der Builder. Nimm die Kachel stattdessen vom Board.',
  'This version can no longer be read.': 'Dieser Stand lässt sich nicht mehr lesen.',
  'Your space on the server is full. Delete a site, a tile or a file.':
    'Dein Platz auf dem Server ist voll. Lösch eine Website, eine Kachel oder eine Datei.',
  'This board’s space is full. Remove a tile.': 'Der Platz dieses Boards ist voll. Entferne eine Kachel.',
  // --- A tile that knows its people -------------------------------------
  'This tile was only just added. Try again in a moment.': 'Diese Kachel ist gerade erst dazugekommen. Versuch es gleich noch einmal.',
  // --- Proposals for everyone, through the server's App at the gallery's host ----------------------------
  'You can’t have more tile chats. Remove one first.': 'Mehr Kachel-Chats gehen nicht. Entferne zuerst einen.',
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  'A connector belongs to your own account. Switch back first.': 'Ein Connector gehört zu deinem eigenen Konto. Wechsle zuerst dorthin.',
  'Enter an address in your home network, such as 192.168.1.20 or 192.168.1.0/24.':
    'Gib eine Adresse in deinem Heimnetz ein, etwa 192.168.1.20 oder 192.168.1.0/24.',
  'This tile can’t run at a connector like this. Ask the builder.':
    'Diese Kachel kann so nicht an einem Connector laufen. Frag den Builder.',
  'A connector needs an AI of your own. Your board has none.': 'Ein Connector braucht eine eigene KI. Dein Board hat keine.',
  'You can’t have more than one connector. Remove it first.': 'Mehr als ein Connector geht nicht. Entferne ihn zuerst.',
  'You already have a connector with this name.': 'Du hast schon einen Connector mit diesem Namen.',
  'This connector no longer exists.': 'Diesen Connector gibt es nicht mehr.',
  'This tile no longer runs at this connector.': 'Diese Kachel läuft nicht mehr an diesem Connector.',
  'This tile’s files are still on their way. Try again in a moment.':
    'Die Dateien dieser Kachel sind noch unterwegs. Versuch es gleich noch einmal.',
  'The files have just changed. Look at them again.': 'Die Dateien haben sich gerade geändert. Sieh sie dir noch einmal an.',
  'Enter an address for each place.': 'Gib für jeden Ort eine Adresse ein.',
  'Your connector isn’t connected. Start it first.': 'Dein Connector ist nicht verbunden. Starte ihn zuerst.',
  'This tile needs a connector. Create one in {place}.': 'Diese Kachel braucht einen Connector. Du legst ihn unter {place} an.',
  'Allow this tile’s files first.': 'Erlaube zuerst die Dateien dieser Kachel.',
  'This tile isn’t finished yet.': 'Diese Kachel ist noch nicht fertig.',
  'This connector doesn’t run this tile.': 'Dieser Connector führt diese Kachel nicht aus.',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'An admin has hidden their tile. The instructions stay off.':
    'Ein Admin hat die Kachel dazu verborgen. Die Anweisungen bleiben deshalb aus.',
  'First decide whether your assistant follows this tile’s instructions.':
    'Entscheide zuerst, ob dein Assistent die Anweisungen dieser Kachel befolgt.',
  'Apps only get access to your own account. Switch to it first.':
    'Apps bekommen nur Zugriff auf dein eigenes Konto. Wechsle zuerst dorthin.',
  'You can’t have more apps. Remove one in {place} first.': 'Mehr Apps gehen nicht. Entferne zuerst eine in {place}.',
  'This app is unknown here.': 'Diese App ist hier unbekannt.',
  'The app isn’t answering properly. Try again later.': 'Die App antwortet nicht richtig. Versuch es später noch einmal.',
  'This app uses an address that isn’t allowed, so it gets no access.':
    'Diese App nutzt eine unerlaubte Adresse und bekommt keinen Zugriff.',
  'Only people who can change the tile can ask.': 'Fragen kann nur, wer die Kachel ändern darf.',
  'A question needs {min} to {max} different answers.': 'Eine Frage braucht {min} bis {max} verschiedene Antworten.',
  'Web and e-mail addresses, @names and /commands aren’t allowed here.':
    'Web- und E-Mail-Adressen, @Namen und /Befehle sind hier nicht erlaubt.',
  'Choose a time within the next {n} days.': 'Wähle eine Zeit in den nächsten {n} Tagen.',
  'You aren’t asking that many people.': 'So viele Leute fragst du nicht.',
  'One of them can’t be asked any more. Open this window again.':
    'Jemand davon kann nicht mehr gefragt werden. Öffne dieses Fenster noch einmal.',
  'You’ve asked one of them {n} times today. Leave them out or ask tomorrow.':
    'Eine Person hast du heute schon {n}-mal gefragt. Lass sie weg oder frag morgen.',
  'You can’t have more than {n} open questions. Close one first.': 'Mehr als {n} offene Fragen gehen nicht. Schließ zuerst eine.',
  'You’ve asked {n} questions today. Ask again tomorrow.': 'Du hast heute schon {n} Fragen gestellt. Frag morgen wieder.',
  'The tile can’t take this.': 'Die Kachel kann das nicht aufnehmen.',
  'That place in the tile is gone or already filled.': 'Die Stelle in der Kachel ist weg oder schon ausgefüllt.',
  'This question is already decided.': 'Diese Frage ist schon entschieden.',
  'There’s nobody left to ask again.': 'Niemand ist mehr da, den du noch einmal fragen kannst.',
  // --- What must fit (day/Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  'Your assistant is answering right now. Try again after that.': 'Dein Assistent antwortet gerade. Versuch es danach noch einmal.',
  'This has just changed. You see the new version.': 'Das hat sich gerade geändert. Du siehst den neuen Stand.',
  'This is no longer in the notes.': 'Das steht nicht mehr in den Notizen.',
  'This can’t be noted like this.': 'Das lässt sich so nicht notieren.',
  'That’s too much for the notes. Shorten it or delete something.': 'So viel passt nicht in die Notizen. Kürz es oder lösch etwas.',
  'Some of it couldn’t be deleted here. Ask your assistant to do it.':
    'Einiges ließ sich hier nicht löschen. Bitte deinen Assistenten darum.',
  'The notes can’t be read right now. Try again in a moment.': 'Die Notizen lassen sich gerade nicht lesen. Versuch es gleich noch einmal.',
  'No more assistants can have words of their own. Empty another one’s first.':
    'Mehr Assistenten können keine eigenen Worte haben. Leere sie zuerst bei einem anderen.',
  'This board has no assistant.': 'Dieses Board hat keinen Assistenten.',
  'This note is too long to show. Shorten it first.': 'Diese Notiz ist zu lang zum Zeigen. Kürz sie zuerst.',
  'These are your own notes. Show them to others.': 'Das sind deine eigenen Notizen. Zeig sie anderen.',
  'This person doesn’t want notes from you.': 'Diese Person möchte keine Notizen von dir.',
  'You can’t show notes to more than {n} people.': 'Notizen zeigen geht mit höchstens {n} Personen.',
  'You can’t show one person more than {n} notes.': 'Mehr als {n} Notizen pro Person gehen nicht.',
  'A page account can’t show notes.': 'Ein Seitenkonto kann keine Notizen zeigen.',
  'The name needs 1 to {max} characters.': 'Der Name braucht 1 bis {max} Zeichen.',
  'This page is out of date. Copy your text and reload it.': 'Diese Seite ist veraltet. Kopier deinen Text und lade sie neu.',
  'Write the script first.': 'Schreib zuerst das Skript.',
  'The script is too long. At most {max} characters.': 'Das Skript ist zu lang. Höchstens {max} Zeichen.',
  'At most {max} keys per script.': 'Höchstens {max} Schlüssel pro Skript.',
  'Your own scripts need an update. If your AI runs on your computer, update it there.':
    'Eigene Skripte brauchen ein Update. Läuft deine KI auf deinem Computer, aktualisiere sie dort.',
  // Wishing for a change of somebody else's tile.
  'At most {max} characters.': 'Höchstens {max} Zeichen.',
  'Web and e-mail addresses, @names and /commands aren’t allowed in a request.':
    'Web- und E-Mail-Adressen, @Namen und /Befehle sind in einem Wunsch nicht erlaubt.',
  'This is your own tile. Tell your builder.': 'Das ist deine eigene Kachel. Sag es deinem Builder.',
  'This person doesn’t take requests from you.': 'Diese Person nimmt von dir keine Wünsche an.',
  'You can’t have more open requests for this tile. Withdraw one first.':
    'Mehr offene Wünsche für diese Kachel gehen nicht. Nimm zuerst einen zurück.',
  'That’s enough for this person today. Ask again tomorrow.': 'Für heute reicht es bei dieser Person. Wünsch dir morgen wieder etwas.',
  'The builder already has this request.': 'Diesen Wunsch hat der Builder schon.',
  'This request is already done.': 'Dieser Wunsch ist schon erfüllt.',
  'The builder is still working. Try again after that.': 'Der Builder arbeitet noch. Versuch es danach noch einmal.',
  'Everyone already has this version.': 'Diese Version haben schon alle.',
  'The others’ version is unknown. Choose it in the tile’s history.':
    'Die Version der anderen ist unbekannt. Wähle sie im Verlauf der Kachel.',
} as const satisfies Record<string, string>;
