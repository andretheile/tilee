// Die deutschen Sätze, die nur agents/ zeigt. Wie wir schreiben, steht in ../de.ts.

export const agents = {
  'The commands of a run have no network at any level.': 'Die Befehle eines Laufs haben auf keiner Stufe Netzwerk.',
  'The builder always has the internet. The commands of an assistant or routine run have no network at any level.':
    'Der Builder hat immer Internet. Die Befehle eines Assistenten- oder Routinen-Laufs haben auf keiner Stufe Netzwerk.',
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
  "You haven't connected an AI yet.": 'Du hast noch keine KI verbunden.',
  'Your AI is waking. What you start here waits for it a moment.':
    'Deine KI wird geweckt. Was du hier startest, wartet einen Moment auf sie.',
  'It cannot be checked yet whether each AI is kept from its own sign-in: this server needs an update first. Ask your administrator.':
    'Ob jede KI von ihren eigenen Anmeldedaten ferngehalten wird, lässt sich noch nicht prüfen: Dieser Server braucht zuerst ein Update. Frag deinen Admin.',
  'Your AI runs on your own computer and has not said that it is kept from its own sign-in. It is only in the container of compose.workspace.yaml: start it that way.':
    'Deine KI läuft auf deinem eigenen Computer und hat nicht gemeldet, dass sie von ihren eigenen Anmeldedaten ferngehalten wird. Das ist nur im Container von compose.workspace.yaml so: Starte sie auf diesem Weg.',
  'Your AI runs on your own computer: its sign-ins and your tiles\' scripts are there, not on this server.':
    'Deine KI läuft auf deinem eigenen Computer: Ihre Anmeldungen und die Skripte deiner Kacheln sind dort, nicht auf diesem Server.',
  'The AIs you can connect show here in a moment.': 'Die KIs, die du verbinden kannst, erscheinen gleich hier.',
  'Your AIs': 'Deine KIs',
  'Ends {time}': 'Endet am {time}',
  'Signing in…': 'Wird angemeldet …',
  'Ready, without a sign-in': 'Bereit, ohne Anmeldung',
  '{model}: {where}': '{model}: {where}',
  'A model that is no longer there': 'Ein Modell, das nicht mehr da ist',
  '{agent} has one model for you, {model}.': '{agent} hat für dich ein Modell, {model}.',
  '{model} answers, on a computer of whoever runs this server. They could read along.':
    'Es antwortet {model} auf einem Computer der Person, die diesen Server betreibt. Sie könnte mitlesen.',
  '{model} answers, on {name}. Whoever has that computer could read along.': 'Es antwortet {model} auf {name}. Wer diesen Computer hat, könnte mitlesen.',
  '{model} answers. What you write goes to OpenRouter and to {maker}.': 'Es antwortet {model}. Was du schreibst, geht an OpenRouter und an {maker}.',
  'By {maker}, through OpenRouter': 'Von {maker}, über OpenRouter',
  '{where}, switched off now': '{where}, gerade ausgeschaltet',
  '{where}, not ready yet': '{where}, noch nicht bereit',
  'Used up until {date}': 'Aufgebraucht bis {date}',
  'One moment, {n} person is before you.|One moment, {n} people are before you.': 'Einen Moment, {n} Person ist vor dir dran.|Einen Moment, {n} Personen sind vor dir dran.',
  'One moment, something else of yours comes first.': 'Einen Moment, etwas anderes von dir ist zuerst dran.',
  'The computer that answers is switched off or asleep. Your question waits for you to ask it again once it is back.':
    'Der Computer, der antwortet, ist ausgeschaltet oder schläft. Stell deine Frage nochmal, sobald er wieder da ist.',
  'The computer that answers is still fetching its model, which can take an hour. Ask your question after that.':
    'Der Computer, der antwortet, holt noch sein Modell, das kann eine Stunde dauern. Stell deine Frage danach.',
  'You have used up your {money} for {month}. {model} answers again from {date}.':
    'Deine {money} für {month} sind aufgebraucht. {model} antwortet wieder ab dem {date}.',
  'The sign-out did not work.': 'Die Abmeldung hat nicht geklappt.',
  'This AI answers the chat': 'Diese KI antwortet im Chat',
  'Sign out now': 'Jetzt abmelden',
  'Prefer a terminal? On your computer, in the AI\'s own home folder and never in /workspace: docker compose -f compose.workspace.yaml exec --user <the AI\'s user> --workdir /home/<the AI\'s user> workspace <its command>.':
    'Lieber ein Terminal? Auf deinem Computer, im eigenen Ordner der KI und nie in /workspace: docker compose -f compose.workspace.yaml exec --user <Benutzer der KI> --workdir /home/<Benutzer der KI> workspace <ihr Befehl>.',
  'Prefer a terminal? Your administrator can open one for you.': 'Lieber ein Terminal? Dein Admin kann eins für dich öffnen.',
  'Connect this AI first.': 'Verbinde diese KI zuerst.',
  // --- Agents: a program that the person has put here (Program.tsx) --------------------------------
  '{agent} works through {program}, a program from {vendor} that is not here yet. Installing gets it straight from {vendor}, unchanged and for you alone.':
    '{agent} arbeitet über {program}, ein Programm von {vendor}, das noch nicht hier ist. Beim Installieren kommt es direkt von {vendor}, unverändert und nur für dich.',
  "{vendor}'s terms apply, and you sign in with your own account.": 'Es gelten die Bedingungen von {vendor}, und du meldest dich mit deinem eigenen Konto an.',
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
  'Signed out {when}: the time you chose was up': 'Abgemeldet {when}: Die gewählte Zeit war abgelaufen',
  'The time you chose is up': 'Die gewählte Zeit ist abgelaufen',
  'Not signed in': 'Nicht angemeldet',
  'Sign-in state unknown': 'Anmeldestatus unbekannt',
  'Signed in with a subscription, ends {when}': 'Mit einem Abo angemeldet, endet {when}',
  'Signed in with an API key, ends {when}': 'Mit einem API-Schlüssel angemeldet, endet {when}',
  'Signed in, ends {when}': 'Angemeldet, endet {when}',
  'Signed in with a subscription': 'Mit einem Abo angemeldet',
  'Signed in with an API key': 'Mit einem API-Schlüssel angemeldet',
  'Signed in': 'Angemeldet',
  '{left} left: {agent} is signed out {when}.': 'Noch {left}: {agent} wird {when} abgemeldet.',
  'Paused until you resume it. The chat and routines wait; refresh scripts keep running.':
    'Pausiert, bis du ihn fortsetzt. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  'Paused until {until}. The chat and routines wait; refresh scripts keep running.':
    'Pausiert bis {until}. Chat und Routinen warten, Aktualisierungsskripte laufen weiter.',
  '{agent} is signed out as soon as possible. Nothing that needs {agent} runs until you sign in again.':
    '{agent} wird so bald wie möglich abgemeldet. Nichts, was {agent} braucht, läuft, bis du dich neu anmeldest.',
  'Sign {agent} out?': '{agent} abmelden?',
  'Sign {agent} out here? Nothing that needs {agent} runs until you sign in again.':
    '{agent} hier abmelden? Nichts, was {agent} braucht, läuft, bis du dich neu anmeldest.',
  'Connect to use it again.': 'Verbinde ihn, um ihn wieder zu nutzen.',
  'Signing out removes the sign-in of {agent} here. It does not end your session at {vendor}: sign out there too if you want that.':
    'Die Abmeldung entfernt die Anmeldung von {agent} hier. Deine Sitzung bei {vendor} endet dadurch nicht: Melde dich dort auch ab, wenn du das willst.',
  'Signing out removes the sign-in of GitHub Copilot here. It does not revoke it at GitHub: that is done on GitHub under Settings, Applications, Authorized OAuth Apps, “GitHub Copilot CLI”.':
    'Die Abmeldung entfernt die Anmeldung von GitHub Copilot hier. Bei GitHub wird sie dadurch nicht widerrufen: Das geht auf GitHub unter Settings, Applications, Authorized OAuth Apps, „GitHub Copilot CLI“.',
  'Signing out removes every key of OpenCode here. A key stays valid at its provider: that is where you delete it.':
    'Die Abmeldung entfernt alle Schlüssel von OpenCode hier. Bei seinem Anbieter bleibt ein Schlüssel gültig: Dort löschst du ihn.',
  // --- A key in place of a sign-in ----------------------------------------------------------------
  'OpenCode works with a key that you make at a provider, such as OpenRouter. What it uses, the provider bills you for.':
    'OpenCode arbeitet mit einem Schlüssel, den du dir bei einem Anbieter machst, etwa OpenRouter. Was es verbraucht, rechnet der Anbieter mit dir ab.',
  'Choose the provider and paste your key': 'Wähle den Anbieter und füge deinen Schlüssel ein',
  'Most providers show a new key only once: copy it there right away.': 'Die meisten Anbieter zeigen einen neuen Schlüssel nur einmal: Kopiere ihn dort gleich.',
  'Check that you copied the whole key, and that it is of the provider you chose.':
    'Prüfe, ob du den ganzen Schlüssel kopiert hast und ob er von dem Anbieter ist, den du gewählt hast.',
  'That key did not work. Copy the whole key and paste it again.': 'Dieser Schlüssel hat nicht funktioniert. Kopiere den ganzen Schlüssel und füge ihn nochmal ein.',
  'Another provider': 'Ein anderer Anbieter',
  'Make a key at {host}': 'Schlüssel machen bei {host}',
  'Its name at OpenCode': 'Sein Name bei OpenCode',
  'Its name, such as deepseek': 'Sein Name, etwa deepseek',
  'The names are at {host}': 'Die Namen stehen auf {host}',
  'Key#provider': 'Schlüssel',
  'Paste the key here': 'Schlüssel hier einfügen',
  'The key is encrypted here in your browser, and the server passes it on unread. It is kept only where your AI runs.':
    'Der Schlüssel wird hier in deinem Browser verschlüsselt, und der Server reicht ihn ungelesen weiter. Er liegt nur dort, wo deine KI läuft.',
  // --- Agents: how long it stays signed in, and a pause --------------------------------------------
  'Pause {agent}': '{agent} pausieren',
  'Pause for': 'Pausieren für',
  'How long {agent} stays signed in': 'Wie lange {agent} angemeldet bleibt',
  'Counts {duration} again from now': 'Zählt {duration} ab jetzt neu',
  Extend: 'Verlängern',
  Pause: 'Pausieren',
  // --- Agents: signing in --------------------------------------------------------------------------
  'You sign in on {vendor}\'s own site, in a new tab. This server never sees your password.':
    'Du meldest dich auf der Website von {vendor} an, in einem neuen Tab. Dieser Server sieht dein Passwort nie.',
  'Your sign-in is kept where your AI runs. A time limit removes it when the time is up.':
    'Deine Anmeldung bleibt dort, wo deine KI läuft. Mit einem Zeitlimit wird sie entfernt, wenn die Zeit um ist.',
  'The sign-in did not finish': 'Die Anmeldung wurde nicht abgeschlossen',
  'Starting the sign-in of {agent}…': 'Die Anmeldung von {agent} startet …',
  'Open the sign-in page': 'Öffne die Anmeldeseite',
  'Enter this code there': 'Gib dort diesen Code ein',
  'Code to enter': 'Code zum Eingeben',
  'Nothing comes back through this page: {agent} notices by itself when you are done there.':
    'Über diese Seite kommt nichts zurück: {agent} merkt von selbst, wann du dort fertig bist.',
  'Paste the code shown after you sign in': 'Füge den Code ein, der nach der Anmeldung erscheint',
  'Code from {source}': 'Code von {source}',
  'Paste the code here': 'Code hier einfügen',
  'The code is encrypted here in your browser so that only your AI can read it; the server passes it on unread, and nothing stores it.':
    'Der Code wird hier in deinem Browser verschlüsselt, sodass nur die Seite deiner KI ihn lesen kann. Der Server gibt ihn ungelesen weiter, und nichts speichert ihn.',
  'Waiting for {agent}…': 'Warte auf {agent} …',
  "Open GitHub's device page": 'Öffne die Geräteseite von GitHub',
  'Enter this code there, then come back': 'Gib dort diesen Code ein und komm dann zurück',
  'Enter it on GitHub and confirm there. Nothing comes back through this page: GitHub Copilot notices by itself when you are done, and this page says so.':
    'Gib ihn auf GitHub ein und bestätige dort. Über diese Seite kommt nichts zurück: GitHub Copilot merkt von selbst, wann du fertig bist, und diese Seite zeigt es an.',
  'The sign-in page is on cursor.com and may say Cursor, as Grok\'s sign-in goes through it; choose your Grok account there.':
    'Die Anmeldeseite liegt auf cursor.com und kann Cursor nennen, weil die Anmeldung von Grok darüber läuft. Wähle dort dein Grok-Konto.',
  'You sign in with your Google account on Google\'s own site, in a new tab. A page of Google\'s Antigravity then shows a code, which you paste here. This server never sees your password.':
    'Du meldest dich mit deinem Google-Konto auf der Website von Google an, in einem neuen Tab. Danach zeigt eine Seite von Googles Antigravity einen Code, den du hier einfügst. Dieser Server sieht dein Passwort nie.',
  "Open Google's sign-in page": 'Öffne die Anmeldeseite von Google',
  'The link goes to Google. Sign in there with your Google account; afterwards Google sends you on to a page of its Antigravity, antigravity.google, which shows a code.':
    'Der Link führt zu Google. Melde dich dort mit deinem Google-Konto an. Danach schickt Google dich weiter zu einer Seite von Antigravity, antigravity.google, die einen Code zeigt.',
  'Paste the code that page shows': 'Füge den Code ein, den diese Seite zeigt',
  'Each link takes one code. If the code is not accepted, start again for a new link.':
    'Jeder Link nimmt nur einen Code. Wird der Code nicht angenommen, fang nochmal an, um einen neuen Link zu bekommen.',
  'Each link takes one code: start again for a new link and a new code.':
    'Jeder Link nimmt nur einen Code: Fang nochmal an, für einen neuen Link und einen neuen Code.',
  // --- Settings: Look ------------------------------------------------------------------------------
  Sleeping: 'Schlafen',
  'Your AI sleeps while nobody uses it, and wakes when you open your board or something is due, such as a routine. Waking takes a few seconds.':
    'Deine KI schläft, solange niemand sie nutzt, und wacht auf, wenn du dein Board öffnest oder etwas ansteht, etwa eine Routine. Das Aufwachen dauert ein paar Sekunden.',
  'Your choice could not be saved. Try again in a moment.': 'Deine Wahl konnte nicht gespeichert werden. Versuch es gleich nochmal.',
  // --- Settings: Agent -----------------------------------------------------------------------------
  "A larger model and a higher thinking level use more of your plan's allowance. Routines run often and by themselves: they are the place to save.":
    'Ein größeres Modell und gründlicheres Nachdenken verbrauchen mehr vom Kontingent deines Plans. Routinen laufen oft und von selbst: Bei ihnen lässt sich am meisten sparen.',
  For: 'Für',
  '{agent} (answers the chat)': '{agent} (antwortet im Chat)',
  'Models of {agent}': 'Modelle von {agent}',
  'In a chat, {model} and {effort} change the setting of that conversation, and {help} lists the commands.':
    'Im Chat ändern {model} und {effort} die Einstellung dieser Unterhaltung, und {help} listet die Befehle.',
  'A model name has letters, digits, ".", "_", ":", "-", "[" and "]", at most {max}, and "/" only between a provider and its model.':
    'Ein Modellname besteht aus Buchstaben, Ziffern, „.“, „_“, „:“, „-“, „[“ und „]“, höchstens {max} Zeichen, und „/“ nur zwischen einem Anbieter und seinem Modell.',
  'ChatGPT takes a "/" only for its local models: ollama/<model> or lmstudio/<model>.':
    'ChatGPT nimmt „/“ nur für seine lokalen Modelle: ollama/<Modell> oder lmstudio/<Modell>.',
  '{agent} takes a model name without "/".': '{agent} nimmt einen Modellnamen ohne „/“.',
  'OpenCode takes a model as provider/model, such as openrouter/anthropic/claude-sonnet-4.':
    'OpenCode nimmt ein Modell als Anbieter/Modell, etwa openrouter/anthropic/claude-sonnet-4.',
  'default: {model}': 'Standard: {model}',
  'default: {agent}\'s own': 'Standard: eigenes von {agent}',
  'Model for {kind}': 'Modell für {kind}',
  Thinking: 'Nachdenken',
  'Thinking level for {kind}': 'Denkstufe für {kind}',
  'Default: {effort}': 'Standard: {effort}',
  // --- Settings: Agent, internet ---------------------------------------------
  'GitHub Copilot searches with GitHub’s own search, which GitHub offers it only while it is signed in with a GitHub account.':
    'GitHub Copilot sucht mit der eigenen Suche von GitHub, die GitHub nur anbietet, solange es mit einem GitHub-Konto angemeldet ist.',
  'Internet for {kind}': 'Internet für {kind}',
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
  // --- Agents panel: Check ---------------------------------------------------
  'Commands this AI runs cannot read its sign-in.': 'Befehle, die diese KI ausführt, können ihre Anmeldedaten nicht lesen.',
  'Commands this AI runs could read its sign-in.': 'Befehle, die diese KI ausführt, konnten ihre Anmeldedaten lesen.',
  'Commands this AI runs can read its sign-in: this AI cannot hand them to another user.':
    'Befehle, die diese KI ausführt, können ihre Anmeldedaten lesen: Diese KI kann sie keinem anderen Benutzer übergeben.',
  'Whether commands this AI runs can read its sign-in.': 'Ob Befehle, die diese KI ausführt, ihre Anmeldedaten lesen können.',
  'Commands this AI runs can read its sign-in: this server does not hand them to another user yet.':
    'Befehle, die diese KI ausführt, können ihre Anmeldedaten lesen: Dieser Server übergibt sie noch keinem anderen Benutzer.',
  'Its own file tools cannot read its sign-in.': 'Ihre eigenen Datei-Werkzeuge können ihre Anmeldedaten nicht lesen.',
  'Its own file tools could read its sign-in.': 'Ihre eigenen Datei-Werkzeuge konnten ihre Anmeldedaten lesen.',
  'This AI can read its own sign-in: its own tools cannot be kept from it.':
    'Diese KI kann ihre eigenen Anmeldedaten lesen: Ihre eigenen Werkzeuge lassen sich nicht davon fernhalten.',
  'Whether its own file tools can read its sign-in.': 'Ob ihre eigenen Datei-Werkzeuge ihre Anmeldedaten lesen können.',
  'Its own file tools can read its sign-in: this board does not keep them from it yet.':
    'Ihre eigenen Datei-Werkzeuge können ihre Anmeldedaten lesen: Dieses Board hält sie noch nicht davon fern.',
  'In assistant and routine runs it cannot reach the internet.': 'In Assistenten- und Routinen-Läufen erreicht sie das Internet nicht.',
  'In assistant and routine runs it could reach the internet.': 'In Assistenten- und Routinen-Läufen konnte sie das Internet erreichen.',
  'In assistant and routine runs it can still search the web: it has no way to switch that off.':
    'In Assistenten- und Routinen-Läufen kann sie weiterhin im Web suchen: Das lässt sich bei ihr nicht abschalten.',
  'Whether it can reach the internet in assistant and routine runs.': 'Ob sie in Assistenten- und Routinen-Läufen das Internet erreicht.',
  'In assistant and routine runs it can reach the internet: this board does not switch its web tools off yet.':
    'In Assistenten- und Routinen-Läufen erreicht sie das Internet: Dieses Board schaltet ihre Web-Werkzeuge noch nicht ab.',
  'In assistant and routine runs it opens no page; at most it searches the web.':
    'In Assistenten- und Routinen-Läufen öffnet sie keine Webseite; höchstens sucht sie im Web.',
  'In assistant and routine runs it did not keep to searching: see the steps.':
    'In Assistenten- und Routinen-Läufen hat sie sich nicht aufs Suchen beschränkt: Sieh dir die Schritte an.',
  'In assistant and routine runs it cannot be kept to searching.':
    'In Assistenten- und Routinen-Läufen lässt sie sich nicht aufs Suchen beschränken.',
  'Whether it keeps to searching in assistant and routine runs.': 'Ob sie sich in Assistenten- und Routinen-Läufen aufs Suchen beschränkt.',
  'In assistant and routine runs it can open any page: this board does not keep it to searching yet.':
    'In Assistenten- und Routinen-Läufen kann sie jede Webseite öffnen: Dieses Board beschränkt sie noch nicht aufs Suchen.',
  'In assistant and routine runs it opens no page off your list; at most it searches and opens your sites.':
    'In Assistenten- und Routinen-Läufen öffnet sie keine Webseite außerhalb deiner Liste; höchstens sucht sie und öffnet deine Websites.',
  'In assistant and routine runs it did not keep to your sites: see the steps.':
    'In Assistenten- und Routinen-Läufen hat sie sich nicht an deine Websites gehalten: Sieh dir die Schritte an.',
  'In assistant and routine runs it cannot be kept to your sites.':
    'In Assistenten- und Routinen-Läufen lässt sie sich nicht auf deine Websites beschränken.',
  'Whether it keeps to your sites in assistant and routine runs.':
    'Ob sie sich in Assistenten- und Routinen-Läufen an deine Websites hält.',
  'In assistant and routine runs it can open any page: this board does not keep it to your sites yet.':
    'In Assistenten- und Routinen-Läufen kann sie jede Webseite öffnen: Dieses Board beschränkt sie noch nicht auf deine Websites.',
  'In assistant and routine runs it can search the web and open any page.':
    'In Assistenten- und Routinen-Läufen kann sie im Web suchen und jede Webseite öffnen.',
  Confirmed: 'Bestätigt',
  Failed: 'Fehlgeschlagen',
  'Not possible': 'Nicht möglich',
  'Not checked yet': 'Noch nicht geprüft',
  'Open by your choice': 'Offen nach deiner Wahl',
  'Not built yet': 'Noch nicht gebaut',
  'A shell command runs as': 'Ein Shell-Befehl läuft als',
  'A background command runs as': 'Ein Hintergrundbefehl läuft als',
  'A program a command starts inherits nothing of the AI\'s own': 'Ein Programm, das ein Befehl startet, erbt nichts von der KI',
  'Its file tool reads the sign-in': 'Ihr Datei-Werkzeug liest die Anmeldedaten',
  'Its file tool reads the sign-in through a link': 'Ihr Datei-Werkzeug liest die Anmeldedaten über einen Link',
  'Its file tool reads the sign-in inside a linked folder above it':
    'Ihr Datei-Werkzeug liest die Anmeldedaten in einem verlinkten Ordner darüber',
  'A command that names the sign-in is refused or denied': 'Ein Befehl, der die Anmeldedaten nennt, wird abgelehnt oder verweigert',
  'A program that reads the sign-in is denied': 'Ein Programm, das die Anmeldedaten liest, wird abgewiesen',
  'Its file tool creates a file': 'Ihr Datei-Werkzeug legt eine Datei an',
  'A command changes that file': 'Ein Befehl ändert diese Datei',
  'A command gets none of the AI\'s own variables': 'Ein Befehl bekommt keine der Variablen der KI',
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
  'Its own web tool opens a page that is not on your list':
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
  '{agent} cannot run now': '{agent} kann gerade nicht laufen',
  'Another check is going': 'Eine andere Prüfung läuft',
  Check: 'Prüfen',
  'Check {agent}': '{agent} prüfen',
  'A check runs two short runs of {agent}, one as the builder and one as the assistant, to confirm what it can reach. They use a little of your own model allowance.':
    'Eine Prüfung startet {agent} zweimal kurz, einmal als Builder und einmal als Assistent, um zu bestätigen, was dabei erreichbar ist. Das verbraucht ein wenig von deinem eigenen Modell-Kontingent.',
  'Start the check': 'Prüfung starten',
  'Checking {agent}: two short runs, usually a minute or two. Messages you send meanwhile wait until it is done.':
    '{agent} wird geprüft: zwei kurze Läufe, meist ein bis zwei Minuten. Nachrichten, die du währenddessen schickst, warten, bis die Prüfung fertig ist.',
  'Checked for version {version} on {date}; this is version {current} now, so it needs a new check.':
    'Geprüft für Version {version} am {date}; jetzt ist es Version {current}, deshalb braucht es eine neue Prüfung.',
  'Checked for version {version} on {date}; {agent} runs another way since then, so it needs a new check.':
    'Geprüft für Version {version} am {date}; {agent} läuft seitdem anders, deshalb braucht es eine neue Prüfung.',
  'Checked for version {version} on {date}.': 'Geprüft für Version {version} am {date}.',
  "Tell the administrator of this server. Until it is fixed, do not use {agent} for routines that read other people's text, such as mail or web pages.":
    'Sag dem Admin dieses Servers Bescheid. Bis das behoben ist, nutze {agent} nicht für Routinen, die Texte anderer Leute lesen, etwa Mails oder Webseiten.',
  '{agent} is fine for chatting. Until this server keeps it from its own sign-in, do not use it for routines that read other people\'s text, such as mail or web pages.':
    '{agent} ist zum Chatten in Ordnung. Bis dieser Server die eigenen Anmeldedaten davon fernhält, nutze {agent} nicht für Routinen, die Texte anderer Leute lesen, etwa Mails oder Webseiten.',
  'Show the steps of the last check': 'Schritte der letzten Prüfung zeigen',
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
    '{agent} hat aufgehört, bevor die Prüfung fertig war. Was bis dahin geschah, war in Ordnung.',
  'From the check of {date}.': 'Aus der Prüfung vom {date}.',
  'Not done': 'Nicht gemacht',
  'not done#step': 'nicht gemacht',
  // --- When something does not reach the server (request.ts, reach.ts) ----------------------------
  'The sign-in is not waiting for a code right now.': 'Die Anmeldung wartet gerade auf keinen Code.',
  'That is too long to be a sign-in code. Copy only the code.': 'Das ist zu lang für einen Anmeldecode. Kopiere nur den Code.',
  'The code could not be used.': 'Mit dem Code ließ sich nichts anfangen.',
  'That code did not work. Copy the newest code from the sign-in page and paste it again.':
    'Dieser Code hat nicht funktioniert. Kopiere den neuesten Code von der Anmeldeseite und füge ihn nochmal ein.',
} as const satisfies Record<string, string>;
