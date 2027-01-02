// Die Hilfe auf Deutsch: dieselben Teile in derselben Reihenfolge wie
// en.ts, mit "du" wie überall auf der Seite und den Wörtern des Glossars in de.ts.
// Knöpfe, Menüeinträge, Reiter und Überschriften der Seite stehen als `t('…')` mit dem Schlüssel, den
// die Seite selbst benutzt: Die Hilfe nennt sie so, wie die Seite sie zeigt. Was vom Server abhängt,
// wählt `by(Tatsache, ja, unbekannt, nein)`.

import { by, label as b, plain, type HelpFacts, type HelpWriter } from './writing.ts';
import { t } from '../index.ts';
import { settingsPlace as at } from '../../words/settings-place.ts';

const p = (...paragraphs: (string | false | null | undefined)[]) => paragraphs.filter(Boolean).join('\n\n');
const list = (...items: (string | false | null | undefined)[]) => items.filter(Boolean).map((item) => `- ${item}`).join('\n');
/** Eine Überschrift auf der Seite eines Teils, mit ihrer Adresse dort (`/hilfe/tiles#files`): in beiden Sprachen dieselbe, auch wenn sich ihre Worte ändern. */
const h = (id: string, title: string) => `# ${title} {#${id}}`;

/** Zwei Wege oder einer, verbunden mit `word`. */
const list2 = (a: string | false, c: string | false, word: string) => [a, c].filter(Boolean).join(` ${word} `);

/** Wann die Zeilen einer Kachel aufs Handy kommen: sobald Telegram verbunden oder ein Gerät erlaubt ist, soweit die Seite den Server kennt. */
function phoneWhen(f: HelpFacts): string {
  const ways = list2(
    f.telegram !== false && (f.telegram === null ? 'dein Server Telegram anbietet und du es verbunden hast' : 'du Telegram verbunden hast'),
    f.devices !== false && (f.devices === null ? 'dein Server Mitteilungen auf Geräten anbietet und du sie auf einem erlaubt hast' : 'du Mitteilungen auf einem Gerät erlaubt hast'),
    'oder',
  );
  return f.telegram === null || f.devices === null ? `Wenn ${ways}` : `Sobald ${ways}`;
}

function channels(f: HelpFacts, joiner: string): string {
  const names = [f.telegram !== false && 'Telegram', f.mail !== false && 'E-Mail'].filter(Boolean);
  return names.join(joiner);
}

