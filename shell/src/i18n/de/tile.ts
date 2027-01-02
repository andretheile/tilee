// Die deutschen Sätze, die nur tile/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const tile = {
  // --- What a tile's buttons do outside of it (for whoever builds the tile) ---------------------------
  'A button did nothing. The board does what changes something outside of a tile only right after you pressed, tapped or typed in it. Run such an action in a click, change or submit handler.':
    'Ein Knopf hat nichts getan. Das Board tut nur dann etwas außerhalb einer Kachel, wenn du gerade in ihr gedrückt, getippt oder geschrieben hast. So eine Aktion gehört in einen Handler für click, change oder submit.',

  // --- Tiles between servers (sharing/) -----------------------------------------------------
  '“{title}” from {name} is unavailable right now': '„{title}“ von {name} ist gerade nicht da',
  'It’s on another server, which isn’t sending it right now. It will come back by itself.':
    'Sie liegt auf einem anderen Server, der sie gerade nicht schickt. Sie kommt von selbst wieder.',
  // --- A tile (Tile) -------------------------------------------------------------------------------
  'Also send its Today lines to my phone': 'Ihre Zeilen aus „Heute“ auch aufs Handy schicken',
  'What this tile says in Today also goes to your phone at the right time: on Telegram and as a notification, depending on what you’ve set up.':
    'Was diese Kachel in „Heute“ sagt, kommt zu seiner Zeit auch aufs Handy: über Telegram und als Mitteilung, je nachdem, was du eingerichtet hast.',
  'Today’s limit for your phone is reached. Anything else this tile says stays on the board.':
    'Für heute ist das Limit fürs Handy erreicht. Was diese Kachel noch sagt, steht nur auf dem Board.',
  '{name}: can’t be shown': '{name}: kann nicht angezeigt werden',
  'This tile can’t be shown': 'Diese Kachel kann nicht angezeigt werden',
  'There’s no tile called “{name}”.': 'Es gibt keine Kachel namens „{name}“.',
  'This server doesn’t show other websites in tiles': 'Dieser Server zeigt keine Einbettungen',
  'This tile would show {url}.': 'Diese Kachel würde {url} zeigen.',
  // Sites of an account. "Website" for a site, so that "Seite" stays the person's page.
  'This server doesn’t show sites': 'Dieser Server zeigt keine Websites',
  'This tile would show the site in sites/{name}/.': 'Diese Kachel würde die Website in sites/{name}/ zeigen.',
  'The site isn’t here yet': 'Die Website ist noch nicht da',
  'This tile shows the site in sites/{name}/. It will appear when its files are here.':
    'Diese Kachel zeigt die Website in sites/{name}/. Sie erscheint, sobald ihre Dateien da sind.',
  'This site can’t be shown here right now.': 'Diese Website wird hier gerade nicht gezeigt.',
  'Open {title} as a page': '{title} als eigene Webseite öffnen',
  'Open as a page: {address}': 'Als eigene Webseite öffnen: {address}',
  'Open as a page': 'Als eigene Webseite öffnen',
  '{title} needs a key to load its data.|{title} needs {n} keys to load its data.':
    '{title} braucht einen Schlüssel, um die Daten zu laden.|{title} braucht {n} Schlüssel, um die Daten zu laden.',
  'Trying again…': 'Neuer Versuch …',
  '{title}, shared by {name} (@{handle})': '{title}, geteilt von {name} (@{handle})',
  '{title}, shared by {name} (@{handle}). You can tick and add': '{title}, geteilt von {name} (@{handle}). Du kannst abhaken und ergänzen',
  'View only': 'Nur ansehen',
  'This tile isn’t shared with you': 'Diese Kachel ist nicht mit dir geteilt',
  'A tile that isn’t shared with you': 'Eine Kachel, die nicht mit dir geteilt ist',
  '{name} stopped sharing “{title}”': '{name} teilt „{title}“ nicht mehr',
  'It’s empty now. If they share it again, it will come back.': 'Sie zeigt nichts mehr. Wird sie wieder geteilt, kommt sie zurück.',
  'There was a shared tile here. It may no longer be shared.':
    'Hier war eine Kachel, die jemand mit dir geteilt hat. Vielleicht ist sie nicht mehr geteilt.',
  'Error: {error}': 'Fehler: {error}',
  'Shared with you by {name} (@{handle}). You can add and change things.':
    'Von {name} (@{handle}) mit dir geteilt. Du kannst eintragen und ändern.',
  'Shared with you by {name} (@{handle}). You can only look.': 'Von {name} (@{handle}) mit dir geteilt. Nur zum Ansehen.',
  'Stopped, because it tried to open another page.': 'Angehalten, weil es eine andere Seite öffnen wollte.',
  'A change wasn’t saved. The board didn’t save this change: a tile saves only right after the person looking at it clicked, tapped or typed in it. Save in answer to what they do, in a click, change, input or submit handler.':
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
  'Shows under the title how much others have changed since you last looked. Only you see it.':
    'Unter dem Titel steht, wie viel andere geändert haben, seit du zuletzt hingesehen hast. Nur du siehst das.',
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
  'Every {n} minutes from {from} to {until}. Your AI stays awake during that time':
    'Alle {n} Minuten von {from} bis {until}: so lange bleibt deine KI wach',
  'Done for today. The script found what it was waiting for at {time}.':
    'Für heute erledigt: Das Skript hat um {time} gefunden, worauf es gewartet hat.',
  'Your AI is offline, so the script can’t run now.': 'Deine KI ist offline, deshalb kann das Skript jetzt nicht laufen.',
  'Run the refresh script now': 'Aktualisierungsskript jetzt ausführen',
  'Running…': 'Läuft …',
  '{name} keeps this up to date': 'Aktuell gehalten von {name}',
  '{name} keeps this up to date, last {when}': 'Aktuell gehalten von {name}, {when}',
  'The routine “{name}” keeps this tile up to date.': 'Die Routine „{name}“ hält diese Kachel aktuell.',
  'It’s off. It only runs when you start it.': 'Sie ist aus: Sie läuft nur, wenn du sie startest.',
  'Your AI is offline, so the routine can’t run now.': 'Deine KI ist offline, deshalb kann die Routine jetzt nicht laufen.',
  'Allow the routine first, under Routines': 'Erlaube die Routine zuerst bei den Routinen',
  'Run the routine “{name}” now': 'Routine „{name}“ jetzt ausführen',
  'The refresh didn’t run.': 'Die Aktualisierung ist nicht gelaufen.',
  'No internet connection': 'Keine Internetverbindung',
  'The last refresh failed.': 'Die letzte Aktualisierung ist fehlgeschlagen.',
  'The refresh script failed without saying why.': 'Das Aktualisierungsskript ist ohne Fehlermeldung fehlgeschlagen.',
  // --- History (History) ---------------------------------------------------------------------------
  History: 'Verlauf',
  'Restored the version from {time}.': 'Die Version vom {time} ist wiederhergestellt.',
  'Restored version {sha}.': 'Version {sha} ist wiederhergestellt.',
  'Couldn’t restore the version from {time}: {reason}': 'Die Version vom {time} konnte nicht wiederhergestellt werden: {reason}',
  'Couldn’t restore version {sha}: {reason}': 'Version {sha} konnte nicht wiederhergestellt werden: {reason}',
  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'History of “{title}”': 'Verlauf von „{title}“',
  'No earlier versions yet. They appear when something about the tile gets rebuilt.':
    'Noch keine früheren Versionen. Sie erscheinen, sobald an der Kachel etwas umgebaut wird.',
  'Versions of “{title}”': 'Versionen von „{title}“',
  'Restore the version from {time}': 'Die Version vom {time} wiederherstellen',
  'Go back to this version of “{title}”? The current one stays in the history.':
    '„{title}“ auf diese Version zurücksetzen? Die aktuelle Version bleibt im Verlauf.',
  'This version stored its data differently (version {version}, now {now}). It may not show your current data correctly.':
    'Diese Version hat ihre Daten noch anders gespeichert (Version {version}, jetzt {now}). Deine aktuellen Daten zeigt sie vielleicht nicht richtig an.',
  'How it is built': 'Aufbau',
  // Was in der Kachel stand (TileContents, contents-words.ts), auch unter einer Antwort (ChatContents).
  'What was in this tile before. You can bring it back, and undo that too.':
    'Was vorher in dieser Kachel stand. Du kannst es zurückholen und das auch wieder rückgängig machen.',
  'When something in this tile changes, you can bring back what was there before.':
    'Wenn sich in dieser Kachel etwas ändert, kannst du hier den alten Inhalt zurückholen.',
  'Contents of “{title}”': 'Inhalt von „{title}“',
  'What is in it now': 'Was jetzt darin steht',
  'Earlier contents': 'Früherer Inhalt',
  'Now#contents': 'Jetzt',
  'Bring back what was there on {time}': 'Inhalt vom {time} zurückholen',
  'Put this back': 'Das zurückholen',
  'Bring this back: {time}': 'Das zurückholen: {time}',
  'Bring it back anyway': 'Trotzdem zurückholen',
  'What was there on {time} is back.': 'Der Inhalt vom {time} ist wieder da.',
  'The tile now stores its data differently. It may not show the old contents correctly.':
    'Die Kachel speichert ihre Daten inzwischen anders. Den alten Inhalt zeigt sie vielleicht nicht richtig.',
  'The tile just changed, so nothing was brought back. The list below is now up to date.':
    'Nichts zurückgeholt, weil sich die Kachel gerade geändert hat. Die Liste unten ist jetzt aktuell.',
  'These earlier contents are no longer saved.': 'Dieser frühere Inhalt ist nicht mehr gespeichert.',
  'Show {n} more|Show {n} more': '{n} weitere zeigen|{n} weitere zeigen',
  'Kept for {days} days, up to {n} changes. Your database isn’t included.':
    'Bleibt {days} Tage gespeichert, höchstens {n} Änderungen. Deine Datenbank gehört nicht dazu.',
  'Delete earlier contents': 'Frühere Inhalte löschen',
  'Delete all earlier contents of “{title}”? What’s in it now stays. You can’t undo this.':
    'Alle früheren Inhalte von „{title}“ löschen? Der jetzige bleibt. Das lässt sich nicht rückgängig machen.',
  'Earlier contents deleted.': 'Die früheren Inhalte sind gelöscht.',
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
  'This change is too long for one line. Look at it first.': 'Diese Änderung passt nicht in eine Zeile. Sieh sie dir zuerst an.',
  'This tile has changed since then. Read it again?': 'Diese Kachel hat sich seitdem geändert. Noch einmal lesen?',
  'Look#at': 'Ansehen',
  'Read it again': 'Noch einmal lesen',
  'Taken over': 'Übernommen',
  'Not taken over': 'Nicht übernommen',
  'Being read again': 'Wird noch einmal gelesen',
  'Replaced by a newer one': 'Durch eine neuere ersetzt',
  'No longer kept': 'Nicht mehr aufgehoben',
  '“{title}” with this change': '„{title}“ mit dieser Änderung',
  'This is how the tile would look. You can try it, but nothing is saved here.':
    'So sähe die Kachel aus. Du kannst sie ausprobieren, gespeichert wird hier nichts.',
  'The tile {name} changed before I took your change over. Read it from the same source again, and propose it for the tile as it is now.':
    'Die Kachel {name} hat sich geändert, bevor ich deine Änderung übernommen habe. Lies noch einmal aus derselben Quelle und schlag die Änderung für die Kachel vor, wie sie jetzt ist.',
  'Add from a file…': 'Aus einer Datei …',
  'Drop it here for “{title}”': 'Hier ablegen für „{title}“',
  // A file that a tile's own reader reads.
  'A file for “{title}”': 'Eine Datei für „{title}“',
  'The tile reads “{file}”…': 'Die Kachel liest „{file}“ …',
  'Nothing changes until you’ve seen it. You can close this and find the result under the bell later.':
    'Nichts ändert sich, bevor du es gesehen hast. Du kannst das hier schließen und findest das Ergebnis später in der Glocke.',
  'Not known: {things}': 'Nicht bekannt: {things}',
  'Everything from “{file}” is already in the tile.': 'Alles aus „{file}“ steht schon in der Kachel.',
  'The tile can’t use “{file}”. It says: “{said}”': 'Die Kachel kann mit „{file}“ nichts anfangen. Sie sagt: „{said}“',
  '“{file}” wasn’t read. {reason}': '„{file}“ wurde nicht gelesen. {reason}',
  'Nothing in the tile has changed. You can also give the file to the assistant.':
    'In der Kachel hat sich nichts geändert. Du kannst die Datei auch dem Assistenten geben.',
  'Tiles can’t read files here yet. An admin has to update this server first.':
    'Kacheln können hier noch keine Dateien lesen. Ein Admin muss diesen Server zuerst aktualisieren.',
  'The file couldn’t be opened.': 'Die Datei ließ sich nicht öffnen.',
  'The tile took more than a minute to read it and was stopped.': 'Die Kachel hat länger als eine Minute gelesen und wurde angehalten.',
  'There’s more in this file than a tile can hold.': 'In der Datei steht mehr, als in eine Kachel passt.',
  'The tile kept changing in the meantime. Try again in a moment.':
    'Die Kachel hat sich währenddessen immer wieder geändert. Versuch es gleich noch einmal.',
  'Nothing came back. Try again in a moment.': 'Es kam nichts zurück. Versuch es gleich noch einmal.',
  'Something went wrong while reading the file.': 'Beim Lesen der Datei ist etwas schiefgegangen.',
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
  'Changed again since then. Check its history.': 'Seitdem wieder geändert. Schau in ihren Verlauf.',
  'Changed again since then, so you can’t undo it here any more.':
    'Seitdem wieder geändert, deshalb lässt es sich hier nicht mehr rückgängig machen.',
  // --- Pages of other sites on a tile (Embed) ------------------------------------------------------
  'Waiting for your consent': 'Wartet auf deine Zustimmung',
  'Not shown': 'Nicht angezeigt',
  'This tile shows a page from {host}. It appears when you allow that site.':
    'Diese Kachel zeigt eine Seite von {host}. Sie erscheint, sobald du diese Website erlaubst.',
  'This tile shows a page from {host}. Its owner hasn’t allowed that site.':
    'Diese Kachel zeigt eine Seite von {host}. Die Person, der sie gehört, hat diese Website nicht erlaubt.',
  'Allow {host}…': '{host} erlauben …',
  'Allow {host}': '{host} erlauben',
  'Reload to show it': 'Neu laden, um sie anzuzeigen',
  '{host} was allowed after this page opened.': '{host} wurde erlaubt, nachdem diese Seite geöffnet wurde.',
  'Shows {url}. If this tile stays empty, {host} probably doesn’t let other pages show it.':
    'Zeigt {url}. Bleibt die Kachel leer, lässt sich {host} wahrscheinlich nicht in anderen Seiten anzeigen.',
  'Show {host} on your board?': '{host} auf deinem Board zeigen?',
  'One of your tiles shows a page from another site.': 'Eine deiner Kacheln zeigt eine Seite einer anderen Website.',
  '{host} will see the IP address of everyone who sees this tile: you, the people you share it with, and visitors to your page.':
    '{host} erfährt die IP-Adresse von allen, die diese Kachel sehen: von dir, von den Leuten, mit denen du sie teilst, und von Besuchern deiner Seite.',
  'The site can run its own scripts and store cookies inside the tile. It can’t reach your board, your data or your other tiles.':
    'Die Website kann in der Kachel eigene Skripte ausführen und Cookies speichern. An dein Board, deine Daten und andere Kacheln kommt sie nicht heran.',
  'The builder can make a tile like this, but only you can allow the site. You can take that back here too.':
    'Der Builder kann so eine Kachel bauen, aber nur du kannst die Website erlauben. Hier kannst du es auch wieder zurücknehmen.',
  // --- A tile's menu and its push address (PushAddress) --------------------------------------------
  'Chat about {title}': 'Chat zu {title}',
  'Change this tile…': 'Diese Kachel ändern …',
  'Tell the builder in the chat what should be different': 'Sag dem Builder im Chat, was anders werden soll',
  'More of {title}': 'Mehr von {title}',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  'Preview of {title}': 'Vorschau von {title}',
  // Trying a preview, and a frame that took the keyboard (Preview, WidgetFrame).
  'Done#trying': 'Fertig',
  'Done trying: {title}': 'Fertig mit Ausprobieren: {title}',
  'Stopped, because it took the keyboard by itself.': 'Angehalten, weil es sich selbst die Tastatur genommen hat.',
  'Show it again': 'Wieder zeigen',
  'Press to use': 'Zum Benutzen drücken',
  'Press to use {title}': 'Zum Benutzen drücken: {title}',
  // --- Passkeys: signing in, Settings, the notice (Passkeys.tsx) ---------------
  'My board': 'Mein Board',
  // --- Routines: started by their widget -------------------------------------
  '{name} is next': '{name} ist gleich an der Reihe',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'A newer change replaced this one.': 'Eine neuere Änderung hat diese ersetzt.',
  'You’re offline. Your last changes will be saved when you’re back online.':
    'Du bist offline. Deine letzten Änderungen werden gespeichert, sobald du wieder Netz hast.',
  'You’re offline. Keep this page open, and your changes will still be saved.':
    'Du bist offline. Lass diese Seite offen, dann werden deine Änderungen noch gespeichert.',
  'Your last changes in “{title}” weren’t saved because somebody else changed it in the meantime. Take another look.':
    'Deine letzten Änderungen in „{title}“ wurden nicht gespeichert, weil jemand anderes die Kachel inzwischen geändert hat. Sieh sie dir noch einmal an.',
  'The tile is no longer shared with you.': 'Die Kachel wird nicht mehr mit dir geteilt.',
  'Your last changes in “{title}” weren’t saved. {reason}': 'Deine letzten Änderungen in „{title}“ wurden nicht gespeichert. {reason}',
  'Your last changes in a tile weren’t saved because this browser was signed out first.':
    'Deine letzten Änderungen in einer Kachel wurden nicht gespeichert, weil dieser Browser vorher abgemeldet wurde.',
  'You can only look at this tile now. Its owner no longer lets you change it.':
    'Du kannst diese Kachel nur noch ansehen, nicht mehr ändern.',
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
  'Your AI is offline. You can change this when it’s back': 'Deine KI ist offline, deshalb lässt sich das jetzt nicht ändern',
  // --- A tile that knows its people -------------------------------------
  'You marked 1 thing in “{title}”.|You marked {n} things in “{title}”.': 'Du hast in „{title}“ eine Sache markiert.|Du hast in „{title}“ {n} Sachen markiert.',
  'You cleared 1 of your marks in “{title}”.|You cleared {n} of your marks in “{title}”.':
    'Du hast in „{title}“ eine deiner Markierungen entfernt.|Du hast in „{title}“ {n} deiner Markierungen entfernt.',
  'You cleared everyone’s marks of 1 thing in “{title}”.|You cleared everyone’s marks of {n} things in “{title}”.':
    'Du hast in „{title}“ bei einer Sache alle Markierungen entfernt.|Du hast in „{title}“ bei {n} Sachen alle Markierungen entfernt.',
  'See your marks': 'Deine Markierungen ansehen',
  'A mark wasn’t set. The board sets a mark only right after the person looking pressed, tapped or typed in this tile. Set it in answer to what they do, in a click, change or submit handler.':
    'Eine Markierung wurde nicht gesetzt. Das Board setzt eine Markierung nur direkt nachdem die Person, die hinschaut, in dieser Kachel geklickt, getippt oder geschrieben hat. Setze sie als Antwort auf das, was sie tut, in einem click-, change- oder submit-Handler.',
  'This tile doesn’t know its people here.': 'Diese Kachel kennt ihre Menschen hier nicht.',
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  'It runs at your connector “{name}”, which doesn’t run it now': 'Es läuft an deinem Connector „{name}“, der es gerade nicht ausführt',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'Ask the others…': 'Die anderen fragen …',
  'A question wasn’t opened. The board opens one only right after the person looking pressed, tapped or typed in this tile. Ask in answer to what they do, in a click or submit handler.':
    'Eine Frage wurde nicht geöffnet. Das Board öffnet eine nur direkt nachdem die Person, die hinschaut, in dieser Kachel geklickt, getippt oder geschrieben hat. Frag als Antwort auf das, was sie tut, in einem click- oder submit-Handler.',
  'Request a change…': 'Änderung wünschen …',
  'Tell its owner what should be different': 'Sag, wem sie gehört, was anders werden soll',
} as const satisfies Record<string, string>;
