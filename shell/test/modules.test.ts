// Which part of the page may know which (docs/architecture/05-building-blocks.md, "The page"): an area knows
// what lies below it and never the area beside it. What still does is counted in LEFT, by direction, and a number there
// only ever goes down.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHELL_SRC } from './i18n-scan.ts';

/**
 * Every part of the page, the lowest first, and the files of it that have no folder of its name yet (`*`: all of a
 * folder). A file in `src/<part>/` is that part's without standing here.
 */
const PARTS = {
  rules: 'chunks fold handle-from-name line-diff rules/* shared/*',
  words: 'agent-names health-words i18n/* internet settings-place',
  server: 'error-sentence page-build reach request',
  parts: `
    action calendar float-clear focus focus-guard focus-keep hooks lite looks/font-store looks/fonts markdown markdown-render press restored sheet shortcut show-place
    wall windows components/CalendarLeaf components/ChangeCard components/CloseButton components/Connection components/Facts components/Hint
    components/LanguageSwitch components/Markdown components/Part components/Skeleton components/Steps components/SwitchRow components/Waking
    components/icons components/people components/settings-foot
  `,
  look: `
    look looks/* theme-file components/Backdrop components/ChooseLook components/Ornament components/StylePicker components/TryLook
  `,
  // What every area still shares: it goes, piece by piece, to the areas.
  client: 'client',

  tile: `
    contents-words data-source file-reading fit frame-address frames frames-in-view looked marks preview tile-names tile-writes
    components/ChatContents components/Embed components/EmbedConsent components/FileReading components/Preview components/SampleBoard components/Site
    components/TileContents components/TileFiles components/TileNews components/WidgetFrame
  `,
  entry: `
    arriving chosen-tile first-steps login-crypto signin-options components/Account components/AccountMenu components/Accounts components/Apps
    components/ArriveExamples components/AuthLayout components/Authorize components/DeleteAccount components/Export components/FirstSteps
    components/Foot components/Mail components/NewAccounts components/PageAccounts components/Passkeys components/SignIns components/Terms components/Welcome
  `,

  board: `
    collapse folders layout list new-tiles show-new-tiles components/AddTile components/Arrange components/Board
    components/Chrome components/FolderDialogs components/History components/Proposed components/TakenOff components/Tile
    components/TileSheet components/ToCheck components/Wall components/WidgetHistory
  `,
  day: `
    device-push today components/ArrangeMorning components/Channels components/Fits components/NoticesPanel components/Playbooks components/Routines
    components/TodayLine
  `,
  chat: `
    asked-settings asking attachments availability chat-reports voice/* components/Agents components/AiOffer components/Chat
    components/ChatCopies components/ChatTopics components/OfferCards components/Separation components/SettingsCards components/SuggestTiles
    components/Voice
  `,
  notes: `
    memory-map memory-notes notebook notes-reader others-notes components/Knows components/Memory components/MemoryCard components/NoteParts
    components/NotebookGraph components/OthersNotes components/ShowNotes
  `,
  sharing: `
    ask-words asks components/AskOthers components/AskPrepared components/Explore components/FolderShare components/OtherServers components/PageView
    components/People components/PublicPage components/ShareDialog components/SharePerson components/Sharing components/Visitor
    components/VisitorBoard
  `,
  gallery: `
    gallery components/Gallery components/GalleryCards components/Place components/Proposals components/ShareCopies components/StartersToTry components/Take
    components/TileUpdate components/VisitorGallery
  `,
  workbench: `
    tile-setup components/Connect components/Connectors components/Database components/Jobs components/Mailbox components/ProjectParts
    components/ProjectSettings components/Projects components/PushAddress components/Script components/Secrets components/Sources
    components/TablesAndKept components/TileRun components/TileSetup components/WorkspaceSettings
  `,
  settings: 'components/Settings components/SettingsWindow components/settings-entries',
  help: 'help components/Help components/HelpClip components/HelpSearch',

  page: 'App BoardApp SignedIn board-client board-shown early main components/Notices',
} as const;

type Part = keyof typeof PARTS;
const ORDER = Object.keys(PARTS) as Part[];
/** The areas that do not know each other. */
const BESIDE: readonly Part[] = ['board', 'day', 'chat', 'notes', 'sharing', 'gallery', 'workbench', 'settings', 'help'];