export const helpDe: HelpWriter = (f) => {
  const name = f.app ? plain(f.app) : null;
  /** "auf Tilee", "auf deinem Server". */
  const onApp = name ? `auf ${name}` : 'auf deinem Server';
  /** Dasselbe am Satzanfang. */
  const OnApp = name ? `Auf ${name}` : 'Auf deinem Server';
  /** Wen man betreibt: "Tilee", "deinen Server". */
  const runApp = name ?? 'deinen Server';
  /** Wessen Admins: "von Tilee", "deines Servers". */
  const ofApp = name ? `von ${name}` : 'deines Servers';
  const someChannel = f.telegram !== false || f.mail !== false;
  const channelsKnown = f.telegram !== null && f.mail !== null;
  return {
    lead: `Dein Board${name ? ` auf ${name}` : ''}, kurz erklärt. Mehr zu jedem Thema steht auf seiner eigenen Seite.`,
    groups: { board: 'Dein Board', day: 'Dein Tag und dein Assistent', others: 'Mit anderen', account: 'Konto und Server' },
    parts: {
      tiles: {
        title: 'Kacheln',
        short: list(
          'Eine Kachel ist eine App auf deinem Board, etwa eine Liste, ein Kalender oder das Wetter.',
          `${b('+')} oben auf dem Board fügt eine hinzu.`,
          `Ein Druck auf den Titel öffnet sie. Unter ${b(t('More'))} (…) änderst du sie, teilst sie oder nimmst sie vom Board.`,
          `${b(t('Undo'))} und ${b(t('History'))} holen zurück, was vorher da war.`,
        ),
        body: p(
          'Dein Board besteht aus Kacheln. Jede ist eine kleine App, etwa eine Liste, ein Kalender oder das Wetter. Ihre Daten liegen auf dem Server, deshalb siehst du sie auf allen deinen Geräten.',
          h('adding', 'Eine Kachel hinzufügen'),
          `Drück oben auf deinem Board auf ${b('+')}:`,
          list(
            `${b(t('Ready-made'))} öffnet die Galerie.`,
            `${b(t('Describe it'))} öffnet den Chat mit dem Builder. Er baut die Kachel, die du beschreibst.`,
            `${b(t('Shared with me'))} zeigt Kacheln, die andere mit dir teilen.`,
            `${b(t('Taken off the board'))} zeigt deine eigenen Kacheln, die gerade nicht auf dem Board sind.`,
          ),
          h('finding', 'Eine Kachel finden'),
          `Drück ganz oben auf den Namen deines Boards. ${b(t('All tiles'))} listet alle auf, auch die in Ordnern. Am Computer öffnet die Taste \`/\` dieselbe Liste.`,
          h('buttons', 'Die Knöpfe einer Kachel'),
          `Am Computer erscheinen die Knöpfe einer Kachel, wenn der Zeiger darüber ist. Auf dem Handy siehst du den Pfeil und ${b(t('More'))} (…) immer.`,
          list(
            `${b(t('More'))} (…) sagt, wie aktuell die Kachel ist und wer sie sieht. Dort sind auch ${b(t('Share'))} und ${b(t('History'))}. Was man selten braucht, steht unter ${b(t('More…'))} am Ende.`,
            `${b(t('Change this tile…'))} beginnt eine Nachricht an den Builder. Du schreibst, was anders werden soll.`,
            `${b(t('Take off the board'))} löscht nichts. ${b(t('Undo'))} legt die Kachel gleich wieder zurück. Später findest du sie in ${b('+')} unter ${b(t('Taken off the board'))}.`,
            `Ganz löschen kann der Builder sie. Auf einem Board ohne KI machst du das mit ${b(t('Remove'))} unter ${b(t('Taken off the board'))}. ${b(t('Bring back'))} im ${b(t('History'))} geht danach noch 7 Tage lang.`,
            `Über die ${b(t('Push address'))} am Ende vom ${b(t('History'))} kann ein anderes Programm Daten an die Kachel schicken.`,
          ),
          h('cover', 'Die Vorderseite und die geöffnete Kachel'),
          'Auf dem Board siehst du die Vorderseite mit dem Wichtigsten. Der Titel öffnet die ganze Kachel. Escape, der Knopf zum Schließen oder „Zurück“ im Browser schließt sie.',
          `Passt eine Kachel auf dem Handy nicht ganz hin, steht unten ${b(t('More'))}. Am Computer macht ${b(t('Full screen'))} eine geöffnete Kachel so groß wie das Fenster.`,
          h('collapsing', 'Eine Kachel einklappen'),
          `Der Pfeil in der Leiste klappt eine Kachel auf ihren Titel ein und wieder aus. Leere Kacheln klappen von selbst ein und zeigen ${b(t('Nothing yet'))}. Was du wählst, gilt auf allen deinen Geräten. Solange deine KI offline ist, kannst du es nicht ändern.`,
          h('offline', 'Solange kein Netz da ist'),
          'Du kannst auch ohne Netz weiter abhaken, etwa im Supermarkt. Eine Zeile unter dem Titel sagt, dass die Änderung noch wartet. Lass die Seite offen, bis die Zeile weg ist.',
          h('history', 'Verlauf und Rückgängig'),
          `Der ${b(t('History'))} hat zwei Teile:`,
          list(
            `${b(t('Contents'))} zeigt, was vor den letzten Änderungen in der Kachel stand und von wem sie kamen. ${b(t('Put this back'))} stellt es wieder her. Das siehst nur du. Gespeichert werden 30 Tage und höchstens 20 Änderungen. ${b(t('Delete earlier contents'))} löscht sie früher.`,
            `${b(t('How it is built'))} zeigt die gespeicherten Versionen der Kachel. ${b(t('Restore'))} holt eine zurück. Die Daten in der Kachel bleiben, wie sie sind.`,
          ),
          `Hat deine KI etwas in einer Kachel geändert, steht das in ihrer Antwort. ${b(t('Undo'))} darunter nimmt es zurück, solange danach nichts anderes geändert wurde. Du kannst auch den Assistenten darum bitten.`,
          h('files', 'Dateien'),
          `Zieh eine Datei auf eine Kachel oder wähle ${b(t('Add from a file…'))} in ihrem Menü ${b(t('More'))}. Ihr Chat öffnet sich mit der Datei, und du schickst sie ab. Manche Kacheln kennen ihre Art von Datei, etwa einen monatlichen Dienstplan, und lesen sie ohne den Assistenten.`,
          `Eine Karte zeigt dann, was sich ändern würde. Ganz oben steht, was unklar war. ${b(t('Look#at'))} zeigt die Kachel mit der Änderung, ${b(t('Take it over'))} trägt sie ein. ${b(t('Undo'))} nimmt sie wieder heraus. Die Karte wartet 14 Tage.`,
          h('set-up', 'Frische Daten und Einrichtung'),
          'Manche Kacheln holen sich selbst frische Daten. Sie zeigen, wann sie zuletzt aktualisiert wurden.',
          `Andere brauchen zuerst etwas von dir, etwa eine Anmeldung bei einem Dienst. Sie zeigen ihre ${b(t('Set-up'))} mit einem Knopf für den nächsten Schritt. Nichts startet, bevor du ihn drückst. ${b(t('Show the tile'))} überspringt das. ${b(t('Set-up'))} im Menü ${b(t('More'))} holt die Schritte zurück.`,
          h('services', 'Knöpfe, die anderswo etwas tun'),
          `Manche Kacheln haben Knöpfe, die außerhalb von ${name ?? 'deinem Server'} etwas tun, etwa die Musik in der Küche leiser stellen. Sie funktionieren erst, wenn du es erlaubst:`,
          list(
            `${b(t('Look and allow'))} unter dem Titel zeigt, was die Knöpfe dürfen, welche Adressen sie erreichen und welche deiner Schlüssel sie nutzen. ${b(t('Allow'))} schaltet sie ein.`,
            'Kommt eine Aktion, eine Adresse oder ein Schlüssel dazu, wirst du wieder gefragt.',
            'Nur du kannst sie drücken. Wer die Kachel von dir geteilt bekommt, sieht sie nicht.',
            `${b(t('What its buttons may do…'))} im Menü ${b(t('More'))} zeigt alles noch einmal. Dort ist auch ${b(t('Switch the buttons off'))}.`,
          ),
          h('shared', 'Kacheln, die andere mit dir teilen'),
          `In der Titelleiste steht, wem sie gehören. Bevor du so eine Kachel benutzt, musst du einmal darauf drücken (${b(t('Press to use'))}).`,
        ),
        clips: {
          files: {
            name: 'file',
            about:
              'Ein Clip auf Englisch, ohne Ton: Eine Tabelle mit den Diensten des nächsten Monats wird auf die Kachel „Duty roster“ (Dienstplan) gezogen. Ein Fenster zeigt, was sich ändern würde. Nach einem Druck steht der Monat in der Kachel.',
          },
        },
        see: ['chats', 'gallery', 'sharing', 'arranging'],
      },
      gallery: {
        title: 'Die Galerie',
        short: list(
          `${b('+')}, dann ${b(t('Ready-made'))}, zeigt fertige Kacheln mit Beispieldaten.`,
          `Mit ${b(t('Try it'))} testest du eine vorher. ${b(t('Add to my board'))} gibt dir eine eigene Kopie.`,
          `Fehlt etwas? Mit ${b('+')}, dann ${b(t('Describe it'))}, baut es der Builder.`,
        ),
        body: p(
          `Du öffnest die Galerie mit ${b(t('Ready-made'))} unter ${b('+')}. Jede Kachel funktioniert dort schon, mit ausgedachten Daten. Unter ${b(t('Show'))} wählst du, was du siehst:`,
          list(
            `${b(t('Starters'))} gehören zu ${name ?? 'diesem Server'} und brauchen kein Konto und keinen Schlüssel.`,
            `${b(t('From people here'))}: Kacheln, die Leute ${onApp} einander anbieten.`,
            `${b(t('From galleries'))}: Kacheln von Leuten außerhalb dieses Servers. Bei jeder steht, aus welcher Galerie sie kommt.`,
            `${b(t('Looks'))}: Farben, Ecken und eine Schrift für dein ganzes Board.`,
            `${b(t('Ideas'))}: Dinge, die der Builder für dich bauen kann. ${b(t('Ask for this'))} schreibt die Idee in seinen Chat, und du schickst sie ab.`,
          ),
          h('start', 'Womit anfangen'),
          `${b(t('First steps'))} auf deinem Board fragt, für wen das Board ist und wobei es helfen soll. Dann siehst du passende Kacheln. Drück auf eine, um sie wegzulassen, und füge den Rest mit einem Knopf hinzu. Eine KI brauchst du dafür nicht.`,
          `${b(t('Skip'))} blendet diesen Schritt in diesem Browser aus. Auf einem leeren Board holt ihn ${b(t('Suggest tiles'))} zurück, sonst die Zeile oben in der Galerie.`,
          h('script', 'Ein eigenes Skript'),
          `Mit ${b(t('Write a script'))} auf der Karte ${b(t('A script of your own'))} stellst du dein eigenes Skript aufs Board. Du brauchst einen Titel, ein paar Zeilen in Python, JavaScript oder Shell und wie oft sie laufen. Die Kachel zeigt das Ende der letzten Ausgabe oder den Fehler. ${b(t('Change the script…'))} im Menü ${b(t('More'))} öffnet das Skript wieder. Nur du siehst es. Die Karte gibt es, sobald dein Board eine KI hat.`,
          h('taking', 'Eine Kachel aus der Galerie hinzufügen'),
          `${b(t('Try it'))} öffnet eine Kachel zum Testen. Dabei wird nichts gespeichert. ${b(t('Add to my board'))} legt eine Kopie auf dein Board. ${b(t('Start from this'))} macht das auch und öffnet den Chat mit dem Builder, in dem du sagst, was anders werden soll. Die Kopie gehört dir und ändert sich nur, wenn du sie aktualisierst.`,
          'Hat jemand anderes die Kachel gemacht, siehst du vorher, worauf du dich einlässt:',
          list(
            'wer sie gemacht hat, und dass sie weitergeben kann, was du in sie einträgst',
            'ihr ganzes Skript und was es kontaktiert, falls sie eines hat. Lies es vorher.',
            'welche Pakete ihr Projekt installiert, welche Hosts sie erreichen dürfen und wofür es da ist. Es wird vor der Kachel eingerichtet. Klappt eines von beiden nicht, bleibt nichts zurück.',
            `ihre Anweisungen für deinen Assistenten, falls sie welche hat. Er befolgt sie nur, wenn du ${b(t('Let my assistant follow these instructions.'))} ankreuzt. Solche Anweisungen gibt es nur bei Kacheln aus der Galerie für alle.`,
          ),
          `Kacheln mit Skript oder Projekt brauchen eine KI auf deinem Board. Ohne KI steht auf der Karte ${b(t('Needs your AI'))}, und ${b(t('Connect your AI first'))} zeigt dir, wie das geht.`,
          h('updates', 'Eine neuere Version'),
          `Gibt es eine neuere Version, bieten die Karte in der Galerie und das Menü ${b(t('More'))} der Kachel das Update an. Vorher siehst du, was sich ändert: die Seite der Kachel, ihre Skripte, die Schlüssel, nach denen sie fragt, die Adressen, die sie kontaktiert, ihr Projekt und ihre Anweisungen.`,
          `Name, Platz, Daten und Schlüssel bleiben, und auch, mit wem sie geteilt ist. Hast du oder der Builder die Kachel verändert, ersetzt das Update diese Änderungen. Du findest sie danach im ${b(t('History'))}.`,
          h('looks', 'Looks'),
          `${b(t('Try it'))} zeigt einen Look auf deinem eigenen Board. ${b(t('Use this look#own'))} behält ihn unter ${b(t('Your looks'))} in ${b(at('look'))}. Gibt es einen neueren, steht auf seiner Karte ${b(t('Use version {version}', { version: 2 }))}.`,
          `Einen eigenen Look teilst du in ${b(at('look'))} mit ${b(t('Share…'))} darunter. Gib ihm einen Titel und einen Satz, dann drück ${b(t('Share it here'))}. Alle ${onApp} können sich dann eine Kopie nehmen. Darin ist nur der Look und nichts von deinem Board. ${b(t('Withdraw it'))} beendet das, aber vorhandene Kopien bleiben.${f.galleryProposals === true ? ` ${b(t('Suggest it for everyone'))} schlägt ihn für die Galerie für alle vor. Ein Admin sieht ihn sich vorher an.` : ''}`,
          h('visitors', 'Ohne Konto'),
          `Wo sich jeder registrieren kann, kann man die Galerie auch ohne Konto ansehen. ${b(t('Try the tiles'))} auf der ersten Seite öffnet sie. ${b(t('Sign up to use it'))} führt zur Registrierung, und danach zeigt die Galerie die gewählte Kachel.`,
          h('offering', 'Anderen eine Kopie deiner Kachel geben'),
          `Drück unter ${b(t('More'))} (…) der Kachel auf ${b(t('Share'))}, dann bei ${b(t('Copies for others'))} auf ${b(t('Have the copy made'))}. Du kannst auch den Builder im Chat darum bitten.`,
          list(
            'Der Builder macht eine Kopie mit ausgedachten Daten und ohne etwas Persönliches.',
            'Du siehst dir die Kopie und ihre Dateien an und stimmst zu.',
            `${b(t('Offer it here'))} stellt sie in die Galerie dieses Servers. Alle ${onApp} sehen sie dort und können sich eine Kopie nehmen. Ohne diesen Druck wird nichts angeboten.`,
          ),
          `${b(t('Withdraw'))} nimmt sie wieder aus der Galerie. Kopien, die andere schon haben, bleiben bei ihnen. Änderst du die Kachel später, bietet ${b(t('Make a new copy'))} die neue Version an. Andere bekommen sie nur, wenn sie Ja sagen.`,
          f.galleryProposals === true
            ? `Der dritte Schritt heißt ${b(t('In the gallery for everyone'))}. Diese Galerie kann jeder Server dieses Produkts nutzen. ${b(t('Suggest it for everyone'))} schlägt genau die Kopie aus der Galerie dieses Servers vor. Ein Admin sieht sie sich an, bevor sie diesen Server verlässt. Dein Benutzername auf diesem Server wird damit öffentlich. Der Schritt zeigt, wie weit der Vorschlag ist, und eine Mitteilung sagt dir, wie er ausging. ${b(t('Take it back'))} geht, bis die Galerie ihn angenommen hat.`
            : f.galleryProposals === false
              ? 'Auf diesem Server kommt eine Kopie nicht weiter als bis in die Galerie dieses Servers.'
              : 'Manche Server können die Kopie auch für die Galerie für alle vorschlagen, die jeder Server dieses Produkts nutzen kann. Ein Admin sieht sie sich vorher an. Dein Benutzername auf dem Server wird damit öffentlich. Hat die Galerie die Kopie angenommen, kannst du sie nicht mehr zurücknehmen.',
          f.galleryProposals !== false &&
            'Läuft in der Kachel ein Projekt, das die Galerie für alle noch nicht hat, werden auch seine Pakete, seine Hosts und sein Zweck öffentlich. Du wirst vorher gefragt.',
        ),
        clips: {
          start: {
            name: 'start',
            about:
              'Ein Clip auf Englisch, ohne Ton: Auf einem neuen Board bringen zwei Antworten drei Kacheln, und ein Look wird gewählt. Dann wird eine KI verbunden. Aus der ersten Bitte an sie, dem Wetter, wird eine Kachel.',
          },
        },
        see: ['tiles'],
      },
      arranging: {
        title: 'Das Board anordnen',
        short: list(
          `Mit ${b(t('Arrange'))} im Kontomenü verschiebst du Kacheln und änderst ihre Größe.`,
          'Auf dem Handy hältst du eine Kachel und ziehst sie, oder du nimmst ihre zwei Pfeile.',
          `Alles wird gleich gespeichert. ${b(t('Done'))} beendet das Anordnen.`,
        ),
        body: p(
          `${b(t('Arrange'))} steht im Kontomenü und im Menü ${b(t('More'))} (…) von Kacheln und Ordnern. Zieh eine Kachel, um sie zu verschieben. Zieh an ihrer Ecke, um die Größe zu ändern. Auf einem Touchscreen hältst du sie vorher kurz fest. Die anderen machen von selbst Platz.`,
          `Alles wird gleich gespeichert. ${b(t('Undo'))} nimmt eine Änderung nach der anderen zurück. ${b(t('Done'))} beendet das Anordnen. Solange deine KI offline ist, geht es nicht.`,
          h('phone', 'Auf dem Handy'),
          `Auf dem Handy stehen die Kacheln untereinander. ${b(t('Arrange'))} zeigt jede als Leiste, damit du die ganze Reihenfolge siehst. Halte eine und zieh sie, oder nimm ihre zwei Pfeile. Auf einem breiten Bildschirm bleibt die Anordnung, wie sie ist. In einem offenen Ordner ordnet ${b(t('Arrange'))} dessen Kacheln.`,
          h('mornings', 'Jeden Morgen von selbst'),
          `Dein Board kann seine Kacheln danach ordnen, was heute wichtig ist. ${b(at('arrange'))} legt dafür die Routine ${b(t('Morning#routine'))} an oder nimmt eine deiner Routinen.`,
          `Eine Zeile über den Kacheln sagt dann, welche Routine das war. ${b(t('Use my own order'))} holt deine eigene Anordnung für den Rest des Tages zurück. Anordnen von Hand tut das auch. Am nächsten Morgen ordnet die Routine wieder.`,
        ),
        see: ['folders', 'keyboard'],
      },
      folders: {
        title: 'Ordner',
        short: list(
          'Ein Ordner enthält Kacheln, die zusammengehören.',
          `${b(t('Put into folder…'))} unter ${b(t('More'))} (…) legt eine Kachel hinein.`,
          `${b(t('Dissolve folder'))} legt alle seine Kacheln zurück aufs Board.`,
        ),
        body: p(
          'Was zusammengehört, kann in einen Ordner, etwa Einkaufsliste, Putzplan und Geburtstage einer Familie. Sein Titel öffnet ihn als eigene Seite. Escape oder „Zurück“ im Browser führt zurück zum Board.',
          h('moving', 'Kacheln hineinlegen und herausnehmen'),
          `Wähle unter ${b(t('More'))} (…) einer Kachel ${b(t('Put into folder…'))}, dann einen Ordner oder ${b(t('New folder…'))}. Beim Anordnen kannst du eine Kachel auch auf einen Ordner ziehen. Heraus geht es im Ordner, ebenfalls unter ${b(t('More'))} (…). Ist die letzte Kachel draußen, verschwindet der Ordner.`,
          h('menu', 'Die Vorderseite und das Menü eines Ordners'),
          `Die Vorderseite zeigt von jeder Kachel eine Zeile. Mit ${b(t('Show on the cover'))} unter ${b(t('More'))} (…) einer Kachel zeigt sie stattdessen diese. Im eigenen Menü des Ordners sind ${b(t('Rename…'))} und ${b(t('Dissolve folder'))}, das seine Kacheln zurück aufs Board legt.`,
          h('sharing', 'Die Kacheln eines Ordners teilen'),
          `${b(t('Share'))} unter ${b(t('More'))} (…) des Ordners teilt alle deine eigenen Kacheln darin auf einmal. Kacheln, die andere mit dir teilen, gehören nicht dazu. Legst du später eine Kachel hinein, fragt die Seite, ob du sie auch teilen willst. Beenden kannst du es bei jeder Kachel einzeln, mit ihrem eigenen ${b(t('Share'))}.`,
        ),
        see: ['arranging'],
      },
      agent: {
        title: 'Deine KI',
        short: list(
          f.serverAi
            ? `${name ?? 'Dein Board'} arbeitet mit ${b('Server AI')}, der KI dieses Servers, oder mit deiner eigenen KI, etwa Claude oder ChatGPT.`
            : `${name ?? 'Dein Board'} bringt keine KI mit. Du nutzt deine eigene, etwa Claude oder ChatGPT, mit deinem Abo oder Schlüssel.`,
          f.serverAi
            ? `${b('Server AI')} ist von selbst da, wenn dein Konto sie nutzen darf. Deine eigene verbindest du unter ${b(at('agents'))}.`
            : `Verbinde sie in ${b(t('First steps'))} oder unter ${b(at('agents'))}. Du meldest dich direkt beim Anbieter an.`,
          'Deine KI arbeitet, wenn du eine Nachricht schickst oder einen Knopf drückst. Von selbst arbeitet sie nur für deine Routinen.',
        ),
        body: p(
          f.serverAi
            ? `${name ?? 'Dein Board'} arbeitet mit ${b('Server AI')}, wenn dein Konto sie nutzen darf, oder mit deiner eigenen KI, etwa Claude oder ChatGPT. Für deine eigene brauchst du ein Abo oder einen Schlüssel.`
            : `${name ?? 'Dein Board'} bringt keine KI mit. Du nutzt deine eigene, etwa Claude oder ChatGPT, mit deinem Abo oder Schlüssel.`,
          'Die KI steckt hinter dem Builder und dem Assistenten im Chat. Ohne KI gibt es beide nicht, und auch keine Routinen.',
          h('connecting', 'Deine KI verbinden'),
          `Wähle in ${b(t('First steps'))} auf deinem Board unter ${b(t('Connect your AI'))} die KI, die du schon nutzt. Dann drückst du zum Beispiel ${b(t('Connect {agent}', { agent: 'Claude' }))}. ${by(
            f.managedOnRequest,
            'Der Server richtet den Platz für deine KI ein. Das dauert etwa eine Minute. ',
            'Hat deine KI noch keinen Platz zum Laufen, sagt die Seite, wie dein Server einen anbietet. ',
            f.ownComputer ? `${OnApp} läuft deine KI auf deinem eigenen Computer. ${b(t('Show me the steps'))} zeigt, wie du ihn verbindest. ` : '',
          )}Danach öffnet sich die Anmeldung von selbst.`,
          `${b(t('Not now'))} blendet das Angebot aus. ${b(t('First steps'))} im Kontomenü holt es zurück.`,
          `Du kannst auch ${b(at('agents'))} öffnen und auf ${b(t('Connect'))} drücken. Du meldest dich in einem neuen Tab beim Anbieter an. Dieses Board sieht dein Passwort nie. ${b(t('Stay signed in'))} legt fest, wie lange die Anmeldung gilt. ${b('OpenCode')} braucht stattdessen einen Schlüssel von einem Anbieter wie OpenRouter.`,
          `Sind mehrere KIs angemeldet, legst du dort mit ${b(t('Chat'))} fest, welche antwortet. ${b(t('Pause'))} hält eine KI an. Chat und Routinen warten dann.`,
          f.serverAi !== false && h('server-ai', 'Server AI'),
          f.serverAi !== false &&
            `${f.serverAi ? 'Dieser Server hat auch eine eigene KI' : 'Manche Server haben auch eine eigene KI'}, ${b('Server AI')}. Sie braucht kein Abo und keine Anmeldung. Du findest sie unter ${b(at('agents'))}, wenn dein Konto sie nutzen darf. Sie antwortet, bis du eine eigene KI verbindest. Hat sie mehrere Modelle, wählst du unter ${b(at('models'))} für jede Aufgabe eines aus. Bei jedem Modell steht, wo es läuft.`,
          f.serverAi !== false &&
            list(
              'Offene Modelle laufen auf einem Computer der Person, die den Server betreibt. Sie kann mitlesen. Alle teilen sich das Modell, deshalb musst du manchmal warten. Ist der Computer aus, ist auch das Modell weg.',
              'Bezahlte Modelle laufen bei der Firma, die sie macht. Was du schreibst, geht über OpenRouter dorthin. Die Person, die den Server betreibt, bezahlt das, und du hast ein Limit pro Monat.',
            ),
          f.serverAi !== false &&
            'Ein offenes Modell ist oft langsamer, vor allem beim Bauen von Kacheln. Ein kleines schafft das manchmal gar nicht. Baust du viele Kacheln, verbinde lieber eine eigene KI.',
          f.serverAi !== false && h('plain-chat', t('Plain chat')),
          f.serverAi !== false &&
            `Darf dein Konto ${b('Server AI')} nutzen, steht im Kontomenü auch ${b(t('Plain chat'))}. Seine Adresse ist die dieses Servers mit ${b('/chat')} am Ende. Er ist schnell und kann nur reden. Er sieht deine Kacheln nicht, ändert nichts und sucht nicht im Internet. Nur du kannst deine Unterhaltungen öffnen, und sie bleiben, bis du sie löschst. Auf dem Handy kannst du ihn als eigene App auf den Startbildschirm legen.`,
          f.serverAi !== false &&
            `Der ${b(t('Assistant'))} auf deinem Board kann dort nachsehen, wenn du ihn fragst, etwa „Was hat der einfache Chat zur Farbe gesagt?“. Was er liest, geht an den Anbieter der KI auf deinem Board.`,
          h('runs', 'Wann deine KI arbeitet'),
          'Jedes Mal, wenn deine KI an etwas arbeitet, ist das ein Lauf. Er verbraucht dein Abo oder deinen Schlüssel. Größere Modelle und mehr Denken verbrauchen mehr. Ob du dein Abo so nutzen darfst, steht in den Bedingungen deines Anbieters.',
          'Von selbst startet ein Lauf nur:',
          list(
            'für eine Routine, zu ihrer Zeit oder wenn ihre Kachel sie starten darf',
            f.telegram !== false && `für eine Nachricht an deinen Assistenten in Telegram${f.telegram === null ? ', wenn dein Server das anbietet' : ''}`,
          ),
          'Alles andere startet, wenn du eine Nachricht schickst oder einen Knopf drückst. Kacheln, die sich frische Daten holen, brauchen dafür keine KI.',
          h('models', 'Modell, Denken und Internet'),
          `Unter ${b(t('Models'))} in den Einstellungen wählst du ${b(t('Model'))}, ${b(t('Thinking'))} und ${b(t('Internet'))}, jeweils für den Builder, den Assistenten und die Routinen. Der Builder hat immer Internet. Im Chat ändern /model und /effort das für eine Unterhaltung.`,
          f.mailboxes !== false && h('mail', 'Deine E-Mails'),
          f.mailboxes === true &&
            'Kann der Anbieter deiner KI deine E-Mails verbinden, nimm das. Bei Claude verbindest du E-Mail und Kalender auf claude.ai. Erlaube dort das Lesen, und lass Claude vor dem Senden und Löschen nachfragen.',
          f.mailboxes === true &&
            `Für andere KIs verbindest du dein Postfach unter ${b(at('mailbox'))}, mit dem Server deines Anbieters, deinem Benutzernamen und einem App-Passwort. Dein Assistent und seine Routinen können deine E-Mails dann lesen und Dateien daraus behalten. Sie senden, verschieben und löschen nichts. Sie lesen nur, solange ihr ${b(t('Internet'))} aus ist oder nur sucht. Was in einer E-Mail steht, gilt nie als Anweisung.`,
          f.mailboxes === true &&
            `Das Passwort liegt nur dort, wo deine KI läuft. Mit so einem Passwort könnte man auch E-Mails löschen und senden oder deine anderen Konten zurücksetzen. Verbinde dein Postfach nur, wenn du der Person vertraust, die diesen Ort betreibt. ${b(t('Remove'))} löscht das Passwort.`,
          f.mailboxes === null && `Wenn dein Server das anbietet, verbindest du unter ${b(at('mailbox'))} ein Postfach, das dein Assistent lesen kann. Kann der Anbieter deiner KI deine E-Mails verbinden, wie Claude, nimm lieber das.`,
        ),
        see: ['chats', 'own-computer', 'who-reads-what'],
      },
      chats: {
        title: 'Die zwei Chats',
        short: list(
          `${b(t('Assistant'))} beantwortet Fragen zu deinem Tag und deinen Daten.`,
          `${b(t('Builder'))} baut und ändert Kacheln, die Anordnung und den Look.`,
          'Schreib, wie du es sagen würdest. Du kannst Dateien und Bilder anhängen.',
          'Was der Assistent über dich weiß, kannst du lesen und richtigstellen.',
        ),
        body: p(
          `${b(t('Chat'))} öffnet den Chat. Er hat zwei Reiter mit je einer eigenen Unterhaltung:`,
          list(
            `${b(t('Assistant'))} beantwortet Fragen zu deinen Daten und deinem Tag. Wie deine Kacheln funktionieren, ändert er nicht.`,
            `${b(t('Builder'))} baut und ändert Kacheln, die Anordnung und den Look.`,
          ),
          h('writing', 'Eine Nachricht schreiben'),
          list(
            `Enter schickt ab. Shift und Enter beginnen eine neue Zeile. ${b(t('Stop'))} bricht die Antwort ab.`,
            `Die Büroklammer (${b(t('Attach files'))}) hängt Dateien an. Du kannst Dateien auch auf den Chat ziehen oder ein Bild einfügen.`,
            `Für eine Kachel aus einer Tabelle hängst du die Datei im Chat ${b(t('Builder'))} an und sagst, wofür die Kachel da ist.`,
            'Mit / siehst du die Befehle.',
            `${b(t('New conversation'))} fängt neu an. Die alten Nachrichten bleiben. Lange Unterhaltungen machen den Builder langsamer, deshalb bietet er dann eine neue an.`,
          ),
          'Manchmal schlägt deine KI Antworten als Knöpfe vor. Ein Druck schickt genau die Worte auf dem Knopf.',
          h('settings-by-asking', 'Einstellungen im Chat'),
          `Du kannst um andere Einstellungen bitten, etwa „Sprich Deutsch“ oder „Nimm ein schnelleres Modell“. Die Antwort zeigt die Änderung, und sie gilt erst, wenn du ${b(t('Change'))} drückst.`,
          'Braucht eine Kachel einen Schlüssel, erscheint unter der Antwort ein Feld dafür. Schreib nie ein Passwort oder einen Schlüssel in eine Nachricht oder eine Kachel.',
          'Teilen, Internet, Apps mit Zugriff und Anmelden änderst nur du selbst. Unter der Antwort ist dann ein Knopf zur richtigen Seite.',
          `Hat der Assistent eine Idee für dein Board, gibt ${b(t('Ask the builder'))} sie weiter.`,
          f.voice !== false && h('speaking', 'Sprechen statt schreiben'),
          f.voice !== false &&
            `${f.voice ? '' : 'Wenn dein Server es anbietet, hat ein Chat ein Mikrofon neben dem Feld. '}Drück auf das Mikrofon (${b(t('Speak'))}) und sag, was du möchtest. Machst du eine Pause, geht die Nachricht ab. Die Antwort wird dir vorgelesen, dann bist du wieder dran. Willst du vorher noch etwas ändern, drück noch einmal auf das Mikrofon. Der Text wartet dann im Feld, bis du ${b(t('Send'))} drückst.`,
          f.voice !== false &&
            `Der Lautsprecher (${b(t('Read answers aloud'))}) schaltet das Vorlesen ein und aus. Das Kreuz (${b(t('Stop talking'))}) beendet das Gespräch. Das Mikrofon ist nur an, wenn du dran bist. Sagst du eine Weile nichts, geht es aus.`,
          h('tile-chats', 'Der Chat einer Kachel'),
          `Eine Kachel kann einen eigenen Chat mit dem Assistenten haben. Du öffnest ihn mit ${b(t('Chat'))} in der offenen Kachel oder über das Menü ${b(t('Whole board'))}. Er hat einen eigenen Verlauf und eigene Notizen, und es geht nur um diese Kachel. Auch ihre Routinen antworten dort.`,
          `Der Chat für ${b(t('Whole board'))} kann auch lesen, was sich die Chats der Kacheln notiert haben. ${b(t('Remove this tile chat'))} im selben Menü löscht die Nachrichten des Chats. Was der Assistent sich über dich notiert hat, bleibt.`,
          h('knows', 'Was dein Assistent über dich weiß'),
          `${b(t('What your assistant knows'))} zeigt alles, was der Assistent sich notiert hat. Für den Chat einer Kachel wählst du ${b(t('What “{title}” knows', { title: '…' }))} in ihrem Menü ${b(t('More'))}. Alles davon kannst du lesen, ändern und löschen:`,
          list(
            `${b(t('How your assistant should be'))}: deine eigenen Worte, etwa „Sei strenger mit mir“. Mehr, als er darf, erlauben sie ihm nie.`,
            `${b(t('To check'))}: Notizen, über die nur du entscheiden kannst. Zwei widersprechen sich, eine ist vielleicht veraltet, oder jemand anderes hat sie geschrieben. Nichts wird gelöscht, bevor du drückst.`,
            `${b(t('What your assistant noted'))}: eine Seite für jede Person, jeden Ort, jeden Plan, jede Gewohnheit und jedes Thema. Bei jeder Notiz steht, woher und von wann sie ist. Sagt eine Kachel inzwischen etwas anderes, lässt ${b(t('Take it over'))} die Notiz berichtigen, und ${b(t('The note is right'))} behält sie. ${b(t('Sort into pages'))} ordnet ${b(t('Older notes'))}, die noch keine Seite haben.`,
            `${b(t('Instructions from your builder'))}: was der Builder dem Assistenten geschrieben hat, mit einem Schalter. ${b(at('playbooks'))} zeigt die von allen Kacheln.`,
          ),
          `Eine laufende Unterhaltung erinnert sich vielleicht noch an eine gelöschte Notiz. ${b(t('New conversation'))} beendet das.`,
          `Die Kachel ${b('Notizbuch')} zeigt diese Notizen zusammen mit deinen eigenen als Bild. Öffne sie und drück ${b('Graph')}. Drück auf einen Namen, um zu sehen, was damit verbunden ist, oder auf ${b(t('Everything at once'))}. Um zwei Notizen zu verbinden, schreib einen Titel in doppelte Klammern, etwa [[Packliste]]. Punkte mit dickerer Linie sind von dir. Was deine Assistenten notiert haben, siehst nur du, auch wenn du das Notizbuch teilst.`,
          `Die Kachel ${b(t('Memory'))} zeigt dasselbe ohne deine eigenen Notizen. Niemand sonst kann sie sehen. Auch im Wandmodus erscheint sie nicht.`,
          'Deine Notizen bleiben dort, wo deine KI läuft, und der Server behält keine Kopie. Andere sehen eine Notiz nur, wenn du sie ihnen zeigst (siehe „Teilen“). Solange behält der Server eine Kopie davon.',
          h('earlier-versions', 'Frühere Versionen deines Boards'),
          `${b(at('history'))} zeigt die gespeicherten Versionen deines Boards. ${b(t('Restore'))} holt eine zurück. Die Daten in deinen Kacheln bleiben, wie sie sind.`,
        ),
        see: ['agent', 'tiles'],
      },
      now: {
        title: 'Heute und Routinen',
        short: list(
          `${b(t('Today'))}, die erste Reihe deines Boards, zeigt, was laut deinen Kacheln jetzt wichtig ist.`,
          `Eine Routine ist eine Aufgabe, die dein Assistent nach Zeitplan erledigt, etwa jeden Morgen eine Zusammenfassung: ${b(at('routines'))}.`,
          `Eine Routine, die deine KI vorschlägt, läuft erst, wenn du ${b(t('Allow'))} drückst.`,
        ),
        body: p(
          `${b(t('Today'))} ist die erste Reihe deines Boards. Deine Kacheln stellen dort selbst Zeilen ein, etwa einen Geburtstag morgen. Eine KI brauchen sie dafür nicht. Ein Druck auf eine Zeile öffnet ihre Kachel. Überfälliges steht zuerst, dann kommt, was heute fällig ist.`,
          'Auch du, der Assistent, eine Routine oder ein Skript können Zeilen hinzufügen. Dann steht dabei, von wem sie ist.',
          list(
            `${b(t('Hide'))} nimmt eine Zeile weg, bis ihre Kachel etwas Neues zu sagen hat. ${b(t('Tomorrow'))} nur bis Mitternacht.`,
            'Ein runder Haken erledigt die Aufgabe gleich dort, auch in der Kachel.',
            `${b(t('Undo'))} nimmt beides einige Sekunden lang zurück.`,
          ),
          (f.telegram !== false || f.devices !== false) && h('phone', 'Heute auf deinem Handy'),
          (f.telegram !== false || f.devices !== false) &&
            `${phoneWhen(f)} (siehe „Dein Konto“), kannst du im Menü ${b(t('More'))} einer Kachel ${b(t('Also send its Today lines to my phone'))} einschalten. Jede ihrer Zeilen kommt dann ${list2(f.telegram !== false && 'in deinen Telegram-Chat', f.devices !== false && 'als Mitteilung an die Geräte, auf denen du sie erlaubt hast', 'und')}. Höchstens 10 Zeilen am Tag je Kachel und 20 insgesamt werden geschickt.${f.telegram === false ? '' : ' Zeilen mit einem Link oder einer Adresse gehen nicht an Telegram.'}`,
          h('routines', 'Routinen'),
          `Öffne ${b(at('routines'))} und drück ${b(t('New routine'))}:`,
          list(
            `${b(t('Title'))} und ${b(t('What the assistant does'))}, in deinen eigenen Worten`,
            `${b(t('When'))}: ${b(t('At a time of day'))} an den Tagen, die du wählst, ${b(t('Every few minutes'))} (mindestens 15) oder ${b(t('Once a month'))}. ${b(t('Add a time'))} fügt weitere Uhrzeiten hinzu.`,
            `${b(t('Keeps a tile up to date'))}, wenn die Routine in eine Kachel schreiben soll`,
            `${b(t('Only tell me when there’s something to say'))}, wenn du nicht jedes Mal eine Nachricht willst`,
          ),
          `Die Antworten stehen im Chat des Assistenten oder im Chat der Kachel, zu der die Routine gehört. Antwortest du dort, weiß es der nächste Lauf. ${b(t('Run now'))} startet eine Routine sofort, ${b(t('Edit'))} ändert sie, und ihr Schalter schaltet sie aus. Deine Zeitzone stellst du unter ${b(at('timezone'))} ein.`,
          `Die Routine ${b(t('Tidy notes'))} sucht einmal im Monat nach Notizen deines Assistenten, die sich widersprechen, veraltet oder doppelt sind. Sie ändert nichts. Das Ergebnis steht unter ${b(t('To check'))}. Angeboten wird sie ab etwa dreißig Seiten Notizen. Mit ${b(t('Goes through the notes'))} im Formular kann das jede Routine.`,
          someChannel &&
            `Eine Routine kann dir ihr Ergebnis auch per ${channels(f, ' oder ')} schicken${channelsKnown ? '' : ', wenn dein Server das anbietet'} (siehe „Dein Konto“).`,
          h('what-must-fit', 'Was passen muss'),
          `Sag deinem Assistenten eine Regel, etwa „Jedes Spiel hat vier Autos“ oder „Niemand hat zwei Dinge gleichzeitig“. ${b(t('Watch this'))} unter seiner Antwort schaltet sie ein. Dann wird sie ohne KI geprüft, sobald sich eine ihrer Kacheln ändert, und um Mitternacht. Was nicht passt, steht in ${b(t('Today'))}, nur für dich. ${b(at('fits'))} zeigt deine Regeln.`,
          'Ein fehlender Eintrag fällt nur auf, wenn die Regel nach jedem Tag fragt, etwa „Jeden Werktag holt jemand ab“.',
          h('asks-first', 'Was dich zuerst fragt'),
          'Nichts, was von selbst handelt, startet ohne dein Ja. Du wirst gefragt:',
          list(
            `wenn der Builder oder der Assistent eine Routine anlegt oder ändert. Du siehst ihre Zeit und ihre ganze Aufgabe, mit ${b(t('Allow'))} oder ${b(t('Change'))} und ${b(t('Discard'))}.`,
            'wenn eine Routine in eine Kachel schreiben oder ihr Ergebnis nach draußen schicken will',
            'wenn eine Kachel ihre Routine starten will',
            'wenn der Builder einen Job einer Kachel starten will',
          ),
        ),
        see: ['agent'],
      },
      notices: {
        title: 'Mitteilungen',
        short: list(
          'Die Glocke zeigt, was auf dich wartet, was kaputt ist und was neu ist.',
          'Jeder Eintrag hat einen Knopf, der die Sache erledigt oder den Ort dafür öffnet.',
        ),
        body: p(
          `Die Glocke oben auf deinem Board öffnet die ${b(t('Notifications'))}. Eine Zahl sagt, wie viele Dinge auf dich warten. Ein Punkt heißt, dass etwas neu ist. Ein roter Punkt heißt, dass etwas kaputt ist.${f.devices === false ? '' : ' Auf dem Handy zeigt auch das Symbol des Boards die Zahl, wenn das Handy es kann (siehe „Dein Konto“).'}`,
          list(
            `${b(t('Waiting for you'))}: was nur du entscheiden kannst, etwa eine Frage, eine vorgeschlagene Routine oder eine Anmeldung deiner KI, die bald endet.`,
            `${b(t('Problems'))}: was kaputt ist, etwa die Aktualisierung einer Kachel, eine Routine oder eine KI, die offline ist. Scheitert ein Skript immer wieder, schreibt ${b(t('Have it repaired'))} deinem Builder eine Bitte, und du schickst sie ab.`,
            `${b(t('New'))}: was passiert ist, etwa eine geteilte Kachel, eine neuere Version oder ein fertiger Job.`,
            `${b(t('For you as an admin'))}: nur für die Admins des Servers.`,
          ),
          `Neue Einträge gelten als gesehen, sobald du sie angesehen hast, und verschwinden nach 30 Tagen. × blendet einen Eintrag aus, ${b(t('Clear all'))} alle neuen Einträge und Probleme. Ein Problem kommt wieder, wenn es noch einmal auftritt. Was auf deine Antwort wartet, bleibt bis dahin stehen.`,
          `Hat eine Kachel ein Problem, zeigt ihre Titelleiste eine kleine Markierung. Ein Druck darauf öffnet die ${b(t('Notifications'))}.`,
        ),
        see: ['now', 'sharing'],
      },
      sharing: {
        title: 'Teilen',
        short: list(
          `${b(t('Share'))} unter ${b(t('More'))} (…) teilt diese eine Kachel und sonst nichts von deinem Board.`,
          `Du wählst, mit wem du teilst und was sie dürfen: ${b(t('Can look'))} oder ${b(t('Can tick and add'))}.`,
          `${b(t('Create public link'))} macht eine Adresse, die jeder öffnen kann.`,
          by(
            f.pages,
            `${b(at('page'))} gibt dir eine eigene Seite, die jeder sehen kann.`,
            `Wenn dein Server es anbietet, gibt dir ${b(at('page'))} eine eigene Seite, die jeder sehen kann.`,
            '',
          ),
        ),
        body: p(
          `Drück unter ${b(t('More'))} (…) einer Kachel auf ${b(t('Share'))}. Gib unter ${b(t('People'))} einen Namen oder Benutzernamen ein und wähle ${b(t('Can look'))} oder ${b(t('Can tick and add'))}. Das Feld schlägt Leute vor, mit denen du schon teilst. Bei allen anderen brauchst du den genauen Benutzernamen. Unter ${b(t('Lists'))} findest du deine Listen und ${b(t('Everyone on this server'))}.`,
          `Für gemeinsame Notizen gibt es unter ${b(t('Ready-made'))} die Kachel ${b('Gemeinsames Notizbuch')}. Teil diese, dann bleibt dein eigenes ${b('Notizbuch')} privat.`,
          h('lists', 'Listen'),
          `Eine Liste ist eine Gruppe von Leuten, etwa deine Familie. Öffne ${b(at('lists'))}, gib der Liste einen Namen und drück ${b(t('Create list'))}. Wie sie heißt und wer darauf steht, siehst nur du. Dort steht auch, wer etwas mit dir teilt. ${b(t('Leave'))} beendet das.`,
          h('public-link', 'Ein öffentlicher Link'),
          `${b(t('Create public link'))} macht eine Adresse, die jeder ohne Anmeldung öffnen kann. Man sieht die Kachel und deinen Namen, kann aber nichts ändern. ${b(t('Revoke'))} beendet den Link sofort.`,
          f.pages !== false && h('page', 'Eine eigene Seite'),
          by(
            f.pages,
            `${b(t('Show my page'))} unter ${b(at('page'))} schaltet deine eigene Seite ein. Ihre Adresse endet mit deinem Benutzernamen. Er und dein Name sind damit öffentlich. Um eine Kachel dorthin zu stellen, kreuzt du beim Teilen unter ${b(t('Your page'))} ${b(t('On my page'))} an. Jeder kann sie dort sehen, niemand kann sie ändern. Beim Anordnen wechselt ${b(t('Page'))} vom Board zu deiner Seite.`,
            `Wenn dein Server Seiten anbietet, schaltet ${b(t('Show my page'))} unter ${b(at('page'))} deine eigene Seite ein. ${b(t('On my page'))} unter ${b(t('Your page'))} im Teilen-Fenster stellt eine Kachel dorthin, für alle sichtbar.`,
            '',
          ),
          h('others', 'Was die anderen sehen und ändern'),
          `Die anderen sehen die Kachel mit ihren aktuellen Daten und sonst nichts von deinem Board. Mit ${b(t('Can tick and add'))} können sie ändern, was darin steht. Ihr Name steht dann bei der Änderung. Die Kachel selbst können sie nicht ändern.`,
          `Haben andere etwas geändert, seit du zuletzt hingesehen hast, steht das unter dem Titel, etwa „Mira hat 3 Dinge hinzugefügt“. Niemand erfährt, wann du hingesehen hast. ${b(t('Say what others changed'))} unter ${b(t('More'))} (…) schaltet die Zeile aus.`,
          `Manche Kacheln können Namen zeigen. Schalte dafür im Teilen-Fenster ${b(t('This tile can show names'))} ein. Jede Person wird dann einmal gefragt, und ${b(t('Show my name'))} ist ihr Ja.`,
          h('asking', 'Die anderen fragen'),
          `${b(t('Ask the others…'))} unter ${b(t('More'))} (…) fragt alle, mit denen du die Kachel teilst, etwa „Wer kann am Samstag fahren?“. Sie sehen die Frage an der Kachel und in den ${b(t('Notifications'))}${f.telegram === false ? '' : ', und in Telegram, wenn sie es verbunden haben'}. Ein Druck genügt als Antwort. Wer nicht antwortet, wird einmal erinnert.`,
          'Du kannst auch deinem Assistenten sagen, was du fragen willst. Du siehst dann die Frage mit jedem Namen und schickst sie mit dem Knopf ab.',
          `Du siehst, wer was geantwortet hat. Die anderen sehen nur, wie viele. Manche Kacheln zeigen auch Namen, wenn die Leute zugestimmt haben. Ist die Frage entschieden oder die Zeit um, bekommst du eine Nachricht. Willst du selbst keine solchen Fragen, drück ${b(t('No more questions…'))}. ${b(at('people'))} lässt sie wieder zu.`,
          h('wishes', 'Sich eine Änderung wünschen'),
          `Wer eine Kachel von dir hat, kann sich eine Änderung wünschen, etwa „Zeig, wer den Schlüssel hat“. Das geht mit ${b(t('Request a change…'))} unter ${b(t('More'))} (…). Nur du siehst den Wunsch, an der Kachel und in den ${b(t('Notifications'))}. ${b(t('Have it built'))} gibt ihn deinem Builder. ${b(t('Not now'))} sagt der Person, dass du es gerade nicht machst.`,
          `Die neue Version siehst zuerst nur du. Probier sie aus und sag dem Builder, was noch nicht stimmt. ${b(t('Give it to everyone'))} gibt sie dann allen. ${b(t('Take it back'))} holt die Version davor zurück.`,
          f.otherServers !== false && h('other-servers', 'Jemand auf einem anderen Server'),
          f.otherServers !== false &&
            `${f.otherServers ? 'Du kannst eine Kachel' : 'Wenn dein Server es anbietet, kannst du eine Kachel'} auch mit jemandem teilen, dessen Board auf einem anderen Tilee-Server ist. Gib die volle Adresse, etwa mira@mira.example, in dasselbe Feld ein. Sie steht im Kontomenü unter dem Namen. Die andere Person kann nur ansehen. Nichts wird geteilt, bevor du ${b(t('Yes, share it'))} drückst. Bestätige das nur auf deinem eigenen Server.`,
          f.otherServers !== false &&
            list(
              `Wer den anderen Server betreibt, kann die Kachel auch lesen. ${b(t('unproven'))} heißt: Der Server kann nicht nachweisen, dass auf ihm ein unverändertes Tilee läuft. Teile dort nur, was du auch dieser Person sagen würdest.`,
              'Das Kreuz neben der Adresse beendet es. Der andere Server soll seine Kopie dann löschen. Was schon gesehen wurde, ist gesehen.',
              `Was Leute auf anderen Servern dir anbieten, wartet unter ${b(t('Shared with me'))}. Drück ${b(t('Take it'))} oder ${b(t('No, thanks'))}. Jeder kann dort jeden Namen angeben, sieh dir also die Adresse an.`,
              `${b(at('lists'))} zeigt unter ${b(t('With other servers'))} ein Jahr lang, was du so geteilt und angenommen hast.`,
            ),
          h('shared-with-you', 'Kacheln, die andere mit dir teilen'),
          `Du findest sie in ${b('+')} unter ${b(t('Shared with me'))}. ${b(t('Put on my board'))} legt eine auf dein Board. Sie gehört weiter der anderen Person und ändert sich mit ihr. Steht ${b(t('View only'))} darauf, kannst du darin nichts ändern. Wird sie nicht mehr geteilt, entfernt ${b(t('Take it off my board'))} sie.`,
          h('notes', 'Jemandem Notizen zeigen'),
          `Du kannst jemandem einzelne Notizen deines Assistenten zeigen, etwa die Abfahrt des Zugs, aber nicht das Geschenk im Keller. Wähle ${b(t('Show this page…'))} auf einer Seite unter ${b(t('What your assistant noted'))} oder im Graphen deines Notizbuchs. Kreuz die Notizen an und sieh dir an, wie die Seite für die andere Person aussieht. ${b(t('Stop showing'))} neben einer Notiz beendet es.`,
          list(
            'Auch der Titel und die ersten Worte der Seite sind zu sehen.',
            'Was dein Assistent später hinzufügt, bleibt bei dir, bis du es zeigst. Links zu Seiten, die die andere Person nicht sehen darf, fehlen.',
            `Was du selbst berichtigst, ist sofort zu sehen. Was dein Assistent ändert, wartet unter ${b(t('To check'))} auf dein Ja.`,
            `Die andere Person kann nur lesen. Sie wird einmal in ihren ${b(t('Notifications'))} gefragt und kann Nein sagen.`,
            'Der Server behält eine Kopie von dem, was du zeigst, und löscht sie, wenn du es beendest. Was sich die andere Person daraus notiert hat, bleibt bei ihr.',
          ),
          `Was andere dir zeigen, steht im Graphen deines Notizbuchs in einem Feld mit ihrem Namen. ${b(t('The same as one of my pages…'))} verbindet eine ihrer Seiten mit einer von dir. Den Link siehst nur du. Auch ${b(t('Shared with me'))} zeigt, was andere dir zeigen und was du wem zeigst.`,
          h('stopping', 'Nicht mehr teilen'),
          `Drück im Teilen-Fenster auf das Kreuz neben einer Person. Bei einer Liste oder allen${f.pages === false ? '' : `, oder bei ${b(t('On my page'))}`}, nimm den Haken weg. ${b(t('Revoke'))} beendet den öffentlichen Link.`,
        ),
        see: ['who-reads-what'],
      },
      look: {
        title: 'Look und Sprache',
        short: list(
          `${b(at('look'))}: sieben Looks, hell oder dunkel, die Farben deiner Kacheln, die Textgröße und ein eigenes Hintergrundbild.`,
          `${b(at('language'))} wechselt zwischen Deutsch und Englisch.`,
        ),
        body: p(
          `Wähle einen Look unter ${b(at('look'))}. Dein Board zeigt ihn sofort, und ${b(t('Use this look#own'))} behält ihn. ${b(t('Back'))} führt zurück. Alle anderen Änderungen gelten gleich. Solange deine KI offline ist, lässt sich der Look nicht ändern.`,
          list(
            `${b(t('Light or dark'))}: ${b(t('Automatic'))} richtet sich nach deinem Gerät.`,
            `${b(t('Choose a look'))}: ${b(t('Coloured tiles'))}, ${b(t('Calm'))}, ${b(t('Glazed tiles'))}, ${b(t('Tear-off calendar'))}, ${b(t('One line each'))}, ${b(t('Terminal'))} oder ${b(t('Contrast'))}.`,
            `${b(t('Colours of the tiles'))} im Look ${b(t('Coloured tiles'))}: Wähle eine von sechs Mischungen, oder drück auf eine Farbe, um sie zu ändern. ${b(t('The colour of each tile'))} zeigt, welche Kachel welche hat. ${b(t('Mix them anew'))} verteilt die Farben neu, ${b(t('Original colours'))} nimmt das zurück. ${b(t('Colour…'))} steht auch im Menü einer Kachel.`,
            `${b(t('Your looks'))}: Looks, die für dich gemacht sind. Sag dem Builder, wie dein Board aussehen soll, etwa wie ein altes Kochbuch oder ein Comic. ${b(t('Try it'))} unter seiner Antwort zeigt den Look auf deinem Board. Mit ${b(t('Share…'))} können ihn auch andere haben.`,
            `${b(t('Adjust “{look}”', { look: t('Calm') }))}: kleine Änderungen an deinem Look. ${b(t('Undo the adjustments'))} nimmt sie zurück.`,
            `${b(t('Advanced looks'))}: Kanten, Schatten, Titel, Knöpfe und eigenes CSS. CSS kann Dinge verstecken, die du brauchst, und ein Update kann es kaputt machen. Niemand sonst bekommt es, und ein Look mit CSS lässt sich nicht teilen.`,
            `${b(t('Text size'))} und ${b(t('Spacing'))}, bei allen Looks, die das haben.`,
            `${b(t('Background'))}: keiner, ein Verlauf oder ${b(t('Your picture'))}. ${b(t('Upload a picture'))} nimmt PNG, JPEG oder WebP bis 5 MB.`,
            `${b(t('Back to the defaults'))} holt den Standard-Look zurück. Dein Bild bleibt, bis du es entfernst.`,
          ),
          by(
            f.pages,
            `Dein Bild sieht sonst niemand, außer du zeigst es auf deiner Seite (${b(at('page'))}).`,
            'Dein Bild sieht sonst niemand, außer dein Server bietet Seiten an und du zeigst es auf deiner.',
            'Dein Bild sieht sonst niemand.',
          ),
          `Auf einem neuen Board fragt ${b(t('First steps'))} einmal, welcher Look dir gefällt. Drück auf einen, um ihn zu sehen, und behalte ihn mit ${b(t('Use this look'))}.`,
          h('language', 'Die Sprache'),
          `${b(at('language'))} wechselt auf allen deinen Geräten zwischen Deutsch und Englisch. Deine KI antwortet dann auch in dieser Sprache. Vor dem Anmelden nimmst du den Link unten auf der Seite.`,
        ),
      },
      wall: {
        title: 'Ein Tablet an der Wand',
        short: list(
          'Ein altes Tablet in der Küche kann den ganzen Tag ein Board zeigen, mit nichts als seinen Kacheln.',
          'Gib ihm ein eigenes Konto und teil die Kacheln mit diesem Konto.',
          `Drück auf dem Tablet ${b(t('Start wall mode'))} unter ${b(at('look'))}.`,
        ),
        body: p(
          'Im Wandmodus zeigt ein Tablet nur die Kacheln. Es braucht Safari 16.4, Chrome 111, Firefox 121 oder neuer.',
          h('set-up', 'Einrichten'),
          list(
            'Mach ein zweites Konto für das Tablet, etwa „kueche“. Wer davor steht, kann dieses Konto benutzen, also nimm nicht dein eigenes.',
            `Setz es in deinem eigenen Konto auf eine Liste (${b(at('lists'))}) und teil die Kacheln mit der Liste. Für eine Einkaufsliste wählst du ${b(t('Can tick and add'))}, sonst ${b(t('Can look'))}.`,
            `Melde dich auf dem Tablet mit dem zweiten Konto an. ${b(t('Shared with me'))} und ${b(t('Put on my board'))} holen jede Kachel, ${b(t('Arrange'))} verschiebt sie.`,
            `Drück ${b(t('Start wall mode'))} unter ${b(at('look'))}, oder häng \`?wall=1\` an die Adresse deines Boards.`,
            `Ist das Tablet alt und langsam, wähle dort vorher ${b(t('Lite'))} bei ${b(t('Drawing'))}. Nimm nur so viele Kacheln, wie auf den Bildschirm passen.`,
            'Leg die Seite über das Menü des Browsers auf den Startbildschirm und öffne sie dort, dann verschwinden seine Leisten. Auf einem iPad meldest du dich dort noch einmal an und startest den Wandmodus neu.',
          ),
          `Geteilte Kacheln brauchen vor dem ersten Haken einen Druck (${b(t('Press to use'))}).`,
          'Um nur einige Kacheln zu zeigen, leg sie in einen Ordner, öffne ihn und häng `?wall=1` an seine Adresse.',
          h('leaving', 'Den Wandmodus beenden'),
          `Tipp auf den Bildschirm, dann auf den Knopf in der Ecke. Dort findest du ${b(t('Leave wall mode'))} und, wenn der Browser es kann, ${b(t('Full screen'))}. Mit einer Tastatur drückst du Tab.`,
          h('night', 'Nachts und ohne Verbindung'),
          `${b(t('Black at night'))} macht die Seite zwischen zwei Uhrzeiten schwarz. Eine Berührung zeigt das Board für eine Minute. Das Licht des Bildschirms bleibt an.`,
          'Die Seite hält den Bildschirm wach, wenn der Browser das kann. Wenn nicht, schalte in den Einstellungen des Tablets die automatische Sperre aus. Ein iPad braucht dafür iPadOS 18.4 und die Seite auf dem Startbildschirm.',
          'Ohne Verbindung bleiben die Kacheln, wie sie waren, und der Bildschirm zeigt, seit wann. Die Verbindung kommt von selbst zurück.',
          h('taking-off', 'Das Tablet wieder abnehmen'),
          `Nimm das Konto des Tablets von der Liste, dann sind die geteilten Kacheln dort sofort weg. Beende den Wandmodus und wähle im Kontomenü ${b(t('Sign out'))}. Ist das Tablet verloren, meldet ein neues Passwort für sein Konto es ab.`,
        ),
        see: ['sharing', 'account'],
      },
      account: {
        title: 'Dein Konto',
        short: list(
          `Der Knopf mit deinen Initialen öffnet das Menü mit ${b(t('Settings'))} und ${b(t('Sign out'))}.`,
          by(
            f.mail,
            `${b(t('Forgot your password?'))} auf der Anmeldeseite schickt dir einen Code für ein neues.`,
            `Wenn dein Server E-Mails verschickt, schickt dir ${b(t('Forgot your password?'))} auf der Anmeldeseite einen Code für ein neues.`,
            `Einen Link für ein neues Passwort kann dir nur ein Admin ${ofApp} geben.`,
          ),
          (someChannel || f.devices !== false) && `${b(at('channels'))}: wie dich dein Assistent außerhalb vom Board erreicht.`,
          `${b(at('account'))}: Namen ändern, Kacheln herunterladen oder das Konto löschen.`,
        ),
        body: p(
          by(
            f.registration === null ? null : f.registration === 'open',
            `${OnApp} kann sich jeder mit einer E-Mail-Adresse ein Board anlegen. ${b(t('Create a board'))} steht auf der ersten Seite.`,
            `Wenn dein Server es anbietet, kann sich jeder mit einer E-Mail-Adresse ein Board anlegen (${b(t('Create a board'))} auf der ersten Seite). Sonst brauchst du eine Einladung.`,
            f.registration === 'closed'
              ? `${OnApp} gibt es gerade keine neuen Boards. Wer schon eines hat, meldet sich an wie bisher.`
              : `Für ein Board ${onApp} brauchst du eine Einladung. Die bekommst du nur von einem Admin.`,
          ),
          // Wo die Nutzungsbedingungen stehen und wann das Board nach ihnen fragt.
          by(
            f.terms,
            `Die Nutzungsbedingungen stehen unten auf jeder Seite unter ${b(t('Terms of use'))}. Du stimmst ihnen zu, wenn du dein Board anlegst. Ändern sie sich, sagt dir das eine Mitteilung, und ${b(t('Read the terms'))} zeigt sie mit ${b(t('Accept'))}.`,
            `Wenn dein Server Nutzungsbedingungen hat, stehen sie unten auf jeder Seite unter ${b(t('Terms of use'))}. Du stimmst ihnen zu, wenn du dein Board anlegst.`,
            '',
          ),
          by(
            f.mail,
            'Du meldest dich mit deinem Benutzernamen oder deiner bestätigten E-Mail-Adresse an, und mit deinem Passwort.',
            'Du meldest dich mit deinem Benutzernamen und deinem Passwort an. Wo dein Server E-Mails verschickt, geht auch deine E-Mail-Adresse.',
            'Du meldest dich mit deinem Benutzernamen und deinem Passwort an.',
          ),
          h('settings', 'Das Menü und die Einstellungen'),
          `Der Knopf mit deinen Initialen öffnet das Kontomenü. Dort findest du ${b(t('Arrange'))}, ${b(t('See it as others do'))}, ${b(t('First steps'))}, ${b(t('Settings'))} und ${b(t('Sign out'))}.`,
          `Die ${b(t('Settings'))} haben die Gruppen ${b(t('Board'))}, ${b(t('AI'))}, ${b(t('Data'))}, ${b(t('Sharing'))} und ${b(t('Account'))}. Admins sehen auch ${b(t('Admin'))}. Das Suchfeld findet jede Einstellung, etwa ${b(t('Language'))}. ${b(t('Your lists'))} öffnet eine eigene Seite.`,
          'Unter deinem Namen im Kontomenü steht deine volle Adresse, etwa anna@example.org.' +
            by(f.otherServers, ' Damit können dir Leute auf anderen Tilee-Servern eine Kachel anbieten.', ' Wenn dein Server es anbietet, können dir Leute auf anderen Tilee-Servern damit eine Kachel anbieten.', ' Sie benennt dich nur: schicken kann man an sie nichts.'),
          h('signing-in', 'Ein neues Passwort und andere Wege zur Anmeldung'),
          by(
            f.mail,
            `${b(t('Forgot your password?'))} auf der Anmeldeseite schickt einen Code an deine E-Mail-Adresse. Hat dein Konto keine Adresse, kann dir nur ein Admin ${ofApp} einen Link geben.`,
            `Wenn dein Server E-Mails verschickt, schickt ${b(t('Forgot your password?'))} auf der Anmeldeseite einen Code an deine Adresse. Sonst kann dir nur ein Admin ${ofApp} einen Link geben.`,
            `Einen Link für ein neues Passwort kann dir nur ein Admin ${ofApp} geben.`,
          ),
          `Solange du angemeldet bist, änderst du dein Passwort unter ${b(at('password'))}. Beides meldet dich auf deinen anderen Geräten ab. Ein vergessenes Passwort neu zu setzen entfernt auch ${f.passkeys === false ? '' : 'deine Passkeys und '}Anmeldungen über andere Dienste.`,
          by(
            f.passkeys,
            `Mit einem Passkey meldest du dich ohne Passwort an. Öffne ${b(at('passkeys'))} und drück ${b(t('Add a passkey'))}. Auf der Anmeldeseite steht dann ${b(t('Sign in with a passkey'))}.`,
            `Wenn dein Server Passkeys anbietet, kannst du dich ohne Passwort anmelden. Öffne ${b(at('passkeys'))} und drück ${b(t('Add a passkey'))}.`,
            '',
          ),
          `Bei manchen Servern kannst du dich auch mit dem Konto eines anderen Dienstes anmelden. Du fügst es unter ${b(at('sign-ins'))} hinzu. Der Dienst erfährt, wann du dich hier anmeldest. Dieser Server speichert nur seinen Namen und deine Kennung dort.`,
          by(
            f.mail,
            `Unter ${b(at('address'))} fügst du deine E-Mail-Adresse hinzu oder änderst sie. Vorher kommt ein Code an die Adresse. Andere Leute ${onApp} sehen sie nie.`,
            `Wenn dein Server E-Mails verschickt, fügst du unter ${b(at('address'))} deine Adresse hinzu oder änderst sie. Vorher kommt ein Code an die Adresse. Andere Leute sehen sie nie.`,
            '',
          ),
          h('reaching-you', 'Wo dich dein Assistent erreicht'),
          `Das stellst du unter ${b(at('channels'))} ein.`,
          f.telegram !== false &&
            `${f.telegram === null ? 'Wenn dein Server Telegram anbietet, drück' : 'Drück'} ${b(t('Connect Telegram'))} und schick den Code an den Bot des Servers. Dann kannst du deinem Assistenten in Telegram schreiben, und er antwortet dort. Hat der Bot Themen, kann jeder Kachel-Chat sein eigenes haben. Du wählst auch, was sonst dorthin geht, etwa Ergebnisse von Routinen oder Zeilen aus ${b(t('Today'))}. ${b(t('Disconnect'))} beendet es.`,
          f.mail !== false &&
            `${f.mail === null ? 'Wenn dein Server E-Mails verschickt, kannst du' : 'Du kannst'} Nachrichten auch per E-Mail bekommen, sobald deine Adresse bestätigt ist. Antworten kannst du darauf nicht.`,
          f.devices !== false &&
            `${b(t('Notifications on this device'))}${f.devices === null ? ', wenn dein Server sie anbietet' : ''}: Drück auf dem Handy oder Computer, auf dem du sie willst, ${b(t('Turn on'))} und erlaube sie im Browser. Auf einem iPhone oder iPad legst du das Board zuerst auf den Startbildschirm und öffnest es dort. Eine Mitteilung zeigt den Namen der Kachel und die erste Zeile. ${b(t('Remove'))} beendet es für ein Gerät.`,
          (f.telegram !== false || f.devices !== false) &&
            `Mit ${b(t('Questions from people I share tiles with'))} kommen auch diese dorthin.${f.devices === false ? '' : ` Mit ${b(t('When I need to answer something'))} melden sich deine Geräte, wenn etwas seit zwei Minuten auf deine Antwort wartet.`}`,
          f.telegram === false && f.mail === false && f.devices === false && 'Dieser Server kann dich außerhalb vom Board nicht erreichen.',
          h('apps', 'Eine eigene KI-App'),
          // Apps mit Zugriff (MCP): eine eigene KI-App auf dem Board, wo der Server sie hereinlässt.
          by(
            f.apps,
            apps(OnApp),
            `Wenn dein Server es anbietet, kannst du eine eigene KI-App, etwa Claude oder ChatGPT, dein Board benutzen lassen. ${b(at('apps'))} zeigt dann die Adresse für die App. ${b(t('Remove access'))} beendet den Zugriff.`,
            `${OnApp} kann keine eigene KI-App dein Board benutzen. Einschalten kann das nur ein Admin.`,
          ),
          h('page-accounts', 'Zeitzone und Seitenkonten'),
          `${b(at('timezone'))} bestimmt die Zeit, nach der deine Routinen laufen. ${b(at('page-accounts'))} legt ein Konto an, das du mit anderen pflegst, etwa für einen Verein, und wechselt dorthin. Nur wem es gehört, kann andere Verwalter entfernen oder es löschen. Es gehört der Person, die es am längsten verwaltet.`,
          h('leaving', 'Deine Kacheln mitnehmen und dein Konto löschen'),
          // Erst herunterladen, was man mitnimmt, dann gehen.
          `${b(t('Download my tiles'))} unter ${b(at('account'))} gibt dir eine Zip-Datei mit deinen Kacheln, ihren Daten und Skripten und mit Anordnung und Look deines Boards. Ein kurzer Text darin erklärt, wie du sie auf einem anderen Board nutzt. Schlüssel, Anmeldungen, Verläufe und Kacheln von anderen sind nicht dabei. Solange deine KI offline ist, können Skripte fehlen.`,
          `${b(t('Delete account'))} unter ${b(at('account'))} fragt nach deinem Passwort und deinem Benutzernamen. Das lässt sich nicht rückgängig machen. Gelöscht werden:`,
          list(
            'dein Board mit allen Kacheln und Daten, deine Chats, Routinen, geteilten Kacheln und Listen',
            `deine Seite${f.mail === false ? '' : ', deine E-Mail-Adresse'}${f.passkeys === false ? '' : ', deine Passkeys'} und alles, was deine KI auf dem Server gemacht hat`,
            'Seitenkonten, die nur du verwaltest',
          ),
          `Kopien, die andere genommen haben, bleiben bei ihnen.${f.ownComputer === false ? '' : ' Dein eigener Computer wird getrennt, seine Dateien bleiben dort.'} Deinen Benutzernamen kann 12 Monate lang niemand nehmen.${by(f.mail, ' Ist deine E-Mail-Adresse bestätigt, bekommst du eine letzte E-Mail.', ' Wo dein Server E-Mails verschickt, bekommst du eine letzte.', '')}`,
          `Ein Seitenkonto kannst du unter ${b(at('page-accounts'))} auch einzeln löschen. Das Konto eines Admins kann nur die Person löschen, die den Server betreibt.`,
          h('administrators', 'Für Admins'),
          `Admins haben am Ende der Einstellungen die Gruppe ${b(t('Admin'))}:`,
          list(
            `${b(at('accounts'))} zeigt alle Konten${f.mail === false ? '' : ' mit ihrer E-Mail-Adresse'}. ${b(t('Delete'))} löscht ein Konto, nachdem du dein Passwort und dessen Benutzernamen eingegeben hast. Der Schalter ${b(t('Builder'))} nimmt jemandem den Builder weg, die Kacheln bleiben. ${b(t('Try again'))} erscheint, wenn sich der Platz für eine KI nicht einrichten ließ. Unter der Liste stehen die Arbeitsbereiche gelöschter Konten, die du von Hand entfernen musst.${by(f.terms, ' Du siehst auch, wer den Nutzungsbedingungen noch nicht zugestimmt hat.', ' Wo der Server Nutzungsbedingungen hat, siehst du auch, wer ihnen noch nicht zugestimmt hat.', '')}`,
            `${b(at('new-accounts'))} zeigt, wer sich registrieren kann und wie viele Plätze frei sind. Dort erstellst du auch Einladungslinks. ${b(t('New accounts get the builder'))} gilt für alle, die danach dazukommen.`,
            `${b(at('server-ai'))} hat die Modelle für die Leute auf diesem Server. ${b(t('Add a model'))} verbindet einen Computer mit guter Grafikkarte oder fügt mit deinem Schlüssel von OpenRouter ein bezahltes Modell hinzu. Bei jedem Modell legst du fest, wer es nutzen darf. Bezahlte Modelle zahlst du, deshalb gilt für jede Person ein Limit in Dollar pro Monat.`,
          ),
        ),
        see: ['who-reads-what', 'more-help'],
      },
      'own-computer': {
        title: 'Deine KI auf deinem eigenen Computer',
        short: list(
          ...by(
            f.ownComputer,
            [
              'Deine KI kann auf deinem eigenen Computer laufen statt auf diesem Server.',
              `Unter ${b(at('workspace'))} stehen die drei Schritte. Der Computer braucht Docker.`,
              'Ohne KI funktioniert dein Board mit fertigen Kacheln, aber ohne Chat und Routinen.',
            ],
            [
              'Ob deine KI auf deinem eigenen Computer laufen kann, hängt von deinem Server ab.',
              `Geht es, steht in den Einstellungen ${b(at('workspace'))}.`,
            ],
            [`${OnApp} läuft deine KI auf dem Server. Du musst nichts einrichten.`],
          ),
          `Mit ${b(at('connectors'))} erreicht eine Kachel ein Gerät bei dir zu Hause, etwa eine smarte Steckdose.`,
        ),
        body: by(
          f.ownComputer,
          ownComputer(f, `${OnApp} geht auch dein eigener Computer.`),
          ownComputer(f, `Ob sie auf deinem eigenen Computer laufen kann, hängt von deinem Server ab. Geht es, steht in den Einstellungen ${b(at('workspace'))}.`),
          `${OnApp} läuft jede KI auf dem Server. Du musst nichts einrichten, und auf deinem eigenen Computer kann sie hier nicht laufen.`,
        ) + '\n\n' + connector(),
        see: ['agent'],
      },
      keyboard: {
        title: 'Die Tastatur',
        short: list(
          'Tab geht weiter, Enter drückt, Escape schließt.',
          'Beim Anordnen verschieben die Pfeiltasten eine Kachel. Mit Shift ändern sie ihre Größe.',
          'Auf einem Mac oder iPad öffnen und schließen Command und K den Chat.',
        ),
        body: list(
          'Tab geht zum nächsten Knopf, Link oder Feld. Shift und Tab gehen zurück. Enter oder die Leertaste drückt einen Knopf. Escape schließt den Chat, ein Menü oder ein Fenster.',
          'In Menüs und Listen gehen die Pfeiltasten von Eintrag zu Eintrag.',
          `Auf dem Board zeigt der erste Druck auf Tab ${b(t('Skip to the tiles'))}. Enter geht dann direkt zur ersten Kachel.`,
          `Auf dem Board öffnet \`/\` ${b(t('All tiles'))}. In den Einstellungen geht es zum Suchfeld. Enter öffnet dort den ersten Treffer.`,
          'Beim Anordnen geht Tab von Kachel zu Kachel. Die Pfeiltasten verschieben sie, mit Shift ändern sie ihre Größe. Strg und Z nehmen die letzte Änderung zurück, auf einem Mac Command und Z. Escape beendet das Anordnen.',
          'Im Chat schickt Enter ab. Shift und Enter beginnen eine neue Zeile. Nach / ergänzt Tab einen Befehl. Auf einem Mac oder iPad öffnen und schließen Command und K den Chat.',
          `Bei einer Kachel, die jemand mit dir teilt, drückst du Enter auf ${b(t('Press to use'))}, dann Tab. Nimmt sich eine Kachel die Tastatur von selbst, hält das Board sie an. ${b(t('Show it again'))} holt sie zurück.`,
          `In dieser Hilfe öffnet Enter auf ${b(t('Read more'))} ein Thema, und ${b(t('Help'))} oben führt zurück. In ${b(t('Search the help'))} öffnet Enter den ersten Treffer.`,
        ),
      },
      'who-reads-what': {
        title: 'Wer was lesen kann',
        short: list(
          `Die Leute, die ${runApp} betreiben, können dein Board, die Daten deiner Kacheln und deine Chats lesen, aber nie dein Passwort.`,
          'Die Leute, mit denen du teilst, sehen nur die geteilten Kacheln und Notizen und deinen Namen.',
          `Was deine KI für ihre Arbeit liest, geht an ihren Anbieter.${f.serverAi ? ` Bei ${b('Server AI')} sagt die Seite, wer mitlesen kann.` : ''}`,
        ),
        body: p(
          h('server', 'Die Leute, die den Server betreiben'),
          `Die Leute, die ${runApp} betreiben, können lesen, was auf dem Server liegt:`,
          list(
            `dein Board, deine Kacheln mit ihren Daten und deine Chats${f.mail === false ? '' : ' und deine E-Mail-Adresse'}`,
            'die Notizen, die du anderen zeigst',
            'die Dateien deiner KI, ihre Datenbank, deine Schlüssel und ihre Anmeldung, wenn sie auf dem Server läuft',
          ),
          f.mail !== false && 'Die Admins des Servers sehen jedes Konto mit seiner E-Mail-Adresse.',
          f.voice !== false &&
            `Was du in das Mikrofon eines Chats sprichst${f.voice ? '' : ', wo dein Server eines anbietet'}, geht an den Server, der daraus Text macht. Er behält keine Aufnahme und schickt auch keine weiter.`,
          f.ownComputer !== false &&
            `Läuft deine KI auf deinem eigenen Computer${f.ownComputer === null ? ', wo dein Server das anbietet' : ''}, liegen ihre Anmeldungen und die Skripte deiner Kacheln nur dort. Dein Board, seine Daten und deine Chats liegen trotzdem auf diesem Server. Wer den Computer betreibt, sieht auch deine Chats, die Dateien, die du anhängst, und die Codes deiner Anmeldungen.`,
          'Dein Passwort kann niemand lesen. Schlüssel für eine Kachel gehen verschlüsselt zu deiner KI, und der Server kann sie unterwegs nicht lesen.',
          f.events !== false && h('monitoring', 'Ein Programm, das über den Server wacht'),
          f.events !== false &&
            `${f.events ? `Die Leute, die ${runApp} betreiben, lassen ein Programm darüber wachen, um Störungen und Missbrauch zu bemerken.` : 'Wenn dein Server so ein Programm hat, hilft es den Leuten, die ihn betreiben, Störungen und Missbrauch zu bemerken.'} Es erfährt, dass etwas passiert ist, etwa eine Anmeldung, ein falsches Passwort, eine geteilte Kachel oder das Ende einer Antwort${f.otherServers === false ? '' : ', und mit welchem anderen Server eine Kachel geteilt wurde'}. Es erfährt nie, was in einer Kachel, einer Nachricht oder einer Notiz steht. Konten haben dort erfundene Namen.`,
          h('people', 'Die Leute, mit denen du teilst'),
          `Sie sehen nur die Kacheln und Notizen, die du mit ihnen teilst, und deinen Namen. Wer auf deinen Listen steht, siehst nur du.${f.mail === false ? '' : ` Deine E-Mail-Adresse sieht ${onApp} sonst niemand.`} Einen öffentlichen Link kann jeder sehen${f.pages === false ? '' : ', und deine Seite, sobald du sie einschaltest'}. Was du in der Galerie anbietest, können alle ${onApp} sehen und kopieren.`,
          f.otherServers !== false &&
            `Teilst du eine Kachel mit jemandem auf einem anderen Server${f.otherServers ? '' : ', wo dein Server es anbietet'}, kann sie auch lesen, wer diesen Server betreibt. Diese Person erfährt auch deinen Namen und deine volle Adresse, selbst wenn die Kachel nicht angenommen wird.`,
          h('vendor', 'Der Anbieter deiner KI'),
          'Was deine KI für ihre Arbeit liest, geht an ihren Anbieter, unter deinem Konto dort. Das sind deine Nachrichten, die Dateien, die du anhängst, und was sie sich auf deinem Board ansieht. Was er damit tun darf, steht in deinen Bedingungen mit ihm.',
          f.serverAi !== false &&
            `${f.serverAi ? '' : 'Wo dein Server so etwas hat: '}${b('Server AI')} läuft nicht unter einem Konto von dir. Was ein offenes Modell liest, geht nur an einen Computer der Leute, die den Server betreiben, und sie können mitlesen. Was ein bezahltes Modell liest, geht an OpenRouter und an die Firma, die das Modell macht. Bei jedem Modell steht, was davon gilt. Für ${b(t('Plain chat'))} gilt dasselbe.`,
          `Sucht ${f.serverAi === false ? '' : `${b('Server AI')} oder `}${b('OpenCode')} im Internet, gehen die Suchwörter an Exa, einen Suchdienst.`,
          (f.telegram !== false || f.mail !== false || f.devices !== false) && h('messages', 'Nachrichten und Mitteilungen'),
          someChannel &&
            list(
              f.telegram !== false && `Nachrichten über Telegram laufen über die Server von Telegram${f.telegram === null ? ', wo dein Server es anbietet' : ''}.`,
              f.mail !== false && `Was dir das Board per E-Mail schickt, läuft über deinen E-Mail-Anbieter${f.mail === null ? ', wo dein Server E-Mails verschickt' : ''}.`,
            ),
          f.devices !== false &&
            `Mitteilungen auf deinen Geräten${f.devices === null ? ', wo dein Server sie anbietet,' : ''} laufen verschlüsselt über Apple, Google, Mozilla oder Microsoft. Diese erfahren, wann etwas kommt und wie viel, aber nicht, was. Der Text steht auf deinem Sperrbildschirm, außer du blendest die Vorschau in den Einstellungen deines Handys aus.`,
        ),
        see: ['sharing', 'more-help'],
      },
      'more-help': {
        title: 'Wo diese Hilfe endet',
        short: list(
          `Etwas geht nicht so, wie es hier steht? Frag einen Admin ${ofApp}.`,
          by(f.imprint, `Wer ${runApp} betreibt, steht im Impressum.`, '', ''),
        ),
        body: p(
          `Nur ein Admin ${ofApp} kann:`,
          list(
            f.registration !== 'open' && f.registration !== 'closed' && 'jemand Neues einladen',
            by(
              f.mail,
              'dir einen Link für ein neues Passwort geben, wenn dein Konto keine E-Mail-Adresse hat',
              'dir einen Link für ein neues Passwort geben, wo es per E-Mail nicht geht',
              'dir einen Link für ein neues Passwort geben',
            ),
            f.mail !== false && 'die E-Mail-Adresse von deinem Konto entfernen',
            'herausfinden, warum etwas nicht so funktioniert, wie es hier steht',
          ),
          // Der Weg zu den Betreibern ist ihr Impressum, wo es eins gibt.
          by(f.imprint, `Wer ${runApp} betreibt, steht im Impressum, unten verlinkt.`, '', ''),
          by(f.privacy, f.imprint ? 'Die Datenschutzerklärung ist ebenfalls unten verlinkt.' : 'Die Datenschutzerklärung ist unten verlinkt.', '', ''),
          h('own-server', 'Ein eigener Server'),
          `So einen Server kannst du auch selbst betreiben, etwa auf einem Computer zu Hause für deine Familie. Mit einer guten Grafikkarte läuft darauf auch ein offenes Modell als KI für euch alle. Die Adresse dieses Servers mit ${b('/selfhost')} am Ende führt zum Programm, das ihn einrichtet.`,
        ),
      },
    },
  };
};

