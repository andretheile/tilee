// Die deutschen Sätze, die nur board/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const board = {
  'Put on my board': 'Auf mein Board',
  // --- The board: header, zones, empty board (Board) -----------------------------------------------
  Pinned: 'Angeheftet',
  'Nothing on the board yet': 'Noch nichts auf dem Board',
  'Ask the builder for a tile. Each one lives in {folder}, and {file} says where it goes.':
    'Bitte den Builder um eine Kachel. Jede liegt in {folder}, und {file} sagt, wo sie hinkommt.',
  'Your board is still being set up. It appears here in a moment.': 'Dein Board wird noch eingerichtet. Es erscheint gleich hier.',
  '{title} is on the board.': '{title} ist auf dem Board.',
  '{title} is on the page.': '{title} ist auf der Seite.',
  // The line above the tiles while they stand in today's order.
  'Arranged for today by {routine}': 'Für heute angeordnet von {routine}',
  'Use my own order': 'Meine Anordnung nehmen',
  // --- The header: connection, workspace, problems, published board (Chrome) -----------------------
  'Back to the top': 'Nach oben',
  // A board on the hub: there is no workspace to be offline.
  'Connect your AI to have tiles made just for you.': 'Verbinde deine KI und lass dir Kacheln nur für dich bauen.',
  // Arbeitsbereiche, die schlafen
  'Waking your AI…': 'Deine KI wird geweckt …',
  'Your AI was asleep and is waking up. You can use the board meanwhile. Anything that needs your AI happens in a moment.':
    'Deine KI hat geschlafen und wird gerade geweckt. Das Board funktioniert inzwischen weiter; was deine KI braucht, wartet auf sie.',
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
  'Tiles you took off the board, with everything in them.': 'Kacheln, die du vom Board genommen hast, mit allem, was drinsteht.',
  'Every tile is on the board.': 'Jede Kachel ist auf dem Board.',
  'Put into this folder': 'In diesen Ordner legen',
  'A tile that somebody shares with you is under {shared}.': 'Eine Kachel, die jemand mit dir teilt, findest du unter {shared}.',
  'Take off the board': 'Vom Board nehmen',
  'Colour…': 'Farbe …',
  'Nothing in it is deleted. + brings it back.': 'Nichts darin wird gelöscht. + holt sie zurück.',
  '“{title}” is off the board. You find it under +.': '„{title}“ ist nicht mehr auf dem Board. Du findest die Kachel unter +.',
  // --- The keyboard's first stop (SkipToTiles.tsx) ---------------------------------------------------
  'Skip to the tiles': 'Zu den Kacheln springen',
  // --- All tiles in a list (TileList.tsx) -----------------------------------------------------------
  'All tiles': 'Alle Kacheln',
  'Search the tiles': 'Kacheln durchsuchen',
  Folder: 'Ordner',
  '{n} tile|{n} tiles': '{n} Kachel|{n} Kacheln',
  'No tile on your board matches “{text}”.': 'Keine Kachel auf deinem Board passt zu „{text}“.',
  // --- Arranging the board and the page (Arrange) --------------------------------------------------
  'Move and resize tiles': 'Kacheln verschieben und ihre Größe ändern',
  'Your AI is offline, so the board can’t be rearranged now': 'Deine KI ist offline, deshalb lässt sich das Board jetzt nicht anordnen',
  'Arranging the board': 'Board anordnen',
  'Arranging the page': 'Seite anordnen',
  'What to arrange': 'Was du anordnest',
  "Each visitor sees the tiles they may see, in this order. The others are left out and the rest moves up. You decide who sees what in each tile’s share dialog.":
    'Besucher sehen die Kacheln, die sie sehen dürfen, in dieser Reihenfolge; die übrigen fallen weg, und der Rest rückt auf. Wer was sieht, legst du weiter im Teilen-Dialog jeder Kachel fest.',
  'Drag a tile to move it, its corner to resize it. Two tiles of the same size change places. Otherwise the others make room and close up again. With the keyboard: arrow keys move the focused tile, Shift and the arrow keys resize it.':
    'Zieh eine Kachel, um sie zu verschieben, und ihre Ecke, um die Größe zu ändern. Zwei gleich große tauschen die Plätze; sonst machen die anderen Platz und rücken wieder zusammen. Mit der Tastatur: Die Pfeiltasten verschieben die ausgewählte Kachel, Umschalt und die Pfeiltasten ändern ihre Größe.',
  'Hold a tile for a moment, then drag it to move it. Drag its corner to resize it. Two tiles of the same size change places. Otherwise the others make room and close up again.':
    'Halte eine Kachel kurz gedrückt und zieh sie dann, um sie zu verschieben; zieh ihre Ecke, um die Größe zu ändern. Zwei gleich große tauschen die Plätze; sonst machen die anderen Platz und rücken wieder zusammen.',
  "The page shows your board's order again": 'Die Seite zeigt wieder die Reihenfolge deines Boards',
  "Use the board's order": 'Reihenfolge des Boards verwenden',
  'Undo the last change': 'Die letzte Änderung rückgängig machen',
  'There is no change to undo': 'Es gibt nichts rückgängig zu machen',
  'The last change is undone.': 'Die letzte Änderung ist rückgängig gemacht.',
  'Into “{folder}”': 'In „{folder}“',
  'Your AI is offline. Your changes are kept here and saved when it is back.':
    'Deine KI ist offline: Änderungen warten hier und werden erst gespeichert, wenn sie wieder da ist.',
  'Tiles not on the page': 'Kacheln, die nicht auf der Seite sind',
  'Not on the page': 'Nicht auf der Seite',
  'None of your tiles is shared yet.': 'Noch keine deiner Kacheln ist geteilt.',
  'Every shared tile is on the page.': 'Jede geteilte Kachel ist auf der Seite.',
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
  'Hold a tile and drag it, or move it up and down with its arrows. This order is for narrow screens such as a phone; the board on a wide screen stays as it is.':
    'Halte eine Kachel und zieh sie, oder schieb sie mit ihren Pfeilen nach oben und unten. Diese Reihenfolge gilt für schmale Bildschirme wie ein Handy; das Board auf einem breiten Bildschirm bleibt, wie es ist.',
  'You are changing your own order, so today’s order ends.': 'Du änderst deine eigene Anordnung; die Anordnung von heute endet.',
  'Folder {title}': 'Ordner {title}',
  'Move {title} up': '{title} nach oben schieben',
  'Move {title} down': '{title} nach unten schieben',
  'Move up': 'Nach oben',
  'Move down': 'Nach unten',
  '{title}: place {n} of {count}.': '{title}: Platz {n} von {count}.',
  // --- History (History) ---------------------------------------------------------------------------
  'Your AI is offline (last seen {when}). You can restore once it is back.':
    'Deine KI ist offline (zuletzt gesehen {when}). Wiederherstellen geht, sobald sie wieder da ist.',
  'No history yet. It appears once your AI has started.': 'Noch kein Verlauf. Er erscheint, sobald deine KI gestartet ist.',
  'Restore the board to this version? The current version stays in the history.':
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
  'or take one from {gallery}.': 'oder nimm eine aus {gallery}.',
  'Take one from {gallery}.': 'Nimm eine aus {gallery}.',
  'Or tell the builder what you’d like to see.': 'Oder sag dem Builder, was du sehen möchtest.',
  // A board on the hub, without a workspace, while the First steps card is hidden.
  'For tiles made just for you, {connect}.': 'Für Kacheln, die nur für dich gemacht sind, {connect}.',
  'connect your AI': 'verbinde deine KI',
  'the gallery': 'der Galerie',
  'Before you put “{title}” on your board': 'Bevor du „{title}“ auf dein Board legst',
  // --- Chat: the button, the panel and its tabs ----------------------------------------------------
  'Back to the board: {title}': 'Zurück zum Board: {title}',
  // --- Settings: Look ------------------------------------------------------------------------------
  'In this look, today is the large tile at the top left. The tiles under it move down.': 'In diesem Look ist „Heute“ die große Kachel oben links. Was darunter liegt, rückt nach unten.',
  'Hold a tile and drag it, or move it up and down with its arrows. The list and narrow screens such as a phone have this order; the places other looks show on a wide screen stay as they are.':
    'Halte eine Kachel und zieh sie, oder schieb sie mit ihren Pfeilen nach oben und unten. Diese Reihenfolge gilt für die Liste und für schmale Bildschirme wie ein Handy; die Plätze, die andere Looks auf einem breiten Bildschirm zeigen, bleiben, wie sie sind.',
  // --- /welcome, the first visit -------------------------------------------------------------------
  'The private place on the server where your AI builds your board. This usually takes less than a minute.':
    'Der private Ort auf dem Server, an dem deine KI dein Board baut. Das dauert meist weniger als eine Minute.',
  // --- Wall mode (Look, and the wall itself) -------------------------------------------------------
  'For a tablet on the wall: only the tiles, all day. To leave, touch the screen, then press the button in the corner. This browser remembers it.':
    'Für ein Tablet an der Wand: nur die Kacheln, den ganzen Tag. Zum Beenden tippst du auf den Bildschirm und dann auf den Knopf, der in der Ecke erscheint. Gilt in diesem Browser.',
  'How to set it up': 'So richtest du es ein',
  'Black at night': 'Nachts schwarz',
  'A touch shows the board for a minute. The page can only turn black. The light behind the screen stays on.':
    'Eine Berührung zeigt das Board für eine Minute. Die Seite kann nur schwarz werden: Das Licht hinter dem Bildschirm bleibt an.',
  'From#night': 'Von',
  'To#night': 'Bis',
  'Start the wall mode': 'Wandmodus starten',
  'Leave the wall mode to put tiles on this board: press the screen, then the button in the corner.':
    'Beende den Wandmodus, um Kacheln auf dieses Board zu legen: Tipp auf den Bildschirm und dann auf den Knopf in der Ecke.',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'The new arrangement wasn’t saved. {reason}': 'Die neue Anordnung wurde nicht gespeichert. {reason}',
  "The page's arrangement wasn’t saved. {reason}": 'Die Anordnung der Seite wurde nicht gespeichert. {reason}',
  // --- Open registration & Workspace settings ---
  'Arranging the folder “{folder}”': 'Ordner „{folder}“ anordnen',
  'Drag a tile to move it, its corner to resize it.':
    'Zieh eine Kachel, um sie zu verschieben, und ihre Ecke, um ihre Größe zu ändern.',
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
  '{title} is on the board again.': '{title} ist wieder auf dem Board.',
  'Show on the cover': 'Auf der Vorderseite zeigen',
  '{title} is the cover of “{folder}”.': '{title} ist die Vorderseite von „{folder}“.',
  'Let the page make the cover': 'Vorderseite aus den Kacheln machen',
  'The cover of “{folder}” is made of its tiles.': 'Die Vorderseite von „{folder}“ besteht aus seinen Kacheln.',
  'Rename…': 'Umbenennen …',
  'Rename the folder “{folder}”': 'Ordner „{folder}“ umbenennen',
  'The folder is called “{folder}” now.': 'Der Ordner heißt jetzt „{folder}“.',
  'The folder has its cover tile’s name now.': 'Der Ordner heißt jetzt wie seine Vorderseiten-Kachel.',
  'Dissolve folder': 'Ordner auflösen',
  'Dissolve the folder “{folder}”?': 'Ordner „{folder}“ auflösen?',
  'Its tiles go back onto the board, each at a free spot. No tile is removed.': 'Seine Kacheln kommen zurück aufs Board, jede an einen freien Platz. Keine Kachel wird entfernt.',
  'Its chat stays in the list of chats, marked as not on the board.': 'Sein Chat bleibt in der Liste der Chats, markiert als nicht auf dem Board.',
  'The folder “{folder}” is dissolved; its tiles are on the board.': 'Der Ordner „{folder}“ ist aufgelöst; seine Kacheln sind auf dem Board.',
  'A folder can’t go into another folder.': 'Ein Ordner kann nicht in einen anderen Ordner.',
  'Remove {title} for good? Its data is kept for 7 days, and you can bring it back in History.':
    '{title} endgültig entfernen? Die Daten bleiben 7 Tage erhalten, und der Verlauf kann die Kachel zurückholen.',
  'No history yet. It starts with the next change to this board.': 'Noch kein Verlauf. Er beginnt mit der nächsten Änderung dieses Boards.',
} as const satisfies Record<string, string>;
