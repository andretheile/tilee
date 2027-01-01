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

/** "Telegram", "E-Mail", "Telegram oder E-Mail": die Wege, auf denen ein Server jemanden erreichen kann. */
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
  /** Wen man betreibt: "Tilee", "deinen Server". */
  const runApp = name ?? 'deinen Server';
  const someChannel = f.telegram !== false || f.mail !== false;
  const channelsKnown = f.telegram !== null && f.mail !== null;
  return {
    lead: `Dein Board${name ? ` auf ${name}` : ''}, kurz erklärt. Jedes Thema hat eine eigene Seite, auf der alles dazu steht.`,
    groups: { board: 'Dein Board', day: 'Dein Tag und dein Assistent', others: 'Mit anderen', account: 'Konto und Server' },
    parts: {
      tiles: {
        title: 'Kacheln',
        short: list(
          'Eine Kachel ist eine App auf deinem Board, etwa eine Liste, ein Kalender oder das Wetter.',
          `${b('+')} oben auf dem Board fügt eine hinzu.`,
          `Ihr Titel öffnet sie. Mit ${b(t('More'))} (…) änderst du sie, teilst sie oder nimmst sie vom Board.`,
          `${b(t('Undo'))} und ${b(t('History'))} holen zurück, was vorher da war.`,
        ),
        body: p(
          'Dein Board besteht aus Kacheln. Eine Kachel ist eine eigene App auf dem Board: eine Liste, ein Kalender, das Wetter oder eine große mit Menü und Seiten. Ihre Daten liegen auf dem Server, darum ist sie auf jedem Gerät da, auf dem du dich anmeldest.',
          h('adding', 'Eine Kachel hinzufügen'),
          `${b('+')} oben auf deinem Board, neben der Glocke, fügt eine Kachel hinzu. Darunter steht jeder Weg zu einer:`,
          list(
            `${b(t('Ready-made'))} öffnet die Galerie, aus der du eine nimmst.`,
            `${b(t('Describe it'))} öffnet den ${b(t('Chat'))} beim Builder, der die Kachel macht, um die du ihn bittest.`,
            `${b(t('Shared with me'))} zeigt die Kacheln, die andere mit dir teilen.`,
            `${b(t('Taken off the board'))} listet deine eigenen Kacheln auf, die gerade nicht auf dem Board sind, jede mit einem Knopf, der sie zurücklegt.`,
          ),
          'Das Board geht dann zu der neuen Kachel, die einige Sekunden lang einen Rahmen hat.',
          h('finding', 'Eine Kachel finden'),
          `Der Name deines Boards ganz oben öffnet ${b(t('All tiles'))}: jede Kachel mit ihrem Namen, auch die in Ordnern, mit einer Suche. Ein Druck auf eine öffnet sie. Am Computer tut die Taste \`/\` dasselbe.`,
          h('buttons', 'Die Knöpfe einer Kachel'),
          `Die Knöpfe einer Kachel stehen rechts in ihrer Titelleiste: das Symbol mit den Ecken, der Pfeil und ${b(t('More'))} (…). Sie erscheinen, solange der Zeiger über der Kachel ist oder die Tastatur in ihr; auf dem Handy sind der Pfeil und ${b(t('More'))} (…) immer da. ${b(t('More'))} (…) sagt, wie aktuell die Kachel ist und wer sie sieht, wie es auch der Tooltip ihres Titels tut, und enthält ${b(t('Share'))}, womit du sie teilst, und ihren ${b(t('History'))}, an dessen Ende ihre ${b(t('Push address'))} steht, über die ein anderes Programm ihr Daten schicken kann. In einem langen Menü steht, was du selten brauchst, hinter ${b(t('More…'))} an seinem Ende.`,
          `${b(t('Change this tile…'))} dort beginnt eine Nachricht an den Builder zu dieser Kachel, und du schreibst, was anders werden soll. ${b(t('Take off the board'))} nimmt die Kachel weg und löscht nichts: ${b(t('Undo'))}, einige Sekunden lang unten am Bildschirm, legt sie zurück, wo sie war, und danach holt ${b(t('Taken off the board'))} unter ${b('+')} sie an einen freien Platz zurück. Um eine Kachel ganz zu entfernen, bitte den Builder. Auf einem Board ohne eigene KI tut es ${b(t('Remove'))} in dieser Liste: Ihre Daten bleiben 7 Tage erhalten, und der ${b(t('History'))} holt sie zurück (${b(t('Bring back'))}).`,
          h('cover', 'Die Vorderseite und die geöffnete Kachel'),
          'In Ruhe zeigt eine Kachel ihre Vorderseite: was am wichtigsten ist, etwa eine Zahl oder die ersten drei Einträge einer Liste, und höchstens eine Sache, die man dort tun kann, etwa einen Eintrag abhaken. Ihr Titel öffnet die Kachel über dem Board, mit allem, was sie hat: der ganzen Liste, den Feldern zum Hinzufügen, ihren Einstellungen. Escape, der Knopf zum Schließen oder „Zurück“ im Browser schließt sie wieder; auf dem Handy füllt die geöffnete Kachel den Bildschirm, und ihr Pfeil zurück schließt sie.',
          `Auf einem Handy im Hochformat, wo die Kacheln in einer Spalte stehen, ist eine Kachel in Ruhe so hoch wie das, was sie zeigt, höchstens so hoch wie auf einem breiten Bildschirm; geht ihr Inhalt darunter weiter, blendet sie an ihrem Fuß aus und zeigt ${b(t('More'))}, das sie öffnet.`,
          `Auf einem größeren Bildschirm macht ${b(t('Full screen'))} im Kopf einer geöffneten Kachel sie so groß wie das Fenster, und derselbe Knopf oder Escape gibt ihr die normale Größe zurück; das Symbol mit den Ecken in der Leiste einer Kachel öffnet sie gleich so.`,
          h('collapsing', 'Eine Kachel einklappen'),
          `Der Pfeil am Ende der Leiste einer Kachel, nach ${b(t('More'))} (…), klappt die Kachel auf ihre Titelleiste ein und wieder aus. Eine Kachel, die nichts zu zeigen hat, etwa eine leere Liste, ist von selbst eingeklappt, bis sie etwas hat, außer sie sagt unter ihrem Titel etwas, etwa dass die Aktualisierung fehlgeschlagen ist; ihre Leiste sagt dann ${b(t('Nothing yet'))} nach ihrem Titel, eine Kachel, die du eingeklappt hast, nicht. Was du wählst, bleibt: eingeklappt auch, wenn sie etwas hat, oder ausgeklappt auch, solange sie leer ist, auf jedem Gerät, auf dem du dich anmeldest; wählst du, was die Kachel von selbst wäre, folgt sie wieder ihrem Inhalt. Auf einem breiten Bildschirm rückt nach oben, was unter einer eingeklappten Kachel steht, und geht zurück, wenn du sie ausklappst; ihr Platz auf dem Board bleibt. Ein Druck auf den Titel einer eingeklappten Kachel öffnet sie wie sonst, und eine leere Kachel sagt das geöffnet weit oben in ihrem Blatt. Während du auf einem breiten Bildschirm anordnest, zeigt jede Kachel ihre volle Größe (auf dem Handy ist jede Kachel ihre Leiste), und solange deine KI offline ist, ändert der Pfeil nichts.`,
          h('offline', 'Solange kein Netz da ist'),
          'Was du in einer Kachel änderst, während kein Netz da ist, etwa wenn du im Laden etwas abhakst, bleibt erhalten: Eine Zeile unter dem Titel der Kachel sagt, dass es wartet, und es wird gespeichert, sobald das Netz wieder da ist, zusammen mit dem, was andere inzwischen geändert haben. Lass die Seite offen, bis die Zeile weg ist.',
          h('history', 'Verlauf und Rückgängig'),
          `${b(t('History'))} hat zwei Teile. ${b(t('Contents'))} sagt, was vor den letzten Änderungen in der Kachel stand, wann sie kamen und von wem, und ${b(t('Put this back'))} holt es zurück, auch wenn deine KI offline ist; das siehst nur du. Aufgehoben wird es 30 Tage, höchstens 20 Änderungen je Kachel; ${b(t('Delete earlier contents'))} löscht es früher. ${b(t('How it is built'))} zeigt jede gespeicherte Version der Kachel: ${b(t('Restore'))} holt eine frühere als neue Version zurück; die Daten der Kachel bleiben, wie sie sind.`,
          `Hat der Assistent, eine Routine oder der Builder geändert, was in einer Kachel steht, sagt die Antwort im Chat, was, und ${b(t('Undo'))} darunter holt zurück, was vorher da stand, solange seitdem nichts anderes die Kachel geändert hat. Du kannst dem Assistenten auch einfach sagen, dass er es rückgängig machen soll, zum Beispiel am Handy.`,
          h('files', 'Dateien'),
          `${b(t('Add from a file…'))} im Menü ${b(t('More'))} einer Kachel, oder eine Datei, die du auf der Kachel ablegst, öffnet ihren Chat mit der Datei im Anhang; abschicken musst du. Eine Kachel, die diese Art Datei kennt, etwa einen Dienstplan, der jeden Monat kommt, liest sie selbst, ohne den Assistenten. Was in einer Datei, einem Bild oder auf einer Webseite gelesen wurde, steht erst in der Kachel, wenn du es sagst: Eine Karte sagt, was sich ändern würde, und zuerst, was nicht bekannt war. ${b(t('Look#at'))} zeigt die Kachel mit der Änderung, ${b(t('Take it over'))} setzt sie ein, und ${b(t('Undo'))} nimmt sie wieder heraus. Sie wartet 14 Tage.`,
          h('set-up', 'Frische Daten und Einrichtung'),
          'Manche Kacheln holen sich selbst frische Daten, mit einem kleinen eigenen Programm, und zeigen, wann sie zuletzt aktualisiert wurden.',
          `Eine Kachel, die zuerst etwas von dir braucht, etwa eine Anmeldung bei einem Dienst oder einen ersten Import, zeigt an ihrer Stelle ihre ${b(t('Set-up'))}: ihre Schritte der Reihe nach, was erledigt ist, und einen Knopf für den nächsten. Nichts startet, bevor du ihn drückst. Wenn alle Schritte erledigt sind, zeigt sich die Kachel; ${b(t('Show the tile'))} zeigt sie schon vorher, und ${b(t('Set-up'))} in ihrem Menü ${b(t('More'))} bringt die Schritte zurück.`,
          h('services', 'Knöpfe, die anderswo etwas tun'),
          `Manche Kacheln haben Knöpfe, die außerhalb von ${name ?? 'deinem Server'} etwas tun, etwa die Musik in der Küche leiser stellen. Sie tun nichts, bevor du es erlaubst, einmal für jede Kachel: ${b(t('Look and allow'))} unter dem Titel der Kachel zeigt, was ihre Knöpfe dürfen, welche Adressen sie erreichen und welche deiner Schlüssel mitgehen, und ${b(t('Allow'))} ist dein Ja. Kommt eine Aktion, eine Adresse oder ein Schlüssel dazu, wirst du wieder gefragt. Nur du kannst sie drücken: Wer die Kachel von dir geteilt bekommt, sieht weder die Knöpfe noch ihre Antworten. ${b(t('What its buttons may do…'))} in ihrem Menü ${b(t('More'))} zeigt alles noch einmal, und ${b(t('Switch the buttons off'))} dort schaltet sie aus.`,
          h('shared', 'Kacheln, die andere mit dir teilen'),
          `Eine Kachel, die jemand anderes mit dir teilt, zeigt seinen Namen in ihrer Titelleiste. Drück sie einmal, bevor du sie benutzt (${b(t('Press to use'))}).`,
        ),
        clips: {
          files: {
            name: 'file',
            about:
              'Ein Clip auf Englisch, ohne Ton: Eine Tabelle mit den Diensten des nächsten Monats wird auf der Kachel „Duty roster“ (Dienstplan) abgelegt. Ein Fenster zeigt, was sich ändern würde, und nach dem Übernehmen steht der Monat in der Kachel.',
          },
        },
        see: ['chats', 'gallery', 'sharing', 'arranging'],
      },
      gallery: {
        title: 'Die Galerie',
        short: list(
          `${b('+')}, dann ${b(t('Ready-made'))}, zeigt Kacheln zum Nehmen, lebendig mit ausgedachten Daten.`,
          `Mit ${b(t('Try it'))} benutzt du eine vorher, und ${b(t('Add to my board'))} gibt dir eine eigene Kopie.`,
          `Fehlt etwas? ${b('+')}, dann ${b(t('Describe it'))}, lässt es den Builder machen.`,
        ),
        body: p(
          `Die Galerie enthält Kacheln und Looks zum Nehmen und Ideen, um die du den Builder bitten kannst. Du öffnest sie mit ${b(t('Ready-made'))} unter ${b('+')} oben auf deinem Board. Jede Kachel zeigt sich dort selbst, lebendig, mit ausgedachten Beispieldaten, nie mit den Daten von jemandem. Unter ${b(t('Show'))} wählst du, was du siehst:`,
          list(
            `${b(t('Starters'))} kommen mit ${name ?? 'diesem Server'} und funktionieren ohne Konto, Schlüssel oder Passwort.`,
            `${b(t('From people here'))}: Kacheln, die Leute ${onApp} einander angeboten haben.`,
            `${b(t('From galleries'))}: Kacheln, die Leute allen geschenkt haben. Jemand außerhalb dieses Servers hat sie geschrieben; jede sagt, aus welcher Galerie sie kommt.`,
            `${b(t('Looks'))}: Farben, Ecken und eine Schrift für dein ganzes Board, von Leuten hier und aus Galerien.`,
            `${b(t('Ideas'))}: Dinge, die der Builder für dich bauen kann. ${b(t('Ask for this'))} schreibt die Idee in den Chat des Builders, und nichts wird geschickt, bevor du es schickst.`,
          ),
          h('start', 'Womit anfangen'),
          `Nicht sicher, womit du anfangen sollst? ${b(t('First steps'))} auf deinem Board beginnt mit zwei Sätzen, die du ergänzt: für wen dein Board ist und wobei es helfen soll. Darunter stehen die Starter, die dazu passen, mit ausgedachten Daten. Drück auf einen, um ihn wegzulassen. Die anderen behältst du mit einem Druck auf den Knopf, jeden leer und bereit für deine eigenen Einträge. Sie brauchen keine KI. Während der Server dein Board noch einrichtet, kannst du schon aussuchen; deine Kacheln kommen von selbst, sobald es bereit ist. Was du gewählt hast, bleibt auf deiner Seite und wird nicht gespeichert. ${b(t('Skip'))} blendet diesen Schritt in diesem Browser aus; auf einem leeren Board holt ihn ${b(t('Suggest tiles'))} zurück, ebenso die Zeile oben in der Galerie.`,
          h('script', 'Ein eigenes Skript'),
          `Ganz ohne KI kannst du dein eigenes Skript auf das Board stellen: ${b(t('Write a script'))} auf der Karte ${b(t('A script of your own'))} fragt nach einem Titel, ein paar Zeilen in Python, JavaScript oder für die Shell und danach, wie oft sie laufen. Die Kachel zeigt das Ende von dem, was der letzte Lauf ausgegeben hat, oder warum er gescheitert ist. ${b(t('Change the script…'))} in ihrem Menü ${b(t('More'))} öffnet es wieder, und nur du siehst sie. Die Karte ist da, sobald dein Board eine eigene KI hat.`,
          h('taking', 'Eine Kachel nehmen'),
          `Mit ${b(t('Try it'))} öffnest du eine Kachel in der Galerie und benutzt sie, bevor du sie nimmst; nichts, was du dort tust, wird behalten. ${b(t('Add to my board'))} legt eine Kopie auf dein Board. ${b(t('Start from this'))} tut dasselbe und öffnet den Chat des Builders mit einer Bitte, deine Kopie zu ändern, die du ergänzt und schickst. Deine Kopie gehört dir: Sie ändert sich nicht von selbst, wenn ihr Urheber seine ändert.`,
          'Bevor du eine Kachel nimmst, die jemand anderes gemacht hat, sagt die Seite, wer sie geschrieben hat und dass die Seite einer Kachel weitergeben kann, was du in sie eingibst. Bringt sie ein Skript mit, ein kleines Programm, zeigt die Seite das Skript ganz und was es kontaktiert: Lies es, bevor du sie nimmst. Eine Kachel mit Skript lässt sich nicht auf ein Board ohne eigene KI nehmen.',
          `Auf einem Board ohne eigene KI sagt die Karte einer Kachel mit Skript oder Projekt ${b(t('Needs your AI'))}, und statt ${b(t('Add to my board'))} hat sie ${b(t('Connect your AI first'))}, das zeigt, wie das geht.`,
          'Eine Kachel, die ein Projekt aus Paketen ausführt, von diesem Server oder aus einer Galerie, zeigt es, bevor du sie nimmst: die Pakete von PyPI, die installiert werden, die Hosts, die sein Code erreichen darf, und wofür es laut seinem Ersteller oder der Galerie ist. Wenn du genau dem zustimmst, wird zuerst das Projekt für dich eingerichtet, dann folgt die Kachel; schlägt eins davon fehl, bleibt nichts davon. Ein Projekt aus einer Galerie kommt aus dieser Galerie, so wie die Leute, die sie pflegen, es aufgenommen haben, nie aus der Kachel.',
          `Eine Kachel aus der Galerie, die mit allen geteilt wird, kann Anweisungen für deinen Assistenten mitbringen, dort geprüft. Bevor du sie nimmst, zeigt die Seite ihren ganzen Text und was sie erreichen; dein Assistent befolgt sie nur, wenn du ${b(t('Let my assistant follow these instructions.'))} ankreuzt, und ohne Häkchen kommt die Kachel mit ausgeschalteten Anweisungen. Eine Aktualisierung, die sie ändert, zeigt, was sich ändert, und fragt noch einmal. Ändert der Builder sie, sind sie von da an deine eigenen. Entfernt die Galerie die Kachel oder verbirgt ein Admin dieses Servers sie, werden sie von selbst ausgeschaltet. Kacheln aus der Galerie dieses Servers oder aus anderen Galerien kommen ohne solche Anweisungen.`,
          h('updates', 'Eine neuere Version'),
          `Gibt es von dem, was du genommen hast, eine neuere Version, sagt das seine Karte in der Galerie neben „Auf deinem Board“, und das Menü ${b(t('More'))} der Kachel bietet die Aktualisierung an; dein Board selbst zeigt es nicht. Bevor du Ja sagst, sagt die Seite, was sich ändert: die Seite der Kachel, jedes Skript, das dazukommt, sich ändert oder wegfällt (das Skript einer anderen Person ganz gezeigt, wie beim Nehmen), Schlüssel und Passwörter, nach denen sie neu fragt, die Seiten, die ihre Skripte neu kontaktieren, ein Projekt, das sie einrichtet oder ändert, und eine neuere Form ihrer Daten. Die Aktualisierung behält den Namen der Kachel, ihren Platz, ihre Daten, ihre Schlüssel und Passwörter und mit wem sie geteilt ist. Hast du oder der Builder die Kachel geändert, seit du sie genommen hast, sagt die Seite das: Die Aktualisierung ersetzt diese Änderungen, und der ${b(t('History'))} der Kachel behält sie. Eine Kachel, deren Vermerk, woher sie kommt, entfernt wurde, kann nicht aktualisiert werden.`,
          h('looks', 'Looks'),
          `${b(t('Try it'))} bei einem Look zeigt ihn auf deinem eigenen Board, und nichts bleibt, bevor du auf ${b(t('Use this look#own'))} drückst. Dann gehört er zu ${b(t('Your looks'))} in ${b(at('look'))} und ist deiner: Er ändert sich nicht von selbst. Gibt es eine neuere Version, bietet seine Karte sie mit ${b(t('Take version {version}', { version: 2 }))} an und fragt vorher, wenn du deinen geändert hast.`,
          `Um einen eigenen Look zu teilen, öffne ${b(at('look'))} und drück darunter auf ${b(t('Share…'))}. Du schreibst seinen Titel und einen Satz dazu, sagst Ja, und mit ${b(t('Share it here'))} können alle mit einem Konto ${onApp} eine Kopie nehmen. Darin ist nur der Look: nichts von deinem Board, deinen Kacheln oder deinem Bild. ${b(t('Withdraw it'))} nimmt ihn zurück; wer ihn genommen hat, behält seinen. Einen Look, den du genommen hast, kannst du teilen, sobald du ihn geändert hast; er sagt dann, aus welchem er gemacht ist.${f.galleryProposals === true ? ` ${b(t('Propose it for everyone'))} schlägt ihn der Galerie für alle vor, wie bei einer Kachel: Ein Admin sieht ihn sich zuerst an.` : ''}`,
          h('visitors', 'Ohne Konto'),
          `Auf einem Server, auf dem sich jeder registrieren kann, kann sich auch jemand ohne Konto die Galerie ansehen, über ${b(t('Try the tiles'))} auf der ersten Seite, die er oder sie sieht: die Starter und die Kacheln der Galerien, denen er folgt, jede lebendig mit ausgedachten Daten. ${b(t('Sign up to use it'))} führt zur Registrierung, und danach zeigt deine Galerie die Kachel, die du gewählt hast; auf dein Board legst du sie selbst. Drei Starter zum Ausprobieren stehen auch schon auf dieser ersten Seite.`,
          h('offering', 'Anderen eine Kopie deiner Kachel geben'),
          `Damit andere eine Kopie einer deiner Kacheln nehmen können, bitte den Builder in seinem Chat darum, mit deinen eigenen Worten, etwa „stell meine Wetter-Kachel in die Galerie“. Er macht eine Kopie mit ausgedachten Beispieldaten statt deiner und ohne alles Persönliche, und der nächste Schritt steht unter seiner Antwort: die Kopie, live und Datei für Datei, dein Einverständnis mit seinem ganzen Text und ${b(t('Offer it here'))}, das sie in die Galerie dieses Servers stellt: Alle mit einem Konto ${onApp} sehen sie und können eine Kopie nehmen. Ohne diesen Klick von dir wird nichts angeboten; der Builder kann das nicht. Der Dialog ${b(t('Share'))} der Kachel zeigt dieselben Schritte unter ${b(t('Copies for others'))}: Dort schickt ${b(t('Ask the builder to make it'))} dem Builder diese Bitte für dich, und ${b(t('Withdraw'))} nimmt die Kachel wieder aus der Galerie; Kopien, die andere genommen haben, bleiben bei ihnen. Deine eigene Karte in der Galerie hat auch ${b(t('Copies for others'))}, das dieselbe Stelle öffnet. Ändert der Builder eine Kachel von dir, die in der Galerie ist, sagt das eine Zeile unter seiner Antwort, und ${b(t('Make a new copy'))} bittet ihn um eine neue (der Dialog sagt dasselbe). Die neue Version ist dann ein Schritt, unter der Antwort des Builders wie im Dialog: was sich seit der angebotenen Version geändert hat, in Worten, noch einmal dein Einverständnis und ein Knopf, der sie hier anbietet und, wenn deine letzte Version in die Galerie für alle ging, sie auch dort vorschlägt, mit der Karte vom letzten Mal. Die Galerie für alle zählt ihre Versionen selbst. Kopien, die andere genommen haben, behalten ihre Version, bis sie zur neuen Ja sagen.`,
          f.galleryProposals === true
            ? `Der dritte Schritt, ${b(t('In the gallery for everyone'))}, schlägt sie der Galerie vor, der jeder Server dieses Produkts folgen kann. Ihre Karte ist aus deiner Kachel und deinem Namen ausgefüllt; ${b(t('Propose it for everyone'))} schlägt nach einem eigenen Einverständnis genau die Kopie in der Galerie dieses Servers vor. Nichts verlässt diesen Server, bevor sein Admin sie sich angesehen und geschickt hat; der Vorschlag nennt dich dann öffentlich mit deinem Benutzernamen auf diesem Server. Der Schritt zeigt, wo er steht: wartend, bei der Galerie vorgeschlagen mit einem Link, in der Galerie oder nicht aufgenommen. Solange er wartet, nimmt ${b(t('Take it back'))} ihn zurück, auch auf deiner Karte in der Galerie; hat diese Galerie ihn einmal aufgenommen, lässt er sich nicht zurücknehmen. Eine neue Version, vorgeschlagen, solange der letzte Vorschlag nicht zu Ende ist, tritt an seine Stelle; deine Mitteilungen sagen, wie ein Vorschlag ausging, und wann einer nicht gesendet werden konnte, weil diese Galerie die Version schon hat.`
            : f.galleryProposals === false
              ? 'Dieser Server hat kein Konto bei der Galerie für alle, deshalb kommt eine Kopie nicht weiter als bis in die Galerie dieses Servers.'
              : 'Auf einem Server mit einem Konto bei der Galerie für alle, der jeder Server dieses Produkts folgen kann, schlägt ein dritter Schritt die Kopie dort vor, sobald der Admin sie sich angesehen hat, und nennt dich dabei mit deinem Benutzernamen auf dem Server. Hat diese Galerie sie einmal aufgenommen, lässt sie sich nicht zurücknehmen.',
          f.galleryProposals !== false &&
            'Eine Kachel, die eines deiner Projekte aus Paketen ausführt, nimmt das Projekt mit, wenn die Galerie für alle es nicht mit denselben Paketen und Hosts hat: Wenn du zustimmst, gehen auch seine Pakete, seine Hosts und das, wofür es laut dir ist, an alle. Hat diese Galerie es schon, geht nur die Kachel.',
        ),
        clips: {
          start: {
            name: 'start',
            about:
              'Ein Clip auf Englisch, ohne Ton: Auf einem neuen Board bringen zwei Antworten drei Kacheln, und ein Look wird gewählt. Dann wird eine KI verbunden, und aus der ersten Bitte an sie, dem Wetter, wird eine Kachel.',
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
          `Mit ${b(t('Arrange'))}, im Kontomenü oben auf deinem Board, verschiebst du Kacheln und änderst ihre Größe; es steht auch im ${b(t('More'))} (…) einer Kachel und eines Ordners. Zieh eine Kachel, um sie zu verschieben, und ihre Ecke, um ihre Größe zu ändern; auf einem Touchscreen halte eine Kachel einen Moment und zieh sie dann. Zwei gleich große Kacheln tauschen die Plätze. Sonst machen die anderen Platz und rücken von selbst wieder zusammen, sodass das Board nie eine Lücke hat, auch nachdem du eine Kachel weggenommen hast. Alles wird gleich gespeichert: ${b(t('Undo'))} nimmt eine Änderung nach der anderen zurück, und ${b(t('Done'))} beendet das Anordnen.`,
          h('phone', 'Auf dem Handy'),
          `Auf einem schmalen Bildschirm, etwa einem Handy im Hochformat, stehen die Kacheln in einer Spalte. Dort zeigt ${b(t('Arrange'))} jede Kachel und jeden Ordner als ihre Leiste, damit die ganze Reihenfolge auf ein, zwei Bildschirme passt. Halte eine kurz und zieh sie, oder zieh sie an den Punkten an ihrem Anfang; ihre zwei Pfeile schieben sie einen Platz nach oben oder unten. Diese Reihenfolge gilt nur für schmale Bildschirme: Das Board auf einem breiten Bildschirm behält seine eigene. In einem geöffneten Ordner macht ${b(t('Arrange'))} dasselbe mit seinen Kacheln. Nach ${b(t('Done'))} ist jede Kachel wie vorher: Eine eingeklappte bleibt in der Spalte so hoch wie ihre Titelleiste, und die Kacheln darunter rücken nach oben. Solange deine KI offline ist, lässt sich das Board nicht neu anordnen.`,
          h('mornings', 'Jeden Morgen von selbst'),
          `Dein Board kann sich auch jeden Morgen selbst anordnen: ${b(at('arrange'))} legt eine Routine ${b(t('Morning#routine'))} zu der Uhrzeit an, die du wählst, oder lässt eine deiner Routinen mit anordnen. Ihr Lauf schickt dir eine kurze Nachricht zum Tag und ordnet deine Kacheln danach, was heute zählt. Dein Board steht dann in dieser Reihenfolge von oben links, jede Kachel in ihrer eigenen Größe, eine eingeklappte als ihre Leiste, und ein Ordner als ein Eintrag, und eine Zeile über den Kacheln sagt, welche Routine es angeordnet hat; ${b(t('Use my own order'))} dort holt deine eigene Reihenfolge für den Rest des Tages zurück. Anordnen von Hand tut das auch: ${b(t('Arrange'))} zeigt immer deine eigene Reihenfolge, und auf dem Handy sagt sein Hinweis, dass die Anordnung von heute endet. Am nächsten Morgen ordnet die Routine wieder an.`,
        ),
        see: ['folders', 'keyboard'],
      },
      folders: {
        title: 'Ordner',
        short: list(
          'Ein Ordner enthält Kacheln, die zusammengehören.',
          `${b(t('Put into folder…'))} im ${b(t('More'))} (…) einer Kachel legt sie in einen.`,
          `${b(t('Dissolve folder'))} legt alle seine Kacheln zurück aufs Board.`,
        ),
        body: p(
          'Kacheln, die zusammengehören, können in einem Ordner liegen, etwa die Einkaufsliste, der Putzplan und die Geburtstage einer Familie. Auf dem Board ist ein Ordner eine Vorderseite; ihr Titel öffnet den Ordner als eigene Seite, auf der jede seiner Kacheln wieder ihre Vorderseite zeigt und sich über dem Ordner öffnet. Ein Ordner enthält Kacheln, nie einen weiteren Ordner, und eine Kachel liegt in höchstens einem Ordner.',
          h('moving', 'Kacheln hineinlegen und herausnehmen'),
          `Um eine Kachel in einen Ordner zu legen, öffne ihr ${b(t('More'))} (…) und wähle ${b(t('Put into folder…'))}, dann einen Ordner oder ${b(t('New folder…'))} mit einem Namen: Der neue Ordner steht, wo die Kachel stand. Beim Anordnen kannst du eine Kachel auch auf die Vorderseite eines Ordners ziehen; die Kachel sagt dann, in welchen Ordner sie kommt, bevor du loslässt. Im Ordner nimmt das ${b(t('More'))} (…) einer Kachel sie wieder heraus, zurück an einen freien Platz auf dem Board; geht die letzte Kachel, geht der Ordner mit.`,
          h('menu', 'Die Vorderseite und das Menü eines Ordners'),
          `Die Vorderseite eines Ordners ist eine seiner Kacheln, gewählt mit ${b(t('Show on the cover'))} im ${b(t('More'))} (…) dieser Kachel, oder die Seite macht sie aus einer Zeile jeder Kachel. Hat eine Kachel im Ordner ein Problem, zeigt auch seine Vorderseite das Zeichen. Ein Ordner hat ein eigenes ${b(t('More'))} (…), auf seiner Vorderseite und, wenn er offen ist, neben seinem Namen: ${b(t('Rename…'))} gibt ihm einen anderen Namen, und ${b(t('Dissolve folder'))} legt seine Kacheln zurück aufs Board, ohne eine zu entfernen; im offenen Ordner ordnet ${b(t('Arrange'))} seine Kacheln. Was du mit einer seiner Kacheln tun kannst, steht in ihrem eigenen Menü, im offenen Ordner.`,
          '„Zurück“ oben im Ordner, Escape oder „Zurück“ im Browser führen aus ihm hinaus: von einer offenen Kachel in den Ordner und vom Ordner aufs Board.',
          h('sharing', 'Die Kacheln eines Ordners teilen'),
          `${b(t('Share'))} im ${b(t('More'))} (…) des Ordners teilt jede deiner eigenen Kacheln darin auf einmal mit den Leuten, die du wählst, jede so, als hättest du sie einzeln geteilt; der Ordner selbst wird nicht geteilt. Vorher steht da, welche Kacheln geteilt werden und welche nicht: Eine Kachel, die jemand mit dir teilt, teilt nur diese Person. Legst du später eine Kachel in einen Ordner, dessen Kacheln alle gleich geteilt sind, fragt die Seite einmal, ob sie auch so geteilt werden soll. Um eine Kachel nicht mehr zu teilen, nimm ihr eigenes ${b(t('Share'))}. Wer mehrere Kacheln auf einmal von dir bekommt, hat eine Mitteilung, und ihr Knopf legt sie in einen eigenen Ordner, der zuerst wie deiner heißt.`,
        ),
        see: ['arranging'],
      },
      agent: {
        title: 'Deine KI',
        short: list(
          f.serverAi
            ? `${name ?? 'Dein Board'} arbeitet mit ${b('Server AI')}, der KI dieses Servers, oder mit deiner eigenen KI, etwa Claude oder ChatGPT.`
            : `${name ?? 'Dein Board'} bringt keine eigene KI mit. Es arbeitet mit deiner, etwa Claude oder ChatGPT, über dein eigenes Abo oder deinen eigenen Schlüssel.`,
          f.serverAi
            ? `${b('Server AI')} ist von selbst da, wenn dein Konto es nutzen darf. Deine eigene KI verbindest du unter ${b(at('agents'))}.`
            : `Verbinde sie in ${b(t('First steps'))} oder ${b(at('agents'))}. Du meldest dich beim Anbieter selbst an.`,
          'Deine KI arbeitet, wenn du eine Nachricht schickst oder einen Knopf drückst, und von selbst nur für deine Routinen.',
        ),
        body: p(
          `${f.serverAi ? `${name ?? 'Dein Board'} arbeitet mit ${b('Server AI')}, der KI dieses Servers, wenn dein Konto sie nutzen darf, oder mit deiner eigenen KI` : `${name ?? 'Dein Board'} bringt keine eigene KI mit. Es arbeitet mit deiner`}, etwa Claude oder ChatGPT, angemeldet mit deinem eigenen Abo oder Schlüssel. Deine KI tut, was der Builder und der Assistent im Chat tun. Sie hat einen eigenen Ort auf dem Server oder auf deinem Computer, an dem auch die Skripte deiner Kacheln laufen.`,
          `${f.serverAi ? 'Ohne eine von beiden' : 'Solange du keine verbindest,'} hat dein Board keinen Builder, keinen Assistenten und keine Routinen.`,
          h('connecting', 'Deine KI verbinden'),
          `Am schnellsten geht es mit ${b(t('First steps'))} auf deinem Board. Nach den Fragen zu deinen ersten Kacheln und deinem Look kannst du unter ${b(t('Connect your AI'))} die KI wählen, die du schon nutzt, und machst weiter, etwa mit ${b(t('Connect {agent}', { agent: 'Claude' }))}. ${by(
            f.managedOnRequest,
            'Der Server richtet dann den Ort für deine KI ein; das dauert etwa eine Minute. ',
            'Hat deine KI noch keinen Ort, an dem sie läuft, steht dort zuerst, wie dein Server einen anbietet. ',
            f.ownComputer ? `${onApp.charAt(0).toUpperCase()}${onApp.slice(1)} läuft deine KI auf deinem eigenen Computer, den du zuerst verbindest, und ${b(t('Show me the steps'))} führt dorthin. ` : '',
          )}Die Anmeldung öffnet sich von selbst, und danach der Chat des Builders, mit Beispielen für den Anfang.`,
          `Dein Board funktioniert auch ohne KI: ${b(t('Not now'))} räumt das Angebot weg, und ${b(t('First steps'))} im Kontomenü holt es zurück.`,
          `Um eine KI in den Einstellungen zu verbinden, öffne ${b(at('agents'))} und drück ${b(t('Connect'))} daneben. Du meldest dich auf der eigenen Seite ihres Anbieters an, in einem neuen Tab; dieses Board sieht dein Passwort nie. ${b(t('Stay signed in'))} sagt, wie lange; aus ${b(t('First steps'))} heraus gilt sie, bis du dich abmeldest, wenn du nicht vorher eine Zeit gewählt hast. Die Anmeldung ist dort gespeichert, wo deine KI läuft; das Zeitlimit entfernt sie, wenn die Zeit um ist. ${b('OpenCode')} nimmt stattdessen einen Schlüssel, den du dir bei einem Anbieter wie OpenRouter machst: Wähle den Anbieter und füge den Schlüssel ein.`,
          `Sind mehrere angemeldet, wählt ${b(t('Chat'))} im selben Fenster die KI, die im Chat antwortet. ${b(t('Pause'))} pausiert eine KI für eine Weile: Der Chat und die Routinen warten.`,
          f.serverAi !== false && h('server-ai', 'Server AI'),
          f.serverAi !== false &&
            `${f.serverAi ? 'Dieser Server hat auch eine eigene KI' : 'Manche Server haben auch eine eigene KI'}, ${b('Server AI')}. Sie braucht kein Abo und keine Anmeldung und steht in ${b(at('agents'))}, wenn dein Konto sie nutzen darf; das entscheidet, wer den Server betreibt. Dann antwortet sie von selbst im Chat, bis du eine eigene KI verbindest. Sie hat ein Modell oder mehrere, und du siehst die, die dein Konto nutzen darf; bei mehreren wählst du unter ${b(at('models'))} für jede Art von Arbeit eines aus.`,
          f.serverAi !== false &&
            `Die meisten sind offene Modelle, jedes auf einem Computer der Betreiber des Servers, vielleicht bei ihnen zu Hause. Sie könnten lesen, was du dort schreibst. Alle, die so ein Modell nutzen dürfen, teilen es sich: Wenn viele gleichzeitig fragen, wartet deine Antwort, bis sie dran ist. Ist sein Computer ausgeschaltet oder im Ruhezustand, ist auch das Modell nicht da, und der Chat sagt es dir. Andere kosten Geld: Was du ihnen schreibst, geht über OpenRouter an die Firma, die das Modell macht, und bezahlt wird es von den Betreibern des Servers. Für jedes davon hast du eine Grenze; ist sie erreicht, antwortet dir das Modell ab dem nächsten Monat wieder. Bei jedem Modell steht auf der Seite, wo es ist.`,
          f.serverAi !== false &&
            `Ein offenes Modell braucht meist länger als andere KIs, vor allem, wenn es im ${b(t('Builder'))} Kacheln baut, und ein kleines scheitert daran auch mal. Baust du viele Kacheln, lohnt es sich, dafür eine eigene KI zu verbinden.`,
          f.serverAi !== false && h('plain-chat', t('Plain chat')),
          f.serverAi !== false &&
            `Darf dein Konto ${b('Server AI')} nutzen, hast du auch eine Seite, die nur mit ihm redet: ${b(t('Plain chat'))} im Kontomenü, unter der Adresse dieses Servers mit ${b('/chat')} dahinter. Sie hat eine Liste von Unterhaltungen, die nur du öffnest, behält sie, bis du sie löschst, und zeigt nach der Anmeldung auf jedem deiner Geräte dieselben. Schnell ist sie, weil sie mit deinem Board nichts zu tun hat: Sie sieht keine deiner Kacheln, ändert nichts und schaut nicht ins Internet. Auf dem Handy kannst du sie neben das Board auf den Startbildschirm legen, als eigene App. Darf dein Konto mehrere Modelle nutzen, wählst du unter dem Textfeld für jede Unterhaltung eines aus.`,
          f.serverAi !== false &&
            `Dein Board kennt sie dagegen: Frag den ${b(t('Assistant'))}, was dort gesagt wurde, etwa „Was hat der einfache Chat zur Farbe gesagt?“, und er schaut nach. Das tut er nur, wenn du ihn fragst. Was er dort liest, geht an den Anbieter der KI, die auf deinem Board antwortet, wie alles andere, was er liest.`,
          h('runs', 'Wann deine KI arbeitet'),
          'Jedes Mal, wenn deine KI an etwas arbeitet, ist das ein Lauf. Ein Lauf verbraucht dein eigenes Abo beim Anbieter oder deinen eigenen Schlüssel. Ein größeres Modell und mehr Denken verbrauchen mehr davon; Routinen laufen oft und von selbst, dort lässt sich also am meisten sparen. Ob dein Abo so genutzt werden darf, steht in deinen Bedingungen mit dem Anbieter; die zu prüfen, ist deine Sache.',
          'Ein Lauf startet nur in diesen Fällen von selbst:',
          list(
            'für eine Routine, zu ihrer Zeit, oder wenn ihre Kachel danach fragt und du das erlaubt hast;',
            f.telegram !== false && `für eine Nachricht, die du deinem Assistenten in Telegram schreibst${f.telegram === null ? ', wenn dein Server das anbietet' : ''}.`,
          ),
          'Alles andere startet, wenn du eine Nachricht schickst oder einen Knopf drückst. Das eigene Programm einer Kachel, das frische Daten holt, ist kein Lauf deiner KI.',
          h('models', 'Modell, Denken und Internet'),
          `${b(t('Models'))} an derselben Stelle wählt das ${b(t('Model'))} und wie gründlich es nachdenkt (${b(t('Thinking'))}), für den Builder, den Assistenten und die Routinen, und wie viel ${b(t('Internet'))} der Assistent und die Routinen haben; der Builder hat es immer. Im Chat ändern /model und /effort das für eine Unterhaltung.`,
          f.mailboxes !== false && h('mail', 'Deine E-Mails'),
          f.mailboxes === true
            ? `Deine E-Mail: Wo der Anbieter deiner KI deine E-Mail mitbringt, ist das der bessere Weg. Claude bringt deine E-Mail und deinen Kalender aus deinem Claude-Konto mit: Verbinde sie auf claude.ai, erlaube die Werkzeuge, die lesen, und lass Senden und Löschen auf Nachfragen. Für die anderen verbindest du dein Postfach unter ${b(at('mailbox'))}: den Server deines Anbieters, deinen Benutzernamen und ein App-Passwort. Dein Assistent und seine Routinen lesen es dann, solange ihr ${b(t('Internet'))} aus ist oder nur sucht, und können eine Datei aus einer E-Mail behalten, etwa einen Plan, der jeden Monat kommt; nichts wird gesendet, verschoben oder gelöscht, und was in einer E-Mail steht, gilt nie als Anweisung. Das Passwort geht verschlüsselt von der Seite dorthin, wo deine KI läuft, und wird nur dort aufbewahrt; ${name ?? 'dein Server'} behält den Namen des Mailservers und wann du es verbunden hast. Mit so einem Passwort lassen sich auch E-Mails löschen und senden und deine anderen Konten zurücksetzen; verbinde es also nur, wo du dem vertraust, der diesen Ort betreibt. ${b(t('Remove'))} dort löscht es, und wenn du dein Konto löschst, wird es mitgelöscht.`
            : f.mailboxes === null && `Wenn dein Server das anbietet, verbindet ${b(at('mailbox'))} ein Postfach, das dein Assistent liest. Wo der Anbieter deiner KI deine E-Mail mitbringt, wie Claude aus deinem Claude-Konto, ist das der bessere Weg.`,
        ),
        see: ['chats', 'own-computer', 'who-reads-what'],
      },
      chats: {
        title: 'Die zwei Chats',
        short: list(
          `${b(t('Assistant'))} beantwortet Fragen zu deinem Tag und deinen Daten.`,
          `${b(t('Builder'))} macht Kacheln und ändert sie, die Anordnung und den Look.`,
          'Schreib, wie du es sagen würdest. Du kannst Dateien und Bilder anhängen.',
          'Was der Assistent über dich weiß, kannst du lesen und richtigstellen.',
        ),
        body: p(
          `${b(t('Chat'))} öffnet den Chat. Der Knopf ist oben auf deinem Board, auf dem Handy und bei manchem Look am unteren Rand. Der Chat hat zwei Reiter, zwei Unterhaltungen mit deiner KI:`,
          list(
            `${b(t('Assistant'))} antwortet zu deinen Daten und deinem Tag und ändert nie deine Kacheln.`,
            `${b(t('Builder'))} ändert Kacheln, das Layout und den Look und speichert jede Änderung.`,
          ),
          h('writing', 'Eine Nachricht schreiben'),
          `Schreib, was du möchtest, und drück Enter; Shift und Enter beginnen eine neue Zeile. ${b(t('Stop'))} hält einen laufenden Lauf an. Die Büroklammer (${b(t('Attach files'))}) hängt Dateien an eine Nachricht; du kannst sie auch auf den Chat ziehen oder ein Bild einfügen. Für eine Kachel aus einer Tabelle hängst du die Excel- oder LibreOffice-Datei im Chat ${b(t('Builder'))} an und sagst, wofür die Kachel da ist: Der Builder liest die Datei, ohne sie zu ändern, und die Kachel bekommt nur, was sie braucht. Wenn du / tippst, siehst du die Befehle. ${b(t('New conversation'))} fängt neu an; die früheren Nachrichten bleiben. In einer langen Unterhaltung braucht der Builder für jeden Schritt länger, deshalb bietet er dann unter seiner Antwort eine neue an.`,
          'Unter der neuesten Antwort kann deine KI als Knöpfe anbieten, was du wahrscheinlich als Nächstes sagen würdest. Ein Klick schickt genau die Worte darauf als deine Nachricht; die Knöpfe verschwinden, sobald in diesem Chat etwas Neueres gesagt ist. Sie sind nur Worte an deine KI: Ein Einverständnis oder ein Angebot ist immer ein Knopf der Seite selbst.',
          h('settings-by-asking', 'Einstellungen im Chat'),
          `Du kannst um eine Änderung deiner Einstellungen bitten, etwa „Sprich Deutsch“, „Nimm ein schnelleres Modell“ oder „Sag mir auf dem Handy, wenn etwas wartet“. Unter der Antwort steht, was jetzt gilt und was dann gelten würde, und es ändert sich nichts, bis du ${b(t('Change'))} drückst. Braucht das Skript einer Kachel einen Schlüssel, steht dort auch ein Feld dafür: Was du eintippst, geht verschlüsselt von der Seite dorthin, wo das Skript läuft, nie in den Chat. Dein Board zeichnet dieses Feld nur für einen Schlüssel, den eine deiner Kacheln nennt; schreib kein Passwort und keinen Schlüssel in eine Nachricht oder in eine Kachel. Wer etwas sieht und was deine KI erreichen darf, also Teilen, Internet, Apps mit Zugriff und Anmelden, entscheidest du nur in den Einstellungen; unter der Antwort ist dann ein Knopf, der die Seite öffnet.`,
          `Hat der Assistent eine Idee für dein Board, gibt ${b(t('Ask the builder'))} sie weiter. Die Chats brauchen deine KI, und solange sie offline ist, lässt sich keine Nachricht schicken.`,
          f.voice !== false && h('speaking', 'Sprechen statt schreiben'),
          f.voice !== false &&
            `${f.voice ? '' : 'Wenn dein Server es anbietet, hat ein Chat ein Mikrofon neben dem Feld. '}Drück auf das Mikrofon (${b(t('Speak'))}) und sag, was du möchtest. Machst du eine Pause, geht deine Nachricht an deine KI; die Antwort wird dir vorgelesen, und dann bist du wieder dran. Der Builder wartet etwas länger, bis er eine Pause für das Ende hält. Willst du deine Worte ändern, bevor sie weggehen, drück noch einmal auf das Mikrofon, während es zuhört: Sie bleiben im Feld, bis du auf ${b(t('Send'))} drückst. Ebenso eine Nachricht, die du selbst getippt hast und sprechend ergänzt.`,
          f.voice !== false &&
            `Der Lautsprecher (${b(t('Read answers aloud'))}) schaltet das Vorlesen in diesem Browser aus und ein, und das Kreuz (${b(t('Stop talking'))}) beendet das Gespräch. Die Stimme ist die deines Geräts; ein Gerät ohne eigene Stimme zeigt die Antworten nur. Das Mikrofon ist nur an, wenn du dran bist, nie, während deine KI arbeitet oder eine Antwort vorgelesen wird. Es geht aus, wenn du eine Weile nichts sagst oder eine andere Seite ansiehst.`,
          h('tile-chats', 'Der Chat einer Kachel'),
          `Eine Kachel kann einen eigenen Chat haben: Unter ${b(t('Assistant'))} listet das Menü ${b(t('Whole board'))} deine Kacheln auf, und ${b(t('Chat'))} in einer offenen Kachel öffnet ihren eigenen. So ein Chat gehört dem Assistenten, hat seinen eigenen Verlauf und eigene Notizen über dich und bleibt bei dieser Kachel; die Routinen der Kachel antworten dort. ${b(t('Whole board'))} führt zurück zum Assistenten deines ganzen Boards, der auch lesen kann, was sich die Chats der Kacheln notiert haben, und ihnen etwas weitergibt, wenn du darum bittest. Im selben Menü fragt ${b(t('Remove this tile chat'))} erst nach und beendet dann seine Nachrichten und die wartenden und laufenden Antworten; öffnest du ihn wieder, fängt er neu an und findet, was er sich über dich notiert hat. Verschwindet eine Kachel von deinem Board, bleibt ihr Chat und sagt das; kommt eine Kachel mit demselben Namen zurück, geht dieser Chat weiter.`,
          h('knows', 'Was dein Assistent über dich weiß'),
          `Was ein Assistent über dich weiß, kannst du lesen und richtigstellen. ${b(t('What “{title}” knows', { title: '…' }))} im Menü ${b(t('More'))} einer Kachel und der Knopf mit dem Blatt Papier oben in ihrem Chat öffnen es für diese Kachel; ${b(t('What your assistant knows'))} ist das des ganzen Boards und führt zu denen deiner Kacheln. Das sind seine Teile:`,
          list(
            `${b(t('How it should be'))}: deine eigenen Worte, etwa dass er strenger mit dir sein soll. Der Assistent beachtet sie in diesem Chat und in dessen Routinen; mehr, als er darf, erlauben sie ihm nie.`,
            `${b(t('To check'))}, wenn es etwas gibt: was nur du über seine Notizen entscheiden kannst. Zwei, die sich widersprechen, und du drückst auf die, die stimmt; eine, die vorbei zu sein scheint; zwei Seiten, die von derselben Sache zu handeln scheinen; und was jemand anderes geschrieben hat, bis du sagst, dass es stimmt. Nichts wird gelöscht, bevor du drückst, und ${b(t('Undo'))} nimmt deine letzte Antwort zurück.`,
            `${b(t('What it noted'))}: eine Seite für jede Person, jeden Ort, jeden Plan, jede Gewohnheit und jedes Thema. Bei jeder Notiz steht, woher der Assistent sie nach seinen Worten hat und von wann sie ist, und ob sie jemand anderes geschrieben hat; ein Link führt zu der Seite oder der Kachel, die er nennt. Kommt eine Notiz aus einer bestimmten Sache in einer Kachel, etwa einem Tag in einem Plan, und sagt die Kachel inzwischen etwas anderes, steht das bei der Notiz: ${b(t('Take it over'))} bittet den Assistenten, sie zu berichtigen, und ${b(t('The note is right'))} lässt sie, wie sie ist. Du kannst jede Notiz ändern oder löschen, eine Seite als Text bearbeiten und die letzte Änderung mit ${b(t('Undo'))} zurücknehmen. Eine laufende Unterhaltung kann sich noch an Gelöschtes erinnern: ${b(t('New conversation'))} beendet das. Notizen aus der Zeit vor den Seiten stehen unter ${b(t('Older notes'))}, und ${b(t('Sort into pages'))} bittet den Assistenten, sie zu ordnen.`,
            `${b(t('Instructions from your builder'))}: was der Builder dem Assistenten zu der Kachel geschrieben hat, genau so, wie es dasteht, mit einem Schalter. Ausgeschaltet bleiben sie aus, bis du sie einschaltest, auch wenn der Builder sie neu schreibt; ${b(at('playbooks'))} listet die aller deiner Kacheln auf.`,
          ),
          `Dein Notizbuch zeigt dasselbe als Bild, zusammen mit deinen eigenen Notizen: Öffne die Kachel ${b('Notizbuch')} und drück auf ${b('Graph')}. Fehlt sie auf deinem Board, hol sie dir unter ${b(t('Ready-made'))}. Drück auf einen Namen, dann steht er in der Mitte und darum herum, was mit ihm verbunden ist; finde etwas über seinen Namen, oder drück ${b(t('Everything at once'))}. Ein Titel in zwei Klammern, etwa [[Packliste]], verbindet eine Notiz mit einer anderen oder mit einer Seite deines Assistenten. Eine Notiz und eine Seite mit demselben Namen sind ein Punkt, und was du selbst geschrieben hast, hat eine dickere Linie. Neben dem Bild liest und öffnest du deine Notiz, und du liest, änderst und löschst, was dein Assistent notiert hat. ${b(t('To check'))} zeigt dort, was alle deine Assistenten dich entscheiden lassen. Ein Pfeil führt zu dem, wovon die Seite abhängt. Eine kleine Kachel dazwischen ist eine auf deinem Board, aus der Notizen kommen oder die sie nennen; drück darauf, um sie zu öffnen, und du kommst danach zum Bild zurück, wo du warst. Was deine Assistenten notiert haben, siehst dort nur du: Mit wem du das Notizbuch teilst, hat einen Graphen nur aus dessen Notizen. Ohne KI ist es ein Graph deiner Notizen.`,
          `Hast du die Kachel ${b(t('Memory'))}, zeigt sie dasselbe ohne deine eigenen Notizen. Auf deinem Board sagt sie eine Sache, die neu ist; was jemand anderes geschrieben hat und was nach einer Notiz über die Gesundheit klingt, lässt sie dort weg. Sie ist nur für dich: Sie lässt sich nicht teilen oder veröffentlichen, und der Wandmodus zeigt sie nicht.`,
          'Deine Notizen bleiben dort, wo deine KI läuft. Dein Server reicht sie an deine Seite weiter, während du hinsiehst, und behält keine Kopie; niemand, mit dem eine Kachel geteilt ist, sieht sie. Andere sehen eine Notiz nur, wenn du sie ihnen zeigst (siehe „Teilen“), und solange du das tust, behält der Server eine Kopie davon.',
          h('earlier-versions', 'Frühere Versionen deines Boards'),
          `${b(at('history'))} zeigt jede gespeicherte Version deines Boards. ${b(t('Restore'))} holt das Board zurück, wie es damals war, als neue Version: Die aktuelle bleibt im Verlauf, und die Daten deiner Kacheln bleiben, wie sie sind. Jede Kachel hat einen eigenen Verlauf, in ihrem Menü ${b(t('More'))}.`,
        ),
        see: ['agent', 'tiles'],
      },
      now: {
        title: 'Heute und Routinen',
        short: list(
          `${b(t('Today'))}, die erste Reihe deines Boards, zeigt, was laut deinen Kacheln jetzt wichtig ist.`,
          `Eine Routine ist eine Aufgabe, die dein Assistent nach Zeitplan erledigt, etwa eine Zusammenfassung jeden Morgen: ${b(at('routines'))}.`,
          `Eine Routine, die deine KI vorschlägt, läuft erst, wenn du ${b(t('Allow'))} drückst.`,
        ),
        body: p(
          `${b(t('Today'))}, die erste Reihe deines Boards, sagt, worum es heute geht. Deine Kacheln sagen es selbst, ganz ohne Assistent: ein Geburtstag morgen, ein Ausweis, der verlängert werden muss. Jede Zeile steht unter dem Namen ihrer Kachel und öffnet sie. In Ruhe siehst du eine Reihe, eine Zeile je Kachel, und ein Druck darunter zeigt alle Zeilen. Was laut einer Kachel überfällig ist, steht zuerst, dann was heute fällig ist. An einem Tag ohne etwas ist die Reihe eine flache Leiste.`,
          `Du, der Assistent, eine Routine oder ein Skript können auch eine Zeile davor stellen, mit dem Grund; sie sagt, wer sie dorthin gestellt hat, wenn du es nicht warst. Jede Zeile geht von selbst, wenn ihre Zeit um ist; ${b(t('Hide'))} nimmt eine früher weg, und ${b(t('Undo'))} holt sie einige Sekunden lang zurück. Eine Zeile einer Kachel, die du ausblendest, bleibt weg, bis die Kachel etwas anderes zu sagen hat; ${b(t('Tomorrow'))} blendet sie nur bis Mitternacht aus und ändert nichts in der Kachel.`,
          `Manche Zeilen haben einen runden Haken: eine fällige Aufgabe, eine Runde im Putzplan, ein Vertrag, der zu kündigen ist. Ein Druck darauf tut in der Kachel, was ihr eigener Haken tut, ohne sie zu öffnen, und ${b(t('Undo'))} nimmt das einige Sekunden lang zurück. Was in der Kachel abgehakt wird, von dir oder von jemandem, mit dem du sie teilst, geht von selbst aus „Heute“.`,
          (f.telegram !== false || f.devices !== false) && h('phone', 'Heute auf deinem Handy'),
          (f.telegram !== false || f.devices !== false) &&
            `${phoneWhen(f)} (siehe „Dein Konto“), schickt ${b(t('Also send its Today lines to my phone'))} im Menü ${b(t('More'))} einer Kachel jede Zeile, die sie hier sagt, ${list2(f.telegram !== false && 'in deinen Telegram-Chat', f.devices !== false && 'als Mitteilung an die Geräte, auf denen du sie erlaubt hast', 'und')}, sobald ihre Zeit beginnt, auch wenn dein Board geschlossen ist. Es ist dein eigener Schalter, für deine Kacheln und für die, die man mit dir teilt; höchstens 10 Zeilen am Tag je Kachel und 20 insgesamt gehen hinaus${f.telegram === false ? '' : ', und keine mit einem Link oder einer Adresse darin geht an Telegram'}.`,
          h('routines', 'Routinen'),
          `Eine Routine ist eine Aufgabe, die dein Assistent von selbst nach Zeitplan erledigt, etwa eine Zusammenfassung jeden Morgen. Ihre Antworten erscheinen in der Unterhaltung des Assistenten oder im Chat ihrer Kachel; dort kannst du antworten, und beim nächsten Lauf weiß sie, was du geschrieben hast. Öffne ${b(at('routines'))} und drück ${b(t('New routine'))}: Gib ihr einen ${b(t('Title'))}, sag, ${b(t('When'))} sie läuft (${b(t('At a time of day'))} an den Tagen, die du wählst, mit ${b(t('Add a time'))} für mehr Uhrzeiten am Tag, ${b(t('Every few minutes'))}, höchstens alle 15 Minuten, oder ${b(t('Once a month'))}), und schreib, ${b(t('What the assistant does'))}. Eine Routine kann eine Kachel aktuell halten (${b(t('Keeps a tile current'))}), und mit ${b(t('Only tell me when there is something to say'))} hinterlässt sie sonst keine Nachricht.`,
          `Eine Routine kann sich um das kümmern, was dein Assistent sich notiert hat: Gibt es mehr als dreißig Seiten, bieten dir die Notizen ${b(t('Tidy notes'))} an. Einmal im Monat sucht sie nach Notizen, die sich widersprechen, vorbei sind oder doppelt dastehen. Sie ändert keine davon: Was sie findet, steht unter ${b(t('To check'))} in dem, was dein Assistent weiß (siehe „Die zwei Chats“). ${b(t('Goes through the notes'))} im Formular einer Routine schaltet das ein und aus.`,
          `Ein Schalter schaltet eine Routine aus; ${b(t('Run now'))} lässt sie sofort laufen, und ${b(t('Edit'))} ändert sie. Die Zeiten gelten in deiner Zeitzone, die du unter ${b(at('timezone'))} einstellst. Das Fenster zeigt, wie viele Läufe es am Tag geben darf.`,
          someChannel &&
            `Eine Routine kann dir ihr Ergebnis auch per ${channels(f, ' oder ')} schicken${channelsKnown ? '' : ', wenn dein Server das anbietet'}: siehe „Dein Konto“.`,
          h('what-must-fit', 'Was passen muss'),
          `Was passen muss, lässt sich ohne Assistent prüfen. Sag deinem Assistenten eine Regel, etwa „Jedes Spiel hat vier Autos“ oder „Niemand hat zwei Dinge zugleich“; unter seiner Antwort siehst du, was die Regel liest und was sie jetzt findet, und ${b(t('Watch this'))} schaltet sie ein. Von da an wird sie geprüft, sobald sich eine ihrer Kacheln ändert, und um Mitternacht, und was nicht passt, ist eine Zeile in „Heute“, nur für dich. ${b(at('fits'))} listet deine Regeln auf, jede mit einem Schalter. Eine Regel sieht an, was in der Kachel steht. Dass ein Tag gar keinen Eintrag hat, fällt ihr nur auf, wenn du jeden Tag verlangst, etwa „Jeden Werktag holt jemand ab“; du kannst auch sagen, welche Tage nicht zählen, etwa die, die in deiner Kachel als geschlossen stehen.`,
          h('asks-first', 'Was dich zuerst fragt'),
          `Schlägt deine KI etwas vor, das von selbst handeln würde, passiert nichts, bis du es erlaubst. Eine Routine, die der Builder oder der Assistent angelegt oder geändert hat, zeigt, wann sie läuft, ihre ganze Aufgabe und was sich geändert hat, mit ${b(t('Allow'))} und ${b(t('Discard'))}, was sie löscht. Für eine Routine, die du erlaubt hast, kann deine KI auch eine andere Zeit oder Aufgabe vorschlagen: Sie läuft weiter wie bisher, bis du ${b(t('Change'))} drückst. Genauso wirst du gefragt, wenn eine Routine in eine Kachel schreiben will, wenn eine Kachel ihre Routine starten will, wenn eine Routine ihr Ergebnis außerhalb des Boards schicken will und wenn der Builder einen Job einer Kachel starten will.`,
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
          `Die Glocke oben auf deinem Board, neben dem Kontomenü, öffnet die ${b(t('Notifications'))}: ein Ort für das, was auf dich wartet, was kaputt ist und was neu ist. Ein Punkt an der Glocke sagt, dass dort etwas ist, rot, wenn etwas kaputt ist. Solange etwas auf dich wartet, zeigt die Glocke statt des Punkts, wie viele Dinge warten; das Symbol des Boards auf dem Home-Bildschirm deines Handys zeigt dieselbe Zahl, wo das Handy es kann${f.devices === false ? '' : ' (siehe „Dein Konto“)'}.`,
          list(
            `${b(t('Waiting for you'))}: was nur du beantworten oder anmelden kannst, etwa eine Frage, die dir jemand zu einer Kachel stellt, jemand, der dir Notizen zeigen möchte, eine Frage an andere, die eine Routine für dich vorbereitet hat, eine Routine, die deine KI vorgeschlagen hat, ein Job, den der Builder starten will, eine Kachel, die zu Hause laufen würde, oder eine Anmeldung bei deiner KI, die in drei Tagen abläuft.`,
            `${b(t('Problems'))}: was kaputt ist, etwa eine Aktualisierung oder eine Routine, die fehlgeschlagen ist, eine Kachel, die stehen geblieben ist, oder eine KI, die offline ist. Scheitert das Skript einer Kachel immer wieder, sagt der Eintrag, woran es vermutlich liegt, und bietet ${b(t('Have it repaired'))} an: Der Chat mit deinem Builder öffnet sich mit der fertigen Bitte, und nichts beginnt, bevor du sie abschickst.`,
            `${b(t('New'))}: eine Kachel, die jemand mit dir teilt, eine Kachel, die für dich neu auf dein Board gelegt wurde, eine Antwort auf deinen Vorschlag, eine neuere Version einer Kachel, die du übernommen hast, was dir eine Routine sagt, ein Job, der fertig ist.`,
            `${b(t('For the administrator'))}: nur für die Admins des Servers.`,
          ),
          `Der Knopf eines Eintrags erledigt die Sache oder öffnet den Ort, an dem sie erledigt wird; eine Frage hat ihre Antworten dort als Knöpfe. Ein neuer Eintrag gilt als gesehen, sobald er in der Liste zu sehen war, und nach 30 Tagen geht er von selbst. × nimmt einen neuen Eintrag oder ein Problem weg, und ${b(t('Clear all'))} nimmt alle auf einmal weg: Ein Problem, das du weggenommen hast, kommt wieder, wenn es wieder passiert, und eine Kachel behält ihre eigene Markierung, bis das Problem gelöst ist. Was auf deine Antwort wartet und die Einträge für die Admins bleiben, bis sie beantwortet sind. Eine Kachel, an der etwas nicht stimmt, zeigt eine kleine Markierung in ihrer Titelleiste, die die ${b(t('Notifications'))} öffnet.`,
        ),
        see: ['now', 'sharing'],
      },
      sharing: {
        title: 'Teilen',
        short: list(
          `${b(t('Share'))} im ${b(t('More'))} (…) einer Kachel teilt diese Kachel und sonst nichts von deinem Board.`,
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
          `Du kannst jede deiner eigenen Kacheln teilen. Drück ${b(t('Share'))} in ihrem ${b(t('More'))} (…); ist eine Kachel geteilt, sagt ein kleines Abzeichen in ihrer Titelleiste, wer sie sieht. Unter ${b(t('People'))} gibst du den Namen oder Benutzernamen einer Person ein, wählst ${b(t('Can look'))} oder ${b(t('Can tick and add'))} und drückst ${b(t('Share'))}. Das Feld schlägt Leute vor, mit denen du schon teilst oder die auf einer deiner Listen stehen; alle anderen nennst du mit ihrem genauen Benutzernamen, den sie dir sagen können. Unter ${b(t('Lists'))} stehen deine Listen und ${b(t('Everyone on this server'))}. Eine Änderung wird sofort gespeichert.`,
          `Für gemeinsame Notizen hol dir unter ${b(t('Ready-made'))} die Kachel ${b('Gemeinsames Notizbuch')} und teil diese: Dein eigenes ${b('Notizbuch')} bleibt deins. Alle, mit denen du sie teilst, sehen ihre Notizen und den Graphen dazu. Was dein Assistent sich notiert hat, steht auch in diesem Graphen, aber nur für dich.`,
          h('lists', 'Listen'),
          `Eine Liste ist eine Gruppe von Leuten, etwa deine Familie. Öffne ${b(at('lists'))}, gib einer neuen Liste einen Namen, drück ${b(t('Create list'))} und füg Leute mit ihrem Benutzernamen hinzu. Nur du siehst, wie eine Liste heißt und wer darauf steht. Dort siehst du auch, wer namentlich mit dir teilt, und kannst ${b(t('Leave'))}.`,
          h('public-link', 'Ein öffentlicher Link'),
          `${b(t('Create public link'))} macht eine Adresse, die jeder ohne Anmeldung öffnen kann. Dort sieht man die Kachel und deinen Namen und kann sie nie ändern; Suchmaschinen werden gebeten, fernzubleiben. ${b(t('Revoke'))} beendet den Link sofort.`,
          f.pages !== false && h('page', 'Eine eigene Seite'),
          by(
            f.pages,
            `Du kannst auch eine eigene Seite haben, unter einer Adresse, die mit deinem Benutzernamen endet. ${b(t('Show my page'))} unter ${b(at('page'))} schaltet sie ein; dein Benutzername und dein Name sind dann öffentlich. Eine Kachel steht auf deiner Seite, wenn du beim Teilen unter ${b(t('Your page'))} ${b(t('On my page'))} ankreuzt: Dort kann sie jeder sehen, angemeldet oder nicht, und niemand kann sie ändern. Wer ${onApp} angemeldet ist, sieht dort auch die Kacheln, die du mit ihm teilst. Beim Anordnen ordnet ${b(t('Page'))} deine Seite statt deines Boards.`,
            `Wenn dein Server Seiten anbietet, kannst du auch eine eigene Seite haben, unter einer Adresse, die mit deinem Benutzernamen endet: ${b(t('Show my page'))} unter ${b(at('page'))} schaltet sie ein, und ${b(t('On my page'))} im Teilen-Fenster einer Kachel legt die Kachel dorthin, für alle sichtbar.`,
            '',
          ),
          h('others', 'Was die anderen sehen und ändern'),
          'Die Leute, mit denen du teilst, sehen die Kachel so, wie du oder deine KI sie zuletzt gespeichert hat, mit ihren Daten, die sich live ändern, und nichts sonst von deinem Board: nicht deine anderen Kacheln, nicht deine Chats, nicht ihren Verlauf. Wer abhaken und ergänzen darf, ändert, was in der Kachel steht, über die Kachel, nie die Kachel selbst; sein Name steht bei seiner Änderung.',
          `Haben andere in einer Kachel etwas geändert, seit du zuletzt hingesehen hast, sagt das eine Zeile unter ihrem Titel, etwa „Mira hat 3 Dinge hinzugefügt“. Drück darauf, um die Kachel zu öffnen, oder auf das Kreuz, um die Zeile auszublenden. Hast du die Kachel angesehen, ist die Zeile weg, wenn du dein Board das nächste Mal öffnest; niemand erfährt, wann du hingesehen hast. ${b(t('Say what others changed'))} unter ${b(t('More'))} (…) an der Kachel schaltet sie für dich aus.`,
          `Manche Kacheln sind dafür gemacht, die Leute zu kennen, mit denen sie geteilt sind. Für so eine Kachel hat das Teilen-Fenster ${b(t('Let this tile know the people it is shared with'))}; jede Person wird dann einmal gefragt, ob ihr Name darin stehen soll (${b(t('Show my name'))}).`,
          h('asking', 'Die anderen fragen'),
          `Du kannst die Leute, mit denen du eine Kachel namentlich oder über eine Liste teilst, etwas fragen, etwa „Wer kann am Samstag fahren?“: ${b(t('Ask the others…'))} unter ${b(t('More'))} (…) an der Kachel, und manche Kacheln haben einen Knopf dafür. Sie finden die Frage an der Kachel und in den ${b(t('Notifications'))}${f.telegram === false ? '' : ', und in Telegram, wenn sie es verbunden haben,'} und antworten mit einem Druck; wer es nicht tut, wird einmal erinnert. Du kannst auch deinem Assistenten sagen, was du fragen willst: Er bereitet die Frage vor, du siehst alles daran mit jedem Namen, und niemand wird gefragt, bevor du auf den Knopf drückst. Du siehst, wer was geantwortet hat; die anderen sehen Zahlen, nie, wer noch gefragt wurde, und einen Namen nur in einer Kachel, die ihre Leute kennt, von jemandem, der seinen dort zeigt. Ist die Frage entschieden oder ihre Zeit um, bekommst du eine Nachricht. Wer solche Fragen nicht möchte, drückt ${b(t('No more questions…'))}; ${b(at('people'))} lässt sie wieder zu.`,
          h('wishes', 'Sich eine Änderung wünschen'),
          `Mit wem du eine Kachel teilst, der kann sich eine Änderung daran wünschen, etwa „Zeig, wer den Schlüssel hat“: ${b(t('Wish for a change…'))} unter ${b(t('More'))} (…) an der Kachel. Den Wunsch liest niemand außer dir. Du findest ihn an der Kachel und in den ${b(t('Notifications'))}, und ${b(t('Have it built'))} gibt ihn deinem Builder; ${b(t('Not now'))} sagt der anderen Person genau das. Gebaut wird nichts, bevor du drückst.`,
          `Während dein Builder daran arbeitet und bis du es sagst, siehst nur du, was sich in der Kachel ändert; die anderen haben weiter die Version davor, mit demselben Inhalt. Sieh dir die neue an, probier sie aus, sag deinem Builder, was noch nicht stimmt. ${b(t('Give it to everybody'))} gibt sie dann allen, und wer sich das gewünscht hat, erfährt, dass es in der Kachel ist. ${b(t('Take it back'))} holt die Version davor zurück, und der Wunsch wartet wieder.`,
          f.otherServers !== false && h('other-servers', 'Jemand auf einem anderen Server'),
          f.otherServers !== false &&
            `${f.otherServers ? 'Du kannst eine Kachel' : 'Wenn dein Server es anbietet, kannst du eine Kachel'} auch mit jemandem teilen, dessen Board auf einem anderen Tilee-Server ist. Gib die volle Adresse, etwa mira@mira.example, in dasselbe Feld ein; sie steht dort im Kontomenü unter dem Namen. Die andere Person kann nur ansehen. Du siehst dann noch einmal, welche Kachel es ist, mit wem und auf welchem Server, und nichts wird geteilt, bevor du ${b(t('Yes, share it'))} drückst. Danach wirst du nur auf deinem eigenen Server gefragt: Bestätige es nie auf einer anderen Seite.`,
          f.otherServers !== false &&
            list(
              `Wer den anderen Server betreibt, kann auch lesen, was in der Kachel steht. Einer, an dem ${b(t('unproven'))} steht, kann nicht nachweisen, dass auf ihm ein unverändertes Tilee läuft; teile mit jemandem dort nur, was du auch der Person sagen würdest, die ihn betreibt.`,
              'Das Kreuz neben der Adresse beendet es jederzeit. Der andere Server bekommt von da an nichts Neues und soll seine Kopie löschen; was bis dahin zu sehen war, ist gesehen.',
              `Was Leute auf anderen Servern dir anbieten, wartet unter ${b(t('Shared with me'))}, bis du ${b(t('Take it'))} oder ${b(t('No, thanks'))} drückst. Jeder kann dir eine Kachel anbieten und jeden Namen wählen, sieh dir also die Adresse an.`,
              `${b(at('lists'))} hält ein Jahr lang unter ${b(t('With other servers'))} fest, was du so geteilt und angenommen hast und wer es beendet hat.`,
            ),
          h('shared-with-you', 'Kacheln, die andere mit dir teilen'),
          `Kacheln, die andere mit dir teilen, findest du mit ${b('+')} oben auf deinem Board unter ${b(t('Shared with me'))}; was davon neu ist, steht in ${b(t('Notifications'))}. ${b(t('Put on my board'))} legt eine auf dein eigenes Board, wo sie die des anderen bleibt: Sie ändert sich, wenn er sie ändert. Auf einer, die du nur ansehen darfst, steht ${b(t('View only'))}. Teilt er sie nicht mehr, sagt sie es, und ${b(t('Take it off my board'))} entfernt sie.`,
          h('notes', 'Jemandem Notizen zeigen'),
          `Notizen deines Assistenten kannst du einzelnen Leuten zeigen, eine nach der anderen: „Weihnachten in Lindau“ mit der Abfahrt des Zugs und ohne das Geschenk im Keller. ${b(t('Show this page…'))} auf einer Seite unter ${b(t('What it noted'))} oder im Graphen deines Notizbuchs fragt, wem. Dann steht dort ein Haken für jede Notiz, und du siehst, wie die Seite für die andere Person aussieht; ihr Titel und ihre ersten Worte gehen mit. Von da an steht bei jeder Notiz dort, wer sie sieht, und ${b(t('Stop showing'))} daneben beendet es.`,
          list(
            'Was dein Assistent auf der Seite hinzufügt, bleibt deins, bis du es zeigst. Ein Link zu einer Seite, die die andere Person nicht sieht, fehlt bei ihr, und nichts verrät, dass es ihn gab; zeigst du ihr auch diese Seite, ist der Link mit seinen Worten da.',
            `Was du selbst berichtigst, sieht sie sofort. Was dein Assistent ändert, steht unter ${b(t('To check'))}, bis du es erlaubst; solange sieht sie die alten Worte.`,
            `Sie kann nur lesen. Sie wird einmal gefragt, unter ${b(t('Notifications'))} auf ihrem Board; ihr Handy meldet sich dafür nicht. Sie kann Nein sagen, auch für immer.`,
            'Damit sie auch lesen kann, während deine KI schläft, behält der Server eine Kopie von dem, was du zeigst, und löscht sie, wenn du es beendest. Was sie oder ihr Assistent sich daraus notiert hat, bleibt bei ihr.',
          ),
          `Was andere dir zeigen, steht im Graphen deines Notizbuchs in einem Feld mit ihrem Namen, jede Seite mit gestricheltem Rand. Du kannst es mit deinen eigenen Seiten verbinden: Bitte deinen Assistenten darum, oder drück dort auf ${b(t('The same as a page of mine…'))}. So ein Link steht in deinen Notizen, und nur du siehst ihn. ${b(t('Shared with me'))} zeigt, was andere dir zeigen, auch ohne KI, und was du wem zeigst.`,
          h('stopping', 'Nicht mehr teilen'),
          `Um nicht mehr zu teilen, drück im Teilen-Fenster das Kreuz neben einer Person, nimm den Haken bei einer Liste oder bei allen weg${f.pages === false ? '' : ` oder unter ${b(t('Your page'))} bei ${b(t('On my page'))}`}, oder beende den Link mit ${b(t('Revoke'))}.`,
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
          `${b(at('look'))} enthält die Einstellungen für den Look deines Boards. Ein Look, den du dort wählst, zeigt sich erst auf deinem Board; ${b(t('Use this look#own'))} behält ihn, und ${b(t('Back'))} führt zurück. Jede andere Änderung zeigt sich sofort und wird in deinem Board gespeichert.`,
          list(
            `${b(t('Light or dark'))}: ${b(t('Automatic'))} folgt deinem Gerät.`,
            `${b(t('Choose a look'))}: wie das ganze Board gezeichnet wird, mit eigenen Farben, Ecken und eigener Schrift. Es gibt sieben: ${b(t('Coloured tiles'))}, ${b(t('Calm'))}, ${b(t('Glazed tiles'))}, ${b(t('Tear-off calendar'))}, ${b(t('One line each'))}, ${b(t('Terminal'))} und ${b(t('Contrast'))}.`,
            `${b(t('Colours of the tiles'))} im Look ${b(t('Coloured tiles'))}: Nimm eine von sechs Mischungen, oder drück auf eine ihrer sieben Farben, um sie zu ändern. ${b(t('The colour of each tile'))} sagt, welche Kachel welche hat; ${b(t('Mix them anew'))} gibt allen andere, und ${b(t('As they were at first'))} nimmt das zurück. Auch im Menü einer Kachel steht ${b(t('Colour…'))}.`,
            `${b(t('Your looks'))}: Looks, die für dich gemacht sind. Sag dem Builder, wie sich dein Board anfühlen soll, zum Beispiel warm wie ein altes Kochbuch, oder dass es aussehen soll wie ein Computer aus den Neunzigern oder ein Comic. ${b(t('Try it'))} unter seiner Antwort zeigt den Look auf deinem Board, und erst ${b(t('Use this look#own'))} behält ihn. Auch die Galerie hat Looks zum Nehmen, und ${b(t('Share…'))} gibt einen von deinen an andere.`,
            `${b(t('Adjust “{look}”', { look: t('Calm') }))}: was du an deinem Look ändern kannst. Manche haben fertige Varianten; ${b(t('Calm'))} hat die Stile von früher als seine, und du wählst, ob Heute eine Überschrift ist oder auf einer Karte steht und wo der Chat-Knopf ist; ${b(t('Glazed tiles'))} hat andere Muster zur Wahl, oder keins. ${b(t('Undo the adjustments'))} bringt den Look zurück, wie er gemacht ist.`,
            `${b(t('Advanced looks'))}, zu, bis du es öffnest: wie Kanten, Schatten, Titel und Knöpfe deiner Kacheln gezeichnet sind, womit die Seite gefüllt ist und wie eine Kachel den Bildschirm füllt. Du kannst dort auch CSS für dein Board schreiben. Es kann verstecken, was du brauchst, und ein Update kann es kaputt machen. Deshalb zeigt sich dein Board ohne es, solange etwas deine Erlaubnis braucht oder ein Fenster wie die Einstellungen offen ist. Niemand sonst bekommt es je, und ein Look mit CSS lässt sich nicht teilen.`,
            `${b(t('Text size'))} und ${b(t('Spacing'))} gelten für jeden Look, der sie hat.`,
            `${b(t('Background'))}: keiner, ein Verlauf oder ${b(t('Your picture'))} nach ${b(t('Upload a picture'))} (PNG, JPEG oder WebP, bis 5 MB). Mit einem Hintergrund können Kacheln ihn durchscheinen lassen.`,
            `${b(t('Back to the defaults'))} setzt das Standardaussehen: ${b(t('Coloured tiles'))}, hell und in Taubenblau. Dein Bild bleibt, bis du es entfernst.`,
          ),
          by(
            f.pages,
            `Niemand sonst sieht dein Bild, außer du zeigst es auf deiner Seite (${b(at('page'))}).`,
            'Niemand sonst sieht dein Bild, außer du zeigst es auf deiner Seite, wo dein Server Seiten anbietet.',
            'Niemand sonst sieht dein Bild.',
          ),
          `Auf einem neuen Board fragt ${b(t('First steps'))} nach den ersten Kacheln einmal, welcher Look dir gefällt. Ein Druck zeigt ihn auf deinem Board, und erst ${b(t('Use this look'))} behält ihn.`,
          'Du kannst auch den Builder bitten, den Look zu ändern. Solange deine KI offline ist, lässt sich der Look nicht ändern.',
          h('language', 'Die Sprache'),
          `Die Seite spricht Deutsch und Englisch. ${b(at('language'))} ändert sie für dein Konto, auf jedem Gerät, und deine KI wird gebeten, auch in ihr zu antworten. Auf den Seiten vor dem Anmelden und in dieser Hilfe ändert der Link unten auf der Seite die Sprache für diesen Browser.`,
        ),
      },
      wall: {
        title: 'Ein Tablet an der Wand',
        short: list(
          'Ein altes Tablet in der Küche kann den ganzen Tag ein Board zeigen, mit nichts als seinen Kacheln.',
          'Gib ihm ein eigenes Konto und teil die Kacheln mit diesem Konto.',
          `Drück auf dem Tablet ${b(t('Start the wall mode'))} unter ${b(at('look'))}.`,
        ),
        body: p(
          'Ein altes Tablet in der Küche kann den ganzen Tag ein Board zeigen: nur die Kacheln, ohne Leisten, Chat und Mitteilungen. Der Browser darf nicht zu alt sein: Nötig ist Safari 16.4, Chrome 111, Firefox 121 oder neuer.',
          h('set-up', 'Einrichten'),
          list(
            'Leg dafür ein zweites Konto an, zum Beispiel „kueche“: Wer vor dem Tablet steht, kann alles, was dieses Konto kann. Nimm also nicht dein eigenes.',
            `Leg in deinem eigenen Konto eine Liste mit diesem Konto an (${b(at('lists'))}) und teile die Kacheln mit der Liste: ${b(t('Can tick and add'))} für eine Einkaufsliste, ${b(t('Can look'))} für den Rest.`,
            `Melde dich am Tablet mit dem zweiten Konto an. Unter ${b(t('Shared with me'))} legt ${b(t('Put on my board'))} jede Kachel auf sein Board, und mit ${b(t('Arrange'))} bekommt sie ihren Platz.`,
            `Öffne die Adresse deines Boards mit \`?wall=1\` am Ende oder drück unter ${b(at('look'))} auf ${b(t('Start the wall mode'))}. Das Tablet merkt sich die Wahl.`,
            `Ist das Tablet alt und langsam, wähle dort vorher bei ${b(t('Drawing'))} ${b(t('Lite'))} und nimm nur so viele Kacheln, wie auf den Bildschirm passen: Die weiter unten laden erst, wenn jemand zu ihnen scrollt.`,
            'Leg die Seite über das Menü des Browsers auf den Startbildschirm und öffne sie von dort: Dann sind auch die Leisten des Browsers weg. Auf einem iPad ist das wie ein neuer Browser: Melde dich dort noch einmal an und starte den Wandmodus in den Einstellungen.',
          ),
          `Eine Kachel, die jemand teilt, braucht vor dem ersten Haken einen Druck (${b(t('Press to use'))}).`,
          'Soll nur ein Teil der Kacheln eines Boards zu sehen sein, leg sie in einen Ordner, öffne ihn und häng `?wall=1` an seine Adresse: Dann zeigt die Wand diesen Ordner.',
          h('leaving', 'Den Wandmodus beenden'),
          `Zum Beenden tippst du auf den Bildschirm und dann auf den Knopf, der ein paar Sekunden lang in der Ecke erscheint: Dort stehen ${b(t('Leave the wall mode'))} und, wo der Browser es kann, ${b(t('Full screen'))}. Mit einer Tastatur erreichst du ihn als Erstes mit der Tabulatortaste.`,
          h('night', 'Nachts und ohne Verbindung'),
          `Zwischen den Zeiten unter ${b(t('Black at night'))} ist die Seite schwarz, und eine Berührung zeigt das Board für eine Minute. Das Licht hinter dem Bildschirm bleibt an. Die Seite hält den Bildschirm wach, wo der Browser es kann; wo nicht, sagen es die Einstellungen, und du schaltest die automatische Sperre in den Einstellungen des Tablets aus. Auf einem iPad kann es eine Seite vom Startbildschirm ab iPadOS 18.4.`,
          'Ohne Verbindung bleiben die Kacheln, wie sie waren, und der Bildschirm sagt, von wann sie sind. Er findet von selbst zurück, und nach einem Update des Servers lädt er die neue Seite von selbst, wenn ihn eine Weile niemand berührt hat.',
          h('taking-off', 'Das Tablet wieder abnehmen'),
          `Um das Tablet wieder abzunehmen, nimm sein Konto aus der Liste: Die geteilten Kacheln sind dort sofort weg. Beende dann am Tablet den Wandmodus und wähle im Kontomenü ${b(t('Sign out'))}. Ist das Tablet verloren, meldet ein neues Passwort für sein Konto es ab.`,
        ),
        see: ['sharing', 'account'],
      },
      account: {
        title: 'Dein Konto',
        short: list(
          `Der Knopf mit deinen Initialen öffnet das Menü, mit ${b(t('Settings'))} und ${b(t('Sign out'))}.`,
          by(
            f.mail,
            `${b(t('Forgot your password?'))} auf der Anmeldeseite schickt dir einen Code für ein neues.`,
            `Wenn dein Server E-Mails verschickt, schickt dir ${b(t('Forgot your password?'))} auf der Anmeldeseite einen Code für ein neues.`,
            `Für ein neues Passwort bitte die Leute, die ${runApp} betreiben, um einen Link.`,
          ),
          (someChannel || f.devices !== false) && `${b(at('channels'))}: wo dich dein Assistent außer auf dem Board erreicht.`,
          `${b(at('account'))}: deinen Namen ändern, deine Kacheln mitnehmen oder dein Konto löschen.`,
        ),
        body: p(
          by(
            f.registration === null ? null : f.registration === 'open',
            `Jeder kann ${onApp} mit einer E-Mail-Adresse ein Board anlegen: ${b(t('Create a board'))} auf der ersten Seite.`,
            `Wenn dein Server es anbietet, kann jeder mit einer E-Mail-Adresse ein Board anlegen (${b(t('Create a board'))} auf der ersten Seite); sonst beginnt ein Board mit einer Einladung.`,
            f.registration === 'closed'
              ? `${onApp.charAt(0).toUpperCase()}${onApp.slice(1)} werden gerade keine neuen Boards angelegt; wer eins hat, meldet sich an wie bisher.`
              : `Ein Board ${onApp} beginnt mit einer Einladung von den Leuten, die ${runApp} betreiben.`,
          ),
          // Wo die Nutzungsbedingungen stehen und wann das Board nach ihnen fragt.
          by(
            f.terms,
            `Die Nutzungsbedingungen ${name ? `von ${name}` : 'deines Servers'} findest du unter ${b(t('Terms of use'))}, unten auf jeder Seite. Du akzeptierst sie, wenn du dein Board anlegst; kommen sie später dazu oder ändern sie sich, sagen dir das die ${b(t('Notifications'))}, und ${b(t('Read the terms'))} zeigt sie dort mit ${b(t('Accept'))}.`,
            `Wenn dein Server Nutzungsbedingungen hat, findest du sie unter ${b(t('Terms of use'))}, unten auf jeder Seite, und du akzeptierst sie, wenn du dein Board anlegst.`,
            '',
          ),
          by(
            f.mail,
            'Du meldest dich mit deinem Benutzernamen an, oder mit deiner E-Mail-Adresse, sobald sie bestätigt ist, und deinem Passwort.',
            'Du meldest dich mit deinem Benutzernamen und deinem Passwort an, oder mit deiner E-Mail-Adresse, wo dein Server E-Mails verschickt.',
            'Du meldest dich mit deinem Benutzernamen und deinem Passwort an.',
          ),
          f.registration !== 'closed' && 'Wenn du dein Board anlegst, schlägt die Seite einen Benutzernamen aus deinem Namen vor, und du kannst einen anderen eintippen. Das Board beginnt mit fertigen Kacheln, die keine KI brauchen.',
          h('settings', 'Das Menü und die Einstellungen'),
          `Das Kontomenü ist der Knopf mit deinen Initialen oben auf deinem Board; auf einem Board ohne Konten ist es ein „…“. Darin steht, in drei Gruppen, was zur Seite gehört, auf der du bist (${b(t('Arrange'))}, ${b(t('See it as others do'))}), diese Hilfe und ${b(t('First steps'))}, und deins (${b(t('Settings'))}, ${b(t('Sign out'))}). ${b(t('Settings'))} öffnet ein Fenster, das links immer alle Einstellungen auflistet, unter ${b(t('Board'))}, ${b(t('AI'))}, ${b(t('Data'))}, ${b(t('Sharing'))} und ${b(t('Account'))}, für Admins auch unter ${b(t('Admin'))} an ihrem Ende, und rechts die zeigt, die du wählst. Tippst du ins Suchfeld, zeigt die Liste nur noch, was passt, auch einen Teil einer Einstellung wie ${b(t('Language'))}, mit der Einstellung daneben, in der er steht; Enter öffnet das Erste. Jede Einstellung hat eine eigene Adresse, etwa /settings/secrets, die sie direkt öffnet. ${b(t('Your lists'))}, mit einem Pfeil markiert, führt aus dem Fenster zu einer eigenen Seite. Auf dem Handy füllt das Fenster den Bildschirm: Zuerst kommt die Liste, und eine Einstellung öffnet sich darüber, mit einem Weg zurück.`,
          'Unter deinem Namen im Kontomenü steht deine volle Adresse, zum Beispiel anna@example.org. Sie nennt dich zusammen mit deinem Server, und auf diesem Server kann man sie überall eingeben, wo man deinen Benutzernamen eingeben kann.' +
            by(f.otherServers, ' Mit ihr können dir Leute auf anderen Tilee-Servern eine Kachel anbieten.', ' Wenn dein Server es anbietet, können dir Leute auf anderen Tilee-Servern mit ihr eine Kachel anbieten.', ' Sie nennt dich nur, schicken kann man an sie nichts.'),
          h('signing-in', 'Ein neues Passwort und andere Wege zur Anmeldung'),
          by(
            f.mail,
            `Passwort vergessen? ${b(t('Forgot your password?'))} auf der Anmeldeseite schickt einen Code an deine E-Mail-Adresse, und du wählst ein neues Passwort. Hat dein Board keine E-Mail-Adresse, kann dir die Person, die ${runApp} betreibt, einen Link für ein neues geben.`,
            `Passwort vergessen? Wenn dein Server E-Mails verschickt, schickt ${b(t('Forgot your password?'))} auf der Anmeldeseite einen Code an deine Adresse. Sonst kann dir die Person, die ${runApp} betreibt, einen Link für ein neues geben.`,
            `Für ein neues Passwort bitte die Person, die ${runApp} betreibt, um einen Link.`,
          ),
          `Solange du angemeldet bist, ändert ${b(at('password'))} dein Passwort mit dem, das du hast. Beides meldet dich auf deinen anderen Geräten ab. Ein vergessenes, das du neu festlegst, entfernt auch ${f.passkeys === false ? '' : 'deine Passkeys und '}jede Anmeldung über einen anderen Dienst.`,
          by(
            f.passkeys,
            `Statt mit dem Passwort kannst du dich mit einem Passkey anmelden. Öffne ${b(at('passkeys'))} und drück ${b(t('Add a passkey'))}, gib ihm einen Namen und dein Passwort, und dein Gerät prüft, dass du es bist. Auf der Anmeldeseite meldet dich dann ${b(t('Sign in with a passkey'))} an.`,
            `Wenn dein Server sie anbietet, kannst du dich statt mit dem Passwort mit einem Passkey anmelden: unter ${b(at('passkeys'))}, mit ${b(t('Add a passkey'))}.`,
            '',
          ),
          `Dein Server bietet vielleicht auch an, dich mit einem Konto anzumelden, das du bei einem anderen Dienst hast: Die Anmeldeseite hat dann einen Knopf „Weiter mit“ und den Namen des Dienstes, und unter ${b(at('sign-ins'))} fügst du deinem Board so eine Anmeldung hinzu. Dieser Dienst erfährt, dass du dich bei diesem Server angemeldet hast, und wann. Dieser Server speichert, welcher Dienst es ist, und die Kennung, die der Dienst dir gibt: kein Passwort, sonst nichts.`,
          by(
            f.mail,
            `${b(at('address'))} fügt deine Adresse hinzu oder ändert sie: Ein Code geht an sie, um sicherzugehen, dass sie dir gehört. Andere ${onApp} sehen sie nie. Mit ihr kannst du dich anmelden und selbst ein neues Passwort festlegen.`,
            `Wenn dein Server E-Mails verschickt, fügt ${b(at('address'))} deine Adresse hinzu oder ändert sie, mit einem Code, der an sie geht. Andere sehen sie nie.`,
            '',
          ),
          h('reaching-you', 'Wo dich dein Assistent erreicht'),
          `${b(at('channels'))} sagt, wo dich dein Assistent außer auf dem Board erreichen kann.`,
          f.telegram !== false &&
            `${f.telegram === null ? 'Wenn dein Server Telegram anbietet: ' : 'Telegram: '}Drück ${b(t('Pair with Telegram'))} und schick den Code, den es zeigt, in Telegram an den Bot des Servers. Dann geht, was du dem Bot schreibst, an deinen Assistenten, und seine Antworten kommen dort zurück; das Board kann dir dort auch die Ergebnisse der Routinen schicken, die du wählst, die Zeilen in „Heute“ der Kacheln, die du in ihrem Menü einschaltest, Fragen von Leuten, mit denen du Kacheln teilst, mit einem Knopf für jede Antwort (${b(t('Questions from people I share tiles with'))} schaltet sie aus), und was der Assistent dir sagen will, wenn du das einschaltest. Hat der Bot Themen, bekommt dort jeder Kachel-Chat ein eigenes Thema, und was du darin schreibst, geht an diesen Kachel-Chat; entfernst du einen Kachel-Chat, bleibt sein Thema in Telegram, als entfernt gekennzeichnet, und du kannst es dort löschen. ${b(t('Unpair'))} beendet es.`,
          f.mail !== false &&
            `${f.mail === null ? 'Wenn dein Server E-Mails verschickt: ' : 'E-Mail: '}Sobald deine E-Mail-Adresse bestätigt ist, kannst du dort Nachrichten per E-Mail einschalten. Nichts, was du per E-Mail schreibst, erreicht das Board.`,
          f.devices !== false &&
            `${b(t('Notifications on this device'))}${f.devices === null ? ', wenn dein Server sie anbietet' : ''}: Drück auf dem Handy oder Computer, auf dem du sie haben willst, ${b(t('Turn on'))} und erlaube Mitteilungen, wenn der Browser fragt. Auf einem iPhone oder iPad füge das Board zuerst zum Home-Bildschirm hinzu (Teilen, Zum Home-Bildschirm) und öffne es von dort; Safari bietet Mitteilungen nur einer so geöffneten Seite an. Eine Mitteilung zeigt den Namen einer Kachel und die erste Zeile dessen, was gesagt wird: die Ergebnisse der Routinen, die du wählst, die Zeilen aus „Heute“ der Kacheln, die du in ihrem Menü einschaltest, und was der Assistent dir sagen will, wenn du das einschaltest. Ein Druck darauf öffnet die Kachel oder das Board, und das Symbol des Boards zeigt, wie viele Dinge auf dich warten. Mit ${b(t('When I need to answer something'))} erfährt ein Gerät auch, wenn etwas in der Glocke zwei Minuten, nachdem es begann, noch auf deine Antwort wartet, und mit ${b(t('Questions from people I share tiles with'))}, wenn dich jemand etwas zu einer Kachel fragt; die Zahl auf dem Symbol geht erst zurück, wenn du das Board öffnest, weil ein Handy keine Mitteilung zeigt, die nichts sagt. Jedes Gerät steht mit seinem Browser und System in der Liste, das, an dem du gerade bist, markiert; ${b(t('Remove'))} beendet es für dieses Gerät.`,
          f.telegram === false && f.mail === false && f.devices === false && 'Dieser Server hat keinen Weg, dich außerhalb des Boards zu erreichen.',
          h('apps', 'Eine eigene KI-App'),
          // Apps mit Zugriff (MCP): eine eigene KI-App aufs Board lassen, wo der Server das erlaubt.
          by(
            f.apps,
            apps(onApp),
            `Wenn dein Server es anbietet, kannst du eine eigene KI-App, etwa Claude oder ChatGPT, mit den Rechten deines Assistenten auf dein Board lassen: ${b(at('apps'))} zeigt dann die Adresse, die du in der App hinzufügst, und jede App, die Zugriff hat, mit ${b(t('Remove access'))}.`,
            `${onApp.charAt(0).toUpperCase()}${onApp.slice(1)} kann keine eigene KI-App, etwa Claude oder ChatGPT, dein Board erreichen: Die Leute, die ihn betreiben, haben das nicht eingeschaltet.`,
          ),
          h('page-accounts', 'Zeitzone und Seitenkonten'),
          `${b(at('timezone'))} stellt die Zeit ein, in der deine Routinen laufen. ${b(at('page-accounts'))} legt Konten für eine Seite an, um die du dich mit anderen kümmerst, etwa die eines Vereins, und wechselt zu ihnen. Sein Inhaber ist, wer es am längsten verwaltet, zuerst wer es angelegt hat: Nur der Inhaber entfernt andere Verwalter oder löscht es, und jeder Verwalter kann es verlassen. ${b(t('Sign out'))} meldet dich in diesem Browser ab.`,
          h('leaving', 'Deine Kacheln mitnehmen und dein Konto löschen'),
          // Erst, was man mitnimmt, dann das Gehen.
          `Um deine Kacheln mitzunehmen, öffne ${b(at('account'))} und drück ${b(t('Download my tiles'))}. Du bekommst eine ZIP-Datei: den Ordner jeder Kachel mit all ihren Dateien, etwa ihrer Seite, ihrer widget.json und ihren Skripten, die Daten jeder Kachel, Anordnung und Look deines Boards und einen kurzen Text, der sagt, wie du eine Kachel in ein anderes Board setzt, hier oder auf einem anderen Server. Eine Kachel, die du mit anderen teilst, ist darin. Kein Schlüssel und kein Passwort ist darin, keine Anmeldung deiner KI, kein Verlauf und nichts, was andere mit dir teilen. Solange deine KI offline ist, bietet die Seite stattdessen an, was der Server hat, ohne die Skripte und anderen Dateien, die nur dort liegen, wo deine KI läuft.`,
          `Um dein Konto zu löschen, öffne ${b(at('account'))} und drück ${b(t('Delete account'))}; du gibst dein Passwort ein und tippst deinen Benutzernamen noch einmal. Gelöscht werden dein Board mit seinen Kacheln und ihren Daten, deine Chats und Routinen, was du teilst, deine Listen, deine Seite und deine Websites${f.mail === false ? '' : ', deine E-Mail-Adresse'}${f.passkeys === false ? '' : ', deine Passkeys'} und was deine KI auf dem Server angelegt und aufbewahrt hat.${f.ownComputer === false ? '' : ' Dein eigener Computer wird getrennt; seine Dateien bleiben dort.'} Seitenkonten, die du allein verwaltest, werden mit dir gelöscht. Die, die du mit anderen verwaltest, bleiben. Was andere aus der Galerie kopiert oder von einer Idee genommen haben, die du geteilt hast, bleibt ihres${f.mail === false ? '' : ', und verschickte E-Mails bleiben verschickt'}. Das lässt sich nicht rückgängig machen, und deinen Benutzernamen kann 12 Monate lang niemand nehmen.`,
          by(f.mail, 'Ist deine E-Mail-Adresse bestätigt, sagt dir eine E-Mail, dass es erledigt ist.', 'Wo dein Server E-Mails verschickt, bekommt eine bestätigte Adresse eine E-Mail, die sagt, dass es erledigt ist.', ''),
          `Ein Seitenkonto, das du allein verwaltest, kannst du auch für sich löschen, unter ${b(at('page-accounts'))}. Admins des Servers werden nicht auf der Seite gelöscht: Das macht, wer den Server betreibt.`,
          h('administrators', 'Für Admins'),
          `Bist du einer der Admins des Servers, enden die Einstellungen mit dem Abschnitt ${b(t('Admin'))}. Unter ${b(at('accounts'))} steht jedes Konto des Servers${f.mail === false ? '' : ', mit seiner E-Mail-Adresse'}, wie es hierherkam, und sein Arbeitsbereich. Dort löscht ${b(t('Delete'))} ein anderes Konto, mit deinem Passwort und seinem Benutzernamen zur Bestätigung, so wie der Admin-Befehl des Servers${f.mail === false ? '' : ', und seine Person bekommt die E-Mail, die das sagt'}. Ein Konto, das in ADMINS steht, wird dort nicht gelöscht. Ein Arbeitsbereich, der sich nicht einrichten ließ, hat ${b(t('Try again'))} in der Zeile seines Kontos. Unter der Liste stehen die Arbeitsbereiche gelöschter Konten, die auf dem Server von Hand entfernt werden müssen${by(f.terms, ', und wer die Nutzungsbedingungen nicht angenommen hat', ', und, wo der Server Nutzungsbedingungen hat, wer sie nicht angenommen hat', '')}. ${b(at('new-accounts'))} sagt, ob sich Leute selbst registrieren können, nur mit Einladung oder gar nicht (das legen die Einstellungen des Servers fest), wie viele Plätze frei sind, und dort machst du die Links, die neue Leute einladen.`,
          `Als Admin kannst du den Builder für eine Person ausschalten, mit dem Schalter ${b(t('Builder'))} in ihrer Zeile unter ${b(at('accounts'))}. Die Person arbeitet dann nur mit dem Assistenten: Niemand baut oder ändert Kacheln für sie, und ihre Kacheln, Daten und die Unterhaltung mit dem Builder bleiben, bis er wieder an ist. ${b(t('New accounts get the builder'))} unter ${b(at('new-accounts'))} legt es für alle fest, die ab dann dazukommen.`,
          `Unter ${b(at('server-ai'))} stehen die Modelle, die dieser Server seinen Leuten gibt. ${b(t('Add a model'))} verbindet einen Computer mit einer guten Grafikkarte: Tilee sucht ein offenes Modell aus, das darauf passt, oder der Computer gibt eines, das er in Ollama, LM Studio, vLLM oder llama.cpp schon hat. Oder du nimmst ein bezahltes Modell dazu, mit deinem Schlüssel von OpenRouter. Für jedes Modell sagst du, ob alle hier es nutzen dürfen oder wen du auswählst. Ein bezahltes zahlst du für alle, deshalb hat es eine Grenze in Dollar für jede Person und jeden Monat.`,
        ),
        see: ['who-reads-what', 'more-help'],
      },
      'own-computer': {
        title: 'Deine KI auf deinem eigenen Computer',
        short: list(
          ...by(
            f.ownComputer,
            [
              'Deine KI kann statt auf diesem Server auf deinem eigenen Computer laufen.',
              `${b(at('workspace'))} hat die drei Schritte. Der Computer braucht Docker.`,
              'Ohne KI funktioniert dein Board mit fertigen Kacheln, hat aber keinen Chat und keine Routinen.',
            ],
            [
              'Ob deine KI auf deinem eigenen Computer laufen kann, hängt von deinem Server ab.',
              `Wenn ja, haben die Einstellungen ${b(at('workspace'))}.`,
            ],
            [`${onApp.charAt(0).toUpperCase()}${onApp.slice(1)} läuft deine KI auf dem Server. Du musst nichts einrichten.`],
          ),
          `${b(at('connectors'))}: Damit erreicht eine Kachel ein Gerät bei dir zu Hause, etwa eine smarte Steckdose.`,
        ),
        body: by(
          f.ownComputer,
          ownComputer(f, `${onApp.charAt(0).toUpperCase()}${onApp.slice(1)} kann er auf deinem eigenen Computer laufen.`),
          ownComputer(f, `Ob sie auf deinem eigenen Computer laufen kann, hängt von deinem Server ab: Wenn ja, haben die Einstellungen ${b(at('workspace'))}.`),
          `${onApp.charAt(0).toUpperCase()}${onApp.slice(1)} läuft jede KI auf dem Server: Hier gibt es nichts einzurichten, und sie auf deinem eigenen Computer laufen zu lassen, wird hier nicht angeboten.`,
        ) + '\n\n' + connector(),
        see: ['agent'],
      },
      keyboard: {
        title: 'Die Tastatur',
        short: list(
          'Tab geht weiter, Enter drückt, Escape schließt.',
          'Beim Anordnen verschieben die Pfeiltasten eine Kachel, und mit Shift ändern sie ihre Größe.',
          'Auf einem Mac oder iPad öffnen und schließen Befehlstaste und K den Chat.',
        ),
        body: list(
          'Tab geht zum nächsten Knopf, Link oder Feld, Shift und Tab zurück. Enter oder Leertaste drückt einen Knopf. Escape schließt den Chat, ein Menü oder ein Fenster.',
          'Im Kontomenü und im Menü des + gehen die Pfeiltasten nach oben und unten von Eintrag zu Eintrag.',
          `Auf dem Board zeigt der erste Druck auf Tab ${b(t('Skip to the tiles'))}: Enter geht dort an den Knöpfen oben und am Tag vorbei zu deiner ersten Kachel.`,
          `Auf dem Board öffnet \`/\` ${b(t('All tiles'))}: Enter öffnet im Suchfeld die erste gefundene Kachel, und die Pfeiltasten gehen durch die Liste.`,
          'Im Fenster der Einstellungen ist die Liste ein Halt der Tab-Taste: Die Pfeiltasten nach oben und unten, Pos1 und Ende bewegen dich darin, und Enter öffnet eine Einstellung und geht zu ihr. `/` geht ins Suchfeld, und Enter öffnet dort die erste gefundene Einstellung. Escape schließt das Fenster; im Suchfeld mit Text leert es zuerst den Text, und auf dem Handy geht es von einer Einstellung zurück zur Liste.',
          'Beim Anordnen geht Tab von Kachel zu Kachel. Die Pfeiltasten verschieben eine Kachel, und Shift und die Pfeiltasten ändern ihre Größe. Strg und Z, auf einem Mac Befehlstaste und Z, nehmen die letzte Änderung zurück. Escape beendet das Anordnen.',
          'Im Chat schickt Enter, Shift und Enter beginnen eine neue Zeile; nach / ergänzt Tab einen Befehl. Auf einem Mac oder iPad öffnen und schließen Befehlstaste und K den Chat.',
          `Bei einer Kachel, die jemand anderes mit dir teilt, kommt zuerst ${b(t('Press to use'))}: Drück Enter, dann geht es mit Tab in die Kachel. Nimmt sich eine Kachel die Tastatur von selbst, hält das Board sie an; ${b(t('Show it again'))} holt sie zurück.`,
          `In dieser Hilfe öffnet Enter auf ${b(t('Read more'))} unter einem Thema seine Seite, und ${b(t('Help'))} oben auf der Seite führt zurück. In ${b(t('Search the help'))} öffnet Enter die erste gefundene Stelle, die Pfeiltasten gehen durch die Stellen, und Escape leert das Feld.`,
        ),
      },
      'who-reads-what': {
        title: 'Wer was lesen kann',
        short: list(
          `Die Leute, die ${runApp} betreiben, können dein Board, die Daten deiner Kacheln und deine Chats lesen, aber nie dein Passwort.`,
          'Die Leute, mit denen du teilst, sehen nur die Kacheln und Notizen, die du mit ihnen teilst, und deinen Namen.',
          `Was deine KI für ihre Arbeit liest, geht an ihren Anbieter.${f.serverAi ? ` Bei ${b('Server AI')} sagt die Seite, wer mitliest.` : ''}`,
        ),
        body: p(
          h('server', 'Die Leute, die den Server betreiben'),
          `Die Leute, die ${runApp} betreiben, können lesen, was der Server für dich aufbewahrt: dein Board und seine Kacheln mit ihren Daten, die Notizen, die du anderen zeigst,${f.mail === false ? ' und deine Unterhaltungen im Chat' : ' deine Unterhaltungen im Chat und deine E-Mail-Adresse'}.${f.mail === false ? '' : ' Seine Admins sehen jedes Konto auf der Seite, mit seiner E-Mail-Adresse.'} Läuft deine KI auf dem Server, können sie auch ihre Dateien, ihre Datenbank und deine Schlüssel und Passwörter lesen, und ihre Anmeldung, solange sie angemeldet ist.`,
          f.voice !== false &&
            `Was du in das Mikrofon eines Chats sprichst${f.voice ? '' : ', wo dein Server eines anbietet'}, geht an den Server, der daraus Worte macht und keine Aufnahme behält. Die Worte sind dann eine Nachricht in deinem Chat. Keine Aufnahme geht an den Anbieter deiner KI oder an jemand anderen.`,
          f.ownComputer !== false &&
            `Läuft deine KI auf deinem eigenen Computer${f.ownComputer === null ? ', wo dein Server das anbietet' : ''}, sind ihre Anmeldungen und die Skripte deiner Kacheln dort, nicht auf diesem Server; dein Board, seine Daten und deine Chats gehen weiter über diesen Server und werden dort aufbewahrt. Wer diesen Computer betreibt, sieht deine Chats mit deiner KI, die Dateien, die du anhängst, und die Codes deiner Anmeldungen.`,
          'Niemand kann dein Passwort lesen: Der Server bewahrt es nur in einer Form auf, die sich nicht zurückverwandeln lässt. Ein Schlüssel oder Passwort, das du einer Kachel gibst, geht verschlüsselt von der Seite dorthin, wo deine KI läuft, oder an deinen Connector für eine Kachel, die dort läuft; der Server reicht es weiter und kann es unterwegs nicht lesen.',
          f.events !== false && h('monitoring', 'Ein Programm, das über den Server wacht'),
          f.events !== false &&
            `${f.events ? `Die Leute, die ${runApp} betreiben, lassen ein Programm darüber wachen, um Störungen und Missbrauch zu bemerken.` : 'Wenn dein Server so ein Programm hat, hilft es den Leuten, die ihn betreiben, Störungen und Missbrauch zu bemerken.'} Es erfährt, dass etwas geschehen ist, nicht, worum es ging: dass ein Konto angelegt oder gelöscht wurde, dass sich jemand angemeldet hat oder ein Passwort falsch war, dass eine Kachel geteilt wurde oder nicht mehr geteilt ist, dass die Antwort einer KI zu Ende ist${f.otherServers === false ? '' : ', und mit welchem anderen Server eine Kachel geteilt wurde'}. Es erfährt nie, was in einer Kachel, einer Nachricht oder einer Notiz steht, und auch nicht, wie jemand heißt: Konten stehen dort unter erfundenen Namen, die nur der Server selbst einer Person zuordnen kann.`,
          h('people', 'Die Leute, mit denen du teilst'),
          `Die Leute, mit denen du teilst, sehen nur die Kacheln, die du mit ihnen teilst, mit ihren Daten, die Notizen, die du ihnen zeigst, und deinen Namen. Nur du siehst, wer auf deinen Listen steht${f.mail === false ? '' : `, und andere ${onApp} sehen deine E-Mail-Adresse nie`}. Einen öffentlichen Link kann jeder sehen${f.pages === false ? '' : ', und deine Seite, sobald du sie einschaltest'}. Was du in der Galerie anbietest, können alle ${onApp} sehen und kopieren.`,
          f.otherServers !== false &&
            `Teilst du eine Kachel mit jemandem auf einem anderen Server${f.otherServers ? '' : ', wo dein Server es anbietet'}, kann auch sie lesen, wer diesen Server betreibt, und erfährt deinen Namen und deine volle Adresse, auch wenn die Kachel nicht angenommen wird.`,
          h('vendor', 'Der Anbieter deiner KI'),
          'Deine KI arbeitet über das Internet mit dem Modell ihres Anbieters: Was sie für ihre Arbeit liest, etwa deine Nachrichten, die Dateien, die du anhängst, und was sie sich von deinem Board und deinen Daten ansieht, geht an den Anbieter, unter deinem Konto dort. Was der Anbieter damit tun darf, steht in deinen Bedingungen mit ihm; die zu prüfen, ist deine Sache.',
          f.serverAi !== false &&
            `${f.serverAi ? '' : 'Wo dein Server so etwas hat: '}${b('Server AI')} läuft nicht unter einem Konto von dir. Was ein offenes Modell davon liest, geht an den Server oder an einen Computer seiner Betreiber und an niemanden sonst; wer diesen Computer hat, könnte es auch lesen. Was ein bezahltes Modell liest, geht an OpenRouter und an die Firma, die das Modell macht, unter dem Konto der Betreiber des Servers. Bei jedem Modell steht auf der Seite, welches von beidem es ist. Dasselbe gilt für das, was du im ${b(t('Plain chat'))} sagst; seine Unterhaltungen bewahrt der Server auf.`,
          `Sucht ${f.serverAi === false ? '' : `${b('Server AI')} oder `}${b('OpenCode')} im Internet, gehen die Suchwörter an Exa, einen Suchdienst.`,
          (f.telegram !== false || f.mail !== false || f.devices !== false) && h('messages', 'Nachrichten und Mitteilungen'),
          someChannel &&
            list(
              f.telegram !== false && `Nachrichten über Telegram laufen über die Server von Telegram${f.telegram === null ? ', wo dein Server es anbietet' : ''}.`,
              f.mail !== false && `Was dir das Board per E-Mail schickt, läuft über deinen E-Mail-Anbieter${f.mail === null ? ', wo dein Server E-Mails verschickt' : ''}.`,
            ),
          f.devices !== false &&
            `Eine Mitteilung auf einem deiner Geräte${f.devices === null ? ', wo dein Server sie anbietet,' : ''} läuft verschlüsselt über den Push-Dienst des Herstellers deines Handys oder Browsers (Apple, Google, Mozilla oder Microsoft): Er erfährt, wann und wie viel an dieses Gerät geht, nicht was. Was sie sagt, steht auf deinem Sperrbildschirm, wenn du die Vorschau nicht in den Einstellungen deines Handys ausblendest.`,
        ),
        see: ['sharing', 'more-help'],
      },
      'more-help': {
        title: 'Wo diese Hilfe endet',
        short: list(
          `Etwas geht nicht so, wie es hier steht? Frag die Leute, die ${runApp} betreiben.`,
          by(f.imprint, 'Wer sie sind, steht in ihrem Impressum.', '', ''),
        ),
        body: p(
          `Manches können nur die Leute, die ${runApp} betreiben, für dich tun:`,
          list(
            f.registration !== 'open' && f.registration !== 'closed' && 'jemand Neues einladen;',
            by(
              f.mail,
              'dir einen Link für ein neues Passwort geben, wenn dein Board keine E-Mail-Adresse hat;',
              'dir einen Link für ein neues Passwort geben, wo es per E-Mail nicht geht;',
              'dir einen Link für ein neues Passwort geben;',
            ),
            f.mail !== false && 'die E-Mail-Adresse von deinem Konto entfernen;',
            'nachsehen, wenn etwas nicht so funktioniert, wie diese Hilfe sagt.',
          ),
          // Der Weg zu den Betreibern ist ihr Impressum, wo es eins gibt.
          by(f.imprint, 'Wer sie sind, steht in ihrem Impressum, unten verlinkt.', '', ''),
          by(f.privacy, f.imprint ? 'Ihre Datenschutzerklärung ist ebenfalls unten verlinkt.' : 'Ihre Datenschutzerklärung ist unten verlinkt.', '', ''),
          h('own-server', 'Ein eigener Server'),
          `So einen Server kannst du auch selbst betreiben, auf einem Computer bei dir zu Hause für deine Familie, mit einem offenen Modell als KI für euch alle, wenn seine Grafikkarte dafür reicht. Die Adresse dieses Servers mit ${b('/selfhost')} dahinter führt zum Programm, das ihn einrichtet.`,
        ),
      },
    },
  };
};

