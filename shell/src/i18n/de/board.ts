// Die deutschen Sätze, die nur board/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const board = {
  'Put on my board': 'Auf mein Board',
  // --- The board: header, zones, empty board (Board) -----------------------------------------------
  Pinned: 'Angeheftet',
  'Your board is empty': 'Noch nichts auf dem Board',
  'Ask the builder for a tile. Each one lives in {folder}, and {file} says where it goes.':
    'Bitte den Builder um eine Kachel. Jede liegt in {folder}, und {file} sagt, wo sie hinkommt.',
  'Your board is almost ready. It will show up here in a moment.': 'Dein Board wird noch eingerichtet und ist gleich da.',
  '{title} is on the board.': '{title} ist auf dem Board.',
  '{title} is on the page.': '{title} ist auf der Seite.',
  // The line above the tiles while they stand in today's order.
  '{routine} arranged this for today': 'Für heute angeordnet von {routine}',
  'Use my own order': 'Meine Anordnung nehmen',
  // --- The header: connection, workspace, problems, published board (Chrome) -----------------------
  'Back to the top': 'Nach oben',
  // A board on the hub: there is no workspace to be offline.
  'Connect your AI, and it builds tiles just for you.': 'Verbinde deine KI, dann baut sie dir eigene Kacheln.',
  // Arbeitsbereiche, die schlafen
  'Waking your AI…': 'Deine KI wird geweckt …',
  'Your AI is waking up. You can already use the board. Anything that needs your AI will work in a moment.':
    'Deine KI wacht gerade auf. Das Board kannst du schon benutzen. Alles, wofür du die KI brauchst, geht gleich.',
  // Was auf das Aufwachen wartet, sagt es neben sich (Waking.tsx); was darauf gewartet hat, als es fehlschlug
  'See it as others do': 'Ansehen, wie andere es sehen',
  'This is your board {published}.': 'Das ist dein Board, {published}.',
  'as others see it#board': 'wie andere es sehen',
  'Back to your draft': 'Zurück zu deinem Entwurf',
  // --- Adding a tile, and tiles off the board (AddTile, TakenOff) ------------------------------------
  'Add a tile': 'Kachel hinzufügen',
  'Ready-made': 'Fertige Kacheln',
  'Describe it': 'Selbst beschreiben',
  'Tell the builder in the chat what you’d like to see': 'Sag dem Builder im Chat, was du gern sehen würdest',
  'Tiles that others share with you': 'Kacheln, die andere mit dir teilen',
  'Taken off the board': 'Vom Board genommen',
  'Your tiles that aren’t on the board now': 'Deine Kacheln, die gerade nicht auf dem Board sind',
  'Tiles you took off the board. Everything in them is still there.': 'Kacheln, die du vom Board genommen hast. Ihr Inhalt ist noch da.',
  'All your tiles are on the board.': 'Alle Kacheln sind auf dem Board.',
  'Put into this folder': 'In diesen Ordner legen',
  'Find tiles that others share with you under {shared}.': 'Was andere mit dir teilen, findest du unter {shared}.',
  'Take off the board': 'Vom Board nehmen',
  'Colour…': 'Farbe …',
  'Nothing gets deleted. You can bring it back with +.': 'Gelöscht wird nichts. Über + holst du sie zurück.',
  '“{title}” is off the board. You can bring it back with +.': '„{title}“ ist nicht mehr auf dem Board. Über + holst du die Kachel zurück.',
  // --- The keyboard's first stop (SkipToTiles.tsx) ---------------------------------------------------
  'Skip to the tiles': 'Zu den Kacheln springen',
  // --- All tiles in a list (TileList.tsx) -----------------------------------------------------------
  'All tiles': 'Alle Kacheln',
  'Search the tiles': 'Kacheln durchsuchen',
  Folder: 'Ordner',
  '{n} tile|{n} tiles': '{n} Kachel|{n} Kacheln',
  'No tile matches “{text}”.': 'Keine Kachel passt zu „{text}“.',
  // --- Arranging the board and the page (Arrange) --------------------------------------------------
  'Move and resize tiles': 'Kacheln verschieben und ihre Größe ändern',
  'Your AI is offline. You can arrange the board when it’s back': 'Deine KI ist offline. Anordnen geht erst wieder, wenn sie da ist',
  'Arranging the board': 'Board anordnen',
  'Arranging the page': 'Seite anordnen',
  'What to arrange': 'Was du anordnest',
  'Visitors see only the tiles they’re allowed to see, in this order and without gaps. To choose who sees a tile, open its share window.':
    'Besucher sehen nur die Kacheln, die sie sehen dürfen, in dieser Reihenfolge und ohne Lücken. Wer was sieht, legst du bei jeder Kachel unter „Teilen“ fest.',
  'Drag a tile to move it, or its corner to resize it. Tiles of the same size swap places; otherwise the others move aside. On a keyboard, use the arrow keys to move a tile, and Shift with the arrow keys to resize it.':
    'Zieh eine Kachel, um sie zu verschieben, oder ihre Ecke, um die Größe zu ändern. Gleich große Kacheln tauschen die Plätze, sonst rücken die anderen zur Seite. Mit der Tastatur: Pfeiltasten verschieben, Umschalt und Pfeiltasten ändern die Größe.',
  'Press and hold a tile, then drag it. Drag its corner to resize it. Tiles of the same size swap places; otherwise the others move aside.':
    'Halte eine Kachel kurz gedrückt und zieh sie an ihren neuen Platz. Zieh an ihrer Ecke, um die Größe zu ändern. Gleich große Kacheln tauschen die Plätze, sonst rücken die anderen zur Seite.',
  'The page is back in your board’s order': 'Die Seite zeigt wieder die Reihenfolge deines Boards',
  'Use the board’s order': 'Reihenfolge des Boards verwenden',
  'Undo the last change': 'Die letzte Änderung rückgängig machen',
  'Nothing to undo': 'Es gibt nichts rückgängig zu machen',
  'Last change undone.': 'Letzte Änderung rückgängig gemacht.',
  'Into “{folder}”': 'In „{folder}“',
  'Your AI is offline. Your changes will be saved when it’s back.':
    'Deine KI ist offline. Deine Änderungen werden gespeichert, sobald sie wieder da ist.',
  'Tiles not on the page': 'Kacheln, die nicht auf der Seite sind',
  'Not on the page': 'Nicht auf der Seite',
  'You aren’t sharing any tiles yet.': 'Du teilst noch keine Kachel.',
  'All shared tiles are on the page.': 'Alle geteilten Kacheln sind auf der Seite.',
  'Put {title} on the page': '{title} auf die Seite legen',
  '{title}: {place}.': '{title}: {place}.',
  '{title} is off the page.': '{title} ist nicht mehr auf der Seite.',
  'movable tile': 'verschiebbare Kachel',
  '{title}, {place}. Arrow keys move it, Shift and arrow keys resize it.': '{title}, {place}. Pfeiltasten verschieben sie, Umschalt und Pfeiltasten ändern ihre Größe.',
  '{title}, {place}. Arrow keys move it, Shift and arrow keys resize it, Delete takes it off the page.':
    '{title}, {place}. Pfeiltasten verschieben sie, Umschalt und Pfeiltasten ändern ihre Größe, Entf nimmt sie von der Seite.',
  'Take {title} off the page': '{title} von der Seite nehmen',
  'Take off the page (the tile stays on your board)': 'Von der Seite nehmen (die Kachel bleibt auf deinem Board)',
  'Drag to resize': 'Ziehen, um die Größe zu ändern',
  'column {x}, row {y}, {w} wide and {h} high': 'Spalte {x}, Zeile {y}, {w} breit und {h} hoch',
  'Move tiles up and down': 'Kacheln nach oben und unten verschieben',
  'Press and hold a tile and drag it, or use its arrows. This order is only for narrow screens like your phone.':
    'Halte eine Kachel gedrückt und zieh sie, oder tipp auf ihre Pfeile. Diese Reihenfolge gilt nur für schmale Bildschirme wie dein Handy.',
  'You’re now changing your own order. Today’s order no longer applies.':
    'Du änderst jetzt deine eigene Anordnung. Die für heute gilt nicht mehr.',
  'Folder {title}': 'Ordner {title}',
  'Move {title} up': '{title} nach oben schieben',
  'Move {title} down': '{title} nach unten schieben',
  'Move up': 'Nach oben',
  'Move down': 'Nach unten',
  '{title}: place {n} of {count}.': '{title}: Platz {n} von {count}.',
  // --- History (History) ---------------------------------------------------------------------------
  'Your AI is offline (last seen {when}). You can restore when it’s back.':
    'Deine KI ist offline (zuletzt gesehen {when}). Wiederherstellen geht, sobald sie wieder da ist.',
  'No history yet. It starts when your AI does.': 'Noch kein Verlauf. Er erscheint, sobald deine KI gestartet ist.',
  'Go back to this version of the board? The current one stays in the history.':
    'Das Board auf diese Version zurücksetzen? Die aktuelle Version bleibt im Verlauf.',
  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'Changed: {list}': 'Geändert: {list}',
  'Changed: {list} and {n} more|Changed: {list} and {n} more': 'Geändert: {list} und {n} weiteres|Geändert: {list} und {n} weitere',
  'Removed tiles': 'Entfernte Kacheln',
  'Removed {when}': 'Entfernt {when}',
  'Bring back': 'Zurückholen',
  'Bring back “{title}”': '„{title}“ zurückholen',
  'Bringing back…': 'Wird zurückgeholt …',
  '“{title}” is back on your board.': '„{title}“ ist wieder auf deinem Board.',
  'Couldn’t bring back “{title}”: {reason}': '„{title}“ konnte nicht zurückgeholt werden: {reason}',
  // --- Someone else's widget on your board (Place) -------------------------------------------------
  'Take {title} off your board': '{title} von deinem Board nehmen',
  'Take it off your board': 'Von deinem Board nehmen',
  'Put {title} on my board': '{title} auf mein Board',
  'Adds {widget} to your board': 'Legt {widget} auf dein Board',
  'Ready-made tiles, looks and ideas': 'Fertige Kacheln, Looks und Ideen',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  'Nothing here yet.': 'Hier ist noch nichts.',
  'Suggest tiles': 'Kacheln vorschlagen',
  'or pick one from {gallery}.': 'oder nimm eine aus {gallery}.',
  'Pick one from {gallery}.': 'Nimm eine aus {gallery}.',
  'Or tell the builder what you’d like to see.': 'Oder sag dem Builder, was du sehen möchtest.',
  // A board on the hub, without a workspace, while the First steps card is hidden.
  'For tiles made just for you, {connect}.': 'Für Kacheln, die nur für dich gemacht sind, {connect}.',
  'connect your AI': 'verbinde deine KI',
  'the gallery': 'der Galerie',
  'Before you put “{title}” on your board': 'Bevor du „{title}“ auf dein Board legst',
  // --- Chat: the button, the panel and its tabs ----------------------------------------------------
  'Back to the board: {title}': 'Zurück zum Board: {title}',
  // --- Settings: Look ------------------------------------------------------------------------------
  'In this look, Today is the large tile at the top left. The tiles under it move down.':
    'In diesem Look ist „Heute“ die große Kachel oben links. Was darunter liegt, rückt nach unten.',
  'Press and hold a tile and drag it, or use its arrows. This order is for the list and for narrow screens like your phone. Other looks keep their own places on a wide screen.':
    'Halte eine Kachel gedrückt und zieh sie, oder tipp auf ihre Pfeile. Diese Reihenfolge gilt für die Liste und für schmale Bildschirme wie dein Handy. Andere Looks behalten auf einem breiten Bildschirm ihre Plätze.',
  // --- /welcome, the first visit -------------------------------------------------------------------
  'A private space on the server where your AI works. This usually takes less than a minute.':
    'Ein eigener Bereich auf dem Server, in dem deine KI arbeitet. Das dauert meist keine Minute.',
  // --- Wall mode (Look, and the wall itself) -------------------------------------------------------
  'For a tablet on the wall. It shows just your tiles, all day. To leave, tap the screen, then the button in the corner. This applies to this browser only.':
    'Für ein Tablet an der Wand: Es zeigt den ganzen Tag nur die Kacheln. Zum Beenden tippst du auf den Bildschirm und dann auf den Knopf in der Ecke. Das gilt nur für diesen Browser.',
  'How to set it up': 'So richtest du es ein',
  'Black at night': 'Nachts schwarz',
  'Tap it to see the board for a minute. The screen turns black, but it doesn’t switch off.':
    'Tippst du darauf, siehst du das Board für eine Minute. Der Bildschirm wird nur schwarz, ganz aus geht er nicht.',
  'From#night': 'Von',
  'To#night': 'Bis',
  'Start wall mode': 'Wandmodus starten',
  'Leave wall mode first to add tiles: tap the screen, then the button in the corner.':
    'Beende zuerst den Wandmodus, um Kacheln hinzuzufügen: Tipp auf den Bildschirm und dann auf den Knopf in der Ecke.',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'Your new arrangement wasn’t saved. {reason}': 'Die neue Anordnung wurde nicht gespeichert. {reason}',
  'The page’s new arrangement wasn’t saved. {reason}': 'Die Anordnung der Seite wurde nicht gespeichert. {reason}',
  // --- Open registration & Workspace settings ---
  'Arranging the folder “{folder}”': 'Ordner „{folder}“ anordnen',
  'Drag a tile to move it, or its corner to resize it.': 'Zieh eine Kachel, um sie zu verschieben, und ihre Ecke, um ihre Größe zu ändern.',
  'Folder {title}, {place}. Arrow keys move it, Shift and arrow keys resize it.':
    'Ordner {title}, {place}. Pfeiltasten verschieben ihn, Umschalt und Pfeiltasten ändern seine Größe.',
  '{title} is in the folder “{folder}”.': '{title} ist im Ordner „{folder}“.',
  'Also: {names}': 'Außerdem: {names}',
  'Put into folder…': 'In Ordner legen …',
  'Put “{title}” into a folder': '„{title}“ in einen Ordner legen',
  Folders: 'Ordner',
  'New folder…': 'Neuer Ordner …',
  'Name of the new folder': 'Name des neuen Ordners',
  // A folder's Share (sharing/): its own tiles shared with the same people in one go.
  '{title} is in the new folder “{folder}”.': '{title} ist im neuen Ordner „{folder}“.',
  'Take out of {folder}': 'Aus „{folder}“ nehmen',
  '{title} is back on the board.': '{title} ist wieder auf dem Board.',
  'Show on the cover': 'Auf der Vorderseite zeigen',
  '{title} is the cover of “{folder}”.': '{title} ist die Vorderseite von „{folder}“.',
  'Make the cover from its tiles': 'Vorderseite aus den Kacheln machen',
  'The cover of “{folder}” is made of its tiles.': 'Die Vorderseite von „{folder}“ besteht aus seinen Kacheln.',
  'Rename…': 'Umbenennen …',
  'Rename the folder “{folder}”': 'Ordner „{folder}“ umbenennen',
  'The folder is now called “{folder}”.': 'Der Ordner heißt jetzt „{folder}“.',
  'The folder is now named after its cover tile.': 'Der Ordner heißt jetzt wie die Kachel auf seiner Vorderseite.',
  'Dissolve folder': 'Ordner auflösen',
  'Break up the folder “{folder}”?': 'Ordner „{folder}“ auflösen?',
  'Its tiles go back on the board. You won’t lose any.': 'Seine Kacheln kommen zurück aufs Board. Keine geht verloren.',
  'Its chat stays in the list of chats.': 'Sein Chat bleibt in der Liste der Chats.',
  'The folder “{folder}” is gone. Its tiles are on the board.': 'Der Ordner „{folder}“ ist aufgelöst. Seine Kacheln sind auf dem Board.',
  'You can’t put a folder inside another folder.': 'Ein Ordner kann nicht in einen anderen Ordner.',
  'Remove {title}? You can bring the tile back from History, but its data only for 7 days.':
    '{title} entfernen? Über den Verlauf kannst du die Kachel zurückholen, ihre Daten nur 7 Tage lang.',
  'No history yet. It starts with your next change.': 'Noch kein Verlauf. Er beginnt mit der nächsten Änderung dieses Boards.',
} as const satisfies Record<string, string>;
