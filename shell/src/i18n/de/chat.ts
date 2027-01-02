// Die deutschen Sätze, die nur chat/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const chat = {
  'Working…': 'Arbeitet …',
  // --- The header: connection, workspace, problems, published board (Chrome) -----------------------
  'AI offline': 'KI offline',
  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'Put this in the tile.': 'Übernimm das in die Kachel.',
  'Put this in the tile {name}.': 'Übernimm das in die Kachel {name}.',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  'Next steps': 'Nächste Schritte',
  // --- Chat: the button, the panel and its tabs ----------------------------------------------------
  'Can’t load the chat. Check your connection or reload the page.':
    'Der Chat konnte nicht geladen werden. Prüf deine Verbindung oder lade die Seite neu.',
  'Chat: {state}': 'Chat: {state}',
  'Answer ready': 'Antwort da',
  'Didn’t work': 'Hat nicht geklappt',
  'A message from a routine': 'Eine Nachricht von einer Routine',
  'Start over with the assistant. Earlier messages stay here.': 'Mit dem Assistenten neu beginnen. Frühere Nachrichten bleiben hier.',
  'Start over with the builder. Earlier messages stay here.': 'Mit dem Builder neu beginnen. Frühere Nachrichten bleiben hier.',
  'Your AI: connect, sign out, or choose who answers': 'Deine KI: verbinden, abmelden oder wählen, wer antwortet',
  'This conversation has grown long, which slows the builder down. Start a new one to speed it up. Earlier messages stay here.':
    'Diese Unterhaltung ist lang, das macht den Builder langsamer. In einer neuen geht es schneller, und die alten Nachrichten bleiben hier.',
  'Close the chat': 'Chat schließen',
  Conversations: 'Unterhaltungen',
  working: 'arbeitet',
  new: 'neu',
  'Conversation with the assistant': 'Unterhaltung mit dem Assistenten',
  'Conversation with the builder': 'Unterhaltung mit dem Builder',
  // --- Chat: the marks at its edge, one per question ----------------------------------------------
  'Your questions': 'Deine Fragen',
  Questions: 'Fragen',
  'Jump to: {title}': 'Springen zu: {title}',
  'Go to the report of “{title}”': 'Zum Bericht der Routine „{title}“',
  Routine: 'Routine',
  'Go to the newest message': 'Zur neuesten Nachricht springen',
  // --- Chat: an empty conversation -----------------------------------------------------------------
  'Ask about your day': 'Frag nach deinem Tag',
  'What is on my list today?': 'Was steht heute auf meiner Liste?',
  'Show the weather in Today until this evening': 'Zeig das Wetter bis heute Abend unter „Heute“',
  'Ask the builder for something': 'Bitte den Builder um etwas',
  // The same, for a board without a workspace.
  'What the builder does': 'Was der Builder tut',
  'It builds and changes your tiles and how your board looks.': 'Er baut und ändert deine Kacheln und wie dein Board aussieht.',
  // --- Chat: messages and runs ---------------------------------------------------------------------
  'What your AI is doing': 'Was deine KI gerade tut',
  'The routine “{title}” is starting…': 'Die Routine „{title}“ startet …',
  '{agent} is starting…': '{agent} startet …',
  'Started by a routine': 'Von einer Routine ausgelöst',
  'Suggestions for your message': 'Vorschläge für deine Nachricht',
  'Attached files': 'Angehängte Dateien',
  'Suggestion for the builder': 'Vorschlag für den Builder',
  'Ask the builder': 'Den Builder fragen',
  'Waiting for your AI': 'Wartet auf deine KI',
  'Internet settings': 'Interneteinstellungen',
  'Another AI…': 'Andere KI …',
  // --- Chat: the state above the input -------------------------------------------------------------
  'To chat, you need an AI of your own. You haven’t connected one yet.':
    'Zum Chatten brauchst du eine eigene KI. Du hast noch keine verbunden.',
  '{agent} is still downloading its model. This can take an hour. After that, you can chat.':
    '{agent} lädt noch sein Modell, das kann eine Stunde dauern. Danach kannst du chatten.',
  'Your AI is offline. You can write to it when it’s back.': 'Deine KI ist offline. Du kannst ihr schreiben, sobald sie wieder da ist.',
  'Checking {agent}. This usually takes a minute or two. Messages you send now will be answered after that.':
    '{agent} wird geprüft, das dauert meist ein bis zwei Minuten. Was du jetzt schreibst, geht danach los.',
  '{agent} is paused until you resume it. Chat and routines wait, but your tiles keep refreshing.':
    '{agent} macht Pause, bis du weitermachst. Chat und Routinen warten, die Kacheln aktualisieren sich weiter.',
  '{agent} is paused until {until}. Chat and routines wait, but your tiles keep refreshing.':
    '{agent} macht Pause bis {until}. Chat und Routinen warten, die Kacheln aktualisieren sich weiter.',
  '{agent} is being signed out because the time you chose ended {when}. Sign in again to continue.':
    '{agent} wird abgemeldet, weil die Zeit, die du gewählt hast, {when} abgelaufen ist. Melde dich neu an, um weiterzumachen.',
  '{agent} was signed out {when} because the time you chose was up.':
    '{agent} wurde {when} abgemeldet, weil die Zeit, die du gewählt hast, vorbei war.',
  'Your sign-in to {agent} has expired.': 'Deine Anmeldung bei {agent} ist abgelaufen.',
  'your AI': 'deine KI',
  // --- Chat: the input and its files ---------------------------------------------------------------
  'Drop files here to attach them': 'Hier ablegen zum Anhängen',
  'Files attached to this message': 'Angehängte Dateien',
  '{percent}% of {size}': '{percent} % von {size}',
  'Sending {name}': '{name} wird gesendet',
  'Attach files': 'Dateien anhängen',
  'Attach files: choose them, drop them on the chat, or paste a picture': 'Dateien anhängen: auswählen, auf den Chat ziehen oder ein Bild einfügen',
  'Files to attach': 'Dateien zum Anhängen',
  'Message to the assistant': 'Nachricht an den Assistenten',
  'Message to the builder': 'Nachricht an den Builder',
  'Getting {agent} ready…': '{agent} wird vorbereitet …',
  'Ask the builder#input': 'Frag den Builder',
  Send: 'Senden',
  'Wait for the files to upload': 'Warte, bis die Dateien hochgeladen sind',
  'First remove the files that couldn’t be attached': 'Entferne zuerst die Dateien, bei denen das Anhängen nicht geklappt hat',
  Speak: 'Sprechen',
  'Stop listening': 'Nicht mehr zuhören',
  'Opening the microphone…': 'Mikrofon wird geöffnet …',
  Listening: 'Hört zu',
  'Listening. Pause to send.': 'Hört zu. Machst du eine Pause, wird gesendet.',
  'Writing it down…': 'Wird aufgeschrieben …',
  'Sending…': 'Wird gesendet …',
  'Waiting for the answer': 'Wartet auf die Antwort',
  'Reading aloud': 'Liest vor',
  'Read answers aloud': 'Antworten vorlesen',
  'Stop talking': 'Gespräch beenden',
  'Allow this page to use your microphone in the browser, then try again.':
    'Erlaube dieser Seite im Browser das Mikrofon und versuch es noch einmal.',
  'This device has no microphone.': 'Dieses Gerät hat kein Mikrofon.',
  'Another program is using your microphone.': 'Ein anderes Programm benutzt gerade dein Mikrofon.',
  '{n} waiting|{n} waiting': '{n} wartet|{n} warten',
  'You can attach up to {max} files per message. One wasn’t attached.|You can attach up to {max} files per message. {n} weren’t attached.':
    'Höchstens {max} Dateien pro Nachricht. Eine wurde nicht angehängt.|Höchstens {max} Dateien pro Nachricht. {n} wurden nicht angehängt.',
  // --- Chat: commands ------------------------------------------------------------------------------
  'Chat commands': 'Chat-Befehle',
  'The board doesn’t know this command. It goes to your AI as you typed it.':
    'Das Board kennt diesen Befehl nicht. Er geht unverändert an deine KI.',
  // --- Chat: why a message did not go --------------------------------------------------------------
  'The server is restarting. Your message will be sent when it’s back.':
    'Der Server startet neu. Deine Nachricht wird gesendet, sobald er wieder da ist.',
  'The server is back. Your message will be sent when your AI is back too.':
    'Der Server ist wieder da. Deine Nachricht wird gesendet, sobald auch deine KI da ist.',
  'Five messages are already waiting. Send this one when your AI has caught up.':
    'Es warten schon fünf Nachrichten. Schick diese, wenn deine KI aufgeholt hat.',
  'Your AI is offline. Send the message again when it’s back.':
    'Deine KI ist offline. Schick die Nachricht noch einmal, sobald sie wieder da ist.',
  'Your AI didn’t wake up, so nothing was sent. Try again in a moment.':
    'Deine KI ließ sich nicht wecken, deshalb wurde nichts gesendet. Versuch es gleich noch einmal.',
  'Your AI is waking up… Then your message will be sent.': 'Deine KI wacht auf … Danach wird deine Nachricht gesendet.',
  'Reconnect {agent} first.': 'Verbinde zuerst {agent} wieder.',
  'A message can have up to {max} characters.': 'Eine Nachricht darf höchstens {max} Zeichen haben.',
  // --- Chat: files (chat/attachments.ts) ----------------------------------------------------------------
  'Your space is full. Free some up before you attach files.': 'Dein Platz ist voll. Schaff Platz, bevor du Dateien anhängst.',
  'Your AI is offline. You can attach files when it’s back.': 'Deine KI ist offline. Dateien kannst du anhängen, sobald sie wieder da ist.',
  'Too large. The limit is {size}.': 'Zu groß. Mehr als {size} geht nicht.',
  'Too many files are already waiting. Send the attached ones first.':
    'Es warten schon zu viele Dateien. Schick erst ab, was angehängt ist.',
  'The upload didn’t finish. Remove it and attach it again.': 'Sie kam nicht vollständig an. Entferne sie und häng sie noch einmal an.',
  'Can’t reach the server. Remove it and attach it again.': 'Der Server ist nicht erreichbar. Entferne sie und häng sie noch einmal an.',
  // --- Settings: Look ------------------------------------------------------------------------------
  'Ask a question or say what to change': 'Frag, oder sag, was sich ändern soll',
  'Board controls': 'Board-Steuerung',
  // --- Settings: Notifications (Channels) --------------------------
  'Sent to you by mail:': 'Dir per Mail geschickt:',
  'Sent to you on Telegram:': 'Dir auf Telegram geschickt:',
  'Sent to your devices:': 'An deine Geräte geschickt:',
  'Written on Telegram': 'Auf Telegram geschrieben',
  // --- Routines: a proposal and what changed -------------------------------------------------------
  'It answers questions about your tiles and your day, and fills things in for you.':
    'Er beantwortet Fragen zu deinen Kacheln und deinem Tag und trägt für dich ein.',
  // --- Open registration & Workspace settings ---
  'Files from your AI': 'Dateien von deiner KI',
  '{name}, removed after 30 days': '{name}, wird nach 30 Tagen entfernt',
  // --- Proposals for everyone, through the server's App at the gallery's host ----------------------------
  // Die Chats von Kacheln, unter dem Reiter des Assistenten.
  'Start over in this tile chat. Earlier messages stay here.': 'In diesem Kachel-Chat neu beginnen. Frühere Nachrichten bleiben hier.',
  '{title} (not on the board)': '{title} (nicht auf dem Board)',
  'Open a chat for {title}': 'Einen Chat für {title} öffnen',
  'Chat about: {title}': 'Chat über: {title}',
  'Chat about': 'Chat über',
  'Whole board': 'Ganzes Board',
  'Remove this tile chat?': 'Diesen Kachel-Chat entfernen?',
  'Remove the chat of {title}? Its messages here are deleted, its answers stop, and your AI forgets it. Its Telegram topic stays, marked as removed. You can delete it there yourself.':
    'Den Chat von {title} entfernen? Seine Nachrichten verschwinden hier, offene Antworten brechen ab, und deine KI vergisst ihn. Sein Thema in Telegram bleibt, als entfernt markiert. Dort kannst du es selbst löschen.',
  'This tile is no longer on your board. If it comes back, its chat continues here.':
    'Diese Kachel ist nicht mehr auf deinem Board. Kommt sie zurück, geht ihr Chat hier weiter.',
  'not on the board': 'nicht auf dem Board',
  'Remove the chat of {title}? Its messages here are deleted, its answers stop, and your AI forgets it.':
    'Den Chat von {title} entfernen? Seine Nachrichten verschwinden, offene Antworten brechen ab, und deine KI vergisst ihn.',
  'Send again': 'Noch einmal senden',
  'Use another AI': 'Andere KI nehmen',
  'Send it again to {agent}. From then on, {agent} answers.': 'Noch einmal an {agent} senden. Ab dann antwortet {agent}.',
  'What the builder changed before that stays.': 'Was der Builder bis dahin geändert hat, bleibt.',
  'Attach the files again before you send. They only went with the first try.':
    'Häng die Dateien noch einmal an, bevor du sendest. Sie gingen nur beim ersten Versuch mit.',
  'Open its topic in Telegram': 'Sein Thema in Telegram öffnen',
  'Remove this tile chat': 'Diesen Kachel-Chat entfernen',
  'Chat of the tile {title}': 'Chat der Kachel {title}',
  'Ask about {title}': 'Frag zu {title}',
  'It keeps what it noted about you. A new chat of this tile will know it too.':
    'Was er sich über dich gemerkt hat, bleibt. Auch ein neuer Chat dieser Kachel kennt es.',
  'It keeps what it noted about you. A new chat of this folder will know it too.':
    'Was er sich über dich gemerkt hat, bleibt. Auch ein neuer Chat dieses Ordners kennt es.',
  'Message in the chat of {title}': 'Nachricht im Chat von {title}',
  '{n} waiting in the assistant’s chats|{n} waiting in the assistant’s chats':
    '{n} wartet in den Chats des Assistenten|{n} warten in den Chats des Assistenten',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'Suggested change to your settings': 'Vorschlag für deine Einstellungen',
  '{setting}, {agent}': '{setting}, {agent}',
  '{setting}: {value}': '{setting}: {value}',
  'Not changed: {settings}': 'Nicht geändert: {settings}',
  'There is a newer suggestion: {settings}': 'Dafür gibt es einen neueren Vorschlag: {settings}',
  'You can’t change this any more.': 'Das lässt sich nicht mehr ändern.',
  'This has changed in the meantime. Take another look.': 'Das hat sich inzwischen geändert. Sieh es dir noch einmal an.',
  'Sent from {app}': 'Gesendet aus {app}',
} as const satisfies Record<string, string>;
