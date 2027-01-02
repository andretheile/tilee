// Die deutschen Sätze, die nur visitors/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const visitors = {
  // --- A page (visitors/) -----------------------------------------------------------------------
  'The server answered with {status}.': 'Der Server hat mit {status} geantwortet.',
  'Your page is off': 'Deine Seite ist aus',
  'No page here': 'Keine Seite hier',
  'There’s no page at this address': 'Unter dieser Adresse gibt es keine Seite',
  'Its owner may have switched it off.': 'Vielleicht hat ihr Besitzer sie ausgeschaltet.',
  'To the front page': 'Zur Startseite',
  'Too many requests': 'Zu viele Anfragen',
  'Wait a minute, then try again.': 'Warte eine Minute und versuch es dann noch einmal.',
  'Nothing here yet': 'Hier ist noch nichts',
  'To put a tile on your page, open its share window.': 'Leg eine Kachel über ihren Teilen-Dialog auf deine Seite.',
  '{name} hasn’t put anything on this page yet.': '{name} hat noch nichts auf diese Seite gelegt.',
  "{name}'s page": 'Seite von {name}',
  'Back to your board': 'Zurück zu deinem Board',
  'This page belongs to a project or a thing. People on this server look after it.':
    'Diese Seite gehört zu einem Projekt oder einer Sache. Leute auf diesem Server kümmern sich darum.',
  'Made by someone on {app}': 'Erstellt von jemandem auf {app}',
  'Only you can see it. For everyone else, there’s no page at this address.':
    'Nur du siehst sie. Für alle anderen gibt es unter dieser Adresse keine Seite.',
  '{n} tile is set to show on your page. It appears when you switch the page on.|{n} tiles are set to show on your page. They appear when you switch the page on.':
    '{n} Kachel soll auf deine Seite. Sie erscheint, sobald die Seite eingeschaltet ist.|{n} Kacheln sollen auf deine Seite. Sie erscheinen, sobald die Seite eingeschaltet ist.',
  'Open page settings': 'Seiteneinstellungen öffnen',
  'View your page as': 'Deine Seite ansehen als',
  'This is how {who} would see your page.': 'Du siehst deine Seite so, wie {who} sie sehen würde.',
  'View as': 'Ansehen als',
  Anyone: 'Alle',
  'Anyone signed in here': 'Alle, die hier angemeldet sind',
  'People on {list}': 'Leute auf {list}',
  '{title}, by {name}': '{title}, von {name}',
  '{title}, by {name} (@{handle})': '{title}, von {name} (@{handle})',
  // --- A public link (visitors/) --------------------------------------------------------------
  'Shared tile': 'Geteilte Kachel',
  'It may no longer be shared. Ask for a new link.': 'Vielleicht wird es nicht mehr geteilt. Frag nach einem neuen Link.',
  'Shared by {name} on {app}': 'Geteilt von {name}, auf {app}',
  // --- Explore (visitors/) -----------------------------------------------------------------------
  Explore: 'Entdecken',
  'Explore is switched off on this server': 'Entdecken ist auf diesem Server ausgeschaltet',
  'This server doesn’t list its pages.': 'Dieser Server listet seine Seiten nicht auf.',
  'Pages of people on this server who want to be found.': 'Seiten von Leuten auf diesem Server, die gefunden werden wollen.',
  'No pages here yet': 'Noch keine Seiten aufgeführt',
} as const satisfies Record<string, string>;
