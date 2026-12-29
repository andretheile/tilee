// Die deutschen Sätze, die nur talk/ zeigt: der einfache Chat unter /chat. Wie wir schreiben, steht in ../de.ts.

export const talk = {
  // --- Die Liste der Unterhaltungen ---
  Yesterday: 'Gestern',
  'Last 7 days': 'Letzte 7 Tage',
  Earlier: 'Früher',
  'More about “{title}”': 'Mehr zu „{title}“',
  'Name of the conversation': 'Name der Unterhaltung',
  'Delete…': 'Löschen …',
  'Delete this conversation?': 'Diese Unterhaltung löschen?',
  '“{title}” is deleted for good.': '„{title}“ wird endgültig gelöscht.',
  'To the board': 'Zum Board',
  // --- Eine neue Unterhaltung ---
  'Hello {name}, what is it about?': 'Hallo {name}, worum geht’s?',
  'What is it about?': 'Worum geht’s?',
  'This chat only talks: it sees nothing of your board, changes no tiles and does not look on the internet.':
    'Dieser Chat kann nur reden: Er sieht nichts von deinem Board, ändert keine Kacheln und schaut nicht ins Internet.',
  '{model} answers, on a computer of whoever runs this server. They could read along.':
    'Es antwortet {model} auf einem Computer der Person, die diesen Server betreibt. Sie könnte mitlesen.',
  'There is no AI for you here': 'Hier gibt es keine KI für dich',
  'This chat works with the AI of this server, which your account may not use. Whoever runs the server can change that.':
    'Dieser Chat arbeitet mit der KI dieses Servers, und dein Konto darf sie nicht nutzen. Ändern kann das, wer den Server betreibt.',
  // --- Eine Unterhaltung ---
  Conversation: 'Unterhaltung',
  'There is no answer to this yet.': 'Darauf gibt es noch keine Antwort.',
  'Stopped here.': 'Hier gestoppt.',
  'The answer was too long and ends here.': 'Die Antwort war zu lang und endet hier.',
  'The answer broke off here.': 'Hier ist die Antwort abgebrochen.',
  'Answer again': 'Nochmal antworten',
  'Thinking…': 'Denkt nach …',
  'One moment…': 'Einen Moment …',
  // --- Das Eingabefeld ---
  'The computer that answers is switched off or asleep. Your question waits for you to ask it again once it is back.':
    'Der Computer, der antwortet, ist ausgeschaltet oder schläft. Stell deine Frage nochmal, sobald er wieder da ist.',
  'The computer that answers is still fetching its model, which can take an hour. Ask your question after that.':
    'Der Computer, der antwortet, holt noch sein Modell, das kann eine Stunde dauern. Stell deine Frage danach.',
  Message: 'Nachricht',
  'Ask something': 'Frag etwas',
  'Thinks before it answers: better for hard questions, and slower.': 'Denkt nach, bevor es antwortet: besser bei schweren Fragen, dafür langsamer.',
  'Think longer': 'Länger nachdenken',
} as const satisfies Record<string, string>;
