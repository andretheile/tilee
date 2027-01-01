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
  'What do you need, {name}?': 'Hallo {name}, worum geht’s?',
  'What do you need?': 'Worum geht’s?',
  'This chat can only talk. It doesn’t see your board, change tiles or look things up on the internet.':
    'Dieser Chat kann nur reden. Er sieht dein Board nicht, ändert keine Kacheln und schaut nicht im Internet nach.',
  'This chat can only talk. It doesn’t look things up on the internet.': 'Dieser Chat kann nur reden: Er schaut nicht ins Internet.',
  'There is no AI for you here yet': 'Hier gibt es keine KI für dich',
  'Which AI answers here?': 'Welche KI antwortet hier?',
  'Connect a computer with a graphics card, or add a paid model with a key. Everyone here can talk with it then.':
    'Verbinde einen Computer mit Grafikkarte oder nimm ein bezahltes Modell mit einem Schlüssel. Dann können alle hier mit ihr reden.',
  'This chat works with the AI of this server, and your account isn’t allowed to use it. The person who runs the server can change that.':
    'Dieser Chat arbeitet mit der KI dieses Servers, und dein Konto darf sie nicht nutzen. Ändern kann das, wer den Server betreibt.',
  // --- Eine Unterhaltung ---
  Conversation: 'Unterhaltung',
  'No answer yet.': 'Noch keine Antwort.',
  'Stopped here.': 'Hier gestoppt.',
  'The answer was too long, so it stops here.': 'Die Antwort war zu lang und endet hier.',
  'The answer was cut off here.': 'Die Antwort ist hier abgebrochen.',
  'Answer again': 'Noch einmal antworten',
  'Thinking…': 'Denkt nach …',
  'One moment…': 'Einen Moment …',
  // --- Das Eingabefeld ---
  Message: 'Nachricht',
  'Ask something': 'Frag etwas',
  'Thinks before it answers. Better for hard questions, but slower.': 'Denkt nach, bevor es antwortet: besser bei schweren Fragen, dafür langsamer.',
  'Think longer': 'Länger nachdenken',
  'Choose a model': 'Modell wählen',
  'Model: {model}': 'Modell: {model}',
  'You can’t use this model any more.': 'Dieses Modell kannst du nicht mehr benutzen.',
  'Go on with {model}': 'Weiter mit {model}',
} as const satisfies Record<string, string>;
