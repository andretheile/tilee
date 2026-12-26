// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.

/** An account as others are told of it. */
export type AccountUser = {
  handle: string;
  name: string;
};

export type ArrangedDropped = {
  /** There was an order for today. */
  dropped: boolean;
};

/** How one assistant is to be, in its person's words. */
export type AssistantWish = {
  /** The tile or folder that its chat is about; none for the assistant of the board. */
  set: TileName | null;
  text: string;
  at: Time;
};

export type AssistantWished = {
  set?: TileName | null;
  /** An empty one takes away what was there. */
  text: string;
};

export type AssistantWishes = {
  wishes: Array<AssistantWish>;
};

/** A way to reach a person. Several are always named in this order. */
export type ChannelName = 'telegram' | 'mail' | 'device';

/** What a person has switched on, for each way that the server has. */
export type ChannelsResponse = {
  /** Null while the server tells no devices, or its address is not one with `https`: there a browser takes nothing. */
  device: DeviceChannel | null;
  /** Null while the server sends no mail. */
  mail: MailChannel | null;
  /** How many messages go to a person a day on one channel. */
  perDay: number;
  /** Null while the server has no bot. */
  telegram: TelegramChannel | null;
};

/** What an agent does once: it answers a message, or does a routine. This is what a page sees of it. */
export type ChatRun = {
  id: string;
  conversation: Conversation;
  origin: RunOrigin;
  status: RunStatus;
  /** An old run may be of an agent that is offered no more. */
  agent: string;
  startedAt: Time | null;
  endedAt: Time | null;
  /** Why it did not end well. */
  error: RunError | null;
  routine?: RoutineRef;
  /** The assistant's alone: the builder always has all of it. */
  internet?: RunInternet;
};

export type CheckedFact = {
  id: FactId | null;
  text: string;
  date: string | null;
  source: NoteSource | null;
};

/** A fact, or a page as a whole, that the person is asked about. */
export type CheckedNote = {
  path: string;
  title: string;
  kind: PageKind;
  /** The hash of the fact's line, or of the page's file: a change names it. */
  sha: Sha256;
  fact: CheckedFact | null;
};

/** Where a person and an agent write to each other. Each has messages of its own, and an agent session that remembers what was said in it. */
export type Conversation = string;

export type DeviceAllowedResponse = {
  channels: ChannelsResponse;
  /** The device as the hub keeps it. */
  device: DeviceEntry;
};

/** Notifications on the person's own devices. */
export type DeviceChannel = {
  /** The devices are told of questions from people about a tile. */
  asks: boolean;
  assistant: boolean;
  devices: Array<DeviceEntry>;
  /** The hub's public key, which a browser wants for its subscription. */
  key: string;
  /** How many devices there can be. */
  max: number;
  sentToday: number;
  /** The devices are told when something begins to wait for the person. */
  waits: boolean;
};

/** A device as the page sees it: neither its address nor its keys. */
export type DeviceEntry = {
  id: string;
  /** Its browser and system. */
  label: string;
  /** When it was allowed. */
  since: string;
};

export type DeviceKeys = {
  p256dh: string;
  auth: string;
};

/** A browser's `PushSubscription`. */
export type DeviceSubscription = {
  endpoint: string;
  keys: DeviceKeys;
};

export type DeviceSwitches = {
  assistant?: boolean;
  waits?: boolean;
  asks?: boolean;
};

/** The same, of a route that says it in a word. */
export type Done = {
  ok: boolean;
};

/** The id of a page or of a fact: what somebody else can be shown. */
export type EntryId = string;

/** The lasting id of a fact: `f-3c8q1dzt`. */
export type FactId = string;

export type FinishedLine = {
  /** What takes it back for some minutes; null when somebody else had just done it. */
  undo: string | null;
};

/** What `every` came to: the days it asked for, how many of them have no entry, and how many are left out besides. */
export type FitDays = {
  asked: number;
  missing: number;
  left: number;
};

/** The entries that a rule is about. */
export type FitEach = {
  /** As a board names it. */
  tile: string;
  /** The name of a list or of a field in a tile's contents. */
  list: string;
  /** The name of a list or of a field in a tile's contents. */
  day?: string;
  /** The last day still belongs to it. */
  until?: string;
  /** That day no longer does. */
  before?: string;
  /** One field and the value it has, which is no list and no object; false is also a field that is missing, null one that is empty. */
  where?: Record<string, PlainValue>;
  /** How many days ahead count, today being 0; for entries that have a day. */
  within?: number;
  every?: Array<Weekday>;
  except?: FitEntries;
};

