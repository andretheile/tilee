// Die deutschen Sätze, die nur visitors/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const visitors = {
  // --- A page (visitors/) -----------------------------------------------------------------------
  'The server answered {status}.': 'Der Server hat mit {status} geantwortet.',
  'Your page is off': 'Deine Seite ist aus',
  'No page here': 'Keine Seite hier',
  'There’s no page at this address': 'Unter dieser Adresse gibt es keine Seite',
  'Perhaps its owner switched it off.': 'Vielleicht hat ihr Besitzer sie ausgeschaltet.',
  'To the front page': 'Zur Startseite',
  'Too many requests': 'Zu viele Anfragen',
  'Wait a minute, then try again.': 'Warte eine Minute und versuch es dann noch einmal.',
  'Nothing here yet': 'Hier ist noch nichts',
  'Put a tile on your page from its share dialog.': 'Leg eine Kachel über ihren Teilen-Dialog auf deine Seite.',
  '{name} hasn’t put anything on this page yet.': '{name} hat noch nichts auf diese Seite gelegt.',
  "{name}'s page": 'Seite von {name}',
  'Back to your board': 'Zurück zu deinem Board',
  'This page belongs to a project or a thing. People on this server look after it.':
    'Diese Seite gehört zu einem Projekt oder einer Sache. Leute auf diesem Server kümmern sich darum.',
  'Made by a user of {app}': 'Erstellt von jemandem auf {app}',
  'Only you can see it. To everyone else, there is no page at this address.':
    'Niemand sonst kann sie sehen: Für alle anderen gibt es unter dieser Adresse keine Seite.',
  '{n} tile is marked “On my page” and will show once the page is on.|{n} tiles are marked “On my page” and will show once the page is on.':
    '{n} Kachel ist mit „Auf meiner Seite“ markiert und erscheint, sobald die Seite eingeschaltet ist.|{n} Kacheln sind mit „Auf meiner Seite“ markiert und erscheinen, sobald die Seite eingeschaltet ist.',
  'Open page settings': 'Seiteneinstellungen öffnen',
  'View your page as': 'Deine Seite ansehen als',
  'You see your page as {who} would see it.': 'Du siehst deine Seite so, wie {who} sie sehen würde.',
  'View as': 'Ansehen als',
  Anyone: 'Alle',
  'Anyone signed in here': 'Alle, die hier angemeldet sind',
  'People on {list}': 'Leute auf {list}',
  '{title}, by {name}': '{title}, von {name}',
  '{title}, by {name} (@{handle})': '{title}, von {name} (@{handle})',
  // --- A public link (visitors/) --------------------------------------------------------------
  'Shared tile': 'Geteilte Kachel',
  'Its owner may have stopped sharing it. Ask them for a new link.':
    'Vielleicht wird es nicht mehr geteilt. Bitte die Person, die es geteilt hat, um einen neuen Link.',
  'Shared by {name}, a user of {app}': 'Geteilt von {name}, auf {app}',
  // --- Explore (visitors/) -----------------------------------------------------------------------
  Explore: 'Entdecken',
  'Explore is switched off on this server': 'Entdecken ist auf diesem Server ausgeschaltet',
  'This server doesn’t list its pages.': 'Dieser Server listet seine Seiten nicht auf.',
  'Pages on this server whose owners want to be found.': 'Seiten auf diesem Server, deren Besitzer gefunden werden wollen.',
  'No pages listed yet': 'Noch keine Seiten aufgeführt',
} as const satisfies Record<string, string>;
