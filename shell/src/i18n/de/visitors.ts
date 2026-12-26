// Die deutschen Sätze, die nur visitors/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const visitors = {
  // --- A page (visitors/) -----------------------------------------------------------------------
  'The server answered {status}.': 'Der Server hat mit {status} geantwortet.',
  'Your page is off': 'Deine Seite ist aus',
  'No page here': 'Keine Seite hier',
  'There is no page here': 'Hier gibt es keine Seite',
  'This address has no page, or its owner switched it off.': 'Unter dieser Adresse gibt es keine Seite, oder ihr Besitzer hat sie ausgeschaltet.',
  'Too many requests': 'Zu viele Anfragen',
  'Wait a minute, then try again.': 'Warte eine Minute und versuch es dann nochmal.',
  'Nothing here yet': 'Hier ist noch nichts',
  'Put a tile on your page from its share dialog.': 'Leg eine Kachel über ihren Teilen-Dialog auf deine Seite.',
  '{name} has not put anything on this page yet.': '{name} hat noch nichts auf diese Seite gelegt.',
  "{name}'s page": 'Seite von {name}',
  'Back to your board': 'Zurück zu deinem Board',
  'This page stands for a thing, managed by people on this server':
    'Diese Seite steht für eine Sache und wird von Leuten auf diesem Server verwaltet',
  'Made by a user of {app}': 'Erstellt von jemandem auf {app}',
  'Nobody else can see it: to everyone else, this address has no page.':
    'Niemand sonst kann sie sehen: Für alle anderen gibt es unter dieser Adresse keine Seite.',
  '{n} tile is marked “On my page” and waits there.|{n} tiles are marked “On my page” and wait there.':
    '{n} Kachel ist als „Auf meiner Seite“ markiert und wartet dort.|{n} Kacheln sind als „Auf meiner Seite“ markiert und warten dort.',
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
  'Explore is not on here': 'Entdecken ist hier nicht eingeschaltet',
  'This server does not list its pages.': 'Dieser Server listet seine Seiten nicht auf.',
  'Pages of this server whose owners chose to be listed here.': 'Seiten dieses Servers, deren Besitzer hier aufgeführt werden möchten.',
  'No pages listed yet': 'Noch keine Seiten aufgeführt',
} as const satisfies Record<string, string>;