/** Entries of one list of a tile. */
export type FitEntries = {
  /** As a board names it. */
  tile: string;
  /** The name of a list or of a field in a tile's contents. */
  list: string;
  /** The name of a list or of a field in a tile's contents. */
  day?: string;
  /** The last day still belongs to it. */
  until?: string;
  /** That day no longer does. */
  before?: string;
  /** One field and the value it has, which is no list and no object; false is also a field that is missing, null one that is empty. */
  where?: Record<string, PlainValue>;
};

/** An entry that does not fit, or with `every` a day that has none. */
export type FitGap = {
  /** What the entry is called; empty when it has no name. */
  name: string;
  /** Its day, today for one that began earlier and goes on; none for a rule without days. */
  day: string | null;
  /** The rule's line for it. */
  text: string;
  /** There is no entry on this day. */
  missing?: true;
};

export type FitMust = {
  filled: Array<string>;
} | {
  atLeast: number;
  /** The name of a list or of a field in a tile's contents. */
  in: string;
} | {
  nothingIn: FitOther;
} | {
  somethingIn: FitOther;
} | {
  /** The name of a list or of a field in a tile's contents. */
  date: string;
  /** The name of a list or of a field in a tile's contents. */
  notAfter: string;
};

/** The other list, tied to an entry by its day, by `same` or by both. */
export type FitOther = {
  /** As a board names it. */
  tile: string;
  /** The name of a list or of a field in a tile's contents. */
  list: string;
  /** The name of a list or of a field in a tile's contents. */
  day?: string;
  /** The last day still belongs to it. */
  until?: string;
  /** That day no longer does. */
  before?: string;
  /** One field and the value it has, which is no list and no object; false is also a field that is missing, null one that is empty. */
  where?: Record<string, PlainValue>;
  /** A field there, and the field here that holds the same person or thing. */
  same?: Record<string, string>;
};

/** What the person presses: "Watch this" at a proposal, or the switch of one that they watch. */
export type FitPress = {
  watch: boolean;
} | {
  on: boolean;
};

/** In the file and for the page it has a `can` besides, which says which of the two it is. */
export type FitResult = {
  can: true;
  /** How many entries it looked at: those the rule is about, in its days; with `every`, a day without one counts too. */
  looked: number;
  /** How many of them do not fit. */
  count: number;
  /** The first fifty that do not fit, by their day. */
  gaps: Array<FitGap>;
  /** Entries left out because something in them is missing or cannot be read. */
  unread: number;
  /** With `every`. */
  days?: FitDays;
  /** Both lists name somebody, and never the same one. */
  alone?: true;
} | {
  can: false;
  why: FitWhyNot;
  tile: string;
  /** The list or the field. Empty where it is about the tile itself. */
  name: string;
  since: Time;
};

/** What must fit, in its one form: what is read from the JSON of somebody else (`TryFrom`, whose error is a sentence for the agent that wrote it) is written back in this form. */
export type FitRule = {
  say: string;
  each: FitEach;
  must: FitMust;
  gap: string;
  gaps?: string;
};

/** A rule as the page and an assistant's run have it. */
export type FitRuleInfo = {
  id: string;
  rule: FitRule;
  /** The tiles that it reads, the one it is about first. */
  tiles: Array<FitTile>;
  /** The person allowed it. Until then it is what an assistant proposes. */
  watched: boolean;
  /** The person's switch. */
  on: boolean;
  /** What the last look came to. There is none before the first, and while it is off. */
  result: FitResult | null;
  proposedRun: string | null;
  /** The watched one in whose place this proposal comes. */
  replaces: string | null;
};

export type FitRules = {
  rules: Array<FitRuleInfo>;
};

export type FitTile = {
  /** As the person's board names it. */
  tile: TileRef;
  /** What it was called at the last look. */
  title: string;
  /** The name of whoever shares it. */
  owner?: string;
};

/** What a rule cannot be checked for. */
export type FitWhy = 'list' | 'field' | 'date' | 'long';

export type FitWhyNot = 'tile' | 'version' | FitWhy;

/** The levels, from the strictest: a run at one could do less with what it can read than at any after it. */
export type InternetLevel = 'search' | 'off' | 'sites' | 'open';

