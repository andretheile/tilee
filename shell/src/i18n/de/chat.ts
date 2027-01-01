// Die deutschen Sätze, die nur chat/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const chat = {
  'Working…': 'Arbeitet …',
  // --- The header: connection, workspace, problems, published board (Chrome) -----------------------
  'AI offline': 'KI offline',
  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'Take this into the tile.': 'Übernimm das in die Kachel.',
  'Take this into the tile {name}.': 'Übernimm das in die Kachel {name}.',
  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  'Next steps': 'Nächste Schritte',
  // --- Chat: the button, the panel and its tabs ----------------------------------------------------
  'The chat couldn’t be loaded. Check your connection, or reload the page.': 'Der Chat konnte nicht geladen werden. Prüf deine Verbindung oder lade die Seite neu.',
  'Chat: {state}': 'Chat: {state}',
  'Answer ready': 'Antwort da',
  'Didn’t work': 'Hat nicht geklappt',
  'A message from a routine': 'Eine Nachricht von einer Routine',
  'New conversation with the assistant: it starts fresh; earlier messages stay here':
    'Neue Unterhaltung mit dem Assistenten: Sie beginnt von vorn, frühere Nachrichten bleiben hier',
  'New conversation with the builder: it starts fresh; earlier messages stay here':
    'Neue Unterhaltung mit dem Builder: Sie beginnt von vorn, frühere Nachrichten bleiben hier',
  'Your AI: connect, sign out, or choose who answers': 'Deine KI: verbinden, abmelden oder wählen, wer antwortet',
  'This is a long conversation, so each step takes the builder longer. A new one starts fresh. Earlier messages stay here.':
    'Diese Unterhaltung ist lang geworden, deshalb braucht der Builder für jeden Schritt länger. Eine neue beginnt von vorn, frühere Nachrichten bleiben hier.',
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
  'Jump to the routine’s report: {title}': 'Springen zum Bericht der Routine: {title}',
  Routine: 'Routine',
  'Jump to the newest message': 'Zur neuesten Nachricht springen',
  // --- Chat: an empty conversation -----------------------------------------------------------------
  'Ask about your day': 'Frag nach deinem Tag',
  'What is on my list today?': 'Was steht heute auf meiner Liste?',
  'Put the weather into Today until tonight': 'Zeig das Wetter bis heute Abend unter „Heute“',
  'Ask the builder for something': 'Bitte den Builder um etwas',
  // The same, for a board without a workspace.
  'What the builder does': 'Was der Builder tut',
  'It builds and changes your tiles and how your board looks.': 'Er baut und ändert deine Kacheln und wie dein Board aussieht.',
  // --- Chat: messages and runs ---------------------------------------------------------------------
  'What your AI is doing': 'Was deine KI gerade tut',
  'The routine “{title}” is starting…': 'Die Routine „{title}“ startet …',
  '{agent} is starting…': '{agent} startet …',
  'A routine ran this by itself': 'Eine Routine hat das von selbst ausgeführt',
  'Suggestions: put one into your message': 'Vorschläge: Übernimm einen in deine Nachricht',
  'Attached files': 'Angehängte Dateien',
  'Suggestion for the builder': 'Vorschlag für den Builder',
  'Ask the builder': 'Den Builder fragen',
  'Waiting for your AI': 'Wartet auf deine KI',
  'Internet settings': 'Interneteinstellungen',
  'Another AI…': 'Andere KI …',
  // --- Chat: the state above the input -------------------------------------------------------------
  "The chat works with your own AI, and you haven't connected one yet.": 'Der Chat arbeitet mit deiner eigenen KI, und du hast noch keine verbunden.',
  '{agent} is still downloading its model, which can take an hour. You can chat after that.':
    '{agent} lädt noch sein Modell, das kann eine Stunde dauern. Danach kannst du chatten.',
  'Your AI is offline. You can send messages once it is back.':
    'Deine KI ist offline. Nachrichten lassen sich senden, sobald sie wieder da ist.',
  '{agent} is being checked, which usually takes a minute or two. Messages you send now are answered after that.':
    '{agent} wird geprüft. Nachrichten, die du jetzt sendest, warten, bis die Prüfung fertig ist, meist ein bis zwei Minuten.',
  'You paused {agent}. The chat and routines wait until you resume it. Refresh scripts keep running.':
    '{agent} ist pausiert, bis du weitermachst. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  '{agent} is paused until {until}. The chat and routines wait. Refresh scripts keep running.':
    '{agent} ist pausiert bis {until}. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  'The time you chose for {agent} was up {when}, so it is being signed out. To continue, sign in again.':
    'Die Zeit, die du für {agent} gewählt hast, ist {when} abgelaufen, deshalb wird {agent} abgemeldet. Melde dich neu an, um weiterzumachen.',
  '{agent} was signed out {when}, when the time you chose was up.': '{agent} wurde {when} abgemeldet, als die von dir gewählte Zeit abgelaufen war.',
  'Your sign-in to {agent} has expired.': 'Deine Anmeldung bei {agent} ist abgelaufen.',
  'your AI': 'deine KI',
  // --- Chat: the input and its files ---------------------------------------------------------------
  'Drop to attach to your message': 'Hier ablegen, um es an deine Nachricht anzuhängen',
  'Files attached to the message': 'An die Nachricht angehängte Dateien',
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
  'Waiting for the files to arrive': 'Warte, bis die Dateien angekommen sind',
  'Remove the files that couldn’t be attached first': 'Entferne zuerst die Dateien, die sich nicht anhängen ließen',
  Speak: 'Sprechen',
  'Stop listening': 'Nicht mehr zuhören',
  'Opening the microphone…': 'Mikrofon wird geöffnet …',
  Listening: 'Hört zu',
  'Listening. A pause sends it.': 'Hört zu. Eine Pause sendet es.',
  'Writing it down…': 'Wird aufgeschrieben …',
  'Sending…': 'Wird gesendet …',
  'Waiting for the answer': 'Wartet auf die Antwort',
  'Reading aloud': 'Liest vor',
  'Read answers aloud': 'Antworten vorlesen',
  'Stop talking': 'Gespräch beenden',
  'This page may not use your microphone. Allow it in the browser, then try again.': 'Diese Seite darf dein Mikrofon nicht benutzen. Erlaube es im Browser und versuch es dann noch einmal.',
  'This device has no microphone.': 'Dieses Gerät hat kein Mikrofon.',
  'Another program is using your microphone.': 'Ein anderes Programm benutzt gerade dein Mikrofon.',
  '{n} waiting|{n} waiting': '{n} wartet|{n} warten',
  'At most {max} files per message: one wasn’t attached.|At most {max} files per message: {n} weren’t attached.':
    'Höchstens {max} Dateien pro Nachricht: Eine wurde nicht angehängt.|Höchstens {max} Dateien pro Nachricht: {n} wurden nicht angehängt.',
  // --- Chat: commands ------------------------------------------------------------------------------
  'Chat commands': 'Chat-Befehle',
  'This isn’t a board command, so it goes to your AI as it is.': 'Kein Board-Befehl: Er geht so, wie er ist, an deine KI.',
  // --- Chat: why a message did not go --------------------------------------------------------------
  'The server is restarting. Your message hasn’t been sent yet. It goes out as soon as the server is back.':
    'Der Server startet neu. Deine Nachricht ist noch nicht gesendet, sie geht los, sobald der Server wieder da ist.',
  'The server is back. Your message goes out as soon as your AI is back too.':
    'Der Server ist wieder da. Deine Nachricht geht los, sobald auch deine KI wieder da ist.',
  'Five messages are already waiting. Send this one when your AI has caught up.':
    'Es warten schon fünf Nachrichten. Schick diese ab, wenn deine KI aufgeholt hat.',
  'Your AI is offline. Send the message again once it is back.':
    'Deine KI ist offline. Schick die Nachricht noch einmal, sobald sie wieder da ist.',
  'Your AI couldn’t be woken, so your message wasn’t sent. Try again in a moment.':
    'Deine KI konnte nicht geweckt werden, deshalb wurde deine Nachricht nicht gesendet. Versuch es gleich noch einmal.',
  'Waiting for your AI… Your message goes as soon as it is awake.': 'Warte auf deine KI … Deine Nachricht geht los, sobald sie wach ist.',
  'Connect {agent} again first.': 'Verbinde zuerst {agent} wieder.',
  'A message may have at most {max} characters.': 'Eine Nachricht darf höchstens {max} Zeichen haben.',
  // --- Chat: files (chat/attachments.ts) ----------------------------------------------------------------
  'Your space for files and the database is full. Make room before you attach files.':
    'Dein Platz für Dateien und Datenbank ist voll. Schaff Platz, bevor du Dateien anhängst.',
  'Your AI is offline. You can attach files once it is back.':
    'Deine KI ist offline. Dateien lassen sich anhängen, sobald sie wieder da ist.',
  'Larger than {size}, so it can’t be attached.': 'Größer als {size}, deshalb lässt sie sich nicht anhängen.',
  'Too many files are waiting already. Send what is attached first.':
    'Es warten schon zu viele Dateien. Schick zuerst ab, was angehängt ist.',
  'It didn’t upload completely. Remove it and attach it again.': 'Sie ist nicht vollständig angekommen. Entferne sie und häng sie noch einmal an.',
  'It couldn’t be sent: can\'t reach the server. Remove it and attach it again.':
    'Sie konnte nicht gesendet werden: Der Server ist nicht erreichbar. Entferne sie und häng sie noch einmal an.',
  // --- Settings: Look ------------------------------------------------------------------------------
  'Ask, or say what to change': 'Frag, oder sag, was sich ändern soll',
  'Board controls': 'Board-Steuerung',
  // --- Settings: Notifications (Channels) --------------------------
  'Sent to you by mail:': 'Dir per Mail geschickt:',
  'Sent to you on Telegram:': 'Dir auf Telegram geschickt:',
  'Sent to your devices:': 'An deine Geräte geschickt:',
  'Written on Telegram': 'Auf Telegram geschrieben',
  // --- Routines: a proposal and what changed -------------------------------------------------------
  'It answers questions about your tiles and your day, and changes what is in them.':
    'Er beantwortet Fragen zu deinen Kacheln und deinem Tag und ändert, was darin steht.',
  // --- Open registration & Workspace settings ---
  'Files from your AI': 'Dateien von deiner KI',
  '{name} — removed after 30 days': '{name} — nach 30 Tagen entfernt',
  // --- Proposals for everyone, through the server's App at the gallery's host ----------------------------
  // Die Chats von Kacheln, unter dem Reiter des Assistenten.
  'New conversation in this tile chat: it starts fresh; earlier messages stay here':
    'Neue Unterhaltung in diesem Kachel-Chat: Sie beginnt von vorn, frühere Nachrichten bleiben hier',
  '{title} (not on the board)': '{title} (nicht auf dem Board)',
  'Open a chat for {title}': 'Einen Chat für {title} öffnen',
  'Chat about: {title}': 'Chat über: {title}',
  'Chat about': 'Chat über',
  'Whole board': 'Ganzes Board',
  'Remove this tile chat?': 'Diesen Kachel-Chat entfernen?',
  'Remove the chat of {title}? Its messages here are deleted, its answers stop, and your AI forgets it. Its Telegram topic stays, marked as removed. You can delete it there.':
    'Den Chat von {title} entfernen? Seine Nachrichten hier und seine wartenden und laufenden Antworten enden, und deine KI vergisst ihn; sein Thema in Telegram bleibt, als entfernt gekennzeichnet, und du kannst es dort löschen, wenn du möchtest.',
  'This tile is no longer on your board. Its chat stays. If the tile comes back, the chat continues here.':
    'Diese Kachel ist nicht mehr auf deinem Board. Ihr Chat bleibt; kommt die Kachel zurück, geht er hier weiter.',
  'not on the board': 'nicht auf dem Board',
  'Remove the chat of {title}? Its messages here are deleted, its answers stop, and your AI forgets it.':
    'Den Chat von {title} entfernen? Seine Nachrichten hier und seine wartenden und laufenden Antworten enden, und deine KI vergisst ihn.',
  Keep: 'Behalten',
  'Send again': 'Noch einmal senden',
  'Use another AI': 'Andere KI nehmen',
  'Sends it again to {agent}, which answers from now on': 'Sendet es noch einmal an {agent}; ab dann antwortet {agent}',
  'Anything the builder had already changed is still there.': 'Was der Builder bis dahin geändert hatte, ist noch da.',
  'The files were sent with the first try. Attach them again, then send.': 'Die Dateien gingen mit dem ersten Versuch mit. Hänge sie noch einmal an und sende dann.',
  'Open its topic in Telegram': 'Sein Thema in Telegram öffnen',
  'Remove this tile chat': 'Diesen Kachel-Chat entfernen',
  'Chat of the tile {title}': 'Chat der Kachel {title}',
  'Ask about {title}': 'Frag zu {title}',
  'What it noted about you stays. A new chat of this tile will know it.': 'Was er sich über dich notiert hat, bleibt. Ein neuer Chat dieser Kachel kennt es.',
  'What it noted about you stays. A new chat of this folder will know it.': 'Was er sich über dich notiert hat, bleibt. Ein neuer Chat dieses Ordners kennt es.',
  'Message in the chat of {title}': 'Nachricht im Chat von {title}',
  '{n} waiting in the assistant’s chats (the board’s and the tile chats)|{n} waiting in the assistant’s chats (the board’s and the tile chats)':
    '{n} wartet in den Chats des Assistenten (dem des Boards und den Kachel-Chats)|{n} warten in den Chats des Assistenten (dem des Boards und den Kachel-Chats)',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  'Proposed change of your settings': 'Vorgeschlagene Änderung deiner Einstellungen',
  '{setting}, {agent}': '{setting}, {agent}',
  '{setting}: {value}': '{setting}: {value}',
  'Not changed: {settings}': 'Nicht geändert: {settings}',
  'There is a newer suggestion: {settings}': 'Dafür gibt es einen neueren Vorschlag: {settings}',
  'This can no longer be changed.': 'Das lässt sich nicht mehr ändern.',
  'This has changed. Look at it again.': 'Das hat sich inzwischen geändert. Sieh es dir noch einmal an.',
  'Sent from {app}': 'Gesendet aus {app}',
} as const satisfies Record<string, string>;