/** Ein Connector zu Hause: was er ist, wo er angelegt wird, und das Ja, bevor etwas von einer Kachel dort läuft. */
/** Apps mit Zugriff: eine KI-App hereinlassen, was sie darf, wohin ihr Lesen geht, und wie es endet. */
function apps(onApp: string): string {
  return p(
    `${onApp.charAt(0).toUpperCase()}${onApp.slice(1)} kannst du eine eigene KI-App, etwa Claude oder ChatGPT, dein Board benutzen lassen, auch aus der App auf deinem Handy. ${b(at('apps'))} zeigt ${b(t('Your board’s address for apps'))}: Füge sie in der App als entfernten MCP-Server hinzu. Die App öffnet dann eine Seite dieses Boards, auf der du dich anmeldest, den Namen der App siehst und wohin es danach geht, und wählst, ${b(t('What it may do'))}: immer lesen, die Daten deiner Kacheln und Heute ändern, wenn du das ankreuzt, und deinem Assistenten schreiben, wenn du das ankreuzt. ${b(t('Allow'))} fragt noch einmal nach deinem Passwort. Mach nur weiter, wenn du es gerade eben selbst angestoßen hast.`,
    `Eine App erreicht dein Board so, wie dein Assistent es würde, nie weiter: Sie teilt nie eine Kachel, erlaubt keine Routine, sieht keinen Schlüssel und kein Passwort und ändert nie den Code einer Kachel, und eine Routine, die sie vorschlägt, läuft erst, wenn du sie erlaubst. Solange ein eigener Lauf deines Boards läuft, darf eine App nur, was dieser Lauf darf, und solange ein Seitenkonto arbeitet, das du verwaltest, pausieren deine Apps. Eine Nachricht, die sie deinem Assistenten schickt, steht im Chat mit dem Namen der App darunter. Was die App liest, auch die Kacheln, die andere mit dir teilen, geht an die Firma hinter ihr, unter deinem Konto dort. ${b(t('Remove access'))} in ${b(at('apps'))} beendet den Zugriff einer App sofort, und ein vergessenes Passwort, das du neu festlegst, den jeder App.`,
  );
}