/** A change, checked. It is written as the tile's author writes it, but for a number's `id`, which is a text. */
export type ItemChange = {
  list: string;
  id: string;
  set?: Record<string, unknown>;
  add?: Record<string, Record<string, unknown>>;
  once?: string;
};

export type LineForLater = {
  until: Time;
};

export type MailChannel = {
  /** The one that the account confirmed; without one mail cannot be switched on. */
  address: string | null;
  assistant: boolean;
  on: boolean;
  sentToday: number;
};

export type MailSwitches = {
  on?: boolean;
  assistant?: boolean;
};

/** The id of a suggestion: `c-3c8q1dzt`. */
export type MarkId = string;

/** What the person does with their notes. A change names what it was made from: when that is another one by now, nothing is changed. */
export type NoteChange = {
  do: 'change';
  path: NotePath;
  fact: NoteFactRef;
  text: string;
} | {
  do: 'drop';
  path: NotePath;
  fact: NoteFactRef;
} | {
  do: 'text';
  path: NotePath;
  sha: Sha256 | null;
  text: string;
} | {
  do: 'delete';
  path: string;
  sha: Sha256 | null;
} | {
  do: 'clear';
} | {
  do: 'confirm';
  path: NotePath;
  fact: NoteFactRef;
} | {
  do: 'keep';
  id: MarkId;
  kept: boolean;
} | {
  do: 'no-offer';
} | {
  do: 'still';
  path: NotePath;
  fact: NoteFactRef;
  stamp: Stamp | null;
} | {
  do: 'ids';
  path: NotePath;
  sha: Sha256;
} | {
  do: 'link';
  path: NotePath;
  text: string;
  to: OthersNote;
  why: string;
};

export type NoteChangeAsked = {
  set: TileName | null;
  change: NoteChange;
};

export type NoteCheck = {
  why: NoteCheckReason;
  /** The assistant's suggestion; none for what somebody else wrote. */
  id: MarkId | null;
  /** One or two. */
  notes: Array<CheckedNote>;
  /** Why, in the assistant's words. */
  says: string;
};

/** Why the person is asked about a note. They are asked in this order. */
export type NoteCheckReason = 'clash' | 'over' | 'same' | 'other';

/** What only the person can decide about their notes. */
export type NoteChecks = {
  items: Array<NoteCheck>;
  /** How many more there are. */
  more: number;
  /** The person does not want to be offered that an assistant tidies up: the board's set says it for all. */
  noOffer: boolean;
};

/** Which fact a change is about: its line as it was read, by its hash, and its id where it had one. */
export type NoteFactRef = {
  id: FactId | null;
  sha: Sha256;
};

export type NoteFactShown = {
  id: FactId | null;
  /** The hash of its line: a change names it. */
  sha: Sha256;
  date: string | null;
  text: string;
  links: Array<NoteLinkShown>;
  source: NoteSource | null;
  /** The first characters of the run that wrote it. */
  run: string | null;
  /** Somebody else wrote it. */
  other: boolean;
  /** The person said that these words, which somebody else wrote, are right. Left out: they did not. */
  confirmed?: boolean;
};

/** What goes along with the first fact of a page that somebody sees. */
export type NoteHead = {
  title: string;
  kind: PageKind;
  about: string;
};

/** A file of the notes that is not shown. */
export type NoteLeft = {
  path: string;
  why: NoteLeftWhy;
};

/** Why a file of the notes is not shown. */
export type NoteLeftWhy = 'size' | 'link' | 'folder' | 'kind' | 'many' | 'text' | 'closed';

/** A link that leads to a page. */
export type NoteLinkFrom = {
  /** The page it is on, by its file. */
  page: string;
  title: string;
  why: string;
  needs: boolean;
};

/** A link of a fact. */
export type NoteLinkListed = {
  fact: FactId | null;
  /** A page's file name without `.md`, a page's or a fact's id, the same of somebody else (`Far`), or `tile:<name>`. */
  to: string;
  why: string;
  /** The fact depends on it. */
  needs: boolean;
  /** The page of this set that it leads to, by its file. */
  page: string | null;
};

/** A link with the page of this set that it leads to, by its file; none when there is none to reach. */
export type NoteLinkShown = {
  /** A page's file name without `.md`, a page's or a fact's id, the same of somebody else (`Far`), or `tile:<name>`. */
  to: string;
  why: string;
  /** The fact depends on it. */
  needs: boolean;
  page: string | null;
  title: string | null;
};

