// Die deutschen Sätze, die nur tile/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const tile = {
  // --- What a tile's buttons do outside of it (for whoever builds the tile) ---------------------------
  'A button did nothing. The board does what changes something outside of a tile only right after you pressed, tapped or typed in it. Run such an action in a click, change or submit handler.':
    'Ein Knopf hat nichts getan. Das Board tut nur dann etwas außerhalb einer Kachel, wenn du gerade in ihr gedrückt, getippt oder geschrieben hast. So eine Aktion gehört in einen Handler für click, change oder submit.',

  // --- Tiles between servers (sharing/) -----------------------------------------------------
  '“{title}” from {name} is not here at the moment': '„{title}“ von {name} ist gerade nicht da',
  'It is on another server, which has not sent it. It comes back by itself.': 'Sie ist auf einem anderen Server, der sie nicht geschickt hat. Sie kommt von selbst wieder.',
  // --- A tile (Tile) -------------------------------------------------------------------------------
  'Also send its Today lines to my phone': 'Ihre Zeilen aus „Heute“ auch aufs Handy schicken',
  'Each line this tile says in Today comes to your phone when its time begins: to your Telegram chat and as a notification on your devices, wherever you set them up.': 'Jede Zeile, die diese Kachel in „Heute“ sagt, kommt auf dein Handy, sobald ihre Zeit beginnt: in deinen Telegram-Chat und als Mitteilung auf deine Geräte, wo immer du sie eingerichtet hast.',
  'Phone: today’s limit is reached. Its further lines today stay on the board.': 'Handy: Das Limit für heute ist erreicht. Ihre weiteren Zeilen bleiben heute auf dem Board.',
  '{name}: cannot be shown': '{name}: kann nicht angezeigt werden',
  "This tile can't be shown": 'Diese Kachel kann nicht angezeigt werden',
  'There is no tile called "{name}".': 'Es gibt keine Kachel namens „{name}“.',
  'This server does not show embeds': 'Dieser Server zeigt keine Einbettungen',
  'This tile would show {url}.': 'Diese Kachel würde {url} zeigen.',
  // Sites of an account. "Website" for a site, so that "Seite" stays the person's page.
  'This server does not show sites': 'Dieser Server zeigt keine Websites',
  'This tile would show the site in sites/{name}/.': 'Diese Kachel würde die Website in sites/{name}/ zeigen.',
  'The site is not here yet': 'Die Website ist noch nicht da',
  'This tile shows the site in sites/{name}/. It appears once its files are here.':
    'Diese Kachel zeigt die Website in sites/{name}/. Sie erscheint, sobald ihre Dateien da sind.',
  'This site is not shown here now.': 'Diese Website wird hier gerade nicht gezeigt.',
  'Open {title} as a page': '{title} als eigene Webseite öffnen',
  'Open as a page: {address}': 'Als eigene Webseite öffnen: {address}',
  'Open as a page': 'Als eigene Webseite öffnen',
  '{title} needs a key to load its data.|{title} needs {n} keys to load its data.':
    '{title} braucht einen Schlüssel, um die Daten zu laden.|{title} braucht {n} Schlüssel, um die Daten zu laden.',
  'Trying again…': 'Neuer Versuch…',
  '{title}, shared by {name} (@{handle})': '{title}, geteilt von {name} (@{handle})',
  '{title}, shared by {name} (@{handle}). You can tick and add': '{title}, geteilt von {name} (@{handle}). Du kannst abhaken und ergänzen',
  'View only': 'Nur ansehen',
  'This tile is not shared with you': 'Diese Kachel ist nicht mit dir geteilt',
  'A tile that is not shared with you': 'Eine Kachel, die nicht mit dir geteilt ist',
  '{name} stopped sharing “{title}”': '{name} teilt „{title}“ nicht mehr',
  'It shows nothing any more. If they share it again, it comes back.': 'Sie zeigt nichts mehr. Wird sie wieder geteilt, kommt sie zurück.',
  'Somebody else’s tile stood here. They may have stopped sharing it.': 'Hier stand die Kachel einer anderen Person. Vielleicht teilt sie sie nicht mehr.',
  'Error: {error}': 'Fehler: {error}',
  'Shared with you by {name} (@{handle}). You can change its data.': 'Von {name} (@{handle}) mit dir geteilt. Du kannst seine Daten ändern.',
  'Shared with you by {name} (@{handle}). Read-only.': 'Von {name} (@{handle}) mit dir geteilt. Nur zum Ansehen.',
  'It tried to open another page, so the board stopped it.': 'Es wollte eine andere Seite öffnen, deshalb hat das Board es angehalten.',
  'A change was not saved. The board did not save this change: a tile saves only right after the person looking at it clicked, tapped or typed in it. Save in answer to what they do, in a click, change, input or submit handler.':
    'Eine Änderung wurde nicht gespeichert. Eine Kachel speichert nur direkt, nachdem die Person, die sie ansieht, in ihr geklickt, getippt oder geschrieben hat. Sie sollte also nur als Antwort darauf speichern, in einem Click-, Change-, Input- oder Submit-Handler.',
  // --- What others changed since the person last looked (TileNews) ----------------------------------
  // "Mira hat 3 Dinge hinzugefügt", "Mira und Theo haben 5 Dinge geändert", "Jemand hat etwas entfernt".
  '{who} added {what}': '{who} hat {what} hinzugefügt',
  '{who} added {what}#several': '{who} haben {what} hinzugefügt',
  '{who} removed {what}': '{who} hat {what} entfernt',
  '{who} removed {what}#several': '{who} haben {what} entfernt',
  '{who} ticked off {what}': '{who} hat {what} abgehakt',
  '{who} ticked off {what}#several': '{who} haben {what} abgehakt',
  '{who} unticked {what}': '{who} hat {what} wieder auf offen gesetzt',
  '{who} unticked {what}#several': '{who} haben {what} wieder auf offen gesetzt',
  '{who} changed {what}': '{who} hat {what} geändert',
  '{who} changed {what}#several': '{who} haben {what} geändert',
  'something#news': 'etwas',
  '{n} things#news': '{n} Dinge',
  Someone: 'Jemand',
  'others#news': 'andere',
  'Changed since you last looked': 'Geändert, seit du zuletzt hingesehen hast',
  '{news}. Open {title}': '{news}. {title} öffnen',
  // Auf einem Ordner: "Neu in Einkaufsliste", "Neu in Putzplan, To-do und 2 weiteren".
  'New in {tiles}': 'Neu in {tiles}',
  '{n} more#tiles': '{n} weiteren',
  'Say what others changed': 'Sagen, was andere geändert haben',
  'A line under the title says how many things others changed since you last looked. Only you see it.':
    'Eine Zeile unter dem Titel sagt, wie viele Dinge andere geändert haben, seit du zuletzt hingesehen hast. Nur du siehst sie.',
  // --- Who sees a widget: the badge on its tile (Tile) ---------------------------------------------
  '{items} and {last}': '{items} und {last}',
  // --- A tile's refresh script and routine (Tile) --------------------------------------------------
  'Refreshing…': 'Wird aktualisiert …',
  'Refresh failed': 'Aktualisierung fehlgeschlagen',
  'Updated {when}': 'Aktualisiert {when}',
  'Not refreshed yet': 'Noch nicht aktualisiert',
  'Last run {time}': 'Letzter Lauf: {time}',
  'Last run {time} (failed)': 'Letzter Lauf: {time} (fehlgeschlagen)',
  'Last run {time} ({message})': 'Letzter Lauf: {time} ({message})',
  'Last success {time}': 'Zuletzt erfolgreich: {time}',
  'Next run {when}': 'Nächster Lauf {when}',
  'Every {n} minutes from {from} to {until}': 'Alle {n} Minuten von {from} bis {until}',
  'Every {n} minutes from {from} to {until}: your AI stays awake then':
    'Alle {n} Minuten von {from} bis {until}: so lange bleibt deine KI wach',
  'Done for today: its script found what it waited for at {time}.': 'Für heute erledigt: Das Skript hat um {time} gefunden, worauf es gewartet hat.',
  'Your AI is offline, so the script cannot run now.': 'Deine KI ist offline, deshalb kann das Skript jetzt nicht laufen.',
  'Run the refresh script now': 'Aktualisierungsskript jetzt ausführen',
  'Running…': 'Läuft …',
  'Kept current by {name}': 'Aktuell gehalten von {name}',
  'Kept current by {name}, {when}': 'Aktuell gehalten von {name}, {when}',
  'The routine “{name}” keeps this tile current.': 'Die Routine „{name}“ hält diese Kachel aktuell.',
  'It is off: it runs only when you run it.': 'Sie ist aus: Sie läuft nur, wenn du sie startest.',
  'Your AI is offline, so the routine cannot run now.': 'Deine KI ist offline, deshalb kann die Routine jetzt nicht laufen.',
  'Allow the routine in the routines panel first': 'Erlaube die Routine zuerst bei den Routinen',
  'Run the routine “{name}” now': 'Routine „{name}“ jetzt ausführen',
  'The refresh did not run.': 'Die Aktualisierung ist nicht gelaufen.',
  'The last refresh failed.': 'Die letzte Aktualisierung ist fehlgeschlagen.',
  'The refresh script failed without an error message.': 'Das Aktualisierungsskript ist ohne Fehlermeldung fehlgeschlagen.',
  // --- History (History) ---------------------------------------------------------------------------
  History: 'Verlauf',
  'Restored the version from {time}.': 'Die Version vom {time} ist wiederhergestellt.',
  'Restored version {sha}.': 'Version {sha} ist wiederhergestellt.',
  'Could not restore the version from {time}: {reason}': 'Die Version vom {time} konnte nicht wiederhergestellt werden: {reason}',
  'Could not restore version {sha}: {reason}': 'Version {sha} konnte nicht wiederhergestellt werden: {reason}',
  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'History of “{title}”': 'Verlauf von „{title}“',
  'Every saved version of this tile. Restoring adds a new version with its files as they were; its data stays as it is.':
    'Jede gespeicherte Version dieser Kachel. Wiederherstellen legt eine neue Version mit ihren Dateien von damals an; ihre Daten bleiben, wie sie sind.',
  'No saved versions of this tile yet. They appear once a change to it has been saved.':
    'Noch keine gespeicherten Versionen dieser Kachel. Sie erscheinen, sobald eine Änderung daran gespeichert ist.',
  'Versions of “{title}”': 'Versionen von „{title}“',
  'Restore the version from {time}': 'Die Version vom {time} wiederherstellen',
  'Restore “{title}” to this version? The current version stays in the history.':
    '„{title}“ auf diese Version zurücksetzen? Die aktuelle Version bleibt im Verlauf.',
  'This version expects its data in an older form (version {version}, now {now}). It may not show your current data correctly.':
    'Diese Version erwartet ihre Daten in einer älteren Form (Version {version}, jetzt {now}). Sie zeigt deine aktuellen Daten vielleicht nicht richtig an.',
  'How it is built': 'Aufbau',
  // Was in der Kachel stand (TileContents, contents-words.ts), auch unter einer Antwort (ChatContents).
  'What was in this tile before. Putting something back is a change of its own, which you can undo here too.':
    'Was in dieser Kachel stand. Zurückholen ist selbst eine Änderung, die du hier auch rückgängig machen kannst.',
  'Nothing earlier is kept. Once something in this tile changes, what was there before is here.':
    'Nichts Früheres ist aufgehoben. Sobald sich in dieser Kachel etwas ändert, steht hier, was vorher da war.',
  'Contents of “{title}”': 'Inhalt von „{title}“',
  'What is in it now': 'Was jetzt darin steht',
  'Earlier contents': 'Früherer Inhalt',
  'Now#contents': 'Jetzt',
  'Back to what was there on {time}': 'Zurück zu dem, was am {time} da stand',
  'Put this back': 'Das zurückholen',
  'Put this back: {time}': 'Das zurückholen: {time}',
  'Put it back all the same': 'Trotzdem zurückholen',
  'Put back what was there on {time}.': 'Zurückgeholt ist, was am {time} da stand.',
  'What was there before has another form than the tile reads now. It may not show it correctly.':
    'Was vorher da stand, hat eine andere Form, als die Kachel jetzt liest. Sie zeigt es vielleicht nicht richtig an.',
  'The tile changed just now, so nothing was put back. The list below is up to date again.':
    'Die Kachel hat sich gerade geändert, deshalb wurde nichts zurückgeholt. Die Liste unten ist wieder aktuell.',
  'What was there before is no longer kept.': 'Was vorher da stand, ist nicht mehr aufgehoben.',
  'Show {n} more|Show {n} more': '{n} weitere zeigen|{n} weitere zeigen',
  'Kept for {days} days, at most {n} changes. What is in your database is not part of this.':
    '{days} Tage aufgehoben, höchstens {n} Änderungen. Was in deiner Datenbank steht, gehört nicht dazu.',
  'Delete earlier contents': 'Frühere Inhalte löschen',
  'Delete all earlier contents of “{title}”? What is in the tile now stays. This cannot be undone.':
    'Alle früheren Inhalte von „{title}“ löschen? Was jetzt in der Kachel steht, bleibt. Das lässt sich nicht rückgängig machen.',
  'The earlier contents are deleted.': 'Die früheren Inhalte sind gelöscht.',
  '{n} thing|{n} things': '{n} Eintrag|{n} Einträge',
  '{names} and {n} more|{names} and {n} more': '{names} und {n} weiteres|{names} und {n} weitere',
  'added {things}': '{things} hinzugefügt',
  'removed {things}': '{things} entfernt',
  'ticked off {things}': '{things} abgehakt',
  'unticked {things}': '{things} wieder offen',
  'changed {things}': '{things} geändert',
  'changed something else': 'sonst etwas geändert',
  'changed the contents': 'Inhalt geändert',
  // What the assistant proposes for a tile, before the person says yes.
  'adds {n}': 'fügt {n} hinzu',
  'changes {n}': 'ändert {n}',
  'removes {n}': 'entfernt {n}',
  'ticks off {n}': 'hakt {n} ab',
  'unticks {n}': 'macht {n} wieder offen',
  'changes something else': 'ändert sonst noch etwas',
  'changes its contents': 'ändert ihren Inhalt',
  Changed: 'Geändert',
  'Ticked off': 'Abgehakt',
  Unticked: 'Wieder offen',
  'from “{source}”': 'aus „{source}“',
  'Proposed change: {title}': 'Vorgeschlagene Änderung: {title}',
  'It changes something that cannot be told in a line. Look at it first.': 'Sie ändert etwas, das nicht in eine Zeile passt. Sieh es dir vorher an.',
  'This tile changed since. Read it again?': 'Diese Kachel hat sich seitdem geändert. Noch einmal lesen?',
  'Look#at': 'Ansehen',
  'Read it again': 'Noch einmal lesen',
  'Taken over': 'Übernommen',
  'Not taken over': 'Nicht übernommen',
  'Being read again': 'Wird noch einmal gelesen',
  'A newer one took its place': 'Durch eine neuere ersetzt',
  'No longer kept': 'Nicht mehr aufgehoben',
  '“{title}” with this change': '„{title}“ mit dieser Änderung',
  'This is how the tile would look. Nothing you press in it here is kept.': 'So sähe die Kachel aus. Was du hier in ihr drückst, wird nicht gespeichert.',
  'The tile {name} changed before I took your change over. Read it from the same source again, and propose it for the tile as it is now.':
    'Die Kachel {name} hat sich geändert, bevor ich deine Änderung übernommen habe. Lies noch einmal aus derselben Quelle und schlag die Änderung für die Kachel vor, wie sie jetzt ist.',
  'Add from a file…': 'Aus einer Datei…',
  'Drop it here for “{title}”': 'Hier ablegen für „{title}“',
  // A file that a tile's own reader reads.
  'A file for “{title}”': 'Eine Datei für „{title}“',
  'The tile reads “{file}”…': 'Die Kachel liest „{file}“ …',
  'Nothing changes before you have seen it. You can close this: what it read then waits under the bell.':
    'Nichts ändert sich, bevor du es gesehen hast. Du kannst das hier schließen: Was sie gelesen hat, wartet dann unter der Glocke.',
  'Not known: {things}': 'Nicht bekannt: {things}',
  'The tile holds everything from “{file}” already.': 'In der Kachel steht schon alles aus „{file}“.',
  'The tile does not know what to do with “{file}”. It says: “{said}”': 'Die Kachel kann mit „{file}“ nichts anfangen. Sie sagt: „{said}“',
  '“{file}” was not read. {reason}': '„{file}“ wurde nicht gelesen. {reason}',
  'Nothing in the tile has changed. The assistant can look at the file instead.': 'In der Kachel hat sich nichts geändert. Stattdessen kann sich der Assistent die Datei ansehen.',
  'A tile cannot read files by itself here yet: this server needs an update first. Ask your administrator.':
    'Eine Kachel kann hier noch nicht selbst Dateien lesen: Dieser Server braucht zuerst ein Update. Frag deinen Admin.',
  'The file could not be opened.': 'Die Datei ließ sich nicht öffnen.',
  'The tile took longer than a minute to read it, so it was stopped.': 'Die Kachel hat länger als eine Minute daran gelesen und wurde deshalb angehalten.',
  'What the tile read is more than a tile can hold.': 'Die Kachel hat mehr gelesen, als in eine Kachel passt.',
  'The tile kept changing while it read the file. Try again in a moment.': 'Die Kachel hat sich beim Lesen der Datei immer wieder geändert. Versuch es gleich noch einmal.',
  'Nothing came back. Try again in a moment.': 'Es kam nichts zurück. Versuch es gleich noch einmal.',
  'Something went wrong in the tile while it read the file.': 'Beim Lesen der Datei ist in der Kachel etwas schiefgegangen.',
  'you#changed it': 'du',
  'somebody it is shared with': 'jemand, mit dem sie geteilt ist',
  'your assistant': 'dein Assistent',
  '{name}’s assistant': 'der Assistent von {name}',
  'the assistant of somebody it is shared with': 'der Assistent von jemandem, mit dem sie geteilt ist',
  'an app of yours': 'eine deiner Apps',
  'an app of {name}': 'eine App von {name}',
  'an app of somebody it is shared with': 'eine App von jemandem, mit dem sie geteilt ist',
  'a routine': 'eine Routine',
  'the builder': 'der Builder',
  'its script': 'ihr Skript',
  'its push address': 'ihre Push-Adresse',
  'Changed contents': 'Geänderter Inhalt',
  '{title}: {changes}': '{title}: {changes}',
  '{action}: {title}': '{action}: {title}',
  'Put back': 'Zurückgeholt',
  'Changed again since then. Look in its history.': 'Seitdem wieder geändert. Schau in ihren Verlauf.',
  'Changed again since then, so it can no longer be undone here.': 'Seitdem wieder geändert, deshalb geht es hier nicht mehr rückgängig.',
  // --- Pages of other sites on a tile (Embed) ------------------------------------------------------
  'Waiting for your consent': 'Wartet auf deine Zustimmung',
  'Not shown': 'Nicht angezeigt',
  'This tile shows a page of {host}. It appears once you allow that site.':
    'Diese Kachel zeigt eine Seite von {host}. Sie erscheint, sobald du diese Website erlaubst.',
  'This tile shows a page of {host}. Its owner has not allowed that site.':
    'Diese Kachel zeigt eine Seite von {host}. Die Person, der sie gehört, hat diese Website nicht erlaubt.',
  'Allow {host}…': '{host} erlauben …',
  'Allow {host}': '{host} erlauben',
  'Reload to show it': 'Neu laden, um sie anzuzeigen',
  '{host} was allowed after this page opened.': '{host} wurde erlaubt, nachdem diese Seite geöffnet wurde.',
  'Shows {url}. If this tile stays empty, {host} does not allow being shown inside another page; the board cannot tell.':
    'Zeigt {url}. Bleibt diese Kachel leer, erlaubt {host} nicht, in einer anderen Seite angezeigt zu werden; das Board kann das nicht erkennen.',
  'Show {host} on your board?': '{host} auf deinem Board zeigen?',
  'A tile of yours shows a page of another site.': 'Eine deiner Kacheln zeigt eine Seite einer anderen Website.',
  '{host} sees the address of everyone who sees this tile: you, the people you share it with, and the visitors of your page when it is on your page.':
    '{host} sieht die IP-Adresse aller, die diese Kachel sehen: deine, die der Leute, mit denen du sie teilst, und die der Besucher deiner Seite, wenn sie auf deiner Seite ist.',
  'It runs its own scripts inside the tile and can keep its own cookies there. It cannot reach your board, your data or your other tiles.':
    'Sie führt in der Kachel eigene Skripte aus und kann dort eigene Cookies speichern. An dein Board, deine Daten und deine anderen Kacheln kommt sie nicht heran.',
  'The builder can add embeds, but only you can allow a site. You can take it back in the same way.':
    'Der Builder kann Einbettungen anlegen, aber nur du kannst eine Website erlauben. Auf demselben Weg kannst du es wieder zurücknehmen.',
  // --- A tile's menu and its push address (PushAddress) --------------------------------------------
  'Chat about {title}': 'Chat zu {title}',
  'Change this tile…': 'Diese Kachel ändern…',
  'Tell the builder in the chat what should be different': 'Sag dem Builder im Chat, was anders werden soll',
  'More of {title}': 'Mehr von {title}',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  'Preview of {title}': 'Vorschau von {title}',
  // Trying a preview, and a frame that took the keyboard (Preview, WidgetFrame).
  'Done#trying': 'Fertig',
  'Done trying: {title}': 'Fertig mit Ausprobieren: {title}',
  'It took the keyboard by itself, so the board stopped it.': 'Es hat sich selbst die Tastatur genommen, deshalb hat das Board es angehalten.',
  'Show it again': 'Wieder zeigen',
  'Press to use': 'Zum Benutzen drücken',
  'Press to use: {title}': 'Zum Benutzen drücken: {title}',
  // --- Passkeys: signing in, Settings, the notice (Passkeys.tsx) ---------------
  'My board': 'Mein Board',
  // --- Routines: started by their widget -------------------------------------
  '{name} waits for its turn': '{name} wartet, bis sie an der Reihe ist',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'A newer change replaced this one.': 'Eine neuere Änderung hat diese ersetzt.',
  'Your last changes still wait for the network. This goes on by itself as soon as they are saved.': 'Deine letzten Änderungen warten noch auf das Netz. Sobald sie gespeichert sind, geht es von selbst weiter.',
  'Your changes are waiting for the network. Keep this page open.': 'Deine Änderungen warten auf das Netz. Lass diese Seite offen.',
  'Your last changes in “{title}” were not saved: somebody else changed it meanwhile, and the tile was closed. Look at it again.':
    'Deine letzten Änderungen in „{title}“ wurden nicht gespeichert: Jemand anderes hat sie inzwischen geändert, und die Kachel war geschlossen. Schau sie dir nochmal an.',
  'The tile is no longer shared with you.': 'Die Kachel wird nicht mehr mit dir geteilt.',
  'Your last changes in “{title}” were not saved. {reason}': 'Deine letzten Änderungen in „{title}“ wurden nicht gespeichert. {reason}',
  'Your last changes in a tile were not saved: this browser was signed out before they could be sent.':
    'Deine letzten Änderungen in einer Kachel wurden nicht gespeichert: Dieser Browser wurde abgemeldet, bevor sie gesendet werden konnten.',
  'This tile is read-only here: its owner no longer lets you change it.':
    'Diese Kachel ist hier schreibgeschützt: Ihr Besitzer lässt dich sie nicht mehr ändern.',
  // --- Open registration & Workspace settings ---
  'Close {title}': '{title} schließen',
  '{tile} ({folder})': '{tile} ({folder})',
  'Open {title} in full screen': '{title} im Vollbild öffnen',
  // A tile collapsed to its bar.
  'Collapse {title}': '{title} einklappen',
  'Expand {title}': '{title} ausklappen',
  Collapse: 'Einklappen',
  Expand: 'Ausklappen',
  // After the title of a bar that collapsed by itself: its page says it has nothing to show.
  'Nothing yet': 'Noch nichts',
  'Your AI is offline, so this cannot be changed now': 'Deine KI ist offline, deshalb lässt sich das jetzt nicht ändern',
  // --- A tile that knows its people -------------------------------------
  'You marked 1 thing in “{title}”.|You marked {n} things in “{title}”.': 'Du hast in „{title}“ eine Sache markiert.|Du hast in „{title}“ {n} Sachen markiert.',
  'You cleared 1 of your marks in “{title}”.|You cleared {n} of your marks in “{title}”.':
    'Du hast in „{title}“ eine deiner Markierungen entfernt.|Du hast in „{title}“ {n} deiner Markierungen entfernt.',
  'You cleared everyone’s marks of 1 thing in “{title}”.|You cleared everyone’s marks of {n} things in “{title}”.':
    'Du hast in „{title}“ die Markierungen aller bei einer Sache entfernt.|Du hast in „{title}“ die Markierungen aller bei {n} Sachen entfernt.',
  'See your marks': 'Deine Markierungen ansehen',
  'A mark was not set. The board sets a mark only right after the person looking pressed, tapped or typed in this tile. Set it in answer to what they do, in a click, change or submit handler.':
    'Eine Markierung wurde nicht gesetzt. Das Board setzt eine Markierung nur direkt nachdem die Person, die hinschaut, in dieser Kachel geklickt, getippt oder geschrieben hat. Setze sie als Antwort auf das, was sie tut, in einem click-, change- oder submit-Handler.',
  'This tile does not know its people here.': 'Diese Kachel kennt ihre Menschen hier nicht.',
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  'It runs at your connector “{name}”, which does not run it now': 'Es läuft an deinem Connector „{name}“, der es gerade nicht ausführt',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'Ask the others…': 'Die anderen fragen…',
  'A question was not opened. The board opens one only right after the person looking pressed, tapped or typed in this tile. Ask in answer to what they do, in a click or submit handler.':
    'Eine Frage wurde nicht geöffnet. Das Board öffnet eine nur direkt nachdem die Person, die hinschaut, in dieser Kachel geklickt, getippt oder geschrieben hat. Frag als Antwort auf das, was sie tut, in einem click- oder submit-Handler.',
  'Wish for a change…': 'Änderung wünschen…',
  'Tell its owner what should be different': 'Sag, wem sie gehört, was anders werden soll',
} as const satisfies Record<string, string>;