function connector(): string {
  return `${h('at-home', 'Ein Gerät bei dir zu Hause')}\n\nEine Kachel kann ihr Skript auch auf einem Computer bei dir zu Hause ausführen, einem Connector, weil nur dieser Computer ein Gerät in deinem Heimnetz erreicht, etwa eine smarte Steckdose. ${b(at('connectors'))} legt einen an, mit deinem Passwort, und zeigt seinen Schlüssel einmal, mit dem Befehl, der ihn dort startet; dafür braucht es dort Docker. Nichts von einer Kachel läuft dort, bevor du auf der Kachel Ja zu den Dateien gesagt hast, die sie ausführt, mit der Adresse jedes Orts, den sie erreichen will. Die Schlüssel und Passwörter einer solchen Kachel gehen verschlüsselt von der Seite an den Connector und nirgends sonst hin.`;
}

/** Der Teil über die KI auf dem eigenen Computer, wo der Server das anbietet (oder anbieten mag). */
function ownComputer(f: HelpFacts, whether: string): string {
  return p(
    `Deine KI und die Skripte deiner Kacheln laufen auf diesem Server oder auf deinem eigenen Computer. ${whether}`,
    h('without', 'Ohne KI'),
    'Solange keine KI verbunden ist, kannst du Kacheln ohne Skript aus der Galerie nehmen, sie anordnen, teilen und den Look ändern, aber es gibt keinen Builder, keinen Assistenten und keine Routine. Eine Kachel mit Skript zeigt, was sie zuletzt hatte.',
    f.serverAi && `Den ${b(t('Plain chat'))} gibt es trotzdem, wenn dein Konto ${b('Server AI')} nutzen darf (siehe „Deine KI“).`,
    by(
      f.managedOnRequest,
      `Am einfachsten läuft deine KI auf dem Server: ${b(t('Run it on this server'))} unter ${b(at('workspace'))}, solange der Server Plätze frei hat. Das dauert etwa eine Minute. Auch ${b(t('First steps'))} macht das, wenn du dort deine KI verbindest (siehe „Deine KI“).`,
      `Wo dein Server es anbietet, läuft deine KI mit ${b(t('Run it on this server'))} unter ${b(at('workspace'))} auf dem Server. Auch ${b(t('First steps'))} auf deinem Board zeigt den Weg dorthin.`,
      `${b(t('First steps'))} auf deinem Board zeigt den Weg zu einem; hast du es ausgeblendet, holt es ${b(t('First steps'))} im Kontomenü zurück.`,
    ),
    h('connecting', 'Einen eigenen verbinden'),
    `${b(at('workspace'))} zeigt, wo deine KI läuft. Bei ${b(t('On your own computer'))} fragt ${b(t('Run it on your own computer'))} nach deinem Passwort und erstellt einen Schlüssel dafür. Ab dann wartet dein Board auf deinen Computer: Nichts darauf kann sich ändern, bis er sich verbunden hat, auch keine fertige Kachel kommt dazu. Halte also vorher Docker und die Dateien bereit. Danach führt dich die Seite durch drei Schritte:`,
    list(
      `${b(t('Get the files'))}: Lade sie herunter, entpacke sie und öffne ihren Ordner in einem Terminal. Docker muss laufen.`,
      `${b(t('Save the key'))}: Die Seite zeigt es nur einmal, dazu einen Befehl, der es in eine Datei legt, die nur du lesen kannst.`,
      `${b(t('Start it'))}: noch ein Befehl. Der erste Start dauert mehrere Minuten.`,
    ),
    `Wenn sich dein Computer das erste Mal verbindet, übernimmt er dein Board, und du kannst deine KI verbinden. Hast du den Schlüssel nicht mehr, macht ${b(t('Replace key'))} einen neuen.`,
    'Wer diesen Computer betreibt, sieht deine Chats mit deiner KI, die Dateien, die du anhängst, und die Codes deiner Anmeldungen, und kann dein Board ändern und was andere davon sehen. Bewahre den Schlüssel wie ein Passwort auf. Wenn du dein Passwort änderst, endet er.',
    h('disconnecting', 'Zurück auf den Server'),
    `${b(t('Disconnect your computer'))} beendet den Schlüssel jederzeit, auch solange dein Board noch wartet; ${b(t('Keep my board here'))} in ${b(t('First steps'))} führt dorthin. Dein Board liegt dann wieder auf dem Server, so wie dein Computer es zuletzt gespeichert hat, und kann sich sofort ändern. Um mit deiner KI weiterzumachen, verbindest du wieder einen Computer oder lässt sie auf dem Server laufen.`,
  );
}