/** An entry of the outline. */
export type NoteListed = {
  /** Its file in the set's folder: what a question or a change names it by. */
  path: string;
  /** It is a page, and no older note. */
  page: boolean;
  id: PageId | null;
  title: string;
  kind: PageKind;
  about: string;
  /** How many of its facts somebody else wrote. */
  others: number;
  /** The day of its newest fact. */
  newest: string | null;
  facts: number;
  /** The first of its links. */
  links: Array<NoteLinkListed>;
  /** The tiles its facts come from. */
  tiles: Array<NotesFromTile>;
};

/** A page as its owner gets it. */
export type NotePage = {
  /** None when it was deleted. */
  page: NotePageShown | null;
  /** The runs that wrote its notes, by the marks that the notes have. */
  runs: Record<string, NoteRun>;
  /** Who else sees any of it. */
  readers?: Array<NoteReader>;
};

export type NotePageAsked = {
  set: TileName | null;
  path: NotePath;
};

/** A page as its owner gets it, who looks what somebody is shown. */
export type NotePageOfReader = {
  id: EntryId;
  set: TileName | null;
  title: string;
  kind: PageKind;
  facts: number;
};

/** One page or older note, whole. */
export type NotePageShown = {
  /** Its file in the set's folder: what a question or a change names it by. */
  path: string;
  /** It is a page, and no older note. */
  page: boolean;
  id: PageId | null;
  title: string;
  kind: PageKind;
  about: string;
  /** How many of its facts somebody else wrote. */
  others: number;
  /** The day of its newest fact. */
  newest: string | null;
  /** The hash of the file: a change names it. */
  sha: Sha256;
  /** The file. */
  text: string;
  parts: Array<NotePart>;
  /** The links that lead here: the first of them, should there ever be very many. */
  from: Array<NoteLinkFrom>;
};

export type NotePart = {
  fact: NoteFactShown;
} | {
  text: string;
};

/** A file of a set, as a question or a change may name it: plain names, with at most three folders before the last. */
export type NotePath = string;

/** Somebody who sees something of a page, and what. */
export type NoteReader = {
  handle: string;
  name: string;
  /** The head that they still see, when it has other words now. */
  head: NoteHead | null;
  /** Each fact that they see, with the older words that they still see, if any. */
  facts: Record<string, string | null>;
};

/** Who sees something of the page now. */
export type NoteReaders = {
  readers: Array<NoteReader>;
};

/** The run that wrote something in the notes of an account. */
export type NoteRun = {
  conversation: Conversation;
  /** Its answer, while the chat still shows that. */
  message: string | null;
  /** When it was asked for. */
  at: Time;
  /** The title of the routine that it did. */
  routine: string | null;
};

/** Where a fact comes from: `you`, `corrected`, `mail`, `calendar`, `web`, `table:runs`, `file:/files/a.pdf`, `service:notes`, somebody else's note (`@nora/f-3c8q1dzt`), or a tile:  - `tile:shifts`, one of the person's own, or `tile:@nora/shifts`, one that somebody else shares; - `tile:shifts#w51`, the thing with the id `w51` in it, which is an object with an `id` in a list; - `tile:shifts#w51~0f3a9c1e`, the same, and as its stamp what it held when the note was written. The stamp   says only whether the thing is the same as then: what it held is not kept anywhere.  The page reads these too (`shell/src/rules/note-tiles.ts`), and makes the stamps. */
export type NoteSource = string;

/** Which set of notes: of the board, or of the chat of a tile or folder. */
export type NotesAsked = {
  set: TileName | null;
};

export type NotesBeside = {
  /** The page's title, kind and first words are given in their new words too. */
  head: boolean;
};

export type NotesFromOthers = {
  offers: Array<ShownOffer>;
  from: Array<ShownByPerson>;
  /** From whom the person wants nothing. */
  never: Array<AccountUser>;
};

export type NotesFromTile = {
  /** The tile's name, or `@owner/name`. */
  tile: string;
  /** How many facts come from it. */
  facts: number;
};

export type NotesList = {
  outline: NotesOutline;
};

/** One set of notes, with what the workspace cannot say of it. */
export type NotesOutline = {
  entries: Array<NoteListed>;
  left: Array<NoteLeft>;
  /** How many more cannot be shown. */
  more: number;
  /** In the board's own set, the other sets that hold anything. */
  sets: Array<NotesSet> | null;
  check: NoteChecks;
  /** The pages, by their files, of which somebody still sees older words. */
  older?: Array<string>;
};

