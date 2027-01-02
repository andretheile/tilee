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
  '“{title}” will be deleted for good.': '„{title}“ wird endgültig gelöscht.',
  'To the board': 'Zum Board',
  // --- Eine neue Unterhaltung ---
  'What do you need, {name}?': 'Hallo {name}, worum geht’s?',
  'What do you need?': 'Worum geht’s?',
  'This chat can only talk. It can’t see your board, change tiles or search the web.':
    'Dieser Chat kann nur reden. Er sieht dein Board nicht, ändert keine Kacheln und sucht nicht im Internet.',
  'This chat can only talk. It can’t search the web.': 'Dieser Chat kann nur reden. Er sucht nicht im Internet.',
  'There is no AI for you here yet': 'Hier gibt es keine KI für dich',
  'Which AI answers here?': 'Welche KI antwortet hier?',
  'You’re an admin, so you can set this up. Connect a computer with a graphics card, or add a paid model. Then everyone here can chat with it.':
    'Du bist Admin und kannst das einrichten. Verbinde einen Computer mit Grafikkarte oder füge ein bezahltes Modell hinzu. Dann können alle hier damit chatten.',
  'Your account isn’t allowed to use this server’s AI. Only an admin can change that.':
    'Dein Konto darf die KI dieses Servers nicht nutzen. Ändern kann das nur ein Admin.',
  // --- Eine Unterhaltung ---
  Conversation: 'Unterhaltung',
  'No answer yet.': 'Noch keine Antwort.',
  'Stopped here.': 'Hier gestoppt.',
  'The answer got too long and stops here.': 'Die Antwort war zu lang und endet hier.',
  'The answer was cut off here.': 'Die Antwort ist hier abgebrochen.',
  'Answer again': 'Noch einmal antworten',
  'Thinking…': 'Denkt nach …',
  'One moment…': 'Einen Moment …',
  // --- Das Eingabefeld ---
  Message: 'Nachricht',
  'Ask something': 'Frag etwas',
  'Thinks first. Better for hard questions, but slower.': 'Denkt erst nach. Besser bei schweren Fragen, aber langsamer.',
  'Think longer': 'Länger nachdenken',
  'Choose a model': 'Modell wählen',
  'Model: {model}': 'Modell: {model}',
  'You can’t use this model any more.': 'Dieses Modell kannst du nicht mehr benutzen.',
  'Continue with {model}': 'Weiter mit {model}',
} as const satisfies Record<string, string>;