/** How many imports still go where none may, by direction. Lower a number when some are gone; never raise one. */
const LEFT: Readonly<Record<string, number>> = {
  'board > chat': 3, 'board > client': 10, 'board > day': 4, 'board > gallery': 2, 'board > notes': 6, 'board > page': 1,
  'board > settings': 1, 'board > sharing': 7, 'board > workbench': 7,
  'chat > board': 3, 'chat > client': 12, 'chat > day': 3, 'chat > gallery': 6, 'chat > notes': 1, 'chat > settings': 2, 'chat > sharing': 1,
  'chat > workbench': 3,
  'client > board': 3, 'client > chat': 2, 'client > day': 2, 'client > entry': 2, 'client > notes': 1, 'client > tile': 4,
  'day > board': 3, 'day > chat': 3, 'day > client': 7, 'day > gallery': 2, 'day > notes': 1, 'day > sharing': 5, 'day > workbench': 3,
  'entry > board': 1, 'entry > chat': 4, 'entry > client': 16, 'entry > gallery': 2, 'entry > workbench': 1,
  'gallery > board': 1, 'gallery > chat': 2, 'gallery > client': 8, 'gallery > notes': 2, 'gallery > sharing': 1, 'gallery > workbench': 4,
  'look > client': 2, 'look > tile': 1,
  'notes > board': 4, 'notes > client': 9, 'notes > day': 1, 'notes > gallery': 1, 'notes > sharing': 1,
  'page > client': 3,
  'parts > client': 5, 'parts > entry': 1,
  'settings > board': 2, 'settings > chat': 1, 'settings > client': 3, 'settings > day': 5, 'settings > gallery': 1, 'settings > sharing': 1,
  'settings > workbench': 9,
  'sharing > board': 7, 'sharing > chat': 1, 'sharing > client': 12, 'sharing > gallery': 3, 'sharing > notes': 1, 'sharing > page': 1,
  'tile > board': 3, 'tile > chat': 1, 'tile > client': 7, 'tile > workbench': 1,
  'words > help': 2,
  'workbench > board': 1, 'workbench > chat': 1, 'workbench > client': 15, 'workbench > gallery': 3,
};

const may = (from: Part, to: Part): boolean => to !== 'client' && ORDER.indexOf(to) < ORDER.indexOf(from) && !(BESIDE.includes(from) && BESIDE.includes(to));

const files = fs
  .readdirSync(SHELL_SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => /\.tsx?$/.test(file));

const placed = ORDER.flatMap((part) => PARTS[part].trim().split(/\s+/).map((name) => ({ part, name })));

function partOf(file: string): Part | null {
  const folder = file.split('/')[0] as Part;
  // `rules/` is there from before and named in the table.
  if (file.includes('/') && ORDER.includes(folder)) return folder;
  const name = file.replace(/\.tsx?$/, '');
  return placed.find((one) => one.name === name || (one.name.endsWith('/*') && name.startsWith(one.name.slice(0, -1))))?.part ?? null;
}

/** Every import in the page's code, of types too, and of what loads later. */
const imports = files.flatMap((from) =>
  [...fs.readFileSync(path.join(SHELL_SRC, from), 'utf8').matchAll(/(?:^(?:import|export)\s[^;']*?|\bimport\()'(\.[^']+\.tsx?)'/gm)].map(([, spec]) => ({
    from,
    to: path.posix.join(path.posix.dirname(from), spec!),
  })),
);

describe('the parts of the page', () => {
  it('every file belongs to one, in its folder or by the table here', () => {
    expect(files.filter((file) => partOf(file) === null)).toEqual([]);
    // A file that moved into its part's folder, or is gone, no longer stands in the table.
    expect(placed.filter(({ name }) => !files.some((file) => file.replace(/\.tsx?$/, '') === name || (name.endsWith('/*') && file.startsWith(name.slice(0, -1)))))).toEqual([]);
  });

  it('an area knows what lies below it and never the area beside it, but for what is left to undo', () => {
    const found: Record<string, number> = {};
    for (const { from, to } of imports) {
      const [a, b] = [partOf(from)!, partOf(to)!];
      if (a !== b && !may(a, b)) found[`${a} > ${b}`] = (found[`${a} > ${b}`] ?? 0) + 1;
    }
    // More than here: open the other area by its place, or have the page put the two together (parts/offers.ts).
    // Fewer: write the smaller number, so that it stays so.
    expect(Object.fromEntries(Object.entries(found).sort())).toEqual(Object.fromEntries(Object.entries(LEFT).sort()));
  });

  it('a part with a folder is known by its index.ts alone', () => {
    const inside = imports.filter(({ from, to }) => partOf(from) !== partOf(to) && fs.existsSync(path.join(SHELL_SRC, to.split('/')[0]!, 'index.ts')) && to !== `${to.split('/')[0]}/index.ts`);
    const doors = inside.filter(({ to }) => ORDER.includes(to.split('/')[0] as Part));
    expect(doors.map(({ from, to }) => `${from} > ${to}`)).toEqual([]);
  });
});