export type NotesSet = {
  /** The name of the tile or folder whose chat it belongs to. */
  key: string;
  files: number;
};

export type NotesToHide = {
  person: string;
  /** A fact, or a page with all of its facts; everything when it is `null`. */
  entry: EntryId | null;
};

export type NotesToShow = {
  set: TileName | null;
  path: NotePath;
  /** Of the file that the person had before them. Their yes is to these words and no others. */
  sha: Sha256;
  person: string;
  facts: Array<FactId>;
  beside?: NotesBeside;
};

/** The answer of a route that has nothing to say but that it is done. */
export type Nothing = Record<string, never>;

/** An entry as the page gets it. */
export type NoticeEntry = {
  kind: string;
  /** The same thing in another version, or a problem that happens again, has another one. */
  key: string;
  group: NoticeGroup;
  at: Time | null;
  /** Only of what is new. */
  unread?: boolean;
  /** Whether the person can put it away before what it is about is done. */
  dismissable: boolean;
};

/** The parts of the list, in its order: what waits for the person's yes or sign-in, what is broken, what is new, and what is for those who run the server. */
export type NoticeGroup = 'waiting' | 'problems' | 'new' | 'admin';

export type NoticeKey = {
  key: string;
};

export type NoticeKeys = {
  keys: Array<string>;
};

/** The list as the page gets it. */
export type NoticesResponse = {
  /** Part by part, and the newest first in each. */
  notices: Array<NoticeEntry>;
  /** The page's own problems that the person put away. */
  pageDismissed: Array<string>;
  /** How much waits for the person. */
  waiting: number;
};

/** Who put something into Today. */
export type NowActor = 'user' | 'builder' | 'routine' | 'assistant' | 'script';

export type NowEntries = {
  entries: Array<NowEntry>;
};

export type NowEntry = {
  widget: TileRef;
  /** Empty when there is none. */
  reason: string;
  until: Time;
  by: NowActor;
  /** When it was put there. */
  at: Time;
};

/** Somebody else's page or fact, as a link names it: `@nora/p-7k2m9xq4`. Whether the person sees it is another question. */
export type OthersNote = string;

/** The lasting id of a page: `p-7k2m9xq4`. It is drawn at random, never made of a title or a place, and never used twice. */
export type PageId = string;

/** What a page is about. */
export type PageKind = 'person' | 'place' | 'plan' | 'habit' | 'topic';

/** A value that `where` can compare with: no list and no object. */
export type PlainValue = string | number | boolean | null;

/** A playbook as its person sees it. */
export type PlaybookInfo = {
  widget: string;
  /** The tile's, or its name. */
  title: string;
  state: 'on' | 'off';
  /** It is not so yet: the workspace was asked, or is not there. */
  pending: boolean;
  /** Null when it has not the form of one, so that something could be hidden in it. */
  text: string | null;
  /** Of the text. To switch it on takes this, so that nothing else is switched on than what was read. */
  sha256: string;
  offSince: Time | null;
  /** It is off, and the builder wrote it again since: this is the new text. */
  rewritten: boolean;
  /** Null for one that the builder wrote. */
  taken: TakenPlaybook | null;
};

/** Why the hub switched one off by itself. */
export type PlaybookStopped = 'dropped' | 'hidden';

export type PlaybookSwitch = {
  on: boolean;
  /** Of the text that its person read, to switch it on. */
  sha?: string;
};

export type PlaybookSwitched = {
  playbook: PlaybookInfo;
  /** What the workspace was asked, which it answers later; null when there was nothing to ask. */
  trigger: string | null;
};

/** Those of all the person's tiles, by the tiles' names. */
export type PlaybooksResponse = {
  playbooks: Array<PlaybookInfo>;
};

/** Which line somebody pressed something at. */
export type PressedLine = {
  widget: string;
  text: string;
};

