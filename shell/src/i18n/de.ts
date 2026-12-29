// Der deutsche Katalog der Seite. Die Sätze stehen in de/, eine Datei für jeden Bereich der Seite. Links steht der
// englische Satz, wie die Seite ihn zeigt, rechts der deutsche. Der Besitzer liest und korrigiert dort; geändert wird nur die
// rechte Seite. {name} ist ein Platz für einen Wert und bleibt, wie er ist. "Einzahl|Mehrzahl" sind
// die zwei Formen eines Satzes mit einer Zahl ({n}). Ein Schlüssel mit "#…" am Ende ist dasselbe
// englische Wort an einer Stelle, an der es auf Deutsch anders heißt.
//
// Wir sprechen die Person mit "du" an: kurz, freundlich, ohne Behördendeutsch. Namen von KIs
// und Produkten (Claude, ChatGPT, Google AI, GitHub Copilot, Grok, OpenCode) und APP_NAME bleiben,
// wie sie sind; {agent} steht für so einen Namen, deshalb folgt ihm kein „er“, „sie“ oder „es“. Anführungszeichen „so“, Auslassungspunkte mit Leerzeichen davor
// („Wird geladen …“), Knöpfe im Infinitiv („Speichern“), Anweisungen im Imperativ („Wähle …“).
//
// Ein Satz steht in der Datei des Ordners, der ihn zeigt, dort Bildschirm für Bildschirm. Was mehrere Bereiche zeigen und
// was in keinem Ordner liegt, steht in everywhere.ts, was der Server und der Runner melden, in said.ts und errors.ts.
//
// Glossar: ein deutsches Wort für eine Sache, überall.
//   board            Board (das Board)
//   tile             Kachel (die Kachel, die Kacheln; intern teils noch widget)
//   routine          Routine
//   rule             Regel (was passen muss: „What must fit“)
//   builder          Builder (der Builder; die Unterhaltung, die Kacheln baut)
//   assistant        Assistent
//   AI, your AI      KI, deine KI (nie Agent; was sie baut und antwortet: Builder, Assistent)
//   workspace        Arbeitsbereich, nur wo Admins lesen; sonst „deine KI“, „wo deine KI läuft“
//   runner           Runner
//   page Seite ("deine Seite"); page account: Seitenkonto
//   share / shared   teilen / geteilt; "Share" (Knopf): Teilen; shared with me: mit mir geteilt
//   public link      öffentlicher Link
//   list (audience)  Liste
//   key              Schlüssel (der Schlüssel; nie Secret oder Token); mehrere: Schlüssel und Passwörter
//   job              Job (der Job)
//   invitation       Einladung; invite (verb): einladen
//   Check (button)   Prüfen; a check: Prüfung
//   Connect (button) Verbinden; a connection: Verbindung
//   sign in / out    anmelden / abmelden; sign-in: Anmeldung; signed in: angemeldet
//   handle           Benutzername
//   account          Konto
//   administrator    Admin
//   settings         Einstellungen
//   Look             Aussehen; ein eigenes, das der Builder macht: Look (your looks: deine Looks)
//   history          Verlauf
//   arrange          Anordnen
//   draft            Entwurf; publish: veröffentlichen
//   pin              anheften
//   run (of an AI)   Lauf (die Läufe)
//   conversation     Unterhaltung; chat: Chat; message: Nachricht
//   notification     Mitteilung (was dich erreicht, in der Glocke und auf dem Gerät); suggestion: Vorschlag; proposal: Vorschlag
//   wish             Wunsch (was jemand an einer Kachel geändert haben möchte)
//   allow / approve  erlauben / freigeben
//   internet levels  aus, suchen, Seiten, offen
//   time zone        Zeitzone
//   file space       Dateispeicher; the space for files and the database: Platz
//   database         Datenbank; table: Tabelle; row: Zeile
//   server           Server (wo Tilee läuft; nie Hub)
//   finished tile    fertige Kachel (nie committet oder veröffentlicht)
//   gallery          Galerie; explore: Entdecken
//   Cancel, Save, Delete, Close, Remove, Edit, Done, Back, Try again
//                    Abbrechen, Speichern, Löschen, Schließen, Entfernen, Bearbeiten, Fertig,
//                    Zurück, Nochmal versuchen

import { agents } from './de/agents.ts';
import { board } from './de/board.ts';
import { chat } from './de/chat.ts';
import { day } from './de/day.ts';
import { entry } from './de/entry.ts';
import { errors } from './de/errors.ts';
import { everywhere } from './de/everywhere.ts';
import { gallery } from './de/gallery.ts';
import { look } from './de/look.ts';
import { notes } from './de/notes.ts';
import { page } from './de/page.ts';
import { parts } from './de/parts.ts';
import { said } from './de/said.ts';
import { settings } from './de/settings.ts';
import { sharing } from './de/sharing.ts';
import { talk } from './de/talk.ts';
import { tile } from './de/tile.ts';
import { visitors } from './de/visitors.ts';
import { workbench } from './de/workbench.ts';

export const de = {
  ...everywhere,
  ...agents,
  ...board,
  ...chat,
  ...day,
  ...entry,
  ...gallery,
  ...look,
  ...notes,
  ...page,
  ...parts,
  ...settings,
  ...sharing,
  ...talk,
  ...tile,
  ...visitors,
  ...workbench,
  ...errors,
  ...said,
} as const satisfies Record<string, string>;
