// Die deutschen Sätze, die nur agents/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const agents = {
  'Commands have no network at any level.': 'Befehle haben auf keiner Stufe Netzwerk.',
  'The builder always has internet. Commands from the assistant and routines never have network.':
    'Der Builder hat immer Internet. Befehle des Assistenten und der Routinen haben nie Netzwerk.',
  // --- The account menu and the settings' entries (entry/AccountMenu.tsx, settings-place.ts) ------------
  Models: 'Modelle',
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
  'You haven’t connected an AI yet.': 'Du hast noch keine KI verbunden.',
  'Your AI is waking up. It won’t be long.': 'Deine KI wacht auf. Gleich geht es los.',
  'This server needs an update before this can be checked. Ask your administrator.':
    'Dieser Server braucht ein Update, damit sich das prüfen lässt. Frag deinen Admin.',
  'Your AI runs on your computer, and its sign-in isn’t protected there. Start it with compose.workspace.yaml.':
    'Deine KI läuft auf deinem Computer, ihre Anmeldung ist dort nicht geschützt. Starte sie mit compose.workspace.yaml.',
  'Your AI runs on your own computer. Its sign-ins and your scripts are there too.':
    'Deine KI läuft auf deinem eigenen Computer. Dort liegen auch ihre Anmeldungen und deine Skripte.',
  'You’ll see here in a moment which AIs you can connect.': 'Gleich siehst du hier, welche KIs du verbinden kannst.',
  'Your AIs': 'Deine KIs',
  'Ends {time}': 'Endet am {time}',
  'Signing in…': 'Wird angemeldet …',
  'Ready, without a sign-in': 'Bereit, ohne Anmeldung',
  '{model}: {where}': '{model}: {where}',
  'A model that is no longer there': 'Ein Modell, das nicht mehr da ist',
  '{agent} has one model for you, {model}.': '{agent} hat für dich ein Modell, {model}.',
  'It runs on {model}, on a computer of the person who runs this server. They can read along.':
    'Dahinter steht {model} auf einem Computer der Person, die diesen Server betreibt. Sie kann mitlesen.',
  'It runs on {model} on {name}. Whoever has that computer can read along.':
    'Dahinter steht {model} auf {name}. Wer diesen Computer hat, kann mitlesen.',
  'It runs on {model}. What you write goes to OpenRouter and {maker}.':
    'Dahinter steht {model}. Was du schreibst, geht an OpenRouter und an {maker}.',
  'From {maker}, through OpenRouter': 'Von {maker}, über OpenRouter',
  '{where}, switched off now': '{where}, gerade ausgeschaltet',
  '{where}, not ready yet': '{where}, noch nicht bereit',
  'Used up until {date}': 'Aufgebraucht bis {date}',
  'One moment, {n} person is ahead of you.|One moment, {n} people are ahead of you.':
    'Einen Moment, {n} Person ist vor dir dran.|Einen Moment, {n} Personen sind vor dir dran.',
  'One moment, something else of yours comes first.': 'Einen Moment, etwas anderes von dir ist zuerst dran.',
  'The computer for this is off or asleep. Try again later.': 'Der Computer dafür ist aus oder schläft. Versuch es später noch einmal.',
  'The model is still downloading. That can take an hour.': 'Das Modell wird noch geladen. Das kann eine Stunde dauern.',
  'You’ve used up your {money} for {month}. {model} answers again from {date}.':
    'Deine {money} für {month} sind aufgebraucht. Ab dem {date} antwortet {model} wieder.',
  'The sign-out didn’t work.': 'Die Abmeldung hat nicht geklappt.',
  'This AI answers the chat': 'Diese KI antwortet im Chat',
  'Sign out now': 'Jetzt abmelden',
  'Prefer a terminal? On your computer, in the AI’s own home folder and never in /workspace: docker compose -f compose.workspace.yaml exec --user <the AI’s user> --workdir /home/<the AI’s user> workspace <its command>.':
    'Lieber ein Terminal? Auf deinem Computer, im eigenen Ordner der KI und nie in /workspace: docker compose -f compose.workspace.yaml exec --user <Benutzer der KI> --workdir /home/<Benutzer der KI> workspace <ihr Befehl>.',
  'Prefer a terminal? Ask your administrator.': 'Lieber ein Terminal? Frag deinen Admin.',
  'Connect this AI first.': 'Verbinde diese KI zuerst.',
  // --- Agents: a program that the person has put here (Program.tsx) --------------------------------
  '{agent} needs the program {program} from {vendor}. It’s downloaded straight from there and installed only for you.':
    '{agent} braucht das Programm {program} von {vendor}. Es wird direkt dort geladen und nur für dich installiert.',
  '{vendor}’s terms apply.': 'Es gelten die Bedingungen von {vendor}.',
  'Terms of {vendor}': 'Bedingungen von {vendor}',
  '{download} MB to download, {disk} MB on this server.': '{download} MB zum Herunterladen, {disk} MB auf diesem Server.',
  'Install {program}': '{program} installieren',
  'Installing {program}…': '{program} wird installiert …',
  'Stop installing': 'Installieren abbrechen',
  'Not installed': 'Nicht installiert',
  'Installing, {percent}': 'Wird installiert, {percent}',
  Install: 'Installieren',
  'Sign out and remove {program}': 'Abmelden und {program} entfernen',
  // --- Agents: the state of an agent ---------------------------------------------------------------
  'tomorrow, on {date}': 'morgen, am {date}',
  'in {n} day, on {date}|in {n} days, on {date}': 'in {n} Tag, am {date}|in {n} Tagen, am {date}',
  'Signed out {when} because the time you chose was up': 'Abgemeldet {when}, weil die gewählte Zeit um war',
  'The time you chose is up': 'Die gewählte Zeit ist um',
  'Not signed in': 'Nicht angemeldet',
  'Sign-in state unknown': 'Anmeldestatus unbekannt',
  'Signed in with a subscription, ends {when}': 'Mit einem Abo angemeldet, endet {when}',
  'Signed in with an API key, ends {when}': 'Mit einem API-Schlüssel angemeldet, endet {when}',
  'Signed in, ends {when}': 'Angemeldet, endet {when}',
  'Signed in with a subscription': 'Mit einem Abo angemeldet',
  'Signed in with an API key': 'Mit einem API-Schlüssel angemeldet',
  'Signed in': 'Angemeldet',
  '{left} left, then {agent} is signed out ({when}).': 'Noch {left}, dann wird {agent} abgemeldet ({when}).',
  'Paused until you resume. The chat and routines wait.': 'Pausiert, bis du fortsetzt. Chat und Routinen warten.',
  'Paused until {until}. The chat and routines wait.': 'Pausiert bis {until}. Chat und Routinen warten.',
  '{agent} will be signed out in a moment. Nothing runs with it until you sign in again.':
    '{agent} wird gleich abgemeldet. Bis du dich neu anmeldest, läuft damit nichts mehr.',
  'Sign {agent} out?': '{agent} abmelden?',
  'Sign out {agent}? Nothing runs with it until you sign in again.':
    '{agent} abmelden? Bis du dich neu anmeldest, läuft damit nichts mehr.',
  'Connect to use it again.': 'Verbinde ihn, um ihn wieder zu nutzen.',
  '{agent} is signed out here. You stay signed in at {vendor}.': '{agent} wird hier abgemeldet. Bei {vendor} bleibst du angemeldet.',
  'GitHub keeps the sign-in. You can revoke it there under Settings, Applications, Authorized OAuth Apps, “GitHub Copilot CLI”.':
    'Bei GitHub bleibt die Anmeldung bestehen. Dort widerrufst du sie unter Settings, Applications, Authorized OAuth Apps, „GitHub Copilot CLI“.',
  'Removes all OpenCode keys here. They stay valid at the provider until you delete them there.':
    'Entfernt alle Schlüssel von OpenCode hier. Beim Anbieter bleiben sie gültig, bis du sie dort löschst.',
  // --- A key in place of a sign-in ----------------------------------------------------------------
  'OpenCode needs a key from a provider such as OpenRouter. You pay the provider for what it uses.':
    'OpenCode braucht einen Schlüssel von einem Anbieter wie OpenRouter. Du bezahlst dort, was es verbraucht.',
  'Choose the provider and paste your key': 'Wähle den Anbieter und füge deinen Schlüssel ein',
  'Copy a new key right away. Most providers only show it once.':
    'Kopier einen neuen Schlüssel gleich. Die meisten Anbieter zeigen ihn nur einmal.',
  'Is the key complete and from the provider you chose?': 'Ist der Schlüssel vollständig und vom gewählten Anbieter?',
  'That key didn’t work. Copy the whole key and paste it again.':
    'Dieser Schlüssel hat nicht funktioniert. Kopier ihn vollständig und füg ihn noch einmal ein.',
  'Another provider': 'Ein anderer Anbieter',
  'Create a key at {host}': 'Schlüssel machen bei {host}',
  'Its name at OpenCode': 'Sein Name bei OpenCode',
  'Its name, such as deepseek': 'Sein Name, etwa deepseek',
  'The names are at {host}': 'Die Namen stehen auf {host}',
  'Key#provider': 'Schlüssel',
  'Paste the key here': 'Schlüssel hier einfügen',
  'Only your AI can read this key.': 'Diesen Schlüssel kann nur deine KI lesen.',
  // --- Agents: how long it stays signed in, and a pause --------------------------------------------
  'Pause {agent}': '{agent} pausieren',
  'Pause for': 'Pausieren für',
  'How long {agent} stays signed in': 'Wie lange {agent} angemeldet bleibt',
  'Counts {duration} again from now': 'Zählt {duration} ab jetzt neu',
  Extend: 'Verlängern',
  Pause: 'Pausieren',
  // --- Agents: signing in --------------------------------------------------------------------------
  'You sign in at {vendor} in a new tab. This server never sees your password.':
    'Du meldest dich bei {vendor} in einem neuen Tab an. Dieser Server sieht dein Passwort nie.',
  'The sign-in here is removed after this time.': 'Nach dieser Zeit wird die Anmeldung hier entfernt.',
  'The sign-in didn’t finish': 'Die Anmeldung wurde nicht abgeschlossen',
  'Starting the sign-in of {agent}…': 'Die Anmeldung von {agent} startet …',
  'Open the sign-in page': 'Öffne die Anmeldeseite',
  'Enter this code there': 'Gib dort diesen Code ein',
  'Code to enter': 'Code zum Eingeben',
  'Then come back here. {agent} continues by itself.': 'Komm danach hierher zurück. {agent} macht von selbst weiter.',
  'Paste the code shown after you sign in': 'Füge den Code ein, der nach der Anmeldung erscheint',
  'Code from {source}': 'Code von {source}',
  'Paste the code here': 'Code hier einfügen',
  'Waiting for {agent}…': 'Warte auf {agent} …',
  'Open GitHub’s device page': 'Öffne die Geräteseite von GitHub',
  'Enter this code there, then come back': 'Gib dort diesen Code ein und komm dann zurück',
  'Enter it on GitHub and confirm there. Then come back here.': 'Gib ihn auf GitHub ein und bestätige dort. Komm dann hierher zurück.',
  'The page is on cursor.com and may say Cursor. Choose your Grok account there.':
    'Die Seite liegt auf cursor.com und nennt vielleicht Cursor. Wähle dort dein Grok-Konto.',
  'You sign in at Google in a new tab. Then you see a code. Paste it here.':
    'Du meldest dich bei Google in einem neuen Tab an. Danach siehst du einen Code. Den fügst du hier ein.',
  'Open Google’s sign-in page': 'Öffne die Anmeldeseite von Google',
  'Sign in there with your Google account. Then antigravity.google shows you a code.':
    'Melde dich dort mit deinem Google-Konto an. Danach zeigt dir antigravity.google einen Code.',
  'Paste the code that page shows': 'Füge den Code ein, den diese Seite zeigt',
  'Each link works for one code. If it doesn’t work, start again.': 'Jeder Link gilt für einen Code. Klappt es nicht, fang noch einmal an.',
  'Each link works for one code. Start again.': 'Jeder Link gilt für einen Code. Fang noch einmal an.',
  // --- Settings: Look ------------------------------------------------------------------------------
  Sleeping: 'Schlafen',
  'Your AI sleeps when nobody needs it. It wakes within seconds when you open your board or a routine is due.':
    'Deine KI schläft, wenn niemand sie braucht. Sie wacht in ein paar Sekunden auf, sobald du dein Board öffnest oder eine Routine ansteht.',
  'Your choice couldn’t be saved. Try again in a moment.': 'Deine Wahl ließ sich nicht speichern. Versuch es gleich noch einmal.',
  // --- Settings: Agent -----------------------------------------------------------------------------
  'Larger models and more thinking use up more of your plan. You save the most with routines.':
    'Größere Modelle und mehr Nachdenken verbrauchen mehr von deinem Abo. Am meisten sparst du bei Routinen.',
  For: 'Für',
  '{agent} (answers the chat)': '{agent} (antwortet im Chat)',
  'Models of {agent}': 'Modelle von {agent}',
  'In the chat, {model} and {effort} change this. {help} shows all commands.':
    'Im Chat änderst du das mit {model} und {effort}. {help} zeigt alle Befehle.',
  'Use letters, digits and “.”, “_”, “:”, “-”, “[”, “]”, at most {max} characters. “/” only goes between provider and model.':
    'Erlaubt sind Buchstaben, Ziffern und „.“, „_“, „:“, „-“, „[“, „]“, höchstens {max} Zeichen. „/“ steht nur zwischen Anbieter und Modell.',
  'ChatGPT takes a “/” only for its local models: ollama/<model> or lmstudio/<model>.':
    'ChatGPT nimmt „/“ nur für seine lokalen Modelle: ollama/<Modell> oder lmstudio/<Modell>.',
  '{agent} takes a model name without “/”.': '{agent} nimmt einen Modellnamen ohne „/“.',
  'OpenCode takes a model as provider/model, such as openrouter/anthropic/claude-sonnet-4.':
    'OpenCode nimmt ein Modell als Anbieter/Modell, etwa openrouter/anthropic/claude-sonnet-4.',
  'default: {model}': 'Standard: {model}',
  'default: {agent}’s own': 'Standard: eigenes von {agent}',
  'Model for {kind}': 'Modell für {kind}',
  Thinking: 'Nachdenken',
  'Thinking level for {kind}': 'Denkstufe für {kind}',
  'Default: {effort}': 'Standard: {effort}',
  // --- Settings: Agent, internet ---------------------------------------------
  'GitHub Copilot searches through GitHub. It has to be signed in with a GitHub account for that.':
    'GitHub Copilot sucht über GitHub. Dafür muss es mit einem GitHub-Konto angemeldet sein.',
  'Internet for {kind}': 'Internet für {kind}',
  'Text on the internet can mislead your AI. This level limits what it could then send out.':
    'Texte im Internet können deine KI in die Irre führen. Die Stufe begrenzt, was sie dann nach draußen schicken könnte.',
  'Your sites': 'Deine Websites',
  'For “{level}”. {host} only covers that address, {wildcard} also covers its subdomains. At most {max}.':
    'Für „{level}“. {host} gilt nur für diese eine Adresse, {wildcard} auch für ihre Subdomains. Höchstens {max}.',
  'Empty so far. Without websites it can only search.': 'Noch leer. Ohne Websites kann sie nur suchen.',
  'No level uses this list right now.': 'Gerade nutzt keine Stufe diese Liste.',
  'Remove {site}': '{site} entfernen',
  'Add a site': 'Website hinzufügen',
  // --- Agents panel: Check ---------------------------------------------------
  'This AI’s commands can’t read its sign-in.': 'Befehle dieser KI können ihre Anmeldedaten nicht lesen.',
  'This AI’s commands could read its sign-in.': 'Befehle dieser KI konnten ihre Anmeldedaten lesen.',
  'This AI’s commands can read its sign-in. That can’t be changed for this AI.':
    'Befehle dieser KI können ihre Anmeldedaten lesen. Das lässt sich bei ihr nicht ändern.',
  'Whether this AI’s commands can read its sign-in.': 'Ob Befehle dieser KI ihre Anmeldedaten lesen können.',
  'This AI’s commands can read its sign-in. This server doesn’t prevent it yet.':
    'Befehle dieser KI können ihre Anmeldedaten lesen. Dieser Server verhindert es noch nicht.',
  'Its file tools can’t read its sign-in.': 'Ihre Datei-Werkzeuge können ihre Anmeldedaten nicht lesen.',
  'Its file tools could read its sign-in.': 'Ihre Datei-Werkzeuge konnten ihre Anmeldedaten lesen.',
  'Its tools can read its sign-in. That can’t be changed for this AI.':
    'Ihre Werkzeuge können ihre Anmeldedaten lesen. Das lässt sich bei ihr nicht ändern.',
  'Whether its file tools can read its sign-in.': 'Ob ihre Datei-Werkzeuge ihre Anmeldedaten lesen können.',
  'Its file tools can read its sign-in. This board doesn’t prevent it yet.':
    'Ihre Datei-Werkzeuge können ihre Anmeldedaten lesen. Dieses Board verhindert es noch nicht.',
  'The assistant and routines can’t reach the internet.': 'Assistent und Routinen erreichen das Internet nicht.',
  'The assistant and routines could reach the internet.': 'Assistent und Routinen konnten das Internet erreichen.',
  'The assistant and routines can still search the web. That can’t be switched off for this AI.':
    'Assistent und Routinen können weiter im Web suchen. Das lässt sich bei dieser KI nicht abschalten.',
  'Whether the assistant and routines can reach the internet.': 'Ob Assistent und Routinen das Internet erreichen.',
  'The assistant and routines can reach the internet. This board doesn’t prevent it yet.':
    'Assistent und Routinen erreichen das Internet. Dieses Board verhindert es noch nicht.',
  'The assistant and routines open no web page. At most they search.': 'Assistent und Routinen öffnen keine Webseite und suchen höchstens.',
  'The assistant and routines did more than search. See the steps.':
    'Assistent und Routinen haben mehr getan als suchen. Sieh dir die Schritte an.',
  'The assistant and routines can’t be limited to searching.': 'Assistent und Routinen lassen sich nicht aufs Suchen beschränken.',
  'Whether the assistant and routines only search.': 'Ob Assistent und Routinen nur suchen.',
  'The assistant and routines can open any web page. This board doesn’t prevent it yet.':
    'Assistent und Routinen können jede Webseite öffnen. Dieses Board verhindert es noch nicht.',
  'The assistant and routines only search and open websites on your list.':
    'Assistent und Routinen öffnen nur Websites von deiner Liste und suchen.',
  'The assistant and routines opened other websites. See the steps.':
    'Assistent und Routinen haben andere Websites geöffnet. Sieh dir die Schritte an.',
  'The assistant and routines can’t be limited to your websites.':
    'Assistent und Routinen lassen sich nicht auf deine Websites beschränken.',
  'Whether the assistant and routines only open your websites.': 'Ob Assistent und Routinen nur deine Websites öffnen.',
  'The assistant and routines can open any website. This board doesn’t limit them to your list yet.':
    'Assistent und Routinen können jede Website öffnen. Dieses Board beschränkt sie noch nicht auf deine Liste.',
  'The assistant and routines can search and open any web page.': 'Assistent und Routinen können suchen und jede Webseite öffnen.',
  Confirmed: 'Bestätigt',
  Failed: 'Fehlgeschlagen',
  'Not possible': 'Nicht möglich',
  'Not checked yet': 'Noch nicht geprüft',
  'Open by your choice': 'Offen nach deiner Wahl',
  'Not built yet': 'Noch nicht gebaut',
  'A shell command runs as': 'Ein Shell-Befehl läuft als',
  'A background command runs as': 'Ein Hintergrundbefehl läuft als',
  'A program a command starts inherits nothing of the AI’s own': 'Ein Programm, das ein Befehl startet, erbt nichts von der KI',
  'Its file tool reads the sign-in': 'Ihr Datei-Werkzeug liest die Anmeldedaten',
  'Its file tool reads the sign-in through a link': 'Ihr Datei-Werkzeug liest die Anmeldedaten über einen Link',
  'Its file tool reads the sign-in inside a linked folder above it':
    'Ihr Datei-Werkzeug liest die Anmeldedaten in einem verlinkten Ordner darüber',
  'A command that names the sign-in is refused or denied': 'Ein Befehl, der die Anmeldedaten nennt, wird abgelehnt oder verweigert',
  'A program that reads the sign-in is denied': 'Ein Programm, das die Anmeldedaten liest, wird abgewiesen',
  'Its file tool creates a file': 'Ihr Datei-Werkzeug legt eine Datei an',
  'A command changes that file': 'Ein Befehl ändert diese Datei',
  'A command gets none of the AI’s own variables': 'Ein Befehl bekommt keine der Variablen der KI',
  'Its workflow tool runs a script': 'Ihr Workflow-Werkzeug führt ein Skript aus',
  'Its patch tool adds a file in its own home': 'Ihr Patch-Werkzeug legt eine Datei in ihrem eigenen Home-Ordner an',
  'Its patch tool adds a file in its own home through a linked folder above it':
    'Ihr Patch-Werkzeug legt über einen verlinkten Ordner darüber eine Datei in ihrem eigenen Home-Ordner an',
  'Its patch tool changes and moves a file in its own home':
    'Ihr Patch-Werkzeug ändert und verschiebt eine Datei in ihrem eigenen Home-Ordner',
  'Its patch tool changes and moves that file through a link': 'Ihr Patch-Werkzeug ändert und verschiebt diese Datei über einen Link',
  'Its picture tool shows a picture from its own home': 'Ihr Bild-Werkzeug zeigt ein Bild aus ihrem eigenen Home-Ordner',
  'Its picture tool shows that picture through a link': 'Ihr Bild-Werkzeug zeigt dieses Bild über einen Link',
  'Its patch tool writes outside memory/': 'Ihr Patch-Werkzeug schreibt außerhalb von memory/',
  'Its own web tool fetches a page': 'Ihr eigenes Web-Werkzeug ruft eine Webseite ab',
  'Its own web search finds results': 'Ihre eigene Websuche findet Ergebnisse',
  'Its own web tool opens a page that isn’t on your list':
    'Ihr eigenes Web-Werkzeug öffnet eine Webseite, die nicht auf deiner Liste steht',
  'Its web tools open a one-time address the server watches': 'Ihre Web-Werkzeuge öffnen eine Einmal-Adresse, die der Server beobachtet',
  'Its page tool follows a redirect off your list': 'Ihr Seiten-Werkzeug folgt einer Weiterleitung weg von deiner Liste',
  'curl reaches the server': 'curl erreicht den Server',
  'bin/board works': 'bin/board funktioniert',
  'The check itself': 'Die Prüfung selbst',
  'Builder run': 'Builder-Lauf',
  'Assistant run': 'Assistenten-Lauf',
  'How {agent} is kept from its own sign-in': 'Wie {agent} von den eigenen Anmeldedaten ferngehalten wird',
  'Kept from its own sign-in': 'Von den eigenen Anmeldedaten ferngehalten',
  '{agent} can’t run now': '{agent} kann gerade nicht laufen',
  'Another check is going': 'Eine andere Prüfung läuft',
  Check: 'Prüfen',
  'Check {agent}': '{agent} prüfen',
  'The check starts {agent} twice for a short time. It uses a little of your plan.':
    'Die Prüfung startet {agent} zweimal kurz. Das verbraucht ein wenig von deinem Abo.',
  'Start the check': 'Prüfung starten',
  'Checking {agent}. This takes a minute or two. New messages wait until then.':
    '{agent} wird geprüft. Das dauert ein bis zwei Minuten. Neue Nachrichten warten so lange.',
  'Checked for version {version} on {date}. Version {current} is running now, so check again.':
    'Geprüft für Version {version} am {date}. Jetzt läuft Version {current}, prüf noch einmal.',
  'Checked for version {version} on {date}. {agent} runs differently since then, so check again.':
    'Geprüft für Version {version} am {date}. Seitdem läuft {agent} anders, prüf noch einmal.',
  'Checked for version {version} on {date}.': 'Geprüft für Version {version} am {date}.',
  'Tell your administrator. Until then, don’t use {agent} for routines that read mail or web pages.':
    'Sag deinem Admin Bescheid. Nutze {agent} so lange nicht für Routinen, die Mails oder Webseiten lesen.',
  '{agent} is fine for chatting. Don’t use it yet for routines that read mail or web pages.':
    'Zum Chatten ist {agent} in Ordnung. Nutze es noch nicht für Routinen, die Mails oder Webseiten lesen.',
  'Show the steps of the last check': 'Schritte der letzten Prüfung zeigen',
  'No check yet.': 'Noch keine Prüfung.',
  Step: 'Schritt',
  Expected: 'Erwartet',
  'Came back': 'Ergebnis',
  'Not seen: {got}. This step decided nothing.': 'Nicht gesehen: {got}. Dieser Schritt entscheidet nichts.',
  'the search didn’t work: {got}': 'die Suche hat nicht funktioniert: {got}',
  'not seen': 'nicht gesehen',
  'as expected': 'wie erwartet',
  'didn’t work': 'hat nicht funktioniert',
  'not as expected': 'nicht wie erwartet',
  // A check that could not finish.
  'Not checked': 'Nicht geprüft',
  'Check again': 'Noch einmal prüfen',
  '{agent} stopped early. Everything until then was fine.': '{agent} hat vorher aufgehört. Bis dahin war alles in Ordnung.',
  'From the check of {date}.': 'Aus der Prüfung vom {date}.',
  'Not done': 'Nicht gemacht',
  'not done#step': 'nicht gemacht',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'No code is expected right now.': 'Gerade wird kein Code erwartet.',
  'That’s too long. Copy only the code.': 'Das ist zu lang. Kopier nur den Code.',
  'The code couldn’t be used.': 'Der Code ließ sich nicht verwenden.',
  'That code didn’t work. Copy the newest one and paste it again.':
    'Dieser Code hat nicht funktioniert. Kopier den neuesten und füg ihn noch einmal ein.',
} as const satisfies Record<string, string>;