/** A routine as its person sees it, or something that acts for them. */
export type Routine = {
  id: string;
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  /** It says nothing when it has nothing to say. */
  quiet: boolean;
  /** The tile that it keeps current. */
  widget: TileName | null;
  /** A level of its own; none for that of all routines. */
  internet: InternetLevel | null;
  enabled: boolean;
  /** The person allowed it as it is. Until then it does not run, neither by itself nor when somebody wants it to. */
  approved: boolean;
  /** While it waits for that: as they allowed it last, if they ever did, so that they see what an agent changed. */
  lastAllowed: RoutineAllowed | null;
  /** The run that made it or changed what it does. */
  proposedRun: string | null;
  /** What an agent would have it do instead. It goes on as its person allowed it until they say yes to that. */
  change?: RoutineChange;
  /** Its tile was taken off the board, which switched it off. */
  orphaned: boolean;
  /** There is one while it runs by itself. */
  nextRun: Time | null;
  /** It came due then, and waits for its turn. */
  waitingSince: Time | null;
  lastRun: RoutineLastRun | null;
  /** The newest first. */
  recentRuns: Array<RoutineRunEntry>;
  /** The tiles that it writes while others see them. */
  writes: Array<TileName>;
  /** Its tile has it run. */
  onEvent: boolean;
  maxEventRuns: number;
  /** Where else than on the board its result goes. */
  tell: Array<ChannelName>;
  wantsWrites: Array<TileName>;
  wantsOnEvent: boolean;
  wantsTell: Array<ChannelName>;
  /** The runs that its tile asked for today. */
  eventRunsToday: number;
  /** It puts the board in order for the day. One routine of a person's does at the most. */
  arranges: boolean;
  /** It goes through the assistants' notes and says what could be tidied. One does at the most, and none of a tile. */
  tidies: boolean;
};

/** What a person allows as a whole. A change of any of it by an agent asks them again. */
export type RoutineAllowed = {
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  /** It says nothing when it has nothing to say. */
  quiet: boolean;
  /** The tile that it keeps current. */
  widget: TileName | null;
  /** A level of its own; none for that of all routines. */
  internet: InternetLevel | null;
};

/** What has a routine run. */
export type RoutineAsker = 'schedule' | 'user' | 'refresh' | 'job';

export type RoutineBegun = {
  run: ChatRun;
};

/** A change of what a routine does, which waits for its person. */
export type RoutineChange = {
  /** The run that proposes it, where that is known. */
  run: string | null;
  at: Time;
  does: RoutineAllowed;
};

/** A routine that somebody wants: the first three it needs, and what else is wanted of it. */
export type RoutineInput = {
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  quiet?: boolean;
  widget?: TileName | null;
  internet?: InternetLevel | null;
  enabled?: boolean;
  approved?: boolean;
  writes?: Array<TileName>;
  onEvent?: boolean;
  maxEventRuns?: number;
  tell?: Array<ChannelName>;
  wantsWrites?: Array<TileName>;
  wantsOnEvent?: boolean;
  wantsTell?: Array<ChannelName>;
  arranges?: boolean;
  tidies?: boolean;
};

/** What became of it the last time it was to run. */
export type RoutineLastRun = {
  at: Time;
  /** Not known while it goes. */
  ok: boolean | null;
  run: string | null;
  skipped?: RoutineSkip;
  /** Why it did not go, or not well. */
  message?: string;
  messageSaid?: Said;
  internet?: RunInternet;
};

/** The routine that a run does. */
export type RoutineRef = {
  id: string;
  title: string;
};

export type RoutineRunEntry = {
  at: Time;
  run: string;
  by: RoutineAsker;
  ok: boolean | null;
  /** What the script of its tile said to it. Only the person reads that. */
  note: string | null;
};

export type RoutineSchedule = {
  kind: 'every';
  minutes: number;
} | {
  kind: 'daily';
  /** Each once, in order. */
  times: Array<string>;
  /** From Monday on; none for every day. */
  days?: Array<Weekday>;
} | {
  kind: 'monthly';
  /** One that every month has. */
  day: number;
  /** A time of the day, `07:30`. */
  time: string;
};

/** Why a run that was due never was. */
export type RoutineSkip = 'offline' | 'busy' | 'limit' | 'no_agent' | 'unavailable' | 'took_over';

/** What is to be another than it is. The person's answers to what a builder asked are among it. */
export type RoutineWanted = {
  title?: string;
  prompt?: string;
  schedule?: RoutineSchedule;
  quiet?: boolean;
  widget?: TileName | null;
  internet?: InternetLevel | null;
  enabled?: boolean;
  approved?: boolean;
  writes?: Array<TileName>;
  onEvent?: boolean;
  maxEventRuns?: number;
  tell?: Array<ChannelName>;
  wantsWrites?: Array<TileName>;
  wantsOnEvent?: boolean;
  wantsTell?: Array<ChannelName>;
  arranges?: boolean;
  tidies?: boolean;
};

