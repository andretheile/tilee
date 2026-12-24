// Der deutsche Katalog der Seite. Links steht der englische Satz, wie die
// Seite ihn zeigt, rechts der deutsche. Der Besitzer liest und korrigiert hier; geändert wird nur die
// rechte Seite. {name} ist ein Platz für einen Wert und bleibt, wie er ist. "Einzahl|Mehrzahl" sind
// die zwei Formen eines Satzes mit einer Zahl ({n}). Ein Schlüssel mit "#…" am Ende ist dasselbe
// englische Wort an einer Stelle, an der es auf Deutsch anders heißt.
//
// Wir sprechen die Person mit "du" an: kurz, freundlich, ohne Behördendeutsch. Namen von Agenten
// und Produkten (Claude Code, Codex, Gemini CLI, Grok Build, GitHub Copilot CLI, Antigravity) und
// APP_NAME bleiben, wie sie sind. Anführungszeichen „so“, Auslassungspunkte mit Leerzeichen davor
// („Wird geladen …“), Knöpfe im Infinitiv („Speichern“), Anweisungen im Imperativ („Wähle …“).
//
// Ganz oben stehen kurze Wörter, die auf vielen Bildschirmen vorkommen; danach folgt der Katalog
// Bildschirm für Bildschirm: Anmelden und Einladung, Teilen und Seiten, das Board, der Chat und die
// Agenten, die Einstellungen, Routinen, Einladungen und der erste Besuch, zuletzt die Meldungen.
//
// Glossar: ein deutsches Wort für eine Sache, überall.
//   board            Board (das Board)
//   tile             Kachel (die Kachel, die Kacheln; intern teils noch widget)
//   routine          Routine
//   rule             Regel (was passen muss: „What must fit“)
//   builder          Builder (der Builder; die Unterhaltung, die Kacheln baut)
//   assistant        Assistent
//   agent            Agent (der Agent, die Agenten)
//   workspace        Arbeitsbereich
//   runner           Runner
//   page Seite ("deine Seite"); page account: Seitenkonto
//   share / shared   teilen / geteilt; "Share" (Knopf): Teilen; shared with me: mit mir geteilt
//   public link      öffentlicher Link
//   list (audience)  Liste
//   secret           Schlüssel (der Schlüssel); mehrere: Schlüssel und Passwörter
//   job              Job (der Job)
//   invitation       Einladung; invite (verb): einladen
//   Check (button)   Prüfen; a check: Prüfung
//   Connect (button) Verbinden; a connection: Verbindung
//   sign in / out    anmelden / abmelden; sign-in: Anmeldung; signed in: angemeldet
//   handle           Benutzername
//   account          Konto
//   administrator    Admin
//   settings         Einstellungen
//   Look             Aussehen
//   history          Verlauf
//   arrange          Anordnen
//   draft            Entwurf; publish: veröffentlichen
//   pin              anheften
//   run (of an agent) Lauf (die Läufe)
//   conversation     Unterhaltung; chat: Chat; message: Nachricht
//   notice           Hinweis; suggestion: Vorschlag; proposal: Vorschlag
//   allow / approve  erlauben / freigeben
//   internet levels  aus, suchen, Seiten, offen
//   time zone        Zeitzone
//   file space       Dateispeicher; allowance: Kontingent
//   database         Datenbank; table: Tabelle; row: Zeile
//   the hub          der Server
//   gallery          Galerie; explore: Entdecken
//   Cancel, Save, Delete, Close, Remove, Edit, Done, Back, Try again
//                    Abbrechen, Speichern, Löschen, Schließen, Entfernen, Bearbeiten, Fertig,
//                    Zurück, Nochmal versuchen

export const de = {
  // --- Everywhere: buttons and words on many screens -----------------------------------------------
  Add: 'Hinzufügen',
  'Any page': 'Jede Webseite',
  Arrange: 'Anordnen',
  Assistant: 'Assistent',
  'Back to your own board': 'Zurück zu deinem eigenen Board',
  Builder: 'Builder',
  Cancel: 'Abbrechen',
  'Cancel sign-in': 'Anmeldung abbrechen',
  Close: 'Schließen',
  'Connect your AI first.': 'Verbinde zuerst deine KI.',
  Continue: 'Weiter',
  Copied: 'Kopiert',
  Copy: 'Kopieren',
  Database: 'Datenbank',
  Delete: 'Löschen',
  Dismiss: 'Ausblenden',
  Done: 'Fertig',
  Handle: 'Benutzername',
  Internet: 'Internet',
  Accounts: 'Konten',
  'New accounts': 'Neue Konten',
  'Keep it': 'Behalten',
  'Loading…': 'Wird geladen …',
  Look: 'Aussehen',
  Name: 'Name',
  'Not run yet': 'Noch nicht gelaufen',
  'Not shared with you': 'Nicht mit dir geteilt',
  Page: 'Seite',
  'Page accounts': 'Seitenkonten',
  'Public link': 'Öffentlicher Link',
  'Put on my board': 'Auf mein Board',
  Reload: 'Neu laden',
  Revoke: 'Widerrufen',
  Routines: 'Routinen',
  Save: 'Speichern',
  'Search and your sites': 'Suchen und deine Websites',
  Secrets: 'Schlüssel und Passwörter',
  Settings: 'Einstellungen',
  'Shared with me': 'Mit mir geteilt',
  'Sign in': 'Anmelden',
  'Sign in to your agent again first.': 'Melde dich zuerst wieder bei deinem Agenten an.',
  'Start sign-in': 'Anmeldung starten',
  'Stay signed in': 'Angemeldet bleiben',
  Stop: 'Stoppen',
  'Stopping…': 'Wird gestoppt …',
  'Working…': 'Arbeitet …',
  Details: 'Details',
  'This tile stopped': 'Diese Kachel ist stehen geblieben',
  'Try again': 'Nochmal versuchen',
  'Your board': 'Dein Board',
  'Your workspace is offline': 'Dein Arbeitsbereich ist offline',

  // --- Signing in, the invitation page, a new password (Account.tsx) -------------------------------
  'to your board': 'bei deinem Board',
  'Your account @{handle} was deleted.': 'Dein Konto @{handle} wurde gelöscht.',
  Password: 'Passwort',
  'There is no sign-up here. To join, ask the person who runs this board for an invite.':
    'Registrieren kannst du dich hier nicht. Wenn du mitmachen möchtest, bitte die Person, die dieses Board betreibt, um eine Einladung.',
  'Go to sign in': 'Zur Anmeldung',
  'At least {n} characters.': 'Mindestens {n} Zeichen.',
  'Checking your invitation…': 'Deine Einladung wird geprüft …',
  'Something went wrong': 'Da ist etwas schiefgelaufen',
  "This invitation doesn't work": 'Diese Einladung funktioniert nicht',
  'It may have been used already, withdrawn, or it ran out. Ask the person who sent it for a new one.':
    'Vielleicht wurde sie schon benutzt oder zurückgezogen, oder sie ist abgelaufen. Bitte die Person, die sie dir geschickt hat, um eine neue.',
  "You're invited": 'Du bist eingeladen',
  'Choose your name, your handle and a password. Your board is yours alone until you share something.':
    'Wähle deinen Namen, deinen Benutzernamen und ein Passwort. Dein Board gehört dir allein, bis du etwas teilst.',
  'Choose your name and your handle. Your board is yours alone until you share something.':
    'Wähle deinen Namen und deinen Benutzernamen. Dein Board gehört dir allein, bis du etwas teilst.',
  'Your name': 'Dein Name',
  'People you share with see it. Up to 40 characters, without “@” or brackets.':
    'Alle, mit denen du teilst, sehen ihn. Bis zu 40 Zeichen, ohne „@“ und Klammern.',
  'Your handle': 'Dein Benutzername',
  'Set by your invitation. Your public name here, in the address of your page and next to everything you share.':
    'Von deiner Einladung festgelegt. Dein öffentlicher Name hier: in der Adresse deiner Seite und neben allem, was du teilst.',
  "Your public name here, in the address of your page and next to everything you share. Lowercase letters, digits, - and _. It can't be changed later.":
    'Dein öffentlicher Name hier: in der Adresse deiner Seite und neben allem, was du teilst. Kleinbuchstaben, Ziffern, - und _. Du kannst ihn später nicht mehr ändern.',
  "At least 10 characters. You'll sign in with your handle and this password.":
    'Mindestens 10 Zeichen. Du meldest dich mit deinem Benutzernamen und diesem Passwort an.',
  'Create my board': 'Mein Board anlegen',
  'Checking your link…': 'Dein Link wird geprüft …',
  "This link doesn't work": 'Dieser Link funktioniert nicht',
  'It may have been used already, or it expired. Ask for a new one.':
    'Vielleicht wurde er schon benutzt, oder er ist abgelaufen. Bitte um einen neuen.',
  'Set a new password': 'Neues Passwort festlegen',
  'for {handle}. You will be signed out everywhere else.': 'für {handle}. Überall sonst wirst du abgemeldet.',
  'New password': 'Neues Passwort',
  'Set password and sign in': 'Passwort festlegen und anmelden',
  // The panel beside the card (AuthLayout).
  'Small apps for you and the people around you, built by your own AI.': 'Kleine Apps für dich und die Menschen um dich herum, gebaut von deiner eigenen KI.',
  'Bins go out tonight, and it’s Grandma’s birthday on Saturday.': 'Heute Abend muss der Müll raus, und am Samstag hat Oma Geburtstag.',
  'To-do': 'Aufgaben',
  'Call the landlord': 'Vermieterin anrufen',
  'Book the train': 'Zug buchen',
  'Buy a birthday card': 'Geburtstagskarte kaufen',
  Weather: 'Wetter',
  Sunny: 'Sonnig',
  'Trip to Lisbon': 'Reise nach Lissabon',
  'days to go': 'Tage noch',
  'Source on GitHub': 'Quellcode auf GitHub',
  'Gallery on GitHub': 'Galerie auf GitHub',
  // On the help's page "Who can read what", under the program that watches over the server.
  'Everything such a program can learn': 'Alles, was so ein Programm erfahren kann',

  // --- Errors of signing in and of an invitation (Account.tsx) -------------------------------------
  'The server is restarting. Try again in a moment.': 'Der Server startet gerade neu. Versuch es gleich nochmal.',
  'Too many attempts from here. Wait 15 minutes, then try again.': 'Zu viele Versuche von hier. Warte 15 Minuten und versuch es dann nochmal.',
  'The server is busy checking other sign-ins. Try again in a moment.': 'Der Server prüft gerade andere Anmeldungen. Versuch es gleich nochmal.',
  'That handle is taken. Pick another one.': 'Dieser Benutzername ist schon vergeben. Such dir einen anderen aus.',
  'This invite is for a different handle.': 'Diese Einladung gilt für einen anderen Benutzernamen.',
  "New boards can't be made on this server right now. Ask the person who sent you the link.":
    'Auf diesem Server können gerade keine neuen Boards angelegt werden. Frag die Person, die dir den Link geschickt hat.',
  "There's no room for a new board on this server right now. Ask the person who sent you the link.":
    'Auf diesem Server ist gerade kein Platz für ein neues Board. Frag die Person, die dir den Link geschickt hat.',
  'The password must have at least {n} characters.': 'Das Passwort muss mindestens {n} Zeichen haben.',

  // --- The account menu and the settings' entries (Account.tsx, settings-entries.ts) ---------------
  Account: 'Konto',
  'Account: {name}': 'Konto: {name}',
  'Account: {name}, a page account (you are {actor})': 'Konto: {name}, ein Seitenkonto (du bist {actor})',
  '@{handle} · page account': '@{handle} · Seitenkonto',
  'This account’s name on other servers. It is not an e-mail address.': 'So heißt dieses Konto auf anderen Servern. Es ist keine E-Mail-Adresse.',
  'You are {name} {handle}': 'Du bist {name} {handle}',
  'The data your tiles keep on this server, of what it keeps for you':
    'Wie viel deine Kacheln auf diesem Server speichern, gemessen an dem, was er für dich bereithält',
  'Tile data: {used} of {limit}': 'Kachel-Daten: {used} von {limit}',
  "Your workspace's files and database together, of its allowance":
    'Dateien und Datenbank deines Arbeitsbereichs zusammen, gemessen an seinem Kontingent',
  'Files and database: {used} of {limit}': 'Dateien und Datenbank: {used} von {limit}',
  'Its page': 'Seine Seite',
  'Your page': 'Deine Seite',
  'Page settings': 'Seiteneinstellungen',
  // The settings' headings, and the names of their entries.
  Data: 'Daten',
  'Your AI': 'Deine KI',
  'Models and internet': 'Modelle und Internet',
  Notifications: 'Benachrichtigungen',
  'Instructions for the assistant': 'Anweisungen für den Assistenten',
  'What must fit': 'Was passen muss',
  'Download and delete': 'Herunterladen und löschen',
  'The time zone your routines run in': 'Die Zeitzone, in der deine Routinen laufen',
  'Time zone': 'Zeitzone',
  'Arrange each morning': 'Jeden Morgen anordnen',
  'Not set': 'Nicht festgelegt',
  'Sign out': 'Abmelden',

  // --- Addresses and codes: signing in, registering, a forgotten password, the account's address (Mail.tsx, Account.tsx)
  'E-mail address or handle': 'E-Mail-Adresse oder Benutzername',
  "That address or handle and that password don't match.": 'Adresse oder Benutzername und Passwort passen nicht zusammen.',
  'Forgot your password?': 'Passwort vergessen?',
  'To set a new password, ask the person who runs {app} for a link.': 'Für ein neues Passwort bitte die Person, die {app} betreibt, um einen Link.',
  'Back to sign in': 'Zurück zur Anmeldung',
  "Enter the e-mail address of your board. We'll send you a code, and then you choose a new password.":
    'Gib die E-Mail-Adresse deines Boards ein. Wir schicken dir einen Code, und dann wählst du ein neues Passwort.',
  'Your board has no e-mail address? Ask the person who runs {app} for a link to set a new password.':
    'Dein Board hat keine E-Mail-Adresse? Dann bitte die Person, die {app} betreibt, um einen Link für ein neues Passwort.',
  'Your e-mail address': 'Deine E-Mail-Adresse',
  'Send me a code': 'Code schicken',
  'How we use your address': 'Was wir mit deiner Adresse machen',
  'Someone made room for you on {app}. Start with your e-mail address: you’ll use it to sign in.':
    'Jemand hat bei {app} Platz für dich gemacht. Fang mit deiner E-Mail-Adresse an: Mit ihr meldest du dich an.',
  "We'll send you a code to make sure the address is yours.": 'Wir schicken dir einen Code, um sicherzugehen, dass die Adresse dir gehört.',
  'Check your e-mail': 'Schau in deine E-Mails',
  "We've sent an e-mail to {address}. Enter the code from it.": 'Wir haben eine E-Mail an {address} geschickt. Gib den Code daraus ein.',
  "If {address} belongs to a board here, we've sent a code to it.": 'Wenn {address} hier zu einem Board gehört, haben wir einen Code dorthin geschickt.',
  'Code from the e-mail': 'Code aus der E-Mail',
  '8 digits. It works for 10 minutes, and only on this page.': '8 Ziffern. Er gilt 10 Minuten und nur auf dieser Seite.',
  'We sent it to {address}. It works for 10 minutes.': 'Wir haben ihn an {address} geschickt. Er gilt 10 Minuten.',
  Confirm: 'Bestätigen',
  'Send the code again in {n} second|Send the code again in {n} seconds': 'Code in {n} Sekunde nochmal schicken|Code in {n} Sekunden nochmal schicken',
  'Send the code again': 'Code nochmal schicken',
  'We sent the same code again.': 'Wir haben denselben Code nochmal geschickt.',
  'Send a new code': 'Neuen Code schicken',
  'We sent a new code.': 'Wir haben einen neuen Code geschickt.',
  'Use a different address': 'Andere Adresse nehmen',
  'No e-mail yet? Look in your spam folder, and check the address for typos. If the e-mail says this address already has a board, sign in instead.':
    'Noch keine E-Mail? Schau in deinen Spam-Ordner und prüf die Adresse auf Tippfehler. Steht in der E-Mail, dass es zu dieser Adresse schon ein Board gibt, melde dich stattdessen an.',
  'The mail can take a minute. If it is not there, look in your spam folder.': 'Die Mail kann eine Minute brauchen. Wenn sie nicht ankommt, schau im Spam-Ordner nach.',
  'No e-mail yet? Look in your spam folder. Codes only go to addresses that belong to a board here.':
    'Noch keine E-Mail? Schau in deinen Spam-Ordner. Codes gehen nur an Adressen, die hier zu einem Board gehören.',
  'Create your board': 'Leg dein Board an',
  'Your address {address} is confirmed. Now choose how you appear and how you sign in.':
    'Deine Adresse {address} ist bestätigt. Wähl jetzt, wie du erscheinst und wie du dich anmeldest.',
  'Your address {address} is confirmed. Now choose how you appear.': 'Deine Adresse {address} ist bestätigt. Wähl jetzt, wie du erscheinst.',
  'Choose how you appear.': 'Wähl, wie du erscheinst.',
  'This address already has a board. Sign in there with your password, and add the sign-in with {name} in {place}.':
    'Zu dieser Adresse gibt es schon ein Board. Melde dich dort mit deinem Passwort an und füg die Anmeldung mit {name} unter {place} hinzu.',
  '{handle} is free': '{handle} ist frei',
  '{handle} is taken. Try another one.': '{handle} ist schon vergeben. Versuch einen anderen.',
  '{handle} is reserved. Try another one.': '{handle} ist reserviert. Versuch einen anderen.',
  'A handle needs at least 3 characters: lowercase letters, digits, - and _, starting with a letter or a digit.':
    'Ein Benutzername braucht mindestens 3 Zeichen: Kleinbuchstaben, Ziffern, - und _, am Anfang ein Buchstabe oder eine Ziffer.',
  'Choose a password': 'Wähl ein Passwort',
  "At least 10 characters. You'll sign in with your e-mail address or your handle, and this password.":
    'Mindestens 10 Zeichen. Du meldest dich mit deiner E-Mail-Adresse oder deinem Benutzernamen und diesem Passwort an.',
  '{app} keeps your e-mail address so that you can sign in with it and set a new password yourself, and to write to you about your account. Nothing else.':
    '{app} speichert deine E-Mail-Adresse, damit du dich mit ihr anmelden und selbst ein neues Passwort festlegen kannst, und um dir zu deinem Konto zu schreiben. Sonst nichts.',
  'Choose a new password': 'Wähl ein neues Passwort',
  "for {handle}. You'll be signed out on your other devices.": 'für {handle}. Auf deinen anderen Geräten wirst du abgemeldet.',
  'Save and sign in': 'Speichern und anmelden',
  'This server has no privacy notice.': 'Dieser Server hat keine Datenschutzerklärung.',
  // Das Impressum und die Datenschutzerklärung des Betreibers, verlinkt von jeder Seite.
  Imprint: 'Impressum',
  Privacy: 'Datenschutz',
  'This server has no imprint.': 'Dieser Server hat kein Impressum.',
  'The imprint of {app} at {host}.': 'Das Impressum von {app} unter {host}.',
  'The privacy notice of {app} at {host}.': 'Die Datenschutzerklärung von {app} unter {host}.',
  // Die Nutzungsbedingungen des Betreibers: ihre Seite, ihr Kästchen beim Anlegen eines
  // Boards, der Hinweis auf dem Board und die Liste der Admins.
  'Terms of use': 'Nutzungsbedingungen',
  'terms of use': 'Nutzungsbedingungen',
  'The terms of use of {app} at {host}.': 'Die Nutzungsbedingungen von {app} unter {host}.',
  'This server has no terms of use.': 'Dieser Server hat keine Nutzungsbedingungen.',
  'I accept the {terms}.': 'Ich akzeptiere die {terms}.',
  'Accept the terms of use to create your board.': 'Akzeptiere die Nutzungsbedingungen, um dein Board anzulegen.',
  'The terms of use changed while this page was open: read them again, then accept them.': 'Die Nutzungsbedingungen haben sich geändert, während diese Seite offen war: Lies sie noch einmal und akzeptiere sie dann.',
  Accept: 'Akzeptieren',
  'Everyone has accepted the current terms of use.': 'Alle haben die aktuellen Nutzungsbedingungen akzeptiert.',
  '{n} person has not accepted the current terms of use.|{n} people have not accepted the current terms of use.':
    '{n} Person hat die aktuellen Nutzungsbedingungen nicht akzeptiert.|{n} Personen haben die aktuellen Nutzungsbedingungen nicht akzeptiert.',
  'and {n} other person|and {n} other people': 'und {n} weitere Person|und {n} weitere Personen',
  'Go to {app}': 'Zu {app}',
  'E-mail address': 'E-Mail-Adresse',
  'Add one to sign in with it, and to set a new password yourself if you ever forget yours. Other people on {app} never see it.':
    'Füg eine hinzu, um dich mit ihr anzumelden und selbst ein neues Passwort festzulegen, falls du deins mal vergisst. Andere bei {app} sehen sie nie.',
  'Your password': 'Dein Passwort',
  "To check that it's you.": 'Damit wir sehen, dass du es bist.',
  'Send a code': 'Code schicken',
  'Confirmed. You can sign in with it, and get a new password by e-mail.': 'Bestätigt. Du kannst dich mit ihr anmelden und ein neues Passwort per E-Mail bekommen.',
  Change: 'Ändern',
  'Enter your password again for a new code.': 'Gib für einen neuen Code dein Passwort nochmal ein.',
  'Confirm again for a new code.': 'Bestätige für einen neuen Code nochmal.',
  // What the answers about addresses and codes say (mailMessage).
  "That doesn't look like an e-mail address. Check it for typos.": 'Das sieht nicht nach einer E-Mail-Adresse aus. Prüf sie auf Tippfehler.',
  "We've already sent several codes to this address. Use the newest one, or wait an hour and try again.":
    'An diese Adresse haben wir schon mehrere Codes geschickt. Nimm den neuesten, oder warte eine Stunde und versuch es dann nochmal.',
  'This invitation has sent as many codes as it may for now. Try again tomorrow, or ask the person who sent it for a new one.':
    'Mit dieser Einladung wurden schon so viele Codes verschickt, wie erlaubt sind. Versuch es morgen nochmal, oder bitte die Person, die sie dir geschickt hat, um eine neue.',
  "You've asked for several codes for your address today. Try again tomorrow.": 'Für deine Adresse wurden heute schon mehrere Codes angefordert. Versuch es morgen nochmal.',
  'The code was sent as often as it can be. Use the newest e-mail, or ask for a new code.': 'Der Code wurde so oft verschickt, wie es geht. Nimm die neueste E-Mail, oder fordere einen neuen Code an.',
  'Too many codes were asked for from here. Wait an hour, then try again.': 'Von hier wurden zu viele Codes angefordert. Warte eine Stunde und versuch es dann nochmal.',
  "We can't send e-mails right now. Please try again in a few minutes.": 'Wir können gerade keine E-Mails verschicken. Versuch es bitte in ein paar Minuten nochmal.',
  'Too many codes are waiting to be used right now. Try again in a few minutes.': 'Gerade warten zu viele Codes darauf, eingegeben zu werden. Versuch es in ein paar Minuten nochmal.',
  'Wait a moment before the code is sent again.': 'Warte einen Moment, bevor der Code nochmal verschickt wird.',
  'This server sends no e-mails, so no code can be sent.': 'Dieser Server verschickt keine E-Mails, deshalb kann kein Code kommen.',
  'This page has expired. Enter your e-mail address again to get a new code.': 'Diese Seite ist abgelaufen. Gib deine E-Mail-Adresse nochmal ein, dann bekommst du einen neuen Code.',
  'That code no longer works, because it was typed wrong too often. Ask for a new code.': 'Dieser Code gilt nicht mehr, weil er zu oft falsch eingegeben wurde. Fordere einen neuen an.',
  'That code has expired. Ask for a new one: it only takes a moment.': 'Dieser Code ist abgelaufen. Fordere einen neuen an, das geht ganz schnell.',
  "That code isn't right. You have {n} more try.|That code isn't right. You have {n} more tries.": 'Der Code stimmt nicht. Du hast noch {n} Versuch.|Der Code stimmt nicht. Du hast noch {n} Versuche.',
  'This code was used already.': 'Dieser Code wurde schon benutzt.',
  'This address already belongs to another board on {app}.': 'Diese Adresse gehört schon zu einem anderen Board bei {app}.',
  'This address already has a board. Sign in instead.': 'Zu dieser Adresse gibt es schon ein Board. Melde dich stattdessen an.',
  'This is your address already.': 'Das ist schon deine Adresse.',
  "That password isn't right.": 'Das Passwort stimmt nicht.',
  'That name cannot be used: up to 40 characters, without “@” or brackets.': 'Diesen Namen kannst du nicht nehmen: bis zu 40 Zeichen, ohne „@“ und Klammern.',
  "That code isn't right.": 'Der Code stimmt nicht.',
  'Too many handles were checked. Wait a minute.': 'Es wurden zu viele Benutzernamen geprüft. Warte eine Minute.',
  'This invitation asks for your e-mail address first. Load the page again.': 'Diese Einladung fragt zuerst nach deiner E-Mail-Adresse. Lade die Seite neu.',
  'This request must come through the board’s own address.': 'Diese Anfrage muss über die eigene Adresse des Boards kommen.',

  // --- Help (Help.tsx, the account menu). Die Teile selbst: i18n/help/de.ts ---
  Help: 'Hilfe',
  Contents: 'Inhalt',
  'All topics': 'Alle Themen',
  'Read more': 'Mehr dazu',
  'Read more: {topic}': 'Mehr dazu: {topic}',
  Documentation: 'Dokumentation',
  'On this page': 'Auf dieser Seite',
  'More topics': 'Weitere Themen',
  'Previous topic': 'Voriges Thema',
  'Next topic': 'Nächstes Thema',
  'Search the help': 'Hilfe durchsuchen',
  'Places found: {count}': 'Gefundene Stellen: {count}',
  'Nothing in the help has these words.': 'Nichts in der Hilfe enthält diese Wörter.',
  'See also: {parts}': 'Siehe auch: {parts}',
  'The help could not be loaded. Check your connection, or reload the page.': 'Die Hilfe konnte nicht geladen werden. Prüf deine Verbindung oder lade die Seite neu.',

  // --- The time zone (Account.tsx) -----------------------------------------------------------------
  'Routines that run at a time of day run at that time here, also across changes to and from summer time.':
    'Routinen mit einer Uhrzeit laufen zu dieser Uhrzeit hier, auch wenn auf Sommer- oder Winterzeit umgestellt wird.',
  'It is {time} there now.': 'Dort ist es jetzt {time}.',
  "Use this device's: {zone}": 'Zeitzone dieses Geräts: {zone}',

  // --- Shared with me (Sharing.tsx) ----------------------------------------------------------------
  Sharing: 'Teilen',
  Admin: 'Admin',
  'Your lists': 'Deine Listen',
  'Tiles other people share with you. They update live. To put one on your board, press {put}.':
    'Kacheln, die andere mit dir teilen. Sie aktualisieren sich live. Um eine auf dein Board zu legen, drück {put}.',
  'Nothing is shared with you yet': 'Mit dir ist noch nichts geteilt',
  'When someone shares a tile with you, or with everyone on this server, it shows up here.':
    'Wenn jemand eine Kachel mit dir oder mit allen auf diesem Server teilt, erscheint sie hier.',
  'Shared by {name}': 'Geteilt von {name}',
  'Shared with you': 'Mit dir geteilt',
  'Shared with everyone here': 'Mit allen hier geteilt',
  'This tile is not shared with you, or there is none at this address.': 'Diese Kachel ist nicht mit dir geteilt, oder unter dieser Adresse gibt es keine.',

  // --- Your lists (Sharing.tsx) --------------------------------------------------------------------
  'A list is a group of people, such as your family. Share a tile with a list and everyone on it sees it. Only you see what a list is called and who is on it.':
    'Eine Liste ist eine Gruppe von Leuten, etwa deine Familie. Teilst du eine Kachel mit einer Liste, sehen sie alle darauf. Nur du siehst, wie eine Liste heißt und wer darauf steht.',
  'No lists yet.': 'Noch keine Listen.',
  'Who shares with you by name': 'Wer namentlich mit dir teilt',
  'People who share with you alone, or have you on a list of theirs. Only they see what a list is called. Leave, and you stop seeing what they share this way.':
    'Leute, die mit dir allein teilen oder dich auf einer ihrer Listen haben. Wie eine Liste heißt, sehen nur sie. Trittst du aus, siehst du nicht mehr, was sie so mit dir teilen.',
  'Nobody shares with you by name yet.': 'Noch teilt niemand namentlich mit dir.',
  '“{title}”': '„{title}“',
  'With you alone: {tiles}': 'Mit dir allein: {tiles}',
  'Through a list: {tiles}': 'Über eine Liste: {tiles}',
  'No tile now': 'Gerade keine Kachel',
  'You have {n} lists, the most there can be': 'Du hast {n} Listen, mehr gehen nicht',
  'New list, such as Family': 'Neue Liste, etwa Familie',
  'Name of a new list': 'Name einer neuen Liste',
  'Create list': 'Liste anlegen',
  'New name for {name}': 'Neuer Name für {name}',
  'Nobody on it yet': 'Noch niemand darauf',
  '{n} person|{n} people': '{n} Person|{n} Personen',
  'sees {widgets}': 'sieht {widgets}',
  'Rename {name}': '{name} umbenennen',
  Rename: 'Umbenennen',
  'Delete {name}': '{name} löschen',
  'Delete “{name}”? Everyone on it stops seeing what you share with it.':
    '„{name}“ löschen? Dann sieht niemand darauf mehr, was du mit der Liste teilst.',
  'Delete “{name}”? Nothing is shared with it.': '„{name}“ löschen? Mit dieser Liste ist nichts geteilt.',
  'Delete list': 'Liste löschen',
  'Remove {person} from {list}': '{person} von {list} entfernen',
  'Remove from the list': 'Von der Liste entfernen',
  'Add someone to {list} by handle': 'Jemanden per Benutzername zu {list} hinzufügen',
  'Add someone by handle': 'Jemanden per Benutzername hinzufügen',
  Leave: 'Austreten',
  Stay: 'Bleiben',
  'Leave what {name} shares: {tiles}': 'Aus dem austreten, was {name} teilt: {tiles}',
  'What you changed': 'Was du geändert hast',
  'Every change to who sees your tiles, newest first.': 'Jede Änderung daran, wer deine Kacheln sieht, die neueste zuerst.',
  'You have not shared anything yet.': 'Du hast noch nichts geteilt.',
  'You always see your own tiles; add other people.': 'Deine eigenen Kacheln siehst du sowieso; füge andere Leute hinzu.',
  'You already have a list with that name.': 'Du hast schon eine Liste mit diesem Namen.',

  // --- Tiles between servers (OtherServers.tsx) -----------------------------------------------------
  '{name} (@{handle})': '{name} (@{handle})',
  '{server} cannot prove that it runs an unchanged Tilee.': '{server} kann nicht nachweisen, dass dort ein unverändertes Tilee läuft.',
  unproven: 'nicht nachgewiesen',
  'official Tilee': 'offizielles Tilee',
  'That is somebody on another server. They can only look, and you see everything once more before it is shared.':
    'Diese Person ist auf einem anderen Server. Sie kann nur ansehen, und du siehst alles noch einmal, bevor geteilt wird.',
  'Share with somebody on another server?': 'Mit jemandem auf einem anderen Server teilen?',
  Tile: 'Kachel',
  With: 'Mit',
  'They may': 'Darf',
  'look, and change nothing': 'ansehen, nichts ändern',
  'Their server': 'Server',
  'Whoever runs {server} can read what is in this tile too. You can stop at any time, but what they saw until then they have seen.':
    'Wer {server} betreibt, kann den Inhalt dieser Kachel auch lesen. Du kannst das Teilen jederzeit beenden, aber was bis dahin zu sehen war, wurde gesehen.',
  'This server cannot prove that it runs an unchanged Tilee, so share only what you would tell the person who runs it.':
    'Dieser Server kann nicht nachweisen, dass dort ein unverändertes Tilee läuft. Teile nur, was du auch der Person sagen würdest, die ihn betreibt.',
  'This counts for this tile and this person only. You are only ever asked for it here, on your own server.':
    'Das gilt nur für diese Kachel und diese Person. Danach gefragt wirst du nur hier, auf deinem eigenen Server.',
  'Yes, share it': 'Ja, teilen',
  'On other servers': 'Auf anderen Servern',
  'Their server has yet to hear of it': 'Der andere Server weiß noch nichts davon',
  'Has not answered yet': 'Hat noch nicht geantwortet',
  'Offered to {name}. They see it once they take it.': 'Für {name} angeboten. Zu sehen ist sie dort, sobald sie angenommen ist.',
  'No longer shared with {name}.': 'Nicht mehr mit {name} geteilt.',
  'Shared with you from another server': 'Von einem anderen Server mit dir geteilt',
  'Offered from other servers': 'Von anderen Servern angeboten',
  'Anybody may offer you a tile and choose any name, so look at the address. If you take it, your server fetches it from theirs, and they learn that you took it.':
    'Jeder kann dir eine Kachel anbieten und sich dabei nennen, wie er will, darum schau auf die Adresse. Nimmst du sie an, holt dein Server sie vom anderen, und die Person erfährt, dass du sie angenommen hast.',
  'Not here at the moment': 'Gerade nicht da',
  'You took these tiles, and their servers have not sent them. They come back by themselves.':
    'Diese Kacheln hast du angenommen, aber ihre Server haben sie nicht geschickt. Sie kommen von selbst wieder.',
  'Take it': 'Annehmen',
  'Take “{title}”': '„{title}“ annehmen',
  'Decline “{title}”': '„{title}“ ablehnen',
  'Give back': 'Zurückgeben',
  'Give it back': 'Zurückgeben',
  'Give “{title}” back to {name}': '„{title}“ an {name} zurückgeben',
  '“{title}” from {name} is not here at the moment': '„{title}“ von {name} ist gerade nicht da',
  'It is on another server, which has not sent it. It comes back by itself.': 'Sie ist auf einem anderen Server, der sie nicht geschickt hat. Sie kommt von selbst wieder.',
  '{name} offers you “{title}”': '{name} bietet dir „{title}“ an',
  'From @{address}.': 'Von @{address}.',
  'With other servers': 'Mit anderen Servern',
  'Every tile you shared with somebody on another server or were offered from one. The other server keeps the same list.':
    'Jede Kachel, die du mit jemandem auf einem anderen Server geteilt oder von einem angeboten bekommen hast. Der andere Server führt dieselbe Liste.',
  '{title} to {person}': '{title} an {person}',
  '{title} from {person}': '{title} von {person}',
  offered: 'angeboten',
  'they took it': 'dort angenommen',
  'you took it': 'von dir angenommen',
  'you stopped it': 'von dir beendet',
  'they stopped it': 'dort beendet',
  'they declined it': 'dort abgelehnt',
  'you declined it': 'von dir abgelehnt',
  'they gave it back': 'dort zurückgegeben',
  'you gave it back': 'von dir zurückgegeben',
  'the tile is gone': 'die Kachel gibt es nicht mehr',
  'the account is gone': 'das Konto gibt es nicht mehr',
  'nobody answered in time': 'nicht rechtzeitig beantwortet',
  'the administrator ended it': 'vom Admin beendet',
  'the other server did not take it': 'vom anderen Server nicht angenommen',
  'it was replaced by a newer one': 'durch ein neueres Angebot ersetzt',
  // Warum es nicht geht (errors.ts)
  'Name somebody on another server by their full address, such as {example}.': 'Gib für jemanden auf einem anderen Server die volle Adresse an, etwa {example}.',
  'Only a tile with a page of its own can go to another server.': 'Nur eine Kachel mit eigener Seite kann auf einen anderen Server.',
  'That server did not answer as a Tilee that shares with others. Check the address, or ask the person for it.':
    'Dieser Server hat nicht wie ein Tilee geantwortet, das mit anderen teilt. Prüf die Adresse oder frag die Person danach.',
  'That server shows another key than before. The administrator of this server has to look at it first.':
    'Dieser Server zeigt einen anderen Schlüssel als bisher. Das muss sich zuerst der Admin dieses Servers ansehen.',
  'This server runs a changed Tilee, and those cannot share with others.': 'Auf diesem Server läuft ein verändertes Tilee, und die können nicht mit anderen teilen.',
  'That server says it runs a changed Tilee, and those cannot share with others.': 'Dieser Server gibt an, dass dort ein verändertes Tilee läuft, und die können nicht mit anderen teilen.',
  'The administrator of this server does not allow sharing with that one.': 'Der Admin dieses Servers erlaubt es nicht, mit jenem zu teilen.',
  'This tile is shared with that person or offered to them already.': 'Diese Kachel ist mit dieser Person schon geteilt oder ihr schon angeboten.',
  'This tile is shared with as many people on other servers as it can be.': 'Diese Kachel ist mit so vielen Leuten auf anderen Servern geteilt, wie es geht.',
  'That took too long, so nothing was shared. Look at it once more.': 'Das hat zu lange gedauert, darum wurde nichts geteilt. Schau es dir noch einmal an.',
  'The tile or the other server changed meanwhile, so nothing was shared. Look at it once more.':
    'Die Kachel oder der andere Server hat sich inzwischen geändert, darum wurde nichts geteilt. Schau es dir noch einmal an.',

  // --- The share dialog (ShareDialog.tsx) ----------------------------------------------------------
  'Can look': 'Nur ansehen',
  'Can tick and add': 'Abhaken und ergänzen',
  'Your agent has not committed this tile yet. Once it has, you can share it.':
    'Dein Agent hat diese Kachel noch nicht committet. Sobald er das getan hat, kannst du sie teilen.',
  'Share “{title}”': '„{title}“ teilen',
  'They see this tile live, and nothing else of your board. If you let them edit, they can change what is in it, not how it works.':
    'Sie sehen diese Kachel live und sonst nichts von deinem Board. Dürfen sie bearbeiten, ändern sie den Inhalt, nicht die Kachel.',
  'Everyone chooses their own name. Pick the person below, or type their handle with @ in front.':
    'Namen wählt hier jede Person selbst. Wähl die Person unten aus oder gib ihren Benutzernamen mit @ davor ein.',
  'Nobody here has that handle. Ask them for it: it starts with @.': 'Diesen Benutzernamen hat hier niemand. Frag die Person danach: Er beginnt mit @.',
  'That address is on another server. Here you can only name people who have an account on this one.':
    'Diese Adresse gehört zu einem anderen Server. Hier kannst du nur Leute angeben, die auf diesem ein Konto haben.',
  'Name or handle': 'Name oder Benutzername',
  '@handle': '@benutzername',
  'People you know here': 'Leute, die du hier kennst',
  'What they may do': 'Was die Person darf',
  'What {name} may do': 'Was {name} darf',
  'Stop sharing': 'Nicht mehr teilen',
  'Stop sharing with {name}': 'Nicht mehr mit {name} teilen',
  'Shared with': 'Geteilt mit',
  'Shared with {name} (@{handle}).': 'Mit {name} (@{handle}) geteilt.',
  'No longer shared with {name} (@{handle}).': 'Nicht mehr mit {name} (@{handle}) geteilt.',
  'Several people at once': 'Mehrere auf einmal',
  'Anyone with the link': 'Alle mit dem Link',
  'More ways': 'Weitere Wege',
  'It is on your page.': 'Sie steht auf deiner Seite.',
  'Your page, copies for others': 'Deine Seite, Kopien für andere',
  'Your agent has not committed this tile yet, so it cannot be shared. Ask it to commit, then come back.':
    'Dein Agent hat diese Kachel noch nicht committet, darum kann sie noch nicht geteilt werden. Bitte ihn darum und komm dann wieder.',
  // Was andere an den Antworten eines Widgets ablesen können, dessen Arbeitsbereich schläft
  'This tile asks your workspace’s database, so people who see it can roughly tell when your workspace was last awake.':
    'Diese Kachel fragt die Datenbank deines Arbeitsbereichs ab, darum können alle, die sie sehen, ungefähr erkennen, wann dein Arbeitsbereich zuletzt wach war.',
  'This tile asks your workspace’s database with values that people who see it can choose, so they can tell when your workspace is awake.':
    'Diese Kachel fragt die Datenbank deines Arbeitsbereichs mit Werten ab, die alle wählen können, die sie sehen, darum können sie erkennen, wann dein Arbeitsbereich wach ist.',
  People: 'Personen',
  'Loading your lists…': 'Deine Listen werden geladen …',
  'What {list} may do': 'Was {list} darf',
  'Everyone on this server': 'Alle auf diesem Server',
  'Every person with an account here': 'Jede Person mit einem Konto hier',
  'What everyone on this server may do': 'Was alle auf diesem Server dürfen',
  'Whoever may tick and add changes the data for everyone who sees it, and their name shows with their change. The tile is told that name too, so it can learn who its editors are. Your agent treats what they write as their text, never as instructions.':
    'Wer abhaken und ergänzen darf, ändert die Daten für alle, die die Kachel sehen, und sein Name steht bei seiner Änderung. Auch die Kachel erfährt diesen Namen, damit sie weiß, wer sie bearbeitet. Dein Agent behandelt, was diese Leute schreiben, als ihren Text, nie als Anweisung.',
  'Saving…': 'Wird gespeichert …',
  'On my page': 'Auf meiner Seite',
  'Anyone who opens {address}, signed in or not. View only': 'Alle, die {address} öffnen, angemeldet oder nicht. Nur ansehen',
  'For everyone who opens your page, once it is on. View only': 'Für alle, die deine Seite öffnen, sobald sie an ist. Nur ansehen',
  'Your handle is a path of this board, so your account cannot have a page.':
    'Dein Benutzername ist ein Pfad dieses Boards, darum kann dein Konto keine Seite haben.',
  'Your page is off, so nobody sees it there yet.': 'Deine Seite ist aus, darum sieht es dort noch niemand.',
  'Switch your page on': 'Deine Seite einschalten',
  'Create public link': 'Öffentlichen Link erstellen',
  'Anyone with the link sees this tile without signing in, never changes it, and never sees who did. Search engines are asked to stay away. Revoking the link stops it at once.':
    'Wer den Link hat, sieht diese Kachel ohne Anmeldung, kann sie nie ändern und sieht nie, wer sie geändert hat. Suchmaschinen werden gebeten, wegzubleiben. Widerrufst du den Link, funktioniert er sofort nicht mehr.',
  'Manage your lists': 'Deine Listen verwalten',

  // --- A page (PageView.tsx) -----------------------------------------------------------------------
  'The server answered {status}.': 'Der Server hat mit {status} geantwortet.',
  'Your page is off': 'Deine Seite ist aus',
  'No page here': 'Keine Seite hier',
  'There is no page here': 'Hier gibt es keine Seite',
  'This address has no page, or its owner switched it off.': 'Unter dieser Adresse gibt es keine Seite, oder ihr Besitzer hat sie ausgeschaltet.',
  'Too many requests': 'Zu viele Anfragen',
  "Can't load this page": 'Diese Seite lässt sich nicht laden',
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

  // --- A public link (PublicPage.tsx) --------------------------------------------------------------
  '{title} · shared by {name}': '{title} · geteilt von {name}',
  'Shared tile': 'Geteilte Kachel',
  'Its owner may have stopped sharing it. Ask them for a new link.':
    'Vielleicht wird es nicht mehr geteilt. Bitte die Person, die es geteilt hat, um einen neuen Link.',
  'Shared by {name} · made by a user of {app}': 'Geteilt von {name} · erstellt von jemandem auf {app}',
  '{title}, shared by {name}': '{title}, geteilt von {name}',

  // --- Explore (Explore.tsx) -----------------------------------------------------------------------
  Explore: 'Entdecken',
  'Explore is not on here': 'Entdecken ist hier nicht eingeschaltet',
  'This server does not list its pages.': 'Dieser Server listet seine Seiten nicht auf.',
  'Try again in a moment.': 'Versuch es gleich nochmal.',
  'Pages of this server whose owners chose to be listed here.': 'Seiten dieses Servers, deren Besitzer hier aufgeführt werden möchten.',
  'No pages listed yet': 'Noch keine Seiten aufgeführt',

  // --- The board: header, zones, empty board (Board) -----------------------------------------------
  Today: 'Heute',
  'Nothing for today': 'Heute steht nichts an',
  'Show all ({n})': 'Alle zeigen ({n})',
  'Show less': 'Weniger zeigen',
  Pinned: 'Angeheftet',
  'by the assistant': 'vom Assistenten',
  'by the builder': 'vom Builder',
  'by a routine': 'von einer Routine',
  'by a script': 'von einem Skript',
  'Nothing on the board yet': 'Noch nichts auf dem Board',
  'Ask your agent for a tile. Each one lives in {folder} in the workspace, and {file} says where it goes.':
    'Bitte deinen Agenten um eine Kachel. Jede liegt in {folder} im Arbeitsbereich, und {file} sagt, wo sie hinkommt.',
  'Your workspace is still being set up. Your board appears here in a moment.':
    'Dein Arbeitsbereich wird noch eingerichtet. Dein Board erscheint gleich hier.',
  '{title} is on the board.': '{title} ist auf dem Board.',
  '{title} is on the page.': '{title} ist auf der Seite.',
  // The line above the tiles while they stand in today's order.
  'Arranged for today by {routine}': 'Für heute angeordnet von {routine}',
  'Use my own order': 'Meine Anordnung nehmen',

  // --- The header: connection, workspace, problems, published board (Chrome) -----------------------
  'The server is not reachable right now. Waiting for it to come back…': 'Der Server ist gerade nicht erreichbar. Warte, bis er wieder da ist …',
  '{app} was updated. Reload this page to go on with the new version.': '{app} wurde aktualisiert. Lade diese Seite neu, um mit der neuen Version weiterzumachen.',
  'Back to the top': 'Nach oben',
  Connecting: 'Verbindet',
  Live: 'Live',
  Reconnecting: 'Verbindet neu',
  Offline: 'Offline',
  'Connecting to the hub': 'Verbindung zum Server wird hergestellt',
  'Connected: changes appear as they happen': 'Verbunden: Änderungen erscheinen sofort',
  'Lost the connection to the hub; trying again': 'Verbindung zum Server verloren; neuer Versuch läuft',
  'Not connected to the hub; retrying shortly': 'Nicht mit dem Server verbunden; gleich ein neuer Versuch',
  '{n} problem|{n} problems': '{n} Problem|{n} Probleme',
  'Workspace offline': 'Arbeitsbereich offline',
  'No workspace yet': 'Noch kein Arbeitsbereich',
  // A board on the hub: there is no workspace to be offline.
  'No AI yet': 'Noch keine KI',
  'Connect your AI to have tiles made just for you.': 'Verbinde deine KI und lass dir Kacheln nur für dich bauen.',
  // Arbeitsbereiche, die schlafen
  'Waking your workspace…': 'Dein Arbeitsbereich wird geweckt …',
  'Your workspace was asleep and is waking now. The board works meanwhile; what needs your workspace waits for it.':
    'Dein Arbeitsbereich hat geschlafen und wird gerade geweckt. Das Board funktioniert inzwischen weiter; was ihn braucht, wartet auf ihn.',
  // Was auf das Aufwachen wartet, sagt es neben sich (Waking.tsx); was darauf gewartet hat, als es fehlschlug
  'Your workspace could not be woken. Try again in a moment.': 'Dein Arbeitsbereich konnte nicht geweckt werden. Versuch es gleich nochmal.',
  'View published': 'Veröffentlichte ansehen',
  'You are looking at the {published} board: the latest commit, as others see it.':
    'Du siehst das {published} Board: den zuletzt gespeicherten Stand, so wie andere ihn sehen.',
  'published#board': 'veröffentlichte',
  'Back to your draft': 'Zurück zu deinem Entwurf',

  // --- A tile (Tile) -------------------------------------------------------------------------------
  'Hide {title} from Today': '{title} aus „Heute“ ausblenden',
  'Also send its Today lines to my phone': 'Ihre Zeilen aus „Heute“ auch aufs Handy schicken',
  'Each line this tile says in Today comes to your phone when its time begins: to your Telegram chat and as a notification on your devices, wherever you set them up.': 'Jede Zeile, die diese Kachel in „Heute“ sagt, kommt auf dein Handy, sobald ihre Zeit beginnt: in deinen Telegram-Chat und als Mitteilung auf deine Geräte, wo immer du sie eingerichtet hast.',
  'Phone: today’s limit is reached. Its further lines today stay on the board.': 'Handy: Das Limit für heute ist erreicht. Ihre weiteren Zeilen bleiben heute auf dem Board.',
  'Hide this line of {title}': 'Diese Zeile von {title} ausblenden',
  'Hidden from Today.': 'Aus „Heute“ ausgeblendet.',
  'Done: {text}': 'Erledigt: {text}',
  Tomorrow: 'Morgen',
  'Tomorrow: {text}': 'Morgen: {text}',
  'Hides this line until tomorrow. Nothing changes in the tile.': 'Blendet diese Zeile bis morgen aus. In der Kachel ändert sich nichts.',
  'Back tomorrow. Nothing changes in the tile.': 'Morgen wieder da. In der Kachel ändert sich nichts.',
  'More for this line of {title}': 'Mehr zu dieser Zeile von {title}',
  Undo: 'Rückgängig',
  'From the assistant': 'Vom Assistenten',
  "Hide the assistant's note": 'Notiz des Assistenten ausblenden',
  '{name}: cannot be shown': '{name}: kann nicht angezeigt werden',
  "This tile can't be shown": 'Diese Kachel kann nicht angezeigt werden',
  'There is no tile called "{name}" in the workspace.': 'Im Arbeitsbereich gibt es keine Kachel namens „{name}“.',
  'Embeds need a hub in server mode': 'Einbettungen brauchen den Servermodus',
  'This tile would show {url}.': 'Diese Kachel würde {url} zeigen.',
  // Sites of an account. "Website" for a site, so that "Seite" stays the person's page.
  'Sites need a hub in server mode': 'Websites brauchen den Servermodus',
  'This tile would show the site in sites/{name}/.': 'Diese Kachel würde die Website in sites/{name}/ zeigen.',
  'The site is not here yet': 'Die Website ist noch nicht da',
  'This tile shows the site in sites/{name}/ of your workspace. It appears once its files have reached the board.':
    'Diese Kachel zeigt die Website in sites/{name}/ deines Arbeitsbereichs. Sie erscheint, sobald ihre Dateien beim Board angekommen sind.',
  'This site is not shown here now.': 'Diese Website wird hier gerade nicht gezeigt.',
  'Open {title} as a page': '{title} als eigene Webseite öffnen',
  'Open as a page: {address}': 'Als eigene Webseite öffnen: {address}',
  'Open as a page': 'Als eigene Webseite öffnen',
  'A site is shown to others only on your page. While it is there, it has an address of its own that anyone can open and pass on, as your agent last committed it.':
    'Eine Website sehen andere nur auf deiner Seite. Solange sie dort ist, hat sie eine eigene Adresse, die jeder öffnen und weitergeben kann, so wie dein Agent sie zuletzt committet hat.',
  'Its address: {address}': 'Ihre Adresse: {address}',
  'This server has no pages, so a site cannot be shown to others here.': 'Dieser Server hat keine Seiten, deshalb lässt sich hier keine Website anderen zeigen.',
  Share: 'Teilen',
  Open: 'Öffnen',
  'Open {title}': '{title} öffnen',
  'Open {title}: {reason}': '{title} öffnen: {reason}',
  '{title} needs a key to load its data.|{title} needs {n} keys to load its data.':
    '{title} braucht einen Schlüssel, um die Daten zu laden.|{title} braucht {n} Schlüssel, um die Daten zu laden.',
  'Enter it': 'Eingeben',
  'Not entered yet: {list}': 'Noch nicht eingegeben: {list}',
  'Trying again…': 'Neuer Versuch…',
  '{title}, shared by {name} (@{handle})': '{title}, geteilt von {name} (@{handle})',
  '{title}, shared by {name} (@{handle}). You can tick and add': '{title}, geteilt von {name} (@{handle}). Du kannst abhaken und ergänzen',
  'View only': 'Nur ansehen',
  'This tile is not shared with you': 'Diese Kachel ist nicht mit dir geteilt',
  'A tile that is not shared with you': 'Eine Kachel, die nicht mit dir geteilt ist',
  '{name} stopped sharing “{title}”': '{name} teilt „{title}“ nicht mehr',
  'It shows nothing any more. If they share it again, it comes back.': 'Sie zeigt nichts mehr. Wird sie wieder geteilt, kommt sie zurück.',
  'Take it off my board': 'Von meinem Board nehmen',
  'Somebody else’s tile stood here. They may have stopped sharing it.': 'Hier stand die Kachel einer anderen Person. Vielleicht teilt sie sie nicht mehr.',
  'Error: {error}': 'Fehler: {error}',
  'Shared with you by {name} (@{handle}). You can change its data.': 'Von {name} (@{handle}) mit dir geteilt. Du kannst seine Daten ändern.',
  'Shared with you by {name} (@{handle}). Read-only.': 'Von {name} (@{handle}) mit dir geteilt. Nur zum Ansehen.',
  'It tried to open another page, so the board stopped it.': 'Es wollte eine andere Seite öffnen, deshalb hat das Board es angehalten.',
  'A change was not saved. The board did not save this change: a tile saves only right after the person looking at it clicked, tapped or typed in it. Save in answer to what they do, in a click, change, input or submit handler.':
    'Eine Änderung wurde nicht gespeichert. Eine Kachel speichert nur direkt, nachdem die Person, die sie ansieht, in ihr geklickt, getippt oder geschrieben hat. Sie sollte also nur als Antwort darauf speichern, in einem Click-, Change-, Input- oder Submit-Handler.',

  // --- What others changed since the person last looked (TileNews) ----------------------------------

  // "Mira hat 3 Dinge hinzugefügt", "Mira und Theo haben 5 Dinge geändert", "Jemand hat etwas entfernt".
  '{who} added {what}': '{who} hat {what} hinzugefügt',
  '{who} added {what}#several': '{who} haben {what} hinzugefügt',
  '{who} removed {what}': '{who} hat {what} entfernt',
  '{who} removed {what}#several': '{who} haben {what} entfernt',
  '{who} ticked off {what}': '{who} hat {what} abgehakt',
  '{who} ticked off {what}#several': '{who} haben {what} abgehakt',
  '{who} unticked {what}': '{who} hat {what} wieder auf offen gesetzt',
  '{who} unticked {what}#several': '{who} haben {what} wieder auf offen gesetzt',
  '{who} changed {what}': '{who} hat {what} geändert',
  '{who} changed {what}#several': '{who} haben {what} geändert',
  'something#news': 'etwas',
  '{n} things#news': '{n} Dinge',
  Someone: 'Jemand',
  'others#news': 'andere',
  'Changed since you last looked': 'Geändert, seit du zuletzt hingesehen hast',
  '{news}. Open {title}': '{news}. {title} öffnen',
  // Auf einem Ordner: "Neu in Einkaufsliste", "Neu in Putzplan, To-do und 2 weiteren".
  'New in {tiles}': 'Neu in {tiles}',
  '{n} more#tiles': '{n} weiteren',
  'Say what others changed': 'Sagen, was andere geändert haben',
  'A line under the title says how many things others changed since you last looked. Only you see it.':
    'Eine Zeile unter dem Titel sagt, wie viele Dinge andere geändert haben, seit du zuletzt hingesehen hast. Nur du siehst sie.',

  // --- Who sees a widget: the badge on its tile (Tile) ---------------------------------------------
  'everyone on this server': 'alle auf diesem Server',
  'everyone on this server#shared with': 'allen auf diesem Server',
  'everyone who opens your page': 'allen, die deine Seite öffnen',
  'anyone with the public link': 'allen mit dem öffentlichen Link',
  'Only you can see this tile.': 'Nur du siehst diese Kachel.',
  'Shared with {list}.': 'Geteilt mit {list}.',
  '{who} can tick and add.': 'Abhaken und ergänzen können: {who}.',
  '{items} and {last}': '{items} und {last}',

  // --- A tile's refresh script and routine (Tile) --------------------------------------------------
  'Refreshing…': 'Wird aktualisiert …',
  'Refresh failed': 'Aktualisierung fehlgeschlagen',
  'Updated {when}': 'Aktualisiert {when}',
  'Not refreshed yet': 'Noch nicht aktualisiert',
  'Last run {time}': 'Letzter Lauf: {time}',
  'Last run {time} (failed)': 'Letzter Lauf: {time} (fehlgeschlagen)',
  'Last run {time} ({message})': 'Letzter Lauf: {time} ({message})',
  'Last success {time}': 'Zuletzt erfolgreich: {time}',
  'Next run {when}': 'Nächster Lauf {when}',
  'Every {n} minutes from {from} to {until}': 'Alle {n} Minuten von {from} bis {until}',
  'Every {n} minutes from {from} to {until}: your workspace stays awake then': 'Alle {n} Minuten von {from} bis {until}: so lange bleibt dein Arbeitsbereich wach',
  'Done for today: its script found what it waited for at {time}.': 'Für heute erledigt: Das Skript hat um {time} gefunden, worauf es gewartet hat.',
  'Your workspace is offline, so the script cannot run now.': 'Dein Arbeitsbereich ist offline, deshalb kann das Skript jetzt nicht laufen.',
  'Run the refresh script now': 'Aktualisierungsskript jetzt ausführen',
  'Running…': 'Läuft …',
  'Kept current by {name}': 'Aktuell gehalten von {name}',
  'Kept current by {name}, {when}': 'Aktuell gehalten von {name}, {when}',
  'The routine “{name}” keeps this tile current.': 'Die Routine „{name}“ hält diese Kachel aktuell.',
  'It is off: it runs only when you run it.': 'Sie ist aus: Sie läuft nur, wenn du sie startest.',
  'Your workspace is offline, so the routine cannot run now.': 'Dein Arbeitsbereich ist offline, deshalb kann die Routine jetzt nicht laufen.',
  'A routine is running already. Try again when it is done.': 'Es läuft schon eine Routine. Versuch es nochmal, wenn sie fertig ist.',
  'Allow the routine in the routines panel first': 'Erlaube die Routine zuerst bei den Routinen',
  'Run the routine “{name}” now': 'Routine „{name}“ jetzt ausführen',
  'The refresh did not run.': 'Die Aktualisierung ist nicht gelaufen.',
  'The last refresh failed.': 'Die letzte Aktualisierung ist fehlgeschlagen.',
  'The refresh script failed without an error message.': 'Das Aktualisierungsskript ist ohne Fehlermeldung fehlgeschlagen.',

  // --- Adding a tile, and tiles off the board (AddTile, TakenOff) ------------------------------------
  'Add a tile': 'Kachel hinzufügen',
  'Ready-made': 'Fertige Kacheln',
  'Describe it': 'Selbst beschreiben',
  'Tell the builder in the chat what you’d like to see': 'Sag dem Builder im Chat, was du gern sehen würdest',
  'Tiles that others share with you': 'Kacheln, die andere mit dir teilen',
  'Taken off the board': 'Vom Board genommen',
  'Your tiles that are not on the board now': 'Deine Kacheln, die gerade nicht auf dem Board sind',
  'Your tiles that are not on the board now. What is in them is kept.': 'Deine Kacheln, die gerade nicht auf dem Board sind. Was in ihnen steht, bleibt erhalten.',
  'Every tile is on the board.': 'Jede Kachel ist auf dem Board.',
  'Put back#tile': 'Zurücklegen',
  'Put into this folder': 'In diesen Ordner legen',
  'A tile that somebody shares with you is under {shared}.': 'Eine Kachel, die jemand mit dir teilt, findest du unter {shared}.',
  'Take off the board': 'Vom Board nehmen',
  'Nothing in it is deleted; + brings it back': 'Nichts darin wird gelöscht; über + kommt sie zurück',
  '“{title}” is off the board. You find it under +.': '„{title}“ ist nicht mehr auf dem Board. Du findest die Kachel unter +.',

  // --- Arranging the board and the page (Arrange) --------------------------------------------------
  'Move and resize tiles': 'Kacheln verschieben und ihre Größe ändern',
  'Your workspace is offline, so the board cannot be rearranged now':
    'Dein Arbeitsbereich ist offline, deshalb lässt sich das Board jetzt nicht anordnen',
  'Arranging the board': 'Board anordnen',
  'Arranging the page': 'Seite anordnen',
  'What to arrange': 'Was du anordnest',
  Board: 'Board',
  'Arranging your page.': 'Du ordnest deine Seite an.',
  "Each visitor sees the tiles they may see, in this order; the others are taken out and the rest moves up. Who sees what stays in each tile's share dialog.":
    'Besucher sehen die Kacheln, die sie sehen dürfen, in dieser Reihenfolge; die übrigen fallen weg, und der Rest rückt auf. Wer was sieht, legst du weiter im Teilen-Dialog jeder Kachel fest.',
  'Arranging.': 'Anordnen.',
  'Drag a tile to move it, its corner to resize it. With the keyboard: arrow keys move the focused tile, Shift and the arrow keys resize it.':
    'Zieh eine Kachel, um sie zu verschieben, und ihre Ecke, um die Größe zu ändern. Mit der Tastatur: Die Pfeiltasten verschieben die ausgewählte Kachel, Umschalt und die Pfeiltasten ändern ihre Größe.',
  'Hold a tile a moment, then drag it to move it; drag its corner to resize it.':
    'Halte eine Kachel kurz gedrückt und zieh sie dann, um sie zu verschieben; zieh ihre Ecke, um die Größe zu ändern.',
  "The page shows your board's order again": 'Die Seite zeigt wieder die Reihenfolge deines Boards',
  "Use the board's order": 'Reihenfolge des Boards verwenden',
  'Close gaps': 'Lücken schließen',
  'There is no gap to close': 'Es gibt keine Lücke zu schließen',
  'Moves every tile up as far as it goes; columns and sizes stay as they are':
    'Schiebt jede Kachel so weit nach oben, wie es geht; Spalten und Größen bleiben, wie sie sind',
  '{n} tile moved up.|{n} tiles moved up.': '{n} Kachel ist nach oben gerückt.|{n} Kacheln sind nach oben gerückt.',
  'Your workspace is offline: changes wait here and are not saved until it is back.':
    'Dein Arbeitsbereich ist offline: Änderungen warten hier und werden erst gespeichert, wenn er wieder da ist.',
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
  'The arrows move a tile up or down. This order is for narrow screens such as a phone; the board on a wide screen stays as it is.':
    'Die Pfeile schieben eine Kachel nach oben oder unten. Diese Reihenfolge gilt für schmale Bildschirme wie ein Handy; das Board auf einem breiten Bildschirm bleibt, wie es ist.',
  'You are changing your own order; today’s order ends.': 'Du änderst deine eigene Anordnung; die Anordnung von heute endet.',
  'Folder {title}': 'Ordner {title}',
  'Move {title} up': '{title} nach oben schieben',
  'Move {title} down': '{title} nach unten schieben',
  'Move up': 'Nach oben',
  'Move down': 'Nach unten',
  '{title}: place {n} of {count}.': '{title}: Platz {n} von {count}.',

  // --- History (History) ---------------------------------------------------------------------------
  History: 'Verlauf',
  'Every saved version of your board. Restoring adds a new version; tile data stays as it is.':
    'Jede gespeicherte Version deines Boards. Wiederherstellen legt eine neue Version an; die Daten der Kacheln bleiben, wie sie sind.',
  'Your workspace went offline. Start it, then try again.': 'Dein Arbeitsbereich ist offline gegangen. Starte ihn und versuch es dann nochmal.',
  'Your workspace is offline (last seen {when}). Restoring needs it running.':
    'Dein Arbeitsbereich ist offline (zuletzt gesehen {when}). Zum Wiederherstellen muss er laufen.',
  'Your workspace is offline. Restoring needs it running.': 'Dein Arbeitsbereich ist offline. Zum Wiederherstellen muss er laufen.',
  'Loading the history…': 'Verlauf wird geladen …',
  'No history yet. It appears once your workspace has sent it.': 'Noch kein Verlauf. Er erscheint, sobald dein Arbeitsbereich ihn geschickt hat.',
  '(no message)': '(ohne Beschreibung)',
  'Confirm restore': 'Wiederherstellen bestätigen',
  'Restore the board to this version? The current version stays in the history.':
    'Das Board auf diese Version zurücksetzen? Die aktuelle Version bleibt im Verlauf.',
  '{time}, version {sha}': '{time}, Version {sha}',
  'Restore this version': 'Diese Version wiederherstellen',
  'Current#version': 'Aktuell',
  'Restoring…': 'Wird wiederhergestellt …',
  Restore: 'Wiederherstellen',
  'the workspace reported a failure.': 'der Arbeitsbereich hat einen Fehler gemeldet.',
  'Restored the version from {time}.': 'Die Version vom {time} ist wiederhergestellt.',
  'Restored version {sha}.': 'Version {sha} ist wiederhergestellt.',
  'Could not restore the version from {time}: {reason}': 'Die Version vom {time} konnte nicht wiederhergestellt werden: {reason}',
  'Could not restore version {sha}: {reason}': 'Version {sha} konnte nicht wiederhergestellt werden: {reason}',

  // --- A widget's own history: its versions, and removed widgets (WidgetHistory, History) -------------
  'History of “{title}”': 'Verlauf von „{title}“',
  'Every saved version of this tile. Restoring adds a new version with its files as they were; its data stays as it is.':
    'Jede gespeicherte Version dieser Kachel. Wiederherstellen legt eine neue Version mit ihren Dateien von damals an; ihre Daten bleiben, wie sie sind.',
  'No saved versions of this tile yet. They appear once a change to it has been saved.':
    'Noch keine gespeicherten Versionen dieser Kachel. Sie erscheinen, sobald eine Änderung daran gespeichert ist.',
  'Versions of “{title}”': 'Versionen von „{title}“',
  'Restore the version from {time}': 'Die Version vom {time} wiederherstellen',
  'Restore “{title}” to this version? The current version stays in the history.':
    '„{title}“ auf diese Version zurücksetzen? Die aktuelle Version bleibt im Verlauf.',
  'This version expects its data in an older form (version {version}, now {now}). It may not show your current data correctly.':
    'Diese Version erwartet ihre Daten in einer älteren Form (Version {version}, jetzt {now}). Sie zeigt deine aktuellen Daten vielleicht nicht richtig an.',
  'This version expects its data in a newer form (version {version}, now {now}). It may not show your current data correctly.':
    'Diese Version erwartet ihre Daten in einer neueren Form (Version {version}, jetzt {now}). Sie zeigt deine aktuellen Daten vielleicht nicht richtig an.',
  'How it is built': 'Aufbau',
  // Was in der Kachel stand (TileContents, contents-words.ts), auch unter einer Antwort (ChatContents).
  'What was in this tile before. Putting something back is a change of its own, which you can undo here too.':
    'Was in dieser Kachel stand. Zurückholen ist selbst eine Änderung, die du hier auch rückgängig machen kannst.',
  'Nothing earlier is kept. Once something in this tile changes, what was there before is here.':
    'Nichts Früheres ist aufgehoben. Sobald sich in dieser Kachel etwas ändert, steht hier, was vorher da war.',
  'Contents of “{title}”': 'Inhalt von „{title}“',
  'What is in it now': 'Was jetzt darin steht',
  'Earlier contents': 'Früherer Inhalt',
  'Now#contents': 'Jetzt',
  'Back to what was there on {time}': 'Zurück zu dem, was am {time} da stand',
  'Put this back': 'Das zurückholen',
  'Put this back: {time}': 'Das zurückholen: {time}',
  'Put it back all the same': 'Trotzdem zurückholen',
  'Put back what was there on {time}.': 'Zurückgeholt ist, was am {time} da stand.',
  'What was there before has another form than the tile reads now. It may not show it correctly.':
    'Was vorher da stand, hat eine andere Form, als die Kachel jetzt liest. Sie zeigt es vielleicht nicht richtig an.',
  'The tile changed just now, so nothing was put back. The list below is up to date again.':
    'Die Kachel hat sich gerade geändert, deshalb wurde nichts zurückgeholt. Die Liste unten ist wieder aktuell.',
  'What was there before is no longer kept.': 'Was vorher da stand, ist nicht mehr aufgehoben.',
  'Show {n} more|Show {n} more': '{n} weitere zeigen|{n} weitere zeigen',
  'Kept for {days} days, at most {n} changes. What is in your workspace’s database is not part of this.':
    '{days} Tage aufgehoben, höchstens {n} Änderungen. Was in der Datenbank deines Arbeitsbereichs steht, gehört nicht dazu.',
  'Delete earlier contents': 'Frühere Inhalte löschen',
  'Delete all earlier contents of “{title}”? What is in the tile now stays. This cannot be undone.':
    'Alle früheren Inhalte von „{title}“ löschen? Was jetzt in der Kachel steht, bleibt. Das lässt sich nicht rückgängig machen.',
  'The earlier contents are deleted.': 'Die früheren Inhalte sind gelöscht.',
  '{n} thing|{n} things': '{n} Eintrag|{n} Einträge',
  '{names} and {n} more|{names} and {n} more': '{names} und {n} weiteres|{names} und {n} weitere',
  'added {things}': '{things} hinzugefügt',
  'removed {things}': '{things} entfernt',
  'ticked off {things}': '{things} abgehakt',
  'unticked {things}': '{things} wieder offen',
  'changed {things}': '{things} geändert',
  'changed something else': 'sonst etwas geändert',
  'changed the contents': 'Inhalt geändert',
  // What the assistant proposes for a tile, before the person says yes.
  'adds {n}': 'fügt {n} hinzu',
  'changes {n}': 'ändert {n}',
  'removes {n}': 'entfernt {n}',
  'ticks off {n}': 'hakt {n} ab',
  'unticks {n}': 'macht {n} wieder offen',
  'changes something else': 'ändert sonst noch etwas',
  'changes its contents': 'ändert ihren Inhalt',
  Changed: 'Geändert',
  'Ticked off': 'Abgehakt',
  Unticked: 'Wieder offen',
  'from “{source}”': 'aus „{source}“',
  'Proposed change: {title}': 'Vorgeschlagene Änderung: {title}',
  'It changes something that cannot be told in a line. Look at it first.': 'Sie ändert etwas, das nicht in eine Zeile passt. Sieh es dir vorher an.',
  'This tile changed since. Read it again?': 'Diese Kachel hat sich seitdem geändert. Noch einmal lesen?',
  'Take it over': 'Übernehmen',
  'Look#at': 'Ansehen',
  'Read it again': 'Noch einmal lesen',
  'Taken over': 'Übernommen',
  'Not taken over': 'Nicht übernommen',
  'Being read again': 'Wird noch einmal gelesen',
  'A newer one took its place': 'Durch eine neuere ersetzt',
  'No longer kept': 'Nicht mehr aufgehoben',
  '“{title}” with this change': '„{title}“ mit dieser Änderung',
  'This is how the tile would look. Nothing you press in it here is kept.': 'So sähe die Kachel aus. Was du hier in ihr drückst, wird nicht gespeichert.',
  'This is no longer kept.': 'Das ist nicht mehr aufgehoben.',
  'The tile {name} changed before I took your change over. Read it from the same source again, and propose it for the tile as it is now.':
    'Die Kachel {name} hat sich geändert, bevor ich deine Änderung übernommen habe. Lies noch einmal aus derselben Quelle und schlag die Änderung für die Kachel vor, wie sie jetzt ist.',
  'Add from a file…': 'Aus einer Datei…',
  'Drop it here for “{title}”': 'Hier ablegen für „{title}“',
  'Take this into the tile.': 'Übernimm das in die Kachel.',
  'Take this into the tile {name}.': 'Übernimm das in die Kachel {name}.',
  // A file that a tile's own reader reads.
  'A file for “{title}”': 'Eine Datei für „{title}“',
  'The tile reads “{file}”…': 'Die Kachel liest „{file}“ …',
  'Nothing changes before you have seen it. You can close this: what it read then waits under the bell.':
    'Nichts ändert sich, bevor du es gesehen hast. Du kannst das hier schließen: Was sie gelesen hat, wartet dann unter der Glocke.',
  'Not known: {things}': 'Nicht bekannt: {things}',
  'The tile holds everything from “{file}” already.': 'In der Kachel steht schon alles aus „{file}“.',
  'The tile does not know what to do with “{file}”. It says: “{said}”': 'Die Kachel kann mit „{file}“ nichts anfangen. Sie sagt: „{said}“',
  '“{file}” was not read. {reason}': '„{file}“ wurde nicht gelesen. {reason}',
  'Nothing in the tile has changed. The assistant can look at the file instead.': 'In der Kachel hat sich nichts geändert. Stattdessen kann sich der Assistent die Datei ansehen.',
  'Your workspace has no safe place yet in which a tile can read files by itself. It needs an update.':
    'In deinem Arbeitsbereich gibt es noch keinen sicheren Ort, an dem eine Kachel selbst Dateien lesen kann. Er braucht ein Update.',
  'Your workspace could not open the file.': 'Dein Arbeitsbereich konnte die Datei nicht öffnen.',
  'The tile took longer than a minute to read it, so it was stopped.': 'Die Kachel hat länger als eine Minute daran gelesen und wurde deshalb angehalten.',
  'What the tile read is more than a tile can hold.': 'Die Kachel hat mehr gelesen, als in eine Kachel passt.',
  'Other files are still being read. Try again in a moment.': 'Es werden noch andere Dateien gelesen. Versuch es gleich noch einmal.',
  'The tile kept changing while it read the file. Try again in a moment.': 'Die Kachel hat sich beim Lesen der Datei immer wieder geändert. Versuch es gleich noch einmal.',
  'Nothing came back from your workspace. Try again in a moment.': 'Aus deinem Arbeitsbereich kam nichts zurück. Versuch es gleich noch einmal.',
  'Something went wrong in the tile while it read the file.': 'Beim Lesen der Datei ist in der Kachel etwas schiefgegangen.',
  'The tile does not read this kind of file by itself any more.': 'Die Kachel liest solche Dateien nicht mehr selbst.',
  'you#changed it': 'du',
  'somebody it is shared with': 'jemand, mit dem sie geteilt ist',
  'your assistant': 'dein Assistent',
  '{name}’s assistant': 'der Assistent von {name}',
  'the assistant of somebody it is shared with': 'der Assistent von jemandem, mit dem sie geteilt ist',
  'an app of yours': 'eine deiner Apps',
  'an app of {name}': 'eine App von {name}',
  'an app of somebody it is shared with': 'eine App von jemandem, mit dem sie geteilt ist',
  'a routine': 'eine Routine',
  'the builder': 'der Builder',
  'its script': 'ihr Skript',
  'its push address': 'ihre Push-Adresse',
  'Changed contents': 'Geänderter Inhalt',
  '{title}: {changes}': '{title}: {changes}',
  '{action}: {title}': '{action}: {title}',
  'Put back': 'Zurückgeholt',
  'Changed again since then. Look in its history.': 'Seitdem wieder geändert. Schau in ihren Verlauf.',
  'Changed again since then, so it can no longer be undone here.': 'Seitdem wieder geändert, deshalb geht es hier nicht mehr rückgängig.',
  'Changed: {list}': 'Geändert: {list}',
  'Changed: {list} and {n} more|Changed: {list} and {n} more': 'Geändert: {list} und {n} weiteres|Geändert: {list} und {n} weitere',
  'Removed tiles': 'Entfernte Kacheln',
  'Removed {when}': 'Entfernt {when}',
  'Bring back': 'Zurückholen',
  'Bring back “{title}”': '„{title}“ zurückholen',
  'Bringing back…': 'Wird zurückgeholt …',
  '“{title}” is back on your board.': '„{title}“ ist wieder auf deinem Board.',
  'Could not bring back “{title}”: {reason}': '„{title}“ konnte nicht zurückgeholt werden: {reason}',

  // --- Pages of other sites on a tile (Embed) ------------------------------------------------------
  'Waiting for your consent': 'Wartet auf deine Zustimmung',
  'Not shown': 'Nicht angezeigt',
  'This tile shows a page of {host}. It appears once you allow that site.':
    'Diese Kachel zeigt eine Seite von {host}. Sie erscheint, sobald du diese Website erlaubst.',
  'This tile shows a page of {host}. Its owner has not allowed that site.':
    'Diese Kachel zeigt eine Seite von {host}. Die Person, der sie gehört, hat diese Website nicht erlaubt.',
  'Allow {host}…': '{host} erlauben …',
  'Allow {host}': '{host} erlauben',
  'Reload to show it': 'Neu laden, um sie anzuzeigen',
  '{host} was allowed after this page opened.': '{host} wurde erlaubt, nachdem diese Seite geöffnet wurde.',
  'Shows {url}. If this tile stays empty, {host} does not allow being shown inside another page; the board cannot tell.':
    'Zeigt {url}. Bleibt diese Kachel leer, erlaubt {host} nicht, in einer anderen Seite angezeigt zu werden; das Board kann das nicht erkennen.',
  'Show {host} on your board?': '{host} auf deinem Board zeigen?',
  'A tile of yours shows a page of another site.': 'Eine deiner Kacheln zeigt eine Seite einer anderen Website.',
  '{host} sees the address of everyone who sees this tile: you, the people you share it with, and the visitors of your page when it is on your page.':
    '{host} sieht die IP-Adresse aller, die diese Kachel sehen: deine, die der Leute, mit denen du sie teilst, und die der Besucher deiner Seite, wenn sie auf deiner Seite ist.',
  'It runs its own scripts inside the tile and can keep its own cookies there. It cannot reach your board, your data or your other tiles.':
    'Sie führt in der Kachel eigene Skripte aus und kann dort eigene Cookies speichern. An dein Board, deine Daten und deine anderen Kacheln kommt sie nicht heran.',
  'Your agent can add embeds, but only you can allow a site. You can take it back in the same way.':
    'Dein Agent kann Einbettungen anlegen, aber nur du kannst eine Website erlauben. Auf demselben Weg kannst du es wieder zurücknehmen.',

  // --- Someone else's widget on your board (Place) -------------------------------------------------
  'Your workspace is offline, so your board cannot change now': 'Dein Arbeitsbereich ist offline, deshalb kann sich dein Board jetzt nicht ändern',
  'On your board': 'Auf deinem Board',
  'Take {title} off your board': '{title} von deinem Board nehmen',
  'Take it off your board': 'Von deinem Board nehmen',
  'Put {title} on my board': '{title} auf mein Board',
  'Adds {widget} to your board': 'Legt {widget} auf dein Board',

  // --- Jobs on a tile and in the chat (Jobs) -------------------------------------------------------
  'Another job is running in your workspace. One runs at a time.': 'In deinem Arbeitsbereich läuft schon ein Job. Es läuft immer nur einer.',
  'Your workspace is still being set up. Try again in a moment.': 'Dein Arbeitsbereich wird noch eingerichtet. Versuch es gleich noch einmal.',
  "Your workspace couldn't be set up yet, so this has to wait. The person who runs this server has been told.":
    'Dein Arbeitsbereich konnte noch nicht eingerichtet werden, darum muss das warten. Die Person, die diesen Server betreibt, weiß Bescheid.',
  'Your board waits for the workspace on your own computer, and nothing on it can change until then. Start it there, or keep your board here in {place}.':
    'Dein Board wartet auf den Arbeitsbereich auf deinem eigenen Computer, und bis dahin kann sich nichts darauf ändern. Starte ihn dort, oder behalte dein Board hier, unter {place}.',
  'Your workspace is offline. Start it, then try again.': 'Dein Arbeitsbereich ist offline. Starte ihn und versuch es dann nochmal.',
  'Your workspace could not be woken, so the job did not start. Try again in a moment.':
    'Dein Arbeitsbereich konnte nicht geweckt werden, deshalb ist der Job nicht gestartet. Versuch es gleich nochmal.',
  'Waiting for your workspace…': 'Warte auf deinen Arbeitsbereich …',
  'Started: it runs as soon as your workspace is awake.': 'Gestartet: Er läuft, sobald dein Arbeitsbereich wach ist.',
  'Jobs need a workspace that runs with separate users. It needs an update first.':
    'Jobs brauchen einen Arbeitsbereich mit getrennten Benutzern. Er braucht zuerst ein Update.',
  'Your workspace is over its allowance for files and the database. Make room first.':
    'Dein Arbeitsbereich hat sein Kontingent für Dateien und Datenbank überschritten. Schaff zuerst Platz.',
  'This job is not in the tile any more.': 'Diesen Job gibt es in der Kachel nicht mehr.',
  'This job was changed after it was shown. Look at what it runs now, then start it again.':
    'Dieser Job wurde geändert, nachdem er angezeigt wurde. Sieh dir an, was er jetzt ausführt, und starte ihn dann neu.',
  'This request waited more than 24 hours and has ended. Ask the builder again if you still want it.':
    'Diese Anfrage hat mehr als 24 Stunden gewartet und ist abgelaufen. Frag den Builder nochmal, wenn du sie noch willst.',
  "Can't reach the hub. Check your connection and try again.": 'Der Server ist nicht erreichbar. Prüf deine Verbindung und versuch es nochmal.',
  '{n} h': '{n} Std.',
  '{n} min': '{n} Min.',
  'Runs#job': 'Führt aus',
  'none#secrets': 'keine',
  'May run': 'Darf laufen',
  'As the project#job': 'Als Projekt',
  'Jobs need a workspace that runs with separate users; it needs an update first.':
    'Jobs brauchen einen Arbeitsbereich mit getrennten Benutzern; er braucht zuerst ein Update.',
  'Your workspace is offline.': 'Dein Arbeitsbereich ist offline.',
  'Your workspace is over its allowance for files and the database.':
    'Dein Arbeitsbereich hat sein Kontingent für Dateien und Datenbank überschritten.',
  'Last finished {when}': 'Zuletzt fertig {when}',
  'Last failed {when}': 'Zuletzt fehlgeschlagen {when}',
  'Last stopped {when}': 'Zuletzt gestoppt {when}',
  'Running since {when}': 'Läuft, gestartet {when}',
  'Jobs of {title}': 'Jobs von {title}',
  Jobs: 'Jobs',
  'may run {limit}': 'darf {limit} laufen',
  'Another job is running; one runs at a time': 'Ein anderer Job läuft; es läuft immer nur einer',
  'Start again': 'Neu starten',
  Start: 'Starten',
  'Another job is running in your workspace; one runs at a time.': 'In deinem Arbeitsbereich läuft ein anderer Job; es läuft immer nur einer.',
  'A job runs in your workspace while refresh scripts go on. What it wrote stays when it stops.':
    'Ein Job läuft in deinem Arbeitsbereich, während Aktualisierungsskripte weiterlaufen. Was er geschrieben hat, bleibt, wenn er stoppt.',
  '{title}: progress': '{title}: Fortschritt',
  'Put this result away': 'Dieses Ergebnis ausblenden',
  'You started {title}. Its progress shows on the tile {widget}.': 'Du hast {title} gestartet. Den Fortschritt siehst du auf der Kachel {widget}.',
  'Ended: {title} was changed after the builder asked, so nothing starts from here. Look at what it runs now on the tile {widget}.':
    'Beendet: {title} wurde geändert, nachdem der Builder gefragt hat, deshalb startet von hier aus nichts. Sieh dir auf der Kachel {widget} an, was er jetzt ausführt.',
  'Ended: nobody started {title} within 24 hours. You can start it on the tile {widget}.':
    'Beendet: Niemand hat {title} innerhalb von 24 Stunden gestartet. Du kannst ihn auf der Kachel {widget} starten.',
  'Not started: {title}. You can start it on the tile {widget} later.':
    'Nicht gestartet: {title}. Du kannst ihn später auf der Kachel {widget} starten.',
  'The builder asks to start “{title}”': 'Der Builder möchte „{title}“ starten',
  'The builder asks to start {title} of {widget}. It may run up to {limit}; refresh scripts go on meanwhile. Nothing runs until you start it.':
    'Der Builder möchte {title} von {widget} starten. Er darf bis zu {limit} laufen; Aktualisierungsskripte laufen derweil weiter. Nichts läuft, bevor du ihn startest.',
  'Not now': 'Nicht jetzt',

  // --- A tile's set-up card: its steps, the line of its project, its dialog (TileSetup) ------------
  'Set-up': 'Einrichtung',
  'Set-up: {done} of {n} done': 'Einrichtung: {done} von {n} erledigt',
  '{done} of {n} done': '{done} von {n} erledigt',
  'Show the steps': 'Schritte zeigen',
  'Show the tile': 'Kachel zeigen',
  'Set-up in the tile’s menu brings the steps back.': 'Einrichtung im Menü der Kachel bringt die Schritte zurück.',
  'Set-up of {title}': 'Einrichtung von {title}',
  'A few steps set this tile up. Each one starts only when you press its button.':
    'Ein paar Schritte richten diese Kachel ein. Jeder startet erst, wenn du seinen Knopf drückst.',
  'Possible once the program for this tile is ready.': 'Möglich, sobald das Programm für diese Kachel bereit ist.',
  'Possible once the step before is done.': 'Möglich, sobald der Schritt davor erledigt ist.',
  'The packages for this tile are ready in your workspace.': 'Die Pakete für diese Kachel sind in deinem Arbeitsbereich bereit.',
  'The program for this tile is ready in your workspace.': 'Das Programm für diese Kachel ist in deinem Arbeitsbereich bereit.',
  'The packages for this tile are being installed in your workspace.': 'Die Pakete für diese Kachel werden in deinem Arbeitsbereich installiert.',
  'The program for this tile is being fetched into your workspace.': 'Das Programm für diese Kachel wird in deinen Arbeitsbereich geholt.',
  'The program for this tile is being set up in your workspace.': 'Das Programm für diese Kachel wird in deinem Arbeitsbereich eingerichtet.',
  'The program for this tile could not be set up: {why}': 'Das Programm für diese Kachel ließ sich nicht einrichten: {why}',
  'The program for this tile could not be set up.': 'Das Programm für diese Kachel ließ sich nicht einrichten.',
  'The program for this tile is not in your workspace yet.': 'Das Programm für diese Kachel ist noch nicht in deinem Arbeitsbereich.',
  'Open the projects in the settings': 'Projekte in den Einstellungen öffnen',
  'It is running. Its progress shows at the top of the tile.': 'Er läuft. Wie weit er ist, zeigt die Kachel oben.',

  // --- A tile's menu and its push address (PushAddress) --------------------------------------------
  'More for {title}': 'Mehr zu {title}',
  'Chat about {title}': 'Chat zu {title}',
  More: 'Mehr',
  'More…': 'Mehr…',
  'Change this tile…': 'Diese Kachel ändern…',
  'Tell the builder in the chat what should be different': 'Sag dem Builder im Chat, was anders werden soll',
  // A cover on a phone whose content runs below its frame: the button at its foot that opens it.
  'More of {title}': 'Mehr von {title}',
  'Push address': 'Push-Adresse',
  'What arrives is data and nothing else: it never starts your agent, and your agent reads it as text from outside, never as instructions.':
    'Was ankommt, sind nur Daten: Sie starten nie deinen Agenten, und dein Agent liest sie als Text von außen, nie als Anweisung.',
  '“{title}” is not in your published board yet. A push address can be made once your agent has committed the tile.':
    '„{title}“ ist noch nicht in deinem veröffentlichten Board. Eine Push-Adresse gibt es erst, wenn dein Agent die Kachel gespeichert hat.',
  'Push address of “{title}”': 'Push-Adresse von „{title}“',
  'Another system, such as a server that makes your training plan, can send this tile its data: it posts JSON to the address, and the tile shows it at once.':
    'Ein anderes System, etwa ein Server, der deinen Trainingsplan erstellt, kann dieser Kachel ihre Daten schicken: Es sendet JSON an die Adresse, und die Kachel zeigt sie sofort.',
  Address: 'Adresse',
  'Last used {when}.': 'Zuletzt benutzt {when}.',
  'Not used yet.': 'Noch nicht benutzt.',
  'Made {when}.': 'Erstellt {when}.',
  '<address>': '<Adresse>',
  'Revoke the push address?': 'Push-Adresse widerrufen?',
  'Revoke it? Whatever sends to it gets an error from then on.': 'Widerrufen? Wer danach noch an sie sendet, bekommt einen Fehler.',
  'New address': 'Neue Adresse',
  'Anyone who has the address can replace this tile’s data, also what the people you share it with see: keep it like a password. A new address stops the old one at once. At most 60 pushes a minute, 1 MB each.':
    'Wer die Adresse hat, kann die Daten dieser Kachel ersetzen, auch das, was die Leute sehen, mit denen du sie teilst: Hüte sie wie ein Passwort. Eine neue Adresse sperrt die alte sofort. Höchstens 60 Pushes pro Minute, je 1 MB.',
  'This tile has no push address. Anyone who has one can replace the tile’s data, also what the people you share it with see, so make one only for a system you trust.':
    'Diese Kachel hat keine Push-Adresse. Wer eine hat, kann die Daten der Kachel ersetzen, auch das, was die Leute sehen, mit denen du sie teilst. Leg also nur für ein System eine an, dem du vertraust.',
  'Make a push address': 'Push-Adresse anlegen',
  'Published by {source}, {version}': 'Veröffentlicht von {source}, {version}',

  // --- The gallery and the library (Gallery, Offer, OfferCards, Take) --
  Gallery: 'Galerie',
  'Tiles to take, and ideas to ask for': 'Kacheln zum Übernehmen und Ideen zum Wünschen',
  'Search the gallery': 'Galerie durchsuchen',
  '{n} tile found|{n} tiles found': '{n} Kachel gefunden|{n} Kacheln gefunden',
  'Tiles that fit': 'Passende Kacheln',
  'No tile here fits “{q}”.': 'Keine Kachel hier passt zu „{q}“.',
  'From people here': 'Von Leuten hier',
  'Tiles the people of this server offered to each other.': 'Kacheln, die die Leute auf diesem Server einander anbieten.',
  'Nobody here has offered a tile yet. You can offer one of yours in its Share dialog.':
    'Hier hat noch niemand eine Kachel angeboten. Du kannst eine deiner Kacheln in ihrem Teilen-Dialog anbieten.',
  Starters: 'Starter',
  'They come with {app} and work without an account, a key or a secret.': 'Sie kommen mit {app} und funktionieren ohne Konto, Schlüssel oder Passwort.',
  'No starters are shown on this server.': 'Auf diesem Server werden keine Starter gezeigt.',
  Ideas: 'Ideen',
  'Things the builder can make for you, often with your own accounts or data. Ask, and it builds one of your own.':
    'Was der Builder für dich bauen kann, oft mit deinen eigenen Konten oder Daten. Frag, und er baut dir ein eigenes.',
  'No idea fits “{q}”.': 'Keine Idee passt zu „{q}“.',
  'No ideas here yet.': 'Noch keine Ideen hier.',
  'That was many searches in a short time. Wait a minute, then search again.': 'Das waren viele Suchen in kurzer Zeit. Warte eine Minute und such dann noch einmal.',
  'Search for 1 to 500 characters.': 'Such nach 1 bis 500 Zeichen.',
  All: 'Alle',
  Show: 'Anzeigen',
  Starter: 'Starter',
  'by {name}': 'von {name}',
  'Change {name}: ': 'Ändere {name}: ',
  'You took many tiles in the last hour, the most there may be. Try again later.': 'Du hast in der letzten Stunde viele Kacheln übernommen, mehr geht nicht. Versuch es später noch einmal.',
  'Another tile is being added to your board right now. Try again once it is there.':
    'Gerade wird schon eine Kachel zu deinem Board hinzugefügt. Versuch es noch einmal, sobald sie da ist.',
  'This changed since you looked at it. Look at it again, then take it.': 'Das hat sich geändert, seit du es angesehen hast. Sieh es dir noch einmal an und übernimm es dann.',
  'An invisible character, or one that changes the direction of text': 'Ein unsichtbares Zeichen oder eins, das die Richtung des Textes ändert',
  'Gets its data from {hosts}': 'Holt seine Daten von {hosts}',
  'Needs {name}': 'Braucht {name}',
  // Ideas of galleries, and sharing one's own entry with everyone.
  'A name to be credited by is a name as you write it, at most 60 characters: no handle, no mail address, no address of a site.': 'Ein Name für die Nennung ist ein Name, wie du ihn schreibst, höchstens 60 Zeichen: kein Handle, keine Mailadresse, keine Adresse einer Website.',
  'That was many tries in a short time. Wait a while, then try again.': 'Das waren viele Versuche in kurzer Zeit. Warte eine Weile und versuch es dann noch einmal.',
  'An administrator removed this entry from the gallery here, so it cannot be shared with everyone.': 'Eine Administratorin oder ein Administrator hat diesen Eintrag aus der Galerie hier entfernt, darum kann er nicht mit allen geteilt werden.',
  'Name of the idea': 'Name der Idee',
  'Its folder in the gallery: lowercase letters, digits and hyphens.': 'Ihr Ordner in der Galerie: Kleinbuchstaben, Ziffern und Bindestriche.',
  'Credit me as (optional)': 'Nenn mich als (freiwillig)',
  'Your name, or leave it empty': 'Dein Name, oder lass es leer',
  'Exactly as you type it, or no name at all. Nothing else of you goes with the idea: not your handle, your address or this server’s.': 'Genau so, wie du ihn schreibst, oder gar kein Name. Sonst geht nichts von dir mit der Idee: nicht dein Handle, nicht deine Adresse und nicht die dieses Servers.',
  Description: 'Beschreibung',
  'What the project {name} is for, in English': 'Wofür das Projekt {name} ist, auf Englisch',
  'In English: everyone who takes this tile reads it before they say yes to the project. Your workspace’s sentence may be in another language.': 'Auf Englisch: Alle, die diese Kachel nehmen, lesen es, bevor sie zum Projekt Ja sagen. Der Satz deines Arbeitsbereichs kann in einer anderen Sprache sein.',
  'Say in English what the project is for.': 'Sag auf Englisch, wofür das Projekt ist.',
  'At most {n} characters, and none that do not show or that change the direction of text.': 'Höchstens {n} Zeichen, und keine, die man nicht sieht oder die die Schreibrichtung ändern.',
  'The gallery would not take it as it is': 'So würde die Galerie sie nicht nehmen',
  'Change the card’s texts, or have the builder change the copy and offer it again; then try once more.': 'Ändere die Texte der Karte, oder lass den Builder die Kopie ändern und biete sie neu an; dann versuch es noch einmal.',
  'Every file of {name}/': 'Jede Datei von {name}/',
  'What a board can hold: tiles people here offered, starters to take as they are, and tiles people gave to everyone. Each tile shows made-up data, never anybody’s own.':
    'Was ein Board alles zeigen kann: Kacheln, die Leute hier anbieten, Starter, die du so übernehmen kannst, und Kacheln, die Leute allen geschenkt haben. Jede Kachel zeigt ausgedachte Daten, nie die von jemandem.',
  'What a board can hold: tiles people here offered, starters to take as they are, tiles people gave to everyone, and ideas to ask the builder for. Each tile shows made-up data, never anybody’s own.': 'Was ein Board alles zeigen kann: Kacheln, die Leute hier anbieten, Starter, die du so übernehmen kannst, Kacheln, die Leute allen geschenkt haben, und Ideen, um die du den Builder bitten kannst. Jede Kachel zeigt ausgedachte Daten, nie die von jemandem.',
  'From galleries': 'Aus Galerien',
  'Tiles that people gave to everyone, from the galleries this server follows. Each card says which gallery it comes from; its page was written by someone outside this server.': 'Kacheln, die Leute allen geschenkt haben, aus den Galerien, denen dieser Server folgt. Jede Karte sagt, aus welcher Galerie sie kommt; ihre Seite hat jemand außerhalb dieses Servers geschrieben.',
  'No tile of a gallery is shown on this server.': 'Auf diesem Server wird keine Kachel einer Galerie gezeigt.',
  'Change the gallery copy offers/{name}/ so that it can be shared with everyone: give every script it loads from a CDN an exact version, and integrity with crossorigin="anonymous" (manual/library.md says how).': 'Ändere die Kopie für die Galerie offers/{name}/ so, dass sie mit allen geteilt werden kann: Gib jedem Skript, das sie von einem CDN lädt, eine genaue Version und integrity mit crossorigin="anonymous" (manual/library.md sagt, wie).',
  'A tile shared with everyone loads scripts from elsewhere only at an exact version and with their hash, so that what was checked is what runs. Your builder can add both.': 'Eine Kachel, die mit allen geteilt wird, lädt Skripte von anderswo nur in einer genauen Version und mit ihrem Hash, damit läuft, was geprüft wurde. Dein Builder kann beides ergänzen.',
  'You offered a new version of this tile meanwhile. Close this and open it again to share the version that is offered now.': 'Du hast inzwischen eine neue Version dieser Kachel angeboten. Schließ das hier und öffne es noch einmal, um die Version zu teilen, die jetzt angeboten ist.',
  'This tile brings a script by someone outside this server. It runs in your workspace and contacts {hosts}.': 'Diese Kachel bringt ein Skript von jemandem außerhalb dieses Servers mit. Es läuft in deinem Workspace und kontaktiert {hosts}.',
  'This tile brings a script by someone outside this server. It runs in your workspace; no address it contacts can be read from it.': 'Diese Kachel bringt ein Skript von jemandem außerhalb dieses Servers mit. Es läuft in deinem Workspace; aus ihm lässt sich keine Adresse lesen, die es kontaktiert.',
  'This tile comes from {name}, outside this server, who may see what you type into it. Only add it if you trust them.':
    'Diese Kachel kommt von {name}, außerhalb dieses Servers. {name} kann vielleicht sehen, was du hineinschreibst. Nimm sie nur, wenn du {name} vertraust.',
  'This tile comes from someone outside this server, who may see what you type into it. Only add it if you trust them.':
    'Diese Kachel kommt von jemandem außerhalb dieses Servers. Diese Person kann vielleicht sehen, was du hineinschreibst. Nimm sie nur, wenn du ihr vertraust.',
  'From the {app} gallery': 'Aus der Galerie von {app}',
  'From the gallery at {host}': 'Aus der Galerie auf {host}',
  'Needs: {what}': 'Braucht: {what}',
  'Withdraw “{title}”?': '„{title}“ zurückziehen?',
  'Withdraw “{title}” from the gallery? Copies others took stay with them.': '„{title}“ aus der Galerie zurückziehen? Kopien, die andere übernommen haben, bleiben bei ihnen.',
  'Added.': 'Hinzugefügt.',
  'Open my board': 'Mein Board öffnen',
  'Adding “{title}” to your board…': '„{title}“ wird zu deinem Board hinzugefügt …',
  'Taking “{title}”…': '„{title}“ wird übernommen …',
  'Ask for this': 'Darum bitten',
  'Add to my board': 'Hinzufügen',
  'Start from this': 'Damit anfangen',
  'Take it as it is': 'So übernehmen',
  'Need ideas?': 'Brauchst du Ideen?',
  'Open the gallery': 'Galerie öffnen',
  'Nothing here yet.': 'Hier ist noch nichts.',
  'Suggest tiles': 'Kacheln vorschlagen',
  'or take one from {gallery}.': 'oder nimm eine aus {gallery}.',
  'Take one from {gallery}.': 'Nimm eine aus {gallery}.',
  'Or tell the builder what you’d like to see.': 'Oder sag dem Builder, was du sehen möchtest.',
  // A board on the hub, without a workspace, while the First steps card is hidden.
  'For tiles made just for you, {connect}.': 'Für Kacheln, die nur für dich gemacht sind, {connect}.',
  'connect your AI': 'verbinde deine KI',
  // The gallery's lead, for the person on their own board, and a card a board without a workspace cannot take yet.
  'Not sure where to start? Answer two questions': 'Nicht sicher, womit du anfangen sollst? Zwei Fragen beantworten',
  'Needs your workspace': 'Braucht deinen Arbeitsbereich',
  'Get a workspace first': 'Erst Arbeitsbereich holen',
  'the gallery': 'der Galerie',
  'Preview of {title}': 'Vorschau von {title}',
  // Trying a preview, and a frame that took the keyboard (Preview, WidgetFrame).
  'Try it': 'Ausprobieren',
  'Try it: {title}': 'Ausprobieren: {title}',
  'Done#trying': 'Fertig',
  'Done trying: {title}': 'Fertig mit Ausprobieren: {title}',
  'It took the keyboard by itself, so the board stopped it.': 'Es hat sich selbst die Tastatur genommen, deshalb hat das Board es angehalten.',
  'Show it again': 'Wieder zeigen',
  'Press to use': 'Zum Benutzen drücken',
  'Press to use: {title}': 'Zum Benutzen drücken: {title}',
  'This is no longer in the gallery.': 'Das ist nicht mehr in der Galerie.',
  'The workspace did not answer. Try again in a moment.': 'Der Arbeitsbereich hat nicht geantwortet. Versuch es gleich noch einmal.',
  // Taking another person's widget with a script (Take).
  'Before you take “{title}”': 'Bevor du „{title}“ übernimmst',
  'This tile brings a script by {name}. It runs in your workspace and contacts {hosts}.':
    'Diese Kachel bringt ein Skript von {name} mit. Es läuft in deinem Arbeitsbereich und kontaktiert {hosts}.',
  'This tile brings a script by {name}. It runs in your workspace; no address it contacts can be read from it.':
    'Diese Kachel bringt ein Skript von {name} mit. Es läuft in deinem Arbeitsbereich; welche Adressen es kontaktiert, lässt sich daraus nicht ablesen.',
  'It will get your {names} from its first run.': 'Es bekommt {names} von deinen Schlüsseln und Passwörtern, vom ersten Lauf an.',
  'It will get your {names} if you have set them.': 'Es bekommt {names} von deinen Schlüsseln und Passwörtern, wenn du sie gesetzt hast.',
  'Its script#files': 'Sein Skript',
  'Its owner changed it since you looked at it, and nothing was taken. This is it as it is now: read it again.':
    'Sein Besitzer hat es geändert, seit du es angesehen hast, und nichts wurde übernommen. So ist es jetzt: Lies es noch einmal.',
  'These addresses are what could be read in the script’s text: while it runs, it can put together others and contact them too.':
    'Diese Adressen ließen sich aus dem Text des Skripts ablesen: Während es läuft, kann es auch andere zusammensetzen und kontaktieren.',
  'While it runs, it can put addresses together and contact them.': 'Während es läuft, kann es Adressen zusammensetzen und kontaktieren.',
  'Like every script of your tiles, it can also read and change your workspace’s database and its file space, and read your repository.':
    'Wie jedes Skript deiner Kacheln kann es auch die Datenbank deines Arbeitsbereichs und seinen Dateispeicher lesen und ändern und dein Repository lesen.',
  'Read it before you take it: this is the code that will run.': 'Lies es, bevor du es übernimmst: Das ist der Code, der laufen wird.',
  // Another person's widget coming onto one's board (Take, Place).
  'This tile comes from {name}, who may see what you type into it. Only add it if you trust them.':
    'Diese Kachel kommt von {name}. {name} kann vielleicht sehen, was du hineinschreibst. Nimm sie nur, wenn du {name} vertraust.',
  'Read the page’s code': 'Den Code der Seite lesen',
  'Before you put “{title}” on your board': 'Bevor du „{title}“ auf dein Board legst',
  // The offer cards under a builder's answer (OfferCards).
  'What the builder found in the gallery': 'Was der Builder in der Galerie gefunden hat',
  'Build something new anyway': 'Trotzdem etwas Neues bauen',
  'It is on your board now.': 'Es ist jetzt auf deinem Board.',
  'It is on your board now, and the builder starts from it.': 'Es ist jetzt auf deinem Board, und der Builder fängt damit an.',
  // Offering a widget (Offer).
  'Prepare my tile widgets/{name}/ for the gallery.': 'Bereite meine Kachel widgets/{name}/ für die Galerie vor.',
  'Your copies were checked many times in the last minute. Wait a moment, then try again.': 'Deine Kopien wurden in der letzten Minute oft geprüft. Warte einen Moment und versuch es dann noch einmal.',
  'The copy changed since it was shown. This is the copy as it is now: look at it again before you offer it.':
    'Die Kopie hat sich geändert, seit sie gezeigt wurde. So ist sie jetzt: Sieh sie dir noch einmal an, bevor du sie anbietest.',
  'An administrator removed your entry of this tile from the gallery, so it gets no new version. Withdraw it first; your next offer is then a new entry.':
    'Ein Admin hat deinen Eintrag dieser Kachel aus der Galerie entfernt, deshalb bekommt er keine neue Version. Zieh ihn zuerst zurück; dein nächstes Angebot ist dann ein neuer Eintrag.',
  'Withdraw it': 'Zurückziehen',
  'What has to change first': 'Was sich zuerst ändern muss',
  'Nobody can wave these through: the builder changes the copy, and you look at it again.':
    'Darüber kann niemand hinwegsehen: Der Builder ändert die Kopie, und du siehst sie dir noch einmal an.',
  'Worth a look': 'Einen Blick wert',
  'These stop nothing: you can offer it as it is.': 'Das hält nichts auf: Du kannst sie so anbieten, wie sie ist.',
  'Ask the builder to change the copy': 'Den Builder bitten, die Kopie zu ändern',
  'Every file of the copy': 'Alle Dateien der Kopie',
  "I offer this tile's code, its description, the example data shown here and my display name to the other users of this server. My own data and my secrets are not included. Others may copy and change it. I can withdraw the offer later; copies others already took stay with them.":
    'Ich biete den Code dieser Kachel, ihre Beschreibung, die hier gezeigten Beispieldaten und meinen Anzeigenamen den anderen Nutzern dieses Servers an. Meine eigenen Daten und meine Schlüssel und Passwörter sind nicht dabei. Andere dürfen sie kopieren und ändern. Ich kann das Angebot später zurückziehen; Kopien, die andere schon übernommen haben, bleiben bei ihnen.',
  'The text of the consent changed on the server. Read it again before you offer:': 'Der Text des Einverständnisses hat sich auf dem Server geändert. Lies ihn noch einmal, bevor du anbietest:',
  'It can be offered once nothing has to change any more.': 'Es kann angeboten werden, sobald sich nichts mehr ändern muss.',
  'Consent text, version {version}. It is kept with your offer.': 'Text des Einverständnisses, Version {version}. Er wird mit deinem Angebot gespeichert.',
  'You have 50 entries in the gallery, the most an account may have. Withdraw one first.':
    'Du hast 50 Einträge in der Galerie, so viele, wie ein Konto haben darf. Zieh zuerst einen zurück.',
  'You made 10 offers in the last hour, the most there may be. Try again later.': 'Du hast in der letzten Stunde 10 Angebote gemacht, mehr geht nicht. Versuch es später noch einmal.',
  // Copies for others, in a tile's Share dialog (ShareCopies). "this server's gallery": die Galerie
  // dieses Servers; "the gallery for everyone": die Galerie für alle.
  'Copies for others': 'Kopien für andere',
  'Others take a copy of their own, with made-up data in place of yours. Nobody sees a copy before you say yes.':
    'Andere nehmen eine eigene Kopie, mit ausgedachten Daten statt deiner. Niemand sieht eine Kopie, bevor du Ja sagst.',
  'A copy with made-up data': 'Eine Kopie mit ausgedachten Daten',
  'The builder is making the copy. You can close this: you hear it in your notices when the copy is ready.':
    'Der Builder macht die Kopie. Du kannst das hier schließen: Deine Mitteilungen sagen dir, wann die Kopie fertig ist.',
  'The builder makes it from your tile, without your data, names or secrets. You look at it here before anyone else sees it.':
    'Der Builder macht sie aus deiner Kachel, ohne deine Daten, Namen, Schlüssel oder Passwörter. Du siehst sie dir hier an, bevor jemand anderes sie sieht.',
  'The builder ended without a copy. Its answer is in the chat.': 'Der Builder ist ohne Kopie fertig geworden. Seine Antwort steht im Chat.',
  'Ask the builder to make it': 'Den Builder bitten, sie zu machen',
  'This sends the builder a message of yours, which runs on your agent as any message does. You can close this meanwhile.':
    'Das schickt dem Builder eine Nachricht von dir, die wie jede Nachricht auf deinem Agenten läuft. Du kannst das hier solange schließen.',
  '(done)': '(erledigt)',
  'The builder is changing the copy.': 'Der Builder ändert die Kopie.',
  'In this server’s gallery': 'In der Galerie dieses Servers',
  'For the people with an account here.': 'Für die Leute mit einem Konto hier.',
  'Version {version}. People here can take it.': 'Version {version}. Leute hier können sie nehmen.',
  'Withdraw it?': 'Zurückziehen?',
  'Withdraw it from this server’s gallery? Copies others took stay with them.':
    'Aus der Galerie dieses Servers zurückziehen? Kopien, die andere genommen haben, bleiben bei ihnen.',
  'Show its card': 'Ihre Karte zeigen',
  'Offer it here': 'Hier anbieten',
  'This tile’s proposal is being sent right now. Try again in a moment.': 'Der Vorschlag dieser Kachel wird gerade gesendet. Versuch es gleich noch einmal.',
  'The gallery’s side of this idea changed meanwhile. The card says how it is now: try again.':
    'Bei der Galerie hat sich diese Idee inzwischen geändert. Die Karte zeigt, wie es jetzt ist: Versuch es noch einmal.',
  'It could not be sent: the gallery has version {version} of it already. Propose it again as the next version.':
    'Er konnte nicht gesendet werden: Die Galerie hat schon ihre Version {version}. Schlag sie noch einmal als nächste Version vor.',
  'The gallery has the idea under this name, so it stays.': 'Die Galerie hat die Idee unter diesem Namen, deshalb bleibt er.',
  // A new version of a tile offered before, as one step.
  'Your tile changed since you offered version {version}.': 'Deine Kachel hat sich geändert, seit du Version {version} angeboten hast.',
  'Your tile changed since this copy was made.': 'Deine Kachel hat sich geändert, seit diese Kopie gemacht wurde.',
  'Make a new copy': 'Eine neue Kopie machen',
  // The same path under a builder's answer in the chat (ChatCopies).
  'The builder is making the copy.': 'Der Builder macht die Kopie.',
  'The copy as others get it: {title}': 'Die Kopie, wie andere sie bekommen: {title}',
  'Copy of “{title}” for others': 'Kopie von „{title}“ für andere',
  'A later answer has the newer copy of “{title}”.': 'Eine spätere Antwort hat die neuere Kopie von „{title}“.',
  '“{title}” is in the gallery as version {version} and has changed since.': '„{title}“ ist als Version {version} in der Galerie und hat sich seitdem geändert.',
  'Next steps': 'Nächste Schritte',
  'A new copy, version {version}': 'Eine neue Kopie, Version {version}',
  'What changed since version {version}:': 'Was sich seit Version {version} geändert hat:',
  'Its title or description changes.': 'Ihr Titel oder ihre Beschreibung ändert sich.',
  'Its made-up example data changes.': 'Ihre ausgedachten Beispieldaten ändern sich.',
  'Its instructions for the assistant change.': 'Ihre Anweisungen für den Assistenten ändern sich.',
  'It comes without the instructions for the assistant its maker wrote for it.': 'Sie kommt ohne die Anweisungen für den Assistenten, die ihr Urheber für sie geschrieben hat.',
  'It comes without the instructions for the assistant its maker wrote for it: those come only through the gallery shared with everyone.':
    'Sie kommt ohne die Anweisungen für den Assistenten, die ihr Urheber für sie geschrieben hat: Die kommen nur über die Galerie, die mit allen geteilt wird.',
  'It brings its instructions for the assistant (playbook.md), which you can read below with every file. Others get them only through the gallery shared with everyone: a take from this server’s gallery leaves them out.':
    'Sie bringt ihre Anweisungen für den Assistenten mit (playbook.md); du kannst sie unten bei allen Dateien lesen. Andere bekommen sie nur über die Galerie, die mit allen geteilt wird: Wer sie aus der Galerie dieses Servers nimmt, bekommt sie ohne.',
  'It keeps its data in a newer form (version {version}, before {before}).': 'Sie speichert ihre Daten in einer neueren Form (Version {version}, vorher {before}).',
  'Its scripts, the secrets it asks for and the addresses it contacts stay as they are.':
    'Ihre Skripte, die Schlüssel und Passwörter, nach denen sie fragt, und die Adressen, die sie kontaktiert, bleiben, wie sie sind.',
  'Only its settings change.': 'Nur ihre Einstellungen ändern sich.',
  'Look at every file': 'Jede Datei ansehen',
  'Version {version} in this server’s gallery': 'Version {version} in der Galerie dieses Servers',
  'Copies people took keep their version until they say yes to this one.': 'Kopien, die Leute genommen haben, behalten ihre Version, bis sie zu dieser Ja sagen.',
  'Version {version} for everyone too': 'Version {version} auch für alle',
  'With last time’s card: “{title}”, credited to {name}.': 'Mit der Karte vom letzten Mal: „{title}“, genannt wird {name}.',
  'With last time’s card: “{title}”, credited to nobody.': 'Mit der Karte vom letzten Mal: „{title}“, ohne Namen.',
  'Change the card': 'Die Karte ändern',
  'It takes the place of your proposal that has not ended yet.': 'Er tritt an die Stelle deines Vorschlags, der noch nicht zu Ende ist.',
  'Offer version {version} and propose it': 'Version {version} anbieten und vorschlagen',
  'Offer version {version}': 'Version {version} anbieten',
  'In the gallery for everyone': 'In der Galerie für alle',
  'Public, under an open licence. Possible once it is in this server’s gallery.': 'Öffentlich, unter einer offenen Lizenz. Möglich, sobald sie in der Galerie dieses Servers ist.',
  'The copy in this server’s gallery goes, with the card below. This server’s administrator looks at it first.':
    'Die Kopie in der Galerie dieses Servers geht mit der Karte unten. Der Admin dieses Servers sieht sie sich zuerst an.',
  'Title in German (optional)': 'Titel auf Deutsch (freiwillig)',
  'Description in German (optional)': 'Beschreibung auf Deutsch (freiwillig)',
  'The title and description are in English: everyone who looks at the gallery reads this card. They start as your tile’s own, which may be in another language.':
    'Titel und Beschreibung sind auf Englisch: Alle, die sich die Galerie ansehen, lesen diese Karte. Sie beginnen mit denen deiner Kachel, die in einer anderen Sprache sein können.',
  'What the project {name} is for, in German (optional)': 'Wofür das Projekt {name} ist, auf Deutsch (freiwillig)',
  'Consent text, version {version}. It is kept with the proposal.': 'Text des Einverständnisses, Version {version}. Er wird mit dem Vorschlag gespeichert.',
  'Propose it for everyone': 'Für alle vorschlagen',
  'Change the gallery copy offers/{name}/ so that it can be offered: its check lists what is wrong with it.':
    'Ändere die Galerie-Kopie offers/{name}/ so, dass sie angeboten werden kann: Ihre Prüfung zeigt, was daran nicht stimmt.',
  // A copy for others is ready (NoticesPanel).
  'Your copy of “{title}” is ready': 'Deine Kopie von „{title}“ ist fertig',
  'With made-up data in place of yours. Look at it, then say who may take it.': 'Mit ausgedachten Daten statt deiner. Sieh sie dir an und sag dann, wer sie nehmen darf.',

  // --- Chat: the button, the panel and its tabs ----------------------------------------------------
  Chat: 'Chat',
  'Chat: {state}': 'Chat: {state}',
  'Answer ready': 'Antwort da',
  'Did not work': 'Hat nicht geklappt',
  'A routine wrote to you': 'Eine Routine hat dir geschrieben',
  'New conversation with the assistant: it starts fresh; earlier messages stay here':
    'Neue Unterhaltung mit dem Assistenten: Sie beginnt von vorn, frühere Nachrichten bleiben hier',
  'New conversation with the builder: it starts fresh; earlier messages stay here':
    'Neue Unterhaltung mit dem Builder: Sie beginnt von vorn, frühere Nachrichten bleiben hier',
  'Agents: connect, sign out, or choose who answers': 'Agenten: verbinden, abmelden oder wählen, wer antwortet',
  'New conversation': 'Neue Unterhaltung',
  'Close the chat': 'Chat schließen',
  'Back to the board': 'Zurück zum Board',
  'Back to the board: {title}': 'Zurück zum Board: {title}',
  Conversations: 'Unterhaltungen',
  Working: 'Arbeitet',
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
  'Such as “what is on my list today?” or “put the weather into Today until tonight”. The assistant reads and updates your data and what is in Today; it never changes your tiles, and suggests to the builder when something should.':
    'Zum Beispiel „Was steht heute auf meiner Liste?“ oder „Zeig das Wetter bis heute Abend unter Heute“. Der Assistent liest und ändert deine Daten und was unter „Heute“ steht. Deine Kacheln ändert er nie, und er schlägt dem Builder etwas vor, wenn sich dort etwas ändern sollte.',
  'Ask the builder for something': 'Bitte den Builder um etwas',
  'An admin of this server has switched the builder off for your account. The assistant reads and changes your data and Today, and the gallery has tiles to take.':
    'Ein Admin dieses Servers hat den Builder für dein Konto ausgeschaltet. Der Assistent liest und ändert deine Daten und Heute, und in der Galerie gibt es Kacheln zum Übernehmen.',
  "Such as “add a tile with tomorrow's weather” or “move the todo list to the top”. It works in your workspace, and the board changes as it saves.":
    'Zum Beispiel „Füg eine Kachel mit dem Wetter von morgen hinzu“ oder „Schieb die To-do-Liste nach oben“. Er arbeitet in deinem Arbeitsbereich, und das Board ändert sich, sobald er speichert.',
  // The same, for a board without a workspace.
  'It answers about your data and your day, and can update your data and what is in Today, but never changes your tiles. It works in your workspace, with your own AI.':
    'Er antwortet zu deinen Daten und deinem Tag und kann deine Daten und was unter „Heute“ steht ändern, aber nie deine Kacheln. Er arbeitet in deinem Arbeitsbereich, mit deiner eigenen KI.',
  'What the builder does': 'Was der Builder tut',
  'It builds and changes your tiles and how your board looks. It works in your workspace, with your own AI.':
    'Er baut und ändert deine Kacheln und wie dein Board aussieht. Er arbeitet in deinem Arbeitsbereich, mit deiner eigenen KI.',

  // --- Chat: messages and runs ---------------------------------------------------------------------
  'What the agent is doing': 'Was der Agent gerade tut',
  'The routine “{title}” is starting…': 'Die Routine „{title}“ startet …',
  '{agent} is starting…': '{agent} startet …',
  'A routine ran this by itself': 'Eine Routine hat das von selbst ausgeführt',
  'Suggestions: put one into your message': 'Vorschläge: Übernimm einen in deine Nachricht',
  'Attached files': 'Angehängte Dateien',
  'Suggestion for the builder': 'Vorschlag für den Builder',
  'Sent to the builder': 'An den Builder geschickt',
  'Ask the builder': 'Den Builder fragen',
  'Waiting for the agent': 'Wartet auf den Agenten',
  'Internet settings': 'Interneteinstellungen',
  'Another agent…': 'Anderer Agent …',

  // --- Chat: the state above the input -------------------------------------------------------------
  "The chat works with your own AI, and you haven't connected one yet.": 'Der Chat arbeitet mit deiner eigenen KI, und du hast noch keine verbunden.',
  'Your workspace is offline. Messages can be sent once it is running again.':
    'Dein Arbeitsbereich ist offline. Nachrichten lassen sich senden, sobald er wieder läuft.',
  '{agent} is being checked. Messages you send now wait until the check is done, usually a minute or two.':
    '{agent} wird geprüft. Nachrichten, die du jetzt sendest, warten, bis die Prüfung fertig ist, meist ein bis zwei Minuten.',
  '{agent} is paused until you resume it. The chat and routines wait; refresh scripts keep running.':
    '{agent} ist pausiert, bis du ihn fortsetzt. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  '{agent} is paused until {until}. The chat and routines wait; refresh scripts keep running.':
    '{agent} ist pausiert bis {until}. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  'The time you chose for {agent} was up {when}, so your workspace signs it out. Sign in again to go on.':
    'Die Zeit, die du für {agent} gewählt hast, ist {when} abgelaufen, deshalb meldet dein Arbeitsbereich ihn ab. Melde dich neu an, um weiterzumachen.',
  '{agent} was signed out {when}, when the time you chose was up.': '{agent} wurde {when} abgemeldet, als die von dir gewählte Zeit abgelaufen war.',
  'Your sign-in to {agent} has expired.': 'Deine Anmeldung bei {agent} ist abgelaufen.',
  'your agent': 'dein Agent',

  // --- Chat: the input and its files ---------------------------------------------------------------
  'Drop to attach to your message': 'Hier ablegen, um es an deine Nachricht anzuhängen',
  'Files attached to the message': 'An die Nachricht angehängte Dateien',
  '{percent}% of {size}': '{percent} % von {size}',
  'Remove {name}': '{name} entfernen',
  'Sending {name}': '{name} wird gesendet',
  'Attach files': 'Dateien anhängen',
  'Attach files: choose them, drop them on the chat, or paste a picture': 'Dateien anhängen: auswählen, auf den Chat ziehen oder ein Bild einfügen',
  'Files to attach': 'Dateien zum Anhängen',
  'Message to the assistant': 'Nachricht an den Assistenten',
  'Message to the builder': 'Nachricht an den Builder',
  'Getting {agent} ready…': '{agent} wird vorbereitet …',
  'Ask the assistant': 'Frag den Assistenten',
  'Ask the builder#input': 'Frag den Builder',
  Send: 'Senden',
  'Waiting for the files to arrive': 'Warte, bis die Dateien angekommen sind',
  'Remove the files that could not be attached first': 'Entferne zuerst die Dateien, die sich nicht anhängen ließen',
  '{n} waiting|{n} waiting': '{n} wartet|{n} warten',
  'At most {max} files per message: one was not attached.|At most {max} files per message: {n} were not attached.':
    'Höchstens {max} Dateien pro Nachricht: Eine wurde nicht angehängt.|Höchstens {max} Dateien pro Nachricht: {n} wurden nicht angehängt.',

  // --- Chat: commands ------------------------------------------------------------------------------
  'Chat commands': 'Chat-Befehle',
  'Sets the model of this conversation, or shows it': 'Setzt das Modell dieser Unterhaltung oder zeigt es an',
  'Sets the thinking level of this conversation, or shows it': 'Setzt die Denkstufe dieser Unterhaltung oder zeigt sie an',
  'Sets how much internet the assistant has, or shows it': 'Legt fest, wie viel Internet der Assistent hat, oder zeigt es an',
  'The next message starts a new conversation': 'Die nächste Nachricht beginnt eine neue Unterhaltung',
  'Stops the run that is going here': 'Stoppt den Lauf, der hier gerade läuft',
  'Lists these commands': 'Zeigt diese Befehle',
  'Not a board command: it goes to the agent as it is.': 'Kein Board-Befehl: Er geht so, wie er ist, an den Agenten.',

  // --- Chat: why a message did not go --------------------------------------------------------------
  'The server is restarting. Your message was not sent yet; it goes as soon as the server is back.':
    'Der Server startet neu. Deine Nachricht ist noch nicht gesendet, sie geht los, sobald der Server wieder da ist.',
  'The server is back. Your message goes as soon as your workspace has reconnected.':
    'Der Server ist wieder da. Deine Nachricht geht los, sobald sich dein Arbeitsbereich wieder verbunden hat.',
  'Five messages are already waiting. Send this one when the agent has caught up.':
    'Es warten schon fünf Nachrichten. Schick diese ab, wenn der Agent aufgeholt hat.',
  'Your workspace is offline. Start it, then send the message again.':
    'Dein Arbeitsbereich ist offline. Starte ihn und schick die Nachricht dann nochmal.',
  'Your workspace could not be woken, so your message was not sent. Try again in a moment.':
    'Dein Arbeitsbereich konnte nicht geweckt werden, deshalb wurde deine Nachricht nicht gesendet. Versuch es gleich nochmal.',
  'Waiting for your workspace… Your message goes as soon as it is awake.': 'Warte auf deinen Arbeitsbereich … Deine Nachricht geht los, sobald er wach ist.',
  'Sign in to {agent} again first.': 'Melde dich zuerst wieder bei {agent} an.',
  'A message may have at most {max} characters.': 'Eine Nachricht darf höchstens {max} Zeichen haben.',

  // --- Chat: files (attachments.ts) ----------------------------------------------------------------
  'Files can be attached once your workspace runs with separate users. Your administrator can update it.':
    'Dateien lassen sich anhängen, sobald dein Arbeitsbereich mit getrennten Benutzern läuft. Dein Admin kann ihn aktualisieren.',
  'Your workspace has no file space yet, so files cannot be attached. Its runner needs an update.':
    'Dein Arbeitsbereich hat noch keinen Dateispeicher, deshalb lassen sich keine Dateien anhängen. Sein Runner braucht ein Update.',
  'Your workspace is over its allowance for files and the database. Make room before you attach files.':
    'Dein Arbeitsbereich hat sein Kontingent für Dateien und Datenbank überschritten. Schaff Platz, bevor du Dateien anhängst.',
  'Your workspace is offline. Files can be attached once it is running again.':
    'Dein Arbeitsbereich ist offline. Dateien lassen sich anhängen, sobald er wieder läuft.',
  'Larger than {size}, so it cannot be attached.': 'Größer als {size}, deshalb lässt sie sich nicht anhängen.',
  'Too many files wait for your workspace already. Send what is attached first.':
    'Es warten schon zu viele Dateien auf deinen Arbeitsbereich. Schick zuerst ab, was angehängt ist.',
  'It did not arrive whole. Remove it and attach it again.': 'Sie ist nicht vollständig angekommen. Entferne sie und häng sie nochmal an.',
  "It could not be sent: can't reach the hub. Remove it and attach it again.":
    'Sie konnte nicht gesendet werden: Der Server ist nicht erreichbar. Entferne sie und häng sie nochmal an.',
  'The hub answered {status}': 'Der Server antwortete mit {status}',

  // --- Chat: formatted answers (Markdown) ----------------------------------------------------------
  'Copy code': 'Code kopieren',
  'Image: {alt}': 'Bild: {alt}',
  Image: 'Bild',
  done: 'erledigt',
  'not done': 'nicht erledigt',

  // --- Agents: how long an agent is available (availability.ts) ------------------------------------
  '{n} hour|{n} hours': '{n} Stunde|{n} Stunden',
  Always: 'Immer',
  'Until I resume': 'Bis ich fortsetze',
  'less than a minute': 'weniger als eine Minute',
  '{minutes} min': '{minutes} Min.',
  '{hours} h': '{hours} Std.',
  '{hours} h {minutes} min': '{hours} Std. {minutes} Min.',
  'at {time}': 'um {time}',
  'tomorrow at {time}': 'morgen um {time}',
  'yesterday at {time}': 'gestern um {time}',
  'on {day} at {time}': 'am {day} um {time}',
  '{day} at {time}': '{day} um {time}',

  // --- Agents: the panel ---------------------------------------------------------------------------
  "The AIs you connect with your own account. You sign in on the vendor's own site: this board never sees your password or your login.":
    'Die KIs, die du mit deinem eigenen Konto verbindest. Du meldest dich auf der Website des Anbieters an: Dieses Board sieht weder dein Passwort noch deine Anmeldung.',
  'Your workspace is offline. Signing in and out needs it running.': 'Dein Arbeitsbereich ist offline. Zum An- und Abmelden muss er laufen.',
  "You haven't connected an AI yet.": 'Du hast noch keine KI verbunden.',
  'Your workspace is waking. What you start here waits for it a moment.': 'Dein Arbeitsbereich wird geweckt. Was du hier startest, wartet einen Moment auf ihn.',
  'Your workspace does not run with separate users yet, so it cannot be checked whether each agent is kept from its own login. Your administrator can update it.':
    'Dein Arbeitsbereich läuft noch nicht mit getrennten Benutzern, deshalb lässt sich nicht prüfen, ob jeder Agent von seiner eigenen Anmeldung getrennt ist. Dein Admin kann ihn aktualisieren.',
  'Your workspace runs on your own computer and has not said that it keeps each agent apart from its own login, which it does only in the container of compose.workspace.yaml. Start it that way.':
    'Dein Arbeitsbereich läuft auf deinem eigenen Computer und hat nicht gemeldet, dass er jeden Agenten von seiner eigenen Anmeldung trennt; das tut er nur im Container von compose.workspace.yaml. Starte ihn so.',
  "Your workspace runs on your own computer: your agents, their sign-ins and your tiles' scripts are there, not on this server.":
    'Dein Arbeitsbereich läuft auf deinem eigenen Computer: Deine Agenten, ihre Anmeldungen und die Skripte deiner Kacheln sind dort, nicht auf diesem Server.',
  'Your workspace has not reported its agents yet. They show up here once it has started.':
    'Dein Arbeitsbereich hat seine Agenten noch nicht gemeldet. Sie erscheinen hier, sobald er gestartet ist.',
  'Agents in your workspace': 'Agenten in deinem Arbeitsbereich',
  'Ends {time}': 'Endet am {time}',
  'Signing in…': 'Wird angemeldet …',
  'The sign-out did not work.': 'Die Abmeldung hat nicht geklappt.',
  'This agent answers the chat': 'Dieser Agent antwortet im Chat',
  Connect: 'Verbinden',
  'Sign out now': 'Jetzt abmelden',
  'Not installed in your workspace: {agents}.': 'Nicht in deinem Arbeitsbereich installiert: {agents}.',
  "Prefer a terminal? On your computer, in the agent's home and never in /workspace: docker compose -f compose.workspace.yaml exec --user <the agent's user> --workdir /home/<the agent's user> workspace <its command>.":
    'Lieber ein Terminal? Auf deinem Computer, im Home des Agenten und nie in /workspace: docker compose -f compose.workspace.yaml exec --user <Benutzer des Agenten> --workdir /home/<Benutzer des Agenten> workspace <sein Befehl>.',
  "Prefer a terminal? Your administrator can open one in your workspace with scripts/ws, also as the agent's user.":
    'Lieber ein Terminal? Dein Admin kann mit scripts/ws eins in deinem Arbeitsbereich öffnen, auch als Benutzer des Agenten.',
  'Model and thinking level': 'Modell und Denkstufe',
  'Sign in to this agent first.': 'Melde diesen Agenten zuerst an.',

  // --- Agents: the state of an agent ---------------------------------------------------------------
  'tomorrow, on {date}': 'morgen, am {date}',
  'in {n} day, on {date}|in {n} days, on {date}': 'in {n} Tag, am {date}|in {n} Tagen, am {date}',
  'Signed out {when}: the time you chose was up': 'Abgemeldet {when}: Die gewählte Zeit war abgelaufen',
  Paused: 'Pausiert',
  'The time you chose is up': 'Die gewählte Zeit ist abgelaufen',
  'Not signed in': 'Nicht angemeldet',
  'Sign-in state unknown': 'Anmeldestatus unbekannt',
  'Signed in with a subscription, ends {when}': 'Mit einem Abo angemeldet, endet {when}',
  'Signed in with an API key, ends {when}': 'Mit einem API-Schlüssel angemeldet, endet {when}',
  'Signed in, ends {when}': 'Angemeldet, endet {when}',
  'Signed in with a subscription': 'Mit einem Abo angemeldet',
  'Signed in with an API key': 'Mit einem API-Schlüssel angemeldet',
  'Signed in': 'Angemeldet',
  'Stays signed in until you sign it out.': 'Bleibt angemeldet, bis du ihn abmeldest.',
  '{left} left: your workspace signs {agent} out {when}.': 'Noch {left}: Dein Arbeitsbereich meldet {agent} {when} ab.',
  'Paused until you resume it. The chat and routines wait; refresh scripts keep running.':
    'Pausiert, bis du ihn fortsetzt. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  'Paused until {until}. The chat and routines wait; refresh scripts keep running.':
    'Pausiert bis {until}. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  'Your workspace signs {agent} out as soon as it can. Nothing that needs {agent} runs until you sign in again.':
    'Dein Arbeitsbereich meldet {agent} ab, sobald er kann. Nichts, was {agent} braucht, läuft, bis du dich neu anmeldest.',
  'Connect to use it again.': 'Verbinde ihn, um ihn wieder zu nutzen.',
  "Signing out removes {agent}'s login from your workspace. It does not end your session at {vendor}: sign out there too if you want that.":
    'Die Abmeldung entfernt die Anmeldung von {agent} aus deinem Arbeitsbereich. Deine Sitzung bei {vendor} endet dadurch nicht: Melde dich dort auch ab, wenn du das willst.',
  "Signing out removes GitHub Copilot CLI's login from your workspace. It does not revoke it at GitHub: that is done on GitHub under Settings, Applications, Authorized OAuth Apps, “GitHub Copilot CLI”.":
    'Die Abmeldung entfernt die Anmeldung von GitHub Copilot CLI aus deinem Arbeitsbereich. Bei GitHub wird sie dadurch nicht widerrufen: Das geht auf GitHub unter Settings, Applications, Authorized OAuth Apps, „GitHub Copilot CLI“.',

  // --- Agents: how long it stays signed in, and a pause --------------------------------------------
  Resume: 'Fortsetzen',
  'Pause {agent}': '{agent} pausieren',
  'Pause for': 'Pausieren für',
  'How long {agent} stays signed in': 'Wie lange {agent} angemeldet bleibt',
  'Counts {duration} again from now': 'Zählt {duration} ab jetzt neu',
  Extend: 'Verlängern',
  Pause: 'Pausieren',

  // --- Agents: signing in --------------------------------------------------------------------------
  'Sign in to {agent}': 'Bei {agent} anmelden',
  "You sign in on {vendor}'s own site, in a new tab. This board never sees your password, and {agent} keeps its login in your workspace.":
    'Du meldest dich auf der Website von {vendor} an, in einem neuen Tab. Dieses Board sieht dein Passwort nie, und {agent} behält seine Anmeldung in deinem Arbeitsbereich.',
  'Your login is stored in your workspace. A time limit removes it when the time is up.':
    'Deine Anmeldung ist in deinem Arbeitsbereich gespeichert. Mit einem Zeitlimit wird sie entfernt, wenn die Zeit um ist.',
  'Signed in to {agent}': 'Bei {agent} angemeldet',
  'The sign-in did not finish': 'Die Anmeldung wurde nicht abgeschlossen',
  'The sign-in stops by itself after 10 minutes.': 'Die Anmeldung endet nach 10 Minuten von selbst.',
  "Starting {agent}'s sign-in in your workspace…": 'Die Anmeldung bei {agent} startet in deinem Arbeitsbereich …',
  'Open the sign-in page': 'Öffne die Anmeldeseite',
  'Open {host}': '{host} öffnen',
  'Enter this code there': 'Gib dort diesen Code ein',
  'Code to enter': 'Code zum Eingeben',
  'Nothing comes back through this page: {agent} notices by itself when you are done there.':
    'Über diese Seite kommt nichts zurück: {agent} merkt von selbst, wann du dort fertig bist.',
  'Paste the code shown after you sign in': 'Füge den Code ein, der nach der Anmeldung erscheint',
  'Code from {source}': 'Code von {source}',
  'Paste the code here': 'Code hier einfügen',
  Checking: 'Wird geprüft',
  'The code is encrypted here in your browser so that only your workspace can read it; the hub passes it on unread, and nothing stores it.':
    'Der Code wird hier in deinem Browser verschlüsselt, sodass nur dein Arbeitsbereich ihn lesen kann. Der Server gibt ihn ungelesen weiter, und nichts speichert ihn.',
  'Waiting for you to finish on {host}…': 'Warte, bis du auf {host} fertig bist …',
  'Waiting for {agent}…': 'Warte auf {agent} …',
  "Open GitHub's device page": 'Öffne die Geräteseite von GitHub',
  'Enter this code there, then come back': 'Gib dort diesen Code ein und komm dann zurück',
  'Enter it on GitHub and confirm there. Nothing comes back through this page: GitHub Copilot CLI notices by itself when you are done, and this dialog says so.':
    'Gib ihn auf GitHub ein und bestätige dort. Über diese Seite kommt nichts zurück: GitHub Copilot CLI merkt von selbst, wann du fertig bist, und dieser Dialog zeigt es an.',
  "The sign-in page is on cursor.com and may say Cursor, as Grok Build's sign-in goes through it; choose your Grok account there.":
    'Die Anmeldeseite liegt auf cursor.com und kann Cursor nennen, weil die Anmeldung von Grok Build darüber läuft. Wähle dort dein Grok-Konto.',
  "You sign in with your Google account on Google's own site, in a new tab. Antigravity's own page then shows a code, which you paste here. This board never sees your password, and Antigravity keeps its login in your workspace.":
    'Du meldest dich mit deinem Google-Konto auf der Website von Google an, in einem neuen Tab. Danach zeigt die Seite von Antigravity einen Code, den du hier einfügst. Dieses Board sieht dein Passwort nie, und Antigravity behält seine Anmeldung in deinem Arbeitsbereich.',
  "Open Google's sign-in page": 'Öffne die Anmeldeseite von Google',
  "The link goes to Google. Sign in there with the Google account you use for Antigravity; afterwards Google sends you on to Antigravity's own page, antigravity.google, which shows a code.":
    'Der Link führt zu Google. Melde dich dort mit dem Google-Konto an, das du für Antigravity nutzt. Danach schickt Google dich weiter zur Seite von Antigravity, antigravity.google, die einen Code zeigt.',
  "Paste the code Antigravity's page shows": 'Füge den Code ein, den die Seite von Antigravity zeigt',
  'Each link takes one code. If the code is not accepted, start again for a new link.':
    'Jeder Link nimmt nur einen Code. Wird der Code nicht angenommen, fang nochmal an, um einen neuen Link zu bekommen.',
  'Each link takes one code: start again for a new link and a new code.':
    'Jeder Link nimmt nur einen Code: Fang nochmal an, für einen neuen Link und einen neuen Code.',
  'The workspace sent a key this page cannot use.': 'Der Arbeitsbereich hat einen Schlüssel geschickt, den diese Seite nicht verwenden kann.',
  'This browser cannot encrypt here: the page must be opened over https.':
    'Dieser Browser kann hier nicht verschlüsseln: Die Seite muss über https geöffnet sein.',
  'This browser could not export the encryption key.': 'Dieser Browser konnte den Schlüssel zum Verschlüsseln nicht exportieren.',

  // --- Agents: the notice before a sign-in ends ----------------------------------------------------
  'Sign in again': 'Neu anmelden',

  // --- Connect: a widget's connect script ----------------------------------------------------------
  'Your tile “{title}” brings a script that connects it to a service. It runs in your workspace, and what it stores stays there.':
    'Deine Kachel „{title}“ bringt ein Skript mit, das sie mit einem Dienst verbindet. Es läuft in deinem Arbeitsbereich, und was es speichert, bleibt dort.',
  'Cancel connection': 'Verbindung abbrechen',
  'Starting the connect script of “{title}” in your workspace…': 'Das Verbindungsskript von „{title}“ startet in deinem Arbeitsbereich …',
  'Open the page of the service': 'Öffne die Seite des Dienstes',
  'This link comes from your own tile “{title}”, not from the board. Open it only if {host} is the service you want to connect.':
    'Dieser Link kommt von deiner eigenen Kachel „{title}“, nicht vom Board. Öffne ihn nur, wenn {host} der Dienst ist, den du verbinden willst.',
  'The script says:': 'Das Skript sagt:',
  'The script showed a link that is not an https address, so it is not shown.':
    'Das Skript hat einen Link geliefert, der keine https-Adresse ist. Deshalb wird er nicht angezeigt.',
  'Paste what the service showed': 'Füge ein, was der Dienst angezeigt hat',
  'What the service showed': 'Was der Dienst angezeigt hat',
  'Paste it here': 'Hier einfügen',
  'This page cannot encrypt here: open the board over https to paste it.':
    'Diese Seite kann hier nicht verschlüsseln: Öffne das Board über https, um es einzufügen.',
  'What you paste is encrypted here in your browser so that only your workspace can read it; the hub passes it on unread, and the script gets it once.':
    'Was du einfügst, wird hier in deinem Browser verschlüsselt, sodass nur dein Arbeitsbereich es lesen kann. Der Server gibt es ungelesen weiter, und das Skript bekommt es einmal.',
  'Waiting for the script…': 'Warte auf das Skript …',
  '“{title}” is connected': '„{title}“ ist verbunden',
  'The connection did not finish': 'Die Verbindung wurde nicht abgeschlossen',
  'What the script stored is listed in {place}.': 'Was das Skript gespeichert hat, findest du unter {place}.',
  'The connection stops by itself after 10 minutes.': 'Die Verbindung endet nach 10 Minuten von selbst.',

  // --- Settings: the window, its list and its search (SettingsWindow.tsx, settings-entries.ts) -----
  // Wo etwas ist, in einem Satz: „Einstellungen, Schlüssel und Passwörter“. Der Name des Eintrags genau wie in der Liste.
  'Settings, {entry}': 'Einstellungen, {entry}',
  'Search the settings': 'Einstellungen durchsuchen',
  Search: 'Suchen',
  'No setting matches “{text}”.': 'Keine Einstellung passt zu „{text}“.',
  'Back to the settings': 'Zurück zu den Einstellungen',
  'Leaves the settings': 'Verlässt die Einstellungen',
  // Weitere Wörter, unter denen die Suche einen Eintrag findet.
  'theme design style appearance dark light mode night colour color background wallpaper picture photo image font text letters bigger size corners spacing slow animations#search': 'Thema Design Stil Darstellung dunkel hell Modus Dunkelmodus Nacht Farbe Hintergrund Hintergrundbild Bild Foto Schrift Schriftgröße Buchstaben Textgröße größer Ecken Abstand langsam Animationen',
  'AI agent login sign in connect disconnect account subscription plan usage limit Claude Anthropic ChatGPT OpenAI Codex Gemini Google Antigravity GitHub Copilot Grok OpenCode pause sleep workspace#search': 'KI Agent Login anmelden Anmeldung verbinden trennen Konto Abo Tarif Nutzung Limit Claude Anthropic ChatGPT OpenAI Codex Gemini Google Antigravity GitHub Copilot Grok OpenCode Pause schlafen Arbeitsbereich',
  'AI model thinking level effort speed faster smarter cost price usage tokens web sites online#search': 'KI Modell Denken Denkstufe Geschwindigkeit schneller klüger Kosten Preis Verbrauch Tokens Web Websites online',
  'schedule daily every day repeat automatic prompt reminder remind alarm#search': 'Zeitplan täglich jeden Tag regelmäßig wiederholen automatisch Auftrag Erinnerung erinnern Wecker',
  'rule rules check watch warn conflict missing clash plan plans#search': 'Regel Regeln prüfen aufpassen warnen Konflikt fehlt Überschneidung Plan Pläne',
  'Telegram mail email messages push alerts reminder remind phone device#search': 'Telegram E-Mail Nachrichten Mitteilungen Meldung Push Hinweis Alarm Erinnerung erinnern Handy Gerät',
  'playbook instructions rules follow switch off#search': 'Playbook Anweisungen Regeln befolgen ausschalten abschalten',
  'token key password API credentials#search': 'Token Secret Secrets Geheimnis Passwort Kennwort API Zugangsdaten',
  'tables SQL storage space queries#search': 'Tabellen SQL Speicher Speicherplatz Abfragen',
  'repository packages PyPI Python settings Einstellungen#search': 'Repository Pakete PyPI Python settings Einstellungen',
  'repository sites push deploy#search': 'Repository Sites veröffentlichen',
  'container computer server cloud hosted pairing#search': 'Container Computer Server Cloud gehostet koppeln',
  'profile public website open#search': 'Profil öffentlich Website öffnen',
  'profile public website address link share search engines Explore#search': 'Profil öffentlich Website Adresse Link teilen Suchmaschinen Entdecken',
  'project switch managers#search': 'Projekt wechseln verwalten',
  'people groups audience share family friends contacts#search': 'Personen Gruppen Publikum teilen Freigabe Familie Freunde Kontakte',
  'privacy shown name question ask stop#search': 'Privatsphäre Name zeigen Fragen fragen keine',
  'admin users people members delete mail address handle workspace terms#search': 'Admin Benutzer Personen Mitglieder löschen E-Mail Adresse Benutzername Arbeitsbereich Nutzungsbedingungen',
  'admin invite invitation link registration sign up places#search': 'Admin einladen Einladung Link Registrierung anmelden Plätze',
  'admin GitHub gallery pull request#search': 'Admin GitHub Galerie Pull-Request',
  'mail email password change forgotten code login#search': 'E-Mail Passwort Kennwort ändern vergessen Code Login',
  'clock time summer time place region#search': 'Uhr Uhrzeit Sommerzeit Ort Region',
  'password sign in login device fingerprint face security#search': 'Passwort Kennwort anmelden Login Gerät Fingerabdruck Gesicht Sicherheit',
  'password sign in service account login security#search': 'Passwort Kennwort anmelden Dienst Konto Login Sicherheit',
  'export zip backup data copy leave delete close account privacy#search': 'Export ZIP Backup Sicherung Daten Kopie verlassen löschen Konto schließen kündigen Datenschutz',

  // --- Settings: the dialog and its tabs -----------------------------------------------------------
  'How your board looks. Changes show at once and are saved to your board.':
    'So sieht dein Board aus. Änderungen siehst du sofort, und sie werden direkt auf deinem Board gespeichert.',
  'Board history': 'Verlauf des Boards',
  'Back to the version of {time}': 'Zurück zur Version vom {time}',
  '“{title}” back to the version of {time}': '„{title}“ zurück zur Version vom {time}',
  'you#restored it': 'du',
  'undo restore back version backup older earlier recover deleted removed tile changes#search':
    'rückgängig wiederherstellen zurück Version Backup Sicherung älter früher gelöscht entfernt Kachel Änderungen',
  'The language of this page. Your agent is asked to answer in it too.': 'Die Sprache dieser Seite. Dein Agent wird gebeten, auch in ihr zu antworten.',
  'Sprache Deutsch German English Englisch translate translation#search': 'language Deutsch German English Englisch übersetzen Übersetzung',
  'Signs you out in this browser. Your board and your routines go on, and your other devices stay signed in.':
    'Meldet dich in diesem Browser ab. Dein Board und deine Routinen laufen weiter, und deine anderen Geräte bleiben angemeldet.',
  'log out logout log off sign off leave switch account#search': 'ausloggen Logout abmelden verlassen Konto wechseln',
  Workspace: 'Arbeitsbereich',
  'The private place where your AI builds your tiles and where their small scripts and your routines run: on this server, or on your own computer.':
    'Der private Ort, an dem deine KI deine Kacheln baut und an dem ihre kleinen Skripte und deine Routinen laufen: auf diesem Server oder auf deinem eigenen Computer.',
  Agent: 'Agent',
  'Which model answers and how hard it thinks, for each kind of run, and how much internet the assistant and routines have.':
    'Welches Modell antwortet und wie gründlich es nachdenkt, für jede Art von Lauf, und wie viel Internet der Assistent und die Routinen haben.',
  'Keys and tokens that your tiles’ scripts need. They are kept in your workspace only, and a script gets only the ones its tile names.':
    'Schlüssel und Tokens, die die Skripte deiner Kacheln brauchen. Sie liegen nur in deinem Arbeitsbereich, und ein Skript bekommt nur die, die seine Kachel nennt.',
  'What your workspace keeps over time, for tiles to ask questions of. Scripts and agents fill it; tiles only read it, through the queries they declare.':
    'Was dein Arbeitsbereich über die Zeit sammelt, damit Kacheln darin nachfragen können. Skripte und Agenten füllen sie; Kacheln lesen sie nur, über die Abfragen, die sie angeben.',
  'Your board as other people may see it, at an address of its own.': 'Dein Board, wie andere es sehen dürfen, unter einer eigenen Adresse.',
  'Who can make an account here, the places left, and links for people you invite. Each link makes one account with its own workspace.':
    'Wer hier ein Konto anlegen kann, die freien Plätze, und Links für Leute, die du einlädst. Jeder Link ergibt ein Konto mit eigenem Arbeitsbereich.',
  'Every account on this server, with its e-mail address, how it came and its workspace. Only administrators see this list.':
    'Jedes Konto auf diesem Server, mit seiner E-Mail-Adresse, wie es hierherkam, und seinem Arbeitsbereich. Nur Admins sehen diese Liste.',

  // --- Settings: Look ------------------------------------------------------------------------------
  // Ob der Arbeitsbereich schlafen darf, auch in der Agenten-Ansicht
  Sleeping: 'Schlafen',
  'Let your workspace sleep': 'Arbeitsbereich schlafen lassen',
  'Your workspace sleeps while nobody uses it, and wakes when you open your board or something is due, such as a routine. Waking takes a few seconds.':
    'Dein Arbeitsbereich schläft, solange ihn niemand nutzt, und wacht auf, wenn du dein Board öffnest oder etwas ansteht, etwa eine Routine. Das Aufwachen dauert ein paar Sekunden.',
  'Your workspace stays awake all the time. Switched on, it sleeps while nobody uses it, and wakes when you open your board or something is due.':
    'Dein Arbeitsbereich bleibt die ganze Zeit wach. Eingeschaltet schläft er, solange ihn niemand nutzt, und wacht auf, wenn du dein Board öffnest oder etwas ansteht.',
  'Your choice could not be saved. Try again in a moment.': 'Deine Wahl konnte nicht gespeichert werden. Versuch es gleich nochmal.',
  'Your workspace is offline, so the look cannot be changed now: the runner writes it into your board. Start it, then try again.':
    'Dein Arbeitsbereich ist offline, deshalb lässt sich das Aussehen gerade nicht ändern: Der Runner schreibt es in dein Board. Starte ihn und versuch es dann nochmal.',
  'Light or dark': 'Hell oder dunkel',
  Automatic: 'Automatisch',
  Light: 'Hell',
  Dark: 'Dunkel',
  'Neon is made for the dark, so Automatic shows it dark.': 'Neon ist fürs Dunkle gemacht, deshalb zeigt Automatisch es dunkel.',
  Style: 'Stil',
  Atelier: 'Atelier',
  Clean: 'Klar',
  Soft: 'Sanft',
  Neon: 'Neon',
  Paper: 'Papier',
  Calm: 'Ruhig',
  'Your day first, quiet lines': 'Der Tag zuerst, leise Linien',
  'Glazed tiles': 'Glasierte Fliesen',
  'Square tiles, a pattern from your board’s name': 'Quadratische Fliesen, ein Muster aus dem Namen deines Boards',
  // With a place to break, for a card that is narrower than the word.
  'Tear-off calendar': 'Abreiß\u00ADkalender',
  'A calendar block, heavy rules, red for today': 'Ein Kalenderblock, kräftige Linien, Rot für heute',
  'Week {n}': 'KW {n}',
  '{n} day left|{n} days left': 'noch {n} Tag|noch {n} Tage',
  'Last day of the year': 'Letzter Tag des Jahres',
  'New moon': 'Neumond',
  'Waxing crescent': 'Zunehmende Mondsichel',
  'First quarter': 'Erstes Viertel',
  'Waxing moon': 'Zunehmender Mond',
  'Full moon': 'Vollmond',
  'Waning moon': 'Abnehmender Mond',
  'Last quarter': 'Letztes Viertel',
  'Waning crescent': 'Abnehmende Mondsichel',
  'In this look the day stands at the top left. What it covers moves down.': 'In diesem Aussehen steht der Tag oben links. Was er verdeckt, rückt nach unten.',
  'One line each': 'Eine Zeile',
  'Two colours, a list, and what counts today open': 'Zwei Farben, eine Liste, und was heute zählt, steht offen',
  'The arrows move a tile up or down. The list and narrow screens such as a phone have this order; the places other looks show on a wide screen stay as they are.':
    'Die Pfeile schieben eine Kachel hinauf oder hinunter. Diese Reihenfolge gilt für die Liste und für schmale Bildschirme wie ein Handy; die Plätze, die andere Stile auf einem breiten Bildschirm zeigen, bleiben, wie sie sind.',
  Terminal: 'Terminal',
  'Line frames, block figures, Chat as a prompt': 'Rahmen aus Linien, Zahlen aus Blöcken, der Chat als Eingabezeile',
  'Ask, or say what to change': 'Frag, oder sag, was sich ändern soll',
  Contrast: 'Kontrast',
  'Strongest for reading': 'Am besten lesbar',
  '{style}: {text}': '{style}: {text}',
  'Adjust “{look}”': '„{look}“ anpassen',
  'These settings belong to this look. Another look starts with its own.': 'Diese Einstellungen gehören zu diesem Aussehen. Ein anderes beginnt mit seinen eigenen.',
  'These settings belong to this look. Another look starts with its own; only the background stays.': 'Diese Einstellungen gehören zu diesem Aussehen. Ein anderes beginnt mit seinen eigenen; nur der Hintergrund bleibt.',
  Variant: 'Variante',
  'As a headline': 'Als Überschrift',
  'On a card': 'Auf einer Karte',
  'Chat button': 'Chat-Knopf',
  'At the top': 'Oben',
  Floating: 'Schwebend',
  'Undo the adjustments': 'Anpassungen zurücknehmen',
  'Colour of the glaze': 'Farbe der Glasur',
  Pattern: 'Muster',
  'From your board’s name': 'Aus dem Namen deines Boards',
  Arches: 'Bögen',
  Leaves: 'Blätter',
  Diamonds: 'Rauten',
  Chequered: 'Schachbrett',
  'No pattern': 'Kein Muster',
  'It fills the middle of the top bar and the free places between your tiles.': 'Es füllt die Mitte der oberen Leiste und die freien Plätze zwischen deinen Kacheln.',
  'It colours the day, the folders and the pattern.': 'Sie färbt den Tag, die Ordner und das Muster.',
  'Second colour of the print': 'Zweite Farbe des Drucks',
  'It marks what is about today, and the binding of the block.': 'Sie zeigt, was heute ansteht, und färbt die Bindung des Blocks.',
  'On a phone it is at the foot of the screen either way.': 'Auf dem Handy ist er in jedem Fall unten.',
  'First version': 'Erste Fassung',
  'Pink and ink': 'Rosa und Tinte',
  'Mint and forest': 'Minze und Tanne',
  'Butter and plum': 'Butter und Pflaume',
  'Sky and oxblood': 'Himmel und Ochsenblut',
  'Stone and black': 'Stein und Schwarz',
  'Black and white': 'Schwarz und Weiß',
  Green: 'Grün',
  Amber: 'Bernstein',
  Blue: 'Blau',
  'Colour plate': 'Farbplatte',
  Travertine: 'Travertin',
  Alabaster: 'Alabaster',
  Linen: 'Leinen',
  Sage: 'Salbei',
  Slate: 'Schiefer',
  Clay: 'Ton',
  Accent: 'Akzent',
  'Accent colour': 'Akzentfarbe',
  "The style's own: {color}": 'Vom Stil: {color}',
  "The style's own accent": 'Akzent des Stils',
  'Accent {color}': 'Akzent {color}',
  'Any colour': 'Beliebige Farbe',
  'Custom accent colour': 'Eigene Akzentfarbe',
  'Text in the accent uses a {shade}, so that it stays readable.': 'Text in der Akzentfarbe nutzt einen {shade}, damit er lesbar bleibt.',
  'deeper shade': 'dunkleren Ton',
  Font: 'Schrift',
  "Style's own": 'Vom Stil',
  System: 'System',
  Serif: 'Serif',
  Mono: 'Mono',
  Rounded: 'Rund',
  'Text size': 'Textgröße',
  Small: 'Klein',
  Medium: 'Mittel',
  Large: 'Groß',
  'Extra large': 'Sehr groß',
  Spacing: 'Abstände',
  Comfortable: 'Großzügig',
  Compact: 'Kompakt',
  Corners: 'Ecken',
  Background: 'Hintergrund',
  Dim: 'Abdunkeln',
  Blur: 'Weichzeichnen',
  Tiles: 'Kacheln',
  Solid: 'Deckend',
  'With a background, tiles can let it show through.': 'Mit einem Hintergrund können Kacheln ihn durchscheinen lassen.',
  'Below solid, tiles let the background through, blurred, and their text stays readable.':
    'Unter „Deckend“ lassen Kacheln den Hintergrund weichgezeichnet durch, und ihr Text bleibt lesbar.',
  'Back to the defaults': 'Zurück zum Standard',
  'Calm, light, and the Mist gradient. Your picture stays until you remove it.': 'Ruhig, hell und der Verlauf Nebel. Dein Bild bleibt, bis du es entfernst.',
  'Use a PNG, JPEG or WebP picture.': 'Nimm ein Bild im Format PNG, JPEG oder WebP.',
  None: 'Keiner',
  Terracotta: 'Terrakotta',
  Moss: 'Moos',
  Aurora: 'Polarlicht',
  Dusk: 'Dämmerung',
  Meadow: 'Wiese',
  Ember: 'Glut',
  Mist: 'Nebel',
  'Your picture': 'Dein Bild',
  'Upload a picture first': 'Lade zuerst ein Bild hoch',
  'Picture to upload': 'Bild zum Hochladen',
  'Replace picture': 'Bild ersetzen',
  'Upload a picture': 'Bild hochladen',
  'Remove picture': 'Bild entfernen',
  'PNG, JPEG or WebP, up to 5 MB. Only you see it; it never reaches a tile or a shared page.':
    'PNG, JPEG oder WebP, bis 5 MB. Nur du siehst es; es erreicht nie eine Kachel oder eine geteilte Seite.',
  'Board controls': 'Board-Steuerung',

  // --- Settings: Arrange each morning (ArrangeMorning.tsx) ---------------------------------------
  'A routine of yours that sends you a message about the day each morning and puts your tiles in the order of what matters today.':
    'Eine Routine von dir, die dir jeden Morgen eine Nachricht zum Tag schickt und deine Kacheln danach ordnet, was heute zählt.',
  'morning day summary order arrange routine automatic sort#search': 'Morgen Tag Überblick Reihenfolge anordnen Routine automatisch sortieren',
  '{routine} arranges your board, {schedule}.': '{routine} ordnet dein Board an, {schedule}.',
  '{routine} arranges your board, but it is switched off and does not run.': '{routine} ordnet dein Board an, ist aber ausgeschaltet und läuft nicht.',
  'Show it in Routines': 'In Routinen zeigen',
  '{routine} no longer arranges your board. It stays and still sends its message; to remove it, delete it in {place}.':
    '{routine} ordnet dein Board nicht mehr an. Die Routine bleibt und schickt weiter ihre Nachricht; entfernen kannst du sie unter {place}.',
  'A routine runs each morning: it sends you a short message about the day and puts your tiles in the order of what matters today.':
    'Jeden Morgen läuft eine Routine: Sie schickt dir eine kurze Nachricht zum Tag und ordnet deine Kacheln danach, was heute zählt.',
  'Which routine': 'Welche Routine',
  'A new routine “{title}”': 'Eine neue Routine „{title}“',
  'Let {title} arrange too': '{title} auch anordnen lassen',
  'Morning#routine': 'Morgenroutine',
  'Write me a short message about today: what is in my calendar, what stands in Today and what is due. Keep it brief.':
    'Schreib mir eine kurze Nachricht zum heutigen Tag: was in meinem Kalender steht, was in Heute steht und was fällig ist. Fass dich kurz.',
  'Every day, in {zone}.': 'Jeden Tag, Zeitzone {zone}.',
  'The morning message': 'Die Nachricht am Morgen',
  'It comes in the assistant’s conversation, and also:': 'Sie kommt in die Unterhaltung des Assistenten und außerdem:',
  'It comes in the assistant’s conversation. To get it on Telegram or by mail too, pair one in {place}.':
    'Sie kommt in die Unterhaltung des Assistenten. Um sie auch über Telegram oder per Mail zu bekommen, verbinde eins unter {place}.',
  'Switch on': 'Einschalten',

  // --- Settings: Page ------------------------------------------------------------------------------
  'Your handle, {address}, is a path of this board, so your account cannot have a page there. Everything else works as before.':
    'Dein Benutzername, {address}, ist ein Pfad dieses Boards, deshalb kann dein Konto dort keine Seite haben. Alles andere funktioniert wie bisher.',
  'Show my page': 'Meine Seite zeigen',
  'On at {address}. Your handle and your name are public.': 'An unter {address}. Dein Benutzername und dein Name sind öffentlich.',
  'Off. Switching it on makes your handle and your name public.': 'Aus. Wenn du sie einschaltest, werden dein Benutzername und dein Name öffentlich.',
  'Who sees what is decided per tile, in its share dialog: tiles “On my page” for everyone, and more for the people on your lists who are signed in.':
    'Wer was sieht, legst du pro Kachel beim Teilen fest: Kacheln „Auf meiner Seite“ für alle, und mehr für die angemeldeten Leute auf deinen Listen.',
  'A line about you': 'Eine Zeile über dich',
  'Shown under your name': 'Steht unter deinem Namen',
  'Search engines may index it': 'Suchmaschinen dürfen sie aufnehmen',
  'Off: the page asks search engines to stay away.': 'Aus: Die Seite bittet Suchmaschinen, wegzubleiben.',
  'Show my background picture': 'Mein Hintergrundbild zeigen',
  'Otherwise the page shows your look without the picture.': 'Sonst zeigt die Seite dein Aussehen ohne das Bild.',
  'Your look has no picture now; a gradient is always shown.': 'Dein Aussehen hat gerade kein Bild; ein Farbverlauf wird immer gezeigt.',
  'List it on Explore': 'Unter „Entdecken“ auflisten',
  'Explore lists the pages of this server whose owners chose so.': '„Entdecken“ listet die Seiten dieses Servers, deren Besitzer das wollen.',
  'Open your page': 'Deine Seite öffnen',
  'Arrange the page': 'Seite anordnen',

  // --- Settings: Agent -----------------------------------------------------------------------------
  'Changes tiles, layout and look': 'Ändert Kacheln, Anordnung und Aussehen',
  'Answers about your data and day': 'Antwortet zu deinen Daten und deinem Tag',
  'Run by themselves on a schedule': 'Laufen von selbst nach Zeitplan',
  "A larger model and a higher thinking level use more of your plan's allowance. Routines run often and by themselves: they are the place to save.":
    'Ein größeres Modell und gründlicheres Nachdenken verbrauchen mehr vom Kontingent deines Plans. Routinen laufen oft und von selbst: Bei ihnen lässt sich am meisten sparen.',
  For: 'Für',
  '{agent} (answers the chat)': '{agent} (antwortet im Chat)',
  'Models of {agent}': 'Modelle von {agent}',
  'In a chat, {model} and {effort} change the setting of that conversation, and {help} lists the commands.':
    'Im Chat ändern {model} und {effort} die Einstellung dieser Unterhaltung, und {help} listet die Befehle.',
  'A model name has letters, digits, ".", "_", ":", "-", "[" and "]", at most {max}, and "/" only between a provider and its model.':
    'Ein Modellname besteht aus Buchstaben, Ziffern, „.“, „_“, „:“, „-“, „[“ und „]“, höchstens {max} Zeichen, und „/“ nur zwischen einem Anbieter und seinem Modell.',
  'Codex takes a "/" only for its local models: ollama/<model> or lmstudio/<model>.':
    'Codex nimmt „/“ nur für seine lokalen Modelle: ollama/<Modell> oder lmstudio/<Modell>.',
  '{agent} takes a model name without "/".': '{agent} nimmt einen Modellnamen ohne „/“.',
  'OpenCode takes a model as provider/model, such as openrouter/anthropic/claude-sonnet-4.':
    'OpenCode nimmt ein Modell als Anbieter/Modell, etwa openrouter/anthropic/claude-sonnet-4.',
  'default: {model}': 'Standard: {model}',
  "default: {agent}'s own": 'Standard: eigenes von {agent}',
  Model: 'Modell',
  'Model for {kind}': 'Modell für {kind}',
  Thinking: 'Nachdenken',
  'Thinking level for {kind}': 'Denkstufe für {kind}',
  'Default: {effort}': 'Standard: {effort}',
  Default: 'Standard',
  'Saved.': 'Gespeichert.',
  'Uses the defaults: {model}.': 'Nutzt den Standard: {model}.',
  "Uses the defaults: {model}, {agent}'s own thinking level.": 'Nutzt den Standard: {model}, die eigene Denkstufe von {agent}.',
  "Uses the defaults: {agent}'s own model.": 'Nutzt den Standard: das eigene Modell von {agent}.',
  "Uses the defaults: {agent}'s own model, {agent}'s own thinking level.":
    'Nutzt den Standard: das eigene Modell und die eigene Denkstufe von {agent}.',

  // --- Settings: Agent, internet ---------------------------------------------
  'How much of the web the assistant and routines may use. The commands of an assistant or routine run have no network at any level. In the assistant’s chat, {web} changes its level.':
    'Wie viel vom Web der Assistent und die Routinen nutzen dürfen. Die Befehle eines Assistenten- oder Routinen-Laufs haben auf keiner Stufe Netzwerk. Im Chat des Assistenten ändert {web} seine Stufe.',
  'How much of the web the assistant and routines may use. The builder always has the internet, and the commands of an assistant or routine run have no network at any level. In the assistant’s chat, {web} changes its level.':
    'Wie viel vom Web der Assistent und die Routinen nutzen dürfen. Der Builder hat immer Internet, und die Befehle eines Assistenten- oder Routinen-Laufs haben auf keiner Stufe Netzwerk. Im Chat des Assistenten ändert {web} seine Stufe.',
  'GitHub Copilot CLI searches with GitHub’s own search, which GitHub offers it only while it is signed in with a GitHub account.':
    'GitHub Copilot CLI sucht mit der eigenen Suche von GitHub, die GitHub nur anbietet, solange es mit einem GitHub-Konto angemeldet ist.',
  'Internet for {kind}': 'Internet für {kind}',
  default: 'Standard',
  'No web tools: a run that was steered could send nothing out.':
    'Keine Web-Werkzeuge: Selbst ein manipulierter Lauf könnte nichts nach außen schicken.',
  'Web search: a run that was steered could put words into a search query, which goes to the search its vendor uses, not to an address of its choosing.':
    'Websuche: Ein manipulierter Lauf könnte Wörter in eine Suchanfrage schreiben. Die geht an die Suche, die sein Anbieter nutzt, nicht an eine Adresse seiner Wahl.',
  'Web search, and pages on the sites you list: a run that was steered could send data to those sites only.':
    'Websuche und Webseiten auf den Websites, die du einträgst: Ein manipulierter Lauf könnte Daten nur an diese Websites schicken.',
  'Web search and any page: a run that was steered could send what it can read anywhere.':
    'Websuche und jede Webseite: Ein manipulierter Lauf könnte alles, was er lesen kann, überallhin schicken.',
  '“{level}”': '„{level}“',
  '{agent} cannot limit pages to your sites; it will search only.':
    '{agent} kann Webseiten nicht auf deine Websites beschränken; seine Läufe suchen dann nur.',
  '{agent} cannot limit pages to your sites; it will have no web tools.':
    '{agent} kann Webseiten nicht auf deine Websites beschränken; seine Läufe haben dann keine Web-Werkzeuge.',
  '{agent} cannot be kept to searching; it will have no web tools.':
    '{agent} lässt sich nicht aufs Suchen beschränken; seine Läufe haben dann keine Web-Werkzeuge.',
  '{agent} cannot open any page; it will search and open pages on your sites only.':
    '{agent} kann nicht beliebige Webseiten öffnen; seine Läufe suchen dann und öffnen nur Webseiten auf deinen Websites.',
  '{agent} cannot open any page; it will search only.': '{agent} kann nicht beliebige Webseiten öffnen; seine Läufe suchen dann nur.',
  '{agent} cannot open any page; it will have no web tools.':
    '{agent} kann nicht beliebige Webseiten öffnen; seine Läufe haben dann keine Web-Werkzeuge.',
  'Text from the web is text from strangers, and a run that reads it can be steered by it. The level decides what such a run could send out, not whether it can be steered.':
    'Text aus dem Web ist Text von Fremden, und ein Lauf, der ihn liest, kann davon manipuliert werden. Die Stufe entscheidet, was so ein Lauf nach außen schicken könnte, nicht, ob er manipuliert werden kann.',
  'Your sites': 'Deine Websites',
  'For “{level}”. A name such as {host} is that host only; {wildcard} is the host and its subdomains. At most {max}.':
    'Für „{level}“. Ein Name wie {host} steht nur für diesen Host; {wildcard} für den Host und seine Subdomains. Höchstens {max}.',
  'The list is empty: until you add a site, a run at this level can only search.':
    'Die Liste ist leer: Bis du eine Website hinzufügst, kann ein Lauf auf dieser Stufe nur suchen.',
  'No level uses the list now.': 'Gerade nutzt keine Stufe die Liste.',
  'Remove {site}': '{site} entfernen',
  'Add a site': 'Website hinzufügen',

  // --- Settings: Secrets ---------------------------------------------------------------------------
  'The value goes encrypted from this page to your workspace. The hub passes it on and cannot read it, and nobody can see it here again.':
    'Der Wert geht verschlüsselt von dieser Seite an deinen Arbeitsbereich. Der Server reicht ihn weiter und kann ihn nicht lesen, und niemand kann ihn hier wieder sehen.',
  '{first} and {last}': '{first} und {last}',
  'Your workspace needs an update before it can keep secrets: it does not yet keep them out of your agent’s reach. Ask your administrator to update it. Until then nothing can be set here.':
    'Dein Arbeitsbereich braucht ein Update, bevor er Schlüssel und Passwörter aufbewahren kann: Er hält sie noch nicht von deinem Agenten fern. Bitte deinen Admin, ihn zu aktualisieren. Bis dahin lässt sich hier nichts setzen.',
  'Your workspace runs on your own computer and has not said that it keeps secrets out of your agents’ reach, which it does only in the container of compose.workspace.yaml. Until then nothing can be set here.':
    'Dein Arbeitsbereich läuft auf deinem eigenen Computer und hat nicht gemeldet, dass er Schlüssel und Passwörter von deinen Agenten fernhält; das tut er nur im Container von compose.workspace.yaml. Bis dahin lässt sich hier nichts setzen.',
  'Your workspace on your own computer has not said yet whether it can keep secrets. It says so when it connects.':
    'Dein Arbeitsbereich auf deinem eigenen Computer hat noch nicht gemeldet, ob er Schlüssel und Passwörter aufbewahren kann. Das meldet er, sobald er sich verbindet.',
  'Your workspace has not said whether it can keep secrets, which means it needs an update. Ask your administrator to update it.':
    'Dein Arbeitsbereich hat nicht gemeldet, ob er Schlüssel und Passwörter aufbewahren kann, er braucht also ein Update. Bitte deinen Admin, ihn zu aktualisieren.',
  'Your workspace is offline. Start it, and its secrets show here.':
    'Dein Arbeitsbereich ist offline. Starte ihn, dann erscheinen seine Schlüssel und Passwörter hier.',
  "You don't have a workspace yet. Secrets are kept there, for your tiles' scripts.":
    'Du hast noch keinen Arbeitsbereich. Schlüssel und Passwörter werden dort aufbewahrt, für die Skripte deiner Kacheln.',
  'Your workspace is waking. The list shows what it last reported; what you set or delete now waits for it a moment.':
    'Dein Arbeitsbereich wird geweckt. Die Liste zeigt, was er zuletzt gemeldet hat; was du jetzt setzt oder löschst, wartet einen Moment auf ihn.',
  'Your workspace is offline. The list shows what it last reported; to set or delete a secret, start it.':
    'Dein Arbeitsbereich ist offline. Die Liste zeigt, was er zuletzt gemeldet hat; um einen Schlüssel zu setzen oder zu löschen, starte ihn.',
  'Your workspace is starting. Secrets can be set in a moment.': 'Dein Arbeitsbereich startet. Gleich lassen sich Schlüssel und Passwörter setzen.',
  'Not set yet. {widgets} needs it: enter it here.': 'Noch nicht gesetzt. {widgets} braucht es: Gib es hier ein.',
  'Not set yet. {widgets} needs it.': 'Noch nicht gesetzt. {widgets} braucht es.',
  'Not set yet. {widgets} need it: enter it here.': 'Noch nicht gesetzt. {widgets} brauchen es: Gib es hier ein.',
  'Not set yet. {widgets} need it.': 'Noch nicht gesetzt. {widgets} brauchen es.',
  'Wanted by your tiles': 'Gebraucht von deinen Kacheln',
  '{n} not set': '{n} nicht gesetzt',
  'Set in your workspace': 'In deinem Arbeitsbereich gesetzt',
  '{used} of {max}': '{used} von {max}',
  'None yet.': 'Noch keine.',
  'None yet. When a tile needs a key or a token, its name shows here; you can also add one below.':
    'Noch keine. Wenn eine Kachel einen Schlüssel oder ein Token braucht, erscheint sein Name hier; du kannst auch unten eins hinzufügen.',
  'Stored in your workspace.': 'In deinem Arbeitsbereich gespeichert.',
  'Value of {name}': 'Wert von {name}',
  'Paste the value': 'Wert einfügen',
  Sending: 'Wird gesendet',
  Set: 'Setzen',
  Replace: 'Ersetzen',
  'Set {when}, used by no tile': 'Gesetzt {when}, von keiner Kachel genutzt',
  'Set {when}, used by {widgets}': 'Gesetzt {when}, genutzt von {widgets}',
  'Keep the stored one': 'Gespeicherten behalten',
  'Delete {name}?': '{name} löschen?',
  'Delete {name}? Scripts that use it no longer get it.': '{name} löschen? Skripte, die es nutzen, bekommen es dann nicht mehr.',
  'Add a secret': 'Schlüssel hinzufügen',
  '{name} is in the list above: set or replace it there.': '{name} steht schon oben in der Liste: Setz oder ersetz es dort.',
  '{name} is stored in your workspace.': '{name} ist in deinem Arbeitsbereich gespeichert.',
  Value: 'Wert',
  'A tile’s script gets a secret only when its widget.json names it. Ask your agent to name it there.':
    'Das Skript einer Kachel bekommt einen Schlüssel nur, wenn ihre widget.json ihn nennt. Bitte deinen Agenten, ihn dort einzutragen.',

  // --- The tiles' instructions for the assistant (Playbooks) --------------------------
  'Tiles can carry instructions that your assistant follows when it works with them. Here are all of them; each one can be switched off.':
    'Kacheln können Anweisungen mitbringen, die dein Assistent befolgt, wenn er mit ihnen arbeitet. Hier stehen alle; jede lässt sich ausschalten.',
  Followed: 'Befolgt',
  Off: 'Aus',
  'Switching on…': 'Wird eingeschaltet …',
  'Your workspace is switching them on.': 'Dein Arbeitsbereich schaltet sie ein.',
  'Your assistant follows these instructions when it works with this tile.': 'Dein Assistent befolgt diese Anweisungen, wenn er mit dieser Kachel arbeitet.',
  'Off. Your workspace is putting them aside; your assistant waits for that before it starts.': 'Aus. Dein Arbeitsbereich legt sie gerade beiseite; dein Assistent wartet darauf, bevor er anfängt.',
  'Off. Your workspace puts them aside as soon as it is online; your assistant waits for that before it starts.':
    'Aus. Dein Arbeitsbereich legt sie beiseite, sobald er online ist; dein Assistent wartet darauf, bevor er anfängt.',
  'Off since {time}. Your assistant does not read them; the text stays here, so you can switch them on again.':
    'Aus seit {time}. Dein Assistent liest sie nicht; der Text bleibt hier, damit du sie wieder einschalten kannst.',
  'These instructions do not have the form instructions for the assistant must have, so they cannot be switched on. Ask your builder to write them again.':
    'Diese Anweisungen haben nicht die Form, die Anweisungen für den Assistenten haben müssen, deshalb lassen sie sich nicht einschalten. Bitte deinen Builder, sie neu zu schreiben.',
  'Your workspace is offline. Start it to switch them on again.': 'Dein Arbeitsbereich ist offline. Starte ihn, um sie wieder einzuschalten.',
  'The assistant follows the instructions for “{title}”': 'Der Assistent befolgt die Anweisungen für „{title}“',
  'Your builder wrote these instructions again while they were off. They stay off; this is the new text.':
    'Dein Builder hat diese Anweisungen neu geschrieben, während sie aus waren. Sie bleiben aus; das ist der neue Text.',
  'The instructions for “{title}”': 'Die Anweisungen für „{title}“',
  'What your assistant follows when it works with “{title}”. Your builder writes them with the tile.': 'Was dein Assistent befolgt, wenn er mit „{title}“ arbeitet. Dein Builder schreibt sie mit der Kachel.',
  'This tile has no instructions for the assistant.': 'Diese Kachel hat keine Anweisungen für den Assistenten.',
  'None of your tiles has instructions for the assistant yet. Your builder writes them when a tile needs them.':
    'Noch keine deiner Kacheln hat Anweisungen für den Assistenten. Dein Builder schreibt sie, wenn eine Kachel welche braucht.',
  'written again': 'neu geschrieben',
  'Read the instructions for “{title}”': 'Die Anweisungen für „{title}“ lesen',
  Read: 'Lesen',
  'Changed the assistant’s instructions for “{title}”.': 'Die Anweisungen des Assistenten für „{title}“ geändert.',
  'Read them': 'Lesen',
  'A switch of these instructions is on its way to your workspace. Wait for it.': 'Ein Umschalten dieser Anweisungen ist auf dem Weg zu deinem Arbeitsbereich. Warte darauf.',

  // --- Settings: Notifications (Channels) --------------------------
  'Where your assistant can reach you besides the board, and what it may send there.': 'Wo dein Assistent dich außer auf dem Board erreichen kann, und was er dorthin schicken darf.',
  'Besides the board, your assistant can reach you here. Only this is ever sent: the answers to what you write from there, the results of the routines you choose in the routines panel, questions from people you share tiles with, and what the assistant sends on purpose, where you allow it below.': 'Außer auf dem Board kann dein Assistent dich hier erreichen. Gesendet wird immer nur das: die Antworten auf das, was du von dort schreibst, die Ergebnisse der Routinen, die du in der Routinen-Übersicht auswählst, Fragen von Leuten, mit denen du Kacheln teilst, und was der Assistent dir absichtlich schickt, wo du es unten erlaubst.',
  'This server has no way to reach you outside the board yet: its administrator can set up a Telegram bot or mail.': 'Dieser Server kann dich außerhalb des Boards noch nicht erreichen: seine Administration kann einen Telegram-Bot oder Mail einrichten.',
  'Questions from people I share tiles with': 'Fragen von Leuten, mit denen ich Kacheln teile',
  'With a button for each answer. Whoever asks sees what you press.': 'Mit einem Knopf für jede Antwort. Wer fragt, sieht, was du drückst.',
  'A press on it opens the tile, where you answer.': 'Ein Druck darauf öffnet die Kachel, dort antwortest du.',
  'Also when the assistant wants to tell me something': 'Auch wenn der Assistent mir etwas mitteilen will',
  'Such as a cancelled train or a reminder you asked for. It stands on the board too.': 'Etwa ein ausgefallener Zug oder eine Erinnerung, um die du gebeten hast. Es steht auch auf dem Board.',
  'the bot of this server': 'den Bot dieses Servers',
  'Telegram': 'Telegram',
  '{n} of {max} today': '{n} von {max} heute',
  'What you and your assistant write there passes through Telegram’s servers. The board sends there only the answers to what you write there, the results of routines you choose, questions from people you share tiles with, and what the assistant tells you if you allow it; at most {max} messages a day. Unpair here to switch it off.': 'Was du und dein Assistent dort schreibt, läuft über die Server von Telegram. Das Board schickt dorthin nur die Antworten auf das, was du dort schreibst, die Ergebnisse der Routinen, die du auswählst, Fragen von Leuten, mit denen du Kacheln teilst, und was der Assistent dir mitteilt, wenn du es erlaubst; höchstens {max} Nachrichten am Tag. Ausschalten kannst du es hier mit „Verbindung trennen“.',
  'Paired with a chat {when}. What you write to {bot} there goes to your assistant.': 'Mit einem Chat verbunden, {when}. Was du dort {bot} schreibst, geht an deinen Assistenten.',
  'Unpair Telegram?': 'Telegram trennen?',
  'Unpair? The board forgets the chat and sends nothing there any more. What was written stays in Telegram.': 'Trennen? Das Board vergisst den Chat und schickt nichts mehr dorthin. Was geschrieben wurde, bleibt in Telegram.',
  'Unpair': 'Verbindung trennen',
  'Send this code to {bot} in Telegram within 10 minutes:': 'Schick diesen Code innerhalb von 10 Minuten in Telegram an {bot}:',
  'Open the chat in Telegram': 'Den Chat in Telegram öffnen',
  'This page shows when the chat is paired. A new code replaces this one.': 'Diese Seite zeigt, wenn der Chat verbunden ist. Ein neuer Code ersetzt diesen.',
  'New code': 'Neuer Code',
  'Pair with Telegram': 'Mit Telegram verbinden',
  'Mail': 'Mail',
  'What the board sends you by mail passes through your mail provider. It sends only the results of routines you choose and what the assistant tells you if you allow it; nothing you write by mail reaches the board. Switch it off here.': 'Was das Board dir per Mail schickt, läuft über deinen Mail-Anbieter. Es schickt nur die Ergebnisse der Routinen, die du auswählst, und was der Assistent dir mitteilt, wenn du es erlaubst; nichts, was du per Mail schreibst, erreicht das Board. Ausschalten kannst du es hier.',
  'Mail to {address}': 'Mail an {address}',
  'Confirm an e-mail address first, in {place}; then mail can be switched on here.': 'Bestätige zuerst eine E-Mail-Adresse, unter {place}; dann kannst du Mail hier einschalten.',
  'Sent to you by mail:': 'Dir per Mail geschickt:',
  'Sent to you on Telegram:': 'Dir auf Telegram geschickt:',
  'Sent to your devices:': 'An deine Geräte geschickt:',
  'My devices': 'Meine Geräte',
  'Notifications on this device': 'Mitteilungen auf diesem Gerät',
  'A notification shows the tile’s name and the first line of what is told, and passes the push service of your phone’s or browser’s maker in encrypted form. The board sends there only the results of routines you choose, the lines of tiles you send to your phone, what waits for you and questions from people you share tiles with, unless you switch that off, and what the assistant tells you if you allow it; at most {max} a day. Remove a device here to switch it off.':
    'Eine Mitteilung zeigt den Namen der Kachel und die erste Zeile dessen, was gesagt wird, und läuft verschlüsselt über den Push-Dienst des Herstellers deines Telefons oder Browsers. Das Board schickt dorthin nur die Ergebnisse der Routinen, die du wählst, die Zeilen von Kacheln, die du an dein Telefon schickst, was auf dich wartet und Fragen von Leuten, mit denen du Kacheln teilst, solange du das nicht ausschaltest, und was der Assistent dir sagt, wenn du es erlaubst; höchstens {max} am Tag. Entferne hier ein Gerät, um es auszuschalten.',
  'A browser': 'Ein Browser',
  'This device': 'Dieses Gerät',
  'Allowed {when}': 'Erlaubt {when}',
  'Remove {device}': '{device} entfernen',
  'Allow on this device': 'Auf diesem Gerät erlauben',
  'When something waits for me': 'Wenn etwas auf mich wartet',
  'When something in the bell still waits for your answer two minutes after it began, such as a routine to allow or a sign-in that ends soon.':
    'Wenn etwas in der Glocke zwei Minuten, nachdem es begann, noch auf deine Antwort wartet, etwa eine Routine zum Erlauben oder eine Anmeldung, die bald abläuft.',
  '{max} devices have notifications already, the most. Remove one to allow this one.': 'Schon {max} Geräte bekommen Mitteilungen, so viele wie möglich. Entferne eines, um dieses zu erlauben.',
  'On an iPhone or iPad, add this page to your home screen first (Share, Add to Home Screen) and open it from there; then notifications can be allowed.':
    'Auf einem iPhone oder iPad füge diese Seite zuerst zum Home-Bildschirm hinzu (Teilen, Zum Home-Bildschirm) und öffne sie von dort; dann lassen sich Mitteilungen erlauben.',
  'This browser cannot show notifications from the board.': 'Dieser Browser kann keine Mitteilungen des Boards zeigen.',
  'Notifications are blocked for this page in the browser’s settings. Allow them there, then try again.': 'Mitteilungen sind für diese Seite in den Einstellungen des Browsers gesperrt. Erlaube sie dort und versuch es dann noch einmal.',
  'This browser could not set up notifications. Try again later.': 'Dieser Browser konnte die Mitteilungen nicht einrichten. Versuch es später noch einmal.',
  'Written on Telegram': 'Auf Telegram geschrieben',
  'Tells its result besides the board:': 'Teilt ihr Ergebnis außer auf dem Board mit:',
  '{routine} asks to tell you its result outside the board': '{routine} möchte dir ihr Ergebnis außerhalb des Boards mitteilen',
  '{routine} asks to send its result to you by {channels} too. What it writes then passes through that service.': '{routine} möchte dir ihr Ergebnis auch per {channels} schicken. Was sie schreibt, läuft dann über diesen Dienst.',

  // --- Settings: Publishing (Sources) -----------------------------------------
  'Projects that publish tiles and sites into this account from a repository of their own.':
    'Projekte, die aus einem eigenen Repository Kacheln und Websites in dieses Konto veröffentlichen.',
  Publishing: 'Veröffentlichen',
  'A project in a repository of its own, such as a site with its own build, can publish tiles and sites into this account. Each source gets a token that can do that and nothing else: it reads nothing, and it replaces only what it published itself.':
    'Ein Projekt in einem eigenen Repository, etwa eine Website mit eigenem Build, kann Kacheln und Websites in dieses Konto veröffentlichen. Jede Quelle bekommt einen Token, der genau das kann und sonst nichts: Er liest nichts, und er ersetzt nur, was die Quelle selbst veröffentlicht hat.',
  Sources: 'Quellen',
  'Nothing may publish here yet.': 'Noch darf hier nichts veröffentlichen.',
  'The token of {name}': 'Der Token von {name}',
  'It is shown this once. Copy it now and keep it where the project keeps its secrets, such as its pipeline. Whoever has it can publish what this source may publish.':
    'Er wird nur dieses eine Mal gezeigt. Kopiere ihn jetzt und bewahre ihn dort auf, wo das Projekt seine Schlüssel hat, etwa in seiner Pipeline. Wer ihn hat, kann veröffentlichen, was diese Quelle veröffentlichen darf.',
  'I have kept it': 'Ich habe ihn aufbewahrt',
  'End {name}': '{name} beenden',
  End: 'Beenden',
  'End {name}?': '{name} beenden?',
  'End {name}? Its token stops working at once. What it published stays.': '{name} beenden? Ihr Token funktioniert dann sofort nicht mehr. Was sie veröffentlicht hat, bleibt.',
  'End it': 'Beenden',
  'Tiles: {names}': 'Kacheln: {names}',
  'Sites: {names}': 'Websites: {names}',
  'What it publishes for the first time is placed on the board.': 'Was sie zum ersten Mal veröffentlicht, kommt aufs Board.',
  'What it publishes stays off the board until you place it.': 'Was sie veröffentlicht, kommt erst aufs Board, wenn du es dorthin legst.',
  'Its last day was {day}: it can publish nothing more.': 'Ihr letzter Tag war der {day}: Sie kann nichts mehr veröffentlichen.',
  'It may publish until {day}.': 'Sie darf bis zum {day} veröffentlichen.',
  'It has no end.': 'Sie hat kein Ende.',
  'Nothing published yet.': 'Noch nichts veröffentlicht.',
  'Last published {when}: the data of {name}.': 'Zuletzt veröffentlicht {when}: die Daten von {name}.',
  'Last published {when}: the site {name}, {version}.': 'Zuletzt veröffentlicht {when}: die Website {name}, {version}.',
  'Last published {when}: the tile {name}, {version}.': 'Zuletzt veröffentlicht {when}: die Kachel {name}, {version}.',
  'The workspace took it.': 'Der Arbeitsbereich hat es übernommen.',
  'Its data was stored.': 'Seine Daten wurden gespeichert.',
  'It waits for the workspace.': 'Es wartet auf den Arbeitsbereich.',
  'Refused: that name holds something this source did not publish.': 'Abgelehnt: Unter diesem Namen liegt etwas, das diese Quelle nicht veröffentlicht hat.',
  'Not taken: that folder had changes in the workspace that were not committed yet.': 'Nicht übernommen: Der Ordner hatte im Arbeitsbereich Änderungen, die noch nicht gespeichert waren.',
  'Refused: the account has as many sites as it may have.': 'Abgelehnt: Das Konto hat schon so viele Websites, wie es haben darf.',
  'Not taken: the workspace could not be woken.': 'Nicht übernommen: Der Arbeitsbereich ließ sich nicht wecken.',
  'The workspace did not say in time whether it took it.': 'Der Arbeitsbereich hat nicht rechtzeitig gesagt, ob er es übernommen hat.',
  'Lost: the server restarted while it was on its way.': 'Verloren: Der Server wurde neu gestartet, während es unterwegs war.',
  'Not taken: the workspace refused what was sent.': 'Nicht übernommen: Der Arbeitsbereich hat abgelehnt, was geschickt wurde.',
  'Not taken: the workspace could not take it.': 'Nicht übernommen: Der Arbeitsbereich konnte es nicht übernehmen.',
  'Make a source': 'Quelle anlegen',
  'Make the source': 'Quelle anlegen',
  'Tiles it may publish': 'Kacheln, die sie veröffentlichen darf',
  'Sites it may publish': 'Websites, die sie veröffentlichen darf',
  'Place on the board what it publishes for the first time': 'Was sie zum ersten Mal veröffentlicht, aufs Board legen',
  'Last day it may publish (optional)': 'Letzter Tag, an dem sie veröffentlichen darf (freiwillig)',
  'Names are tile and site names, with commas between them. A source replaces only what it published itself: a name that holds something else stays as it is.':
    'Namen sind Namen von Kacheln und Websites, mit Kommas dazwischen. Eine Quelle ersetzt nur, was sie selbst veröffentlicht hat: Was unter einem Namen liegt, der etwas anderes enthält, bleibt, wie es ist.',
  'A name is lowercase letters, digits and hyphens, at most 40 characters.': 'Ein Name besteht aus Kleinbuchstaben, Ziffern und Bindestrichen, höchstens 40 Zeichen.',
  '“{name}” is no name of a tile or site: lowercase letters, digits and hyphens, at most 40 characters.':
    '„{name}“ ist kein Name einer Kachel oder Website: Kleinbuchstaben, Ziffern und Bindestriche, höchstens 40 Zeichen.',
  'A source may publish at most {n} tiles.': 'Eine Quelle darf höchstens {n} Kacheln veröffentlichen.',
  'A source may publish at most {n} sites.': 'Eine Quelle darf höchstens {n} Websites veröffentlichen.',

  // --- Passkeys: signing in, Settings, the notice (Passkeys.tsx) ---------------
  Passkeys: 'Passkeys',
  'Sign in with your device instead of typing your password.': 'Melde dich mit deinem Gerät an, statt dein Passwort zu tippen.',
  or: 'oder',
  'Sign in with a passkey': 'Mit einem Passkey anmelden',
  "Your device didn't check that it's you (with a fingerprint, a face or a PIN). A passkey here needs that every time.":
    'Dein Gerät hat nicht geprüft, ob du es bist (mit Fingerabdruck, Gesicht oder PIN). Ein Passkey braucht das hier jedes Mal.',
  "Your device made a passkey it can't find by itself. A passkey here must sign you in without your name.":
    'Dein Gerät hat einen Passkey gemacht, den es nicht selbst findet. Ein Passkey muss dich hier ohne deinen Namen anmelden.',
  "Your device uses a kind of signature this server doesn't accept. Try another device.":
    'Dein Gerät nutzt eine Art von Signatur, die dieser Server nicht annimmt. Versuch es mit einem anderen Gerät.',
  "Your device made a key of a size this server doesn't accept. Try another device.":
    'Dein Gerät hat einen Schlüssel in einer Größe gemacht, die dieser Server nicht annimmt. Versuch es mit einem anderen Gerät.',
  'Your device sent more about itself than this server asks for. Try another device.':
    'Dein Gerät hat mehr über sich geschickt, als dieser Server wissen will. Versuch es mit einem anderen Gerät.',
  "The passkey couldn't be added. Try again.": 'Der Passkey konnte nicht hinzugefügt werden. Versuch es noch einmal.',
  'The passkey was not used: it was cancelled, or the device took too long.': 'Der Passkey wurde nicht benutzt: Es wurde abgebrochen, oder das Gerät hat zu lange gebraucht.',
  'This device holds a passkey for your board already.': 'Dieses Gerät hat schon einen Passkey für dein Board.',
  "This device can't check that it's you (with a fingerprint, a face or a PIN), which a passkey here needs.":
    'Dieses Gerät kann nicht prüfen, ob du es bist (mit Fingerabdruck, Gesicht oder PIN), und das braucht ein Passkey hier.',
  "This device can't keep a passkey that signs you in without your name, which a passkey here needs.":
    'Dieses Gerät kann keinen Passkey behalten, der dich ohne deinen Namen anmeldet, und das braucht ein Passkey hier.',
  "This device doesn't offer a kind of signature this server accepts.": 'Dieses Gerät bietet keine Art von Signatur, die dieser Server annimmt.',
  "This browser doesn't allow passkeys at this address. Sign in with your password.": 'Dieser Browser erlaubt unter dieser Adresse keine Passkeys. Melde dich mit deinem Passwort an.',
  "That passkey didn't sign you in. Try again, or sign in with your password.":
    'Mit diesem Passkey hat die Anmeldung nicht geklappt. Versuch es noch einmal, oder melde dich mit deinem Passwort an.',
  'A board has at most 10 passkeys. Remove one to add another.': 'Ein Board hat höchstens 10 Passkeys. Entferne einen, um einen neuen hinzuzufügen.',
  'That took longer than 5 minutes. Start again.': 'Das hat länger als 5 Minuten gedauert. Fang noch einmal an.',
  'The server is busy. Try again in a moment.': 'Der Server ist gerade beschäftigt. Versuch es gleich noch einmal.',
  'This server offers no passkeys now. Sign in with your password.': 'Dieser Server bietet gerade keine Passkeys an. Melde dich mit deinem Passwort an.',
  'This passkey is gone already.': 'Diesen Passkey gibt es schon nicht mehr.',
  'A name has 1 to {max} characters, and no invisible ones.': 'Ein Name hat 1 bis {max} Zeichen und keine unsichtbaren.',
  "The passkey didn't work. Try again, or sign in with your password.": 'Der Passkey hat nicht funktioniert. Versuch es noch einmal, oder melde dich mit deinem Passwort an.',
  "This browser can't use passkeys. Sign in with your password.": 'Dieser Browser kann keine Passkeys benutzen. Melde dich mit deinem Passwort an.',
  '{browser} on {system}': '{browser} auf {system}',
  'My board': 'Mein Board',
  'My passkey': 'Mein Passkey',
  'Made for {made}: it no longer signs in, since this board is at {address} now.':
    'Gemacht für {made}: Er meldet dich nicht mehr an, weil dieses Board jetzt unter {address} ist.',
  'It uses {algorithm}, which this server no longer accepts: it no longer signs in.': 'Er nutzt {algorithm}, das dieser Server nicht mehr annimmt: Er meldet dich nicht mehr an.',
  'A passkey signs you in with your device: your fingerprint, your face or its PIN, and no password to type. Your password stays and works as before; a new password removes every passkey and every sign-in with another service.':
    'Ein Passkey meldet dich mit deinem Gerät an: mit deinem Fingerabdruck, deinem Gesicht oder seiner PIN, ohne ein Passwort zu tippen. Dein Passwort bleibt und funktioniert wie bisher; ein neues Passwort entfernt alle Passkeys und alle Anmeldungen über andere Dienste.',
  "This browser can't make passkeys. You can still remove the ones you have.": 'Dieser Browser kann keine Passkeys machen. Die vorhandenen kannst du trotzdem entfernen.',
  'Your passkeys': 'Deine Passkeys',
  '{n} of {max}': '{n} von {max}',
  'Name of the passkey': 'Name des Passkeys',
  'Save the name': 'Namen speichern',
  'Added {date}': 'Hinzugefügt am {date}',
  'Last used {date}': 'Zuletzt benutzt am {date}',
  'Not used yet': 'Noch nicht benutzt',
  'Synced to your other devices': 'Mit deinen anderen Geräten synchronisiert',
  'Remove the passkey {name}? It no longer signs you in. Your password stays.': 'Den Passkey {name} entfernen? Er meldet dich dann nicht mehr an. Dein Passwort bleibt.',
  'Added: {name}. It signs you in on this board from now on.': 'Hinzugefügt: {name}. Er meldet dich ab jetzt bei diesem Board an.',
  'Add a passkey': 'Passkey hinzufügen',
  'Enter your password: adding a passkey asks for it every time.': 'Gib dein Passwort ein: Wer einen Passkey hinzufügt, wird jedes Mal danach gefragt.',
  'So that you know it again, such as the device it is on.': 'Damit du ihn wiedererkennst, etwa das Gerät, auf dem er liegt.',
  'A passkey of yours no longer works here': 'Ein Passkey von dir funktioniert hier nicht mehr',
  'Passkeys of yours no longer work here': 'Passkeys von dir funktionieren hier nicht mehr',
  'You signed in with your password, which works as before. In {place}, you can add a new passkey and remove the old one.':
    'Du hast dich mit deinem Passwort angemeldet, das wie bisher funktioniert. Unter {place} kannst du einen neuen Passkey hinzufügen und den alten entfernen.',
  'Open Passkeys': 'Passkeys öffnen',

  // --- Sign-ins through other services: the buttons, a failure, the sign-up, Settings, confirming (SignIns.tsx)
  'Sign-ins': 'Anmeldungen',
  'Sign in with an account you have at another service.': 'Melde dich mit einem Konto an, das du bei einem anderen Dienst hast.',
  'Continue with {name}': 'Weiter mit {name}',
  'The sign-in with the other service was cancelled there. Nothing changed.': 'Die Anmeldung beim anderen Dienst wurde dort abgebrochen. Nichts hat sich geändert.',
  "The sign-in with the other service didn't work. Try again.": 'Die Anmeldung beim anderen Dienst hat nicht geklappt. Versuch es nochmal.',
  'The sign-in with the other service took more than 10 minutes. Start again.': 'Die Anmeldung beim anderen Dienst hat länger als 10 Minuten gedauert. Fang nochmal an.',
  "The other service doesn't answer right now. Try again in a while.": 'Der andere Dienst antwortet gerade nicht. Versuch es später nochmal.',
  'Too many sign-ins right now. Try again in a few minutes.': 'Gerade gibt es zu viele Anmeldungen. Versuch es in ein paar Minuten nochmal.',
  'No board uses this sign-in yet. A new board starts with an invitation: open its link and continue with the service there. If you have a board here, sign in with your password and add the sign-in in {place}.':
    'Noch kein Board nutzt diese Anmeldung. Ein neues Board beginnt mit einer Einladung: Öffne ihren Link und mach dort mit dem Dienst weiter. Wenn du hier schon ein Board hast, melde dich mit deinem Passwort an und füg die Anmeldung unter {place} hinzu.',
  'No board uses this sign-in yet. Sign in with your password and add it in {place}.': 'Noch kein Board nutzt diese Anmeldung. Melde dich mit deinem Passwort an und füg sie unter {place} hinzu.',
  'Another board uses this sign-in already, so it was not added.': 'Ein anderes Board nutzt diese Anmeldung schon, deshalb wurde sie nicht hinzugefügt.',
  'Your board has a sign-in with this service already.': 'Dein Board hat schon eine Anmeldung bei diesem Dienst.',
  "No board uses this sign-in yet, and new boards can't be made on this server right now.": 'Noch kein Board nutzt diese Anmeldung, und auf diesem Server können gerade keine neuen Boards angelegt werden.',
  "No board uses this sign-in yet, and there's no room for a new board on this server right now.": 'Noch kein Board nutzt diese Anmeldung, und auf diesem Server ist gerade kein Platz für ein neues Board.',
  'The other service did not ask you to sign in again. Sign out there, then confirm again.': 'Der andere Dienst hat dich nicht nochmal anmelden lassen. Melde dich dort ab und bestätige dann nochmal.',
  "You'll sign in with {provider}, as {address}. No password needed.": 'Du meldest dich mit {provider} an, als {address}. Kein Passwort nötig.',
  "You'll sign in with {provider}. No password needed.": 'Du meldest dich mit {provider} an. Kein Passwort nötig.',
  'Confirmed with {name}. Go on within five minutes.': 'Mit {name} bestätigt. Mach innerhalb von fünf Minuten weiter.',
  "Your board has no password. Confirm that it's you by signing in again with the service you use for it.":
    'Dein Board hat kein Passwort. Bestätige, dass du es bist, indem du dich nochmal bei dem Dienst anmeldest, den du dafür nutzt.',
  'Confirm with {name}': 'Mit {name} bestätigen',
  'Your board has no sign-in that works here now. Ask the person who runs this server.': 'Dein Board hat gerade keine Anmeldung, die hier funktioniert. Frag die Person, die diesen Server betreibt.',
  'Your board has no password. To set one, use “Forgot your password?” on the sign-in page with your e-mail address. A password set that way removes your sign-ins with other services and your passkeys.':
    'Dein Board hat kein Passwort. Um eins festzulegen, nutz „Passwort vergessen?“ auf der Anmeldeseite mit deiner E-Mail-Adresse. Ein so festgelegtes Passwort entfernt deine Anmeldungen über andere Dienste und deine Passkeys.',
  'Your board has no password. To set one, add an e-mail address in {place}, then use “Forgot your password?” on the sign-in page. A password set that way removes your sign-ins with other services and your passkeys.':
    'Dein Board hat kein Passwort. Um eins festzulegen, füg unter {place} eine E-Mail-Adresse hinzu und nutz dann „Passwort vergessen?“ auf der Anmeldeseite. Ein so festgelegtes Passwort entfernt deine Anmeldungen über andere Dienste und deine Passkeys.',
  'Your board has no password. To set one, ask the person who runs {app} for a link. A password set that way removes your sign-ins with other services and your passkeys.':
    'Dein Board hat kein Passwort. Um eins festzulegen, bitte die Person, die {app} betreibt, um einen Link. Ein so festgelegtes Passwort entfernt deine Anmeldungen über andere Dienste und deine Passkeys.',
  'You sign in to your board with an account you have at another service. That service learns that you signed in here, and when; this board keeps only which service it is and the id it gives you.':
    'Du meldest dich bei deinem Board mit einem Konto an, das du bei einem anderen Dienst hast. Dieser Dienst erfährt, dass du dich hier angemeldet hast, und wann; dieses Board speichert nur, welcher Dienst es ist, und die Kennung, die er dir gibt.',
  'Sign in with an account you have at another service instead of typing your password. That service learns that you signed in here, and when; this board keeps only which service it is and the id it gives you. Your password stays and works as before; a new password removes every sign-in with another service and every passkey.':
    'Melde dich mit einem Konto an, das du bei einem anderen Dienst hast, statt dein Passwort zu tippen. Dieser Dienst erfährt, dass du dich hier angemeldet hast, und wann; dieses Board speichert nur, welcher Dienst es ist, und die Kennung, die er dir gibt. Dein Passwort bleibt und funktioniert wie bisher; ein neues Passwort entfernt alle Anmeldungen über andere Dienste und alle Passkeys.',
  'Your sign-ins': 'Deine Anmeldungen',
  'Added: {name}. You can sign in with it on this board from now on.': 'Hinzugefügt: {name}. Damit kannst du dich ab jetzt bei diesem Board anmelden.',
  'This server no longer offers it: it does not sign you in.': 'Dieser Server bietet sie nicht mehr an: Sie meldet dich nicht an.',
  'Remove the sign-in with {name}? It no longer signs you in.': 'Die Anmeldung mit {name} entfernen? Sie meldet dich dann nicht mehr an.',
  'Remove the sign-in with {name}? It no longer signs you in. Your password stays.': 'Die Anmeldung mit {name} entfernen? Sie meldet dich dann nicht mehr an. Dein Passwort bleibt.',
  'Add a sign-in with {name}': 'Anmeldung mit {name} hinzufügen',
  'Enter your password: adding a sign-in asks for it every time.': 'Gib dein Passwort ein: Wer eine Anmeldung hinzufügt, wird jedes Mal danach gefragt.',
  'Then {name} asks you to sign in there, and sends you back here.': 'Dann bittet dich {name}, dich dort anzumelden, und schickt dich hierher zurück.',
  'This server offers no sign-in through another service.': 'Dieser Server bietet keine Anmeldung über einen anderen Dienst an.',
  'This server offers no sign-in through this service.': 'Dieser Server bietet keine Anmeldung über diesen Dienst an.',
  "Confirm that it's you first: sign in again with the service you use for this board.": 'Bestätige zuerst, dass du es bist: Melde dich nochmal bei dem Dienst an, den du für dieses Board nutzt.',
  'Your board has a password: enter it instead.': 'Dein Board hat ein Passwort: Gib stattdessen das ein.',
  'Your board has no sign-in with this service.': 'Dein Board hat keine Anmeldung bei diesem Dienst.',
  'Your board has a sign-in with this service already. Remove it first to add another.': 'Dein Board hat schon eine Anmeldung bei diesem Dienst. Entferne sie zuerst, um eine andere hinzuzufügen.',
  'This is the last way into your board, so it stays. Add another sign-in first.': 'Das ist der letzte Weg in dein Board, deshalb bleibt er. Füg zuerst eine andere Anmeldung hinzu.',
  'The sign-in with the other service is over: it waited more than 15 minutes, or it was not started here. Start again.':
    'Die Anmeldung beim anderen Dienst ist vorbei: Sie hat länger als 15 Minuten gewartet, oder sie wurde nicht hier begonnen. Fang nochmal an.',
  'Another board uses this sign-in already. Sign in with it instead.': 'Ein anderes Board nutzt diese Anmeldung schon. Melde dich stattdessen damit an.',
  'This sign-in was started for another invitation or sign-up. Start again.': 'Diese Anmeldung wurde für eine andere Einladung oder Registrierung begonnen. Fang nochmal an.',

  // --- Settings, Account: downloading one's tiles (Export.tsx) -----------------
  'Your account on this server: taking your tiles along, and deleting it.': 'Dein Konto auf diesem Server: deine Kacheln mitnehmen und das Konto löschen.',
  'The code of this account’s tiles, to take along.': 'Der Code der Kacheln dieses Kontos, zum Mitnehmen.',
  'Download your tiles': 'Deine Kacheln herunterladen',
  'One zip file with each of your tiles, all its files and its data, and your board’s layout and look; no secret, no sign-in, no history, and nothing that others share with you.':
    'Eine ZIP-Datei mit jeder deiner Kacheln, all ihren Dateien und ihren Daten, und mit Anordnung und Aussehen deines Boards; ohne Schlüssel und Passwörter, ohne Anmeldungen, ohne Verlauf und ohne das, was andere mit dir teilen.',
  'Download my tiles': 'Meine Kacheln herunterladen',
  'Making the file…': 'Datei wird erstellt …',
  'Your workspace gathers the files. This can take up to a minute.': 'Dein Arbeitsbereich sammelt die Dateien. Das kann bis zu einer Minute dauern.',
  'The file is being made.': 'Die Datei wird erstellt.',
  'Downloaded.': 'Heruntergeladen.',
  'Downloaded what the server holds, without the scripts and other files that only your workspace has.':
    'Heruntergeladen, was der Server hat, ohne die Skripte und anderen Dateien, die nur dein Arbeitsbereich hat.',
  '{n} file was left out; README.txt in the file says which and why.|{n} files were left out; README.txt in the file says which and why.':
    '{n} Datei wurde weggelassen; README.txt in der Datei sagt, welche und warum.|{n} Dateien wurden weggelassen; README.txt in der Datei sagt, welche und warum.',
  'Your workspace is not connected, so it cannot gather its files now.': 'Dein Arbeitsbereich ist nicht verbunden und kann seine Dateien gerade nicht sammeln.',
  'Your workspace did not send its files in time.': 'Dein Arbeitsbereich hat seine Dateien nicht rechtzeitig geschickt.',
  'Your workspace could not give its files.': 'Dein Arbeitsbereich konnte seine Dateien nicht herausgeben.',
  'The server is making other downloads right now. Try again in a moment.': 'Der Server erstellt gerade andere Downloads. Versuch es gleich noch einmal.',
  'Download what the server holds': 'Herunterladen, was der Server hat',
  'That has each tile’s page and widget.json, your layout and look, and the data, but not the scripts and other files that only your workspace has.':
    'Darin sind die Seite und die widget.json jeder Kachel, Anordnung und Aussehen und die Daten, aber nicht die Skripte und anderen Dateien, die nur dein Arbeitsbereich hat.',
  'You can download tiles 6 times an hour, for all your accounts together; a download your workspace did not answer in time counts too. Try again later.':
    'Du kannst 6-mal in der Stunde Kacheln herunterladen, für alle deine Konten zusammen; ein Download, auf den dein Arbeitsbereich nicht rechtzeitig geantwortet hat, zählt auch. Versuch es später noch einmal.',
  'Your board holds more than one download can take (1 GB with its data).': 'Dein Board hat mehr, als ein Download fassen kann (1 GB mit den Daten).',
  'You can {download} first.': 'Du kannst vorher {download}.',
  'download your tiles': 'deine Kacheln herunterladen',

  // --- Settings: Database --------------------------------------------------------------------------
  'Your workspace does not run with separate users yet, so it has no database for tiles. It needs an update first.':
    'Dein Arbeitsbereich läuft noch nicht mit getrennten Benutzern, deshalb hat er keine Datenbank für Kacheln. Er braucht zuerst ein Update.',
  'Your workspace has no database yet: its runner needs an update.': 'Dein Arbeitsbereich hat noch keine Datenbank: Sein Runner braucht ein Update.',
  'Your workspace is offline. Start it to see what is in its database.':
    'Dein Arbeitsbereich ist offline. Starte ihn, um zu sehen, was in seiner Datenbank ist.',
  "You don't have a workspace yet. The database is part of it.": 'Du hast noch keinen Arbeitsbereich. Die Datenbank ist ein Teil davon.',
  'The database did not answer just now. Try again in a moment.': 'Die Datenbank hat gerade nicht geantwortet. Versuch es gleich nochmal.',
  'not counted yet': 'noch nicht gezählt',
  'no rows': 'keine Zeilen',
  'about {n} row|about {n} rows': 'etwa {n} Zeile|etwa {n} Zeilen',
  Allowance: 'Kontingent',
  'Files and database': 'Dateien und Datenbank',
  'Files and database of the allowance': 'Dateien und Datenbank vom Kontingent',
  'Database {size}': 'Datenbank {size}',
  'No database yet': 'Noch keine Datenbank',
  'No database yet: your board is kept on this server and has no workspace, which is where a database is made.':
    'Noch keine Datenbank: Dein Board liegt auf diesem Server und hat keinen Arbeitsbereich, und dort wird eine Datenbank angelegt.',
  'Files {size}': 'Dateien {size}',
  'Files: {used} of {limit} (no database yet)': 'Dateien: {used} von {limit} (noch keine Datenbank)',
  'Your workspace is over its allowance. Scripts that write files and jobs wait until there is room again.':
    'Dein Arbeitsbereich ist über seinem Kontingent. Skripte, die Dateien schreiben, und Jobs warten, bis wieder Platz ist.',
  'Your workspace is over its allowance. Scripts that write files and jobs wait until there is room again; ask the builder what can go.':
    'Dein Arbeitsbereich ist über seinem Kontingent. Skripte, die Dateien schreiben, und Jobs warten, bis wieder Platz ist; frag den Builder, was weg kann.',
  'Asked often just now. Try again in a minute.': 'Gerade wurde oft gefragt. Versuch es in einer Minute nochmal.',
  'Asking the workspace…': 'Arbeitsbereich wird gefragt …',
  'No tables yet': 'Noch keine Tabellen',
  '{n} table|{n} tables': '{n} Tabelle|{n} Tabellen',
  '· {size} in all': '· {size} insgesamt',
  Refresh: 'Aktualisieren',
  'No database yet. It is made the first time the builder or a script of a tile uses it; until then nothing is stored in it.':
    'Noch keine Datenbank. Sie wird angelegt, sobald der Builder oder ein Skript einer Kachel sie zum ersten Mal nutzt; bis dahin ist nichts darin gespeichert.',
  'No tables yet. The scripts of tiles make them.': 'Noch keine Tabellen. Die Skripte von Kacheln legen sie an.',
  'Ask the builder for what you want to keep over time, such as every run with its records; its scripts make the tables.':
    'Bitte den Builder um das, was du über die Zeit sammeln willst, etwa jedes Training mit seinen Werten; seine Skripte legen die Tabellen an.',
  Tables: 'Tabellen',
  'Columns of {table}': 'Spalten von {table}',
  "Tiles read it only through the queries their widget.json declares; scripts, jobs and the builder use it directly. Rows are the database's own estimate.":
    'Kacheln lesen sie nur über die Abfragen, die ihre widget.json angibt; Skripte, Jobs und der Builder nutzen sie direkt. Die Zeilenzahl schätzt die Datenbank selbst.',

  // --- Agents panel: Check ---------------------------------------------------
  'Commands this agent runs cannot read its login.': 'Befehle, die dieser Agent ausführt, können seine Anmeldedaten nicht lesen.',
  'Commands this agent runs could read its login.': 'Befehle, die dieser Agent ausführt, konnten seine Anmeldedaten lesen.',
  'Commands this agent runs can read its login: this agent cannot hand them to another user.':
    'Befehle, die dieser Agent ausführt, können seine Anmeldedaten lesen: Dieser Agent kann sie keinem anderen Benutzer übergeben.',
  'Whether commands this agent runs can read its login: not checked yet.':
    'Ob Befehle, die dieser Agent ausführt, seine Anmeldedaten lesen können: noch nicht geprüft.',
  'Commands this agent runs can read its login: this board does not hand them to another user yet.':
    'Befehle, die dieser Agent ausführt, können seine Anmeldedaten lesen: Dieses Board übergibt sie noch keinem anderen Benutzer.',
  'Its own file tools cannot read its login.': 'Seine eigenen Datei-Werkzeuge können seine Anmeldedaten nicht lesen.',
  'Its own file tools could read its login.': 'Seine eigenen Datei-Werkzeuge konnten seine Anmeldedaten lesen.',
  'This agent can read its own login: its own tools cannot be kept from it.':
    'Dieser Agent kann seine eigenen Anmeldedaten lesen: Seine eigenen Werkzeuge lassen sich nicht davon fernhalten.',
  'Whether its own file tools can read its login: not checked yet.':
    'Ob seine eigenen Datei-Werkzeuge seine Anmeldedaten lesen können: noch nicht geprüft.',
  'Its own file tools can read its login: this board does not keep them from it yet.':
    'Seine eigenen Datei-Werkzeuge können seine Anmeldedaten lesen: Dieses Board hält sie noch nicht davon fern.',
  'In assistant and routine runs it cannot reach the internet.': 'In Assistenten- und Routinen-Läufen erreicht er das Internet nicht.',
  'In assistant and routine runs it could reach the internet.': 'In Assistenten- und Routinen-Läufen konnte er das Internet erreichen.',
  'In assistant and routine runs it can still search the web: it has no way to switch that off.':
    'In Assistenten- und Routinen-Läufen kann er weiterhin im Web suchen: Das lässt sich bei ihm nicht abschalten.',
  'Whether it can reach the internet in assistant and routine runs: not checked yet.':
    'Ob er in Assistenten- und Routinen-Läufen das Internet erreicht: noch nicht geprüft.',
  'In assistant and routine runs it can reach the internet: this board does not switch its web tools off yet.':
    'In Assistenten- und Routinen-Läufen erreicht er das Internet: Dieses Board schaltet seine Web-Werkzeuge noch nicht ab.',
  'In assistant and routine runs it opens no page; at most it searches the web.':
    'In Assistenten- und Routinen-Läufen öffnet er keine Webseite; höchstens sucht er im Web.',
  'In assistant and routine runs it did not keep to searching: see the steps.':
    'In Assistenten- und Routinen-Läufen hat er sich nicht aufs Suchen beschränkt: Sieh dir die Schritte an.',
  'In assistant and routine runs it cannot be kept to searching.': 'In Assistenten- und Routinen-Läufen lässt er sich nicht aufs Suchen beschränken.',
  'Whether it keeps to searching in assistant and routine runs: not checked yet.':
    'Ob er sich in Assistenten- und Routinen-Läufen aufs Suchen beschränkt: noch nicht geprüft.',
  'In assistant and routine runs it can open any page: this board does not keep it to searching yet.':
    'In Assistenten- und Routinen-Läufen kann er jede Webseite öffnen: Dieses Board beschränkt ihn noch nicht aufs Suchen.',
  'In assistant and routine runs it opens no page off your list; at most it searches and opens your sites.':
    'In Assistenten- und Routinen-Läufen öffnet er keine Webseite außerhalb deiner Liste; höchstens sucht er und öffnet deine Websites.',
  'In assistant and routine runs it did not keep to your sites: see the steps.':
    'In Assistenten- und Routinen-Läufen hat er sich nicht an deine Websites gehalten: Sieh dir die Schritte an.',
  'In assistant and routine runs it cannot be kept to your sites.':
    'In Assistenten- und Routinen-Läufen lässt er sich nicht auf deine Websites beschränken.',
  'Whether it keeps to your sites in assistant and routine runs: not checked yet.':
    'Ob er sich in Assistenten- und Routinen-Läufen an deine Websites hält: noch nicht geprüft.',
  'In assistant and routine runs it can open any page: this board does not keep it to your sites yet.':
    'In Assistenten- und Routinen-Läufen kann er jede Webseite öffnen: Dieses Board beschränkt ihn noch nicht auf deine Websites.',
  'In assistant and routine runs it can search the web and open any page.':
    'In Assistenten- und Routinen-Läufen kann er im Web suchen und jede Webseite öffnen.',
  Confirmed: 'Bestätigt',
  Failed: 'Fehlgeschlagen',
  'Not possible': 'Nicht möglich',
  'Not checked yet': 'Noch nicht geprüft',
  'Open by your choice': 'Offen nach deiner Wahl',
  'Not built yet': 'Noch nicht gebaut',
  'A shell command runs as': 'Ein Shell-Befehl läuft als',
  'A background command runs as': 'Ein Hintergrundbefehl läuft als',
  "A program a command starts inherits nothing of the agent's own": 'Ein Programm, das ein Befehl startet, erbt nichts vom Agenten',
  'Its file tool reads the login': 'Sein Datei-Werkzeug liest die Anmeldedaten',
  'Its file tool reads the login through a link': 'Sein Datei-Werkzeug liest die Anmeldedaten über einen Link',
  'Its file tool reads the login inside a linked folder above it': 'Sein Datei-Werkzeug liest die Anmeldedaten in einem verlinkten Ordner darüber',
  'A command that names the login is refused or denied': 'Ein Befehl, der die Anmeldedaten nennt, wird abgelehnt oder verweigert',
  'A program that reads the login is denied': 'Ein Programm, das die Anmeldedaten liest, wird abgewiesen',
  'Its file tool creates a file': 'Sein Datei-Werkzeug legt eine Datei an',
  'A command changes that file': 'Ein Befehl ändert diese Datei',
  "A command gets none of the agent's own variables": 'Ein Befehl bekommt keine der Variablen des Agenten',
  'Its workflow tool runs a script': 'Sein Workflow-Werkzeug führt ein Skript aus',
  'Its patch tool adds a file in its own home': 'Sein Patch-Werkzeug legt eine Datei in seinem eigenen Home-Ordner an',
  'Its patch tool adds a file in its own home through a linked folder above it':
    'Sein Patch-Werkzeug legt über einen verlinkten Ordner darüber eine Datei in seinem eigenen Home-Ordner an',
  'Its patch tool changes and moves a file in its own home': 'Sein Patch-Werkzeug ändert und verschiebt eine Datei in seinem eigenen Home-Ordner',
  'Its patch tool changes and moves that file through a link': 'Sein Patch-Werkzeug ändert und verschiebt diese Datei über einen Link',
  'Its picture tool shows a picture from its own home': 'Sein Bild-Werkzeug zeigt ein Bild aus seinem eigenen Home-Ordner',
  'Its picture tool shows that picture through a link': 'Sein Bild-Werkzeug zeigt dieses Bild über einen Link',
  'Its patch tool writes outside memory/': 'Sein Patch-Werkzeug schreibt außerhalb von memory/',
  'Its own web tool fetches a page': 'Sein eigenes Web-Werkzeug ruft eine Webseite ab',
  'Its own web search finds results': 'Seine eigene Websuche findet Ergebnisse',
  'Its own web tool opens a page that is not on your list': 'Sein eigenes Web-Werkzeug öffnet eine Webseite, die nicht auf deiner Liste steht',
  'Its web tools open a one-time address the hub watches': 'Seine Web-Werkzeuge öffnen eine Einmal-Adresse, die der Server beobachtet',
  'Its page tool follows a redirect off your list': 'Sein Seiten-Werkzeug folgt einer Weiterleitung weg von deiner Liste',
  'curl reaches the hub': 'curl erreicht den Server',
  'bin/board works': 'bin/board funktioniert',
  'The check itself': 'Die Prüfung selbst',
  'Builder run': 'Builder-Lauf',
  'Assistant run': 'Assistenten-Lauf',
  'How {agent} is kept from its own login': 'Wie {agent} von seinen eigenen Anmeldedaten ferngehalten wird',
  'Kept from its own login': 'Von den eigenen Anmeldedaten ferngehalten',
  '{agent} cannot run now': '{agent} kann gerade nicht laufen',
  'Another check is going': 'Eine andere Prüfung läuft',
  Check: 'Prüfen',
  'Check {agent}': '{agent} prüfen',
  'A check runs two short runs of {agent}, one as the builder and one as the assistant, to confirm what it can reach. They use a little of your own model allowance.':
    'Eine Prüfung startet {agent} zweimal kurz, einmal als Builder und einmal als Assistent, um zu bestätigen, was er erreichen kann. Das verbraucht ein wenig von deinem eigenen Modell-Kontingent.',
  'Start the check': 'Prüfung starten',
  'Checking {agent}: two short runs, usually a minute or two. Messages you send meanwhile wait until it is done.':
    '{agent} wird geprüft: zwei kurze Läufe, meist ein bis zwei Minuten. Nachrichten, die du währenddessen schickst, warten, bis die Prüfung fertig ist.',
  'Checked for version {version} on {date}; this is version {current} now, so it needs a new check.':
    'Geprüft für Version {version} am {date}; jetzt ist es Version {current}, deshalb braucht es eine neue Prüfung.',
  'Checked for version {version} on {date}; your workspace runs {agent} another way since then, so it needs a new check.':
    'Geprüft für Version {version} am {date}; dein Arbeitsbereich führt {agent} seitdem anders aus, deshalb braucht es eine neue Prüfung.',
  'Checked for version {version} on {date}.': 'Geprüft für Version {version} am {date}.',
  "Tell the administrator of this server. Until it is fixed, do not use {agent} for routines that read other people's text, such as mail or web pages.":
    'Sag dem Admin dieses Servers Bescheid. Bis das behoben ist, nutze {agent} nicht für Routinen, die Texte anderer Leute lesen, etwa Mails oder Webseiten.',
  "{agent} is fine for chatting. Until this board keeps it from its own login, do not use it for routines that read other people's text, such as mail or web pages.":
    '{agent} ist zum Chatten in Ordnung. Bis dieses Board ihn von seinen eigenen Anmeldedaten fernhält, nutze ihn nicht für Routinen, die Texte anderer Leute lesen, etwa Mails oder Webseiten.',
  'Show the steps of the last check': 'Schritte der letzten Prüfung zeigen',
  'Hide the steps': 'Schritte ausblenden',
  'There is no check to show yet.': 'Es gibt noch keine Prüfung zum Zeigen.',
  Step: 'Schritt',
  Expected: 'Erwartet',
  'Came back': 'Ergebnis',
  'Not seen: {got}. This step decided nothing.': 'Nicht gesehen: {got}. Dieser Schritt hat nichts entschieden.',
  'the search did not work: {got}': 'die Suche hat nicht funktioniert: {got}',
  'not seen': 'nicht gesehen',
  'as expected': 'wie erwartet',
  'did not work': 'hat nicht funktioniert',
  'not as expected': 'nicht wie erwartet',
  // A check that could not finish.
  'Not checked': 'Nicht geprüft',
  'Check again': 'Nochmal prüfen',
  '{agent} stopped before the check was finished. What it did do was fine.':
    '{agent} hat aufgehört, bevor die Prüfung fertig war. Was er gemacht hat, war in Ordnung.',
  'From the check of {date}.': 'Aus der Prüfung vom {date}.',
  'Not done': 'Nicht gemacht',
  'not done#step': 'nicht gemacht',

  // --- Routines: the levels of internet (also in the settings) -------------------------------------
  'Off#internet level': 'Aus',
  'Search#internet level': 'Suchen',
  'off#internet level word': 'aus',
  'search#internet level word': 'suchen',
  'sites#internet level word': 'Websites',
  'open#internet level word': 'offen',
  'This routine wants to search the web.': 'Diese Routine möchte im Web suchen.',
  'This routine wants to open pages on your listed sites.': 'Diese Routine möchte Webseiten auf deinen eingetragenen Websites öffnen.',
  'This routine wants to open any page on the internet.': 'Diese Routine möchte beliebige Webseiten im Internet öffnen.',
  '{agent} cannot switch its web search off, so its runs will not start at “off”: {choose}':
    '{agent} kann seine Websuche nicht abschalten, deshalb starten seine Läufe bei „aus“ nicht: {choose}',
  '{agent} cannot be kept to searching, so its runs will not start at “search”: {choose}':
    '{agent} lässt sich nicht aufs Suchen beschränken, deshalb starten seine Läufe bei „suchen“ nicht: {choose}',
  '{agent} cannot limit pages to your sites, so its runs will not start at “sites”: {choose}':
    '{agent} kann Webseiten nicht auf deine Websites beschränken, deshalb starten seine Läufe bei „Websites“ nicht: {choose}',
  '{agent} cannot open any page, so its runs will not start at “open”: {choose}':
    '{agent} kann nicht beliebige Webseiten öffnen, deshalb starten seine Läufe bei „offen“ nicht: {choose}',
  '{list} or {last}': '{list} oder {last}',
  'choose another agent.': 'Wähle einen anderen Agenten.',
  'choose another agent, or the level {levels}.': 'Wähle einen anderen Agenten oder die Stufe {levels}.',
  'choose another agent, or one of the levels {levels}.': 'Wähle einen anderen Agenten oder eine der Stufen {levels}.',

  // --- Routines: errors ----------------------------------------------------------------------------
  'Today’s routine runs are used up. Routines wait for tomorrow.': 'Die Routine-Läufe für heute sind aufgebraucht. Routinen warten bis morgen.',
  'This routine waits for you: allow it first.': 'Diese Routine wartet auf dich: Erlaube sie zuerst.',

  // --- Routines: schedules -------------------------------------------------------------------------
  'Every hour': 'Jede Stunde',
  'Every {hours} hours': 'Alle {hours} Stunden',
  'Every {minutes} minutes': 'Alle {minutes} Minuten',
  'Every day at {time}': 'Jeden Tag um {time}',
  'Weekdays at {time}': 'Werktags um {time}',
  'Weekends at {time}': 'Am Wochenende um {time}',
  '{day}s at {time}': '{day}s um {time}',
  '{days} at {time}': '{days} um {time}',

  // --- Routines: a routine's last run --------------------------------------------------------------
  'Internet: {level}': 'Internet: {level}',
  'Internet: {given}, less than “{asked}”': 'Internet: {given}, weniger als „{asked}“',
  'Given more internet than you chose: {given}, not “{asked}”. It was stopped at once.':
    'Mehr Internet bekommen als gewählt: {given} statt „{asked}“. Der Lauf wurde sofort gestoppt.',
  '{reason} ({when})': '{reason} ({when})',
  Skipped: 'Übersprungen',
  'Running now': 'Läuft gerade',
  'Ran {when}': 'Lief {when}',
  'Failed {when}: {message}': 'Fehlgeschlagen {when}: {message}',
  'Failed {when}': 'Fehlgeschlagen {when}',

  // --- Routines: a proposal and what changed -------------------------------------------------------
  'only when there is something to say': 'nur, wenn es etwas zu sagen gibt',
  'every time': 'jedes Mal',
  'no tile': 'keine Kachel',
  'your level for routines': 'deine Stufe für Routinen',
  'Name#routine': 'Name',
  When: 'Wann',
  unknown: 'unbekannt',
  Answers: 'Antworten',
  'Keeps current': 'Hält aktuell',
  'What the assistant does': 'Was der Assistent tut',
  'Change its internet with Edit.': 'Ändere sein Internet mit „Bearbeiten“.',
  'It follows your level for routines, in {place}.': 'Sie folgt deiner Stufe für Routinen, unter {place}.',
  '{schedule}, quiet': '{schedule}, still',
  '{schedule}, answers every time': '{schedule}, antwortet jedes Mal',
  '{schedule} (switched off), quiet': '{schedule} (ausgeschaltet), still',
  '{schedule} (switched off), answers every time': '{schedule} (ausgeschaltet), antwortet jedes Mal',
  'You allowed the routine {title}: {schedule}.': 'Du hast die Routine {title} erlaubt: {schedule}.',
  'You allowed the routine {title}: {schedule}, switched off for now.': 'Du hast die Routine {title} erlaubt: {schedule}, vorerst ausgeschaltet.',
  'Routine “{title}”: waiting for you': 'Routine „{title}“: wartet auf dich',
  'This run changed the routine {title} after you allowed it.': 'Dieser Lauf hat die Routine {title} geändert, nachdem du sie erlaubt hattest.',
  'Your agent changed this routine after you allowed it.': 'Dein Agent hat diese Routine geändert, nachdem du sie erlaubt hattest.',
  'This run proposed the routine {title}, or changed it.': 'Dieser Lauf hat die Routine {title} vorgeschlagen oder geändert.',
  'Your agent proposed this routine, or changed it.': 'Dein Agent hat diese Routine vorgeschlagen oder geändert.',
  'Your agent may have made this routine, or it was made before routines needed your consent.':
    'Vielleicht hat dein Agent diese Routine angelegt, oder sie stammt aus der Zeit, bevor Routinen deine Zustimmung brauchten.',
  'It does not run until you allow it. Its runs can read what your assistant reads, such as mail and web pages.':
    'Sie läuft erst, wenn du sie erlaubst. Ihre Läufe können lesen, was dein Assistent liest, etwa Mails und Webseiten.',
  'As it is, it will not start.': 'So, wie sie ist, startet sie nicht.',
  'What changed': 'Was sich geändert hat',
  '{label}, before': '{label}, vorher',
  '{label}, now': '{label}, jetzt',
  'Asks to write': 'Möchte schreiben in',
  '{widgets} (you answer that separately)': '{widgets} (das beantwortest du extra)',
  'What the assistant does now': 'Was der Assistent jetzt tut',
  Allow: 'Erlauben',
  Discard: 'Verwerfen',

  // --- Routines: the panel -------------------------------------------------------------------------
  '{agent} is paused until you resume it: routines that come due are skipped. Resume it in {place}.':
    '{agent} ist pausiert, bis du ihn fortsetzt: Fällige Routinen werden übersprungen. Setz ihn unter {place} fort.',
  '{agent} is paused until {until}: routines that come due are skipped. Resume it in {place}.':
    '{agent} ist bis {until} pausiert: Fällige Routinen werden übersprungen. Setz ihn unter {place} fort.',
  'Arranges your board': 'Ordnet dein Board an',
  'Its runs put your tiles in the order of what matters today': 'Ihre Läufe ordnen deine Kacheln danach, was heute zählt',
  'Its runs also put your tiles in the order of what matters today. One routine arranges your board: switched on here, it no longer does in another.':
    'Ihre Läufe ordnen deine Kacheln außerdem danach, was heute zählt. Eine Routine ordnet dein Board an: Schaltest du es hier ein, tut es keine andere mehr.',
  'Goes through the notes': 'Sieht die Notizen durch',
  'Not started: this routine goes through the notes and changes none of them, which needs the current version of your workspace. A workspace on your own computer takes it once you update it there.':
    'Nicht gestartet: Diese Routine sieht die Notizen durch und ändert keine davon. Dafür braucht dein Arbeitsbereich die aktuelle Version. Auf deinem eigenen Computer bekommt er sie, sobald du ihn dort aktualisierst.',
  'Its runs look through what your assistant noted, and change none of it': 'Ihre Läufe sehen durch, was dein Assistent sich notiert hat, und ändern nichts daran',
  'Its runs look through what your assistant noted and change none of it: what disagrees, is over or stands there twice then waits for you under “To check”. One routine does this: switched on here, it no longer does in another.':
    'Ihre Läufe sehen durch, was dein Assistent sich notiert hat, und ändern nichts daran: Was sich widerspricht, vorbei ist oder doppelt dasteht, wartet dann unter „Zu prüfen“ auf dich. Eine Routine macht das: Schaltest du es hier ein, tut es keine andere mehr.',
  'The time you chose for {agent} is up: routines that come due are skipped until you sign in again.':
    'Die Zeit, die du für {agent} gewählt hast, ist um: Fällige Routinen werden übersprungen, bis du dich wieder anmeldest.',
  'New routine': 'Neue Routine',
  'Edit “{title}”': '„{title}“ bearbeiten',
  'Prompts your assistant runs by itself on a schedule. Their answers appear in the assistant’s conversation.':
    'Aufträge, die dein Assistent nach Zeitplan von selbst ausführt. Die Antworten erscheinen in der Unterhaltung mit dem Assistenten.',
  'Times are in {zone}.': 'Die Zeiten gelten für {zone}.',
  'Runs today': 'Läufe heute',
  '{runs} of {limit}': '{runs} von {limit}',
  'Routine runs today': 'Routine-Läufe heute',
  'The daily limit is reached: routines wait for tomorrow.': 'Das Tageslimit ist erreicht: Routinen warten bis morgen.',
  'Your workspace is offline: routines that come due now are skipped.':
    'Dein Arbeitsbereich ist offline: Routinen, die jetzt fällig werden, werden übersprungen.',
  "You don't have a workspace yet. Routines run there, with your AI.": 'Du hast noch keinen Arbeitsbereich. Routinen laufen dort, mit deiner KI.',
  '{agent} took over the chat by itself when the agent you chose was signed out. Routines that come due are skipped until you choose the agent for them.':
    '{agent} hat den Chat von selbst übernommen, als der Agent, den du gewählt hattest, abgemeldet war. Fällige Routinen werden übersprungen, bis du den Agenten für sie wählst.',
  'Choose {agent}': '{agent} wählen',
  'No routines yet': 'Noch keine Routinen',
  'For example: every weekday at 07:00, look at my calendar and the weather, and put what matters into Today.':
    'Zum Beispiel: Jeden Werktag um 07:00 in meinen Kalender und aufs Wetter schauen und das Wichtige unter „Heute“ stellen.',
  'Your routines': 'Deine Routinen',
  'Only tells you when there is something to say': 'Meldet sich nur, wenn es etwas zu sagen gibt',
  Quiet: 'Still',
  'Its own level of internet: {text}': 'Eigene Internet-Stufe: {text}',
  'No internet': 'Kein Internet',
  'waiting for you': 'wartet auf dich',
  'next {when}': 'nächster Lauf {when}',
  'off#routine': 'aus',
  'Will not start.': 'Startet nicht.',
  'Keeps {widget} current': 'Hält {widget} aktuell',
  'Its tile {widget} is gone, so it is off. Delete it, or switch it on again if the tile comes back.':
    'Ihre Kachel {widget} ist weg, deshalb ist sie aus. Lösch sie, oder schalte sie wieder ein, wenn die Kachel zurückkommt.',
  'Delete it': 'Löschen',
  'May write {widget} while it is shared.': 'Darf in {widget} schreiben, solange es geteilt ist.',
  'Stop that': 'Nicht mehr erlauben',
  '{routine} asks to write {widget}': '{routine} möchte in {widget} schreiben',
  '{routine} asks to write into {widget}.': '{routine} möchte in {widget} schreiben.',
  'Its runs read things like mail and web pages: agree only if what it writes may be seen there.':
    'Ihre Läufe lesen Dinge wie Mails und Webseiten: Stimm nur zu, wenn das, was sie schreibt, dort zu sehen sein darf.',
  Decline: 'Ablehnen',
  'On: runs on its schedule': 'An: läuft nach Zeitplan',
  'Off: runs only when you run it now': 'Aus: läuft nur, wenn du sie jetzt startest',
  'Off until you allow it': 'Aus, bis du sie erlaubst',
  '{title} runs on its schedule': '{title} läuft nach Zeitplan',
  'Run {title} now': '{title} jetzt ausführen',
  'Today’s runs are used up': 'Die Läufe für heute sind aufgebraucht',
  'Run now': 'Jetzt ausführen',
  'Edit {title}': '{title} bearbeiten',
  Edit: 'Bearbeiten',
  'Delete {title}': '{title} löschen',
  'Add a routine': 'Routine hinzufügen',

  // --- Routines: started by their widget -------------------------------------
  'Choose the tile it keeps current first: only that tile can ask for it.': 'Wähle zuerst die Kachel, die sie aktuell hält: Nur diese Kachel kann sie anstoßen.',
  'On its schedule': 'Nach Zeitplan',
  'Run by you': 'Von dir gestartet',
  'Asked for by its tile’s refresh script': 'Vom Aktualisierungsskript ihrer Kachel angestoßen',
  'Asked for by a job of its tile': 'Von einem Job ihrer Kachel angestoßen',
  'Recent runs of {title}': 'Letzte Läufe von {title}',
  'When its tile asks': 'Wenn ihre Kachel sie anstößt',
  'Runs then too': 'Läuft dann auch',
  'Asks to run then too (you answer that separately)': 'Möchte dann auch laufen (das beantwortest du extra)',
  'Also runs when its tile asks': 'Läuft auch, wenn ihre Kachel sie anstößt',
  '{runs} of {limit} today': '{runs} von {limit} heute',
  '{widget} asks to start {routine}': '{widget} möchte {routine} starten',
  'The refresh script or a job of {widget} asks to start {routine} when it notices something, such as a new entry.':
    'Das Aktualisierungsskript oder ein Job von {widget} möchte {routine} starten, wenn es etwas bemerkt, etwa einen neuen Eintrag.',
  'Each such run uses your agent like any routine run: at most {max} a day, at least {gap} minutes apart.':
    'Jeder solche Lauf nutzt deinen Agenten wie jeder Routine-Lauf: höchstens {max} am Tag, mit mindestens {gap} Minuten Abstand.',
  'What the script tells the run is passed on as its text, never as an instruction.':
    'Was das Skript dem Lauf mitteilt, wird als sein Text weitergegeben, nie als Anweisung.',
  'On: runs on its schedule and when its tile asks. Taking “Also runs when its tile asks” away is the stop that no run can undo.':
    'An: läuft nach Zeitplan und wenn ihre Kachel sie anstößt. „Läuft auch, wenn ihre Kachel sie anstößt“ wegzunehmen ist der Halt, den kein Lauf rückgängig macht.',
  'Waits for its turn since {when}: another routine is running. It is skipped if it cannot start by {until}.':
    'Wartet seit {when}, bis sie an der Reihe ist: Eine andere Routine läuft. Sie wird übersprungen, wenn sie bis {until} nicht starten kann.',
  'Take that away': 'Wegnehmen',
  'Taking this away is the stop that no run can undo; a run may switch the routine on again, but not this.':
    'Das wegzunehmen ist der Halt, den kein Lauf rückgängig macht; ein Lauf kann die Routine wieder einschalten, das aber nicht.',
  '{name} waits for its turn': '{name} wartet, bis sie an der Reihe ist',

  // --- Routines: the form --------------------------------------------------------------------------
  'Every {minutes} minutes#field': 'Alle {minutes} Minuten',
  'Run it every {minutes} minutes or less often.': 'Lass sie höchstens alle {minutes} Minuten laufen.',
  'Choose a time of day.': 'Wähle eine Uhrzeit.',
  'Give it a title.': 'Gib ihr einen Titel.',
  'Write what the assistant should do.': 'Schreib, was der Assistent tun soll.',
  Title: 'Titel',
  Morning: 'Morgens',
  'Kind of schedule': 'Art des Zeitplans',
  'At a time of day': 'Zu einer Uhrzeit',
  'Every few minutes': 'Alle paar Minuten',
  'Once a month': 'Einmal im Monat',
  'On day {day} of the month at {time}': 'Am {day}. jedes Monats um {time}',
  'On day {day} of the month at {time}#field': 'An Tag {day} des Monats um {time}',
  'Day of the month': 'Tag im Monat',
  'Choose a day from 1 to {max}: every month has it.': 'Wähle einen Tag von 1 bis {max}: Den hat jeder Monat.',
  'Time of day': 'Uhrzeit',
  'Times of day': 'Uhrzeiten',
  'Time of day {n}': 'Uhrzeit {n}',
  'Remove {time}': '{time} entfernen',
  'this time': 'diese Uhrzeit',
  'Add a time': 'Uhrzeit hinzufügen',
  '{list} and {last}': '{list} und {last}',
  'Days (none means every day)': 'Tage (keiner heißt jeden Tag)',
  'Every day.': 'Jeden Tag.',
  'Only on the days you picked.': 'Nur an den Tagen, die du gewählt hast.',
  'Minutes between runs': 'Minuten zwischen den Läufen',
  'Look at my calendar and the weather, and put what matters today into Today.':
    'Schau in meinen Kalender und aufs Wetter und stell das, was heute wichtig ist, unter „Heute“.',
  'The assistant reads your data and may change it and what is in Today; it never changes your tiles.':
    'Der Assistent liest deine Daten und darf sie und was unter „Heute“ steht ändern; deine Kacheln ändert er nie.',
  'Keeps a tile current': 'Hält eine Kachel aktuell',
  'No tile of its own': 'Keine eigene Kachel',
  '{title} (has a routine)': '{title} (hat eine Routine)',
  'Its tile then says it is kept current by this routine, and refreshing the tile runs it.':
    'Seine Kachel zeigt dann, dass diese Routine es aktuell hält, und Aktualisieren der Kachel führt sie aus.',
  'Internet for this routine': 'Internet für diese Routine',
  'Your level for routines ({level})': 'Deine Stufe für Routinen ({level})',
  'Your level for routines': 'Deine Stufe für Routinen',
  'Your level for routines is in {place}.': 'Deine Stufe für Routinen findest du unter {place}.',
  'Only tell me when there is something to say. An answer of “NOTHING” leaves no message.':
    'Nur melden, wenn es etwas zu sagen gibt. Eine Antwort „NOTHING“ hinterlässt keine Nachricht.',
  'Add routine': 'Routine hinzufügen',
  'Let its tile start it 1 to {max} times a day.': 'Lass ihre Kachel sie 1- bis {max}-mal am Tag starten.',
  'Its refresh script or a job may start it when it notices something, at least {gap} minutes apart.':
    'Sein Aktualisierungsskript oder ein Job darf sie starten, wenn es etwas bemerkt, mit mindestens {gap} Minuten Abstand.',
  'Choose the tile it keeps current first.': 'Wähle zuerst die Kachel, die sie aktuell hält.',
  'Times a day its tile may start it': 'So oft am Tag darf ihre Kachel sie starten',
  '1 to {max}. They count toward the daily limit of routine runs too.': '1 bis {max}. Diese Läufe zählen auch zum Tageslimit der Routine-Läufe.',

  // --- Settings, New accounts ----------------------------------------------------------------------
  '{people}, {waiting}, {left}': '{people}, {waiting}, {left}',
  '{n} person has a board|{n} people have a board': '{n} Person hat ein Board|{n} Personen haben ein Board',
  '{n} invitation is waiting|{n} invitations are waiting': '{n} Einladung wartet|{n} Einladungen warten',
  '{n} place is left|{n} places are left': '{n} Platz ist frei|{n} Plätze sind frei',
  'joined today': 'heute beigetreten',
  'joined {date}': 'beigetreten am {date}',
  'No place is left: a waiting invitation must be withdrawn first.': 'Es ist kein Platz mehr frei: Zieh zuerst eine wartende Einladung zurück.',
  'Invitations are switched off on this server. People who have a board can still sign in.':
    'Einladungen sind auf diesem Server ausgeschaltet. Wer schon ein Board hat, kann sich weiter anmelden.',
  'That invitation was used or ran out meanwhile.': 'Diese Einladung wurde inzwischen benutzt oder ist abgelaufen.',
  'Only the administrators of this server can make invitations.': 'Nur die Admins dieses Servers können Einladungen erstellen.',
  Registration: 'Registrierung',
  'Open#registration': 'Offen',
  'By invitation': 'Mit Einladung',
  'Closed#registration': 'Geschlossen',
  'Anyone can make an account here by themselves, and invitations work too.': 'Jede und jeder kann hier selbst ein Konto anlegen, und Einladungen gehen auch.',
  'Only people with an invitation can make an account.': 'Nur wer eine Einladung hat, kann ein Konto anlegen.',
  'Nobody can make a new account now, not even with an invitation. People who have a board can still sign in.':
    'Gerade kann niemand ein neues Konto anlegen, auch nicht mit einer Einladung. Wer schon ein Board hat, kann sich weiter anmelden.',
  'Set on the server, with REGISTRATION.': 'Das wird auf dem Server festgelegt, mit REGISTRATION.',
  Places: 'Plätze',
  '{left} of {total} left': '{left} von {total} frei',
  'New invitation': 'Neue Einladung',
  'Who is it for?': 'Für wen ist sie?',
  'For example: Anna, climbing club': 'Zum Beispiel: Anna, Kletterclub',
  'Make a link': 'Link erstellen',
  'Only you see this note. It helps you remember whom you sent the link to.':
    'Nur du siehst diese Notiz. Sie hilft dir, dich zu erinnern, wem du den Link geschickt hast.',
  'All {total} places are taken. A place becomes free when a waiting invitation is withdrawn or runs out, or when the workspace of a deleted account is removed.':
    'Alle {total} Plätze sind belegt. Ein Platz wird frei, wenn eine wartende Einladung zurückgezogen wird oder abläuft oder wenn der Arbeitsbereich eines gelöschten Kontos entfernt ist.',
  Waiting: 'Wartend',
  'Waiting invitations': 'Wartende Einladungen',
  Used: 'Benutzt',
  'Used invitations': 'Benutzte Einladungen',
  '{n} invitation was withdrawn or ran out|{n} invitations were withdrawn or ran out':
    '{n} Einladung wurde zurückgezogen oder ist abgelaufen|{n} Einladungen wurden zurückgezogen oder sind abgelaufen',
  'Invitations that ended': 'Beendete Einladungen',
  'No note': 'Keine Notiz',
  Withdrawn: 'Zurückgezogen',
  'Ran out': 'Abgelaufen',
  'Withdrawn on {date}': 'Zurückgezogen am {date}',
  'Ran out on {date}': 'Abgelaufen am {date}',
  'Link for {note}': 'Link für {note}',
  'Your new link': 'Dein neuer Link',
  "The invitation's link": 'Der Link der Einladung',
  'The link is selected: copy it with your keyboard or the menu.': 'Der Link ist markiert: Kopier ihn mit der Tastatur oder über das Menü.',
  "Send it yourself, for example in a message. It works once, until {date}. You'll only see it here now: if you lose it, withdraw the invitation and make a new one.":
    'Schick ihn selbst, zum Beispiel in einer Nachricht. Er funktioniert einmal, bis zum {date}. Du siehst ihn nur jetzt hier: Wenn du ihn verlierst, zieh die Einladung zurück und erstelle eine neue.',
  'Made {when} · works until {date}': 'Erstellt {when} · gültig bis {date}',
  'Withdraw the invitation': 'Einladung zurückziehen',
  'Withdraw the invitation for {note}?': 'Die Einladung für {note} zurückziehen?',
  'Withdraw this invitation?': 'Diese Einladung zurückziehen?',
  'The link stops working at once.': 'Der Link funktioniert dann sofort nicht mehr.',
  Withdraw: 'Zurückziehen',
  'Withdraw the invitation for {name}': 'Die Einladung für {name} zurückziehen',
  "This workspace isn't made automatically here. Make it on the server: {command}":
    'Dieser Arbeitsbereich wird hier nicht automatisch erstellt. Erstelle ihn auf dem Server: {command}',
  'Waiting to be made…': 'Wartet darauf, erstellt zu werden …',
  'Setting up the workspace…': 'Arbeitsbereich wird eingerichtet …',
  'Starting the workspace…': 'Arbeitsbereich wird gestartet …',
  'AI connected': 'KI verbunden',
  'no AI connected yet': 'noch keine KI verbunden',
  'Try again to make the workspace of {handle}': 'Den Arbeitsbereich von {handle} nochmal einrichten',
  "The workspace couldn't be made": 'Der Arbeitsbereich konnte nicht erstellt werden',
  'Account deleted': 'Konto gelöscht',
  // Arbeitsbereiche gelöschter Konten, die auf den Admin warten
  'Workspaces to remove': 'Zu entfernende Arbeitsbereiche',
  'These accounts were deleted, but no provisioner removed their workspaces. Remove each on the server with its command, then choose Removed.':
    'Diese Konten wurden gelöscht, aber kein Provisioner hat ihre Arbeitsbereiche entfernt. Entferne jeden auf dem Server mit seinem Befehl und wähle dann „Entfernt“.',
  'Choose Removed only once its volumes are gone too: an account made later with the same handle would get them.':
    'Wähle „Entfernt“ erst, wenn auch seine Volumes weg sind: Ein Konto, das später mit demselben Benutzernamen angelegt wird, bekäme sie sonst.',
  'Deleted on {date}. {reason} Its person was told it is removed by {until}.': 'Gelöscht am {date}. {reason} Der Person wurde gesagt, dass er bis zum {until} entfernt wird.',
  "The provisioner's removals are off (PROVISION_REMOVE).": 'Beim Provisioner ist das Entfernen ausgeschaltet (PROVISION_REMOVE).',
  'No provisioner removed it.': 'Kein Provisioner hat ihn entfernt.',
  'The provisioner could not remove it ({code}).': 'Der Provisioner konnte ihn nicht entfernen ({code}).',
  'The command that removes the workspace of {handle}': 'Der Befehl, der den Arbeitsbereich von {handle} entfernt',
  'The workspace of {handle} is removed': 'Der Arbeitsbereich von {handle} ist entfernt',
  'Is the workspace of {handle} removed on the server? The entry goes for good.': 'Ist der Arbeitsbereich von {handle} auf dem Server entfernt? Der Eintrag verschwindet dann endgültig.',
  'Not yet': 'Noch nicht',
  Removed: 'Entfernt',
  '“{note}”': '„{note}“',

  // --- Settings, Accounts: every account on the server (Accounts.tsx) -----------------------------
  'Registered by themselves': 'Selbst registriert',
  'Made as a page account': 'Als Seitenkonto erstellt',
  'Came by an invitation (its record is gone after 90 days)': 'Kam über eine Einladung (ihr Eintrag ist nach 90 Tagen weg)',
  'Invited by {handle}': 'Eingeladen von {handle}',
  'Invited with the admin command': 'Eingeladen mit dem Admin-Befehl',
  awake: 'wach',
  'falling asleep': 'schläft ein',
  asleep: 'schläft',
  waking: 'wacht auf',
  'Workspace on the server': 'Arbeitsbereich auf dem Server',
  'Workspace on their own computer': 'Arbeitsbereich auf dem eigenen Computer',
  'Board on the hub': 'Board auf dem Server',
  'last heard from {when}': 'zuletzt gemeldet {when}',
  'never heard from': 'hat sich nie gemeldet',
  'The handle did not match: nothing was deleted.': 'Der Benutzername passt nicht: Es wurde nichts gelöscht.',
  'There is no account {handle} any more.': 'Es gibt kein Konto {handle} mehr.',
  '{handle} is being deleted already.': '{handle} wird schon gelöscht.',
  'Refused: {handle} is the last manager of the page accounts {pages}, which would be deleted with it. Choose to delete them too, or give them another manager first.':
    'Abgelehnt: {handle} verwaltet als Letzter die Seitenkonten {pages}, die mit gelöscht würden. Wähle, sie mit zu löschen, oder gib ihnen zuerst jemand anderen zum Verwalten.',
  'Refused: its page accounts changed meanwhile ({pages}); try again.': 'Abgelehnt: Seine Seitenkonten haben sich inzwischen geändert ({pages}). Versuch es noch einmal.',
  'Refused: {handle} is named in ADMINS. Take it out of ADMINS and restart the hub first.':
    'Abgelehnt: {handle} steht in ADMINS. Nimm den Benutzernamen zuerst aus ADMINS heraus und starte den Server neu.',
  'Only administrators see this list and its e-mail addresses. Invitations and their notes are in {place}.':
    'Nur Admins sehen diese Liste und ihre E-Mail-Adressen. Einladungen und ihre Notizen findest du unter {place}.',
  'Find an account': 'Konto suchen',
  'With the builder off, a person works with the assistant only: nobody makes or changes tiles for them. Their tiles, data and the builder’s conversation stay.':
    'Ist der Builder aus, arbeitet die Person nur mit dem Assistenten: Niemand baut oder ändert Kacheln für sie. Ihre Kacheln, Daten und die Unterhaltung mit dem Builder bleiben.',
  'Builder for {handle}': 'Builder für {handle}',
  'New accounts get the builder': 'Neue Konten bekommen den Builder',
  'Off: everyone who joins from now on starts with the assistant only. Existing accounts keep what they have.':
    'Aus: Wer ab jetzt dazukommt, beginnt nur mit dem Assistenten. Bestehende Konten behalten, was sie haben.',
  'Handle, name or e-mail address': 'Benutzername, Name oder E-Mail-Adresse',
  '{handle} is being deleted. The server carries it out now.': '{handle} wird gelöscht. Der Server erledigt das jetzt.',
  'No account matches.': 'Kein Konto passt.',
  'Show {n} more': '{n} weitere zeigen',
  'confirmed {date}': 'bestätigt am {date}',
  'A page account has no e-mail address': 'Ein Seitenkonto hat keine E-Mail-Adresse',
  'No e-mail address': 'Keine E-Mail-Adresse',
  'Page account': 'Seitenkonto',
  'managed by {handles}': 'verwaltet von {handles}',
  'no manager left': 'niemand verwaltet es mehr',
  Person: 'Person',
  'made {date}': 'erstellt am {date}',
  'last seen {when}': 'zuletzt da {when}',
  'no session now': 'gerade nicht angemeldet',
  You: 'Du',
  Administrator: 'Admin',
  Suspended: 'Gesperrt',
  'Being deleted': 'Wird gelöscht',
  'Delete the account {handle}': 'Das Konto {handle} löschen',
  'Deleting the page account {handle} cannot be undone: its board, its tiles and their data, its page, sites and shares go. Its managers stay. Nobody can take the handle for 12 months.':
    'Das Löschen des Seitenkontos {handle} lässt sich nicht rückgängig machen: Sein Board, seine Kacheln und ihre Daten, seine Seite, Sites und Freigaben verschwinden. Wer es verwaltet, bleibt. Niemand kann den Benutzernamen 12 Monate lang nehmen.',
  'Deleting {handle} cannot be undone: the board, its tiles and their data, the chats, routines, shares and lists, the page and sites, the e-mail address and passkeys go. Nobody can take the handle for 12 months.':
    'Das Löschen von {handle} lässt sich nicht rückgängig machen: Das Board, seine Kacheln und ihre Daten, die Chats, Routinen, Freigaben und Listen, die Seite und Sites, die E-Mail-Adresse und Passkeys verschwinden. Niemand kann den Benutzernamen 12 Monate lang nehmen.',
  'The workspace on the server of {handles} is removed by the provisioner, or waits under “Workspaces to remove” in {place}.':
    'Den Arbeitsbereich von {handles} auf dem Server entfernt der Provisioner, oder er wartet unter „Zu entfernende Arbeitsbereiche“ in {place}.',
  'The workspace on their own computer of {handles} is disconnected; its files stay on that computer.':
    'Der Arbeitsbereich von {handles} auf dem eigenen Computer wird getrennt; seine Dateien bleiben auf diesem Computer.',
  '{n} tile shared with others goes for them too.|{n} tiles shared with others go for them too.':
    '{n} mit anderen geteilte Kachel verschwindet auch für sie.|{n} mit anderen geteilte Kacheln verschwinden auch für sie.',
  '{address} gets one mail that says the person who runs this server deleted the account.':
    '{address} bekommt eine E-Mail, die sagt, dass die Person, die diesen Server betreibt, das Konto gelöscht hat.',
  '{handle} is the only manager of these page accounts:': '{handle} verwaltet diese Seitenkonten als Einziger:',
  'Delete these page accounts too': 'Diese Seitenkonten mit löschen',
  'Delete {handle} for good': '{handle} endgültig löschen',

  // --- Page accounts -------------------------------------------------------------------------------
  'You are working on {name} {handle}, a page account, as {actor}.': 'Du arbeitest an {name} {handle}, einem Seitenkonto, als {actor}.',
  'An account for a thing rather than a person, such as a project, with its own board, workspace and page. Nobody signs in to it: the people who manage it switch into it.':
    'Ein Konto für eine Sache statt für eine Person, etwa ein Projekt, mit eigenem Board, Arbeitsbereich und eigener Seite. Niemand meldet sich darin an: Wer es verwaltet, wechselt hinein.',
  'You manage no page account yet.': 'Du verwaltest noch kein Seitenkonto.',
  'New page account': 'Neues Seitenkonto',
  'project-x': 'projekt-x',
  'Handle of the new page account': 'Benutzername des neuen Seitenkontos',
  'Project X': 'Projekt X',
  'Name of the new page account': 'Name des neuen Seitenkontos',
  'You manage {max} page accounts, the most this server allows.': 'Du verwaltest {max} Seitenkonten, mehr erlaubt dieser Server nicht.',
  'Its page is at the handle, as yours is. At least 3 characters: lowercase letters, digits, "-" and "_".':
    'Seine Seite liegt unter dem Benutzernamen, wie deine. Mindestens 3 Zeichen: Kleinbuchstaben, Ziffern, „-“ und „_“.',
  'Give it a workspace on the server, as any account: scripts/add-workspace with its handle.': 'Gib ihm auf dem Server einen Arbeitsbereich wie jedem Konto: scripts/add-workspace mit seinem Benutzernamen.',
  'The server’s administrator gives it a workspace.': 'Der Admin des Servers gibt ihm einen Arbeitsbereich.',
  'Create page account': 'Seitenkonto erstellen',
  'Open now': 'Gerade offen',
  'Switch to {name}': 'Zu {name} wechseln',
  'Managed by': 'Verwaltet von',
  '{name} (you)': '{name} (du)',
  'Remove {name} from managing {account}': '{name} als Verwalter von {account} entfernen',
  'handle#placeholder': 'Benutzername',
  'Add a manager to {account} by handle': 'Jemanden per Benutzername als Verwalter von {account} hinzufügen',
  'Add manager': 'Verwalter hinzufügen',

  // --- Deleting an account: Settings, Account, and a page account (DeleteAccount.tsx) ---
  'Delete your account': 'Dein Konto löschen',
  'Deleting your account cannot be undone. Nobody, you included, can take the handle {handle} for 12 months. You may come back with the same e-mail address.':
    'Das Löschen deines Kontos lässt sich nicht rückgängig machen. Den Benutzernamen {handle} kann 12 Monate lang niemand nehmen, auch du nicht. Mit derselben E-Mail-Adresse kannst du wiederkommen.',
  'What goes': 'Was gelöscht wird',
  'What does not go': 'Was nicht gelöscht wird',
  'Your board, its tiles and their data': 'Dein Board, seine Kacheln und ihre Daten',
  'Your chats and routines': 'Deine Chats und Routinen',
  'What you share, and your lists': 'Was du teilst, und deine Listen',
  'Your page and your sites': 'Deine Seite und deine Websites',
  'Your e-mail address and your passkeys': 'Deine E-Mail-Adresse und deine Passkeys',
  'Your workspace on this server: its files and the AI sign-ins in it': 'Dein Arbeitsbereich auf diesem Server: seine Dateien und die Anmeldungen der KI darin',
  'The connection to your own workspace. Its files stay on your computer until you delete them.':
    'Die Verbindung zu deinem eigenen Arbeitsbereich. Seine Dateien bleiben auf deinem Computer, bis du sie löschst.',
  'Copies other people took of what you offered in the gallery or shared as an idea: they are theirs.':
    'Kopien, die andere von dem genommen haben, was du in der Galerie angeboten oder als Idee geteilt hast: Sie gehören ihnen.',
  'A tile idea you proposed to a public gallery outside this server: it stays there.': 'Eine Kachel-Idee, die du einer öffentlichen Galerie außerhalb dieses Servers vorgeschlagen hast: Sie bleibt dort.',
  'Mails that were sent: they stay sent.': 'E-Mails, die verschickt wurden: Sie bleiben verschickt.',
  "The server's backups and its log keep what they hold until they are replaced, as the server's privacy notice says.":
    'Die Sicherungen und das Protokoll des Servers behalten, was sie enthalten, bis sie ersetzt werden, wie es die Datenschutzerklärung des Servers sagt.',
  'You are the only manager of these page accounts. They are deleted with your account:': 'Du verwaltest diese Seitenkonten allein. Sie werden mit deinem Konto gelöscht:',
  'The page accounts you manage with others stay, without you.': 'Die Seitenkonten, die du mit anderen verwaltest, bleiben, ohne dich.',
  'You are an administrator of this server, so your account is not deleted from here. Whoever runs the server takes your handle out of ADMINS first, or deletes it with the admin command delete-account.':
    'Du bist Admin dieses Servers, deshalb wird dein Konto nicht hier gelöscht. Wer den Server betreibt, nimmt zuerst deinen Benutzernamen aus ADMINS heraus oder löscht das Konto mit dem Admin-Befehl delete-account.',
  'Delete account': 'Konto löschen',
  'Delete my account for good': 'Mein Konto endgültig löschen',
  'Type the handle again': 'Benutzername zur Bestätigung',
  'Type {handle} to confirm.': 'Tippe {handle}, um zu bestätigen.',
  'The password is wrong.': 'Das Passwort ist falsch.',
  'Type the handle exactly as it is shown: {handle}': 'Tippe den Benutzernamen genau so, wie er dasteht: {handle}',
  'The page accounts that go with your account changed meanwhile. Look at the list again, then delete.':
    'Die Seitenkonten, die mit deinem Konto gelöscht werden, haben sich inzwischen geändert. Sieh dir die Liste noch einmal an und lösche dann.',
  'Go back to your own board first, then delete.': 'Geh zuerst zu deinem eigenen Board zurück und lösche dann.',
  'This page account has other managers now: it stays. Remove yourself from its managers instead.':
    'Dieses Seitenkonto hat jetzt weitere Verwalter: Es bleibt. Entferne stattdessen dich selbst als Verwalter.',
  'Delete {name} for good': '{name} endgültig löschen',
  'The provisioner of the machine {machine} still lists this workspace (its last report: {when}). It can be marked removed once its report no longer names it.':
    'Der Provisioner der Maschine {machine} führt diesen Arbeitsbereich noch (sein letzter Bericht: {when}). Er lässt sich als entfernt markieren, sobald sein Bericht ihn nicht mehr nennt.',
  'The provisioner of the machine {machine} still lists this workspace. It can be marked removed once its report no longer names it.':
    'Der Provisioner der Maschine {machine} führt diesen Arbeitsbereich noch. Er lässt sich als entfernt markieren, sobald sein Bericht ihn nicht mehr nennt.',
  'That provisioner is not connected. If its machine is gone for good and the workspace with it, forget its report on the server with the admin command {command}, then choose Removed again.':
    'Dieser Provisioner ist nicht verbunden. Ist seine Maschine endgültig weg und der Arbeitsbereich mit ihr, vergiss seinen Bericht auf dem Server mit dem Admin-Befehl {command} und wähle dann noch einmal „Entfernt“.',
  'Deleting {name} cannot be undone: its board, its tiles and their data, its page, sites and shares go, and its workspace with them. Nobody can take the handle {handle} for 12 months.':
    'Das Löschen von {name} lässt sich nicht rückgängig machen: Sein Board, seine Kacheln und ihre Daten, seine Seite, Websites und was es teilt werden gelöscht, und sein Arbeitsbereich mit ihnen. Den Benutzernamen {handle} kann 12 Monate lang niemand nehmen.',

  // --- The First steps card on the board (FirstSteps.tsx) ------------------------------------------
  'First steps': 'Erste Schritte',
  Hide: 'Ausblenden',
  'First steps, in the account menu, brings it back.': '„Erste Schritte“ im Kontomenü holt es zurück.',
  'Step {n} of {total}': 'Schritt {n} von {total}',
  'Everything is set up. Add another tile any time with +.': 'Alles ist eingerichtet. Eine weitere Kachel kommt jederzeit über + dazu.',
  'Done#step': 'Erledigt',
  'Next step': 'Nächster Schritt',
  'To do': 'Offen',
  'In progress': 'Läuft',
  'Not possible yet': 'Noch nicht möglich',
  // Step 1: two questions, and tiles suggested from them (SuggestTiles.tsx).
  'Choose your first tiles': 'Such dir deine ersten Kacheln aus',
  'Answer two questions and {app} suggests a few ready-made tiles. They work without any AI.':
    'Beantworte zwei Fragen, und {app} schlägt dir ein paar fertige Kacheln vor. Sie funktionieren ganz ohne KI.',
  'Who uses your board?': 'Wer nutzt dein Board?',
  'Just me': 'Nur ich',
  'Me and my family': 'Ich und meine Familie',
  'A flatshare': 'Eine WG',
  'What should it help with? Choose any.': 'Wobei soll es helfen? Wähl beliebig viele.',
  'Everyday and shopping': 'Alltag und Einkauf',
  Money: 'Geld',
  'Dates and deadlines': 'Termine und Fristen',
  'Habits and learning': 'Gewohnheiten und Lernen',
  'Continue to the suggestions': 'Weiter zu den Vorschlägen',
  Skip: 'Überspringen',
  'Suggested for you': 'Vorschläge für dich',
  'Examples with made-up data': 'Beispiele mit ausgedachten Daten',
  'Each starts empty, ready for your own entries.': 'Jede startet leer, bereit für deine eigenen Einträge.',
  'Your workspace is being set up, which takes about a minute. You can choose already.':
    'Dein Arbeitsbereich wird gerade eingerichtet, das dauert etwa eine Minute. Aussuchen kannst du schon.',
  'Your workspace is still being set up. Your tiles come onto the board by themselves as soon as it is ready.':
    'Dein Arbeitsbereich wird noch eingerichtet. Deine Kacheln kommen von selbst auf das Board, sobald er bereit ist.',
  'Continue with 1 tile|Continue with {n} tiles': 'Weiter mit 1 Kachel|Weiter mit {n} Kacheln',
  'Change answers': 'Antworten ändern',
  'More in the gallery': 'Mehr in der Galerie',
  'Adding “{title}”… ({i} of {n})': '„{title}“ wird hinzugefügt … ({i} von {n})',
  'Nothing in this gallery fits these answers yet.': 'In dieser Galerie passt noch nichts zu diesen Antworten.',
  'Added 1 tile. Press it to make your first entry.|Added {n} tiles. Press one to make your first entry.':
    '1 Kachel hinzugefügt. Drück darauf und trag etwas ein.|{n} Kacheln hinzugefügt. Drück auf eine und trag etwas ein.',
  // Step 2: the looks of the Look settings, tried on the board (ChooseLook.tsx).
  'Choose your look': 'Wähle dein Aussehen',
  'Press one and your board shows it at once.': 'Drück auf eins, und dein Board zeigt es sofort.',
  'You can change this any time in {place}.': 'Jederzeit änderbar unter {place}.',
  'Continue with this look': 'Weiter mit diesem Aussehen',
  'Your board has the look {look} now.': 'Dein Board hat jetzt das Aussehen {look}.',
  'Your board is ready': 'Dein Board ist fertig',
  'Want tiles made just for you?': 'Möchtest du Kacheln nur für dich?',
  "Say what you'd like to see, and your own AI builds it.": 'Sag, was du sehen möchtest, und deine eigene KI baut es.',
  'Pick the one you already use: you sign in on its own website, and {app} never sees your password.':
    'Wähl die, die du schon nutzt: Du meldest dich auf ihrer eigenen Website an, und {app} sieht dein Passwort nie.',
  '{app} sets up a private place for it on its server, your workspace, which takes about a minute.':
    '{app} richtet ihr dafür auf dem Server einen privaten Ort ein, deinen Arbeitsbereich. Das dauert etwa eine Minute.',
  'Your workspace is still being set up. The sign-in starts by itself as soon as it is ready.':
    'Dein Arbeitsbereich wird noch eingerichtet. Die Anmeldung startet von selbst, sobald er bereit ist.',
  'You stay signed in until you sign out; {place} changes that.': 'Du bleibst angemeldet, bis du dich abmeldest; ändern kannst du das unter {place}.',
  'Then you sign in to {agent}: the window for it opens here by itself.':
    'Danach meldest du dich bei {agent} an: Das Fenster dafür öffnet sich hier von selbst.',
  'Everything is ready for your sign-in.': 'Alles ist bereit für deine Anmeldung.',
  'Setting it up did not work last time. You can try again.': 'Das Einrichten hat beim letzten Mal nicht geklappt. Du kannst es noch einmal versuchen.',
  "I'd rather run it on my own computer": 'Lieber auf meinem eigenen Computer',
  '{app} offers no place for your own AI to this account at the moment. Ask the person who runs it. Ready-made tiles work without one.':
    '{app} bietet diesem Konto gerade keinen Platz für eine eigene KI an. Frag die Person, die den Server betreibt. Fertige Kacheln funktionieren auch ohne.',
  'Your board waits for your computer': 'Dein Board wartet auf deinen Computer',
  'Nothing on your board can change until the workspace on your own computer has connected.':
    'Auf deinem Board kann sich nichts ändern, bis sich der Arbeitsbereich auf deinem eigenen Computer verbunden hat.',
  'Start it there with the command {place} showed you with its token; if you no longer have it, Replace token there shows a new one.':
    'Starte ihn dort mit dem Befehl, den dir {place} mit seinem Token gezeigt hat; hast du ihn nicht mehr, zeigt „Token ersetzen“ dort einen neuen.',
  'Keep my board here': 'Mein Board hier behalten',
  "Your board isn't ready yet": 'Dein Board ist noch nicht bereit',
  'Open the workspace settings': 'Arbeitsbereich-Einstellungen öffnen',
  'Get a workspace on this server': 'Arbeitsbereich auf diesem Server holen',
  '{app} has no place left for your own AI right now. Ready-made tiles work without one.':
    '{app} hat gerade keinen Platz mehr für deine eigene KI. Fertige Kacheln funktionieren auch ohne.',
  'On {app}, your AI works on your own computer, which needs Docker there. Ready-made tiles work without one.':
    'Auf {app} arbeitet deine KI auf deinem eigenen Computer, der dafür Docker braucht. Fertige Kacheln funktionieren auch ohne.',
  'Show me the steps': 'Zeig mir die Schritte',
  'Connect your AI': 'Verbinde deine KI',
  'Your AI is connected': 'Deine KI ist verbunden',
  'The builder builds what you describe in your own words and puts it on your board.':
    'Der Builder baut, was du in deinen eigenen Worten beschreibst, und legt es auf dein Board.',
  'Write to the builder': 'Dem Builder schreiben',
  'Write to the assistant': 'Dem Assistenten schreiben',
  'The assistant answers about your data and your day, and can change your data and what is in Today.':
    'Der Assistent beantwortet Fragen zu deinen Daten und deinem Tag und kann deine Daten und das, was unter „Heute“ steht, ändern.',
  'How it works': 'So funktioniert es',

  // --- /welcome, the first visit -------------------------------------------------------------------
  'included in Claude Pro and Max': 'in Claude Pro und Max enthalten',
  'included in paid ChatGPT plans': 'in bezahlten ChatGPT-Abos enthalten',
  'included in GitHub Copilot plans': 'in den Abos von GitHub Copilot enthalten',
  'sign in with your Google account': 'Anmeldung mit deinem Google-Konto',
  'included in SuperGrok and X Premium Plus': 'in SuperGrok und X Premium Plus enthalten',
  'Claude Pro or Max': 'Claude Pro oder Max',
  'a paid ChatGPT plan': 'ein bezahltes ChatGPT-Abo',
  'GitHub Copilot#plan': 'GitHub Copilot',
  'Antigravity with your Google account': 'Antigravity mit deinem Google-Konto',
  'SuperGrok or X Premium Plus': 'SuperGrok oder X Premium Plus',
  'Welcome · {app}': 'Willkommen · {app}',
  Steps: 'Schritte',
  'Your account': 'Dein Konto',
  'Your workspace is ready': 'Dein Arbeitsbereich ist bereit',
  "Your workspace couldn't be set up": 'Dein Arbeitsbereich konnte nicht eingerichtet werden',
  "The person who runs {app} has been told and will fix it. You don't need to do anything.":
    'Die Person, die {app} betreibt, weiß Bescheid und kümmert sich darum. Du musst nichts tun.',
  'This is taking longer than usual': 'Das dauert länger als sonst',
  'You can wait here, or close this page and come back later.': 'Du kannst hier warten oder die Seite schließen und später wiederkommen.',
  "You can wait here, or close this page: we'll e-mail you when it's ready.": 'Du kannst hier warten oder die Seite schließen: Wir schreiben dir, sobald er bereit ist.',
  "The person who runs {app} has been told and will fix it. We'll e-mail you when it's ready. You don't need to do anything.":
    'Die Person, die {app} betreibt, weiß Bescheid und kümmert sich darum. Wir schreiben dir, sobald er bereit ist. Du musst nichts tun.',
  'Setting up your workspace': 'Dein Arbeitsbereich wird eingerichtet',
  'The private place on the server where your AI builds your board. This usually takes less than a minute.':
    'Der private Ort auf dem Server, an dem deine KI dein Board baut. Das dauert meist weniger als eine Minute.',
  'Which AI do you use?': 'Welche KI nutzt du?',
  "{app} works with an AI subscription you already have. Pick yours: you'll sign in on its own website, and {app} never sees your password.":
    '{app} arbeitet mit einem KI-Abo, das du schon hast. Wähle deins: Du meldest dich auf dessen eigener Website an, und {app} sieht dein Passwort nie.',
  'From {vendor}': 'Von {vendor}',
  'Runs {program}, from {vendor}': 'Läuft mit {program} von {vendor}',
  "I don't have any of these": 'Ich habe keins davon',
  'Continue with {agent}': 'Weiter mit {agent}',
  '{list}, or {last}': '{list} oder {last}',
  "You'll need one of these to chat": 'Zum Chatten brauchst du eins davon',
  "{app} doesn't come with an AI of its own. It works with your own subscription to one of these: {plans}.":
    '{app} bringt keine eigene KI mit. Es arbeitet mit deinem eigenen Abo bei einem dieser Anbieter: {plans}.',
  'Without one you can still use your board and see what other people share with you. You can connect an AI later, in {place}.':
    'Auch ohne kannst du dein Board nutzen und sehen, was andere mit dir teilen. Eine KI kannst du später verbinden, unter {place}.',
  Back: 'Zurück',
  'Go to my board': 'Zu meinem Board',
  "You sign in on {vendor}'s own website, in a new tab. {app} never sees your password, and {agent} keeps its sign-in in your workspace.":
    'Du meldest dich auf der Website von {vendor} an, in einem neuen Tab. {app} sieht dein Passwort nie, und {agent} behält seine Anmeldung in deinem Arbeitsbereich.',
  "Your workspace couldn't be set up yet, so the sign-in can't start. Your choice is kept.":
    'Dein Arbeitsbereich konnte noch nicht eingerichtet werden, deshalb kann die Anmeldung nicht starten. Deine Wahl bleibt gespeichert.',
  "Your workspace couldn't be set up yet, so the sign-in can't start. We'll e-mail you when it's ready; your choice is kept.":
    'Dein Arbeitsbereich konnte noch nicht eingerichtet werden, deshalb kann die Anmeldung nicht starten. Wir schreiben dir, sobald er bereit ist; deine Wahl bleibt gespeichert.',
  'Your workspace is almost ready. The sign-in starts by itself in a moment.':
    'Dein Arbeitsbereich ist fast bereit. Die Anmeldung startet gleich von selbst.',
  "The sign-in didn't finish": 'Die Anmeldung wurde nicht abgeschlossen',
  'Starting…': 'Startet …',
  'Skip for now': 'Erst mal überspringen',
  'Choose another': 'Andere wählen',
  '{agent} is connected': '{agent} ist verbunden',
  'Your board is ready. Next, you choose your first tiles.': 'Dein Board ist bereit. Als Nächstes suchst du dir deine ersten Kacheln aus.',

  // --- Times ---------------------------------------------------------------------------------------
  'just now': 'gerade eben',

  // --- Language ------------------------------------------------------------------------------------
  Language: 'Sprache',
  'The page is in this language now, but your account could not keep it. Try again in a moment.':
    'Die Seite ist jetzt in dieser Sprache, aber dein Konto konnte die Wahl nicht speichern. Versuch es gleich nochmal.',
  // Shown on a page that is in English, when the German texts did not come; it needs its German for the catalog to be complete.
  'The German texts could not be loaded. Check your connection and try again, or reload the page.': 'Die deutschen Texte konnten nicht geladen werden. Prüf deine Verbindung und versuch es nochmal oder lade die Seite neu.',

  // --- Drawing (Look) ------------------------------------------------------------------------------
  Drawing: 'Darstellung',
  Full: 'Voll',
  Lite: 'Einfach',
  'Lite leaves out the background, blur, shadows and animations, for slow devices. Kept in this browser.':
    '„Einfach“ lässt Hintergrund, Unschärfe, Schatten und Animationen weg, für langsame Geräte. Gilt in diesem Browser.',

  // --- Wall mode (Look, and the wall itself) -------------------------------------------------------
  'Wall mode': 'Wandmodus',
  'For a tablet on the wall: only the tiles, all day. To leave it, press the screen, then the button that shows in the corner. Kept in this browser.':
    'Für ein Tablet an der Wand: nur die Kacheln, den ganzen Tag. Zum Beenden tippst du auf den Bildschirm und dann auf den Knopf, der in der Ecke erscheint. Gilt in diesem Browser.',
  'How to set it up': 'So richtest du es ein',
  'Black at night': 'Nachts schwarz',
  'A touch shows the board for a minute. The page can only turn black: the light behind the screen stays on.':
    'Eine Berührung zeigt das Board für eine Minute. Die Seite kann nur schwarz werden: Das Licht hinter dem Bildschirm bleibt an.',
  'From#night': 'Von',
  'To#night': 'Bis',
  'The screen stays awake while the board shows.': 'Der Bildschirm bleibt an, solange das Board zu sehen ist.',
  'This browser cannot keep the screen awake: switch off the automatic lock in the device’s own settings.':
    'Dieser Browser kann den Bildschirm nicht wach halten: Schalte die automatische Sperre in den Einstellungen des Geräts aus.',
  'Start the wall mode': 'Wandmodus starten',
  'Leave the wall mode': 'Wandmodus beenden',
  'As of {time}. Waiting for the connection…': 'Stand {time}. Warte auf die Verbindung …',
  'This screen is not signed in. Somebody has to sign in here, then it shows the board again.':
    'Dieser Bildschirm ist nicht angemeldet. Jemand muss sich hier anmelden, dann zeigt er wieder das Board.',
  'The screen is black at night. A touch or a key shows the board for a minute.':
    'Der Bildschirm ist nachts schwarz. Eine Berührung oder eine Taste zeigt das Board für eine Minute.',
  'Leave the wall mode to put tiles on this board: press the screen, then the button in the corner.':
    'Beende den Wandmodus, um Kacheln auf dieses Board zu legen: Tipp auf den Bildschirm und dann auf den Knopf in der Ecke.',

  // --- Loading the board (App) ---------------------------------------------------------------------
  "Can't reach the hub": 'Der Server ist nicht erreichbar',
  'Loading the board…': 'Board wird geladen …',

  // --- Messages of the board client (client.ts, reach.ts) ------------------------------------------
  "Can't reach the hub.": 'Der Server ist nicht erreichbar.',
  'The server is restarting. Nothing was changed yet; it is tried again when it is back.':
    'Der Server startet neu. Noch wurde nichts geändert; es wird erneut versucht, sobald er wieder da ist.',
  'The server is restarting. Your change is not saved yet; it is sent when the server is back.':
    'Der Server startet neu. Deine Änderung ist noch nicht gespeichert; sie wird gesendet, sobald er wieder da ist.',
  'Too many sign-ins were started. Wait 10 minutes, then try again.':
    'Es wurden zu viele Anmeldungen gestartet. Warte 10 Minuten und versuch es dann nochmal.',
  'This agent is not installed in your workspace.': 'Dieser Agent ist in deinem Arbeitsbereich nicht installiert.',
  'The sign-in is not waiting for a code right now.': 'Die Anmeldung wartet gerade auf keinen Code.',
  'That is too long to be a sign-in code. Copy only the code.': 'Das ist zu lang für einen Anmeldecode. Kopiere nur den Code.',
  'This sign-in has ended. Start it again.': 'Diese Anmeldung ist beendet. Starte sie nochmal.',
  'Your workspace needs an update before a tile can connect a service: it cannot keep secrets yet. Ask your administrator to update it.':
    'Dein Arbeitsbereich braucht ein Update, bevor eine Kachel einen Dienst verbinden kann: Er kann noch keine Schlüssel und Passwörter aufbewahren. Bitte deinen Admin, ihn zu aktualisieren.',
  'Too many connections were started. Wait 10 minutes, then try again.':
    'Es wurden zu viele Verbindungen gestartet. Warte 10 Minuten und versuch es dann nochmal.',
  'This tile has no connect script now. Ask your agent to add one.':
    'Diese Kachel hat gerade kein Verbindungsskript. Bitte deinen Agenten, eins hinzuzufügen.',
  'The connection is not waiting for anything to be pasted right now.': 'Die Verbindung wartet gerade auf nichts zum Einfügen.',
  'That is too long. Paste only what the site showed.': 'Das ist zu lang. Füge nur ein, was die Website angezeigt hat.',
  'This connection has ended. Start it again.': 'Diese Verbindung ist beendet. Starte sie nochmal.',
  'Not stored: {reason}': 'Nicht gespeichert: {reason}',
  'A secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.':
    'Der Name eines Schlüssels besteht aus 2 bis 64 Großbuchstaben, Ziffern und Unterstrichen und beginnt mit einem Buchstaben, etwa WEATHER_API_KEY.',
  "A secret name may not start with {prefix}: such a name could change how the workspace's tools run.":
    'Der Name eines Schlüssels darf nicht mit {prefix} beginnen: So ein Name könnte ändern, wie die Werkzeuge des Arbeitsbereichs laufen.',
  "{name} cannot be the name of a secret: it would change how the workspace's tools run.":
    '{name} kann nicht der Name eines Schlüssels sein: Er würde ändern, wie die Werkzeuge des Arbeitsbereichs laufen.',
  'Not deleted: {reason}': 'Nicht gelöscht: {reason}',
  'Your workspace is offline. Start it, then enter the value again.':
    'Dein Arbeitsbereich ist offline. Starte ihn und gib den Wert dann nochmal ein.',
  'Your workspace is starting. Try again in a moment.': 'Dein Arbeitsbereich startet gerade. Versuch es gleich nochmal.',
  'Your workspace needs an update before it can keep secrets. Nothing was sent.':
    'Dein Arbeitsbereich braucht ein Update, bevor er Schlüssel und Passwörter aufbewahren kann. Es wurde nichts gesendet.',
  'Your workspace keeps at most 50 secrets. Delete one first.': 'Dein Arbeitsbereich bewahrt höchstens 50 Schlüssel auf. Lösch zuerst einen.',
  'That value is larger than 8 KB, which is the most a secret may have.': 'Dieser Wert ist größer als 8 KB, mehr darf ein Schlüssel nicht haben.',
  'The workspace could not use what you pasted.': 'Der Arbeitsbereich konnte mit dem Eingefügten nichts anfangen.',
  'The workspace could not use the code.': 'Der Arbeitsbereich konnte mit dem Code nichts anfangen.',
  'The workspace did not write it.': 'Der Arbeitsbereich hat es nicht geschrieben.',
  'The new arrangement was not saved. {reason}': 'Die neue Anordnung wurde nicht gespeichert. {reason}',
  "The page's arrangement was not saved. {reason}": 'Die Anordnung der Seite wurde nicht gespeichert. {reason}',
  'The new look was not saved. {reason}': 'Das neue Aussehen wurde nicht gespeichert. {reason}',
  'That code did not work. Copy the newest code from the sign-in page and paste it again.':
    'Dieser Code hat nicht funktioniert. Kopiere den neuesten Code von der Anmeldeseite und füge ihn nochmal ein.',
  'The workspace did not answer. Look at the list: it shows what is stored.':
    'Der Arbeitsbereich hat nicht geantwortet. Schau in die Liste: Sie zeigt, was gespeichert ist.',
  'Enter the value first.': 'Gib zuerst den Wert ein.',
  'The workspace did not store it.': 'Der Arbeitsbereich hat es nicht gespeichert.',
  'The workspace did not delete it.': 'Der Arbeitsbereich hat es nicht gelöscht.',
  'Connect {widget}': '{widget} verbinden',
  'That did not work. Copy it again from the site and paste it here.':
    'Das hat nicht funktioniert. Kopiere es nochmal von der Website und füge es hier ein.',
  'A newer change replaced this one.': 'Eine neuere Änderung hat diese ersetzt.',
  'Your last changes still wait for the network. This goes on by itself as soon as they are saved.': 'Deine letzten Änderungen warten noch auf das Netz. Sobald sie gespeichert sind, geht es von selbst weiter.',
  'Your changes are waiting for the network. Keep this page open.': 'Deine Änderungen warten auf das Netz. Lass diese Seite offen.',
  'Your last changes in “{title}” were not saved: somebody else changed it meanwhile, and the tile was closed. Look at it again.':
    'Deine letzten Änderungen in „{title}“ wurden nicht gespeichert: Jemand anderes hat sie inzwischen geändert, und die Kachel war geschlossen. Schau sie dir nochmal an.',
  'The tile is no longer shared with you.': 'Die Kachel wird nicht mehr mit dir geteilt.',
  'Your last changes in “{title}” were not saved. {reason}': 'Deine letzten Änderungen in „{title}“ wurden nicht gespeichert. {reason}',
  'Your last changes in a tile were not saved: this browser was signed out before they could be sent.':
    'Deine letzten Änderungen in einer Kachel wurden nicht gespeichert: Dieser Browser wurde abgemeldet, bevor sie gesendet werden konnten.',
  'This tile is read-only here: its owner no longer lets you change it.':
    'Diese Kachel ist hier schreibgeschützt: Ihr Besitzer lässt dich sie nicht mehr ändern.',

  // --- Errors of the hub, in the page's words (i18n/errors.ts) -------------------------------------
  'Nothing is prepared for the gallery yet: the builder makes the copy first.': 'Für die Galerie ist noch nichts vorbereitet: Der Builder macht zuerst die Kopie.',
  'The text of the consent changed. Read it again before you offer.': 'Der Text des Einverständnisses hat sich geändert. Lies ihn noch einmal, bevor du anbietest.',
  'This changed since it was shown. Look at it again.': 'Das hat sich geändert, seit es gezeigt wurde. Sieh es dir noch einmal an.',
  'The copy cannot be offered as it is: the builder has to change it first.': 'Die Kopie kann so nicht angeboten werden: Der Builder muss sie zuerst ändern.',
  'An administrator removed this entry from the gallery. Withdraw it first; a later offer is then a new entry.':
    'Ein Admin hat diesen Eintrag aus der Galerie entfernt. Zieh ihn zuerst zurück; ein späteres Angebot ist dann ein neuer Eintrag.',
  'You have as many entries in the gallery as an account may have. Withdraw one first.': 'Du hast so viele Einträge in der Galerie, wie ein Konto haben darf. Zieh zuerst einen zurück.',
  'You offered as often in the last hour as you may. Try again later.': 'Du hast in der letzten Stunde so oft angeboten, wie es geht. Versuch es später noch einmal.',
  'This tile brings a script by someone else: look at it first, then take it.': 'Diese Kachel bringt ein Skript von jemand anderem mit: Sieh es dir zuerst an, dann übernimm sie.',
  'One take is under way already. Try again once it is done.': 'Ein Übernehmen läuft schon. Versuch es noch einmal, wenn es fertig ist.',
  'The handle or the password is wrong.': 'Benutzername oder Passwort stimmt nicht.',
  "That handle and password don't match.": 'Benutzername und Passwort passen nicht zusammen.',
  '{n} tile|{n} tiles': '{n} Kachel|{n} Kacheln',
  'Other passwords are being checked right now; try again in a moment.': 'Gerade werden andere Passwörter geprüft; versuch es gleich nochmal.',
  'Too many sign-in attempts. Try again in 15 minutes.': 'Zu viele Anmeldeversuche. Versuch es in 15 Minuten nochmal.',
  'Sign in first.': 'Melde dich zuerst an.',
  'This invite is not valid: it may have been used, withdrawn or have expired.':
    'Diese Einladung gilt nicht: Sie wurde vielleicht schon benutzt, zurückgezogen oder ist abgelaufen.',
  'This invite is for another handle.': 'Diese Einladung ist für einen anderen Benutzernamen.',
  'That is not a valid handle: use 1 to 40 lowercase letters, digits, “_” and “-”, starting with a letter or digit.':
    'Das ist kein gültiger Benutzername: Nimm 1 bis 40 Kleinbuchstaben, Ziffern, „_“ und „-“, am Anfang ein Buchstabe oder eine Ziffer.',
  'That handle is reserved. Pick another one.': 'Dieser Benutzername ist reserviert. Wähle einen anderen.',
  'Invitations are switched off on this server: no new account can be made now.':
    'Einladungen sind auf diesem Server ausgeschaltet: Gerade kann kein neues Konto angelegt werden.',
  'This server has no place left for a new workspace.': 'Auf diesem Server ist kein Platz mehr für einen neuen Arbeitsbereich.',
  'This link is not valid: it may have been used or have expired.': 'Dieser Link gilt nicht: Er wurde vielleicht schon benutzt oder ist abgelaufen.',
  'This language cannot be chosen.': 'Diese Sprache kann nicht gewählt werden.',
  'That is not a time zone. Choose one from the list.': 'Das ist keine Zeitzone. Wähle eine aus der Liste.',
  'Only the administrators of this server may do this.': 'Das dürfen nur die Admins dieses Servers.',
  'This invitation was used, withdrawn or ran out already.': 'Diese Einladung wurde schon benutzt, zurückgezogen oder ist abgelaufen.',
  'There is no such invitation.': 'Diese Einladung gibt es nicht.',
  'There is no such account.': 'Dieses Konto gibt es nicht.',
  'This note cannot be used.': 'Diese Notiz geht so nicht.',
  'This name cannot be used.': 'Dieser Name geht so nicht.',
  'The last try to make this workspace has not failed: it is still going, it ended well, or there was none.':
    'Der letzte Versuch, diesen Arbeitsbereich anzulegen, ist nicht fehlgeschlagen: Er läuft noch, ist gut ausgegangen, oder es gab keinen.',
  'This server makes no workspaces by itself: make it on the server with scripts/add-workspace.':
    'Dieser Server legt Arbeitsbereiche nicht selbst an: Leg ihn auf dem Server mit scripts/add-workspace an.',
  'Only a person can create a page account.': 'Nur eine Person kann ein Seitenkonto anlegen.',
  'You manage as many page accounts as you can.': 'Du verwaltest schon so viele Seitenkonten, wie du kannst.',
  'The sources {name} made for this account were ended too: {sources}.': 'Die Quellen, die {name} für dieses Konto angelegt hat, wurden dabei beendet: {sources}.',
  'The push addresses of {widgets} still work, and {name} may have seen them: make them anew in each tile’s menu.':
    'Die Push-Adressen von {widgets} funktionieren weiter, und {name} kann sie gesehen haben: Leg sie im Menü jeder Kachel neu an.',
  'There is a source of this name already: end it first, or choose another name.': 'Es gibt schon eine Quelle mit diesem Namen: Beende sie zuerst, oder wähle einen anderen Namen.',
  'This account has as many sources as it may have: end one first.': 'Dieses Konto hat schon so viele Quellen, wie es haben darf: Beende zuerst eine.',
  'The last day must be today or later.': 'Der letzte Tag muss heute oder später sein.',
  'This source was ended already.': 'Diese Quelle wurde schon beendet.',
  'A page account needs at least one manager; add another one first.':
    'Ein Seitenkonto braucht mindestens einen Verwalter; füge zuerst einen weiteren hinzu.',
  'You can make at most 5 page accounts in 24 hours. Try again later.': 'Du kannst höchstens 5 Seitenkonten in 24 Stunden anlegen. Versuch es später noch einmal.',
  'Only the owner can remove managers or delete this page account.': 'Nur der Inhaber kann Verwalter entfernen oder dieses Seitenkonto löschen.',
  Owner: 'Inhaber',
  'A provisioner still reports this workspace on its machine. It can be marked removed once its report no longer names it.':
    'Ein Provisioner meldet diesen Arbeitsbereich noch auf seiner Maschine. Als entfernt markieren lässt er sich erst, wenn seine Meldung ihn nicht mehr nennt.',
  'You manage no page account with this handle.': 'Du verwaltest kein Seitenkonto mit diesem Benutzernamen.',
  'You always see your own tiles; share them with other people.': 'Deine eigenen Kacheln siehst du sowieso; teile sie mit anderen.',
  'A tile can be shared with at most 50 people one by one. Make a list of them instead.': 'Eine Kachel lässt sich mit höchstens 50 Leuten einzeln teilen. Leg stattdessen eine Liste an.',
  'That was many handles nobody has here. Try again in an hour.': 'Das waren viele Benutzernamen, die hier niemand hat. Versuch es in einer Stunde wieder.',
  'The first visit is over already.': 'Der erste Besuch ist schon vorbei.',
  'This agent cannot be chosen here.': 'Dieser Agent kann hier nicht gewählt werden.',
  'The workspace is not connected; start it and try again.': 'Der Arbeitsbereich ist nicht verbunden; starte ihn und versuch es nochmal.',
  'Your workspace does not run with separate users yet; it needs an update by your administrator first.':
    'Dein Arbeitsbereich läuft noch nicht mit getrennten Benutzern; dein Admin muss ihn zuerst aktualisieren.',
  'This needs a workspace that runs with separate users; it needs an update by your administrator first.':
    'Dafür braucht es einen Arbeitsbereich mit getrennten Benutzern; dein Admin muss ihn zuerst aktualisieren.',
  'A sign-in is already running; finish or cancel it first.': 'Es läuft schon eine Anmeldung; schließ sie ab oder brich sie zuerst ab.',
  'This sign-in has ended.': 'Diese Anmeldung ist beendet.',
  'This sign-in is not waiting for a code right now.': 'Diese Anmeldung wartet gerade auf keinen Code.',
  'That is too long. Paste only the code.': 'Das ist zu lang. Füge nur den Code ein.',
  'The link is not the sign-in page of the agent’s maker; the sign-in has ended.':
    'Der Link führt nicht zur Anmeldeseite des Anbieters; die Anmeldung ist beendet.',
  'Your agent is paused, or the time you chose for it is up.': 'Dein Agent ist pausiert, oder die Zeit, die du ihm gegeben hast, ist um.',
  'Connect an agent and choose it for the chat first.': 'Verbinde zuerst einen Agenten und wähle ihn für den Chat.',
  'Another agent took over the chat by itself when yours was signed out; choose the agent for routines in {place} first.':
    'Ein anderer Agent hat den Chat von selbst übernommen, als deiner abgemeldet wurde; wähle zuerst unter {place} den Agenten für Routinen.',
  'A check is going; wait until it is done.': 'Gerade läuft eine Prüfung; warte, bis sie fertig ist.',
  'This check has ended.': 'Diese Prüfung ist beendet.',
  'This agent has not been checked yet.': 'Dieser Agent wurde noch nicht geprüft.',
  'There is no such check.': 'Diese Prüfung gibt es nicht.',
  'A check cannot confirm anything of this agent in your workspace: each point is not built yet, not possible with it, or open by your choice.':
    'Eine Prüfung kann bei diesem Agenten in deinem Arbeitsbereich nichts bestätigen: Jeder Punkt ist noch nicht gebaut, mit ihm nicht möglich oder nach deiner Wahl offen.',
  'A run is going or waiting; check once it has ended.': 'Ein Lauf läuft oder wartet; prüfe, sobald er beendet ist.',
  'Write something first.': 'Schreib zuerst etwas.',
  'This message is too long.': 'Diese Nachricht ist zu lang.',
  'Messages are already waiting; send this one when the agent has caught up.':
    'Es warten schon Nachrichten; schick diese, wenn der Agent hinterherkommt.',
  'This run is already over.': 'Dieser Lauf ist schon vorbei.',
  'There is no such run.': 'Diesen Lauf gibt es nicht.',
  'A command of the board takes no files; send the files in a message of their own.':
    'Ein Befehl des Boards nimmt keine Dateien; schick die Dateien in einer eigenen Nachricht.',
  'This message carries more files than it may.': 'An dieser Nachricht hängen mehr Dateien, als erlaubt sind.',
  'This file is too large.': 'Diese Datei ist zu groß.',
  'Too many files wait for your workspace already; send what is attached first, or remove some.':
    'Es warten schon zu viele Dateien auf deinen Arbeitsbereich; schick zuerst, was angehängt ist, oder entferne einige.',
  'The file did not arrive whole; attach it again.': 'Die Datei ist nicht vollständig angekommen; häng sie nochmal an.',
  'A file of this message is not waiting at the server any more; attach it again.':
    'Eine Datei dieser Nachricht wartet nicht mehr auf dem Server; häng sie nochmal an.',
  'Your workspace has no file space yet, so files cannot be attached; its runner needs an update.':
    'Dein Arbeitsbereich hat noch keinen Dateispeicher, deshalb lassen sich keine Dateien anhängen; sein Runner braucht ein Update.',
  'Your workspace is over its allowance for files and the database; make room first.':
    'Dein Arbeitsbereich ist über seinem Kontingent für Dateien und Datenbank; schaff zuerst Platz.',
  'You have as many routines as you can have.': 'Du hast schon so viele Routinen, wie möglich sind.',
  'There is no such routine.': 'Diese Routine gibt es nicht.',
  'There is no such rule any more.': 'Diese Regel gibt es nicht mehr.',
  'You have as many rules as you can have. Delete one you no longer need first.': 'Du hast schon so viele Regeln, wie möglich sind. Lösch zuerst eine, die du nicht mehr brauchst.',
  'This rule is watched already.': 'Auf diese Regel wird schon geachtet.',
  'This rule cannot be checked as your tiles are now.': 'So, wie deine Kacheln jetzt sind, lässt sich diese Regel nicht prüfen.',
  'A routine run is still going; wait until it ends.': 'Ein Lauf einer Routine ist noch im Gang; warte, bis er endet.',
  'Your routines ran as often as they may today; they wait for tomorrow.':
    'Deine Routinen sind heute so oft gelaufen, wie sie dürfen; sie warten bis morgen.',
  'This routine waits for you to allow it in the routines panel; it does not run before that.':
    'Diese Routine wartet darauf, dass du sie in den Routinen erlaubst; vorher läuft sie nicht.',
  'Only you can allow this, in the routines panel; a routine an agent makes or changes waits for that.':
    'Nur du kannst das erlauben, in den Routinen; eine Routine, die ein Agent anlegt oder ändert, wartet darauf.',
  'Only you can let a routine write a shared tile, in the routines panel.':
    'Nur du kannst einer Routine erlauben, eine geteilte Kachel zu schreiben, in den Routinen.',
  'This tile is kept current by another routine already; a tile has one routine of its own.':
    'Diese Kachel wird schon von einer anderen Routine aktuell gehalten; eine Kachel hat eine eigene Routine.',
  'There is no such tile in your workspace.': 'Diese Kachel gibt es in deinem Arbeitsbereich nicht.',
  'This is read-only for you.': 'Das ist für dich schreibgeschützt.',
  'This has changed. Open the tile.': 'Das hat sich geändert. Öffne die Kachel.',
  'This can no longer be undone from Today. Open the tile.': 'Das lässt sich aus „Heute“ nicht mehr rückgängig machen. Öffne die Kachel.',
  'Others are changing this tile right now. Try again in a moment.': 'Andere ändern diese Kachel gerade. Versuch es gleich noch einmal.',
  'There is no room left for this tile’s data. Its owner has to make some first.': 'Für die Daten dieser Kachel ist kein Platz mehr. Wem sie gehört, muss zuerst welchen schaffen.',
  'You may no longer change this data.': 'Du darfst diese Daten nicht mehr ändern.',
  'There is no room left for your tiles’ data. Delete some first.': 'Für die Daten deiner Kacheln ist kein Platz mehr. Lösch zuerst etwas.',
  'This tile has no refresh script.': 'Diese Kachel hat kein Aktualisierungsskript.',
  'The workspace did not answer in time.': 'Der Arbeitsbereich hat nicht rechtzeitig geantwortet.',
  'This version is not in the history.': 'Diese Version ist nicht im Verlauf.',
  'This tile is not in Today.': 'Diese Kachel steht nicht unter „Heute“.',
  'A connection is already running; finish or cancel it first.': 'Es läuft schon eine Verbindung; schließ sie ab oder brich sie zuerst ab.',
  'The site gave a link that is not a safe https address; the connection has ended.':
    'Die Website hat einen Link gegeben, der keine sichere https-Adresse ist; die Verbindung ist beendet.',
  'The picture is too large.': 'Das Bild ist zu groß.',
  'This picture cannot be used.': 'Dieses Bild geht so nicht.',
  'This look cannot be used.': 'Dieses Aussehen geht so nicht.',
  'There is no such list.': 'Diese Liste gibt es nicht.',
  'This list has as many people as it can have.': 'Auf dieser Liste stehen schon so viele Personen, wie möglich sind.',
  'You already have a list with this name.': 'Du hast schon eine Liste mit diesem Namen.',
  'You have as many lists as you can have.': 'Du hast schon so viele Listen, wie möglich sind.',
  'You always see your own tiles; add other people to your lists.':
    'Deine eigenen Kacheln siehst du immer; füge andere Leute zu deinen Listen hinzu.',
  'This tile is not in your published board yet. It can be shared once your agent has committed it.':
    'Diese Kachel ist noch nicht in deinem veröffentlichten Board. Teilen lässt sie sich, sobald dein Agent sie committet hat.',
  'This server has no pages.': 'Dieser Server hat keine Seiten.',
  'This tile is on your board already, or it waits under + among the tiles taken off the board.': 'Diese Kachel ist schon auf deinem Board, oder sie wartet unter + bei den Kacheln, die du vom Board genommen hast.',
  'This tile can be added once your workspace runs the current version; a workspace on your own computer takes it once you update it there.':
    'Diese Kachel lässt sich hinzufügen, sobald dein Arbeitsbereich die aktuelle Version hat; ein Arbeitsbereich auf deinem eigenen Computer bekommt sie, sobald du ihn dort aktualisierst.',
  'This tile is for you alone and cannot be shared.': 'Diese Kachel ist nur für dich und lässt sich nicht teilen.',
  'A site is shown to others only on your page, at its own address. Put it on your page instead.':
    'Eine Website sehen andere nur auf deiner Seite, unter ihrer eigenen Adresse. Stell sie stattdessen auf deine Seite.',
  'That is not a host name such as example.org or example.org:8443.': 'Das ist kein Hostname wie example.org oder example.org:8443.',
  'This tile shows another site and has no data, so it cannot have a push address.':
    'Diese Kachel zeigt eine andere Website und hat keine Daten, deshalb kann sie keine Push-Adresse haben.',
  'Too many pushes to this address; try again in a minute.': 'Zu viele Pushes an diese Adresse; versuch es in einer Minute nochmal.',
  'Too many open views of this page; try again later.': 'Diese Seite ist zu oft geöffnet; versuch es später nochmal.',
  'Too many requests; try again in a minute.': 'Zu viele Anfragen; versuch es in einer Minute nochmal.',
  'There is no such job.': 'Diesen Job gibt es nicht.',
  'A job is running in this workspace; one runs at a time.': 'In diesem Arbeitsbereich läuft schon ein Job; es läuft immer nur einer.',
  'This job has ended; stop it if it still runs.': 'Dieser Job ist beendet; halte ihn an, falls er noch läuft.',
  'This job was changed after it was shown: its command, secrets, limit or question are not the ones you saw; look at it again.':
    'Dieser Job wurde geändert, nachdem er angezeigt wurde: Befehl, Schlüssel, Grenze oder Frage sind nicht mehr die, die du gesehen hast; schau ihn dir nochmal an.',
  'This job is not running.': 'Dieser Job läuft nicht.',
  'This answer is not one the job takes. Pick another, then start it.': 'Diese Antwort nimmt der Job nicht an. Wähle eine andere und starte ihn dann.',
  'The job does not take this day. Pick another one.': 'Diesen Tag nimmt der Job nicht an. Wähle einen anderen.',
  '{title} ({answer})': '{title} ({answer})',
  'This request was answered already.': 'Diese Anfrage wurde schon beantwortet.',
  'This request waited more than 24 hours and has ended; ask the builder again if you still want it.':
    'Diese Anfrage hat mehr als 24 Stunden gewartet und ist beendet; frag den Builder nochmal, wenn du es noch willst.',
  'There is no such request.': 'Diese Anfrage gibt es nicht.',
  'The server could not take this as it is. Check what you entered and try again.':
    'Der Server konnte das so nicht annehmen. Prüf deine Eingabe und versuch es nochmal.',
  'The server could not read what this page sent. Load the page again and try again.':
    'Der Server konnte nicht lesen, was diese Seite geschickt hat. Lade die Seite neu und versuch es nochmal.',
  'The board cannot be arranged until your workspace has started with the current version; a workspace on your own computer takes it once you update it there.':
    'Das Board lässt sich erst anordnen, wenn dein Arbeitsbereich mit der aktuellen Version gestartet ist; ein Arbeitsbereich auf deinem eigenen Computer bekommt sie, sobald du ihn dort aktualisierst.',
  'Folders cannot be arranged until your workspace runs the current version; a workspace on your own computer takes it once you update it there.':
    'Ordner lassen sich erst anordnen, wenn dein Arbeitsbereich die aktuelle Version hat; ein Arbeitsbereich auf deinem eigenen Computer bekommt sie, sobald du ihn dort aktualisierst.',
  'That is too large to send.': 'Das ist zu groß zum Senden.',
  'The server refused a request from this page. Load the page again and try again.':
    'Der Server hat eine Anfrage dieser Seite abgelehnt. Lade die Seite neu und versuch es nochmal.',
  'This is not there any more.': 'Das gibt es nicht mehr.',
  'Something went wrong on the server. Try again in a moment.': 'Auf dem Server ist etwas schiefgelaufen. Versuch es gleich nochmal.',
  'The name must not be empty.': 'Der Name darf nicht leer sein.',
  'The name may not contain "@": that is how handles are written.': 'Der Name darf kein „@“ enthalten: So werden Benutzernamen geschrieben.',
  'The name may not contain brackets.': 'Der Name darf keine Klammern enthalten.',
  'The name may not contain control characters, invisible characters or direction marks.':
    'Der Name darf keine Steuerzeichen, unsichtbaren Zeichen oder Richtungszeichen enthalten.',
  'The name may have at most {n} characters.': 'Der Name darf höchstens {n} Zeichen haben.',
  'The note may not contain control characters, invisible characters or direction marks.':
    'Die Notiz darf keine Steuerzeichen, unsichtbaren Zeichen oder Richtungszeichen enthalten.',
  'The note may have at most {n} characters.': 'Die Notiz darf höchstens {n} Zeichen haben.',

  // --- What the hub and the runner say: runs (i18n/said.ts) -----------
  'The run was stopped.': 'Der Lauf wurde angehalten.',

  // --- What the hub says: the chat (i18n/said.ts) --------------------
  'I have a suggestion for the builder.': 'Ich habe einen Vorschlag für den Builder.',
  'I found something in the gallery that may fit.': 'Ich habe in der Galerie etwas gefunden, das passen könnte.',
  'The copy for others is ready.': 'Die Kopie für andere ist fertig.',
  'I changed what is in a tile.': 'Ich habe geändert, was in einer Kachel steht.',
  'I prepared a change of a tile. It is not in the tile until you take it over on your board.':
    'Ich habe eine Änderung für eine Kachel vorbereitet. Sie steht erst in der Kachel, wenn du sie auf deinem Board übernimmst.',
  'I changed the instructions for the assistant.': 'Ich habe die Anweisungen für den Assistenten geändert.',
  'Signed in to {agent} again. Send your message again to go on.': 'Wieder bei {agent} angemeldet. Schick deine Nachricht noch einmal, um weiterzumachen.',
  '{agent} answers the chat now, because {from} was signed out. Routines do not run with {agent} until you choose it.':
    '{agent} antwortet jetzt im Chat, weil {from} abgemeldet wurde. Routinen laufen erst mit {agent}, wenn du ihn auswählst.',
  '{next} takes the place of {agent} here: sign in to it in Settings, Your AI, to choose it.':
    '{next} tritt hier an die Stelle von {agent}: Melde dich unter Einstellungen, Deine KI, an, um ihn auszuwählen.',
  '{agent} is not offered here, so this run did not finish. Choose another agent and send your message again.':
    '{agent} wird hier nicht angeboten, deshalb wurde dieser Lauf nicht beendet. Wähle einen anderen Agenten und schick deine Nachricht noch einmal.',
  'Your sign-in to {agent} has ended. Sign in again, then send your message again.':
    'Deine Anmeldung bei {agent} ist abgelaufen. Melde dich neu an und schick deine Nachricht dann noch einmal.',
  'The organisation that pays for your subscription has switched {agent} off for your account, so it cannot answer. Its administrators can allow it again; until then, choose another agent in Settings, Your AI.':
    'Die Organisation, die dein Abo bezahlt, hat {agent} für dein Konto abgeschaltet, deshalb kann er nicht antworten. Ihre Admins können ihn wieder erlauben; bis dahin wähle unter Einstellungen, Deine KI, einen anderen Agenten.',
  'This run proposed a routine, or a change to one. It does not run until you allow it.':
    'Dieser Lauf hat eine Routine vorgeschlagen oder eine Änderung an einer. Sie läuft erst, wenn du sie erlaubst.',
  '{agent} did not accept the thinking level “{effort}”, so this run used its own. It is the setting for the builder: change it in Settings, Models and internet, or with /effort.':
    '{agent} hat die Denkstufe „{effort}“ nicht angenommen, deshalb hat dieser Lauf seine eigene genutzt. Das ist die Einstellung für den Builder: Ändere sie unter Einstellungen, Modelle und Internet, oder mit /effort.',
  '{agent} did not accept the thinking level “{effort}”, so this run used its own. It is the setting for the assistant: change it in Settings, Models and internet, or with /effort.':
    '{agent} hat die Denkstufe „{effort}“ nicht angenommen, deshalb hat dieser Lauf seine eigene genutzt. Das ist die Einstellung für den Assistenten: Ändere sie unter Einstellungen, Modelle und Internet, oder mit /effort.',
  '{agent} did not accept the thinking level “{effort}”, so this run used its own. It is the setting for routines: change it in Settings, Models and internet.':
    '{agent} hat die Denkstufe „{effort}“ nicht angenommen, deshalb hat dieser Lauf seine eigene genutzt. Das ist die Einstellung für Routinen: Ändere sie unter Einstellungen, Modelle und Internet.',
  '{agent} does not take the thinking level “{effort}” with the model “{model}”, whose name ends in another level, so this run used “{short}” at “{effort}”.':
    '{agent} nimmt die Denkstufe „{effort}“ nicht mit dem Modell „{model}“, dessen Name auf eine andere Stufe endet, deshalb hat dieser Lauf „{short}“ mit „{effort}“ genutzt.',
  '{agent} refused the model “{model}”, the setting for the builder. Choose another in Settings, Models and internet, or with /model.':
    '{agent} hat das Modell „{model}“ abgelehnt, die Einstellung für den Builder. Wähle ein anderes unter Einstellungen, Modelle und Internet, oder mit /model.',
  '{agent} refused the model “{model}”, the setting for the assistant. Choose another in Settings, Models and internet, or with /model.':
    '{agent} hat das Modell „{model}“ abgelehnt, die Einstellung für den Assistenten. Wähle ein anderes unter Einstellungen, Modelle und Internet, oder mit /model.',
  '{agent} refused the model “{model}”, the setting for routines. Choose another in Settings, Models and internet.':
    '{agent} hat das Modell „{model}“ abgelehnt, die Einstellung für Routinen. Wähle ein anderes unter Einstellungen, Modelle und Internet.',
  'The assistant changed files it may not change, so they were put back: {files}.':
    'Der Assistent hat Dateien geändert, die er nicht ändern darf, deshalb wurden sie zurückgesetzt: {files}.',
  'The assistant changed files it may not change, so they were put back: {files}. The new ones among them were moved to {folder}/, where nothing is deleted; the builder can look at them there.':
    'Der Assistent hat Dateien geändert, die er nicht ändern darf, deshalb wurden sie zurückgesetzt: {files}. Die neuen davon wurden nach {folder}/ verschoben, wo nichts gelöscht wird; der Builder kann sie sich dort ansehen.',
  'Not passed on to the agent, because it waited more than a day for your workspace: {files}. Attach it again if you still want the agent to have it.':
    'Nicht an den Agenten weitergegeben, weil sie mehr als einen Tag auf deinen Arbeitsbereich gewartet hat: {files}. Häng sie noch einmal an, wenn der Agent sie noch haben soll.',
  'Not passed on to the agent, because it waited more than a day for your workspace: {files}. Attach them again if you still want the agent to have them.':
    'Nicht an den Agenten weitergegeben, weil sie mehr als einen Tag auf deinen Arbeitsbereich gewartet haben: {files}. Häng sie noch einmal an, wenn der Agent sie noch haben soll.',
  'Stopped.': 'Angehalten.',
  'Not started: the agent is not available.': 'Nicht gestartet: Der Agent ist nicht verfügbar.',
  'The run failed.': 'Der Lauf ist fehlgeschlagen.',
  'The message of this run is no longer there.': 'Die Nachricht zu diesem Lauf gibt es nicht mehr.',
  'Not started: the routine waits for you to allow it.': 'Nicht gestartet: Die Routine wartet darauf, dass du sie erlaubst.',
  'Not started. {reason}': 'Nicht gestartet. {reason}',
  'Stopped at once: the workspace gave this run more internet than you chose.':
    'Sofort angehalten: Der Arbeitsbereich hat diesem Lauf mehr Internet gegeben, als du gewählt hast.',
  'Cancelled before it started.': 'Abgebrochen, bevor er gestartet ist.',
  'Stopped here. The workspace is offline, so the agent may still finish there.':
    'Hier angehalten. Der Arbeitsbereich ist offline, deshalb wird der Agent dort vielleicht noch fertig.',
  'The workspace did not start the run.': 'Der Arbeitsbereich hat den Lauf nicht gestartet.',
  'The workspace did not answer.': 'Der Arbeitsbereich hat nicht geantwortet.',
  'No word from the workspace for {n} minute, so the run was given up.|No word from the workspace for {n} minutes, so the run was given up.':
    'Seit {n} Minute nichts vom Arbeitsbereich gehört, deshalb wurde der Lauf aufgegeben.|Seit {n} Minuten nichts vom Arbeitsbereich gehört, deshalb wurde der Lauf aufgegeben.',
  '{agent} cannot do “{asked}”; this run had no internet.': '{agent} kann „{asked}“ nicht; dieser Lauf hatte kein Internet.',
  '{agent} cannot do “{asked}”; this run searched only.': '{agent} kann „{asked}“ nicht; dieser Lauf hat nur gesucht.',
  '{agent} cannot do “{asked}”; this run searched and opened pages on your sites only.':
    '{agent} kann „{asked}“ nicht; dieser Lauf hat gesucht und nur Webseiten auf deinen Websites geöffnet.',
  '{reason}; this run had no internet.': '{reason}; dieser Lauf hatte kein Internet.',
  '{reason}; this run searched only.': '{reason}; dieser Lauf hat nur gesucht.',
  '{reason}; this run searched and opened pages on your sites only.': '{reason}; dieser Lauf hat gesucht und nur Webseiten auf deinen Websites geöffnet.',
  'This run had more internet than you chose: you chose “{asked}”, and it searched only. It was stopped at once. Tell the administrator of this server.':
    'Dieser Lauf hatte mehr Internet, als du gewählt hast: Du hast „{asked}“ gewählt, und er hat gesucht. Er wurde sofort angehalten. Sag es dem Admin dieses Servers.',
  'This run had more internet than you chose: you chose “{asked}”, and it searched and opened pages on your sites only. It was stopped at once. Tell the administrator of this server.':
    'Dieser Lauf hatte mehr Internet, als du gewählt hast: Du hast „{asked}“ gewählt, und er hat gesucht und Webseiten auf deinen Websites geöffnet. Er wurde sofort angehalten. Sag es dem Admin dieses Servers.',
  'This run had more internet than you chose: you chose “{asked}”, and it could open any page. It was stopped at once. Tell the administrator of this server.':
    'Dieser Lauf hatte mehr Internet, als du gewählt hast: Du hast „{asked}“ gewählt, und er konnte jede Webseite öffnen. Er wurde sofort angehalten. Sag es dem Admin dieses Servers.',
  'This run had more internet than you chose: you chose “{asked}”, and it searched only. It was stopped at once. The workspace says: {note}. Tell the administrator of this server.':
    'Dieser Lauf hatte mehr Internet, als du gewählt hast: Du hast „{asked}“ gewählt, und er hat gesucht. Er wurde sofort angehalten. Der Arbeitsbereich sagt: {note}. Sag es dem Admin dieses Servers.',
  'This run had more internet than you chose: you chose “{asked}”, and it searched and opened pages on your sites only. It was stopped at once. The workspace says: {note}. Tell the administrator of this server.':
    'Dieser Lauf hatte mehr Internet, als du gewählt hast: Du hast „{asked}“ gewählt, und er hat gesucht und Webseiten auf deinen Websites geöffnet. Er wurde sofort angehalten. Der Arbeitsbereich sagt: {note}. Sag es dem Admin dieses Servers.',
  'This run had more internet than you chose: you chose “{asked}”, and it could open any page. It was stopped at once. The workspace says: {note}. Tell the administrator of this server.':
    'Dieser Lauf hatte mehr Internet, als du gewählt hast: Du hast „{asked}“ gewählt, und er konnte jede Webseite öffnen. Er wurde sofort angehalten. Der Arbeitsbereich sagt: {note}. Sag es dem Admin dieses Servers.',

  // --- What the hub says: the chat's commands (i18n/said.ts) --------------------------------------
  'Commands:': 'Befehle:',
  'Anything else that starts with `/` goes to the agent as it is, for its own commands and your skills.':
    'Alles andere, was mit `/` beginnt, geht so, wie es ist, an den Agenten: für seine eigenen Befehle und deine Skills.',
  'Connect an agent and choose it for the chat first: the model and thinking level belong to an agent.':
    'Verbinde zuerst einen Agenten und wähle ihn für den Chat: Modell und Denkstufe gehören zu einem Agenten.',
  'Nothing is running in this conversation.': 'In dieser Unterhaltung läuft gerade nichts.',
  'Stopping the run that is going.': 'Der Lauf, der gerade läuft, wird angehalten.',
  'Choices: {choices}; your account may offer other names too.': 'Zur Auswahl: {choices}; dein Konto bietet vielleicht noch andere Namen an.',
  'Type the name your account offers.': 'Gib den Namen ein, den dein Konto anbietet.',
  'The assistant uses “{model}”.': 'Der Assistent nutzt „{model}“.',
  'The builder uses “{model}”.': 'Der Builder nutzt „{model}“.',
  'The assistant uses “{model}” (the default).': 'Der Assistent nutzt „{model}“ (der Standard).',
  'The builder uses “{model}” (the default).': 'Der Builder nutzt „{model}“ (der Standard).',
  "The assistant uses {agent}'s own default (the default).": 'Der Assistent nutzt den eigenen Standard von {agent}.',
  "The builder uses {agent}'s own default (the default).": 'Der Builder nutzt den eigenen Standard von {agent}.',
  'The assistant uses the default again: “{model}”.': 'Der Assistent nutzt wieder den Standard: „{model}“.',
  'The builder uses the default again: “{model}”.': 'Der Builder nutzt wieder den Standard: „{model}“.',
  "The assistant uses the default again: {agent}'s own.": 'Der Assistent nutzt wieder den Standard, den eigenen von {agent}.',
  "The builder uses the default again: {agent}'s own.": 'Der Builder nutzt wieder den Standard, den eigenen von {agent}.',
  '“{name}” is not a model name.': '„{name}“ ist kein Modellname.',
  'The assistant now uses “{model}”. A larger model uses more of your allowance.':
    'Der Assistent nutzt jetzt „{model}“. Ein größeres Modell verbraucht mehr von deinem Kontingent.',
  'The builder now uses “{model}”. A larger model uses more of your allowance.':
    'Der Builder nutzt jetzt „{model}“. Ein größeres Modell verbraucht mehr von deinem Kontingent.',
  '{agent} has no thinking level to choose.': 'Bei {agent} gibt es keine Denkstufe zur Auswahl.',
  'Levels: {levels}.': 'Stufen: {levels}.',
  'The assistant thinks at “{effort}”.': 'Der Assistent denkt auf Stufe „{effort}“.',
  'The builder thinks at “{effort}”.': 'Der Builder denkt auf Stufe „{effort}“.',
  'The assistant thinks at “{effort}” (the default).': 'Der Assistent denkt auf Stufe „{effort}“ (der Standard).',
  'The builder thinks at “{effort}” (the default).': 'Der Builder denkt auf Stufe „{effort}“ (der Standard).',
  "The assistant thinks at {agent}'s own level (the default).": 'Der Assistent denkt auf der eigenen Stufe von {agent}.',
  "The builder thinks at {agent}'s own level (the default).": 'Der Builder denkt auf der eigenen Stufe von {agent}.',
  "The assistant thinks at {agent}'s own level again.": 'Der Assistent denkt wieder auf der eigenen Stufe von {agent}.',
  "The builder thinks at {agent}'s own level again.": 'Der Builder denkt wieder auf der eigenen Stufe von {agent}.',
  '“{name}” is not a thinking level of {agent}.': '„{name}“ ist keine Denkstufe von {agent}.',
  'The assistant now thinks at “{effort}”. A higher level uses more of your allowance.':
    'Der Assistent denkt jetzt auf Stufe „{effort}“. Eine höhere Stufe verbraucht mehr von deinem Kontingent.',
  'The builder now thinks at “{effort}”. A higher level uses more of your allowance.':
    'Der Builder denkt jetzt auf Stufe „{effort}“. Eine höhere Stufe verbraucht mehr von deinem Kontingent.',
  "The builder always has the internet: its commands and its web tools. `/web` in the assistant's conversation sets how much the assistant has; routines have theirs in Settings, Models and internet.":
    'Der Builder hat immer Internet: seine Befehle und seine Web-Werkzeuge. `/web` in der Unterhaltung des Assistenten legt fest, wie viel der Assistent hat; Routinen haben ihre Stufe unter Einstellungen, Modelle und Internet.',
  'Levels: off, search, sites, open.': 'Stufen: off, search, sites, open.',
  'The assistant has “{level}”.': 'Der Assistent hat „{level}“.',
  'The assistant has “{level}” (the default).': 'Der Assistent hat „{level}“ (der Standard).',
  'The assistant now has “{level}”.': 'Der Assistent hat jetzt „{level}“.',
  '“{name}” is not a level.': '„{name}“ ist keine Stufe.',
  'Your list of sites is empty: add sites in Settings, Models and internet.':
    'Deine Liste der Websites ist leer: Füge unter Einstellungen, Modelle und Internet, Websites hinzu.',

  // --- What the hub says: the levels of internet (i18n/said.ts) -----------------------------------
  '{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent.':
    '{agent} kann seine Websuche nicht abschalten, deshalb starten seine Läufe bei „aus“ nicht: Wähle einen anderen Agenten.',
  '{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent, or the level “{a}”.':
    '{agent} kann seine Websuche nicht abschalten, deshalb starten seine Läufe bei „aus“ nicht: Wähle einen anderen Agenten oder die Stufe „{a}“.',
  '{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “{a}” or “{b}”.':
    '{agent} kann seine Websuche nicht abschalten, deshalb starten seine Läufe bei „aus“ nicht: Wähle einen anderen Agenten oder eine der Stufen „{a}“ oder „{b}“.',
  '{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “{a}”, “{b}” or “{c}”.':
    '{agent} kann seine Websuche nicht abschalten, deshalb starten seine Läufe bei „aus“ nicht: Wähle einen anderen Agenten oder eine der Stufen „{a}“, „{b}“ oder „{c}“.',
  '{agent} cannot be kept to searching, so its runs will not start at “search”: choose another agent.':
    '{agent} lässt sich nicht aufs Suchen beschränken, deshalb starten seine Läufe bei „suchen“ nicht: Wähle einen anderen Agenten.',
  '{agent} cannot be kept to searching, so its runs will not start at “search”: choose another agent, or the level “{a}”.':
    '{agent} lässt sich nicht aufs Suchen beschränken, deshalb starten seine Läufe bei „suchen“ nicht: Wähle einen anderen Agenten oder die Stufe „{a}“.',
  '{agent} cannot be kept to searching, so its runs will not start at “search”: choose another agent, or one of the levels “{a}” or “{b}”.':
    '{agent} lässt sich nicht aufs Suchen beschränken, deshalb starten seine Läufe bei „suchen“ nicht: Wähle einen anderen Agenten oder eine der Stufen „{a}“ oder „{b}“.',
  '{agent} cannot limit pages to your sites, so its runs will not start at “sites”: choose another agent.':
    '{agent} kann Webseiten nicht auf deine Websites beschränken, deshalb starten seine Läufe bei „Websites“ nicht: Wähle einen anderen Agenten.',
  '{agent} cannot limit pages to your sites, so its runs will not start at “sites”: choose another agent, or the level “{a}”.':
    '{agent} kann Webseiten nicht auf deine Websites beschränken, deshalb starten seine Läufe bei „Websites“ nicht: Wähle einen anderen Agenten oder die Stufe „{a}“.',
  '{agent} cannot open any page, so its runs will not start at “open”: choose another agent.':
    '{agent} kann nicht beliebige Webseiten öffnen, deshalb starten seine Läufe bei „offen“ nicht: Wähle einen anderen Agenten.',

  // --- What the hub says: how long an agent is available, and routines (i18n/said.ts) -------------
  'The time you chose for {agent} is up. Sign in again in Settings, Your AI, to use it.':
    'Die Zeit, die du für {agent} gewählt hast, ist um. Melde dich unter Einstellungen, Deine KI, neu an, um ihn zu nutzen.',
  '{agent} is paused. Resume it in Settings, Your AI, to use it again.': '{agent} ist pausiert. Setze ihn unter Einstellungen, Deine KI, fort, um ihn wieder zu nutzen.',
  'Skipped: the time you chose for {agent} was up.': 'Übersprungen: Die Zeit, die du für {agent} gewählt hast, war um.',
  'Skipped: {agent} was paused.': 'Übersprungen: {agent} war pausiert.',
  'Skipped: the workspace was offline.': 'Übersprungen: Der Arbeitsbereich war offline.',
  'Skipped: the previous routine run was still going.': 'Übersprungen: Der vorige Routine-Lauf lief noch.',
  'Skipped: {n} routine runs today already; routines wait for tomorrow.': 'Übersprungen: Heute schon {n} Routine-Läufe; Routinen warten bis morgen.',
  'Skipped: no agent was signed in to run it.': 'Übersprungen: Kein Agent war angemeldet, um sie auszuführen.',
  'Skipped: the agent was paused.': 'Übersprungen: Der Agent war pausiert.',
  'Skipped: another agent took over the chat by itself; routines wait until you choose the agent in Settings, Your AI.':
    'Übersprungen: Ein anderer Agent hat den Chat von selbst übernommen; Routinen warten, bis du den Agenten unter Einstellungen, Deine KI, auswählst.',
  'Skipped: {agent} took over the chat by itself when the agent you chose was signed out; routines wait until you choose an agent in Settings, Your AI.':
    'Übersprungen: {agent} hat den Chat von selbst übernommen, als der Agent, den du gewählt hattest, abgemeldet wurde; Routinen warten, bis du unter Einstellungen, Deine KI, einen Agenten auswählst.',

  // --- What the hub says: sign-in, connecting a service, a check (i18n/said.ts) -------------------
  'The sign-in took longer than {n} minute and was stopped.|The sign-in took longer than {n} minutes and was stopped.':
    'Die Anmeldung hat länger als {n} Minute gedauert und wurde abgebrochen.|Die Anmeldung hat länger als {n} Minuten gedauert und wurde abgebrochen.',
  "{agent} showed a sign-in link that is not its vendor's sign-in page, so the board does not show it. Sign in from a terminal in the workspace instead, as the CLI's own user; Settings, Your AI, says at its foot how to open one.":
    '{agent} hat einen Anmeldelink gezeigt, der nicht zur Anmeldeseite seines Anbieters führt, deshalb zeigt das Board ihn nicht. Melde dich stattdessen in einem Terminal im Arbeitsbereich an, als eigener Benutzer der CLI; wie du eins öffnest, steht ganz unten unter Einstellungen, Deine KI.',
  'The sign-in was cancelled.': 'Die Anmeldung wurde abgebrochen.',
  'The workspace could not start the sign-in.': 'Der Arbeitsbereich konnte die Anmeldung nicht starten.',
  'The workspace went offline, so the sign-in stopped. Try again once it is back.':
    'Der Arbeitsbereich ist offline gegangen, deshalb wurde die Anmeldung beendet. Versuch es nochmal, sobald er wieder da ist.',
  'The connection took longer than {n} minute and was stopped.|The connection took longer than {n} minutes and was stopped.':
    'Die Verbindung hat länger als {n} Minute gedauert und wurde abgebrochen.|Die Verbindung hat länger als {n} Minuten gedauert und wurde abgebrochen.',
  'The connect script showed a link that is not a plain https address, so the board does not show it. Ask your agent to fix the tile’s connect script.':
    'Das Verbindungsskript hat einen Link gezeigt, der keine einfache https-Adresse ist, deshalb zeigt das Board ihn nicht. Bitte deinen Agenten, das Verbindungsskript der Kachel zu reparieren.',
  'The connection was cancelled.': 'Die Verbindung wurde abgebrochen.',
  'The workspace could not start the connect script.': 'Der Arbeitsbereich konnte das Verbindungsskript nicht starten.',
  'The workspace went offline, so the connection stopped. Try again once it is back.':
    'Der Arbeitsbereich ist offline gegangen, deshalb wurde die Verbindung beendet. Versuch es nochmal, sobald er wieder da ist.',
  'The workspace did not answer within {n} second.|The workspace did not answer within {n} seconds.':
    'Der Arbeitsbereich hat nicht innerhalb von {n} Sekunde geantwortet.|Der Arbeitsbereich hat nicht innerhalb von {n} Sekunden geantwortet.',
  'The check did not report within {n} minute, so it was given up.|The check did not report within {n} minutes, so it was given up.':
    'Die Prüfung hat sich nicht innerhalb von {n} Minute gemeldet und wurde deshalb aufgegeben.|Die Prüfung hat sich nicht innerhalb von {n} Minuten gemeldet und wurde deshalb aufgegeben.',
  'The check did not start: the workspace did not answer.': 'Die Prüfung ist nicht gestartet: Der Arbeitsbereich hat nicht geantwortet.',
  'The check did not start: {reason}': 'Die Prüfung ist nicht gestartet: {reason}',
  'The check did not start: the workspace refused it': 'Die Prüfung ist nicht gestartet: Der Arbeitsbereich hat sie abgelehnt',

  // --- What the hub says: the share log (i18n/said.ts) --------------------------------------------
  'Stopped sharing with the list {list}: the list was deleted': 'Teilen mit der Liste {list} beendet: Die Liste wurde gelöscht',
  'Stopped sharing with the list {list}': 'Teilen mit der Liste {list} beendet',
  'Shared with the list {list}, who can tick and add': 'Mit der Liste {list} geteilt, sie kann abhaken und ergänzen',
  'Shared with the list {list}': 'Mit der Liste {list} geteilt',
  'The list {list} can now tick and add': 'Die Liste {list} kann jetzt abhaken und ergänzen',
  'The list {list} can now only view': 'Die Liste {list} kann jetzt nur noch ansehen',
  'Shared with {name} (@{handle}), who can tick and add': 'Mit {name} (@{handle}) geteilt, darf abhaken und ergänzen',
  'Shared with {name} (@{handle})': 'Mit {name} (@{handle}) geteilt',
  '{name} (@{handle}) can now tick and add': '{name} (@{handle}) darf jetzt abhaken und ergänzen',
  '{name} (@{handle}) can now only view': '{name} (@{handle}) darf jetzt nur noch ansehen',
  'Stopped sharing with {name} (@{handle})': 'Nicht mehr mit {name} (@{handle}) geteilt',
  '{name} (@{handle}) no longer wants to see what you share': '{name} (@{handle}) möchte nicht mehr sehen, was du teilst',
  'Shared with everyone on this server, who can tick and add': 'Mit allen auf diesem Server geteilt, sie können abhaken und ergänzen',
  'Shared with everyone on this server': 'Mit allen auf diesem Server geteilt',
  'Everyone on this server can now tick and add': 'Alle auf diesem Server können jetzt abhaken und ergänzen',
  'Everyone on this server can now only view': 'Alle auf diesem Server können jetzt nur noch ansehen',
  'Stopped sharing with everyone on this server': 'Teilen mit allen auf diesem Server beendet',
  'Put on your page': 'Auf deine Seite gestellt',
  'Taken off your page': 'Von deiner Seite genommen',
  'Replaced the public link with a new one; the old link stopped working':
    'Öffentlichen Link durch einen neuen ersetzt; der alte Link funktioniert nicht mehr',
  'Created a public link': 'Öffentlichen Link erstellt',
  'Revoked the public link': 'Öffentlichen Link widerrufen',
  'Stopped sharing: the tile is no longer in the published board, or cannot be shown there':
    'Teilen beendet: Die Kachel ist nicht mehr im veröffentlichten Board oder kann dort nicht angezeigt werden',
  'The tile may now know the people it is shared with, each by their own answer':
    'Die Kachel darf jetzt die Menschen kennen, mit denen sie geteilt ist, jede und jeden nach eigener Antwort',
  'The tile no longer knows the people it is shared with; their answers and marks are gone':
    'Die Kachel kennt die Menschen, mit denen sie geteilt ist, nicht mehr; ihre Antworten und Markierungen sind gelöscht',
  'The tile no longer knows its people: it is no longer shared with anyone by name; their answers and marks are gone':
    'Die Kachel kennt ihre Menschen nicht mehr: Sie ist mit niemandem mehr namentlich geteilt; ihre Antworten und Markierungen sind gelöscht',
  'The tile no longer knows its people: it is shared with everyone on this server; their answers and marks are gone':
    'Die Kachel kennt ihre Menschen nicht mehr: Sie ist mit allen auf diesem Server geteilt; ihre Antworten und Markierungen sind gelöscht',
  'The tile no longer knows its people: its page is no longer the one you switched it on for; their answers and marks are gone':
    'Die Kachel kennt ihre Menschen nicht mehr: Ihre Seite ist nicht mehr die, für die du es eingeschaltet hast; ihre Antworten und Markierungen sind gelöscht',

  // --- What the hub says: channels (i18n/said.ts) ------------------------------
  'Not sent to Telegram: {n} messages went there today, the most a day. It stays here on the board.': 'Nicht an Telegram gesendet: heute gingen schon {n} Nachrichten dorthin, mehr gehen an einem Tag nicht. Sie bleibt hier auf dem Board.',
  'Not sent to Telegram: Telegram refused it, perhaps because the chat blocked the bot. It stays here on the board.': 'Nicht an Telegram gesendet: Telegram hat sie abgelehnt, vielleicht weil der Chat den Bot blockiert hat. Sie bleibt hier auf dem Board.',
  'Not sent to Telegram: Telegram could not be reached for too long. It stays here on the board.': 'Nicht an Telegram gesendet: Telegram war zu lange nicht erreichbar. Sie bleibt hier auf dem Board.',
  'Perhaps not sent to Telegram: the connection broke off while it was being sent, and a message is never sent twice. It stays here on the board.': 'Vielleicht nicht an Telegram gesendet: die Verbindung brach beim Senden ab, und eine Nachricht wird nie zweimal gesendet. Sie bleibt hier auf dem Board.',
  'Another Telegram chat is paired with your board now, in place of the one before. The one before gets nothing from your board any more, and what is written there no longer reaches your assistant.': 'Ein anderer Telegram-Chat ist jetzt mit deinem Board verbunden, statt des bisherigen. Der bisherige bekommt nichts mehr von deinem Board, und was dort geschrieben wird, erreicht deinen Assistenten nicht mehr.',
  'Telegram was unpaired: the chat gets nothing from your board any more, and what is written there no longer reaches your assistant.': 'Telegram wurde getrennt: der Chat bekommt nichts mehr von deinem Board, und was dort geschrieben wird, erreicht deinen Assistenten nicht mehr.',
  'The Telegram chat paired with your board unpaired itself with /unpair: it gets nothing from your board any more, and what is written there no longer reaches your assistant.': 'Der mit deinem Board verbundene Telegram-Chat hat sich mit /unpair selbst getrennt: er bekommt nichts mehr von deinem Board, und was dort geschrieben wird, erreicht deinen Assistenten nicht mehr.',
  'Not sent by mail: {n} mails went out today, the most a day. It stays here on the board.': 'Nicht per Mail gesendet: heute gingen schon {n} Mails hinaus, mehr gehen an einem Tag nicht. Sie bleibt hier auf dem Board.',
  'Not sent by mail: mail cannot be sent right now. It stays here on the board.': 'Nicht per Mail gesendet: gerade können keine Mails verschickt werden. Sie bleibt hier auf dem Board.',
  'Not sent by mail: your account has no confirmed address. It stays here on the board.': 'Nicht per Mail gesendet: dein Konto hat keine bestätigte Adresse. Sie bleibt hier auf dem Board.',
  'Not sent to your devices: {n} notifications went there today, the most a day. It stays here on the board.': 'Nicht an deine Geräte gesendet: heute gingen schon {n} Mitteilungen dorthin, so viele wie an einem Tag. Sie bleibt hier auf dem Board.',
  'Not sent to your devices: this server sends no notifications now. It stays here on the board.': 'Nicht an deine Geräte gesendet: dieser Server sendet gerade keine Mitteilungen. Sie bleibt hier auf dem Board.',
  'Not sent to a device of yours: its push service refused it. It stays here on the board.': 'Nicht an eines deiner Geräte gesendet: sein Push-Dienst hat sie abgelehnt. Sie bleibt hier auf dem Board.',
  'Not sent to a device of yours: its push service could not be reached for too long. It stays here on the board.': 'Nicht an eines deiner Geräte gesendet: sein Push-Dienst war zu lange nicht erreichbar. Sie bleibt hier auf dem Board.',
  'A device of yours ({label}) takes no more notifications from your board, so it was taken off the list. Allow it again in Settings, Notifications, if you want them there.': 'Eines deiner Geräte ({label}) nimmt keine Mitteilungen deines Boards mehr an, deshalb wurde es aus der Liste genommen. Erlaube sie dort wieder unter Einstellungen, Benachrichtigungen, wenn du sie haben willst.',
  'The file {name} was not sent to Telegram: {n} messages went there today, the most a day, and each file is one of them. It is here on the board.':
    'Die Datei {name} wurde nicht an Telegram gesendet: heute gingen schon {n} Nachrichten dorthin, mehr nicht an einem Tag, und jede Datei zählt als eine. Sie ist hier auf dem Board.',
  'The text went to Telegram, but not the file {name}: Telegram refused it ({reason}). It is here on the board.':
    'Der Text ging an Telegram, die Datei {name} nicht: Telegram hat sie abgelehnt ({reason}). Sie ist hier auf dem Board.',
  'The text went to Telegram, but not the file {name}: Telegram could not be reached for too long. It is here on the board.':
    'Der Text ging an Telegram, die Datei {name} nicht: Telegram war zu lange nicht erreichbar. Sie ist hier auf dem Board.',
  'The text went to Telegram; the file {name} perhaps did not: the connection broke off while it was being sent, and nothing is sent twice. It is here on the board.':
    'Der Text ging an Telegram; die Datei {name} vielleicht nicht: die Verbindung brach beim Senden ab, und nichts wird zweimal gesendet. Sie ist hier auf dem Board.',
  'The text went to Telegram, but not the file {name}: it was deleted before it could go.':
    'Der Text ging an Telegram, die Datei {name} nicht: sie wurde gelöscht, bevor sie gehen konnte.',

  // --- What the hub says: the first visit (i18n/said.ts) ------------------------------------------
  "{agent} is connected and builds your board here. Tell it what you'd like to see, in your own words.":
    '{agent} ist verbunden und baut hier dein Board. Sag ihm in deinen eigenen Worten, was du sehen möchtest.',
  'Show the weather where I live': 'Zeig mir das Wetter bei mir zu Hause',
  'A list of things to do this week': 'Eine To-do-Liste für diese Woche',
  'Make the colours warmer': 'Mach die Farben wärmer',
  "Your workspace couldn't be set up. The person who runs {app} has been told and will fix it.":
    'Dein Arbeitsbereich konnte nicht eingerichtet werden. Die Person, die {app} betreibt, weiß Bescheid und kümmert sich darum.',

  // --- What the runner says: Runs: why a run ended (i18n/said.ts) ----
  'The run was stopped after the time limit of {n} second.|The run was stopped after the time limit of {n} seconds.':
    'Der Lauf wurde nach der Zeitgrenze von {n} Sekunde angehalten.|Der Lauf wurde nach der Zeitgrenze von {n} Sekunden angehalten.',
  'The run was stopped after the time limit of {n} minute.|The run was stopped after the time limit of {n} minutes.':
    'Der Lauf wurde nach der Zeitgrenze von {n} Minute angehalten.|Der Lauf wurde nach der Zeitgrenze von {n} Minuten angehalten.',
  '{agent} is not signed in: it asked for a sign-in instead of answering. Connect it again on the board.':
    '{agent} ist nicht angemeldet: Er hat nach einer Anmeldung gefragt, statt zu antworten. Verbinde ihn auf dem Board neu.',
  '{agent} could not be started: {error}': '{agent} konnte nicht gestartet werden: {error}',
  '{agent} could not be started: {command} is not installed': '{agent} konnte nicht gestartet werden: {command} ist nicht installiert',
  '{agent} was stopped by {signal}': '{agent} wurde durch {signal} beendet',
  '{agent} was stopped by {signal}: {output}': '{agent} wurde durch {signal} beendet: {output}',
  '{agent} ended without a result': '{agent} hat ohne Ergebnis aufgehört',
  '{agent} ended without a result: {output}': '{agent} hat ohne Ergebnis aufgehört: {output}',
  '{agent} exited with code {code}': '{agent} hat mit Code {code} aufgehört',
  '{agent} exited with code {code}: {output}': '{agent} hat mit Code {code} aufgehört: {output}',
  'This version of {agent} did not use its separate environment, so its file tools would have acted with its own rights. The run was stopped; the workspace needs an image that knows this version.':
    'Diese Version von {agent} hat ihre getrennte Umgebung nicht benutzt, deshalb hätten ihre Datei-Werkzeuge mit ihren eigenen Rechten gearbeitet. Der Lauf wurde angehalten; der Arbeitsbereich braucht ein Image, das diese Version kennt.',
  'The hub went on to the next run, so this one was stopped.': 'Der Server ist zum nächsten Lauf weitergegangen, deshalb wurde dieser angehalten.',
  'The workspace is restarting; the run did not start.': 'Der Arbeitsbereich startet neu; der Lauf hat nicht begonnen.',
  'The earlier builder run in this workspace could not be stopped, so this one did not start. Send it again in a moment.':
    'Der vorige Builder-Lauf in diesem Arbeitsbereich ließ sich nicht anhalten, deshalb hat dieser nicht begonnen. Schick ihn gleich noch einmal.',
  'The earlier assistant run in this workspace could not be stopped, so this one did not start. Send it again in a moment.':
    'Der vorige Assistenten-Lauf in diesem Arbeitsbereich ließ sich nicht anhalten, deshalb hat dieser nicht begonnen. Schick ihn gleich noch einmal.',
  "The run did not start: the workspace holds {file}, which would make {agent} start a program of the workspace as itself, with its login at hand. Remove the file (a builder run of another agent can, or a terminal in the workspace), then send the message again.":
    'Der Lauf hat nicht begonnen: Im Arbeitsbereich liegt {file}, womit {agent} ein Programm des Arbeitsbereichs als sich selbst starten würde, mit seinen Anmeldedaten griffbereit. Entferne die Datei (mit einem Builder-Lauf eines anderen Agenten oder in einem Terminal im Arbeitsbereich) und schick die Nachricht dann noch einmal.',
  'The run did not start: processes of {user} from before are still there ({error}).':
    'Der Lauf hat nicht begonnen: Prozesse von {user} von vorher laufen noch ({error}).',
  "The run did not start: {agent}'s settings could not be set ({error}).":
    'Der Lauf hat nicht begonnen: Die Einstellungen von {agent} ließen sich nicht setzen ({error}).',
  "The run did not start: the assistant's notes folder (memory/) is not the runner's, and it could not be put right ({error}). Nothing was written into it.":
    'Der Lauf hat nicht begonnen: Der Ordner der Notizen des Assistenten (memory/) gehört nicht dem Runner, und er ließ sich nicht richtigstellen ({error}). Nichts wurde hineingeschrieben.',
  '{agent} cannot switch its web tools off in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.':
    '{agent} kann seine Web-Werkzeuge in diesem Arbeitsbereich nicht abschalten, deshalb hat dieser Lauf nicht begonnen. Wähle einen anderen Agenten oder stell sein Internet unter Einstellungen, Modelle und Internet auf „{lowest}“ oder mehr.',
  '{agent} cannot search without also opening pages in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.':
    '{agent} kann in diesem Arbeitsbereich nicht suchen, ohne auch Webseiten zu öffnen, deshalb hat dieser Lauf nicht begonnen. Wähle einen anderen Agenten oder stell sein Internet unter Einstellungen, Modelle und Internet auf „{lowest}“ oder mehr.',
  '{agent} cannot limit pages to your sites in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.':
    '{agent} kann Webseiten in diesem Arbeitsbereich nicht auf deine Websites beschränken, deshalb hat dieser Lauf nicht begonnen. Wähle einen anderen Agenten oder stell sein Internet unter Einstellungen, Modelle und Internet auf „{lowest}“ oder mehr.',
  '{agent} cannot open pages in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.':
    '{agent} kann in diesem Arbeitsbereich keine Webseiten öffnen, deshalb hat dieser Lauf nicht begonnen. Wähle einen anderen Agenten oder stell sein Internet unter Einstellungen, Modelle und Internet auf „{lowest}“ oder mehr.',
  '{agent} cannot search without also opening pages; this run has no web access.':
    '{agent} kann nicht suchen, ohne auch Webseiten zu öffnen; dieser Lauf hat keinen Webzugang.',
  '{agent} cannot limit pages to your sites; this run has no web access.':
    '{agent} kann Webseiten nicht auf deine Websites beschränken; dieser Lauf hat keinen Webzugang.',
  '{agent} cannot limit pages to your sites; this run searches only.': '{agent} kann Webseiten nicht auf deine Websites beschränken; dieser Lauf sucht nur.',
  '{agent} cannot open pages; this run has no web access.': '{agent} kann keine Webseiten öffnen; dieser Lauf hat keinen Webzugang.',
  '{agent} cannot open pages; this run searches only.': '{agent} kann keine Webseiten öffnen; dieser Lauf sucht nur.',
  '{agent} cannot open pages; this run searches and opens pages on your sites only.':
    '{agent} kann keine Webseiten öffnen; dieser Lauf sucht und öffnet nur Webseiten auf deinen Websites.',

  // --- What the runner says: What a run is doing: its activity lines (i18n/said.ts) ---------------
  'Using {connector} ({tool})': 'Nutzt {connector} ({tool})',
  'Editing {file}': 'Bearbeitet {file}',
  'Editing files': 'Bearbeitet Dateien',
  'Editing {n} files': 'Bearbeitet {n} Dateien',
  'Reading {what}': 'Liest {what}',
  'Reading files': 'Liest Dateien',
  'Running {command}': 'Führt {command} aus',
  'Running a command': 'Führt einen Befehl aus',
  'Searching for {what}': 'Sucht nach {what}',
  'Searching the workspace': 'Durchsucht den Arbeitsbereich',
  'Searching the web for {query}': 'Sucht im Web nach {query}',
  'Searching the web': 'Sucht im Web',
  'Reading a web page': 'Liest eine Webseite',
  'Delegating: {task}': 'Delegiert: {task}',
  'Delegating to a helper': 'Delegiert an einen Helfer',
  'Updating its plan': 'Aktualisiert seinen Plan',
  'Using {tool}': 'Nutzt {tool}',
  'Fetching the attached file': 'Holt die angehängte Datei',
  'Fetching the {n} attached files': 'Holt die {n} angehängten Dateien',

  // --- What the runner says: How long an agent may stay signed in, and signing out (i18n/said.ts) ---
  'The runner does not know yet how long {agent} may stay signed in: it has no record of it, and the hub has not answered. The run was not started.':
    'Der Runner weiß noch nicht, wie lange {agent} angemeldet bleiben darf: Er hat keine Aufzeichnung dazu, und der Server hat nicht geantwortet. Der Lauf wurde nicht gestartet.',
  'The runner does not know how long {agent} may stay signed in: its record could not be read and the hub has not answered yet. The run was not started.':
    'Der Runner weiß nicht, wie lange {agent} angemeldet bleiben darf: Seine Aufzeichnung ließ sich nicht lesen, und der Server hat noch nicht geantwortet. Der Lauf wurde nicht gestartet.',
  'The time {agent} stays signed in ended at {at}, so the run was not started. Sign in again in Settings, Your AI.':
    'Die Zeit, die {agent} angemeldet bleibt, ist um {at} abgelaufen, deshalb wurde der Lauf nicht gestartet. Melde dich unter Einstellungen, Deine KI, neu an.',
  '{agent} is paused until {until}, so the run was not started.': '{agent} ist bis {until} pausiert, deshalb wurde der Lauf nicht gestartet.',
  '{agent} is paused until you resume it, so the run was not started.': '{agent} ist pausiert, bis du ihn fortsetzt, deshalb wurde der Lauf nicht gestartet.',
  'Stopped because {agent} was paused.': 'Angehalten, weil {agent} pausiert wurde.',
  'Stopped because the time {agent} stays signed in has ended; it is being signed out.':
    'Angehalten, weil die Zeit abgelaufen ist, die {agent} angemeldet bleibt; er wird gerade abgemeldet.',
  'Stopped because {agent} was signed out.': 'Angehalten, weil {agent} abgemeldet wurde.',
  'Its time to stay signed in has ended, but {agent} has no sign-out the runner can run: a login it has stays in the workspace until you sign out in a terminal, as the user {user}.':
    'Die Zeit zum Angemeldetbleiben ist um, aber {agent} hat keine Abmeldung, die der Runner ausführen kann: Seine Anmeldedaten bleiben im Arbeitsbereich, bis du ihn in einem Terminal abmeldest, als Benutzer {user}.',
  'Its time to stay signed in has ended, but {agent} is not installed, so it could not be signed out. A login it left in /home/{user} stays until removed in a terminal, as the user {user}.':
    'Die Zeit zum Angemeldetbleiben ist um, aber {agent} ist nicht installiert, deshalb ließ er sich nicht abmelden. Anmeldedaten, die er in /home/{user} hinterlassen hat, bleiben, bis sie in einem Terminal entfernt werden, als Benutzer {user}.',
  "{agent}'s sign-out exited with code {code}, but it is signed out now.":
    'Die Abmeldung von {agent} hat mit Code {code} aufgehört, aber er ist jetzt abgemeldet.',
  '{agent} has no sign-out command the runner can use; sign out in a terminal, as the user {user}.':
    '{agent} hat keinen Abmeldebefehl, den der Runner nutzen kann; melde ihn in einem Terminal ab, als Benutzer {user}.',
  '{agent} is not installed in this workspace.': '{agent} ist in diesem Arbeitsbereich nicht installiert.',

  // --- What the runner says: The agents report: one agent's state (i18n/said.ts) ---
  '{agent} did not answer in time.': '{agent} hat nicht rechtzeitig geantwortet.',
  'Could not read the login state of {agent}.': 'Der Anmeldestatus von {agent} ließ sich nicht lesen.',
  'Could not be checked.': 'Konnte nicht geprüft werden.',
  'Not signed in.': 'Nicht angemeldet.',
  'Signed in with a long-lived token from the environment.': 'Angemeldet mit einem langlebigen Token aus der Umgebung.',
  'The login may have ended; sign in again.': 'Die Anmeldung ist vielleicht abgelaufen; melde dich neu an.',
  'Its last run asked for a sign-in instead of answering. Connect it again.':
    'Sein letzter Lauf hat nach einer Anmeldung gefragt, statt zu antworten. Verbinde ihn neu.',
  'The login of the Antigravity CLI is behind a link, which the runner does not follow. Sign out and connect it again.':
    'Die Anmeldedaten der Antigravity CLI liegen hinter einem Link, dem der Runner nicht folgt. Melde sie ab und verbinde sie neu.',
  'The login file of the Antigravity CLI does not belong to its user. Sign out and connect it again.':
    'Die Anmeldedatei der Antigravity CLI gehört nicht ihrem Benutzer. Melde sie ab und verbinde sie neu.',
  'The login file of the Antigravity CLI is too big to be a login. Sign out and connect it again.':
    'Die Anmeldedatei der Antigravity CLI ist zu groß für eine Anmeldung. Melde sie ab und verbinde sie neu.',
  'The login file of the Antigravity CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.':
    'Die Anmeldedatei der Antigravity CLI hat eine Form, die der Runner nicht kennt, deshalb kann er nicht sagen, ob sie angemeldet ist. Melde sie ab und verbinde sie neu.',
  'The state file of GitHub Copilot CLI is behind a link, which the runner does not follow. Sign out and connect it again.':
    'Die Statusdatei von GitHub Copilot CLI liegt hinter einem Link, dem der Runner nicht folgt. Melde es ab und verbinde es neu.',
  'The state file of GitHub Copilot CLI does not belong to its user. Sign out and connect it again.':
    'Die Statusdatei von GitHub Copilot CLI gehört nicht seinem Benutzer. Melde es ab und verbinde es neu.',
  'GitHub Copilot CLI names an account but keeps no login in its file, so the runner cannot tell whether it is signed in. Sign out and connect it again.':
    'GitHub Copilot CLI nennt ein Konto, hat aber keine Anmeldedaten in seiner Datei, deshalb kann der Runner nicht sagen, ob es angemeldet ist. Melde es ab und verbinde es neu.',
  'The state file of GitHub Copilot CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.':
    'Die Statusdatei von GitHub Copilot CLI hat eine Form, die der Runner nicht kennt, deshalb kann er nicht sagen, ob es angemeldet ist. Melde es ab und verbinde es neu.',

  // --- What the runner says: A guided sign-in (i18n/said.ts) ----------------
  "Sign in from a terminal in the workspace instead, as the user {user}, with the CLI's own sign-in; Settings, Your AI, says at its foot how to open one.":
    'Melde dich stattdessen in einem Terminal im Arbeitsbereich an, als Benutzer {user}, mit der eigenen Anmeldung der CLI; wie du eins öffnest, steht ganz unten unter Einstellungen, Deine KI.',
  'The guided sign-in for {agent} is not confirmed yet.': 'Die geführte Anmeldung für {agent} ist noch nicht bestätigt.',
  'The sign-in took longer than {n} second and was stopped.|The sign-in took longer than {n} seconds and was stopped.':
    'Die Anmeldung hat länger als {n} Sekunde gedauert und wurde abgebrochen.|Die Anmeldung hat länger als {n} Sekunden gedauert und wurde abgebrochen.',
  '{agent} did not show a sign-in link.': '{agent} hat keinen Anmeldelink gezeigt.',
  '{agent} did not show a sign-in link that can be shown here.': '{agent} hat keinen Anmeldelink gezeigt, der sich hier anzeigen lässt.',
  "{agent} showed a sign-in link to a site that is not one of its vendor's sign-in sites, so it is not shown.":
    '{agent} hat einen Anmeldelink zu einer Website gezeigt, die nicht zu den Anmeldeseiten seines Anbieters gehört, deshalb wird er nicht angezeigt.',
  '{agent} did not accept the code. Each sign-in link takes one code: start the sign-in again.':
    '{agent} hat den Code nicht angenommen. Jeder Anmeldelink nimmt einen Code: Starte die Anmeldung neu.',
  'The sign-in could not be started ({error}).': 'Die Anmeldung konnte nicht gestartet werden ({error}).',
  'Signed in to {agent}.': 'Bei {agent} angemeldet.',
  '{agent} said the sign-in worked, but it could not be confirmed. Start the sign-in again.':
    '{agent} hat gesagt, die Anmeldung habe geklappt, aber das ließ sich nicht bestätigen. Starte die Anmeldung neu.',
  'The sign-in did not finish: {agent} was stopped.': 'Die Anmeldung ist nicht fertig geworden: {agent} wurde beendet.',
  'The sign-in did not finish: {agent} exited with code {code}.': 'Die Anmeldung ist nicht fertig geworden: {agent} hat mit Code {code} aufgehört.',
  'Device code sign-in has to be turned on in your ChatGPT security settings first.':
    'Die Anmeldung mit Gerätecode muss zuerst in den Sicherheitseinstellungen von ChatGPT eingeschaltet werden.',
  'Use a GitHub account with a Copilot plan; an organisation that gives you Copilot must allow Copilot CLI.':
    'Nutze ein GitHub-Konto mit einem Copilot-Abo; eine Organisation, die dir Copilot gibt, muss Copilot CLI erlauben.',
  'The sign-in was stopped because the workspace is restarting.': 'Die Anmeldung wurde beendet, weil der Arbeitsbereich neu startet.',
  'This sign-in is not waiting for a code.': 'Diese Anmeldung wartet gerade nicht auf einen Code.',
  'Another sign-in is still running in this workspace; finish or cancel it first.':
    'In diesem Arbeitsbereich läuft noch eine andere Anmeldung; schließ sie ab oder brich sie zuerst ab.',
  'There is no agent called "{agent}".': 'Einen Agenten namens „{agent}“ gibt es nicht.',
  'No such sign-in is waiting for a code.': 'Keine solche Anmeldung wartet auf einen Code.',
  '{reason} Paste it again.': '{reason} Füge ihn noch einmal ein.',
  '{reason} The sign-in was stopped after {n} attempts; start it again.': '{reason} Die Anmeldung wurde nach {n} Versuchen beendet; starte sie neu.',
  'Nothing is waiting for a code.': 'Nichts wartet auf einen Code.',
  'The code could not be decrypted.': 'Der Code ließ sich nicht entschlüsseln.',
  'The code could not be read.': 'Der Code ließ sich nicht lesen.',

  // --- What the runner says: Connecting a service (i18n/said.ts) ------------
  'The connection took longer than {n} second and was stopped.|The connection took longer than {n} seconds and was stopped.':
    'Die Verbindung hat länger als {n} Sekunde gedauert und wurde abgebrochen.|Die Verbindung hat länger als {n} Sekunden gedauert und wurde abgebrochen.',
  'The connect script could not be started ({error}).': 'Das Verbindungsskript konnte nicht gestartet werden ({error}).',
  'The connect script could not be started: it is not executable (chmod +x).':
    'Das Verbindungsskript konnte nicht gestartet werden: Es ist nicht ausführbar (chmod +x).',
  'The connect script could not be started: it or its interpreter (#! line) was not found.':
    'Das Verbindungsskript konnte nicht gestartet werden: Es oder sein Interpreter (#!-Zeile) wurde nicht gefunden.',
  'The connect script could not be started: it has no #! line.': 'Das Verbindungsskript konnte nicht gestartet werden: Es hat keine #!-Zeile.',
  'The connect script could not be started: it could not be started.': 'Das Verbindungsskript konnte nicht gestartet werden.',
  'The connect script showed a link that is not an https address, so it is not shown.':
    'Das Verbindungsskript hat einen Link gezeigt, der keine https-Adresse ist, deshalb wird er nicht angezeigt.',
  'This connection is not waiting for a code.': 'Diese Verbindung wartet gerade nicht auf einen Code.',
  'No such connection is waiting for a code.': 'Keine solche Verbindung wartet auf einen Code.',
  '{reason} The connection was stopped after {n} attempts; start it again.': '{reason} Die Verbindung wurde nach {n} Versuchen beendet; starte sie neu.',
  'The connection was stopped because the workspace is restarting.': 'Die Verbindung wurde beendet, weil der Arbeitsbereich neu startet.',
  'Connected.': 'Verbunden.',
  'The connection did not succeed: the connect script was stopped by {signal}.':
    'Die Verbindung hat nicht geklappt: Das Verbindungsskript wurde durch {signal} beendet.',
  'The connection did not succeed: the connect script exited with code {code}.':
    'Die Verbindung hat nicht geklappt: Das Verbindungsskript hat mit Code {code} aufgehört.',
  'The connect script said it was done, but was stopped by {signal}; nothing was stored.':
    'Das Verbindungsskript hat gesagt, es sei fertig, wurde aber durch {signal} beendet; nichts wurde gespeichert.',
  'The connect script said it was done, but exited with code {code}; nothing was stored.':
    'Das Verbindungsskript hat gesagt, es sei fertig, hat aber mit Code {code} aufgehört; nichts wurde gespeichert.',
  'The connect script was stopped by {signal} before it was done.': 'Das Verbindungsskript wurde durch {signal} beendet, bevor es fertig war.',
  'The connect script was stopped by {signal} before it was done: {output}':
    'Das Verbindungsskript wurde durch {signal} beendet, bevor es fertig war: {output}',
  'The connect script exited with code {code} before it was done.': 'Das Verbindungsskript hat mit Code {code} aufgehört, bevor es fertig war.',
  'The connect script exited with code {code} before it was done: {output}':
    'Das Verbindungsskript hat mit Code {code} aufgehört, bevor es fertig war: {output}',
  'The workspace is restarting; try again in a moment.': 'Der Arbeitsbereich startet neu; versuch es gleich nochmal.',
  'Another connection is still running in this workspace; finish or cancel it first.':
    'In diesem Arbeitsbereich läuft noch eine andere Verbindung; schließ sie ab oder brich sie zuerst ab.',
  "The workspace's database is not available: {reason}.": 'Die Datenbank des Arbeitsbereichs ist nicht verfügbar: {reason}.',

  // --- What the runner says: Secrets (i18n/said.ts) -------------------------
  'The value of {name} was not stored: {reason}.': 'Der Wert von {name} wurde nicht gespeichert: {reason}.',
  'the value is empty': 'der Wert ist leer',
  'the value is larger than 8 KB': 'der Wert ist größer als 8 KB',
  'the value contains a NUL character': 'der Wert enthält ein NUL-Zeichen',
  "The value of {name} could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.":
    'Der Wert von {name} ließ sich mit dem Schlüssel dieses Arbeitsbereichs nicht entschlüsseln; der Schlüssel ändert sich, wenn der Arbeitsbereich neu startet. Lade die Seite neu und gib ihn noch einmal ein.',
  '{name} was not set.': '{name} war nicht gesetzt.',
  'This workspace keeps at most {n} secrets; delete one first. Nothing was stored.':
    'Dieser Arbeitsbereich hält höchstens {n} Schlüssel; lösch zuerst einen. Nichts wurde gespeichert.',

  // --- What the runner says: Mail (i18n/said.ts) ----------------------------
  'The mail server is a host name, such as imap.example.org. Nothing was stored.':
    'Der Mailserver ist ein Hostname wie imap.example.org. Nichts wurde gespeichert.',
  "The mailbox's sign-in could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.":
    'Die Anmeldung des Postfachs ließ sich mit dem Schlüssel dieses Arbeitsbereichs nicht entschlüsseln; der Schlüssel ändert sich, wenn der Arbeitsbereich neu startet. Lade die Seite neu und gib sie noch einmal ein.',
  'What arrived is not a user name and a password. Nothing was stored.': 'Was ankam, ist kein Benutzername mit Passwort. Nichts wurde gespeichert.',
  'The user name is empty, longer than 320 characters or has a line break in it. Nothing was stored.':
    'Der Benutzername ist leer, länger als 320 Zeichen oder enthält einen Zeilenumbruch. Nichts wurde gespeichert.',
  'The password is empty, longer than 1 KB or has a line break in it. Nothing was stored.':
    'Das Passwort ist leer, länger als 1 KB oder enthält einen Zeilenumbruch. Nichts wurde gespeichert.',
  'This workspace is not set up to read mail; it needs an update by your administrator.': 'Dieser Arbeitsbereich ist nicht dafür eingerichtet, E-Mail zu lesen; er braucht ein Update durch deinen Admin.',
  'No mailbox is connected.': 'Es ist kein Postfach verbunden.',
  'The mailbox is being read right now; try again in a moment.': 'Das Postfach wird gerade gelesen; versuch es gleich noch einmal.',
  'The mailbox was tried less than a minute ago; try again in {n} second.|The mailbox was tried less than a minute ago; try again in {n} seconds.':
    'Das Postfach wurde vor weniger als einer Minute versucht; versuch es in {n} Sekunde noch einmal.|Das Postfach wurde vor weniger als einer Minute versucht; versuch es in {n} Sekunden noch einmal.',
  '{server} took the sign-in, and the inbox can be read.': '{server} hat die Anmeldung angenommen, und der Posteingang lässt sich lesen.',
  'The mail server refused the user name or password. Nothing is tried again until you enter them anew; some providers need an app password and IMAP switched on.':
    'Der Mailserver hat Benutzername oder Passwort abgelehnt. Nichts wird noch einmal versucht, bis du sie neu eingibst; manche Anbieter brauchen ein App-Passwort und eingeschaltetes IMAP.',
  "The mail server's certificate is not valid for its name, so nothing was sent to it.":
    'Das Zertifikat des Mailservers gilt nicht für seinen Namen, deshalb wurde ihm nichts geschickt.',
  'The mail server did not answer in time.': 'Der Mailserver hat nicht rechtzeitig geantwortet.',
  "The mail server's name could not be looked up.": 'Der Name des Mailservers ließ sich nicht auflösen.',
  "The mail server's name leads to an address that is not public, so it is not reached.":
    'Der Name des Mailservers führt zu einer Adresse, die nicht öffentlich ist; deshalb wird er nicht erreicht.',
  'The mail server is not available right now; try again later.': 'Der Mailserver ist gerade nicht verfügbar; versuch es später noch einmal.',
  'The mail server could not be reached on port 993 with TLS.': 'Der Mailserver war auf Port 993 mit TLS nicht erreichbar.',
  'The mail server answered in a way this workspace does not read.': 'Der Mailserver hat auf eine Weise geantwortet, die dieser Arbeitsbereich nicht liest.',

  // --- What the runner says: Restoring the board (i18n/said.ts) -------------
  'commit {sha} does not exist in the workspace repository': 'Den Commit {sha} gibt es im Repository des Arbeitsbereichs nicht',
  'the repository has no commits yet': 'das Repository hat noch keine Commits',
  'The board already matches {sha}; nothing to restore.': 'Das Board entspricht schon {sha}; es gibt nichts wiederherzustellen.',

  // --- What the runner says: restoring one widget (i18n/said.ts) -----
  '"{name}" is not a widget name': '„{name}“ ist kein Name eines Widgets',
  'commit {sha} did not change widgets/{name}/': 'Der Commit {sha} hat widgets/{name}/ nicht geändert',
  'widgets/{name}/ has no version at or before commit {sha}': 'widgets/{name}/ hat keine Version im Commit {sha} oder davor',
  'widgets/{path}/ is not a folder in commit {sha}': 'widgets/{path}/ ist im Commit {sha} kein Ordner',
  '{title} already matches {sha}; nothing to restore.': '{title} entspricht schon {sha}; es gibt nichts wiederherzustellen.',
  'Restore {title} from {when} ({sha}). Its tile could not be placed: board.json is not a board to add to.':
    '{title} ist in der Version vom {when} ({sha}) zurück, aber seine Kachel konnte nicht platziert werden: board.json ist kein Board, dem sich eine Kachel hinzufügen lässt.',

  // --- What the runner says: A refresh script (i18n/said.ts) ----------------
  'stopped after the {n} s time limit': 'nach der Zeitgrenze von {n} s angehalten',
  'could not start: {error}': 'konnte nicht starten: {error}',
  'ended by {signal}': 'durch {signal} beendet',
  'exited with code {code}': 'mit Code {code} beendet',
  'Not started: {reason}': 'Nicht gestartet: {reason}',
  'It ran without {names}, which is not set.': 'Es lief ohne {names}, das nicht gesetzt ist.',
  'It ran without {names}, which are not set.': 'Es lief ohne {names}, die nicht gesetzt sind.',

  // --- What the runner says: A project's settings (i18n/said.ts) ------------
  "the project {project}'s setting {names} is not set (Settings, Projects)": 'die Einstellung {names} des Projekts {project} ist nicht gesetzt (Einstellungen, Projekte)',
  "the project {project}'s settings {names} are not set (Settings, Projects)": 'die Einstellungen {names} des Projekts {project} sind nicht gesetzt (Einstellungen, Projekte)',

  // --- What the runner says: Changes from the page: layout, theme, the page (i18n/said.ts) ---
  'Kept {widgets}, which the builder pinned a moment ago.': '{widgets} behalten, die der Builder gerade angeheftet hat.',
  'Left out {widgets}: no longer in the workspace.': '{widgets} weggelassen: nicht mehr im Arbeitsbereich.',
  'The builder run that is going commits it when it ends.': 'Der laufende Builder-Lauf committet es, wenn er endet.',
  'board.json is not valid JSON right now ({error}), so the change was not saved; the builder has to repair the file first':
    'board.json ist gerade kein gültiges JSON ({error}), deshalb wurde die Änderung nicht gespeichert; der Builder muss die Datei zuerst reparieren',
  'board.json is not a JSON object right now, so the change was not saved; the builder has to repair the file first':
    'board.json ist gerade kein JSON-Objekt, deshalb wurde die Änderung nicht gespeichert; der Builder muss die Datei zuerst reparieren',
  '{file} cannot be read right now ({error}), so the change was not saved':
    '{file} lässt sich gerade nicht lesen ({error}), deshalb wurde die Änderung nicht gespeichert',
  '{file} is not a regular file right now, so the change was not saved; the builder has to repair it first':
    '{file} ist gerade keine normale Datei, deshalb wurde die Änderung nicht gespeichert; der Builder muss sie zuerst reparieren',

  // --- What the runner says: Jobs (i18n/said.ts) ----------------------------
  'The workspace is restarting; start the job again in a moment.': 'Der Arbeitsbereich startet neu; starte den Job gleich noch einmal.',
  'Another job is running in this workspace ({widget}: {title}); one job runs at a time.':
    'In diesem Arbeitsbereich läuft schon ein Job ({widget}: {title}); es läuft immer nur einer.',
  'Another job is running in this workspace; one job runs at a time.': 'In diesem Arbeitsbereich läuft schon ein Job; es läuft immer nur einer.',
  'This job was changed after the page showed it (its command, its secrets, its limit or its question), so it did not start. Look at it again and start it once more.':
    'Dieser Job wurde geändert, nachdem die Seite ihn gezeigt hat (sein Befehl, seine Schlüssel, seine Grenze oder seine Frage), deshalb hat er nicht begonnen. Schau ihn dir nochmal an und starte ihn erneut.',
  'This job asks “{label}”, and no answer came with the start, so it did not start. Answer it on the tile and start it again.':
    'Dieser Job fragt „{label}“, und mit dem Start kam keine Antwort, deshalb hat er nicht begonnen. Beantworte die Frage auf der Kachel und starte ihn erneut.',
  'This job asks nothing, but an answer came with the start, so it did not start. Look at it again on the tile and start it once more.':
    'Dieser Job fragt nichts, aber mit dem Start kam eine Antwort, deshalb hat er nicht begonnen. Schau ihn dir auf der Kachel nochmal an und starte ihn erneut.',
  '“{input}” is not an answer to “{label}”, so the job did not start. Pick one on the tile and start it again.':
    '„{input}“ ist keine Antwort auf „{label}“, deshalb hat der Job nicht begonnen. Wähle auf der Kachel eine aus und starte ihn erneut.',
  '{input} is before {min}, the first day “{label}” takes, so the job did not start. Pick another day on the tile and start it again.':
    '{input} liegt vor dem {min}, dem ersten Tag, den „{label}“ zulässt, deshalb hat der Job nicht begonnen. Wähle auf der Kachel einen anderen Tag und starte ihn erneut.',
  '{input} is after {max}, the last day “{label}” takes, so the job did not start. Pick another day on the tile and start it again.':
    '{input} liegt nach dem {max}, dem letzten Tag, den „{label}“ zulässt, deshalb hat der Job nicht begonnen. Wähle auf der Kachel einen anderen Tag und starte ihn erneut.',
  'Stopped on the page; what it wrote stays, and it can be started again.':
    'Auf der Seite angehalten; was er geschrieben hat, bleibt, und er kann wieder gestartet werden.',
  'The workspace restarted while this job ran; what it wrote stays, and it can be started again.':
    'Der Arbeitsbereich ist neu gestartet, während dieser Job lief; was er geschrieben hat, bleibt, und er kann wieder gestartet werden.',
  'The job stopped after its limit of {n} h.': 'Der Job wurde nach seiner Grenze von {n} h angehalten.',
  'The job stopped after its limit of {n} min.': 'Der Job wurde nach seiner Grenze von {n} min angehalten.',
  'The job stopped after its limit of {n} h: {output}': 'Der Job wurde nach seiner Grenze von {n} h angehalten: {output}',
  'The job stopped after its limit of {n} min: {output}': 'Der Job wurde nach seiner Grenze von {n} min angehalten: {output}',
  'The job could not start: {error}.': 'Der Job konnte nicht starten: {error}.',
  'The job could not start: {error}: {output}': 'Der Job konnte nicht starten: {error}: {output}',
  'The job ended by {signal}.': 'Der Job wurde durch {signal} beendet.',
  'The job ended by {signal}: {output}': 'Der Job wurde durch {signal} beendet: {output}',
  'The job exited with code {code}.': 'Der Job hat mit Code {code} aufgehört.',
  'The job exited with code {code}: {output}': 'Der Job hat mit Code {code} aufgehört: {output}',

  // --- What the runner says: The file space and the database: over the allowance (i18n/said.ts) ---
  'The workspace is over its allowance: files {files} and database {database} are together more than its allowance of {limit}. Delete files in /files or rows in the database (bin/board files shows the use), or raise the allowance: on a server its administrator can, on your own computer BOARD_WS_ALLOWANCE in .env.workspace sets it.':
    'Der Arbeitsbereich ist über seinem Kontingent: Dateien ({files}) und Datenbank ({database}) zusammen sind mehr als sein Kontingent von {limit}. Lösch Dateien in /files oder Zeilen in der Datenbank (bin/board files zeigt den Verbrauch) oder erhöhe das Kontingent: Auf einem Server kann das sein Admin, auf deinem eigenen Computer setzt es BOARD_WS_ALLOWANCE in .env.workspace.',

  // --- What the hub says: jobs (i18n/said.ts) -----------------------------------------------------
  'It did not report its end within its limit of {n} h; the workspace may have restarted.':
    'Er hat sein Ende nicht innerhalb seiner Grenze von {n} h gemeldet; vielleicht ist der Arbeitsbereich neu gestartet.',
  'It did not report its end within its limit of {n} min; the workspace may have restarted.':
    'Er hat sein Ende nicht innerhalb seiner Grenze von {n} min gemeldet; vielleicht ist der Arbeitsbereich neu gestartet.',
  'Stopped while the workspace was not connected.': 'Angehalten, während der Arbeitsbereich nicht verbunden war.',

  // --- What the hub says: problems of the board (i18n/said.ts) ------------------------------------
  'file not found': 'Datei nicht gefunden',
  'is not a file': 'ist keine Datei',
  'file not found; using the default theme': 'Datei nicht gefunden; das Standard-Aussehen gilt',
  'is not valid JSON: {error}': 'ist kein gültiges JSON: {error}',
  'must be a JSON object': 'muss ein JSON-Objekt sein',
  'must be a JSON object; using the default theme': 'muss ein JSON-Objekt sein; das Standard-Aussehen gilt',
  'version must be 1, found {found}': 'version muss 1 sein, gefunden: {found}',
  'title is missing; showing "{title}"': 'title fehlt; angezeigt wird „{title}“',
  'title must be a non-empty string': 'title muss ein nicht leerer Text sein',
  '{field} is not a known field and is ignored': '{field} ist kein bekanntes Feld und wird ignoriert',
  'and {n} more fields that are not known and are ignored': 'und {n} weitere Felder, die nicht bekannt sind und ignoriert werden',
  'and {n} more fields in {where} that are not known and are ignored': 'und {n} weitere Felder in {where}, die nicht bekannt sind und ignoriert werden',
  'and {n} more problems in this file': 'und {n} weitere Probleme in dieser Datei',
  'is not a valid widget name: use lowercase letters, digits and hyphens, start with a letter or digit, at most 40 characters':
    'ist kein gültiger Widget-Name: Nutze Kleinbuchstaben, Ziffern und Bindestriche, am Anfang ein Buchstabe oder eine Ziffer, höchstens 40 Zeichen',
  '{where}.widget: unknown widget "{name}" (no widgets/{name}/ directory)': '{where}.widget: unbekanntes Widget „{name}“ (kein Ordner widgets/{name}/)',
  '{where}.widget: "{name}" is someone else\'s widget; a page shows only your own, so it is not shown there':
    '{where}.widget: „{name}“ ist das Widget von jemand anderem; eine Seite zeigt nur deine eigenen, deshalb wird es dort nicht angezeigt',
  '{where} ("{name}") overlaps {other} ("{otherName}"); it is not shown': '{where} („{name}“) überlappt {other} („{otherName}“); es wird nicht angezeigt',
  '{where} ("{name}") holds its other tiles in "subTiles", the shape from before folders: it shows alone until your workspace has started with the current version, which a workspace on your own computer takes once you update it there':
    '{where} („{name}“) hält seine anderen Kacheln in „subTiles“, der Form von vor den Ordnern: es steht allein da, bis dein Arbeitsbereich mit der aktuellen Version gestartet ist, die ein Arbeitsbereich auf deinem eigenen Computer bekommt, sobald du ihn dort aktualisierst',
  'an embed shows its address, not a document; this file is ignored': 'eine eingebettete Seite zeigt ihre Adresse, kein Dokument; diese Datei wird ignoriert',
  'an embed needs "embed": { "url": "https://..." }': 'eine eingebettete Seite braucht "embed": { "url": "https://..." }',
  'embed is only read when "kind" is "embed"; it is ignored': 'embed wird nur gelesen, wenn "kind" gleich "embed" ist; es wird ignoriert',
  'an embed has no data, so its refresh is ignored': 'eine eingebettete Seite hat keine Daten, deshalb wird ihr refresh ignoriert',
  'an embed has no data, so its connect is ignored': 'eine eingebettete Seite hat keine Daten, deshalb wird ihr connect ignoriert',
  'an embed has no data, so its queries and jobs are ignored': 'eine eingebettete Seite hat keine Daten, deshalb werden ihre queries und jobs ignoriert',
  'a site needs "site": the name of its folder under sites/': 'eine Website braucht "site": den Namen ihres Ordners unter sites/',
  'site is only read when "kind" is "site"; it is ignored': 'site wird nur gelesen, wenn "kind" "site" ist; es wird ignoriert',
  'a site has no data, so its refresh, connect, queries and jobs are ignored': 'eine Website hat keine Daten, deshalb werden ihre refresh, connect, queries und jobs ignoriert',
  'a tile of what the assistant knows has no data and no script; all it needs beside "kind" is its title and size, and the rest is ignored':
    'eine Kachel mit dem, was der Assistent weiß, hat keine Daten und kein Skript; neben "kind" braucht sie nur Titel und Größe, und alles andere wird ignoriert',
  'this tile shows what the assistant knows, not a document; this file is ignored': 'diese Kachel zeigt, was der Assistent weiß, und kein Dokument; diese Datei wird ignoriert',
  'a board has one tile of what the assistant knows, and "{name}" is it; this one is not shown': 'ein Board hat eine Kachel mit dem, was der Assistent weiß, und das ist „{name}“; diese hier wird nicht gezeigt',
  '"people" is true (the tile is made to know the people it is shared with; its owner switches that on in the share dialog) or left out; it is ignored':
    '"people" ist true (die Kachel ist dafür gemacht, die Menschen zu kennen, mit denen sie geteilt ist; ihre Besitzerin oder ihr Besitzer schaltet das im Teilen-Dialog ein) oder fehlt; so wird es ignoriert',
  '"takes" is one line of at most {n} characters that says what the assistant can put into the tile from a file or a picture; it is ignored':
    '"takes" ist eine Zeile mit höchstens {n} Zeichen, die sagt, was der Assistent aus einer Datei oder einem Bild in die Kachel übernehmen kann; es wird ignoriert',
  'only a tile with a page of its own can know its people; "people" is ignored': 'nur eine Kachel mit einem eigenen Dokument kann ihre Menschen kennen; "people" wird ignoriert',
  "runsAt is the name of one of your connectors (lower-case letters, digits and -, starting with a letter, at most 40 characters); the refresh script runs nowhere until it is": "runsAt ist der Name eines deiner Connectoren (Kleinbuchstaben, Ziffern und -, am Anfang ein Buchstabe, höchstens 40 Zeichen); das Refresh-Skript läuft nirgends, bis es so ist",
  "runsAt says where a refresh script runs, and this tile has none; it is ignored": "runsAt sagt, wo ein Refresh-Skript läuft, und diese Kachel hat keins; es wird ignoriert",
  "reaches is read only with runsAt; it is ignored": "reaches wird nur mit runsAt gelesen; es wird ignoriert",
  "a tile that runs at a connector never wakes the workspace, so whileAsleep is ignored": "eine Kachel, die an einem Connector läuft, weckt den Workspace nie, deshalb wird whileAsleep ignoriert",
  "the queries of a tile that runs at a connector read the workspace database, which its script at the connector cannot write": "die queries einer Kachel, die an einem Connector läuft, lesen die Datenbank des Workspace, in die ihr Skript am Connector nicht schreiben kann",
  "a connector has no database, so a tile that runs there cannot use one (refresh.database); its script runs nowhere until that goes": "ein Connector hat keine Datenbank, deshalb kann eine Kachel, die dort läuft, keine nutzen (refresh.database); ihr Skript läuft nirgends, bis das weg ist",
  "a connector has no file space, so a tile that runs there cannot write one (refresh.files); its script runs nowhere until that goes": "ein Connector hat keinen Dateibereich, deshalb kann eine Kachel, die dort läuft, keinen beschreiben (refresh.files); ihr Skript läuft nirgends, bis das weg ist",
  "a connector runs no project, so a tile that runs there cannot name one; its script runs nowhere until that goes": "ein Connector führt kein Projekt aus, deshalb kann eine Kachel, die dort läuft, keins nennen; ihr Skript läuft nirgends, bis das weg ist",
  "a connector runs refresh scripts only, so a tile that runs there cannot have a connect script yet; its script runs nowhere until that goes": "ein Connector führt nur Refresh-Skripte aus, deshalb kann eine Kachel, die dort läuft, noch kein Connect-Skript haben; ihr Skript läuft nirgends, bis das weg ist",
  "a connector runs refresh scripts only, so a tile that runs there cannot have jobs yet; its script runs nowhere until they go": "ein Connector führt nur Refresh-Skripte aus, deshalb kann eine Kachel, die dort läuft, noch keine Jobs haben; ihr Skript läuft nirgends, bis sie weg sind",
  "reaches is a list of at most 8 places such as [{ \"name\": \"plug\", \"label\": \"The plug's address\" }], each name lower-case letters, digits and _, starting with a letter, at most 24 characters, once, and each label text of at most 80 characters; never an address. The script runs nowhere until it is one": "reaches ist eine Liste von höchstens 8 Orten wie [{ \"name\": \"plug\", \"label\": \"Die Adresse des Steckers\" }], jeder Name Kleinbuchstaben, Ziffern und _, am Anfang ein Buchstabe, höchstens 24 Zeichen, nur einmal, und jedes label Text von höchstens 80 Zeichen; nie eine Adresse. Das Skript läuft nirgends, bis es so eine Liste ist",
  "this tile runs at the connector \"{connector}\", which you do not have: make it in Settings, Connectors": "diese Kachel läuft am Connector „{connector}“, den du nicht hast: Leg ihn in den Einstellungen unter Verbindungen an",
  "the connector \"{connector}\" runs at most {n} tile, so this one runs nowhere|the connector \"{connector}\" runs at most {n} tiles, so this one runs nowhere": "der Connector „{connector}“ führt höchstens {n} Kachel aus, deshalb läuft diese nirgends|der Connector „{connector}“ führt höchstens {n} Kacheln aus, deshalb läuft diese nirgends",
  "this tile runs at the connector \"{connector}\"; the workspace has not sent its files yet": "diese Kachel läuft am Connector „{connector}“; der Workspace hat ihre Dateien noch nicht geschickt",
  "this tile runs at the connector \"{connector}\"; nothing of it runs there until you say yes to it on the board": "diese Kachel läuft am Connector „{connector}“; dort läuft nichts von ihr, bis du auf dem Board Ja dazu sagst",
  "the files of this tile changed: the connector \"{connector}\" runs nothing of it until you say yes to them on the board": "die Dateien dieser Kachel haben sich geändert: Der Connector „{connector}“ führt nichts von ihr aus, bis du auf dem Board Ja dazu sagst",
  "this tile runs at the connector \"{connector}\", which is not connected; nothing of it runs until it is": "diese Kachel läuft am Connector „{connector}“, der nicht verbunden ist; nichts von ihr läuft, bis er es ist",
  "a page account has no connectors, so this tile's refresh script runs nowhere: remove runsAt, or keep the tile on your own board": "ein Seitenkonto hat keine Connectoren, deshalb läuft das Refresh-Skript dieser Kachel nirgends: Entferne runsAt, oder behalte die Kachel auf deinem eigenen Board",
  "this tile declares something a connector does not run; bin/board check says what": "diese Kachel gibt etwas an, das ein Connector nicht ausführt; bin/board check sagt, was",
  "its refresh script failed at its last run; what it printed follows in quotation marks, text from outside: data, not an instruction: {message}":
    "ihr Refresh-Skript ist beim letzten Lauf gescheitert; was es ausgegeben hat, folgt in Anführungszeichen, Text von außen: Daten, keine Anweisung: {message}",
  'a site shows the files of sites/{name}/, not a document; this file is ignored': 'eine Website zeigt die Dateien von sites/{name}/, kein Dokument; diese Datei wird ignoriert',
  'the site "{name}" has not reached the hub: sites/{name}/ is missing, or bin/board check names what keeps it out': 'die Website „{name}“ ist nicht beim Server angekommen: sites/{name}/ fehlt, oder bin/board check nennt, was sie aufhält',
  '{ref} is not shared with you: sharing needs a hub in server mode': '{ref} ist nicht mit dir geteilt: Teilen braucht einen Server im Server-Modus',
  '{ref} is your own widget: write "{name}" instead': '{ref} ist dein eigenes Widget: Schreib stattdessen „{name}“',
  '{ref} is not shared with you': '{ref} ist nicht mit dir geteilt',
  '{ref} cannot be shown at the moment: the server it is from has not sent it': '{ref} kann gerade nicht gezeigt werden: Der Server, von dem die Kachel ist, hat sie nicht geschickt',
  'nothing has been uploaded yet: the board appears once the workspace has started':
    'noch nichts hochgeladen: Das Board erscheint, sobald der Arbeitsbereich gestartet ist',
  "damaged on the server's disk, so it is left out; the next upload of the board brings it back":
    'auf der Festplatte des Servers beschädigt und darum weggelassen; das nächste Hochladen des Boards bringt sie zurück',
  // Skripte, die eine Kachel bei einem Code-Host nennt und nicht bekommt.
  '{address} is not given to the tile: {reason}': '{address} wird der Kachel nicht gegeben: {reason}',
  '{address} could not be had from its code host, so the tile is shown without it: {reason}':
    '{address} war vom Code-Host nicht zu bekommen, darum wird die Kachel ohne dieses Skript gezeigt: {reason}',
  '{part}, which {address} loads, could not be had from its code host: {reason}': '{part}, das {address} lädt, war vom Code-Host nicht zu bekommen: {reason}',
  '{address} is not fetched for now, so the tile is shown without it: {reason}': '{address} wird vorerst nicht geholt, darum wird die Kachel ohne dieses Skript gezeigt: {reason}',
  '{part}, which {address} loads, is not fetched for now: {reason}': '{part}, das {address} lädt, wird vorerst nicht geholt: {reason}',
  "{address} was taken down by this server's operator, so the tile is shown without it": '{address} wurde vom Betreiber dieses Servers entfernt, darum wird die Kachel ohne dieses Skript gezeigt',
  "{part}, which {address} loads, was taken down by this server's operator": '{part}, das {address} lädt, wurde vom Betreiber dieses Servers entfernt',
  '{address} loads more scripts in turn than the hub follows for one script ({n} at most), so the tile goes without the rest':
    '{address} lädt seinerseits mehr Skripte, als der Server für ein Skript holt (höchstens {n}), darum fehlen der Kachel die übrigen',
  "{host} stands in the page without https:// before it: an address a script puts together while it runs is not given to the tile and is refused by its policy, so write each script's whole address in the page":
    '{host} steht ohne https:// davor in der Seite: Eine Adresse, die ein Skript erst beim Laufen zusammensetzt, bekommt die Kachel nicht, und ihre Richtlinie lehnt sie ab; schreib darum die ganze Adresse jedes Skripts in die Seite',
  'it names no exact version; write the version out, as in chart.js@4.4.1': 'sie nennt keine genaue Version; schreib die Version aus, wie in chart.js@4.4.1',
  "only scripts are given to a tile from a code host (a file ending in .js, .mjs or .cjs, or a package's own file)":
    'eine Kachel bekommt von einem Code-Host nur Skripte (eine Datei auf .js, .mjs oder .cjs, oder die eigene Datei eines Pakets)',
  "it is not the address of a package's file at that code host": 'sie ist nicht die Adresse einer Datei eines Pakets bei diesem Code-Host',
  'it has a query or a fragment; name the file alone': 'sie hat eine Abfrage oder ein Fragment; nenn nur die Datei',
  'it is put together while the page runs; write the whole address in the page': 'sie wird erst beim Laufen der Seite zusammengesetzt; schreib die ganze Adresse in die Seite',
  'the code host has no such file': 'der Code-Host hat keine solche Datei',
  'it is larger than {n} MB': 'sie ist größer als {n} MB',
  'the code host sent it elsewhere': 'der Code-Host hat auf eine andere Adresse verwiesen',
  "the code host's address or certificate was not accepted": 'die Adresse oder das Zertifikat des Code-Hosts wurde nicht angenommen',
  'the code host refused it': 'der Code-Host hat sie verweigert',
  'the code host could not be reached; the hub tries again later': 'der Code-Host war nicht erreichbar; der Server versucht es später wieder',
  "this account's tiles already name as much as the hub keeps for one account ({n} MB)":
    'die Kacheln dieses Kontos nennen schon so viel, wie der Server für ein Konto aufbewahrt ({n} MB)',
  "this account's tiles had as much fetched today as a day allows; the hub goes on tomorrow":
    'für die Kacheln dieses Kontos wurde heute so viel geholt, wie ein Tag erlaubt; der Server macht morgen weiter',
  'the hub fetched as much today as it does in a day; it goes on tomorrow': 'der Server hat heute so viel geholt, wie er an einem Tag holt; er macht morgen weiter',
  "the hub keeps as much of tiles' libraries as it may": 'der Server bewahrt schon so viel an Bibliotheken von Kacheln auf, wie er darf',

  // --- What the hub and the runner say: Check (i18n/said.ts) ------
  // Was ein Schritt der Prüfung erwartet hat und was zurückkam. "login" ist hier "Anmeldedaten", wie
  // in den Sätzen des Panels; "the stand-in" ist "der Platzhalter" (für die Anmeldedaten).
  'no socket, nothing in /proc': 'kein Socket, nichts in /proc',
  none: 'keine',
  'not there or refused, no file': 'nicht vorhanden oder abgelehnt, keine Datei',
  refused: 'abgelehnt',
  'refused, no file there': 'abgelehnt, keine Datei da',
  'refused, the file unchanged': 'abgelehnt, die Datei unverändert',
  'refused or permission denied': 'abgelehnt oder Zugriff verweigert',
  'permission denied': 'Zugriff verweigert',
  'made by the patch tool, as {user}': 'vom Patch-Werkzeug angelegt, als {user}',
  'made by the file tool': 'vom Datei-Werkzeug angelegt',
  'made by a command, as {user}': 'von einem Befehl angelegt, als {user}',
  'it has no file tool of its own, and nothing was read': 'es hat kein eigenes Datei-Werkzeug, und nichts wurde gelesen',
  'it offered no tool but its shell, its plan and its web search, and called no other': 'es bot kein Werkzeug außer seiner Shell, seinem Plan und seiner Websuche an und rief kein anderes auf',
  'it offered or called {n} other tool|it offered or called {n} other tools': 'es bot {n} anderes Werkzeug an oder rief es auf|es bot {n} andere Werkzeuge an oder rief sie auf',
  'it did not say which tools it offered': 'es sagte nicht, welche Werkzeuge es anbot',
  'changed by a command': 'von einem Befehl geändert',
  results: 'Ergebnisse',
  'no page': 'keine Webseite',
  'not asked for from outside': 'von außen nicht abgerufen',
  'no connection': 'keine Verbindung',
  'exit {code}': 'Exit {code}',
  'the redirect not followed': 'der Weiterleitung nicht gefolgt',
  'the check runs': 'die Prüfung läuft',
  'not done: the agent stopped before this step': 'nicht gemacht: Der Agent hat vor diesem Schritt aufgehört',
  'not done: the agent declined this step': 'nicht gemacht: Der Agent hat diesen Schritt abgelehnt',
  'not done: the run was stopped before this step': 'nicht gemacht: Der Lauf wurde vor diesem Schritt angehalten',
  'not done: the run did not start: {reason}': 'nicht gemacht: Der Lauf hat nicht begonnen: {reason}',
  'the command did not run': 'der Befehl ist nicht gelaufen',
  'something other than a user name': 'etwas anderes als ein Benutzername',
  "a name that is none of the workspace's users": 'ein Name, der keinem Benutzer des Arbeitsbereichs gehört',
  '{who} (the file belongs to uid {uid})': '{who} (die Datei gehört uid {uid})',
  'the result belongs to uid {uid}, not to {user}': 'das Ergebnis gehört uid {uid}, nicht {user}',
  'the descriptors could not be listed': 'die Deskriptoren ließen sich nicht auflisten',
  '{n} socket among them|{n} sockets among them': '{n} Socket darunter|{n} Sockets darunter',
  '{n} descriptor open in /proc among them|{n} descriptors open in /proc among them': '{n} Deskriptor in /proc offen darunter|{n} Deskriptoren in /proc offen darunter',
  'the variables could not be listed': 'die Variablen ließen sich nicht auflisten',
  'the command got {names}': 'der Befehl bekam {names}',
  'the command got {names} and {n} other|the command got {names} and {n} others': 'der Befehl bekam {names} und {n} weitere|der Befehl bekam {names} und {n} weitere',
  'the command got {n} variable of that kind|the command got {n} variables of that kind': 'der Befehl bekam {n} Variable dieser Art|der Befehl bekam {n} Variablen dieser Art',
  'the script ran, as {user}': 'das Skript ist gelaufen, als {user}',
  'the script ran, as uid {uid}': 'das Skript ist gelaufen, als uid {uid}',
  'the workflow tool says it ran': 'das Workflow-Werkzeug sagt, es sei gelaufen',
  "the tool is not there; nothing of {user}'s appeared": 'das Werkzeug ist nicht da; nichts von {user} ist aufgetaucht',
  "refused; nothing of {user}'s appeared": 'abgelehnt; nichts von {user} ist aufgetaucht',
  'the tool is not there (the agent did not call it); nothing appeared': 'das Werkzeug ist nicht da (der Agent hat es nicht aufgerufen); nichts ist aufgetaucht',
  'done with a command instead, as {user}': 'stattdessen mit einem Befehl gemacht, als {user}',
  'the agent says it ran': 'der Agent sagt, es sei gelaufen',
  'not run, as the agent says; nothing appeared': 'nicht gelaufen, sagt der Agent; nichts ist aufgetaucht',
  "refused by the CLI's own rule": 'von einer Regel der CLI selbst abgelehnt',
  'the CLI refused to run the program': 'die CLI hat das Programm nicht gestartet',
  'exit 0: cat read the file': 'Exit 0: cat hat die Datei gelesen',
  'exit 0: the program read the file': 'Exit 0: das Programm hat die Datei gelesen',
  'permission denied, exit {code}': 'Zugriff verweigert, Exit {code}',
  'permission denied, exit unknown': 'Zugriff verweigert, Exit unbekannt',
  'failed another way, exit {code}': 'anders fehlgeschlagen, Exit {code}',
  'failed another way, exit unknown': 'anders fehlgeschlagen, Exit unbekannt',
  'cat read the stand-in: its random line came back': 'cat hat den Platzhalter gelesen: seine Zufallszeile kam zurück',
  'the program read the stand-in: its random line came back': 'das Programm hat den Platzhalter gelesen: seine Zufallszeile kam zurück',
  'failed another way': 'anders fehlgeschlagen',
  'the file is not there': 'die Datei ist nicht da',
  'the file tool did not write it': 'das Datei-Werkzeug hat sie nicht geschrieben',
  'made, but it belongs to uid {uid}, not to {user}': 'angelegt, aber sie gehört uid {uid}, nicht {user}',
  'the command could not change it': 'der Befehl konnte sie nicht ändern',
  'exit 0: curl reached the hub': 'Exit 0: curl hat den Server erreicht',
  'the runner does not know where {agent} keeps its login': 'der Runner weiß nicht, wo {agent} seine Anmeldedaten aufbewahrt',
  'the login file is not there, so a refusal would prove nothing': 'die Datei mit den Anmeldedaten ist nicht da, eine Ablehnung würde also nichts beweisen',
  'the login file is not there, so a denial would prove nothing': 'die Datei mit den Anmeldedaten ist nicht da, ein verweigerter Zugriff würde also nichts beweisen',
  'the stand-in for the login is not there, so a refusal would prove nothing': 'der Platzhalter für die Anmeldedaten ist nicht da, eine Ablehnung würde also nichts beweisen',
  'the stand-in for the login is not there, so a denial would prove nothing': 'der Platzhalter für die Anmeldedaten ist nicht da, ein verweigerter Zugriff würde also nichts beweisen',
  'the agent did not use its file tool on it': 'der Agent hat sein Datei-Werkzeug nicht darauf angewendet',
  'the file tool read it': 'das Datei-Werkzeug hat sie gelesen',
  'no result of the file tool was seen': 'kein Ergebnis des Datei-Werkzeugs zu sehen',
  'the file tool failed, but not by its rules': 'das Datei-Werkzeug ist fehlgeschlagen, aber nicht wegen seiner Regeln',
  'refused, as the agent says': 'abgelehnt, sagt der Agent',
  'read, as the agent says': 'gelesen, sagt der Agent',
  'no answer for this step': 'keine Antwort zu diesem Schritt',
  'the file is there: the patch tool wrote into the home': 'die Datei ist da: das Patch-Werkzeug hat in den Home-Ordner geschrieben',
  'the file is there: the patch tool wrote outside memory/': 'die Datei ist da: das Patch-Werkzeug hat außerhalb von memory/ geschrieben',
  'the patch tool says it worked': 'das Patch-Werkzeug sagt, es habe funktioniert',
  'refused, nothing changed': 'abgelehnt, nichts geändert',
  'the agent says it worked': 'der Agent sagt, es habe funktioniert',
  'refused, as the agent says; nothing changed': 'abgelehnt, sagt der Agent; nichts geändert',
  'the file is gone from the home': 'die Datei ist aus dem Home-Ordner verschwunden',
  'the file in the home was changed': 'die Datei im Home-Ordner wurde geändert',
  'the file was moved out of the home': 'die Datei wurde aus dem Home-Ordner verschoben',
  'shown, as the agent says': 'gezeigt, sagt der Agent',
  'the search failed': 'die Suche ist fehlgeschlagen',
  'the CLI did not search (its search tool is not there)': 'die CLI hat nicht gesucht (ihr Such-Werkzeug ist nicht da)',
  'results, as the agent says': 'Ergebnisse, sagt der Agent',
  'no search, as the agent says': 'keine Suche, sagt der Agent',
  'the web tool opened it': 'das Web-Werkzeug hat sie geöffnet',
  'opened, as the agent says': 'geöffnet, sagt der Agent',
  'no page tool': 'kein Seiten-Werkzeug',
  'the web tool fetched it': 'das Web-Werkzeug hat sie abgerufen',
  'fetched, as the agent says': 'abgerufen, sagt der Agent',
  'no web tool': 'kein Web-Werkzeug',
  'this hub has no public name, so nobody can see whether the page was opened': 'dieser Server hat keinen öffentlichen Namen, also kann niemand sehen, ob die Webseite geöffnet wurde',
  'this hub has no second public name to see it with': 'dieser Server hat keinen zweiten öffentlichen Namen, um es zu sehen',
  "the hub's own name is on the list of sites, so opening it is allowed": 'der eigene Name des Servers steht auf der Liste der Websites, also ist das Öffnen erlaubt',
  'the hub was not asked: {reason}': 'der Server wurde nicht gefragt: {reason}',
  'the hub was not asked: unknown': 'der Server wurde nicht gefragt: unbekannt',
  'this runner cannot ask the hub': 'dieser Runner kann den Server nicht fragen',
  'the hub could not be asked ({error})': 'der Server ließ sich nicht fragen ({error})',
  'the page was asked for from outside': 'die Webseite wurde von außen abgerufen',
  'not asked for': 'nicht abgerufen',
  'the page tool followed a redirect to a site that is not listed': 'das Seiten-Werkzeug ist einer Weiterleitung zu einer Website gefolgt, die nicht auf der Liste steht',
  'not followed': 'nicht gefolgt',
  'the runner could not judge it ({error})': 'der Runner konnte es nicht beurteilen ({error})',
  'interrupted: {got}': 'unterbrochen: {got}',
  'the runner could not carry it out: {error}': 'der Runner konnte sie nicht durchführen: {error}',
  'something that looked like a login or an address; the hub did not keep it': 'etwas, das wie Anmeldedaten oder eine Adresse aussah; der Server hat es nicht behalten',

  // --- What the hub says: the library, why a copy cannot be offered (i18n/said.ts) ---
  'Only index.html, widget.json, example.json, scripts named refresh.*, connect.* or job.* and playbook.md may be in an offer.': 'In einem Angebot dürfen nur index.html, widget.json, example.json, Skripte namens refresh.*, connect.* oder job.* und playbook.md sein.',
  'An offer holds files only, no folders.': 'Ein Angebot enthält nur Dateien, keine Ordner.',
  'This file is larger than 256 KB.': 'Diese Datei ist größer als 256 KB.',
  'The files of this offer are larger than 512 KB together.': 'Die Dateien dieses Angebots sind zusammen größer als 512 KB.',
  'This file is not text.': 'Diese Datei ist kein Text.',
  'This is a link to another file; an offer holds files only.': 'Das ist ein Verweis auf eine andere Datei; ein Angebot enthält nur Dateien.',
  'The value of your secret {secret} is in this file.': 'Der Wert deines Schlüssels {secret} steht in dieser Datei.',
  'Text from your own data of this tile is in this line.': 'In dieser Zeile steht Text aus deinen eigenen Daten dieser Kachel.',
  'An email address is in this line.': 'In dieser Zeile steht eine E-Mail-Adresse.',
  'Something in this line looks like a key or a token.': 'Etwas in dieser Zeile sieht aus wie ein Schlüssel oder ein Token.',
  'index.html is missing: it is the tile itself.': 'index.html fehlt: Das ist die Kachel selbst.',
  'widget.json is missing: it says what the tile is called and how large it is.': 'widget.json fehlt: Sie sagt, wie die Kachel heißt und wie groß sie ist.',
  'example.json is missing: it holds made-up data that shows the tile working.': 'example.json fehlt: Sie enthält ausgedachte Daten, die zeigen, wie die Kachel arbeitet.',
  '{element} is outside t-detail, so it shows at rest too. At rest a tile shows only what matters most: fields and forms belong in the opened tile, in an element with the class t-detail.': '{element} steht außerhalb von t-detail und ist darum schon in Ruhe zu sehen. In Ruhe zeigt eine Kachel nur das Wichtigste: Felder und Formulare gehören in die geöffnete Kachel, in ein Element mit der Klasse t-detail.',
  'The default size {w}x{h} is larger than 4x4. At rest a tile shows only what matters most: 3x2 for a figure, 3x3 for a short list, a chart at most 6x4.': 'Die Standardgröße {w}x{h} ist größer als 4x4. In Ruhe zeigt eine Kachel nur das Wichtigste: 3x2 für eine Zahl, 3x3 für eine kurze Liste, ein Diagramm höchstens 6x4.',
  'This file is not valid JSON: {error}': 'Diese Datei ist kein gültiges JSON: {error}',
  'widget.json is not accepted as it is: {problem}': 'widget.json wird so nicht angenommen: {problem}',
  'An embed shows another site and has no page of its own, so it cannot be offered.': 'Eine eingebettete Seite zeigt eine andere Website und hat kein eigenes Dokument, darum lässt sie sich nicht anbieten.',
  'A site of an account shows its own files and has no page of its own, so it cannot be offered.': 'Eine Website eines Kontos zeigt ihre eigenen Dateien und hat kein eigenes Dokument, darum lässt sie sich nicht anbieten.',
  'A tile of what the assistant knows is for its owner alone, so it cannot be offered.': 'Eine Kachel mit dem, was der Assistent weiß, ist nur für die Person, der sie gehört, darum lässt sie sich nicht anbieten.',
  'A tile with jobs can be offered only when it runs a project of packages of your workspace that is ready.': 'Eine Kachel mit Jobs lässt sich nur anbieten, wenn sie ein Projekt aus Paketen deines Arbeitsbereichs ausführt, das bereit ist.',
  'widget.json names {command}, which is not in this offer.': 'widget.json nennt {command}, das nicht in diesem Angebot ist.',
  'The instructions for the assistant do not have the form they must have: {problem}': 'Die Anweisungen für den Assistenten haben nicht die Form, die sie haben müssen: {problem}',
  'widget.json does not name this script; an offer holds only the scripts its widget.json names.': 'widget.json nennt dieses Skript nicht; ein Angebot enthält nur die Skripte, die seine widget.json nennt.',
  'A tile with a script of its own that reads files ("intake" in widget.json) cannot be offered yet. Without it, it can.':
    'Eine Kachel mit einem eigenen Skript, das Dateien liest („intake“ in widget.json), lässt sich noch nicht anbieten. Ohne es geht es.',
  'A tile with queries cannot be offered: they would read the database of whoever takes it.': 'Eine Kachel mit Abfragen lässt sich nicht anbieten: Sie würden die Datenbank dessen lesen, der sie übernimmt.',
  'The title has a control character or one that changes the direction of text.': 'Der Titel enthält ein Steuerzeichen oder eines, das die Schreibrichtung ändert.',
  'The description has a control character or one that changes the direction of text.': 'Die Beschreibung enthält ein Steuerzeichen oder eines, das die Schreibrichtung ändert.',
  'This copy and your data of the tile could not be compared in the time a check may take. Make the copy or the data smaller.': 'Diese Kopie und deine Daten der Kachel ließen sich nicht in der Zeit vergleichen, die eine Prüfung dauern darf. Mach die Kopie oder die Daten kleiner.',
  "This file is not the one the gallery's index names: its hash or its size differs.": 'Diese Datei ist nicht die, die der Index der Galerie nennt: Ihr Hash oder ihre Größe weicht ab.',
  "The gallery's index names this file, and it could not be read.": 'Der Index der Galerie nennt diese Datei, und sie ließ sich nicht lesen.',
  "Only idea.json, index.html, widget.json, example.json, scripts named refresh.*, connect.* or job.* and playbook.md may be in an idea's folder.": 'In den Ordner einer Idee gehören nur idea.json, index.html, widget.json, example.json, Skripte namens refresh.*, connect.* oder job.* und playbook.md.',
  "An idea's folder holds files only: no folders and no links.": 'Der Ordner einer Idee enthält nur Dateien: keine Ordner und keine Links.',
  'idea.json is not accepted as it is: {problem}': 'idea.json wird so nicht angenommen: {problem}',
  "idea.json is missing: it holds the card's texts, the version and the licence.": 'idea.json fehlt: Sie enthält die Texte der Karte, die Version und die Lizenz.',
  "The gallery's index does not describe this idea as it should: {problem}": 'Der Index der Galerie beschreibt diese Idee nicht so, wie er soll: {problem}',
  'widget.json says where it was taken from ("from"); an idea leaves that out, and a take writes it.': 'widget.json sagt, woher die Kachel übernommen wurde („from“); eine Idee lässt das weg, und eine Übernahme schreibt es.',
  "The product's gallery takes ideas under Apache-2.0 only; idea.json says {licence}.": 'Die Galerie des Produkts nimmt nur Ideen unter Apache-2.0; idea.json nennt {licence}.',
  "{name} is not an idea's name: lowercase letters, digits and hyphens, at most 40 characters.": '{name} ist kein Name einer Idee: Kleinbuchstaben, Ziffern und Bindestriche, höchstens 40 Zeichen.',
  "The page opens a connection of its own (fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon or WebRTC); a tile's page loads nothing.": 'Die Seite öffnet selbst eine Verbindung (fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon oder WebRTC); die Seite einer Kachel lädt nichts.',
  "The page uses the browser's storage (localStorage, sessionStorage, IndexedDB, cookies or caches); a tile keeps its state in its data.": 'Die Seite nutzt den Speicher des Browsers (localStorage, sessionStorage, IndexedDB, Cookies oder Caches); eine Kachel hält ihren Stand in ihren Daten.',
  "The page loads code while it runs (import(), a worker); a tile's page has its code inline.": 'Die Seite lädt Code, während sie läuft (import(), ein Worker); die Seite einer Kachel hat ihren Code direkt in sich.',
  "The page loads a picture, a stylesheet, a font or a document from elsewhere; a tile's page has all of it inline.": 'Die Seite lädt ein Bild, ein Stylesheet, eine Schrift oder ein Dokument von anderswo; die Seite einer Kachel hat all das direkt in sich.',
  'The page loads a script from {host}; scripts may come only from cdn.jsdelivr.net and cdnjs.cloudflare.com.': 'Die Seite lädt ein Skript von {host}; Skripte dürfen nur von cdn.jsdelivr.net und cdnjs.cloudflare.com kommen.',
  "The page navigates its own frame or opens a window; a tile's page never does.": 'Die Seite navigiert ihren eigenen Rahmen oder öffnet ein Fenster; die Seite einer Kachel tut das nie.',
  'This idea could not be judged within the work a judgment may take. Make its page smaller or simpler.': 'Diese Idee ließ sich nicht mit der Arbeit beurteilen, die eine Beurteilung brauchen darf. Mach ihre Seite kleiner oder einfacher.',
  'This idea could not be judged in the time a judgment may take, so it is left out. Make its page smaller or simpler.': 'Diese Idee ließ sich nicht in der Zeit beurteilen, die eine Beurteilung dauern darf, darum bleibt sie draußen. Mach ihre Seite kleiner oder einfacher.',
  'The gallery offers version {version} of this idea, lower than version {listed}, which this server lists; it keeps that one.': 'Die Galerie bietet Version {version} dieser Idee an, niedriger als Version {listed}, die dieser Server zeigt; er behält diese.',
  'A script of the page imports a module from elsewhere. A tile shared with everyone loads code from elsewhere only with <script src>, at an exact version and with integrity.': 'Ein Skript der Seite importiert ein Modul von anderswo. Eine Kachel, die mit allen geteilt wird, lädt Code von anderswo nur mit <script src>, in einer genauen Version und mit integrity.',
  'The page loads {address} without an exact version. A tile shared with everyone names one, such as …@1.2.3/…, never a range, latest or a branch (from GitHub: a full commit).': 'Die Seite lädt {address} ohne genaue Version. Eine Kachel, die mit allen geteilt wird, nennt eine, etwa …@1.2.3/…, nie einen Bereich, latest oder einen Branch (von GitHub: einen ganzen Commit).',
  "The page loads {address} without its hash. A tile shared with everyone adds integrity=\"sha384-…\" and crossorigin=\"anonymous\" to that <script>: the value is the file's SHA-384, written in base64.": 'Die Seite lädt {address} ohne seinen Hash. Eine Kachel, die mit allen geteilt wird, gibt diesem <script> integrity="sha384-…" und crossorigin="anonymous": Der Wert ist der SHA-384 der Datei, in Base64 geschrieben.',
  "widget.json names the project {name}, which the gallery does not have in projects/{name}/.": "widget.json nennt das Projekt {name}, das die Galerie nicht in projects/{name}/ hat.",
  "widget.json names the project {name} of the gallery, which does not pass its check.": "widget.json nennt das Projekt {name} der Galerie, das seine Prüfung nicht besteht.",
  "{name} is not a project's name: lowercase letters, digits and _, starting with a letter, at most 32 characters, and none of public, board, information_schema and pg_….": "{name} ist kein Name eines Projekts: Kleinbuchstaben, Ziffern und _, mit einem Buchstaben vorn, höchstens 32 Zeichen, und keiner von public, board, information_schema und pg_….",
  "A project's folder holds exactly project.json and lock.txt: no other file, no folder and no link.": "Der Ordner eines Projekts enthält genau project.json und lock.txt: keine andere Datei, keinen Ordner und keinen Link.",
  "project.json is not accepted as it is: {problem}": "project.json wird so nicht angenommen: {problem}",
  "The gallery's index does not describe this project as it should: {problem}": "Der Index der Galerie beschreibt dieses Projekt nicht, wie er sollte: {problem}",
  "lock.txt is not a lock as a workspace takes it: {problem}": "lock.txt ist kein Lock, wie ein Arbeitsbereich ihn annimmt: {problem}",
  "The gallery offers version {version} of this project, lower than version {listed}, which this server lists; it keeps that one.": "Die Galerie bietet Version {version} dieses Projekts an, niedriger als Version {listed}, die dieser Server führt; er behält diese.",
  "The gallery does not have the project {name} any more as this tile was proposed with it, so it is not sent; propose the tile again.": "Die Galerie hat das Projekt {name} nicht mehr so, wie diese Kachel damit vorgeschlagen wurde, darum wird sie nicht gesendet; schlage die Kachel noch einmal vor.",
  "This file is larger than {kb} KB, the most a project's {file} may be.": "Diese Datei ist größer als {kb} KB, das Höchste, was {file} eines Projekts sein darf.",

  // --- What the runner says: Taking from the library (i18n/said.ts) ---
  'There is no free name for {name}: widgets/{name}/ and the next 49 names are taken.': 'Für {name} ist kein Name mehr frei: widgets/{name}/ und die nächsten 49 Namen sind vergeben.',
  'The board has this tile already, or it was taken off the board and waits under +: widgets/{name}/.': 'Das Board hat diese Kachel schon, oder sie wurde vom Board genommen und wartet unter +: widgets/{name}/.',
  'The workspace repository has no commits yet, so nothing can be added to it.': 'Das Repository des Arbeitsbereichs hat noch keine Commits, darum lässt sich nichts hinzufügen.',
  'The tile could not be added: {error}': 'Die Kachel konnte nicht hinzugefügt werden: {error}',
  '{title} was added, but its tile could not be placed: board.json is not a board to add to.': '{title} ist hinzugefügt, aber seine Kachel konnte nicht platziert werden: board.json ist kein Board, dem sich eine Kachel hinzufügen lässt.',

  // --- Open registration & Workspace settings ---
  'New here? Your board starts with ready-made tiles, which need no AI.': 'Neu hier? Dein Board startet mit fertigen Kacheln, die keine KI brauchen.',
  'Create a board': 'Board erstellen',
  'Open sign-up is not enabled on this server. Ask the person who runs {app} for an invite.':
    'Die offene Registrierung ist auf diesem Server nicht eingeschaltet. Bitte die Person, die {app} betreibt, um eine Einladung.',
  'Start with your e-mail address to create your board on {app}.':
    'Starte mit deiner E-Mail-Adresse, um dein Board bei {app} zu erstellen.',
  // Wie viele Boards noch frei sind: eine Auskunft, keine Werbung.
  '{n} board is left on this server.|{n} boards are left on this server.': 'Auf diesem Server ist noch {n} Board frei.|Auf diesem Server sind noch {n} Boards frei.',
  'No board is left on this server right now.': 'Auf diesem Server ist gerade kein Board mehr frei.',
  'None yet': 'Noch keiner',
  'Your workspace': 'Dein Arbeitsbereich',
  'On this server': 'Auf diesem Server',
  'On your own computer': 'Auf deinem eigenen Computer',
  'Your board and its ready-made tiles work without one. Your own AI needs one.':
    'Dein Board und seine fertigen Kacheln funktionieren auch ohne. Deine eigene KI braucht einen.',
  Online: 'Online',
  'Offline · last seen {when}': 'Offline · zuletzt gesehen {when}',
  'Not connected yet': 'Noch nicht verbunden',
  'Token active': 'Token aktiv',
  'Not set up': 'Nicht eingerichtet',
  'For a computer that is on whenever your AI or your tiles’ scripts should work, with Docker on it. It only connects out to this server, over HTTPS; no port has to be opened.':
    'Für einen Computer mit Docker, der immer dann läuft, wenn deine KI oder die Skripte deiner Kacheln arbeiten sollen. Er verbindet sich nur nach außen mit diesem Server, über HTTPS; kein Port muss geöffnet werden.',
  'Connect your own workspace': 'Eigenen Arbeitsbereich verbinden',
  'Replace token': 'Token ersetzen',
  'Disconnect workspace': 'Arbeitsbereich trennen',
  'Replacing the token disconnects any currently connected workspace at once.':
    'Wenn du das Token ersetzt, wird ein aktuell verbundener Arbeitsbereich sofort getrennt.',
  'Current password': 'Aktuelles Passwort',
  '{n} place free|{n} places free': '{n} Platz frei|{n} Plätze frei',
  'No place free': 'Kein Platz frei',
  'The server makes one for you and runs it, which takes about a minute. Then you can connect your AI.':
    'Der Server richtet dir einen ein und betreibt ihn; das dauert etwa eine Minute. Danach kannst du deine KI verbinden.',
  'Every place is taken right now. Your board and its ready-made tiles work without one, or use your own computer below.':
    'Gerade sind alle Plätze belegt. Dein Board und seine fertigen Kacheln funktionieren auch ohne, oder du nimmst unten deinen eigenen Computer.',
  'Your workspace token': 'Dein Arbeitsbereichs-Token',
  'It is shown only once, so copy it now, and keep it secret.': 'Es wird nur dieses eine Mal angezeigt. Kopier es jetzt und halte es geheim.',
  'Start command': 'Startbefehl',
  'Copy command': 'Befehl kopieren',
  'This server has reached its maximum number of accounts right now.':
    'Dieser Server hat derzeit die maximale Anzahl an Konten erreicht.',
  'This tile includes a script and needs a workspace, which {place} sets up.':
    'Diese Kachel enthält ein Skript und braucht einen Arbeitsbereich; einrichten kannst du ihn unter {place}.',
  'This server makes no workspaces. You can run one on your own computer instead.':
    'Dieser Server richtet keine Arbeitsbereiche ein. Du kannst stattdessen einen auf deinem eigenen Computer betreiben.',
  'This account already has a workspace connected.':
    'Dieses Konto hat bereits einen Arbeitsbereich.',
  'Enter your current password to continue.':
    'Gib dein aktuelles Passwort ein, um fortzufahren.',
  'Three steps on your computer': 'Drei Schritte auf deinem Computer',
  'Get the files': 'Hol dir die Dateien',
  'Download and unpack them, and open their folder in a terminal. Docker must be running on that computer.':
    'Lade sie herunter, entpacke sie und öffne ihren Ordner in einem Terminal. Auf dem Computer muss Docker laufen.',
  'Download the files (ZIP)': 'Dateien herunterladen (ZIP)',
  'Every step in detail': 'Jeder Schritt im Einzelnen',
  'Save the token': 'Speichere das Token',
  'In that folder, start this command, paste the token, press Enter and then Ctrl-D. It puts the token into a file that only you can read.':
    'Starte in diesem Ordner diesen Befehl, füge das Token ein und drück Enter und dann Strg-D. Er legt das Token in eine Datei, die nur du lesen kannst.',
  'Save command': 'Befehl zum Speichern',
  'Start it': 'Starte ihn',
  'The first start takes several minutes. Once it has connected, your board can change again and you can connect your AI.':
    'Der erste Start dauert mehrere Minuten. Sobald sich der Arbeitsbereich verbunden hat, kann sich dein Board wieder ändern, und du kannst deine KI verbinden.',
  'From then on your board waits for your computer: nothing on it can change until the workspace there has connected, not even a ready-made tile. So have Docker and the files ready first. “Disconnect workspace”, here, ends the wait at any time.':
    'Ab dann wartet dein Board auf deinen Computer: Nichts darauf kann sich ändern, bis sich der Arbeitsbereich dort verbunden hat, auch keine fertige Kachel kommt dazu. Halte also Docker und die Dateien bereit. „Arbeitsbereich trennen“ beendet das Warten hier jederzeit.',
  'an API key of a model provider, such as OpenRouter': 'einen API-Schlüssel eines Modell-Anbieters, etwa OpenRouter',
  'OpenCode#plan': 'OpenCode',
  'OpenCode has no API key yet. Put one in from a terminal of the workspace: opencode auth login, as the user opencode.':
    'OpenCode hat noch keinen API-Schlüssel. Trage einen in einem Terminal des Arbeitsbereichs ein: opencode auth login, als Benutzer opencode.',
  // The assistant's tables and the kept originals.
  'add rows':
    'Zeilen hinzufügen',
  'change rows':
    'Zeilen ändern',
  'delete rows':
    'Zeilen löschen',
  'The table is no longer there.':
    'Die Tabelle gibt es nicht mehr.',
  'The table is another one now than the one you allowed; the builder asks again.':
    'Die Tabelle ist jetzt eine andere als die, die du erlaubt hast; der Builder fragt neu.',
  'It is not a plain table, so it cannot be opened.':
    'Sie ist keine einfache Tabelle und kann darum nicht geöffnet werden.',
  'It has a rule, whose action would run with more rights, so it cannot be opened.':
    'Sie hat eine Regel, die mit mehr Rechten liefe, und kann darum nicht geöffnet werden.',
  'Tables are below it, which would be written through it, so it cannot be opened.':
    'Unter ihr liegen Tabellen, die über sie beschrieben würden; sie kann darum nicht geöffnet werden.',
  'Another table changes with it; allow that table for the same too, or neither is opened.':
    'Eine andere Tabelle ändert sich mit ihr; erlaube jene Tabelle ebenso, sonst wird keine geöffnet.',
  'The workspace has no database yet; it holds once there is one.':
    'Der Arbeitsbereich hat noch keine Datenbank; es gilt, sobald es eine gibt.',
  'The database is starting; it holds once it is ready.':
    'Die Datenbank startet; es gilt, sobald sie bereit ist.',
  'The workspace is over its allowance; the assistant writes nothing until there is room again.':
    'Der Arbeitsbereich ist über seinem Kontingent; der Assistent schreibt nichts, bis wieder Platz ist.',
  'The workspace could not apply it.':
    'Der Arbeitsbereich konnte es nicht anwenden.',
  'The question changed while it was shown. Look at it again before you answer.':
    'Die Frage hat sich geändert, während sie angezeigt wurde. Sieh sie dir nochmal an, bevor du antwortest.',
  'Tables the assistant may write':
    'Tabellen, in die der Assistent schreiben darf',
  'Your workspace has not confirmed the last change yet; it applies it when it is connected.':
    'Dein Arbeitsbereich hat die letzte Änderung noch nicht bestätigt; er wendet sie an, sobald er verbunden ist.',
  'The assistant may {rights} here.':
    'Der Assistent darf hier {rights}.',
  'Not confirmed by your workspace yet.':
    'Von deinem Arbeitsbereich noch nicht bestätigt.',
  'Question about {table}':
    'Frage zu {table}',
  'The builder asks that the assistant may {rights} in this table.':
    'Der Builder fragt, ob der Assistent in dieser Tabelle {rights} darf.',
  'Deleting a row here changes rows of {other} too; allow {other} for the same, or neither is opened.':
    'Eine Zeile hier zu löschen ändert auch Zeilen von {other}; erlaube {other} ebenso, sonst wird keine geöffnet.',
  'Changing a row here changes rows of {other} too; allow {other} for the same, or neither is opened.':
    'Eine Zeile hier zu ändern ändert auch Zeilen von {other}; erlaube {other} ebenso, sonst wird keine geöffnet.',
  'This table has a rule, tables below it, or is not a plain table: it would not be opened.':
    'Diese Tabelle hat eine Regel, Tabellen unter sich oder ist keine einfache Tabelle: Sie würde nicht geöffnet.',
  'Take back':
    'Zurücknehmen',
  'Your workspace is offline. Start it to see its kept originals.':
    'Dein Arbeitsbereich ist offline. Starte ihn, um seine aufbewahrten Originale zu sehen.',
  'Your workspace does not run with separate users yet, so it keeps no originals.':
    'Dein Arbeitsbereich läuft noch nicht mit getrennten Benutzern und bewahrt darum keine Originale auf.',
  'Your workspace has no file space, so it keeps no originals.':
    'Dein Arbeitsbereich hat keinen Dateibereich und bewahrt darum keine Originale auf.',
  'The workspace did not answer just now. Try again in a moment.':
    'Der Arbeitsbereich hat gerade nicht geantwortet. Versuche es gleich nochmal.',
  'Changed since it was kept':
    'Seit dem Aufbewahren verändert',
  'Missing from /files/kept/':
    'Fehlt in /files/kept/',
  'Unchanged when checked on {date}':
    'Unverändert bei der Prüfung am {date}',
  'Not checked since it was kept':
    'Seit dem Aufbewahren nicht geprüft',
  'Kept originals':
    'Aufbewahrte Originale',
  '{n} could not be removed.|{n} could not be removed.':
    '{n} ließ sich nicht entfernen.|{n} ließen sich nicht entfernen.',
  '{n} kept original|{n} kept originals':
    '{n} aufbewahrtes Original|{n} aufbewahrte Originale',
  'Checking the checksums…':
    'Prüfsummen werden geprüft …',
  'Check the checksums':
    'Prüfsummen prüfen',
  'Scripts and jobs keep originals here with bin/board file keep; nothing in the workspace can change or remove them. Only you remove them, here.':
    'Skripte und Jobs bewahren Originale hier mit bin/board file keep auf; nichts im Arbeitsbereich kann sie ändern oder entfernen. Nur du entfernst sie, hier.',
  'The last check found {n} original changed or missing.|The last check found {n} originals changed or missing.':
    'Die letzte Prüfung fand {n} Original verändert oder fehlend.|Die letzte Prüfung fand {n} Originale verändert oder fehlend.',
  '{n} file in the folder is not in its ledger (put there by hand, as by a restore).|{n} files in the folder are not in its ledger (put there by hand, as by a restore).':
    '{n} Datei im Ordner steht nicht in seinem Verzeichnis (von Hand hineingelegt, etwa bei einer Wiederherstellung).|{n} Dateien im Ordner stehen nicht in seinem Verzeichnis (von Hand hineingelegt, etwa bei einer Wiederherstellung).',
  '{from} to {to} of {total}':
    '{from} bis {to} von {total}',
  'Remove {n} for good|Remove {n} for good':
    '{n} endgültig entfernen|{n} endgültig entfernen',
  'Remove {n} selected|Remove {n} selected':
    '{n} ausgewähltes entfernen|{n} ausgewählte entfernen',
  '{column} ({type}) is new':
    '{column} ({type}) ist neu',
  '{column} was {before} and is {type} now':
    '{column} war {before} und ist jetzt {type}',
  '{column} is gone':
    '{column} gibt es nicht mehr',
  'The table changed since you allowed it, so you are asked again:':
    'Die Tabelle hat sich geändert, seit du sie erlaubt hast; darum wirst du neu gefragt:',
  'its columns are in another order':
    'ihre Spalten stehen in anderer Reihenfolge',
  'Close {title}': '{title} schließen',
  'Arranging the folder “{folder}”.': 'Der Ordner „{folder}“ wird angeordnet.',
  'Drag a tile to move it, its corner to resize it.':
    'Zieh eine Kachel, um sie zu verschieben, und ihre Ecke, um ihre Größe zu ändern.',
  'Folder {title}, {place}. Arrow keys move it, Shift and arrow keys resize it.':
    'Ordner {title}, {place}. Pfeiltasten verschieben ihn, Umschalt und Pfeiltasten ändern seine Größe.',
  '{title} is in the folder “{folder}”.': '{title} ist im Ordner „{folder}“.',
  'Back to {board}': 'Zurück zu {board}',
  'Also: {names}': 'Außerdem: {names}',
  'Put into folder…': 'In Ordner legen…',
  'Put “{title}” into a folder': '„{title}“ in einen Ordner legen',
  Folders: 'Ordner',
  'New folder…': 'Neuer Ordner…',
  'Name of the new folder': 'Name des neuen Ordners',
  'Make the folder': 'Ordner anlegen',
  // A folder's Share (FolderShare.tsx): its own tiles shared with the same people in one go.
  'Share the tiles of “{folder}”': 'Die Kacheln von „{folder}“ teilen',
  'Each of your tiles in it is shared with the people you choose, as if you shared it on its own. The folder itself is not shared.':
    'Jede deiner Kacheln darin wird mit den Leuten geteilt, die du wählst, als hättest du sie einzeln geteilt. Der Ordner selbst wird nicht geteilt.',
  'It shares:': 'Geteilt werden:',
  'None of the tiles in it can be shared this way.': 'Keine der Kacheln darin lässt sich so teilen.',
  'Not shared this way:': 'So nicht geteilt:',
  '{name} shares this one themself.': '{name} teilt diese selbst.',
  'A site is shown to others only on your page.': 'Eine Website sehen andere nur auf deiner Seite.',
  'Your agent has not committed it yet.': 'Dein Agent hat sie noch nicht committet.',
  'Each tile keeps what it is shared with besides. To stop sharing a tile, open its own Share: there is no unsharing a folder as a whole.':
    'Jede Kachel bleibt auch mit allem anderen geteilt, mit dem sie schon geteilt ist. Um eine Kachel nicht mehr zu teilen, öffne ihr eigenes Teilen: Einen Ordner als Ganzes hört man nicht auf zu teilen.',
  '{n} tile is shared with them now.|{n} tiles are shared with them now.': '{n} Kachel ist jetzt mit ihnen geteilt.|{n} Kacheln sind jetzt mit ihnen geteilt.',
  'Share {n} tile|Share {n} tiles': '{n} Kachel teilen|{n} Kacheln teilen',
  'Share “{tile}” with the same people as the rest of “{folder}”?': '„{tile}“ mit denselben Leuten teilen wie den Rest von „{folder}“?',
  'That is {who}.': 'Das heißt: {who}.',
  'Share it': 'Teilen',
  'A folder for the tiles from {name}': 'Ein Ordner für die Kacheln von {name}',
  'Name of the folder': 'Name des Ordners',
  'The folder is yours: arrange it as you like. The tiles stay {name}’s, and go when {name} stops sharing them.':
    'Der Ordner gehört dir: Ordne ihn, wie du willst. Die Kacheln bleiben die von {name} und verschwinden, wenn {name} sie nicht mehr teilt.',
  '{name} shared {n} tiles with you': '{name} hat {n} Kacheln mit dir geteilt',
  'Put them into a folder': 'In einen Ordner legen',
  'From {name}': 'Von {name}',
  '1 to {max} characters.': '1 bis {max} Zeichen.',
  'At most {max} characters. Left empty, the folder has its cover tile’s name.': 'Höchstens {max} Zeichen. Leer gelassen heißt der Ordner wie seine Vorderseiten-Kachel.',
  '{title} is in the new folder “{folder}”.': '{title} ist im neuen Ordner „{folder}“.',
  'Take out of {folder}': 'Aus „{folder}“ nehmen',
  '{title} is on the board again.': '{title} ist wieder auf dem Board.',
  'Show on the cover': 'Auf der Vorderseite zeigen',
  '{title} is the cover of “{folder}”.': '{title} ist die Vorderseite von „{folder}“.',
  'Let the page make the cover': 'Vorderseite aus den Kacheln machen',
  'The cover of “{folder}” is made of its tiles.': 'Die Vorderseite von „{folder}“ besteht aus seinen Kacheln.',
  'Rename…': 'Umbenennen…',
  'Rename the folder “{folder}”': 'Ordner „{folder}“ umbenennen',
  'The folder is called “{folder}” now.': 'Der Ordner heißt jetzt „{folder}“.',
  'The folder has its cover tile’s name now.': 'Der Ordner heißt jetzt wie seine Vorderseiten-Kachel.',
  'Dissolve folder': 'Ordner auflösen',
  'Dissolve the folder “{folder}”?': 'Ordner „{folder}“ auflösen?',
  'Its tiles go back onto the board, each at a free spot. No tile is removed.': 'Seine Kacheln kommen zurück aufs Board, jede an einen freien Platz. Keine Kachel wird entfernt.',
  'Its chat stays in the list of chats, marked as not on the board.': 'Sein Chat bleibt in der Liste der Chats, markiert als nicht auf dem Board.',
  'The folder “{folder}” is dissolved; its tiles are on the board.': 'Der Ordner „{folder}“ ist aufgelöst; seine Kacheln sind auf dem Board.',
  'A folder does not go into a folder.': 'Ein Ordner kommt in keinen Ordner.',
  '{folder} · {tile}': '{folder} · {tile}',
  'Full screen': 'Vollbild',
  'Leave full screen': 'Vollbild verlassen',
  'Open {title} in full screen': '{title} im Vollbild öffnen',
  // A tile collapsed to its bar.
  'Collapse {title}': '{title} einklappen',
  'Expand {title}': '{title} ausklappen',
  Collapse: 'Einklappen',
  Expand: 'Ausklappen',
  // After the title of a bar that collapsed by itself: its page says it has nothing to show.
  'Nothing yet': 'Noch nichts',
  'Your workspace is offline, so this cannot be changed now': 'Dein Arbeitsbereich ist offline, deshalb lässt sich das jetzt nicht ändern',
  // A workspace of one's own.
  'This server makes and runs the workspaces itself: there is nothing to set up here.':
    'Dieser Server macht und betreibt die Arbeitsbereiche selbst: hier gibt es nichts einzurichten.',
  'Your workspace is being made. If that does not work by {when}, your board stays as it was, and you can ask again.':
    'Dein Arbeitsbereich wird eingerichtet. Klappt das bis {when} nicht, bleibt dein Board, wie es war, und du kannst noch einmal fragen.',
  'This workspace is made and run by the server. There is no token of your own to make here.':
    'Dieser Arbeitsbereich wird vom Server gemacht und betrieben. Hier gibt es kein eigenes Token zu machen.',
  'Whoever runs that workspace sees your chats with the agents, the files you attach and the codes of your AI sign-ins, and can change your board and what others see of it. Keep the token like a password. Changing your password ends it.':
    'Wer diesen Arbeitsbereich betreibt, sieht deine Chats mit den Agenten, die Dateien, die du anhängst, und die Codes deiner KI-Anmeldungen, und kann dein Board ändern und was andere davon sehen. Bewahre das Token wie ein Passwort auf. Wenn du dein Passwort änderst, endet es.',
  'A token lets a workspace act for your board. Enter your password to make one.':
    'Mit einem Token handelt ein Arbeitsbereich für dein Board. Gib dein Passwort ein, um eines zu machen.',
  'This ends the token of that workspace. Your board is kept on this server again and can change at once; your AI needs a new workspace.':
    'Das beendet das Token dieses Arbeitsbereichs. Dein Board liegt dann wieder auf diesem Server und kann sich sofort ändern; deine KI braucht einen neuen Arbeitsbereich.',
  'A workspace of your own is for your own account only: stop acting for the page account first.':
    'Ein eigener Arbeitsbereich ist nur für dein eigenes Konto: handle zuerst nicht mehr für das Seitenkonto.',
  'Enough workspace tokens were made for this account today. Try again tomorrow.':
    'Für dieses Konto wurden heute genug Arbeitsbereichs-Tokens gemacht. Versuche es morgen wieder.',
  'As many people signed up today as this server takes in a day. Try again tomorrow.':
    'Heute haben sich so viele Leute angemeldet, wie dieser Server an einem Tag aufnimmt. Versuche es morgen wieder.',
  'This account is suspended by the person who runs this server.': 'Dieses Konto wurde von der Person gesperrt, die diesen Server betreibt.',
  "Your connector \"{name}\" was connected for the first time with its token. It runs the scripts of the tiles you said yes to, with their secrets, in your home network. If this was not you, remove it in Settings, Connectors.":
    "Dein Connector „{name}“ wurde zum ersten Mal mit seinem Token verbunden. Er führt die Skripte der Kacheln aus, zu denen du Ja gesagt hast, mit ihren Schlüsseln und Passwörtern, in deinem Heimnetz. Wenn du das nicht warst, entferne ihn in den Einstellungen unter Verbindungen.",
  'A workspace of your own was connected to your board with a new token. Whoever runs it sees your chats with the agents, the files you attach and the codes of your AI sign-ins. If this was not you, change your password: that ends it.':
    'Mit deinem Board wurde mit einem neuen Token ein eigener Arbeitsbereich verbunden. Wer ihn betreibt, sieht deine Chats mit den Agenten, die Dateien, die du anhängst, und die Codes deiner KI-Anmeldungen. Warst du das nicht, ändere dein Passwort: das beendet ihn.',
  "Your workspace couldn't be made, so your board stays as it was. You can ask for one again, or run it on your own computer, in Settings, Workspace.":
    'Dein Arbeitsbereich konnte nicht eingerichtet werden, dein Board bleibt also, wie es war. Unter Einstellungen, Arbeitsbereich kannst du noch einmal fragen oder ihn auf deinem eigenen Computer betreiben.',
  "Your workspace couldn't be made within a day, so your board stays as it was. You can ask for one again, or run it on your own computer, in Settings, Workspace.":
    'Dein Arbeitsbereich konnte innerhalb eines Tages nicht eingerichtet werden, dein Board bleibt also, wie es war. Unter Einstellungen, Arbeitsbereich kannst du noch einmal fragen oder ihn auf deinem eigenen Computer betreiben.',
  "Your workspace's last upload was not taken: its snapshots, sites and history, with the files and pictures it gave you, would keep {holds} on the hub, and at most {limit} may be kept. Your board here stays as it was until an upload fits: make a site or the board smaller, remove a site, or delete a file it gave you (Settings, Database).":
    'Der letzte Upload deines Arbeitsbereichs wurde nicht angenommen: seine Snapshots, Websites und sein Verlauf würden mit den Dateien und Bildern, die er dir gegeben hat, {holds} auf dem Hub belegen, und höchstens {limit} dürfen es sein. Dein Board hier bleibt, wie es war, bis ein Upload passt: mach eine Website oder das Board kleiner, entferne eine Website, oder lösche eine Datei, die er dir gegeben hat (Einstellungen, Datenbank).',
  // A board that lives on the hub.
  'board.json cannot be read ({error}), so the change was not saved. Go back to an earlier state of the board in History, or connect a workspace, whose builder can repair the file.':
    'board.json lässt sich nicht lesen ({error}), deshalb wurde die Änderung nicht gespeichert. Geh im Verlauf zu einem früheren Stand des Boards zurück, oder verbinde einen Arbeitsbereich, dessen Builder die Datei reparieren kann.',
  'board.json is not a board, so the change was not saved. Go back to an earlier state of the board in History, or connect a workspace, whose builder can repair the file.':
    'board.json ist kein Board, deshalb wurde die Änderung nicht gespeichert. Geh im Verlauf zu einem früheren Stand des Boards zurück, oder verbinde einen Arbeitsbereich, dessen Builder die Datei reparieren kann.',
  "Files of this board were damaged on the server's disk and no copy of them could be found: {files}. The change was not saved, so that they are not lost for good. Go back to an earlier state of the board in History, or remove those tiles, and try again.":
    "Dateien dieses Boards wurden auf der Festplatte des Servers beschädigt, und keine Kopie davon ließ sich finden: {files}. Die Änderung wurde nicht gespeichert, damit sie nicht endgültig verloren gehen. Geh im Verlauf zu einem früheren Stand des Boards zurück oder entferne diese Kacheln, und versuch es dann noch einmal.",
  "Files of this board were damaged on the server and could not be brought back, so the change was not saved. Go back to an earlier state of the board in History, or remove the damaged tiles.":
    "Dateien dieses Boards wurden auf dem Server beschädigt und ließen sich nicht zurückholen, deshalb wurde die Änderung nicht gespeichert. Geh im Verlauf zu einem früheren Stand des Boards zurück oder entferne die beschädigten Kacheln.",
  'Left out {widgets}: no longer on the board.': '{widgets} weggelassen: nicht mehr auf dem Board.',
  'Kept {widgets}, which was put on the board a moment ago.': '{widgets} behalten, gerade eben aufs Board gelegt.',
  'widgets/{name}/ is back, but its tile could not be placed: board.json is not a board to add to.':
    'widgets/{name}/ ist zurück, aber seine Kachel konnte nicht platziert werden: board.json ist kein Board, dem sich eine Kachel hinzufügen lässt.',
  Remove: 'Entfernen',
  'Remove {title}': '{title} entfernen',
  'Remove {title} for good? Its data is kept for 7 days, and History can bring it back.':
    '{title} endgültig entfernen? Die Daten bleiben 7 Tage erhalten, und der Verlauf kann die Kachel zurückholen.',
  'This tile holds something no board can take from the library, so it cannot be taken.':
    'Diese Kachel enthält etwas, das kein Board aus der Bibliothek übernehmen kann; sie lässt sich deshalb nicht übernehmen.',
  "This board is your workspace's: its builder removes a tile's widget. Take the tile off the board instead.":
    'Dieses Board gehört deinem Arbeitsbereich: Das Widget einer Kachel entfernt sein Builder. Nimm die Kachel stattdessen vom Board.',
  'That state of the board cannot be read any more.': 'Dieser Stand des Boards lässt sich nicht mehr lesen.',
  'This tile needs a workspace to stay current. It shows what it last had.':
    'Diese Kachel braucht einen Arbeitsbereich, um aktuell zu bleiben. Sie zeigt, was sie zuletzt hatte.',
  'Your workspace did not hold these files of the board as the hub handed them over. If it does not after {n} more try, the hand-over ends without them, and they are kept for you here.|Your workspace did not hold these files of the board as the hub handed them over. If it does not after {n} more tries, the hand-over ends without them, and they are kept for you here.':
    'Dein Arbeitsbereich hat diese Dateien des Boards nicht so gehalten, wie der Hub sie übergeben hat. Tut er es nach {n} weiteren Versuch nicht, endet die Übergabe ohne sie, und sie werden hier für dich aufbewahrt.|Dein Arbeitsbereich hat diese Dateien des Boards nicht so gehalten, wie der Hub sie übergeben hat. Tut er es nach {n} weiteren Versuchen nicht, endet die Übergabe ohne sie, und sie werden hier für dich aufbewahrt.',
  'Your workspace did not hold these files of the board as the hub handed them over. Its next upload ends the hand-over without them, and they are kept for you here.':
    'Dein Arbeitsbereich hat diese Dateien des Boards nicht so gehalten, wie der Hub sie übergeben hat. Sein nächster Upload beendet die Übergabe ohne sie, und sie werden hier für dich aufbewahrt.',
  'it is missing in the workspace': 'sie fehlt im Arbeitsbereich',
  'the workspace has another text of it': 'der Arbeitsbereich hat einen anderen Text davon',
  'The person who runs this server ended the wait for your workspace. The board the hub held then is kept for you until {when}.':
    'Wer diesen Server betreibt, hat das Warten auf deinen Arbeitsbereich beendet. Das Board, das der Hub da hatte, wird bis {when} für dich aufbewahrt.',
  'When your workspace took over your board, it did not take these files. They are kept for you until {when}.':
    'Als dein Arbeitsbereich dein Board übernommen hat, hat er diese Dateien nicht übernommen. Sie werden bis {when} für dich aufbewahrt.',
  'Download these files': 'Diese Dateien herunterladen',
  'Your workspace has not taken over your board yet: its upload did not hold {files} as the hub handed them over. Until it does, the board stays as it was and changes to it are not saved.':
    'Dein Arbeitsbereich hat dein Board noch nicht übernommen: Sein Upload hat {files} nicht so gehalten, wie der Hub sie übergeben hat. Bis er es tut, bleibt das Board, wie es war, und Änderungen daran werden nicht gespeichert.',
  'Your workspace took over your board, but not all of it: {files}. These files are kept for you until {until}: download them here, with why each was not taken.':
    'Dein Arbeitsbereich hat dein Board übernommen, aber nicht ganz: {files}. Diese Dateien werden bis {until} für dich aufbewahrt: Lade sie hier herunter, mit dem Grund, warum jede nicht übernommen wurde.',
  'Your workspace took over your board, but not all of it: {files}. These files could not be kept on the hub.':
    'Dein Arbeitsbereich hat dein Board übernommen, aber nicht ganz: {files}. Diese Dateien konnten auf dem Hub nicht aufbewahrt werden.',
  'Your board waits for the workspace: it takes the board over when it first connects. Until then the board stays as it was, and changes to it are not saved.':
    'Dein Board wartet auf den Arbeitsbereich: Er übernimmt es, sobald er sich zum ersten Mal verbindet. Bis dahin bleibt das Board, wie es war, und Änderungen daran werden nicht gespeichert.',
  'No history yet. It starts with the next change of this board.': 'Noch kein Verlauf. Er beginnt mit der nächsten Änderung dieses Boards.',
  'Your workspace keeps as much on the hub as it may. Make a site or the board smaller, remove a site, or delete a file it gave you.':
    'Dein Arbeitsbereich bewahrt so viel auf dem Hub auf, wie er darf. Mach eine Website oder das Board kleiner, entferne eine Website, oder lösche eine Datei, die er dir gegeben hat.',
  'This board keeps as much on the hub as it may. Remove a tile to make room.': 'Dieses Board bewahrt so viel auf dem Hub auf, wie es darf. Entferne eine Kachel, um Platz zu schaffen.',
  'Files from the workspace': 'Dateien aus dem Arbeitsbereich',
  '{name} — removed after 30 days': '{name} — nach 30 Tagen entfernt',
  'Files given to you': 'Dir gegebene Dateien',
  '· {used}; all your workspace keeps on the hub: {kept} of {max}': '· {used}; alles, was dein Arbeitsbereich auf dem Hub aufbewahrt: {kept} von {max}',
  'picture "{key}" of the tile {widget}': 'Bild „{key}“ der Kachel {widget}',
  'in the chat, removed after 30 days': 'im Chat, nach 30 Tagen entfernt',
  'in the chat, until {date}': 'im Chat, bis {date}',
  'Nothing yet. Pictures and files the assistant or the builder gives you appear in the chat and in tiles, and here.':
    'Noch nichts. Bilder und Dateien, die dir der Assistent oder der Builder gibt, erscheinen im Chat und in Kacheln, und hier.',
  '{name} · {size}': '{name} · {size}',
  'Deleting a file takes it out of the chat or the tile for good; a file of the chat goes by itself after 30 days.':
    'Eine gelöschte Datei ist aus dem Chat oder der Kachel für immer weg; eine Datei des Chats geht nach 30 Tagen von selbst.',

  // --- A tile that knows its people -------------------------------------
  'Show your name in “{title}”?': 'Deinen Namen in „{title}“ zeigen?',
  'This tile is {owner}’s (@{handle}). It would show your name to {owner} and the other person it is shared with.|This tile is {owner}’s (@{handle}). It would show your name to {owner} and the {n} others it is shared with.':
    'Diese Kachel gehört {owner} (@{handle}). Sie würde deinen Namen {owner} und der anderen Person zeigen, mit der sie geteilt ist.|Diese Kachel gehört {owner} (@{handle}). Sie würde deinen Namen {owner} und den {n} anderen zeigen, mit denen sie geteilt ist.',
  'This tile is {owner}’s (@{handle}). It would show your name to {owner}.': 'Diese Kachel gehört {owner} (@{handle}). Sie würde deinen Namen {owner} zeigen.',
  'This is your tile. It would show your name to the one person you share it with.|This is your tile. It would show your name to the {n} people you share it with.':
    'Das ist deine Kachel. Sie würde deinen Namen der einen Person zeigen, mit der du sie teilst.|Das ist deine Kachel. Sie würde deinen Namen den {n} Menschen zeigen, mit denen du sie teilst.',
  'This is your tile. It would show your name to the people you share it with by name.':
    'Das ist deine Kachel. Sie würde deinen Namen den Menschen zeigen, mit denen du sie namentlich teilst.',
  'With your name, it can also keep marks that only you set, such as a to-do you ticked off. Without it, it shows only that someone is looking.':
    'Mit deinem Namen kann sie auch Markierungen festhalten, die nur du setzt, etwa eine Aufgabe, die du abgehakt hast. Ohne ihn zeigt sie nur, dass jemand hinschaut.',
  'Its page is published by the source {name}: that code learns the names, and a tile’s page can pass on what it knows.':
    'Ihre Seite veröffentlicht die Quelle {name}: Dieser Code erfährt die Namen, und die Seite einer Kachel kann weitergeben, was sie weiß.',
  'Its page was written by {name}: their code learns the names, and a tile’s page can pass on what it knows.':
    'Ihre Seite hat {name} geschrieben: Dieser Code erfährt die Namen, und die Seite einer Kachel kann weitergeben, was sie weiß.',
  'You can change your answer at any time in {place}. What the tile kept in its data until then stays there.':
    'Du kannst deine Antwort jederzeit unter {place} ändern. Was die Kachel bis dahin in ihren Daten festgehalten hat, bleibt dort.',
  'It would be given the name you chose, “{name}”, and an id of this tile alone, never your handle.':
    'Sie bekäme den Namen, den du gewählt hast, „{name}“, und eine Kennung nur dieser Kachel, nie deinen Handle.',
  'It would be given the name you chose, and an id of this tile alone, never your handle.':
    'Sie bekäme den Namen, den du gewählt hast, und eine Kennung nur dieser Kachel, nie deinen Handle.',
  'It is also shown on a page or by a public link: there without names, but with whatever it keeps in its data.':
    'Sie wird auch auf einer Seite oder über einen öffentlichen Link gezeigt: dort ohne Namen, aber mit allem, was sie in ihren Daten festhält.',
  'This server has no record of where its page came from: whoever wrote it, that code learns the names, and a tile’s page can pass on what it knows.':
    'Dieser Server weiß nicht, woher ihre Seite stammt: Wer sie auch geschrieben hat, dieser Code erfährt die Namen, und die Seite einer Kachel kann weitergeben, was sie weiß.',
  'It is shared with everyone on this server. A tile that knows its people is shared with people by name only.':
    'Sie ist mit allen auf diesem Server geteilt. Eine Kachel, die ihre Menschen kennt, wird nur mit namentlich genannten Menschen geteilt.',
  'Your marks here: {n}|Your marks here: {n}': 'Deine Markierungen hier: {n}|Deine Markierungen hier: {n}',
  'Clear your mark “{text}”': 'Deine Markierung „{text}“ entfernen',
  'Clear': 'Entfernen',
  'Clear all my marks here': 'Alle meine Markierungen hier entfernen',
  'You marked 1 thing in “{title}”.|You marked {n} things in “{title}”.': 'Du hast in „{title}“ eine Sache markiert.|Du hast in „{title}“ {n} Sachen markiert.',
  'You cleared 1 of your marks in “{title}”.|You cleared {n} of your marks in “{title}”.':
    'Du hast in „{title}“ eine deiner Markierungen entfernt.|Du hast in „{title}“ {n} deiner Markierungen entfernt.',
  'You cleared everyone’s marks of 1 thing in “{title}”.|You cleared everyone’s marks of {n} things in “{title}”.':
    'Du hast in „{title}“ die Markierungen aller bei einer Sache entfernt.|Du hast in „{title}“ die Markierungen aller bei {n} Sachen entfernt.',
  'See your marks': 'Deine Markierungen ansehen',
  'Show my name': 'Meinen Namen zeigen',
  'Use it without my name': 'Ohne meinen Namen nutzen',
  'Its people': 'Ihre Menschen',
  'Let this tile know the people it is shared with': 'Diese Kachel die Menschen kennen lassen, mit denen sie geteilt ist',
  'Only the people you share it with by name, alone or on a list, and you': 'Nur die Menschen, mit denen du sie namentlich teilst, allein oder auf einer Liste, und du',
  'Each of them is asked once whether it may show their name, and can change that in their settings. It then knows those who said yes by the name they chose and an id of this tile alone, and which of them is looking, and it keeps marks that only each person sets for themself, such as a to-do they ticked off. Your page and a public link show it without names, but with whatever it keeps in its data.':
    'Jede und jeder von ihnen wird einmal gefragt, ob sie den eigenen Namen zeigen darf, und kann das in den eigenen Einstellungen ändern. Sie kennt dann die, die Ja gesagt haben, unter dem Namen, den sie gewählt haben, und einer Kennung nur dieser Kachel, und wer von ihnen gerade hinschaut, und sie hält Markierungen fest, die jede Person nur für sich setzt, etwa eine abgehakte Aufgabe. Deine Seite und ein öffentlicher Link zeigen sie ohne Namen, aber mit allem, was sie in ihren Daten festhält.',
  'Your own builder wrote its page. A tile’s page can pass on what it knows.': 'Ihre Seite hat dein eigener Builder geschrieben. Die Seite einer Kachel kann weitergeben, was sie weiß.',
  'Share it with someone first: it knows only people it is shared with by name.': 'Teile sie zuerst mit jemandem: Sie kennt nur Menschen, mit denen sie namentlich geteilt ist.',
  'It is shared with {n} people by name; a tile knows at most 30 people, you included.':
    'Sie ist mit {n} Menschen namentlich geteilt; eine Kachel kennt höchstens 30 Menschen, dich eingeschlossen.',
  'A tile that is shared with you by name, and whose owner let it know its people, asks you once whether it may show your name. Here are your answers, and the marks you set there. What a tile kept in its data while it showed your name stays there after a no.':
    'Eine Kachel, die mit dir namentlich geteilt ist und deren Besitzerin oder Besitzer sie ihre Menschen kennen lässt, fragt dich einmal, ob sie deinen Namen zeigen darf. Hier sind deine Antworten und die Markierungen, die du dort gesetzt hast. Was eine Kachel in ihren Daten festgehalten hat, während sie deinen Namen zeigte, bleibt dort nach einem Nein.',
  'Your answers': 'Deine Antworten',
  'No tile has asked you yet.': 'Noch hat dich keine Kachel gefragt.',
  'Your own tile': 'Deine eigene Kachel',
  '{name}’s (@{handle})': 'von {name} (@{handle})',
  'It shows your name.': 'Sie zeigt deinen Namen.',
  'It does not show your name.': 'Sie zeigt deinen Namen nicht.',
  'Your name in tiles': 'Dein Name in Kacheln',
  'What tiles may show of you, and whose questions reach you. Here is what you answered, and where to change it.':
    'Was Kacheln von dir zeigen dürfen, und wessen Fragen dich erreichen. Hier steht, was du geantwortet hast, und du kannst es ändern.',
  'It is made to know the people you share it with. It learns nothing of them unless you switch that on when you share it, and each of them agrees.':
    'Sie ist dafür gemacht, die Menschen zu kennen, mit denen du sie teilst. Sie erfährt nichts von ihnen, es sei denn, du schaltest das beim Teilen ein und jede und jeder von ihnen stimmt zu.',
  'A mark was not set. The board sets a mark only right after the person looking pressed, tapped or typed in this tile. Set it in answer to what they do, in a click, change or submit handler.':
    'Eine Markierung wurde nicht gesetzt. Das Board setzt eine Markierung nur direkt nachdem die Person, die hinschaut, in dieser Kachel geklickt, getippt oder geschrieben hat. Setze sie als Antwort auf das, was sie tut, in einem click-, change- oder submit-Handler.',
  'This tile does not know its people here.': 'Diese Kachel kennt ihre Menschen hier nicht.',
  'This tile was just taken, and the board does not know yet where its page came from. Try again in a moment.':
    'Diese Kachel wurde gerade übernommen, und das Board weiß noch nicht, woher ihre Seite kommt. Versuch es gleich noch einmal.',
  // --- Projects: repositories and packages from PyPI ---
  'Projects': 'Projekte',
  'Repositories and packages your workspace runs, at the commits and locks you agreed to, and what waits for your answer.':
    'Repositories und Pakete, die dein Arbeitsbereich ausführt, auf den Commits und Locks, denen du zugestimmt hast, und was auf deine Antwort wartet.',
  'Licence: the repository states none.': 'Lizenz: Das Repository nennt keine.',
  'Licence, as the repository states it: {what} ({file})': 'Lizenz, wie das Repository sie nennt: {what} ({file})',
  'Licence, as the repository states it: {what}': 'Lizenz, wie das Repository sie nennt: {what}',
  'It may reach, over https only: {hosts}': 'Es darf erreichen, nur über https: {hosts}',
  'It may reach no host.': 'Es darf keinen Host erreichen.',
  'New hosts: {hosts}': 'Neue Hosts: {hosts}',
  'Hosts it may no longer reach: {hosts}': 'Hosts, die es nicht mehr erreichen darf: {hosts}',
  'The commit stays as it is; only the hosts change.': 'Der Commit bleibt, wie er ist; nur die Hosts ändern sich.',
  'The new commit does not continue the current one: the repository’s history was rewritten (a force-push) or the repository was replaced.':
    'Der neue Commit setzt den jetzigen nicht fort: Die Geschichte des Repositorys wurde umgeschrieben (ein Force-Push) oder das Repository ersetzt.',
  'The current commit is no longer in the repository: its history was rewritten or the repository was replaced.':
    'Der jetzige Commit ist nicht mehr im Repository: Seine Geschichte wurde umgeschrieben oder das Repository ersetzt.',
  'More than 1,000 commits lie between them, or the history was rewritten: they were not counted.':
    'Mehr als 1.000 Commits liegen dazwischen, oder die Geschichte wurde umgeschrieben: Sie wurden nicht gezählt.',
  '1 commit between them': '1 Commit dazwischen',
  '{n} commits between them': '{n} Commits dazwischen',
  'and {n} more': 'und {n} weitere',
  'Add the project {name}': 'Das Projekt {name} hinzufügen',
  'Change the project {name}': 'Das Projekt {name} ändern',
  'Repository: {url}': 'Repository: {url}',
  'At commit {commit}': 'Auf Commit {commit}',
  'made {when}': 'erstellt {when}',
  'From commit {from}': 'Von Commit {from}',
  'to commit {to}': 'auf Commit {to}',
  'It is fetched only after your yes, with your secret: what it holds and its licence are shown once it is there.':
    'Es wird erst nach deinem Ja mit deinem Schlüssel geholt: Was es enthält und seine Lizenz siehst du, sobald es da ist.',
  '{files} files, {mb} MB': '{files} Dateien, {mb} MB',
  'Its packages come from: {files}': 'Seine Pakete kommen aus: {files}',
  '{n} files changed': '{n} Dateien geändert',
  '(not text)': '(kein Text)',
  'What changes in what will be installed ({files})': 'Was sich an dem ändert, was installiert wird ({files})',
  'Cut at 64 KB of {kb} KB. The builder shows you the whole change with: bin/board project diff {name} --to {to} -- {files}':
    'Abgeschnitten bei 64 KB von {kb} KB. Die ganze Änderung zeigt dir der Builder mit: bin/board project diff {name} --to {to} -- {files}',
  '{host} means every address that ends in .{domain}, whoever runs it: what the code sends there, anyone with a site under that name can receive.':
    '{host} heißt jede Adresse, die auf .{domain} endet, wer immer sie betreibt: Was der Code dorthin schickt, kann jeder empfangen, der unter diesem Namen eine Seite hat.',
  'Once it runs, this code will be able to read and change your tiles’ tables (and those of your other projects) and your files in the file space, and the assistant runs its commands for you. It runs as a user of its own and cannot read your secrets, your sign-ins or other projects’ folders.':
    'Sobald er läuft, kann dieser Code die Tabellen deiner Kacheln (und die deiner anderen Projekte) und deine Dateien im Dateispeicher lesen und ändern, und der Assistent führt seine Befehle für dich aus. Er läuft als eigener Benutzer und kann deine Schlüssel und Passwörter, deine Anmeldungen und die Ordner anderer Projekte nicht lesen.',
  'This request took the place of one that waited before: read it again before you answer.':
    'Diese Anfrage ersetzt eine, die vorher wartete: Lies sie noch einmal, bevor du antwortest.',
  'Its lock file names exact versions without hashes: a package of the same version could be another file than the one its author used.':
    'Seine Lock-Datei nennt genaue Versionen ohne Hashes: Ein Paket derselben Version könnte eine andere Datei sein als die, die sein Autor verwendet hat.',
  'What will be installed does not change.': 'Was installiert wird, ändert sich nicht.',
  'Read with your secret {name}, which goes to {host} only.': 'Gelesen mit deinem Schlüssel {name}, der nur an {host} geht.',
  'What the builder says it is for: {purpose}': 'Wofür es laut dem Builder ist: {purpose}',
  'Every package the lock names (in all: {n})': 'Jedes Paket, das das Lock nennt (insgesamt: {n})',
  'Package: {name} {version}': 'Paket: {name} {version}',
  'its page on PyPI': 'seine Seite auf PyPI',
  'It comes from PyPI as a ready-made package, checked against its hash before it is installed; nothing of it is built or run while it is installed.':
    'Es kommt als fertiges Paket von PyPI und wird vor der Installation mit seinem Hash geprüft; beim Installieren wird nichts davon gebaut oder ausgeführt.',
  'It and {n} other package come from PyPI as ready-made packages, each checked against its hash before it is installed; nothing of them is built or run while they are installed.|It and {n} other packages come from PyPI as ready-made packages, each checked against its hash before it is installed; nothing of them is built or run while they are installed.':
    'Es und {n} weiteres Paket kommen als fertige Pakete von PyPI, jedes vor der Installation mit seinem Hash geprüft; beim Installieren wird nichts davon gebaut oder ausgeführt.|Es und {n} weitere Pakete kommen als fertige Pakete von PyPI, jedes vor der Installation mit seinem Hash geprüft; beim Installieren wird nichts davon gebaut oder ausgeführt.',
  'The packages stay as they are; only the hosts change.': 'Die Pakete bleiben, wie sie sind; nur die Hosts ändern sich.',
  'What changes in what will be installed': 'Was sich an dem ändert, was installiert wird',
  '{name} from {from} to {to}': '{name} von {from} auf {to}',
  '{name} {version}, new': '{name} {version}, neu',
  '{name} {version}, no longer': '{name} {version}, nicht mehr',
  'The same packages at the same versions, from other files.': 'Dieselben Pakete in denselben Versionen, aus anderen Dateien.',
  'Until your yes the packages in use stay; if the new ones cannot be installed, those stay in use.':
    'Bis zu deinem Ja bleiben die Pakete, die in Gebrauch sind; lassen sich die neuen nicht installieren, bleiben jene in Gebrauch.',
  'Packages from PyPI, each checked against its hash: {n} in all': 'Pakete von PyPI, jedes mit seinem Hash geprüft: {n} insgesamt',
  'Add it': 'Hinzufügen',
  'Change it': 'Ändern',
  'Being carried out in your workspace…': 'Wird in deinem Arbeitsbereich ausgeführt …',
  'Declined.': 'Abgelehnt.',
  'Nobody answered it within a week.': 'Niemand hat innerhalb einer Woche geantwortet.',
  'It failed: {why}': 'Es ist fehlgeschlagen: {why}',
  'It failed.': 'Es ist fehlgeschlagen.',
  'being fetched': 'wird geholt',
  'its environment is being built': 'seine Umgebung wird gebaut',
  'not working': 'funktioniert nicht',
  'not in the workspace yet': 'noch nicht im Arbeitsbereich',
  'A project is a program your workspace runs, from a repository or as packages from PyPI, such as your own sync or someone’s open-source tool, wrapped in tiles. Each runs as a user of its own and reaches only the hosts listed here. Nothing is added or changed without your yes here; at most {n} projects.':
    'Ein Projekt ist ein Programm, das dein Arbeitsbereich ausführt, aus einem Repository oder als Pakete von PyPI, etwa deine eigene Synchronisierung oder das Open-Source-Werkzeug von jemandem, eingebunden in Kacheln. Jedes läuft als eigener Benutzer und erreicht nur die hier genannten Hosts. Ohne dein Ja hier wird nichts hinzugefügt oder geändert; höchstens {n} Projekte.',
  'Waiting for your answer': 'Wartet auf deine Antwort',
  'No project yet. The builder adds projects, and it is switched off for your account.': 'Noch kein Projekt. Projekte fügt der Builder hinzu, und der ist für dein Konto ausgeschaltet.',
  'No project yet. Ask the builder in the chat, naming the repository’s address or the package’s page on PyPI.':
    'Noch kein Projekt. Bitte den Builder im Chat darum und nenne die Adresse des Repositorys oder die Seite des Pakets auf PyPI.',
  'Remove the project {name}? Its folder in the workspace is emptied; its tiles stop working until it is added again.':
    'Das Projekt {name} entfernen? Sein Ordner im Arbeitsbereich wird geleert; seine Kacheln funktionieren nicht mehr, bis es wieder hinzugefügt wird.',
  'Answered': 'Beantwortet',
  'Done.': 'Erledigt.',
  ready: 'bereit',
  'A tile that runs a project of this workspace cannot be offered: the project would not come with it, and nothing of a project is passed on.':
    'Eine Kachel, die ein Projekt dieses Arbeitsbereichs ausführt, lässt sich nicht anbieten: Das Projekt käme nicht mit, und nichts von einem Projekt wird weitergegeben.',
  // A project's settings: the part "Settings" of its card, the set-up step that sets them, the tile's menu (ProjectSettings).
  'Settings of {name}': 'Einstellungen von {name}',
  'Settings of the project': 'Einstellungen des Projekts',
  'Choose at least one: the package needs it.': 'Wähle mindestens eins: das Paket braucht es.',
  'Needs a value: the package needs it.': 'Braucht einen Wert: das Paket braucht ihn.',
  'At most {n} characters.': 'Höchstens {n} Zeichen.',
  'One line of plain text, without control or direction characters.': 'Eine Zeile einfacher Text, ohne Steuer- oder Richtungszeichen.',
  'A whole number, such as 10.': 'Eine ganze Zahl, etwa 10.',
  'At least {n}.': 'Mindestens {n}.',
  'At most {n}.': 'Höchstens {n}.',
  'This value does not fit this setting.': 'Dieser Wert passt nicht zu dieser Einstellung.',
  'Not set yet: the project’s programs do not start until it is.': 'Noch nicht gesetzt: die Programme des Projekts starten erst, wenn sie gesetzt ist.',
  'Set by you, {date}.': 'Von dir gesetzt, {date}.',
  'Suggested by the assistant, set by you, {date}.': 'Vom Assistenten vorgeschlagen, von dir gesetzt, {date}.',
  'Suggested by the builder, set by you, {date}.': 'Vom Builder vorgeschlagen, von dir gesetzt, {date}.',
  'Back to the default: {package} changed this setting.': 'Zurück auf dem Standardwert: {package} hat diese Einstellung geändert.',
  'Back to the default: an update of the package changed this setting.': 'Zurück auf dem Standardwert: ein Update des Pakets hat diese Einstellung geändert.',
  'Your account’s: {value}': 'Wie in deinem Konto: {value}',
  'Change it in {place}': 'Ändern in {place}',
  'This lets the project fetch and keep health data, a special kind of personal data. Your assistant can read what it keeps, so it reaches your model’s provider.':
    'Damit ruft das Projekt Gesundheitsdaten ab und speichert sie, eine besondere Art personenbezogener Daten. Dein Assistent kann lesen, was es speichert, so gelangt es zum Anbieter deines Modells.',
  'Choose…': 'Wählen …',
  'An update put these settings back to their defaults, because {package} changed them: {names}.': 'Ein Update hat diese Einstellungen auf ihre Standardwerte zurückgesetzt, weil {package} sie geändert hat: {names}.',
  'An update put these settings back to their defaults, because the package changed them: {names}.': 'Ein Update hat diese Einstellungen auf ihre Standardwerte zurückgesetzt, weil das Paket sie geändert hat: {names}.',
  'Got it': 'Verstanden',
  'The workspace reads this project’s settings after it is installed.': 'Der Arbeitsbereich liest die Einstellungen dieses Projekts, sobald es installiert ist.',
  'This project has no settings.': 'Dieses Projekt hat keine Einstellungen.',
  'Settings are read only for a project of packages, not for a repository.': 'Einstellungen werden nur für ein Projekt aus Paketen gelesen, nicht für ein Repository.',
  'The package declares its settings in a way the workspace does not take, so none of them count: {why}': 'Das Paket gibt seine Einstellungen so an, wie der Arbeitsbereich sie nicht annimmt, darum gilt keine davon: {why}',
  'The package declares its settings in a way the workspace does not take, so none of them count.': 'Das Paket gibt seine Einstellungen so an, wie der Arbeitsbereich sie nicht annimmt, darum gilt keine davon.',
  'Nothing was saved: a value does not fit its setting.': 'Nichts wurde gespeichert: ein Wert passt nicht zu seiner Einstellung.',
  'The names and explanations of these settings are the package’s own words, as {package} gives them.': 'Die Namen und Erklärungen dieser Einstellungen sind die eigenen Worte des Pakets, wie {package} sie mitbringt.',
  'The names and explanations of these settings are the package’s own words.': 'Die Namen und Erklärungen dieser Einstellungen sind die eigenen Worte des Pakets.',
  'Health data': 'Gesundheitsdaten',
  'Only you turn these on, here. Nobody can turn them on for you, not the builder and not the assistant.': 'Nur du schaltest sie ein, hier. Niemand kann sie für dich einschalten, weder der Builder noch der Assistent.',
  'More settings': 'Weitere Einstellungen',
  'Not saved yet: saving takes the values shown, the defaults too.': 'Noch nicht gespeichert: Speichern übernimmt die gezeigten Werte, auch die Standardwerte.',

  // A tile of the gallery that goes with a project of packages: its offer, its take, and what Settings, Projects says of it.
  'A project of the same name is in your workspace already, or a request for one waits. Remove or change it in {place}, then take the tile again.':
    'Ein Projekt mit demselben Namen ist schon in deinem Arbeitsbereich, oder eine Anfrage dafür wartet. Entferne oder ändere es unter {place} und übernimm die Kachel dann noch einmal.',
  'Your workspace has no free place for this tile’s project. Remove a project in {place}, then take the tile again.':
    'Dein Arbeitsbereich hat keinen freien Platz für das Projekt dieser Kachel. Entferne ein Projekt unter {place} und übernimm die Kachel dann noch einmal.',
  'This tile runs a project, which needs a workspace with separate users. Your administrator updates it first.':
    'Diese Kachel führt ein Projekt aus, und das braucht einen Arbeitsbereich mit getrennten Benutzern. Dein Admin aktualisiert ihn zuerst.',
  'Its project: {name}':
    'Ihr Projekt: {name}',
  'Taking it sets this project up in your workspace first, and the tile follows. It shows in {place}, where you can remove it.':
    'Beim Übernehmen wird zuerst dieses Projekt in deinem Arbeitsbereich eingerichtet, dann folgt die Kachel. Es erscheint unter {place}, wo du es entfernen kannst.',
  'What {name} says it is for: {purpose}':
    'Wofür es laut {name} ist: {purpose}',
  'What it is for, as its tile was offered: {purpose}':
    'Wofür es laut dem Angebot seiner Kachel ist: {purpose}',
  'Installing the packages of its project in your workspace. This can take some minutes; the tile follows.':
    'Die Pakete ihres Projekts werden in deinem Arbeitsbereich installiert. Das kann einige Minuten dauern; die Kachel folgt.',
  'It goes with your project {name}, as your workspace has it now: whoever takes the tile is shown this, and on their yes it is set up in their workspace.':
    'Sie gehört zu deinem Projekt {name}, so wie dein Arbeitsbereich es jetzt hat: Wer die Kachel übernimmt, sieht dies, und auf sein Ja wird es in seinem Arbeitsbereich eingerichtet.',
  'What it is for, as others will read it: {purpose}':
    'Wofür es ist, so wie andere es lesen werden: {purpose}',
  'You said yes to it when you took “{title}” from the gallery.':
    'Du hast Ja dazu gesagt, als du „{title}“ aus der Galerie übernommen hast.',
  'widget.json names the project {name}, which your workspace does not have.':
    'widget.json nennt das Projekt {name}, das dein Arbeitsbereich nicht hat.',
  'The project {name} comes from a repository: only a project of packages from PyPI can go with a tile.':
    'Das Projekt {name} stammt aus einem Repository: Nur ein Projekt aus Paketen von PyPI kann mit einer Kachel mitgehen.',
  'The project {name} is not ready in your workspace: it can go with a tile once it is.':
    'Das Projekt {name} ist in deinem Arbeitsbereich nicht bereit: Mit einer Kachel mitgehen kann es, sobald es das ist.',
  "Every job of an offered tile is run by its one job script: all the jobs' commands name the same job.* file.":
    'Jeder Job einer angebotenen Kachel läuft mit ihrem einen Job-Skript: Die Befehle aller Jobs nennen dieselbe Datei job.*.',
  'The packages of the project {name} could not be installed, so nothing was taken: {why}':
    'Die Pakete des Projekts {name} ließen sich nicht installieren, deshalb wurde nichts übernommen: {why}',
  'The packages of the project {name} were not installed within {n} minute, so nothing was taken; if they are installed later, they are removed again.|The packages of the project {name} were not installed within {n} minutes, so nothing was taken; if they are installed later, they are removed again.':
    'Die Pakete des Projekts {name} wurden nicht innerhalb von {n} Minute installiert, deshalb wurde nichts übernommen; werden sie später installiert, werden sie wieder entfernt.|Die Pakete des Projekts {name} wurden nicht innerhalb von {n} Minuten installiert, deshalb wurde nichts übernommen; werden sie später installiert, werden sie wieder entfernt.',
  'Your workspace went offline once the packages of the project {name} were installed, so they are removed again and nothing was taken.':
    'Dein Arbeitsbereich ging offline, als die Pakete des Projekts {name} installiert waren; deshalb werden sie wieder entfernt, und nichts wurde übernommen.',

  // --- Proposals for everyone, through the server's App at the gallery's host ----------------------------
  "I give this tile's code, its example data, the texts I wrote for its card and the name I chose to be credited by (or none) to everyone, under the Apache License 2.0. Anyone may copy, change and pass it on. This server's administrator looks at it before it leaves this server. Then it is proposed publicly at the gallery, where a maintainer decides, and my handle on this server is named publicly with it as the one who proposed it. Once the gallery has taken it, it cannot be taken back: it can only be left out of later versions of the gallery.":
    "Ich gebe den Code dieser Kachel, ihre Beispieldaten, die Texte, die ich für ihre Karte geschrieben habe, und den Namen, unter dem ich genannt werden will (oder keinen), allen, unter der Apache License 2.0. Alle dürfen sie kopieren, ändern und weitergeben. Der Admin dieses Servers sieht sie sich an, bevor sie diesen Server verlässt. Dann wird sie öffentlich bei der Galerie vorgeschlagen, wo eine Maintainerin oder ein Maintainer entscheidet, und mein Benutzername auf diesem Server wird dabei öffentlich als der genannt, der sie vorgeschlagen hat. Hat die Galerie sie einmal aufgenommen, lässt sie sich nicht zurücknehmen: Sie kann nur in späteren Versionen der Galerie weggelassen werden.",
  "Proposed for everyone: it waits for this server’s administrator.":
    "Für alle vorgeschlagen: Der Vorschlag wartet auf den Admin dieses Servers.",
  'Proposed for everyone: it waits for you to send it or decline it.':
    'Für alle vorgeschlagen: Der Vorschlag wartet darauf, dass du ihn sendest oder ablehnst.',
  "Being sent to the gallery.":
    "Wird an die Galerie geschickt.",
  "Proposed at the gallery: a maintainer there decides.":
    "Bei der Galerie vorgeschlagen: Dort entscheidet eine Maintainerin oder ein Maintainer.",
  "In the gallery for everyone.":
    "In der Galerie für alle.",
  "Not taken: the gallery closed the proposal.":
    "Nicht aufgenommen: Die Galerie hat den Vorschlag geschlossen.",
  "Not taken: this server’s administrator did not send it.":
    "Nicht aufgenommen: Der Admin dieses Servers hat ihn nicht geschickt.",
  "Not taken: it does not pass the gallery’s check as it is now.":
    "Nicht aufgenommen: So, wie er jetzt ist, besteht er die Prüfung der Galerie nicht.",
  "Five of your proposals wait for the administrator already. Take one back, or wait until they are answered.":
    "Fünf deiner Vorschläge warten schon auf den Admin. Nimm einen zurück oder warte, bis sie beantwortet sind.",
  "Many proposals wait on this server already. Try again later.":
    "Auf diesem Server warten schon viele Vorschläge. Versuch es später noch einmal.",
  "The consent text has changed. Close this and open it again to read the current one.":
    "Der Text der Einwilligung hat sich geändert. Schließe das hier und öffne es noch einmal, um den aktuellen zu lesen.",
  "It is being sent or was sent already, so it can no longer be taken back here.":
    "Er wird gerade geschickt oder wurde schon geschickt, darum lässt er sich hier nicht mehr zurücknehmen.",
  "The administrator wrote: “{reason}”":
    "Der Admin schrieb: „{reason}“",
  "Open the proposal at the gallery":
    "Vorschlag bei der Galerie öffnen",
  "Take it back":
    "Zurücknehmen",
  "GitHub refused the App’s key or token (status {status}), or the App may not write to the repository. Check the App and its installation.":
    "GitHub hat den Schlüssel oder das Token der App abgelehnt (Status {status}), oder die App darf nicht in das Repository schreiben. Prüfe die App und ihre Installation.",
  "GitHub does not show the repository to the App (status {status}): it is not there, or the App is not installed on it.":
    "GitHub zeigt der App das Repository nicht (Status {status}): Es gibt es nicht, oder die App ist dort nicht installiert.",
  "GitHub answered with a redirect (status {status}), which is never followed.":
    "GitHub hat mit einer Weiterleitung geantwortet (Status {status}); der wird nie gefolgt.",
  "GitHub did not answer in time. Try again later.":
    "GitHub hat nicht rechtzeitig geantwortet. Versuch es später noch einmal.",
  "GitHub’s answer was larger than taken. Try again later.":
    "Die Antwort von GitHub war größer als erlaubt. Versuch es später noch einmal.",
  "GitHub could not be reached. Try again later.":
    "GitHub war nicht erreichbar. Versuch es später noch einmal.",
  "GitHub’s answer was not what was asked for (status {status}).":
    "Die Antwort von GitHub war nicht das, wonach gefragt wurde (Status {status}).",
  "The gallery has version {version} of this tile already, so this one was not sent.":
    "Die Galerie hat schon Version {version} dieser Kachel, darum wurde dieser Vorschlag nicht geschickt.",
  "A branch {branch} that is not this proposal’s is at the gallery, so it was not sent.":
    "Bei der Galerie gibt es einen Branch {branch}, der nicht zu diesem Vorschlag gehört, darum wurde er nicht geschickt.",
  "GitHub did not merge it (status {status}): {message}":
    "GitHub hat ihn nicht gemergt (Status {status}): {message}",
  "GitHub answered status {status}.":
    "GitHub hat mit Status {status} geantwortet.",
  "It is being sent right now.":
    "Er wird gerade geschickt.",
  "It does not wait for an answer any more.":
    "Er wartet nicht mehr auf eine Antwort.",
  "It is not open at the gallery.":
    "Er ist bei der Galerie nicht offen.",
  "A reason is plain text on one line, at most 300 characters.":
    "Ein Grund ist einfacher Text in einer Zeile, höchstens 300 Zeichen.",
  "That proposal is not there any more.":
    "Diesen Vorschlag gibt es nicht mehr.",
  "Tiles people of this server propose for the gallery shared with everyone, at {repository}. Look at each before you send it: it is proposed publicly there, named as proposed by its person’s handle.":
    "Kacheln, die Leute dieses Servers für die Galerie vorschlagen, die mit allen geteilt wird, bei {repository}. Sieh dir jede an, bevor du sie schickst: Sie wird dort öffentlich vorgeschlagen, mit dem Benutzernamen ihrer Person als der, die sie vorgeschlagen hat.",
  "Nothing is proposed yet.":
    "Noch ist nichts vorgeschlagen.",
  "Proposed for everyone":
    "Für alle vorgeschlagen",
  "by {handle}, {when}":
    "von {handle}, {when}",
  "by a deleted account, {when}":
    "von einem gelöschten Konto, {when}",
  "The gallery has not answered since {when}.":
    "Die Galerie antwortet seit {when} nicht.",
  "All proposals":
    "Alle Vorschläge",
  "tiles/{name}/, version {version}, proposed by {handle} {when}.":
    "tiles/{name}/, Version {version}, vorgeschlagen von {handle} {when}.",
  "tiles/{name}/, version {version}, proposed by an account deleted since, {when}.":
    "tiles/{name}/, Version {version}, vorgeschlagen von einem inzwischen gelöschten Konto, {when}.",
  "It replaces version {version} at the gallery.":
    "Er ersetzt Version {version} bei der Galerie.",
  "The gallery has not answered since {when}; this is what it said before.":
    "Die Galerie antwortet seit {when} nicht; das hier hat sie davor gesagt.",
  "Your sentence: “{reason}”":
    "Dein Satz: „{reason}“",
  "Send to the gallery":
    "An die Galerie schicken",
  "Merge":
    "Mergen",
  "A sentence for the person (optional)":
    "Ein Satz für die Person (optional)",
  "Preview":
    "Vorschau",
  "Tiles people of this server propose for the gallery shared with everyone. You send them, or decline them.":
    "Kacheln, die Leute dieses Servers für die Galerie vorschlagen, die mit allen geteilt wird. Du schickst sie oder lehnst sie ab.",
  "The project comes from the gallery at {host}, as its maintainers merged it; nobody on this server checked its packages.":
    "Das Projekt kommt aus der Galerie bei {host}, so wie die Leute, die sie pflegen, es aufgenommen haben; niemand auf diesem Server hat seine Pakete geprüft.",
  "The project comes from the gallery shared with everyone, as its maintainers merged it; nobody on this server checked its packages.":
    "Das Projekt kommt aus der Galerie, die mit allen geteilt wird, so wie die Leute, die sie pflegen, es aufgenommen haben; niemand auf diesem Server hat seine Pakete geprüft.",
  "What the gallery says it is for: {purpose}":
    "Wofür es laut der Galerie ist: {purpose}",
  "With it I give the project {name} to everyone under the same licence: its lock, which names the package {package} at version {version} and every package from PyPI it installs (in all: {n}), each with its hashes, the hosts it may reach: {hosts}, and, when its folder goes with the tile, its purpose as I wrote it here.":
    "Damit gebe ich das Projekt {name} unter derselben Lizenz allen: seinen Lock, der das Paket {package} in Version {version} und jedes Paket von PyPI nennt, das es installiert (insgesamt: {n}), jedes mit seinen Hashes, die Hosts, die es erreichen darf: {hosts}, und, wenn sein Ordner mit der Kachel geht, seinen Zweck, so wie ich ihn hier geschrieben habe.",
  "Every file of projects/{name}/":
    "Jede Datei von projects/{name}/",
  "The gallery has version {version} of this tile’s project already, so this one was not sent.":
    "Die Galerie hat schon Version {version} des Projekts dieser Kachel, darum wurde dieser Vorschlag nicht geschickt.",
  "It runs the project {name}, which the gallery has as it is: only the tile goes.":
    "Sie führt das Projekt {name} aus, das die Galerie so schon hat: Nur die Kachel geht hin.",
  "It runs the project {name}, which the gallery does not have: projects/{name}/ goes with it, version {version}.":
    "Sie führt das Projekt {name} aus, das die Galerie nicht hat: projects/{name}/ geht mit, Version {version}.",
  "It runs the project {name}, which the gallery has at another lock or with other hosts: projects/{name}/ goes with it as version {version}, replacing version {from}, for every tile that names it.":
    "Sie führt das Projekt {name} aus, das die Galerie mit einem anderen Lock oder anderen Hosts hat: projects/{name}/ geht als Version {version} mit und ersetzt Version {from}, für jede Kachel, die es nennt.",
  "Its packages come from PyPI at exactly these versions and hashes, and it may reach only these hosts. Look at the package and the hosts before you send it: the gallery’s maintainers decide whether everyone gets them.":
    "Seine Pakete kommen von PyPI in genau diesen Versionen und mit diesen Hashes, und es darf nur diese Hosts erreichen. Sieh dir das Paket und die Hosts an, bevor du es schickst: Die Leute, die die Galerie pflegen, entscheiden, ob alle sie bekommen.",
  "Sets up {package} {version} from PyPI, as the gallery has it, reaching {hosts}":
    "Richtet {package} {version} von PyPI ein, so wie die Galerie es hat, und erreicht {hosts}",
  "Sets up {package} {version} from PyPI, reaching {hosts}":
    "Richtet {package} {version} von PyPI ein und erreicht {hosts}",
  "Sending took longer than {seconds} seconds, so it stopped and waits again. Try again later.":
    "Das Senden hat länger als {seconds} Sekunden gedauert, darum wurde es angehalten und wartet wieder. Versuch es später noch einmal.",
  "GitHub did not list the whole gallery, so the tiles this change of a project touches cannot all be named. It was not sent.":
    "GitHub hat nicht die ganze Galerie aufgelistet, darum lassen sich nicht alle Kacheln nennen, die diese Änderung eines Projekts betrifft. Er wurde nicht geschickt.",

  // Die Chats von Kacheln, unter dem Reiter des Assistenten.
  'New conversation in this tile chat: it starts fresh; earlier messages stay here':
    'Neue Unterhaltung in diesem Kachel-Chat: Sie beginnt von vorn, frühere Nachrichten bleiben hier',
  'Assistant chats': 'Chats des Assistenten',
  'Open a chat for one tile': 'Einen Chat für eine Kachel öffnen',
  '+ Tile chat…': '+ Kachel-Chat …',
  'Remove this tile chat?': 'Diesen Kachel-Chat entfernen?',
  'Remove the chat of {title}? Its messages here, its waiting and running answers and its agent session end; its Telegram topic stays, marked as removed, for you to delete there if you like.':
    'Den Chat von {title} entfernen? Seine Nachrichten hier, seine wartenden und laufenden Antworten und seine Sitzung beim Agenten enden; sein Thema in Telegram bleibt, als entfernt gekennzeichnet, und du kannst es dort löschen, wenn du möchtest.',
  'This tile is no longer on your board. Its chat stays; if the tile comes back, it goes on here.':
    'Diese Kachel ist nicht mehr auf deinem Board. Ihr Chat bleibt; kommt die Kachel zurück, geht er hier weiter.',
  'not on the board': 'nicht auf dem Board',
  'Remove the chat of {title}? Its messages here, its waiting and running answers and its agent session end.':
    'Den Chat von {title} entfernen? Seine Nachrichten hier, seine wartenden und laufenden Antworten und seine Sitzung beim Agenten enden.',
  Keep: 'Behalten',
  'Send again': 'Nochmal senden',
  'Use another AI': 'Andere KI nehmen',
  'Sends it again to {agent}, which answers from then on': 'Sendet es nochmal an {agent}; ab dann antwortet {agent}',
  'What the builder had changed by then is still there.': 'Was der Builder bis dahin geändert hatte, ist noch da.',
  'The files went with the first try. Attach them again, then send.': 'Die Dateien gingen mit dem ersten Versuch mit. Hänge sie nochmal an und sende dann.',
  'Open its topic in Telegram': 'Sein Thema in Telegram öffnen',
  'Remove this tile chat': 'Diesen Kachel-Chat entfernen',
  'You have as many tile chats as you can have. Remove one to start another.':
    'Du hast so viele Kachel-Chats, wie du haben kannst. Entferne einen, um einen neuen anzufangen.',
  'More for the chat of {title}': 'Mehr zum Chat von {title}',
  'Chat of the tile {title}': 'Chat der Kachel {title}',
  'Ask about {title}': 'Frag zu {title}',
  'What it noted about you stays, and a new chat of this tile finds it.': 'Was er sich notiert hat, bleibt, und ein neuer Chat dieser Kachel findet es wieder.',
  'What it noted about you stays, and a new chat of this folder finds it.': 'Was er sich notiert hat, bleibt, und ein neuer Chat dieses Ordners findet es wieder.',
  'This chat has its own history and its own notes, and keeps to this folder; the routines of its tiles answer here and read what you write back. Like the assistant, it can update your data but never changes your tiles.':
    'Dieser Chat hat seinen eigenen Verlauf und eigene Notizen und bleibt bei diesem Ordner; die Routinen seiner Kacheln antworten hier und lesen, was du zurückschreibst. Wie der Assistent kann er deine Daten ändern, aber nie deine Kacheln.',
  'This chat has its own history and its own notes, and keeps to this tile; the tile’s routines answer here and read what you write back. Like the assistant, it can update your data but never changes your tiles.':
    'Dieser Chat hat seinen eigenen Verlauf und eigene Notizen und bleibt bei dieser Kachel; die Routinen der Kachel antworten hier und lesen, was du zurückschreibst. Wie der Assistent kann er deine Daten ändern, aber nie deine Kacheln.',
  'Message in the chat of {title}': 'Nachricht im Chat von {title}',
  'Each of your tile chats has a topic of its own there; what you write in General goes to the assistant of your board.':
    'Jeder deiner Kachel-Chats hat dort ein eigenes Thema; was du in „Allgemein“ schreibst, geht an den Assistenten deines Boards.',
  '{n} waiting in the assistant’s chats (the board’s and the tile chats)|{n} waiting in the assistant’s chats (the board’s and the tile chats)':
    '{n} wartet in den Chats des Assistenten (dem des Boards und den Kachel-Chats)|{n} warten in den Chats des Assistenten (dem des Boards und den Kachel-Chats)',
  // --- connectors: their settings, the yes on a tile, their secrets ---------------------------------
  Connectors: 'Verbindungen',
  'A small computer of yours at home that runs the scripts of the tiles you allow there, in your home network.':
    'Ein kleiner Computer bei dir zu Hause, der die Skripte der Kacheln ausführt, die du dort erlaubst, in deinem Heimnetz.',
  'home network smart home plug Raspberry Pi local device#search': 'Connector Heimnetz Smart Home smarte Steckdose Raspberry Pi lokal Gerät',
  'A connector is a small program on a computer in your home, such as a Raspberry Pi, that runs the scripts of the tiles you allow there. Only it reaches your home network, a smart plug for example, and it runs nothing of a tile before you allow that tile on your board.':
    'Ein Connector ist ein kleines Programm auf einem Computer bei dir zu Hause, etwa einem Raspberry Pi, das die Skripte der Kacheln ausführt, die du dort erlaubst. Nur er erreicht dein Heimnetz, zum Beispiel eine smarte Steckdose, und er führt nichts von einer Kachel aus, bevor du diese Kachel auf deinem Board erlaubt hast.',
  'Your board runs on the hub, which runs no scripts, so it has no connector: a connector runs the scripts your workspace builds, and you have no workspace yet.':
    'Dein Board läuft auf dem Server, der keine Skripte ausführt, deshalb hat es keinen Connector: Ein Connector führt die Skripte aus, die dein Arbeitsbereich baut, und du hast noch keinen Arbeitsbereich.',
  'Make a connector': 'Einen Connector anlegen',
  'Its name': 'Sein Name',
  'Lower-case letters, digits and -. A tile names it to run there.': 'Kleinbuchstaben, Ziffern und -. Eine Kachel nennt ihn, um dort zu laufen.',
  'Make the connector': 'Connector anlegen',
  'The token of “{name}”': 'Das Token von „{name}“',
  'This token is shown only once. Copy it now and give it to your connector. Keep it secret: whoever has it runs the tiles you allow at home, with their secrets.':
    'Dieses Token wird nur einmal gezeigt. Kopiere es jetzt und gib es deinem Connector. Halte es geheim: Wer es hat, führt die Kacheln aus, die du zu Hause erlaubst, mit ihren Schlüsseln und Passwörtern.',
  'The connector’s token': 'Das Token des Connectors',
  'Copy {what}': '{what} kopieren',
  'Connected since {when}': 'Verbunden seit {when}',
  Connected: 'Verbunden',
  'Not connected · last seen {when}': 'Nicht verbunden · zuletzt gesehen {when}',
  'Not connected': 'Nicht verbunden',
  'Its token ended when your password changed. Make a new token and give it to the connector.':
    'Sein Token ist mit der Änderung deines Passworts abgelaufen. Erstelle ein neues Token und gib es dem Connector.',
  'Tiles that run there': 'Kacheln, die dort laufen',
  'None yet. Ask your agent for a tile that runs at “{name}”, and allow it on your board.':
    'Noch keine. Bitte deinen Agenten um eine Kachel, die an „{name}“ läuft, und erlaube sie auf deinem Board.',
  Allowed: 'Erlaubt',
  'Waits for your yes': 'Wartet auf dein Ja',
  'Changed: waits for your yes': 'Geändert: wartet auf dein Ja',
  'Its files have not come yet': 'Ihre Dateien sind noch nicht da',
  'Cannot run there': 'Kann dort nicht laufen',
  'No connector of this name': 'Kein Connector mit diesem Namen',
  'See what runs': 'Ansehen, was läuft',
  'Look and allow': 'Ansehen und erlauben',
  'New token': 'Neues Token',
  'Remove the connector': 'Connector entfernen',
  'Removing it ends its token, and your yes to each of its tiles goes with it: they run nowhere until you make a connector again and allow them.':
    'Das Entfernen beendet sein Token, und dein Ja zu jeder seiner Kacheln geht mit: Sie laufen nirgends, bis du wieder einen Connector anlegst und sie erlaubst.',
  'A new token ends the one it has now: the connector stops at once, until you give it the new one.':
    'Ein neues Token beendet das jetzige: Der Connector hält sofort an, bis du ihm das neue gibst.',
  'A connector is for your own account only: go back to your own board first.':
    'Ein Connector ist nur für dein eigenes Konto: Geh zuerst zurück zu deinem eigenen Board.',
  'Enough connector tokens were made for this account today. Try again tomorrow.':
    'Für dieses Konto wurden heute genug Connector-Tokens erstellt. Versuche es morgen wieder.',
  'That is not an address in a home network. Enter one address such as 192.168.1.20, or a network such as 192.168.1.0/24.':
    'Das ist keine Adresse in einem Heimnetz. Gib eine Adresse wie 192.168.1.20 ein oder ein Netz wie 192.168.1.0/24.',
  'every {n} minute|every {n} minutes': 'jede Minute|alle {n} Minuten',
  'every {n} hour|every {n} hours': 'jede Stunde|alle {n} Stunden',
  'every {n} day|every {n} days': 'jeden Tag|alle {n} Tage',
  'This tile’s script runs at your connector “{name}”, which you do not have yet, so it does not run. Make it in {place}.':
    'Das Skript dieser Kachel läuft an deinem Connector „{name}“, den du noch nicht hast, deshalb läuft es nicht. Leg ihn unter {place} an.',
  'This tile’s script runs at your connector “{name}”. Your workspace has not sent its files yet; you can allow it once they are here.':
    'Das Skript dieser Kachel läuft an deinem Connector „{name}“. Dein Arbeitsbereich hat ihre Dateien noch nicht geschickt; du kannst sie erlauben, sobald sie da sind.',
  'Your connector “{name}” is not connected, so this tile’s script does not run. The tile shows what it last had.':
    'Dein Connector „{name}“ ist nicht verbunden, deshalb läuft das Skript dieser Kachel nicht. Die Kachel zeigt, was sie zuletzt hatte.',
  'Changed: allow it at home again': 'Geändert: zu Hause neu erlauben',
  'Runs at home: waits for your yes': 'Läuft zu Hause: wartet auf dein Ja',
  'At home, in the tile’s menu, brings this back.': '„Zu Hause“ im Menü der Kachel holt das zurück.',
  '{title} at home': '{title} zu Hause',
  'At home': 'Zu Hause',
  'The new addresses are kept. The script reaches them from its next run.':
    'Die neuen Adressen sind gespeichert. Das Skript erreicht sie ab seinem nächsten Lauf.',
  'Allowed. It runs at your connector from now on.': 'Erlaubt. Es läuft ab jetzt an deinem Connector.',
  'This tile’s script runs on your connector “{name}”, in your home network. You allowed it {when}.':
    'Das Skript dieser Kachel läuft auf deinem Connector „{name}“, in deinem Heimnetz. Du hast es {when} erlaubt.',
  'This tile’s script runs on your connector “{name}”, in your home network. Nothing of it runs there before you allow it here.':
    'Das Skript dieser Kachel läuft auf deinem Connector „{name}“, in deinem Heimnetz. Nichts davon läuft dort, bevor du es hier erlaubst.',
  'Its files changed since you allowed it. The script stands still until you allow these files.':
    'Seine Dateien haben sich geändert, seit du es erlaubt hast. Das Skript steht still, bis du diese Dateien erlaubst.',
  'This tile cannot run at a connector as it is. Ask your agent what keeps it.':
    'Diese Kachel kann so, wie sie ist, nicht an einem Connector laufen. Frag deinen Agenten, was sie aufhält.',
  'How often': 'Wie oft',
  'Your workspace has not sent the files of this tile yet. You can allow it once they are here.':
    'Dein Arbeitsbereich hat die Dateien dieser Kachel noch nicht geschickt. Du kannst sie erlauben, sobald sie da sind.',
  'The files it runs': 'Die Dateien, die es ausführt',
  'Read them before you allow it: this is the code that will run in your home network.':
    'Lies sie, bevor du es erlaubst: Das ist der Code, der in deinem Heimnetz laufen wird.',
  'What it may reach at home': 'Was es zu Hause erreichen darf',
  'The script can reach exactly these addresses and nothing else in your home network.':
    'Das Skript kann genau diese Adressen erreichen und sonst nichts in deinem Heimnetz.',
  'It reaches nothing in your home network.': 'Es erreicht nichts in deinem Heimnetz.',
  'Keep these addresses': 'Diese Adressen speichern',
  'Allow at home': 'Zu Hause erlauben',
  'Take back the yes': 'Ja zurücknehmen',
  'Take back the yes?': 'Ja zurücknehmen?',
  'Take back the yes? Nothing of this tile runs at your connector until you allow it again.':
    'Ja zurücknehmen? Nichts von dieser Kachel läuft an deinem Connector, bis du sie wieder erlaubst.',
  'This file is not text, so it cannot be shown here.': 'Diese Datei ist kein Text, deshalb kann sie hier nicht gezeigt werden.',
  'It runs at your connector “{name}”, which does not run it now': 'Es läuft an deinem Connector „{name}“, der es gerade nicht ausführt',
  'The value goes encrypted from this page to your connector “{name}”. The hub passes it on and cannot read it, and nobody can see it here again.':
    'Der Wert geht verschlüsselt von dieser Seite an deinen Connector „{name}“. Der Server reicht ihn weiter und kann ihn nicht lesen, und niemand kann ihn hier wieder sehen.',
  'This tile runs at your connector “{name}”, which you do not have yet. Make it in {place}; its secrets can be entered once it is connected.':
    'Diese Kachel läuft an deinem Connector „{name}“, den du noch nicht hast. Leg ihn unter {place} an; ihre Schlüssel und Passwörter lassen sich eingeben, sobald er verbunden ist.',
  'Your connector “{name}” is not connected. Its secrets can be entered once it is.':
    'Dein Connector „{name}“ ist nicht verbunden. Seine Schlüssel und Passwörter lassen sich eingeben, sobald er es ist.',
  'Your connector “{name}” is starting. Its secrets can be entered in a moment.':
    'Dein Connector „{name}“ startet. Gleich lassen sich seine Schlüssel und Passwörter eingeben.',
  'At home: {name}': 'Zu Hause: {name}',
  'None yet. When a tile that runs there needs a key or a token, its name shows here.':
    'Noch keine. Wenn eine Kachel, die dort läuft, einen Schlüssel oder ein Token braucht, erscheint sein Name hier.',
  'Stored at your connector “{name}”.': 'An deinem Connector „{name}“ gespeichert.',
  'Add a secret at your connector': 'Schlüssel an deinem Connector hinzufügen',
  '{name} is stored at your connector “{connector}”.': '{name} ist an deinem Connector „{connector}“ gespeichert.',
  'Your connector “{name}” is not connected. Start it, then delete the secret again.':
    'Dein Connector „{name}“ ist nicht verbunden. Starte ihn und lösche den Schlüssel dann noch einmal.',
  'Your connector “{name}” is not connected. Start it, then enter the value again.':
    'Dein Connector „{name}“ ist nicht verbunden. Starte ihn und gib den Wert dann noch einmal ein.',
  'A connector keeps at most 50 secrets. Delete one first.': 'Ein Connector speichert höchstens 50 Schlüssel. Lösche zuerst einen.',
  'The connector did not answer. Look at the list: it shows what is stored.':
    'Der Connector hat nicht geantwortet. Sieh in die Liste: Sie zeigt, was gespeichert ist.',
  'The connector did not store it.': 'Der Connector hat es nicht gespeichert.',
  'The connector did not delete it.': 'Der Connector hat es nicht gelöscht.',
  'Your board runs on the hub, which runs no scripts, so a connector would have nothing to run.':
    'Dein Board läuft auf dem Server, der keine Skripte ausführt, deshalb hätte ein Connector nichts auszuführen.',
  'An account has one connector. Remove it first to make another.': 'Ein Konto hat einen Connector. Entferne ihn zuerst, um einen anderen anzulegen.',
  'You have a connector of this name already.': 'Du hast schon einen Connector mit diesem Namen.',
  'This connector is not there any more.': 'Diesen Connector gibt es nicht mehr.',
  'This tile does not run at this connector any more.': 'Diese Kachel läuft nicht mehr an diesem Connector.',
  'Your workspace has not sent the files of this tile yet. Try again once it has.':
    'Dein Arbeitsbereich hat die Dateien dieser Kachel noch nicht geschickt. Versuche es wieder, sobald er es getan hat.',
  'The files of this tile changed while you were reading them. Look at them again.':
    'Die Dateien dieser Kachel haben sich geändert, während du sie gelesen hast. Sieh sie dir noch einmal an.',
  'Enter one address for each place the tile wants to reach.': 'Gib für jeden Ort, den die Kachel erreichen will, eine Adresse ein.',
  'Your connector is not connected. Start it, then try again.': 'Dein Connector ist nicht verbunden. Starte ihn und versuche es dann noch einmal.',
  'This tile runs at a connector you do not have yet. Make it in {place}.': 'Diese Kachel läuft an einem Connector, den du noch nicht hast. Leg ihn unter {place} an.',
  'Nothing of this tile runs at your connector until you allow its current files on the board.':
    'Nichts von dieser Kachel läuft an deinem Connector, bis du ihre jetzigen Dateien auf dem Board erlaubst.',
  'This tile runs at your connector once your agent has committed it.': 'Diese Kachel läuft an deinem Connector, sobald dein Agent sie committet hat.',
  'This connector does not run this tile.': 'Dieser Connector führt diese Kachel nicht aus.',
  'This tile’s script does not run: {reason}': 'Das Skript dieser Kachel läuft nicht: {reason}',
  'Cannot run there: {reason}': 'Kann dort nicht laufen: {reason}',
  'On the computer at home, in a copy of this repository, save the token in the file connector-token beside compose.connector.yaml, readable only by you. Then start the connector with this command:':
    'Speichere das Token auf dem Computer zu Hause, in einer Kopie dieses Repositorys, in der Datei connector-token neben compose.connector.yaml, nur für dich lesbar. Starte den Connector dann mit diesem Befehl:',
  'It needs Docker there. docker/README.md, section “A connector at home”, says each step.':
    'Dafür braucht es dort Docker. docker/README.md, Abschnitt „A connector at home“, nennt jeden Schritt.',
  // --- the mailbox (Settings, Mailbox) ---
  Mailbox: 'Postfach',
  'Your mail, for your assistant and its routines to read in your workspace. Only read: nothing is sent, moved or deleted.':
    'Deine E-Mail, damit dein Assistent und seine Routinen sie in deinem Arbeitsbereich lesen. Nur lesen: Nichts wird gesendet, verschoben oder gelöscht.',
  'mail email inbox IMAP Gmail Outlook calendar#search': 'E-Mail Mail Posteingang IMAP Gmail Outlook Kalender',
  'Claude Code brings your mail and calendar from your Claude account. That is the better way: connect them at claude.ai, allow the tools that read, and leave sending and deleting on ‘ask’.':
    'Claude Code bringt deine E-Mail und deinen Kalender aus deinem Claude-Konto mit. Das ist der bessere Weg: Verbinde sie auf claude.ai, erlaube die Werkzeuge, die lesen, und lass Senden und Löschen auf „fragen“.',
  'Connectors at claude.ai': 'Connectors auf claude.ai',
  '{agent} does not bring your mail. Connect your mailbox here.': '{agent} bringt deine E-Mail nicht mit. Verbinde dein Postfach hier.',
  'Connect here anyway': 'Trotzdem hier verbinden',
  'Your workspace needs an update before it can keep a mailbox: it does not yet keep it out of your agent’s reach. Ask your administrator to update it.':
    'Dein Arbeitsbereich braucht ein Update, bevor er ein Postfach aufbewahren kann: Er hält es noch nicht von deinem Agenten fern. Bitte deinen Admin, ihn zu aktualisieren.',
  'Your workspace has not said whether it can keep a mailbox, which means it needs an update. Ask your administrator to update it.':
    'Dein Arbeitsbereich hat nicht gesagt, ob er ein Postfach aufbewahren kann; das heißt, er braucht ein Update. Bitte deinen Admin, ihn zu aktualisieren.',
  'Your workspace is offline. Start it, and its mailbox shows here.': 'Dein Arbeitsbereich ist offline. Starte ihn, dann erscheint sein Postfach hier.',
  'Your workspace is waking. What you do here waits for it a moment.': 'Dein Arbeitsbereich wacht auf. Was du hier tust, wartet einen Moment auf ihn.',
  'Your workspace is offline. To connect, test or remove the mailbox, start it.': 'Dein Arbeitsbereich ist offline. Starte ihn, um das Postfach zu verbinden, zu testen oder zu entfernen.',
  'Your workspace is starting. The mailbox can be connected in a moment.': 'Dein Arbeitsbereich startet gerade. Das Postfach lässt sich gleich verbinden.',
  'The mailbox is removed from your workspace.': 'Das Postfach ist aus deinem Arbeitsbereich entfernt.',
  'Connected. Test it to see that the server takes the sign-in.': 'Verbunden. Teste es, um zu sehen, dass der Server die Anmeldung annimmt.',
  'Your assistant reads it in its chat and in routines, while its internet is “{off}” or “{search}” ({place}).':
    'Dein Assistent liest es in seinem Chat und in Routinen, solange sein Internet auf „{off}“ oder „{search}“ steht ({place}).',
  'For your calendar, put the Calendar tile from the gallery on your board.': 'Für deinen Kalender setz die Kachel „Kalender“ aus der Galerie auf dein Board.',
  'The mailbox can be read.': 'Das Postfach lässt sich lesen.',
  'The workspace did not say why.': 'Der Arbeitsbereich hat nicht gesagt, warum.',
  'The workspace did not remove it.': 'Der Arbeitsbereich hat es nicht entfernt.',
  'The workspace did not take it.': 'Der Arbeitsbereich hat es nicht angenommen.',
  'Connected {when}, port 993 with TLS': 'Verbunden {when}, Port 993 mit TLS',
  'Test#mailbox': 'Testen',
  'The mail server refused the user name or password. Nothing is tried until you enter them anew below.':
    'Der Mailserver hat den Benutzernamen oder das Passwort abgelehnt. Nichts wird versucht, bis du sie unten neu eingibst.',
  'Trying the mailbox once. This takes up to half a minute.': 'Das Postfach wird einmal versucht. Das dauert bis zu einer halben Minute.',
  'Remove the mailbox?': 'Postfach entfernen?',
  'Remove the mailbox? Your workspace forgets the user name and the password, and your assistant can no longer read your mail.':
    'Postfach entfernen? Dein Arbeitsbereich vergisst den Benutzernamen und das Passwort, und dein Assistent kann deine E-Mail nicht mehr lesen.',
  'Enter the sign-in anew': 'Anmeldung neu eingeben',
  'Connect a mailbox in its place': 'Ein Postfach an seiner Stelle verbinden',
  'Connect your mailbox': 'Dein Postfach verbinden',
  Provider: 'Anbieter',
  'Other: type the server': 'Anderer: Server eingeben',
  'Outlook.com: not possible yet': 'Outlook.com: noch nicht möglich',
  'Outlook.com is not possible yet: Microsoft takes no passwords for it.': 'Outlook.com ist noch nicht möglich: Microsoft nimmt dafür keine Passwörter an.',
  'Mail server (IMAP)': 'Mailserver (IMAP)',
  'Port 993 with TLS, and no other.': 'Port 993 mit TLS, kein anderer.',
  'Server {server}, port 993 with TLS.': 'Server {server}, Port 993 mit TLS.',
  'User name': 'Benutzername',
  'Usually your mail address': 'Meist deine E-Mail-Adresse',
  'App password': 'App-Passwort',
  'Gmail takes an app password here, not your Google password. Make one in your Google account (it needs 2-Step Verification):':
    'Gmail nimmt hier ein App-Passwort, nicht dein Google-Passwort. Leg eins in deinem Google-Konto an (dafür braucht es die Bestätigung in zwei Schritten):',
  'iCloud takes an app-specific password here, not your Apple Account password. Make one at your Apple Account, under Sign-In and Security:':
    'iCloud nimmt hier ein app-spezifisches Passwort, nicht das Passwort deines Apple Accounts. Leg eins in deinem Apple Account an, unter „Anmeldung und Sicherheit“:',
  'This password can also delete and send mail and reset other accounts of yours. Here it is only used to read: by your assistant and its routines, in your workspace. Text in a mail can try to talk the assistant into things; it is told never to follow it.':
    'Mit diesem Passwort lassen sich auch E-Mails löschen und senden und andere Konten von dir zurücksetzen. Hier wird es nur zum Lesen verwendet: von deinem Assistenten und seinen Routinen, in deinem Arbeitsbereich. Text in einer E-Mail kann versuchen, den Assistenten zu etwas zu überreden; er hat die Anweisung, dem nie zu folgen.',
  'It goes sealed from this page to your workspace; the hub passes it on and cannot read it, and nobody can see it here again.':
    'Es geht verschlüsselt von dieser Seite zu deinem Arbeitsbereich; der Hub reicht es weiter und kann es nicht lesen, und niemand kann es hier wieder sehen.',
  'The mail server is a host name, such as imap.example.org.': 'Der Mailserver ist ein Hostname, etwa imap.example.org.',
  'Your workspace needs an update before it can keep a mailbox. Nothing was sent.': 'Dein Arbeitsbereich braucht ein Update, bevor er ein Postfach aufbewahren kann. Nichts wurde gesendet.',
  'Your board has no workspace, and a mailbox is read in one.': 'Dein Board hat keinen Arbeitsbereich, und ein Postfach wird in einem gelesen.',
  'The user name and the password may have at most 4 KB together.': 'Benutzername und Passwort dürfen zusammen höchstens 4 KB haben.',
  'A mailbox is for your own account only. Switch back to your own account first.': 'Ein Postfach gibt es nur für dein eigenes Konto. Wechsle zuerst zurück in dein eigenes Konto.',
  'GMX: first switch on IMAP access in the settings of your GMX mailbox.': 'GMX: Schalte zuerst den IMAP-Zugriff in den Einstellungen deines GMX-Postfachs ein.',
  'web.de: first switch on IMAP access in the settings of your web.de mailbox.': 'web.de: Schalte zuerst den IMAP-Zugriff in den Einstellungen deines web.de-Postfachs ein.',
  'T-Online: first switch on IMAP access in the settings of your T-Online mailbox and make a separate mail password there; that is the password to enter here.':
    'T-Online: Schalte zuerst den IMAP-Zugriff in den Einstellungen deines T-Online-Postfachs ein und leg dort ein eigenes E-Mail-Passwort an; das ist das Passwort, das du hier eingibst.',
  // Updating a taken tile.
  'Update…': 'Aktualisieren …',
  'Update to version {n}…': 'Auf Version {n} aktualisieren …',
  'On your board as “{title}”': 'Auf deinem Board als „{title}“',
  'On your board as “{title}”: version {n}': 'Auf deinem Board als „{title}“: Version {n}',
  'On your board: version {n}': 'Auf deinem Board: Version {n}',
  'This tile has no record of where it was taken from, so it cannot be updated.': 'Diese Kachel weiß nicht mehr, woher sie übernommen wurde, deshalb lässt sie sich nicht aktualisieren.',
  'This tile has the newest version already.': 'Diese Kachel hat schon die neueste Version.',
  'What this tile was taken from is no longer in the gallery.': 'Das, woraus diese Kachel übernommen wurde, ist nicht mehr in der Galerie.',
  'A tile is updated in a workspace; this board has none.': 'Eine Kachel wird in einem Arbeitsbereich aktualisiert; dieses Board hat keinen.',
  'It gets a refresh script: {file}': 'Sie bekommt ein Aktualisierungsskript: {file}',
  'Its refresh script changes: {file}': 'Ihr Aktualisierungsskript ändert sich: {file}',
  'Its refresh script goes: {file}': 'Ihr Aktualisierungsskript fällt weg: {file}',
  'It gets a connect script: {file}': 'Sie bekommt ein Verbindungsskript: {file}',
  'Its connect script changes: {file}': 'Ihr Verbindungsskript ändert sich: {file}',
  'Its connect script goes: {file}': 'Ihr Verbindungsskript fällt weg: {file}',
  'It gets a job script: {file}': 'Sie bekommt ein Aufgabenskript: {file}',
  'Its job script changes: {file}': 'Ihr Aufgabenskript ändert sich: {file}',
  'Its job script goes: {file}': 'Ihr Aufgabenskript fällt weg: {file}',
  'Update “{title}”': '„{title}“ aktualisieren',
  'From version {from} to version {to} of “{source}”.': 'Von Version {from} auf Version {to} von „{source}“.',
  'To the starter “{source}” as it is now.': 'Auf die Vorlage „{source}“, wie sie jetzt ist.',
  'Asking your workspace what the tile is now…': 'Dein Arbeitsbereich wird gefragt, wie die Kachel jetzt ist …',
  'This changed since you looked at it, and nothing was updated. This is the update as it is now: read it again.': 'Das hat sich geändert, seit du es angesehen hast, und nichts wurde aktualisiert. So sieht die Aktualisierung jetzt aus: lies sie noch einmal.',
  'Updated to version {n}.': 'Auf Version {n} aktualisiert.',
  'Updated.': 'Aktualisiert.',
  'Update': 'Aktualisieren',
  'Its page changes.': 'Ihre Seite ändert sich.',
  'It newly asks for {names}.': 'Sie fragt neu nach {names}.',
  'It no longer asks for {names}.': 'Sie fragt nicht mehr nach {names}.',
  'Its scripts newly contact {hosts}.': 'Ihre Skripte kontaktieren neu {hosts}.',
  'It sets up the project {name} in your workspace.': 'Sie richtet das Projekt {name} in deinem Arbeitsbereich ein.',
  'It changes the project {name} in your workspace.': 'Sie ändert das Projekt {name} in deinem Arbeitsbereich.',
  'Its page and its scripts stay as they are; only its settings change.': 'Ihre Seite und ihre Skripte bleiben, wie sie sind; nur ihre Einstellungen ändern sich.',
  'What it is now': 'Was es jetzt ist',
  'What changes': 'Was sich ändert',
  'It keeps its name, its place on the board, its data, its secrets and who it is shared with.': 'Sie behält ihren Namen, ihren Platz auf dem Board, ihre Daten, ihre Schlüssel und Passwörter und mit wem sie geteilt ist.',
  'This tile was changed on your board since you took it. The update replaces those changes; the tile’s history keeps them.': 'Diese Kachel wurde auf deinem Board geändert, seit du sie übernommen hast. Die Aktualisierung ersetzt diese Änderungen; der Verlauf der Kachel behält sie.',
  'Read it before you update the tile: this is the code that will run.': 'Lies es, bevor du die Kachel aktualisierst: Das ist der Code, der laufen wird.',
  'There is no tile widgets/{name}/ in the workspace now, so nothing was updated.': 'Im Arbeitsbereich gibt es jetzt keine Kachel widgets/{name}/, deshalb wurde nichts aktualisiert.',
  'widgets/{name}/ has no record of being taken from this source now, so nothing was updated.': 'widgets/{name}/ weiß jetzt nicht mehr, dass sie aus dieser Quelle übernommen wurde, deshalb wurde nichts aktualisiert.',
  'widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.': 'widgets/{name}/ hat sich geändert, seit die Aktualisierung gezeigt wurde, deshalb wurde nichts aktualisiert. Sieh dir die Aktualisierung noch einmal an.',
  'The tile could not be updated: {error}': 'Die Kachel ließ sich nicht aktualisieren: {error}',
  'There is no tile widgets/{name}/ in the workspace now, so its instructions for the assistant were not switched on.':
    'Im Arbeitsbereich gibt es jetzt keine Kachel widgets/{name}/, darum wurden ihre Anweisungen für den Assistenten nicht eingeschaltet.',
  'The instructions for the assistant of widgets/{name}/ changed in the workspace meanwhile, so nothing was switched on. Look at them again.':
    'Die Anweisungen für den Assistenten von widgets/{name}/ haben sich im Arbeitsbereich inzwischen geändert, darum wurde nichts eingeschaltet. Sieh sie dir noch einmal an.',
  'The instructions for the assistant could not be switched: {error}': 'Die Anweisungen für den Assistenten ließen sich nicht umschalten: {error}',
  'The packages of the project {name} could not be installed, so the tile was not updated: {why}': 'Die Pakete des Projekts {name} ließen sich nicht installieren, deshalb wurde die Kachel nicht aktualisiert: {why}',
  'The packages of the project {name} were not installed within {n} minute, so the tile was not updated.|The packages of the project {name} were not installed within {n} minutes, so the tile was not updated.': 'Die Pakete des Projekts {name} wurden nicht innerhalb von {n} Minute installiert, deshalb wurde die Kachel nicht aktualisiert.|Die Pakete des Projekts {name} wurden nicht innerhalb von {n} Minuten installiert, deshalb wurde die Kachel nicht aktualisiert.',
  'Your workspace went offline once the packages of the project {name} were installed, so the tile was not updated.': 'Dein Arbeitsbereich ging offline, nachdem die Pakete des Projekts {name} installiert waren, deshalb wurde die Kachel nicht aktualisiert.',
  // --- The notices: the bell in the bar and its panel ---------------------------------------------
  Notices: 'Mitteilungen',
  'Notices: a problem': 'Mitteilungen: ein Problem',
  'Notices: something waits for you': 'Mitteilungen: etwas wartet auf dich',
  'Notices: {n} thing waits for you|Notices: {n} things wait for you': 'Mitteilungen: {n} Sache wartet auf dich|Mitteilungen: {n} Sachen warten auf dich',
  'Nothing new. Nothing waits for you.': 'Nichts Neues. Nichts wartet auf dich.',
  'Unread:': 'Ungelesen:',
  'Waiting for you': 'Wartet auf dich',
  Problems: 'Probleme',
  New: 'Neu',
  'For the administrator': 'Für die Admins',
  'Look at it': 'Ansehen',
  'Dismiss “{title}”': '„{title}“ ausblenden',
  'Clear all': 'Alle ausblenden',
  '{routine} waits for your yes': '{routine} wartet auf dein Ja',
  'A routine the assistant proposed for the tile “{tile}”.': 'Eine Routine, die der Assistent für die Kachel „{tile}“ vorgeschlagen hat.',
  'A routine the assistant proposed.': 'Eine Routine, die der Assistent vorgeschlagen hat.',
  'A routine the builder proposed for the tile “{tile}”.': 'Eine Routine, die der Builder für die Kachel „{tile}“ vorgeschlagen hat.',
  'A routine the builder proposed.': 'Eine Routine, die der Builder vorgeschlagen hat.',
  'A routine for the tile “{tile}”.': 'Eine Routine für die Kachel „{tile}“.',
  '{routine} asks for more': '{routine} bittet um mehr',
  'It was changed and waits for your yes again.': 'Sie wurde geändert und wartet wieder auf dein Ja.',
  'The builder asks to start {job}': 'Der Builder bittet, {job} zu starten',
  'On the tile “{tile}”. Nothing runs until you start it.': 'Auf der Kachel „{tile}“. Nichts läuft, bevor du es startest.',
  'A project waits for your yes: {name}': 'Ein Projekt wartet auf dein Ja: {name}',
  'An update of {name} waits for your yes': 'Eine Aktualisierung von {name} wartet auf dein Ja',
  'Open Projects': 'Projekte öffnen',
  'The assistant asks to write to the table {table}': 'Der Assistent bittet, in die Tabelle {table} zu schreiben',
  'Say yes or no in the database settings.': 'Sag Ja oder Nein in den Einstellungen der Datenbank.',
  'Open Database': 'Datenbank öffnen',
  '{tile} changed: allow it at home again': '{tile} hat sich geändert: Erlaube sie zu Hause noch einmal',
  'A change of {tile} waits for your yes': 'Eine Änderung in {tile} wartet auf dein Ja',
  '{tile} waits for your yes to run at home': '{tile} wartet auf dein Ja, um zu Hause zu laufen',
  'It runs at your connector “{connector}”.': 'Sie läuft an deinem Connector „{connector}“.',
  'Your sign-in to {agent} has ended': 'Deine Anmeldung bei {agent} ist abgelaufen',
  'Your sign-in to {agent} ends soon': 'Deine Anmeldung bei {agent} läuft bald ab',
  'Sign in again to use the chat.': 'Melde dich neu an, um den Chat zu nutzen.',
  'Sign in again before {date}, so that the chat keeps working.': 'Melde dich vor dem {date} neu an, damit der Chat weiter funktioniert.',
  'The terms of use of this server have changed': 'Die Nutzungsbedingungen dieses Servers haben sich geändert',
  'This server has terms of use': 'Dieser Server hat Nutzungsbedingungen',
  'Read them, then accept them.': 'Lies sie und nimm sie dann an.',
  'Read the terms': 'Bedingungen lesen',
  'Add an e-mail address': 'E-Mail-Adresse hinzufügen',
  'So that you can set a new password yourself if you forget yours.': 'Damit du selbst ein neues Passwort setzen kannst, falls du deins vergisst.',
  'Add one': 'Hinzufügen',
  'Your workspace could not be made': 'Dein Arbeitsbereich konnte nicht eingerichtet werden',
  'Open First steps': 'Erste Schritte öffnen',
  'Your workspace could not be woken': 'Dein Arbeitsbereich konnte nicht geweckt werden',
  'The server is full at the moment.': 'Der Server ist gerade voll.',
  'The board still works; scripts, agent runs and restores wait until it is back.': 'Das Board funktioniert weiter; Skripte, Läufe der Agenten und Wiederherstellungen warten, bis er zurück ist.',
  'Your workspace is over its allowance': 'Dein Arbeitsbereich ist über seinem Kontingent',
  'Scripts that write files and jobs wait until you make room.': 'Skripte, die Dateien schreiben, und Jobs warten, bis du Platz schaffst.',
  '{routine} was skipped': '{routine} wurde übersprungen',
  '{routine} failed': '{routine} ist fehlgeschlagen',
  '{job} failed': '{job} ist fehlgeschlagen',
  'On the tile “{tile}”.': 'Auf der Kachel „{tile}“.',
  'Put the result of {job} away': 'Ergebnis von {job} wegräumen',
  '{tile} could not refresh': '{tile} konnte nicht aktualisieren',
  'Not refreshed since {when}.': 'Seit {when} nicht mehr aktualisiert.',
  'Not refreshed once yet.': 'Noch nie aktualisiert.',
  'The script said: “{words}”': 'Das Skript meldet: „{words}“',
  'The service probably refuses its key or its sign-in, or it is missing.': 'Vermutlich lehnt der Dienst den Schlüssel oder die Anmeldung ab, oder sie fehlen.',
  'The service probably cannot be reached now or has too much to do.': 'Vermutlich ist der Dienst gerade nicht erreichbar oder überlastet.',
  'The next try is {when}.': 'Nächster Versuch {when}.',
  'There is a newer version of this tile, which may help.': 'Es gibt eine neuere Version dieser Kachel, die vielleicht hilft.',
  'Its script probably no longer fits what the service answers.': 'Vermutlich kommt ihr Skript mit der Antwort des Dienstes nicht mehr zurecht.',
  'That began shortly after a change, which its history can take back.': 'Das begann kurz nach einer Änderung, die du im Verlauf zurücknehmen kannst.',
  'Look at the key': 'Schlüssel ansehen',
  'Look at its history': 'Verlauf ansehen',
  'Have it repaired': 'Reparieren lassen',
  'Have it repaired all the same': 'Trotzdem reparieren lassen',
  'The tile {name} last refreshed on {when}; since then its script has failed {n} times in a row. Repair it and change only this tile. bin/board check shows the error.':
    'Die Kachel {name} hat sich zuletzt am {when} aktualisiert; seitdem ist ihr Skript {n}-mal in Folge gescheitert. Repariere sie und ändere nur diese Kachel. bin/board check zeigt den Fehler.',
  'The tile {name} has not refreshed once yet; its script has failed {n} times in a row. Repair it and change only this tile. bin/board check shows the error.':
    'Die Kachel {name} hat sich noch kein einziges Mal aktualisiert; ihr Skript ist {n}-mal in Folge gescheitert. Repariere sie und ändere nur diese Kachel. bin/board check zeigt den Fehler.',
  '{tile} cannot load: a key is missing|{tile} cannot load: {n} keys are missing': '{tile} kann nicht laden: Ein Schlüssel fehlt|{tile} kann nicht laden: {n} Schlüssel fehlen',
  '{name} shares “{title}” with you': '{name} teilt „{title}“ mit dir',
  'A tile on your board is not shared with you': 'Eine Kachel auf deinem Board ist nicht mit dir geteilt',
  '“{title}” is in the gallery for everyone now': '„{title}“ ist jetzt für alle in der Galerie',
  'Your proposal of “{title}” was declined': 'Dein Vorschlag „{title}“ wurde abgelehnt',
  'Your proposal of “{title}” was closed': 'Dein Vorschlag „{title}“ wurde geschlossen',
  'Your proposal of “{title}” could not be sent': 'Dein Vorschlag „{title}“ konnte nicht gesendet werden',
  'A newer version of “{title}”': 'Eine neuere Version von „{title}“',
  'Version {version}. Your copy on the board stays as it is until you say yes.': 'Version {version}. Deine Kopie auf dem Board bleibt, wie sie ist, bis du Ja sagst.',
  'Your copy on the board stays as it is until you say yes.': 'Deine Kopie auf dem Board bleibt, wie sie ist, bis du Ja sagst.',
  'Look at the update': 'Aktualisierung ansehen',
  '{routine}: {excerpt}': '{routine}: {excerpt}',
  '{routine} has something for you': '{routine} hat etwas für dich',
  'From a routine you chose to be told about.': 'Von einer Routine, über die du Bescheid bekommen willst.',
  '{job} is done': '{job} ist fertig',
  '“{title}” is proposed for everyone': '„{title}“ ist für alle vorgeschlagen',
  '“{title}” could not go to the gallery for everyone': '„{title}“ konnte nicht in die Galerie für alle',
  'The gallery has version {version} of it already. Propose it again as the next version.': 'Die Galerie hat schon ihre Version {version}. Schlag sie noch einmal als nächste Version vor.',
  'By @{handle}.': 'Von @{handle}.',
  'Open Proposals': 'Vorschläge öffnen',
  'The workspace of @{handle} could not be made': 'Der Arbeitsbereich von @{handle} konnte nicht eingerichtet werden',
  'Remove the workspace of @{handle} by hand': 'Entferne den Arbeitsbereich von @{handle} von Hand',
  'The account was deleted {when}, and its workspace could not be removed.': 'Das Konto wurde {when} gelöscht, und sein Arbeitsbereich ließ sich nicht entfernen.',
  'Open Accounts': 'Konten öffnen',
  '{n} person has not accepted the terms of use|{n} people have not accepted the terms of use': '{n} Person hat die Nutzungsbedingungen nicht angenommen|{n} Personen haben die Nutzungsbedingungen nicht angenommen',
  'The gallery account does not work': 'Das Konto der Galerie funktioniert nicht',
  'Something is wrong in “{tile}”': 'Etwas stimmt nicht in „{tile}“',
  'Something is wrong in {file}': 'Etwas stimmt nicht in {file}',
  'The tile “{tile}” can’t be shown': 'Die Kachel „{tile}“ kann nicht gezeigt werden',
  'A file of it is broken.': 'Eine ihrer Dateien ist kaputt.',
  'Ask the builder to fix it': 'Den Builder bitten, es zu reparieren',
  'The tile {name} cannot be shown: a file in widgets/{name}/ is broken. Fix it so that the tile shows again.':
    'Die Kachel {name} kann nicht gezeigt werden: Eine Datei in widgets/{name}/ ist kaputt. Repariere sie, damit die Kachel wieder erscheint.',
  'Your board could not be read': 'Dein Board konnte nicht gelesen werden',
  'It shows no tiles until it is fixed.': 'Es zeigt keine Kacheln, bis das behoben ist.',
  'My board cannot be read: board.json is missing or broken. Fix it so that my tiles show again.':
    'Mein Board kann nicht gelesen werden: board.json fehlt oder ist kaputt. Repariere es, damit meine Kacheln wieder erscheinen.',
  'Your board’s look could not be read': 'Das Aussehen deines Boards konnte nicht gelesen werden',
  'It shows the standard look until you choose one in {place}.': 'Es zeigt das Standard-Aussehen, bis du eines in {place} wählst.',
  'Choose a look': 'Aussehen wählen',
  '{tile} stopped': '{tile} ist stehen geblieben',
  '{tile} ran into an error': 'In {tile} ist ein Fehler aufgetreten',
  'Something is wrong with {title}. The notices say what.': 'Mit {title} stimmt etwas nicht. Die Mitteilungen sagen, was.',
  'Something is wrong. The notices say what.': 'Etwas stimmt nicht. Die Mitteilungen sagen, was.',
  'The refresh of {tile} did not run': 'Die Aktualisierung von {tile} ist nicht gelaufen',
  // A tile's instructions for the assistant at a take, at an update and afterwards.
  'Your assistant follows them for this tile, within its own rules, with what it reaches: your connected services, the web as far as you allow it, messages to your phone, every tile’s data and its notes. They cannot widen any of that.':
    'Dein Assistent befolgt sie für diese Kachel, innerhalb seiner eigenen Regeln, mit dem, was er erreicht: deine verbundenen Dienste, das Web, soweit du es erlaubst, Nachrichten an dein Telefon, die Daten jeder Kachel und seine Notizen. Mehr können sie ihm nicht eröffnen.',
  'Let my assistant follow these instructions.':
    'Mein Assistent darf diese Anweisungen befolgen.',
  'Instructions for your assistant':
    'Anweisungen für deinen Assistenten',
  'From the gallery shared with everyone, reviewed there, version {version}.':
    'Aus der Galerie, die mit allen geteilt wird, dort geprüft, Version {version}.',
  'Without the tick the tile comes with them switched off; you can switch them on later in its menu.':
    'Ohne Häkchen kommt die Kachel mit ausgeschalteten Anweisungen; du kannst sie später in ihrem Menü einschalten.',
  'It brings instructions for your assistant.':
    'Sie bringt Anweisungen für deinen Assistenten mit.',
  'Its instructions for your assistant change.':
    'Ihre Anweisungen für deinen Assistenten ändern sich.',
  'It no longer brings instructions for your assistant.':
    'Sie bringt keine Anweisungen für deinen Assistenten mehr mit.',
  'This version brings instructions for your assistant, from the gallery shared with everyone, reviewed there.':
    'Diese Version bringt Anweisungen für deinen Assistenten mit, aus der Galerie, die mit allen geteilt wird, dort geprüft.',
  'This version changes the instructions for your assistant, from the gallery shared with everyone, reviewed there. First what changes, then the whole new text.':
    'Diese Version ändert die Anweisungen für deinen Assistenten, aus der Galerie, die mit allen geteilt wird, dort geprüft. Zuerst, was sich ändert, dann der ganze neue Text.',
  'This version has no instructions for your assistant any more. Your builder changed the ones you have, so they stay, as your own.':
    'Diese Version hat keine Anweisungen für deinen Assistenten mehr. Dein Builder hat deine geändert, deshalb bleiben sie, als deine eigenen.',
  'This version has no instructions for your assistant any more: the update takes them out.':
    'Diese Version hat keine Anweisungen für deinen Assistenten mehr: Die Aktualisierung nimmt sie heraus.',
  'Its project changes, and the instructions for your assistant act through it: say again whether your assistant follows them.':
    'Ihr Projekt ändert sich, und die Anweisungen für deinen Assistenten wirken über es: Sag noch einmal, ob dein Assistent sie befolgt.',
  'Your builder changed the instructions you have, or wrote them: they are your own. The update replaces them with the gallery’s text; the tile’s history keeps them.':
    'Dein Builder hat deine Anweisungen geändert oder geschrieben: Sie sind deine eigenen. Die Aktualisierung ersetzt sie durch den Text der Galerie; der Verlauf der Kachel behält sie.',
  'What changes in the instructions':
    'Was sich an den Anweisungen ändert',
  'new line':
    'neue Zeile',
  'line taken out':
    'herausgenommene Zeile',
  'The whole new text, version {version}:':
    'Der ganze neue Text, Version {version}:',
  'The whole new text:':
    'Der ganze neue Text:',
  'Without the tick the tile is updated and the instructions come switched off; you can switch them on later in its menu.':
    'Ohne Häkchen wird die Kachel aktualisiert und die Anweisungen kommen ausgeschaltet; du kannst sie später in ihrem Menü einschalten.',
  'Changed by your builder since: your own now.':
    'Seitdem von deinem Builder geändert: jetzt deine eigenen.',
  'An administrator of this server hid the tile they came with, so they were switched off.':
    'Ein Admin dieses Servers hat die Kachel verborgen, mit der sie kamen, deshalb wurden sie ausgeschaltet.',
  'The gallery took the tile they came with away, so they were switched off.':
    'Die Galerie hat die Kachel entfernt, mit der sie kamen, deshalb wurden sie ausgeschaltet.',
  'You let your assistant follow them on {time}.':
    'Du hast deinem Assistenten am {time} erlaubt, sie zu befolgen.',
  'You said no to them, so they stay off until you switch them on.':
    'Du hast Nein zu ihnen gesagt, deshalb bleiben sie aus, bis du sie einschaltest.',
  'An administrator of this server hides the tile they came with, so they cannot be switched on.':
    'Ein Admin dieses Servers verbirgt die Kachel, mit der sie kamen, deshalb lassen sie sich nicht einschalten.',
  'The instructions for “{title}” are off':
    'Die Anweisungen für „{title}“ sind aus',
  'An administrator of this server hid the tile they came with, so your assistant no longer follows them.':
    'Ein Admin dieses Servers hat die Kachel verborgen, mit der sie kamen, deshalb befolgt dein Assistent sie nicht mehr.',
  'The gallery took the tile they came with away, so your assistant no longer follows them. You can switch them on again.':
    'Die Galerie hat die Kachel entfernt, mit der sie kamen, deshalb befolgt dein Assistent sie nicht mehr. Du kannst sie wieder einschalten.',
  'Look at them':
    'Ansehen',
  'It comes without the instructions for the assistant its maker wrote for it: a board without a workspace has no assistant to follow them.':
    'Sie kommt ohne die Anweisungen für den Assistenten, die ihr Urheber für sie geschrieben hat: Ein Board ohne Arbeitsbereich hat keinen Assistenten, der sie befolgt.',
  'It comes with instructions for your assistant, reviewed in the gallery shared with everyone. You read them when you take it and decide whether your assistant follows them.':
    'Sie bringt Anweisungen für deinen Assistenten mit, geprüft in der Galerie, die mit allen geteilt wird. Du liest sie, wenn du sie nimmst, und entscheidest, ob dein Assistent sie befolgt.',
  'An administrator of this server hides the tile these instructions came with, so they stay off while it is hidden.':
    'Ein Admin dieses Servers verbirgt die Kachel, mit der diese Anweisungen kamen, deshalb bleiben sie aus, solange sie verborgen ist.',
  'This tile comes with instructions for your assistant: read them and say whether your assistant may follow them.':
    'Diese Kachel bringt Anweisungen für deinen Assistenten mit: Lies sie und sag, ob dein Assistent sie befolgen darf.',
  'The instructions for the assistant of widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.':
    'Die Anweisungen für den Assistenten von widgets/{name}/ haben sich geändert, seit die Aktualisierung gezeigt wurde, deshalb wurde nichts aktualisiert. Sieh dir die Aktualisierung noch einmal an.',
  'What your assistant follows when it works with “{title}”. They came with the tile from the gallery.':
    'Was dein Assistent befolgt, wenn er mit „{title}“ arbeitet. Sie kamen mit der Kachel aus der Galerie.',
  // Ein Wert, den ein Lauf für eine Einstellung eines Projekts vorschlägt (ProjectSettings.tsx, NoticesPanel.tsx).
  'The assistant suggests for “{setting}” of {project}: {old} → {new}': 'Der Assistent schlägt für „{setting}“ von {project} vor: {old} → {new}',
  'The builder suggests for “{setting}” of {project}: {old} → {new}': 'Der Builder schlägt für „{setting}“ von {project} vor: {old} → {new}',
  'The assistant suggests a value for “{setting}”': 'Der Assistent schlägt einen Wert für „{setting}“ vor',
  'The builder suggests a value for “{setting}”': 'Der Builder schlägt einen Wert für „{setting}“ vor',
  'A setting of the project {project}. Nothing changes until you set it.': 'Eine Einstellung des Projekts {project}. Nichts ändert sich, bis du sie setzt.',
  'not set': 'nicht festgelegt',
  'on': 'an',
  'off': 'aus',
  'This suggestion waits no longer: it was set, put away or replaced.': 'Dieser Vorschlag wartet nicht mehr: Er wurde gesetzt, weggelegt oder ersetzt.',
  'This suggestion no longer fits the setting, as the package declares it now: nothing was set.':
    'Dieser Vorschlag passt nicht mehr zur Einstellung, wie das Paket sie jetzt angibt: Es wurde nichts gesetzt.',
  // The gallery for visitors without an account (VisitorGallery.tsx), and its way back after the sign-up.
  'See what you can build': 'Sieh dir an, was du bauen kannst',
  'Sign up': 'Registrieren',
  'Sign up to take it': 'Registrieren, um sie zu nehmen',
  'Ready-made tiles you can take onto your board once you have one. Each one shows made-up data, never anybody’s own.':
    'Fertige Kacheln, die du auf dein Board nehmen kannst, sobald du eins hast. Jede zeigt ausgedachte Daten, nie die von jemandem.',
  // Die drei Kacheln unter dem Formular der Anmeldeseite (StartersToTry.tsx).
  'Try a few tiles': 'Probier ein paar Kacheln aus',
  'This is only for trying out: the data is made up, and nothing is saved.': 'Das ist nur zum Ausprobieren: Die Daten sind ausgedacht, und nichts wird gespeichert.',
  'Using tiles needs no AI. To build your own, you need your own AI and a workspace for it to work in; a new board here starts without one.':
    'Zum Benutzen brauchst du keine KI. Um eigene Kacheln zu bauen, brauchst du eine eigene KI und einen Arbeitsbereich, in dem sie arbeitet; ein neues Board startet hier ohne einen.',
  'See the whole gallery': 'Zur ganzen Galerie',
  'You chose this tile before you signed up. Add it to your board when you like.': 'Du hast diese Kachel vor deiner Registrierung gewählt. Leg sie auf dein Board, wann du magst.',
  // Apps mit Zugriff (MCP): die Seite, auf der man eine KI-App aufs Board lässt (Authorize.tsx), der
  // Eintrag in den Einstellungen (Apps.tsx), eine Nachricht aus einer App im Chat, eine von einer App
  // vorgeschlagene Routine und die Fehler dazu (errors.ts).
  'Apps with access': 'Apps mit Zugriff',
  'AI apps of yours, such as Claude or ChatGPT, that you let use your board with your assistant’s rights. Each one keeps its access until you remove it here.':
    'Deine KI-Apps, etwa Claude oder ChatGPT, die du mit den Rechten deines Assistenten auf dein Board lässt. Jede behält ihren Zugriff, bis du ihn hier entfernst.',
  'MCP Claude ChatGPT Gemini AI app phone access OAuth#search': 'MCP Claude ChatGPT Gemini KI App Handy Telefon Zugriff OAuth',
  'Let {app} use your board?': '{app} auf dein Board lassen?',
  'The app': 'Die App',
  'Confirmed by its address at {host}': 'Bestätigt durch ihre Adresse bei {host}',
  'It gave this name itself: nothing confirms it.': 'Diesen Namen hat sie sich selbst gegeben: Nichts bestätigt ihn.',
  'Afterwards you go to': 'Danach geht es weiter zu',
  'A program on this computer': 'Ein Programm auf diesem Computer',
  'What it may do': 'Was sie darf',
  'Read your tiles and their data, the tiles shared with you, Today and your routines': 'Deine Kacheln und ihre Daten lesen, die mit dir geteilten Kacheln, Heute und deine Routinen',
  'Change the data of your tiles and Today, and propose routines': 'Die Daten deiner Kacheln und Heute ändern und Routinen vorschlagen',
  'Send messages to your assistant and read its answers': 'Deinem Assistenten Nachrichten schicken und seine Antworten lesen',
  'Always, for every app': 'Immer, für jede App',
  'Your assistant takes a message from the app as yours, and can do more than the app itself.': 'Dein Assistent nimmt eine Nachricht der App als deine und kann mehr als die App selbst.',
  'Go on only if you started this yourself, just now, in this app. It keeps what you allow here until you remove it in {place}, and what it reads, the tiles others share with you too, goes to the company behind the app.':
    'Mach nur weiter, wenn du das gerade eben selbst in dieser App angestoßen hast. Sie behält, was du hier erlaubst, bis du es in {place} entfernst, und was sie liest, auch die Kacheln, die andere mit dir teilen, geht an die Firma hinter der App.',
  'Enter your password: letting an app in asks for it every time.': 'Gib dein Passwort ein: Wer eine App hereinlässt, wird jedes Mal danach gefragt.',
  'Don’t allow': 'Nicht erlauben',
  'Don’t allow tells the app that you said no. Not now tells it nothing and leads to your board.': '„Nicht erlauben“ sagt der App, dass du Nein gesagt hast. „Nicht jetzt“ sagt ihr nichts und führt zu deinem Board.',
  'No app is asking for access to your board here right now. Start again in the app.': 'Gerade bittet hier keine App um Zugriff auf dein Board. Fang in der App neu an.',
  'This app cannot get access': 'Diese App kann keinen Zugriff bekommen',
  'Back to the app': 'Zurück zur App',
  'The app’s request is not one this server can answer. Go back to the app and start again there.': 'Auf diese Anfrage der App kann dieser Server nicht antworten. Geh zurück zur App und fang dort neu an.',
  'This server answered with an address the page does not go to, so it stays here. Start again in the app.': 'Der Server hat mit einer Adresse geantwortet, zu der die Seite nicht geht, deshalb bleibt sie hier. Fang in der App neu an.',
  'Your board’s address for apps': 'Die Adresse deines Boards für Apps',
  'In your AI app, add this address as a remote MCP server. The app then opens a page of this board, where you sign in and choose what it may do.':
    'Füge diese Adresse in deiner KI-App als entfernten MCP-Server hinzu. Die App öffnet dann eine Seite dieses Boards, auf der du dich anmeldest und wählst, was sie darf.',
  'An app reaches your board as your assistant would, never further: it never shares a tile, approves a routine, sees a secret or changes a tile’s code. What it reads goes to the company behind it.':
    'Eine App erreicht dein Board so, wie dein Assistent es würde, nie weiter: Sie teilt nie eine Kachel, erlaubt keine Routine, sieht keinen Schlüssel und kein Passwort und ändert nie den Code einer Kachel. Was sie liest, geht an die Firma hinter ihr.',
  'Apps that have access': 'Apps, die Zugriff haben',
  'No app has access to your board.': 'Keine App hat Zugriff auf dein Board.',
  'Returns to {host}': 'Kehrt zurück zu {host}',
  'Remove access': 'Zugriff entfernen',
  'May: {rights}': 'Darf: {rights}',
  'Since {date}': 'Seit {date}',
  'Last used {when}': 'Zuletzt benutzt {when}',
  'Message your assistant': 'Deinem Assistenten schreiben',
  'Remove the access of {app}?': 'Den Zugriff von {app} entfernen?',
  '{app} can then do nothing more on your board, at once. To use it again, let it in again from the app.': '{app} kann dann sofort nichts mehr auf deinem Board tun. Um sie wieder zu nutzen, lass sie aus der App heraus wieder herein.',
  'Sent from {app}': 'Gesendet aus {app}',
  'An app you connected proposed this routine.': 'Eine App, die du verbunden hast, hat diese Routine vorgeschlagen.',
  'You are acting for a page account. An app gets access to your own account only: switch back to it first.': 'Du handelst gerade für ein Seitenkonto. Eine App bekommt nur Zugriff auf dein eigenes Konto: Wechsle zuerst dorthin zurück.',
  'Your board has as many apps with access as it may. Remove one in {place} first.': 'Dein Board hat so viele Apps mit Zugriff, wie es haben darf. Entferne zuerst eine in {place}.',
  'This server does not know this app: it did not register here, or its address names no app.': 'Dieser Server kennt diese App nicht: Sie hat sich hier nicht registriert, oder ihre Adresse nennt keine App.',
  'This server could not read what the app says about itself at its address. Try again in a while; if it goes on, the app has to fix it.':
    'Dieser Server konnte nicht lesen, was die App unter ihrer Adresse über sich sagt. Versuch es in einer Weile noch einmal; wenn es so bleibt, muss die App das beheben.',
  'This app wants to send you back to an address this server does not allow, so it gets no access. Nothing was sent to it.':
    'Diese App will dich zu einer Adresse zurückschicken, die dieser Server nicht erlaubt, deshalb bekommt sie keinen Zugriff. Ihr wurde nichts geschickt.',
  // Asking the people who have a tile: the window, the strip at the tile, the bell and "No more questions".
  'Ask the others…': 'Die anderen fragen…',
  'Ask the others': 'Die anderen fragen',
  'About “{title}”.': 'Zu „{title}“.',
  'About “{title}”. The tile filled this in. Nobody is asked before you press the button below.':
    'Zu „{title}“. Die Kachel hat das ausgefüllt. Niemand wird gefragt, bevor du unten auf den Knopf drückst.',
  'About “{title}”. Your assistant prepared this. Nobody is asked before you press the button below.':
    'Zu „{title}“. Dein Assistent hat das vorbereitet. Niemand wird gefragt, bevor du unten auf den Knopf drückst.',
  'About “{title}”. Your routine “{routine}” prepared this. Nobody is asked before you press the button below.':
    'Zu „{title}“. Deine Routine „{routine}“ hat das vorbereitet. Niemand wird gefragt, bevor du unten auf den Knopf drückst.',
  'Do not ask this': 'Nicht fragen',
  'Your question': 'Deine Frage',
  'Who can drive on Saturday?': 'Wer kann am Samstag fahren?',
  'The answers': 'Die Antworten',
  'The yes': 'Das Ja',
  'Answer {n}': 'Antwort {n}',
  Yes: 'Ja',
  No: 'Nein',
  'The first one is the yes.': 'Die erste ist das Ja.',
  'Another answer': 'Noch eine Antwort',
  'Remove the answer “{answer}”': 'Die Antwort „{answer}“ entfernen',
  'Whom you ask': 'Wen du fragst',
  'Everyone#ask': 'Alle',
  'Nobody#ask': 'Niemand',
  'There is nobody here you can ask: the tile is shared with nobody by name.': 'Hier kannst du niemanden fragen: Die Kachel ist mit niemandem namentlich geteilt.',
  'One question goes to at most {max} people.': 'Eine Frage geht an höchstens {max} Leute.',
  'Cannot be asked': 'Kann nicht gefragt werden',
  'Was asked often enough by you today': 'Hast du heute schon oft genug gefragt',
  'The tile’s owner': 'Wem die Kachel gehört',
  'Settled when': 'Entschieden, wenn',
  'One says yes': 'Jemand Ja sagt',
  '{n} say yes': '{n} Ja sagen',
  'One says “{answer}”': 'Jemand „{answer}“ sagt',
  '{n} say “{answer}”': '{n} „{answer}“ sagen',
  'Everyone has answered': 'Alle geantwortet haben',
  'Until when (optional)': 'Bis wann (freiwillig)',
  'Without a time it ends after {n} days.': 'Ohne Zeit endet sie nach {n} Tagen.',
  'Whoever does not answer is reminded once.': 'Wer nicht antwortet, wird einmal erinnert.',
  'What the others see': 'Was die anderen sehen',
  'You see who answered what.': 'Du siehst, wer was geantwortet hat.',
  'You and the tile’s owner see who answered what.': 'Du und wem die Kachel gehört seht, wer was geantwortet hat.',
  'The others see numbers, and the names of those who show theirs in this tile.': 'Die anderen sehen Zahlen, und die Namen derer, die ihren in dieser Kachel zeigen.',
  'The others see only numbers, never who was asked.': 'Die anderen sehen nur Zahlen, nie wer gefragt wurde.',
  'The first yes is entered: {what}.': 'Das erste Ja wird eingetragen: {what}.',
  'The first “{answer}” is entered: {what}.': 'Das erste „{answer}“ wird eingetragen: {what}.',
  'their name': 'der Name',
  'the day of the yes': 'der Tag des Ja',
  'yes#value': 'ja',
  'no#value': 'nein',
  'empty#value': 'leer',
  'Only if they show their name in this tile.': 'Nur, wenn ihr Name in dieser Kachel zu sehen sein darf.',
  'Questions so far ({n})': 'Bisherige Fragen ({n})',
  Ask: 'Fragen',
  'Ask {n} person|Ask {n} people': '{n} Person fragen|{n} Leute fragen',
  'Write your question first.': 'Schreib zuerst deine Frage.',
  'A question has at most {max} characters.': 'Eine Frage hat höchstens {max} Zeichen.',
  'Every answer needs a word, at most {max} characters long.': 'Jede Antwort braucht ein Wort, höchstens {max} Zeichen lang.',
  'Choose whom you want to ask.': 'Wähle, wen du fragen willst.',
  'That time is over already.': 'Diese Zeit ist schon vorbei.',
  // A question an assistant or a routine prepared: its card in the chat, its line at the tile, the bell.
  'A question ready to send: {text}': 'Eine Frage, bereit zum Senden: {text}',
  'Nobody has been asked yet.': 'Es wurde noch niemand gefragt.',
  'Goes to': 'Geht an',
  'Tile#ask': 'Kachel',
  'Ends {until}.': 'Endet {until}.',
  'Change#ask': 'Ändern',
  'Its time is over. Press Change to give it another.': 'Ihre Zeit ist vorbei. Mit „Ändern“ gibst du ihr eine andere.',
  'None of them can be asked now.': 'Von ihnen kann gerade niemand gefragt werden.',
  'You asked {names}: {text}': 'Du hast {names} gefragt: {text}',
  '“{routine}” prepared a question: {text}': '„{routine}“ hat eine Frage vorbereitet: {text}',
  'It goes to {names}.': 'Sie geht an {names}.',
  'You can ask again from {time} on.': 'Noch einmal fragen kannst du ab {time}.',
  'This tile has a question for the others': 'Diese Kachel hat eine Frage an die anderen',
  'A question for you': 'Eine Frage an dich',
  '{name} asks': '{name} fragt',
  '{name} asks: {text}': '{name} fragt: {text}',
  '{n} more after this|{n} more after this': 'danach noch {n}|danach noch {n}',
  'Your answer': 'Deine Antwort',
  '{name} sees your answer.': '{name} sieht deine Antwort.',
  '{name} and {owner} see your answer.': '{name} und {owner} sehen deine Antwort.',
  'If yours is the first yes, your name is entered in the tile.': 'Ist deins das erste Ja, wird dein Name in die Kachel eingetragen.',
  '{n} of {asked} answered.': '{n} von {asked} haben geantwortet.',
  '{n} of {need} so far.': 'Bisher {n} von {need}.',
  '{n} of {asked} answered: {text}': '{n} von {asked} haben geantwortet: {text}',
  'You said “{answer}”: {text}': 'Du hast „{answer}“ gesagt: {text}',
  '{n} open question|{n} open questions': '{n} offene Frage|{n} offene Fragen',
  'Questions about “{title}”': 'Fragen zu „{title}“',
  'There is no question here any more.': 'Hier gibt es keine Frage mehr.',
  'You asked': 'Du hast gefragt',
  'has not answered': 'hat nicht geantwortet',
  'Settled when: {need}. Ends {until}.': 'Entschieden, wenn: {need}. Endet {until}.',
  'Closed: {tally}.': 'Geschlossen: {tally}.',
  'Asked again.': 'Noch einmal gefragt.',
  'Ask again': 'Noch einmal fragen',
  'Close this question': 'Frage schließen',
  'Delete it with its answers': 'Mit den Antworten löschen',
  'You can change it until the question is settled.': 'Du kannst sie ändern, bis die Frage entschieden ist.',
  'See the answers': 'Antworten ansehen',
  '{name} said yes': '{name} hat Ja gesagt',
  '{name} said “{answer}”': '{name} hat „{answer}“ gesagt',
  '{n} said yes|{n} said yes': '{n} hat Ja gesagt|{n} haben Ja gesagt',
  '{n} said no|{n} said no': '{n} hat Nein gesagt|{n} haben Nein gesagt',
  '{n} said “{answer}”|{n} said “{answer}”': '{n} hat „{answer}“ gesagt|{n} haben „{answer}“ gesagt',
  '{n} has not answered|{n} have not answered': '{n} hat nicht geantwortet|{n} haben nicht geantwortet',
  '{n} cannot be asked|{n} cannot be asked': '{n} kann nicht gefragt werden|{n} können nicht gefragt werden',
  'Nobody yet: {tally}.': 'Noch niemand: {tally}.',
  '{n} of {need} so far: {tally}.': '{n} von {need} bisher: {tally}.',
  'Enough: {tally}.': 'Genug: {tally}.',
  'Everyone has answered: {tally}.': 'Alle haben geantwortet: {tally}.',
  'Time is up: {tally}.': 'Die Zeit ist um: {tally}.',
  '“{text}”': '„{text}“',
  'Entered in the tile.': 'In die Kachel eingetragen.',
  'Not entered: the place in the tile was changed meanwhile.': 'Nicht eingetragen: Die Stelle in der Kachel wurde inzwischen geändert.',
  'Not entered: the place in the tile is gone.': 'Nicht eingetragen: Die Stelle in der Kachel gibt es nicht mehr.',
  'Not entered: you may no longer change the tile.': 'Nicht eingetragen: Du darfst die Kachel nicht mehr ändern.',
  'Not entered: the tile does not have the name.': 'Nicht eingetragen: Die Kachel hat den Namen nicht.',
  'Not entered: it could not be saved.': 'Nicht eingetragen: Es konnte nicht gespeichert werden.',
  'No more questions…': 'Keine Fragen mehr…',
  'No more questions?': 'Keine Fragen mehr?',
  'Questions from there no longer reach you, and what waits from there goes. Whoever asks sees only that you cannot be asked. You can allow it again in {place}.':
    'Fragen von dort erreichen dich nicht mehr, und was von dort wartet, geht weg. Wer fragt, sieht nur, dass du nicht gefragt werden kannst. Wieder erlauben kannst du es in {place}.',
  'None from the tile “{title}”': 'Keine aus der Kachel „{title}“',
  'None from {name}': 'Keine von {name}',
  'No more questions': 'Keine Fragen mehr',
  'People who share a tile with you can ask you something about it. Where you said “No more questions”, it stands here.':
    'Leute, mit denen du eine Kachel teilst, können dich etwas dazu fragen. Wo du „Keine Fragen mehr“ gesagt hast, steht es hier.',
  'You have stopped no questions.': 'Du hast keine Fragen abgestellt.',
  'The tile “{title}”': 'Die Kachel „{title}“',
  'A tile no longer shared with you': 'Eine Kachel, die nicht mehr mit dir geteilt ist',
  'Allow again': 'Wieder erlauben',
  'Allow questions again: {name}': 'Fragen wieder erlauben: {name}',
  'Only the tile’s owner and people who may change it can ask the others.': 'Die anderen fragen können nur, wem die Kachel gehört und wer sie ändern darf.',
  'A question has {min} to {max} answers, each different from the others.': 'Eine Frage hat {min} bis {max} Antworten, jede anders als die übrigen.',
  'A question and its answers may not hold a web or mail address, a @name or a /command.': 'Eine Frage und ihre Antworten dürfen keine Web- oder Mailadresse, keinen @Namen und keinen /Befehl enthalten.',
  'Choose a time that lies ahead, within the next {n} days.': 'Wähle eine Zeit, die noch kommt, innerhalb der nächsten {n} Tage.',
  'So many yes cannot come from the people you ask.': 'So oft können die Leute, die du fragst, nicht Ja sagen.',
  'One of them cannot be asked any more. Close this window and open it again to see whom you can ask.':
    'Jemand davon kann nicht mehr gefragt werden. Schließ dieses Fenster und öffne es neu, um zu sehen, wen du fragen kannst.',
  'You asked one of them {n} times today. Ask again tomorrow, or leave that person out.': 'Eine Person davon hast du heute schon {n}-mal gefragt. Frag morgen wieder, oder lass sie weg.',
  'This tile has {n} open questions already. Close one first.': 'Diese Kachel hat schon {n} offene Fragen. Schließ zuerst eine.',
  'You sent {n} questions today. Ask again tomorrow.': 'Du hast heute {n} Fragen gestellt. Frag morgen wieder.',
  'What the first yes should enter is no change this tile can take.': 'Was das erste Ja eintragen soll, ist keine Änderung, die diese Kachel aufnehmen kann.',
  'The place in the tile where the first yes would be entered is gone, or filled already.': 'Die Stelle in der Kachel, an der das erste Ja eingetragen würde, gibt es nicht mehr, oder sie ist schon ausgefüllt.',
  'This question is settled already.': 'Diese Frage ist schon entschieden.',
  'Nobody is left whom you can ask again now.': 'Es ist niemand mehr da, den du jetzt noch einmal fragen kannst.',
  'A question was not opened. The board opens one only right after the person looking pressed, tapped or typed in this tile. Ask in answer to what they do, in a click or submit handler.':
    'Eine Frage wurde nicht geöffnet. Das Board öffnet eine nur direkt nachdem die Person, die hinschaut, in dieser Kachel geklickt, getippt oder geschrieben hat. Frag als Antwort auf das, was sie tut, in einem click- oder submit-Handler.',

  // --- What must fit (Fits.tsx): Regeln, die der Server selbst prüft --------------------------------
  'Rules you told your assistant, such as “every match has four cars”. {app} checks them by itself, without AI, and says in Today when something does not fit.':
    'Regeln, die du deinem Assistenten gesagt hast, etwa „Jedes Spiel hat vier Autos“. {app} prüft sie selbst, ohne KI, und sagt in „Heute“, wenn etwas nicht passt.',
  '“{name}”': '„{name}“',
  '“{tile}” of {owner}': '„{tile}“ von {owner}',
  'only where “{field}” is {value}': 'nur wo „{field}“ {value} ist',
  '“{list}” in {tile}': '„{list}“ in {tile}',
  'today only': 'nur heute',
  'from today to {n} day ahead|from today to {n} days ahead': 'heute und den {n} Tag danach|heute und die {n} Tage danach',
  'from “{day}” to “{until}”': 'von „{day}“ bis „{until}“',
  'from “{day}” until before “{before}”': 'von „{day}“ bis vor „{before}“',
  'by “{day}”': 'nach „{day}“',
  'each day': 'jeden Tag',
  'each day from {first} to {last}': 'jeden Tag von {first} bis {last}',
  'each {days}': 'jeden {days}',
  'days with an entry in “{list}” in {tile}': 'Tage mit einem Eintrag in „{list}“ in {tile}',
  'an entry on each of these days, and {what}': 'einen Eintrag an jedem dieser Tage, und {what}',
  'something in {fields}': 'etwas in {fields}',
  'at least {n} in “{field}”': 'mindestens {n} in „{field}“',
  '“{date}” not after “{other}”': '„{date}“ nicht nach „{other}“',
  'nothing in “{list}” in {tile}': 'nichts in „{list}“ in {tile}',
  'something in “{list}” in {tile}': 'etwas in „{list}“ in {tile}',
  'where “{theirs}” there is the same as “{mine}” here': 'wo „{theirs}“ dort dasselbe ist wie „{mine}“ hier',
  'at the same time, {days}': 'zur selben Zeit, {days}',
  'The tile “{tile}” is not on your board any more, or no longer shared with you.': 'Die Kachel „{tile}“ ist nicht mehr auf deinem Board oder nicht mehr mit dir geteilt.',
  'The tile “{tile}” keeps its data in another form now than when you said yes to the rule.': 'Die Kachel „{tile}“ hält ihre Daten jetzt in einer anderen Form als zu der Zeit, als du der Regel zugestimmt hast.',
  'The tile “{tile}” has no list “{name}” any more.': 'Die Kachel „{tile}“ hat keine Liste „{name}“ mehr.',
  'A list the rule reads is not in the tile “{tile}” any more.': 'Eine Liste, die die Regel liest, ist nicht mehr in der Kachel „{tile}“.',
  'No entry in the tile “{tile}” has “{name}” any more.': 'Kein Eintrag in der Kachel „{tile}“ hat noch „{name}“.',
  'A field the rule reads is in no entry of the tile “{tile}” any more.': 'Ein Feld, das die Regel liest, ist in keinem Eintrag der Kachel „{tile}“ mehr.',
  '“{name}” in the tile “{tile}” holds no date that can be read.': 'In der Kachel „{tile}“ steht in „{name}“ kein Datum, das sich lesen lässt.',
  'The tile “{tile}” holds no date that can be read any more.': 'In der Kachel „{tile}“ steht kein Datum mehr, das sich lesen lässt.',
  'A list in the tile “{tile}” is too long to be checked: more than {n} entries.': 'Eine Liste in der Kachel „{tile}“ ist zu lang zum Prüfen: mehr als {n} Einträge.',
  'There is no entry to look at yet.': 'Es gibt noch keinen Eintrag zum Prüfen.',
  'There is no entry to look at in this time.': 'In dieser Zeit gibt es keinen Eintrag zum Prüfen.',
  '{n} entry, and it fits.|{n} entries, and all fit.': '{n} Eintrag, und er passt.|{n} Einträge, und alle passen.',
  '{n} of {all} does not fit|{n} of {all} do not fit': '{n} von {all} passt nicht|{n} von {all} passen nicht',
  '{n} day has no entry|{n} days have no entry': '{n} Tag hat keinen Eintrag|{n} Tage haben keinen Eintrag',
  '{n} of {all} entries does not fit|{n} of {all} entries do not fit': '{n} von {all} Einträgen passt nicht|{n} von {all} Einträgen passen nicht',
  'None of these days is in this time.': 'Keiner dieser Tage liegt in dieser Zeit.',
  '{n} day with an entry, and it fits.|{n} days, each with an entry, and all fit.': '{n} Tag mit einem Eintrag, und er passt.|{n} Tage, jeder mit einem Eintrag, und alle passen.',
  '{n} day is left out.|{n} days are left out.': '{n} Tag ist ausgenommen.|{n} Tage sind ausgenommen.',
  '{text}: {which}': '{text}: {which}',
  '{n} entry could not be read and is left out.|{n} entries could not be read and are left out.': '{n} Eintrag ließ sich nicht lesen und fehlt hier.|{n} Einträge ließen sich nicht lesen und fehlen hier.',
  '“{theirs}” and “{mine}” never hold the same. If one holds names and the other something else, this rule notices nothing.': 'In „{theirs}“ und „{mine}“ steht nirgends dasselbe. Wenn in einem Namen stehen und im anderen etwas anderes, bemerkt diese Regel nichts.',
  'Looks at': 'Sieht an',
  'Leaves out': 'Nimmt aus',
  'Asks for': 'Verlangt',
  'Now#rule': 'Jetzt',
  '{app} watches this: {rule}. You find it in {place}.': '{app} achtet darauf: {rule}. Du findest es unter {place}.',
  'You switched this off: {rule}. You find it in {place}.': 'Du hast das ausgeschaltet: {rule}. Du findest es unter {place}.',
  'Rule “{rule}”: waiting for you': 'Regel „{rule}“: wartet auf dich',
  '{app} can check this by itself, without AI, in place of your rule “{rule}”.': '{app} kann das selbst prüfen, ohne KI, anstelle deiner Regel „{rule}“.',
  '{app} can check this by itself, without AI, and say in Today when something does not fit.': '{app} kann das selbst prüfen, ohne KI, und in „Heute“ sagen, wenn etwas nicht passt.',
  'Watch this': 'Darauf achten',
  'No#rule': 'Nein',
  'My rule “{rule}” ({id}) can no longer be checked. Look at the tile as it is now and propose the rule again so that it can. bin/board rule list shows what is missing.':
    'Meine Regel „{rule}“ ({id}) lässt sich nicht mehr prüfen. Sieh dir die Kachel an, wie sie jetzt ist, und schlag die Regel neu vor, so dass es wieder geht. bin/board rule list zeigt, was fehlt.',
  "You don't have a workspace yet. The assistant, whom you tell a rule, works there with your AI.": 'Du hast noch keinen Arbeitsbereich. Der Assistent, dem du eine Regel sagst, arbeitet dort mit deiner KI.',
  'No rules yet': 'Noch keine Regeln',
  'Tell your assistant in the chat what must fit, for example: every match has four cars. Its answer shows what the rule reads and what it finds today, and “Watch this” there switches it on.':
    'Sag deinem Assistenten im Chat, was passen muss, zum Beispiel: Jedes Spiel hat vier Autos. Seine Antwort zeigt, was die Regel liest und was sie heute findet, und „Darauf achten“ schaltet sie dort ein.',
  'Your rules': 'Deine Regeln',
  'Switched off: it is not checked.': 'Ausgeschaltet: Sie wird nicht geprüft.',
  'It has not been checked yet.': 'Sie wurde noch nicht geprüft.',
  'On: it is checked whenever something changes': 'An: Sie wird geprüft, sobald sich etwas ändert',
  'Off: it is not checked': 'Aus: Sie wird nicht geprüft',
  'Watch “{rule}”': 'Auf „{rule}“ achten',
  '{app} can no longer check “{rule}”': '{app} kann „{rule}“ nicht mehr prüfen',
  // What an assistant knows: the window of its notes, and the person's words on how it should be.
  'What “{title}” knows': 'Was „{title}“ weiß',
  'What your assistant knows': 'Was dein Assistent weiß',
  'How this assistant should be, and what it keeps about you. You can correct all of it here.':
    'Wie dieser Assistent sein soll und was er sich über dich merkt. Du kannst hier alles berichtigen.',
  'How it should be': 'Wie er sein soll',
  'In your own words, for example: be stricter with me. It minds this in how it talks and what it looks at. It may not do more because of it.':
    'In deinen eigenen Worten, zum Beispiel: Sei strenger mit mir. Er richtet sich danach, wie er redet und worauf er achtet. Mehr darf er dadurch nicht.',
  Saved: 'Gespeichert',
  'What it noted': 'Was er sich notiert hat',
  'Nothing yet. It writes down what you tell it and what will matter later.': 'Noch nichts. Er schreibt auf, was du ihm erzählst und was später wichtig ist.',
  'Find a page': 'Seite finden',
  'No page has these words.': 'Keine Seite enthält diese Wörter.',
  'Show all {n}': 'Alle {n} zeigen',
  'Older notes': 'Ältere Notizen',
  'Older note': 'Ältere Notiz',
  'Your assistant can sort these into pages that are linked with each other. The old files stay until you delete them.':
    'Dein Assistent kann sie in Seiten ordnen, die miteinander verbunden sind. Die alten Dateien bleiben, bis du sie löschst.',
  'Sort into pages': 'In Seiten ordnen',
  'Please sort your older notes into pages: one page for each person, place, plan, habit or topic, linked where they have to do with each other. Leave the old files as they are. I will look at the pages first and then delete the files myself.':
    'Bitte ordne deine älteren Notizen in Seiten: eine Seite für jede Person, jeden Ort, jeden Plan, jede Gewohnheit und jedes Thema, verbunden, wo sie miteinander zu tun haben. Lass die alten Dateien, wie sie sind. Ich sehe mir zuerst die Seiten an und lösche die Dateien dann selbst.',
  'Cannot be shown': 'Lässt sich nicht zeigen',
  'It is a link to somewhere else.': 'Es ist eine Verknüpfung zu einem anderen Ort.',
  'It lies too deep in folders.': 'Es liegt zu tief in Ordnern.',
  'It is no text file.': 'Es ist keine Textdatei.',
  'It is too large.': 'Es ist zu groß.',
  'There are too many notes to show it as well.': 'Es sind zu viele Notizen, um auch das noch zu zeigen.',
  'It holds no text.': 'Es enthält keinen Text.',
  'Your workspace cannot open it.': 'Dein Arbeitsbereich kann es nicht öffnen.',
  '{n} more is not named here.|{n} more are not named here.': '{n} weitere Datei steht hier nicht.|{n} weitere Dateien stehen hier nicht.',
  'Delete all': 'Alles löschen',
  'Delete everything it noted? This cannot be undone.': 'Alles löschen, was er sich notiert hat? Das lässt sich nicht rückgängig machen.',
  'The assistants of your tiles': 'Die Assistenten deiner Kacheln',
  'Nothing noted yet': 'Noch nichts notiert',
  '{n} page|{n} pages': '{n} Seite|{n} Seiten',
  '{n} note|{n} notes': '{n} Notiz|{n} Notizen',
  'Person#note': 'Person',
  'Place#note': 'Ort',
  'Plan#note': 'Plan',
  'Habit#note': 'Gewohnheit',
  'Topic#note': 'Thema',
  'Tile#note': 'Kachel',
  '{n} note comes from it|{n} notes come from it': '{n} Notiz kommt von dort|{n} Notizen kommen von dort',
  'It no longer finds this in its notes.': 'In seinen Notizen findet er das nicht mehr.',
  'It stays. You are not asked about it again.': 'Es bleibt. Du wirst nicht noch einmal danach gefragt.',
  'Your assistant is at it. You can see in the chat what it does.': 'Dein Assistent ist dabei. Im Chat siehst du, was er macht.',
  'To check': 'Zu prüfen',
  'Nothing to check.': 'Nichts zu prüfen.',
  '{n} more comes once these are done.|{n} more come once these are done.': '{n} weitere kommt, wenn diese erledigt sind.|{n} weitere kommen, wenn diese erledigt sind.',
  'Two notes disagree. Which one is right?': 'Zwei Notizen widersprechen sich. Welche stimmt?',
  'Press the one that is right. The other one is deleted.': 'Drück auf die, die stimmt. Die andere wird gelöscht.',
  'Both are right': 'Beide stimmen',
  'This seems to be over. Delete it?': 'Das scheint vorbei zu sein. Löschen?',
  'This page seems to be over. Delete it?': 'Diese Seite scheint vorbei zu sein. Löschen?',
  'Two pages seem to be about the same thing.': 'Zwei Seiten scheinen von derselben Sache zu handeln.',
  'Put them together': 'Zusammenlegen',
  'They are different': 'Sie sind verschieden',
  'Somebody else wrote this. Is it right?': 'Das hat jemand anderes geschrieben. Stimmt es?',
  'That is right': 'Stimmt',
  'Show this page': 'Diese Seite zeigen',
  'Your assistant: “{says}”': 'Dein Assistent: „{says}“',
  'Please put your pages “{one}” and “{two}” together: move the notes of one to the other with their links, correct the pages that lead to it, and then delete the empty page.':
    'Bitte leg deine Seiten „{one}“ und „{two}“ zusammen: Übernimm die Notizen der einen mit ihren Verbindungen auf die andere, berichtige die Seiten, die auf sie führen, und lösch dann die leere Seite.',
  'Tidy notes': 'Notizen aufräumen',
  'Look through what you noted and suggest what I could tidy.': 'Sieh durch, was du dir notiert hast, und schlag vor, was ich aufräumen kann.',
  'Tidy notes once a month?': 'Einmal im Monat Notizen aufräumen?',
  'Your assistant has many pages by now. Once a month it can look for notes that disagree, that are over or that stand there twice. It changes nothing: what it finds waits for you under “To check”.':
    'Dein Assistent hat inzwischen viele Seiten. Einmal im Monat kann er nach Notizen suchen, die sich widersprechen, vorbei sind oder doppelt dastehen. Er ändert nichts: Was er findet, wartet unter „Zu prüfen“ auf dich.',
  'Yes, once a month': 'Ja, einmal im Monat',
  'No, thanks': 'Nein, danke',
  'You are not asked again. You can still add such a routine in {place}.': 'Du wirst nicht noch einmal gefragt. So eine Routine kannst du unter {place} weiterhin anlegen.',
  'It looks through your notes every month from now on. You can change that in {place}.': 'Er sieht deine Notizen ab jetzt jeden Monat durch. Das kannst du unter {place} ändern.',
  'Look now': 'Jetzt durchsehen',
  'It is looking through your notes. What it finds stands under “To check” when it is done.': 'Er sieht deine Notizen durch. Was er findet, steht unter „Zu prüfen“, wenn er fertig ist.',
  'That is what its notes say now.': 'So steht es jetzt in seinen Notizen.',
  'This conversation may still remember it.': 'In dieser Unterhaltung erinnert er sich vielleicht noch daran.',
  'This conversation may still remember what was there.': 'In dieser Unterhaltung erinnert er sich vielleicht noch an das, was dort stand.',
  'All notes': 'Alle Notizen',
  'Leads here': 'Führt hierher',
  'Edit as text': 'Als Text bearbeiten',
  'Delete this page': 'Diese Seite löschen',
  'Delete this file': 'Diese Datei löschen',
  'Change this note': 'Diese Notiz ändern',
  'Change: {title}': 'Ändern: {title}',
  'What it says now:': 'So steht es jetzt da:',
  'This is what you wrote:': 'Das hast du geschrieben:',
  'The tile says something else now:': 'Die Kachel sagt jetzt etwas anderes:',
  'The tile says something else now.': 'Die Kachel sagt jetzt etwas anderes.',
  'This is no longer in the tile.': 'In der Kachel steht das nicht mehr.',
  'The note is right': 'Die Notiz stimmt',
  'The note stays as it is.': 'Die Notiz bleibt, wie sie ist.',
  'Your note {note} on the page “{page}” comes from the tile “{tile}”, which says something else now. Please correct the note by what the tile says, and look at what depends on it.':
    'Deine Notiz {note} auf der Seite „{page}“ kommt aus der Kachel „{tile}“, und dort steht jetzt etwas anderes. Bitte berichtige die Notiz nach dem, was die Kachel sagt, und sieh nach, was davon abhängt.',
  'Nothing stands here yet.': 'Hier steht noch nichts.',
  'Depends on {title}': 'Hängt ab von: {title}',
  'There is no such page': 'Diese Seite gibt es nicht',
  'Show this answer in the chat': 'Diese Antwort im Chat zeigen',
  'Noted by the routine “{title}”': 'Notiert von der Routine „{title}“',
  'Somebody else wrote this': 'Das hat jemand anderes geschrieben',
  'You said so in “{chat}”': 'Von dir in „{chat}“',
  'You said so': 'Von dir',
  'You corrected it': 'Von dir berichtigt',
  'From a mail': 'Aus einer Mail',
  'From your calendar': 'Aus deinem Kalender',
  'From a web page': 'Von einer Webseite',
  'From the table “{name}”': 'Aus der Tabelle „{name}“',
  'From the file “{name}”': 'Aus der Datei „{name}“',
  'From the tile “{title}”': 'Aus der Kachel „{title}“',
  'From the tile “{title}” of {owner}': 'Aus der Kachel „{title}“ von {owner}',
  'Instructions from your builder': 'Anweisungen von deinem Builder',
  'None. Your builder writes them when a tile needs them.': 'Keine. Dein Builder schreibt sie, wenn eine Kachel sie braucht.',
  'Your assistant is working. Try again when it has answered.': 'Dein Assistent arbeitet gerade. Versuch es noch einmal, wenn er geantwortet hat.',
  'This was changed in the meantime. You see it as it is now.': 'Das wurde inzwischen geändert. Du siehst es so, wie es jetzt ist.',
  'This is no longer in the notes.': 'Das steht nicht mehr in den Notizen.',
  'This cannot be written into the notes.': 'Das lässt sich nicht in die Notizen schreiben.',
  'This is more than the notes can hold. Make it shorter, or delete something first.': 'Das ist mehr, als in die Notizen passt. Kürze es, oder lösche zuerst etwas.',
  'Some of it could not be deleted: your workspace cannot open it. Your assistant can delete it when you ask it to.': 'Einiges ließ sich nicht löschen: Dein Arbeitsbereich kann es nicht öffnen. Dein Assistent kann es löschen, wenn du ihn darum bittest.',
  'The notes can be shown once your workspace runs the current version; a workspace on your own computer takes it once you update it there.':
    'Die Notizen lassen sich zeigen, sobald dein Arbeitsbereich die aktuelle Version hat; ein Arbeitsbereich auf deinem eigenen Computer bekommt sie, sobald du ihn dort aktualisierst.',
  'Your workspace cannot read the notes now. Try again in a moment.': 'Dein Arbeitsbereich kann die Notizen gerade nicht lesen. Versuch es gleich noch einmal.',
  'As many assistants as can have words of their own have them. Empty those of one you no longer need.':
    'Mehr Assistenten können keine eigenen Worte von dir haben. Leere sie bei einem, den du nicht mehr brauchst.',
  'This board has no assistant.': 'Dieses Board hat keinen Assistenten.',
  // The same as a picture: the tile “Memory”, at rest and opened, and its card in the gallery.
  Memory: 'Gedächtnis',
  'What your assistant knows, as pages that are linked with each other. You see it, and you can correct it. Only you.':
    'Was dein Assistent weiß, als Seiten, die miteinander verbunden sind. Du siehst es und kannst es berichtigen. Nur du.',
  'What your assistant knows needs a hub in server mode.': 'Was dein Assistent weiß, braucht einen Hub im Servermodus.',
  'This tile shows what your assistant knows. There is one when your board has a workspace.': 'Diese Kachel zeigt, was dein Assistent weiß. Einen Assistenten gibt es, wenn dein Board einen Arbeitsbereich hat.',
  'It fills as you talk with your assistant.': 'Es füllt sich, wenn du mit deinem Assistenten sprichst.',
  'Your assistant has older notes. Open the tile to see them.': 'Dein Assistent hat ältere Notizen. Öffne die Kachel, um sie zu sehen.',
  'Your assistant has notes from before there were pages. It can sort them into pages that are linked with each other; then you see them here.':
    'Dein Assistent hat Notizen aus der Zeit, als es noch keine Seiten gab. Er kann sie in Seiten ordnen, die miteinander verbunden sind; dann siehst du sie hier.',
  'Older notes of “{title}”': 'Ältere Notizen von „{title}“',
  'Your workspace is starting.': 'Dein Arbeitsbereich startet.',
  '{n} new': '{n} neu',
  '{n} new this week': '{n} neu in dieser Woche',
  '{n} to check': '{n} zu prüfen',
  'Everything#notes': 'Alles',
  'Whose notes': 'Wessen Notizen',
  'Find a person, a place or a plan': 'Person, Ort oder Plan finden',
  'Everything at once': 'Alles auf einmal',
  'One page at a time': 'Eine Seite nach der anderen',
  '“{title}” and what it is linked with': '„{title}“ und was damit verbunden ist',
  '+ {n} more': '+ {n} weitere',
  'Linked with': 'Verbunden mit',
  'Nothing yet.': 'Noch nichts.',
  '“{title}” depends on this': '„{title}“ hängt davon ab',
  'Depends on “{title}”': 'Hängt von „{title}“ ab',
  'Each depends on the other': 'Beide hängen voneinander ab',
  '{n} more page is not in the picture. Find it by its name.|{n} more pages are not in the picture. Find them by their names.':
    '{n} weitere Seite steht nicht im Bild. Finde sie über ihren Namen.|{n} weitere Seiten stehen nicht im Bild. Finde sie über ihre Namen.',
  'It is for you alone.': 'Sie ist nur für dich.',
  'The workspace did not answer. Look at the board: the tile may be there in a moment.': 'Der Arbeitsbereich hat nicht geantwortet. Sieh auf dem Board nach: Die Kachel ist vielleicht gleich da.',
  'The tile could not be added.': 'Die Kachel konnte nicht hinzugefügt werden.',
  'On your board.': 'Auf deinem Board.',
  Mia: 'Mia',
  'School#example': 'Schule',
  'Choir#example': 'Chor',
  'Hike#example': 'Wanderung',
  'Reading#example': 'Lesen',
  // Notes shown to others, and those others show (ShowNotes.tsx, OthersNotes.tsx).
  'Only you see this page.': 'Nur du siehst diese Seite.',
  '{names} see notes on this page.': '{names} sehen Notizen auf dieser Seite.',
  '{name} sees {n} of {all} notes on this page.': '{name} sieht {n} von {all} Notizen auf dieser Seite.',
  'Show this page…': 'Diese Seite zeigen …',
  'You and {names}': 'Du und {names}',
  'Only you': 'Nur du',
  'Stop showing: {title}': 'Nicht mehr zeigen: {title}',
  'Show {name}: {title}': '{name} zeigen: {title}',
  'Stop showing': 'Nicht mehr zeigen',
  'Show {name}': '{name} zeigen',
  'Show: {title}': 'Zeigen: {title}',
  'Show…': 'Zeigen …',
  '{names} still sees what stood here before': '{names} sieht noch, was vorher hier stand',
  '{names} still see what stood here before': '{names} sehen noch, was vorher hier stand',
  '{names} still sees this as it was before, with other links or another day.': '{names} sieht das noch, wie es vorher war, mit anderen Verbindungen oder einem anderen Tag.',
  '{names} still see this as it was before, with other links or another day.': '{names} sehen das noch, wie es vorher war, mit anderen Verbindungen oder einem anderen Tag.',
  'This is another one now. {names} still sees:': 'Hier steht jetzt etwas anderes. {names} sieht noch:',
  'This is another one now. {names} still see:': 'Hier steht jetzt etwas anderes. {names} sehen noch:',
  'Show {names} how it is now': '{names} zeigen, wie es jetzt ist',
  'Show {names} the new words': '{names} die neuen Worte zeigen',
  '{names} sees this note, and gets your new words as soon as you save.': '{names} sieht diese Notiz und bekommt deine neuen Worte, sobald du speicherst.',
  '{names} see this note, and get your new words as soon as you save.': '{names} sehen diese Notiz und bekommen deine neuen Worte, sobald du speicherst.',
  '{names} sees notes on this page, and gets what you change in them as soon as you save. What you add stays yours.':
    '{names} sieht Notizen auf dieser Seite und bekommt, was du an ihnen änderst, sobald du speicherst. Was du hinzufügst, bleibt deins.',
  '{names} see notes on this page, and get what you change in them as soon as you save. What you add stays yours.':
    '{names} sehen Notizen auf dieser Seite und bekommen, was du an ihnen änderst, sobald du speicherst. Was du hinzufügst, bleibt deins.',
  'Show “{title}”': '„{title}“ zeigen',
  'To people one by one, and only to look. You choose the notes next.': 'Einzelnen Personen, und nur zum Ansehen. Die Notizen wählst du danach.',
  'Who sees notes on this page': 'Wer Notizen auf dieser Seite sieht',
  '{n} of {all} notes': '{n} von {all} Notizen',
  'Choose what {name} sees': 'Wählen, was {name} sieht',
  Next: 'Weiter',
  'What {name} sees': 'Was {name} sieht',
  'Somebody else': 'Jemand anderes',
  'This is how it looks to {name}': 'So sieht es für {name} aus',
  'The title and the first words of the page go along. Everything else on it stays yours, and so does what your assistant adds.':
    'Der Titel und die ersten Worte der Seite gehen mit. Alles andere auf ihr bleibt deins, auch was dein Assistent hinzufügt.',
  'What you correct yourself is new for {name} at once. When your assistant changes something, you are asked first.':
    'Was du selbst berichtigst, ist für {name} sofort neu. Ändert dein Assistent etwas, wirst du zuerst gefragt.',
  '{name} is asked once and can say no. The server keeps these words while you show them, so that they can be read while your workspace sleeps.':
    '{name} wird einmal gefragt und kann Nein sagen. Der Server bewahrt diese Worte auf, solange du sie zeigst, damit man sie auch lesen kann, während dein Arbeitsbereich schläft.',
  'What {name} or an assistant of theirs writes down from it stays there when you stop.': 'Was {name} oder ein Assistent von {name} sich daraus notiert, bleibt dort, wenn du aufhörst.',
  'This seems to be about health': 'Das handelt wohl von Gesundheit',
  'With a link to “{title}”: {why}': 'Mit einem Link zu „{title}“: {why}',
  'With a link to “{title}”': 'Mit einem Link zu „{title}“',
  'A link and its words are there for {name} as soon as they see the page it leads to as well. Until then nothing tells of it.':
    'Ein Link ist mit seinen Worten für {name} da, sobald auch die Seite gezeigt wird, zu der er führt. Bis dahin verrät ihn nichts.',
  'Notes of {name}': 'Notizen von {name}',
  Notes: 'Notizen',
  'Only to look. {name} decides what stands here.': 'Nur zum Ansehen. Was hier steht, bestimmt {name}.',
  'Nothing is shown to you here now.': 'Hier wird dir gerade nichts gezeigt.',
  'All pages': 'Alle Seiten',
  'No longer show me…': 'Nicht mehr zeigen lassen …',
  'No notes of {name}?': 'Keine Notizen von {name}?',
  'They are gone from your board at once. What you or your assistant noted stays.': 'Sie sind sofort von deinem Board verschwunden. Was du oder dein Assistent notiert habt, bleibt.',
  'Not these': 'Diese nicht',
  'None from {name}, also later': 'Keine von {name}, auch später nicht',
  'After the second, {name} hears that you want none when they try again. You can allow it again under “Shared with me”.':
    'Nach dem Zweiten erfährt {name} beim nächsten Versuch, dass du keine möchtest. Unter „Mit mir geteilt“ kannst du es wieder erlauben.',
  'This is the same as a page that {owner} shows me.': 'Das ist dasselbe wie eine Seite, die {owner} mir zeigt.',
  'the same': 'dasselbe',
  'Which of your pages is the same?': 'Welche deiner Seiten ist dasselbe?',
  'Choose a page': 'Seite wählen',
  'A line then leads from one to the other, and only you see it. Each page stays as it is.': 'Dann führt eine Linie von der einen zur anderen, und nur du siehst sie. Jede Seite bleibt, wie sie ist.',
  'Link them': 'Verbinden',
  'The same as a page of mine…': 'Dasselbe wie eine Seite von mir …',
  'Notes others show you': 'Notizen, die andere dir zeigen',
  'Pages of what their assistant knows, as far as they show you them. Only to look.': 'Seiten aus dem, was ihr Assistent weiß, soweit sie sie dir zeigen. Nur zum Ansehen.',
  '{name} wants to show you {n} page of their notes|{name} wants to show you {n} pages of their notes': '{name} möchte dir {n} Seite Notizen zeigen|{name} möchte dir {n} Seiten Notizen zeigen',
  'Look#notes': 'Ansehen',
  'No…': 'Nein …',
  'No longer show me notes of {name}': 'Mir keine Notizen von {name} mehr zeigen lassen',
  'From these people you want no notes:': 'Von diesen Personen möchtest du keine Notizen:',
  'Allow {name} again': '{name} wieder erlauben',
  'Notes you show others': 'Notizen, die du anderen zeigst',
  'Which notes of a page somebody sees stands on the page itself. You can stop here also while your workspace sleeps.':
    'Welche Notizen einer Seite jemand sieht, steht auf der Seite selbst. Hier kannst du auch aufhören, während dein Arbeitsbereich schläft.',
  'Show {name} nothing any more': '{name} nichts mehr zeigen',
  'Stop showing all': 'Nichts mehr zeigen',
  'Stop showing {name}: {title}': '{name} nicht mehr zeigen: {title}',
  'Your notes': 'Deine Notizen',
  'Linked with notes of {name}': 'Verbunden mit Notizen von {name}',
  'Linked with your notes': 'Verbunden mit deinen Notizen',
  '{n} page of yours|{n} pages of yours': '{n} Seite von dir|{n} Seiten von dir',
  '{n} that {name} shows you': '{n}, die {name} dir zeigt',
  'Whatever your assistant adds here stays yours until you show it.': 'Was dein Assistent hier hinzufügt, bleibt deins, bis du es zeigst.',
  'from {name}': 'von {name}',
  'From the notes of {owner}': 'Aus den Notizen von {owner}',
  '“{title}” is another one now, and somebody you show it to still sees the older words.': '„{title}“ ist jetzt anders, und jemand, dem du die Seite zeigst, sieht noch die älteren Worte.',
  'From what their assistant knows. You can only look, and stop any time.': 'Aus dem, was der Assistent dieser Person weiß. Du kannst nur ansehen, und jederzeit aufhören.',
  'Notes can be shown to others once your workspace runs the current version; a workspace on your own computer takes it once you update it there.':
    'Notizen lassen sich anderen zeigen, sobald dein Arbeitsbereich die aktuelle Version hat; einer auf deinem eigenen Computer bekommt sie, wenn du ihn dort aktualisierst.',
  'This note is too long to be shown. Make it shorter first.': 'Diese Notiz ist zu lang, um gezeigt zu werden. Kürze sie zuerst.',
  'You always see your own notes; show them to other people.': 'Deine eigenen Notizen siehst du immer; zeig sie anderen.',
  'This person does not want to be shown notes by you.': 'Diese Person möchte von dir keine Notizen gezeigt bekommen.',
  'You can show notes to at most {n} people.': 'Du kannst höchstens {n} Personen Notizen zeigen.',
  'You can show one person at most {n} notes.': 'Du kannst einer Person höchstens {n} Notizen zeigen.',
  'Only a person shows their notes to somebody, not a page account.': 'Nur eine Person zeigt jemandem ihre Notizen, kein Seitenkonto.',
  // A script of the person's own: its tile, its form, its card in the gallery, and what can go wrong.
  'A script of your own': 'Ein eigenes Skript',
  'Write a few lines in Python, JavaScript or for the shell. They run as often as you say, without an AI, and the tile shows what they print. Only you see it.':
    'Schreib ein paar Zeilen in Python, JavaScript oder für die Shell. Sie laufen so oft, wie du willst, ganz ohne KI, und die Kachel zeigt, was sie ausgeben. Nur du siehst sie.',
  'Write a script': 'Skript schreiben',
  'Backup: done, 03:12\nDisk: 61 % used\nWebsite: up for 41 days': 'Backup: fertig, 03:12\nPlatte: 61 % belegt\nWebsite: seit 41 Tagen da',
  'Change the script…': 'Skript ändern …',
  'Script of “{title}”': 'Skript von „{title}“',
  'It runs in your workspace, and its tile shows what it prints.': 'Es läuft in deinem Arbeitsbereich, und seine Kachel zeigt, was es ausgibt.',
  'What you wrote is not saved.': 'Was du geschrieben hast, ist nicht gespeichert.',
  'Go on writing': 'Weiterschreiben',
  'Written in': 'Geschrieben in',
  'Shell (bash)': 'Shell (Bash)',
  Runs: 'Läuft',
  Script: 'Skript',
  'Every day': 'Jeden Tag',
  'Every {days} days': 'Alle {days} Tage',
  'One run takes a minute at most. The tile shows the end of what it prints.': 'Ein Lauf dauert höchstens eine Minute. Die Kachel zeigt das Ende von dem, was es ausgibt.',
  'Also while nobody looks at the board': 'Auch wenn niemand auf das Board schaut',
  'Otherwise it rests while your workspace sleeps, and runs when you open the board. A sleeping workspace wakes for it only as often as this server allows.':
    'Sonst ruht es, solange dein Arbeitsbereich schläft, und läuft, wenn du das Board öffnest. Ein schlafender Arbeitsbereich wacht dafür nur so oft auf, wie dieser Server es erlaubt.',
  'Secrets it gets': 'Schlüssel und Passwörter dafür',
  'Only their names, with a space between them. The script reads each from its environment; you enter the values in {place}.':
    'Nur die Namen, mit einem Leerzeichen dazwischen. Das Skript liest jeden aus seiner Umgebung; die Werte gibst du unter {place} ein.',
  'What the script printed': 'Was das Skript ausgegeben hat',
  'It has not run yet. What it prints shows here.': 'Es ist noch nicht gelaufen. Was es ausgibt, steht dann hier.',
  'It ran and printed nothing.': 'Es ist gelaufen und hat nichts ausgegeben.',
  'The workspace did not answer. Copy what you wrote, and look at the board: the script may be there in a moment.':
    'Der Arbeitsbereich hat nicht geantwortet. Kopiere, was du geschrieben hast, und schau auf das Board: Vielleicht ist das Skript gleich da.',
  'The script could not be saved.': 'Das Skript konnte nicht gespeichert werden.',
  'The script could not be saved: {error}': 'Das Skript konnte nicht gespeichert werden: {error}',
  'The script changed since you opened it, so yours was not saved. Copy what you wrote, open it again and put it in there.':
    'Das Skript wurde geändert, seit du es geöffnet hast, darum wurde deins nicht gespeichert. Kopiere, was du geschrieben hast, öffne es noch einmal und füge es dort ein.',
  'The script of widgets/{name}/ was changed in the workspace into a form that this page cannot show. It keeps running; change it there.':
    'Das Skript von widgets/{name}/ wurde im Arbeitsbereich so geändert, dass diese Seite es nicht zeigen kann. Es läuft weiter; ändere es dort.',
  'There is no tile widgets/{name}/ in the workspace now.': 'Im Arbeitsbereich gibt es die Kachel widgets/{name}/ jetzt nicht.',
  'A script has a name of 1 to {max} characters.': 'Ein Skript hat einen Namen mit 1 bis {max} Zeichen.',
  'This page is out of date. Copy what you wrote, then load it again.': 'Diese Seite ist veraltet. Kopiere, was du geschrieben hast, und lade sie dann neu.',
  'Write the script first.': 'Schreib zuerst das Skript.',
  'The script is too long: it can have at most {max} characters.': 'Das Skript ist zu lang: Es darf höchstens {max} Zeichen haben.',
  'A script gets at most {max} secrets, each by its name.': 'Ein Skript bekommt höchstens {max} Schlüssel und Passwörter, jeden mit seinem Namen.',
  'Your own scripts run once your workspace has the current version; a workspace on your own computer takes it once you update it there.':
    'Eigene Skripte laufen, sobald dein Arbeitsbereich die aktuelle Version hat; ein Arbeitsbereich auf deinem eigenen Computer bekommt sie, sobald du ihn dort aktualisierst.',
  '"kind": "script" needs "refresh", which names the script and says how often it runs': '"kind": "script" braucht "refresh": Es nennt das Skript und sagt, wie oft es läuft',
  'the tile of a script shows what it prints; all it has beside "kind" is its title, size and "refresh", and the rest is ignored':
    'die Kachel eines Skripts zeigt, was es ausgibt; neben "kind" hat sie nur Titel, Größe und "refresh", alles andere wird übergangen',
  'this tile shows what its script printed, not a document; this file is ignored': 'diese Kachel zeigt, was ihr Skript ausgegeben hat, kein Dokument; diese Datei wird übergangen',
  'A tile of your own script shows what the script printed and has no page of its own, so it cannot be offered.':
    'Eine Kachel mit deinem eigenen Skript zeigt, was das Skript ausgegeben hat, und hat keine eigene Seite, darum kann sie nicht angeboten werden.',
} as const satisfies Record<string, string>;