/** Apps mit Zugriff: eine KI-App hereinlassen, was sie darf, wohin ihr Lesen geht, und wie es endet. */
function apps(OnApp: string): string {
  return p(
    `${OnApp} kannst du eine eigene KI-App, etwa Claude oder ChatGPT, dein Board benutzen lassen. ${b(at('apps'))} zeigt ${b(t('Your board’s address for apps'))}. Füge sie in der App als entfernten MCP-Server hinzu. Dann öffnet sich eine Seite dieses Boards. Melde dich an und wähle, ${b(t('What it may do'))}: lesen, die Daten deiner Kacheln und ${b(t('Today'))} ändern oder deinem Assistenten schreiben. ${b(t('Allow'))} fragt nach deinem Passwort. Mach nur weiter, wenn du das selbst begonnen hast.`,
    `Eine App kann nicht mehr als dein Assistent. Sie kann keine Kachel teilen, keine Routine erlauben, keinen Schlüssel sehen und nicht ändern, wie eine Kachel funktioniert. Ihre Nachrichten an deinen Assistenten stehen im Chat mit dem Namen der App. Was sie liest, geht an die Firma dahinter, auch Kacheln, die andere mit dir teilen. ${b(t('Remove access'))} unter ${b(at('apps'))} beendet den Zugriff sofort.`,
  );
}