export type Routines = {
  routines: Array<Routine>;
  /** How many runs of routines began today, on the person's day. */
  runsToday: number;
  dailyLimit: number;
  /** The one that their times are meant in. */
  timezone: string;
};

/** Why a run has no answer. */
export type RunError = {
  kind: RunErrorKind;
  message: string;
  messageSaid?: Said;
};

export type RunErrorKind = 'rate_limit' | 'timeout' | 'cancelled' | 'crash' | 'auth' | 'unavailable';

/** How much internet a run was to have, and what its agent could give it. */
export type RunInternet = {
  asked: InternetLevel;
  given: InternetLevel | null;
  /** Why it is another level. */
  note: string | null;
  noteSaid?: Said;
};

export type RunOrigin = 'chat' | 'routine';

export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'queued';

/** A sentence as a code and its named values: what the page makes its own sentence from. */
export type Said = {
  code: string;
  values?: Record<string, SaidValue>;
};

/** What a tile says. Who names the tile depends on the route. */
export type SaidByTile = {
  widget: string;
  lines: Array<SaidLine>;
};

/** A line, as its tile says it. */
export type SaidLine = {
  text: string;
  /** Without it, the line is there from now on. */
  from?: Time;
  until: Time;
  /** The day on which its matter is due, in the calendar of whoever reads it. The page puts Today in order by it. */
  due?: string;
  /** The one change of what the tile holds that finishes its matter. */
  done?: ItemChange;
};

export type SaidLines = {
  lines: Array<SaidLine>;
};

export type SaidValue = string | number | Said;

/** The SHA-256 of a text or a file, in lower-case hex. */
export type Sha256 = string;

/** What a person says to being shown notes by somebody. */
export type ShownAnswer = 'look' | 'stop' | 'never' | 'again';

/** What somebody shows the person, who said that they want to look. */
export type ShownByPerson = {
  owner: AccountUser;
  pages: Array<ShownNotePage>;
};

export type ShownNoteFact = {
  id: EntryId;
  date: string | null;
  text: string;
  /** Those that lead to a page that the reader sees. */
  links: Array<ShownNoteLink>;
};

export type ShownNoteLink = {
  to: PageId;
  why: string;
  needs: boolean;
};

/** A page as its reader gets it. */
export type ShownNotePage = {
  id: EntryId;
  title: string;
  kind: PageKind;
  about: string;
  /** From the oldest to the newest. */
  facts: Array<ShownNoteFact>;
};

/** Whom the person shows notes to, and whom else they know, to choose from. */
export type ShownNotes = {
  shown: Array<ShownToPerson>;
  known: Array<AccountUser>;
};

export type ShownNotesAnswered = {
  answer: ShownAnswer;
};

/** Somebody wants to show notes. It says how many pages, and nothing of what is on them. */
export type ShownOffer = {
  owner: AccountUser;
  pages: number;
  at: Time;
};

/** Somebody whom the person shows notes to, with the pages. */
export type ShownToPerson = {
  handle: string;
  name: string;
  pages: Array<NotePageOfReader>;
};

/** What a thing in a tile held, in eight characters. */
export type Stamp = string;

/** The idea of the gallery that a playbook came with, and its person's word on it. */
export type TakenPlaybook = {
  entry: string;
  version: number;
  /** When the person said yes to it; null after a no. */
  agreedAt: Time | null;
  /** It is another one now, and so the person's own. */
  edited: boolean;
  /** The hub switched it off by itself. */
  stopped: PlaybookStopped | null;
  /** It cannot be switched on. */
  hidden: boolean;
};

/** The person's chat with the server's bot. */
export type TelegramChannel = {
  /** Questions from people about a tile come here too, with a button for each answer. */
  asks: boolean;
  /** What the assistant wants to tell comes here too. */
  assistant: boolean;
  /** The bot's name without "@", once Telegram said it. */
  bot: string | null;
  paired: boolean;
  /** Until when the last code can still be sent to the bot. The code itself is shown once, in the answer that made it. */
  pairingUntil: Time | null;
  sentToday: number;
  /** When it was paired. */
  since: string | null;
  /** Each chat about a tile has a topic of its own there. */
  topics: boolean;
};

