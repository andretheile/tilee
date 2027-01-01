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
  'This chat only talks: it does not look on the internet.': 'Dieser Chat kann nur reden: Er schaut nicht ins Internet.',
  'There is no AI for you here': 'Hier gibt es keine KI für dich',
  'Which AI answers here?': 'Welche KI antwortet hier?',
  'Connect a computer with a graphics card, or add a paid model with a key. Everyone here can talk with it then.':
    'Verbinde einen Computer mit Grafikkarte oder nimm ein bezahltes Modell mit einem Schlüssel. Dann können alle hier mit ihr reden.',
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
  Message: 'Nachricht',
  'Ask something': 'Frag etwas',
  'Thinks before it answers: better for hard questions, and slower.': 'Denkt nach, bevor es antwortet: besser bei schweren Fragen, dafür langsamer.',
  'Think longer': 'Länger nachdenken',
  'Choose a model': 'Modell wählen',
  'Model: {model}': 'Modell: {model}',
  'This model is not there for you any longer.': 'Dieses Modell ist nicht mehr für dich da.',
  'Go on with {model}': 'Weiter mit {model}',
} as const satisfies Record<string, string>;