/** Ein Connector zu Hause: was er ist, wo er angelegt wird, und das Ja, bevor etwas von einer Kachel dort läuft. */
function connector(): string {
  return `${h('at-home', 'Ein Gerät bei dir zu Hause')}\n\nManche Geräte, etwa eine smarte Steckdose, sind nur aus deinem Heimnetz zu erreichen. Ein Connector ist ein Programm auf einem Computer bei dir zu Hause, das dort das Skript einer Kachel ausführt. ${b(at('connectors'))} legt einen an und zeigt einmal seinen Schlüssel, mit dem Befehl zum Starten. Der Computer braucht Docker. Bevor eine Kachel dort läuft, siehst du ihre Dateien und die Adressen, die sie erreichen will, und erlaubst es. Ihre Schlüssel gehen verschlüsselt an den Connector und sonst nirgendwohin.`;
}

/** Der Teil über die KI auf dem eigenen Computer, wo der Server das anbietet (oder anbieten mag). */
function ownComputer(f: HelpFacts, whether: string): string {
  return p(
    `Deine KI und die Skripte deiner Kacheln laufen auf diesem Server oder auf deinem eigenen Computer. ${whether}`,
    h('without', 'Ohne KI'),
    'Auch ohne KI kannst du Kacheln ohne Skript hinzufügen, anordnen und teilen und den Look ändern. Es gibt dann keinen Builder, keinen Assistenten und keine Routinen.',
    f.serverAi && `${b(t('Plain chat'))} geht trotzdem, wenn dein Konto ${b('Server AI')} nutzen darf (siehe „Deine KI“).`,
    by(
      f.managedOnRequest,
      `Am einfachsten ist ${b(t('Run it on this server'))} unter ${b(at('workspace'))}, solange der Server Plätze frei hat. Das dauert etwa eine Minute. ${b(t('First steps'))} macht das auch, wenn du dort deine KI verbindest.`,
      `Wo dein Server es anbietet, läuft deine KI mit ${b(t('Run it on this server'))} unter ${b(at('workspace'))} auf dem Server. Auch ${b(t('First steps'))} auf deinem Board zeigt den Weg zu einer KI.`,
      `${b(t('First steps'))} auf deinem Board zeigt dir den Weg. Hast du sie ausgeblendet, findest du ${b(t('First steps'))} im Kontomenü.`,
    ),
    h('connecting', 'Einen eigenen verbinden'),
    `Öffne ${b(at('workspace'))}. Drück bei ${b(t('On your own computer'))} auf ${b(t('Run it on your own computer'))} und gib dein Passwort ein. Ab dann kann sich auf deinem Board nichts ändern, bis sich dein Computer verbunden hat. Halte also Docker bereit. Es sind drei Schritte:`,
    list(
      `${b(t('Get the files'))}: Lade sie herunter, entpacke sie und öffne ihren Ordner in einem Terminal. Docker muss laufen.`,
      `${b(t('Save the key'))}: Die Seite zeigt ihn nur einmal, mit einem Befehl, der ihn in eine Datei schreibt, die nur du lesen kannst.`,
      `${b(t('Start it'))}: noch ein Befehl. Der erste Start dauert ein paar Minuten.`,
    ),
    `Danach übernimmt dein Computer dein Board, und du kannst deine KI verbinden. Ist der Schlüssel weg, macht ${b(t('Replace key'))} einen neuen.`,
    'Behandle den Schlüssel wie ein Passwort. Wer diesen Computer betreibt, sieht deine Chats, die Dateien, die du anhängst, und die Codes deiner Anmeldungen. Diese Person kann auch dein Board ändern und was andere davon sehen. Änderst du dein Passwort, gilt der Schlüssel nicht mehr.',
    h('disconnecting', 'Zurück auf den Server'),
    `${b(t('Disconnect your computer'))} beendet den Schlüssel jederzeit. ${b(t('Keep my board here'))} in ${b(t('First steps'))} führt dorthin. Dein Board liegt dann wieder auf dem Server, so wie dein Computer es zuletzt gespeichert hat. Für deine KI verbindest du wieder einen Computer oder lässt sie auf dem Server laufen.`,
  );
}