/** A code as its person sees it, once. */
export type TelegramPairingResponse = {
  code: string;
  /** It is good until then, and once. */
  expiresAt: Time;
  /** The bot's name without "@", once Telegram said it. */
  bot: string | null;
  /** Opens the chat with the bot and sends it the code. */
  link: string | null;
};

export type TelegramSwitches = {
  assistant?: boolean;
  asks?: boolean;
};

/** A tile's name, `widgets/<name>/` in a workspace. A folder of a board, a site and a source that publishes are named by the same rule. */
export type TileName = string;

/** Whether a tile's lines go to the person's phone. */
export type TileOnPhone = {
  on: boolean;
};

/** What names a tile on a board: `shopping` for one of the account's own, `@anna/shopping` for one that somebody shares. */
export type TileRef = string;

/** A moment, in milliseconds since 1970. As text, in JSON too, it is what JavaScript makes of a date, `2026-12-24T08:00:00.000Z`. */
export type Time = string;

/** One that was finished, by what its answer gave for that. */
export type Undo = {
  undo: string;
};

/** A day of the week, in JSON as `mon` to `sun`. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface Routes {
  'DELETE /api/arranged': { answer: ArrangedDropped };
  'GET /api/channels': { answer: ChannelsResponse };
  'PATCH /api/channels/device': { body: DeviceSwitches; answer: ChannelsResponse };
  'POST /api/channels/device': { body: DeviceSubscription; answer: DeviceAllowedResponse };
  'DELETE /api/channels/device/{device}': { answer: ChannelsResponse };
  'PATCH /api/channels/mail': { body: MailSwitches; answer: ChannelsResponse };
  'DELETE /api/channels/telegram': { answer: ChannelsResponse };
  'PATCH /api/channels/telegram': { body: TelegramSwitches; answer: ChannelsResponse };
  'POST /api/channels/telegram/pairing': { answer: TelegramPairingResponse };
  'POST /api/notes/change': { body: NoteChangeAsked; answer: NotePage };
  'POST /api/notes/list': { body: NotesAsked; answer: NotesList };
  'POST /api/notes/page': { body: NotePageAsked; answer: NotePage };
  'POST /api/notes/show': { body: NotesToShow; answer: NoteReaders };
  'GET /api/notes/shown': { answer: ShownNotes };
  'POST /api/notes/unshow': { body: NotesToHide; answer: Done };
  'PUT /api/notes/wish': { body: AssistantWished; answer: AssistantWishes };
  'GET /api/notes/wishes': { answer: AssistantWishes };
  'GET /api/notices': { answer: NoticesResponse };
  'POST /api/notices/clear': { body: NoticeKeys; answer: NoticesResponse };
  'POST /api/notices/dismiss': { body: NoticeKey; answer: NoticesResponse };
  'POST /api/notices/seen': { body: NoticeKeys; answer: NoticesResponse };
  'PUT /api/now-lines': { body: SaidByTile; answer: SaidLines };
  'POST /api/now-lines/dismiss': { body: PressedLine; answer: Nothing };
  'POST /api/now-lines/done': { body: PressedLine; answer: FinishedLine };
  'POST /api/now-lines/later': { body: PressedLine; answer: LineForLater };
  'POST /api/now-lines/undo': { body: Undo; answer: Nothing };
  'DELETE /api/now-note': { answer: Nothing };
  'DELETE /api/now/{tile}': { answer: NowEntries };
  'GET /api/playbooks': { answer: PlaybooksResponse };
  'PUT /api/playbooks/{tile}': { body: PlaybookSwitch; answer: PlaybookSwitched };
  'GET /api/routines': { answer: Routines };
  'POST /api/routines': { body: RoutineInput; answer: Routine };
  'DELETE /api/routines/{id}': { answer: Done };
  'PATCH /api/routines/{id}': { body: RoutineWanted; answer: Routine };
  'DELETE /api/routines/{id}/change': { answer: Routine };
  'POST /api/routines/{id}/run': { answer: RoutineBegun };
  'GET /api/rules': { answer: FitRules };
  'DELETE /api/rules/{id}': { answer: Nothing };
  'PATCH /api/rules/{id}': { body: FitPress; answer: FitRuleInfo };
  'GET /api/shown-notes': { answer: NotesFromOthers };
  'PUT /api/shown-notes/{owner}': { body: ShownNotesAnswered; answer: NotesFromOthers };
  'DELETE /api/tile-phone/{tile}': { answer: TileOnPhone };
  'PUT /api/tile-phone/{tile}': { answer: TileOnPhone };
}
