// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.

export type AccountKind = 'person' | 'page';

/** What a visitor sees of an account's page. */
export type AccountPage = {
  appName: string;
  owner: PageOwner;
  theme: ThemeFile;
  layout: Array<PinnedTile>;
  widgets: Record<string, PageWidget>;
  /** The owner's picture. */
  background: {
    url: string;
  } | null;
  /** Search engines may list it. */
  indexing: boolean;
  viewer: PageViewer;
  /** The hosts of other sites that its tiles show. */
  frameHosts: Array<string>;
};

/** An account as others are told of it. */
export type AccountUser = {
  handle: string;
  name: string;
};

export type ArrangedDropped = {
  /** There was an order for today. */
  dropped: boolean;
};

/** A question as one of the people it concerns sees it. */
export type Ask = {
  id: string;
  /** The tile as this person's board names it. */
  ref: string;
  title: string;
  /** The names of the tile's owner and of who asks. */
  owner: string;
  asker: string;
  byMe: boolean;
  byOwner: boolean;
  text: string;
  /** The first is the yes. */
  answers: Array<string>;
  /** So many yes settle it, or 0 for everybody. */
  need: number;
  at: Time;
  /** When it ends by itself, and whether the asker gave that time. */
  until: Time;
  timed: boolean;
  ending: AskEnding | null;
  endedAt: Time | null;
  /** How many were asked, and how many gave each answer. */
  asked: number;
  counts: Array<number>;
  /** For somebody who was asked. */
  mine?: {
    answer: number | null;
  };
  /** For the asker and the tile's owner: everybody who was asked, and how many cannot be asked any more. */
  people?: Array<AskedPerson>;
  gone?: number;
  /** For its asker, while it was asked again within a day: from when it can be once more. */
  againFrom?: Time;
  /** For the people of a tile that knows them: the answers of those who said yes to being shown. */
  named?: Array<AskedPerson>;
  change?: AskChange;
  entered?: AskEntered;
};

/** What the first yes enters in the tile. */
export type AskChange = {
  list: string;
  id: string;
  /** What the thing in the tile is called. */
  item: string;
  values: Array<[string, PlainValue]>;
};

/** How a question ended. */
export type AskEnding = 'time' | 'settled' | 'short' | 'closed';

/** What became of the change that a question carries, once it is settled. */
export type AskEntered = 'made' | 'changed' | 'gone' | 'no_right' | 'unnamed' | 'failed';

/** A new question, as the person wrote it. */
export type AskRequest = {
  /** By their handle. */
  owner: string;
  widget: string;
  text: string;
  /** The first is the yes. */
  answers: Array<string>;
  /** How many yes settle it, or 0 for everybody. */
  need: number;
  /** It is to be said that there is none. */
  until: string | null;
  /** The ids of those whom it is to go to. */
  people: Array<string>;
  /** One small change of the tile's contents, which the first yes makes. */
  change?: unknown;
  /** The prepared one in whose place this comes, with the change that it carries. */
  prepared?: string;
};

/** What a person wants no more questions from. */
export type AskStop = {
  id: string;
  tile?: {
    title: string | null;
    owner: string;
  };
  /** The name of who asked. */
  person?: string;
  at: Time;
};

export type AskStops = {
  stops: Array<AskStop>;
};

/** Whom somebody may ask about a tile. */
export type AskablePeople = {
  people: Array<AskablePerson>;
  /** The tile knows its people, so that a change may enter its own id of one. */
  knows: boolean;
};

/** Somebody to whom a question about a tile can go, as whoever asks is told of them. */
export type AskablePerson = {
  id: string;
  name: string;
  owner?: true;
  /** Why not now. */
  not?: 'no' | 'today';
};

/** Somebody who was asked, and which answer they gave. */
export type AskedPerson = {
  id: string;
  name: string;
  answer: number | null;
};

/** The questions that a person asked, is asked, or that others ask about their tiles; and those prepared for them. */
export type Asks = {
  asks: Array<Ask>;
  prepared: Array<PreparedAsk>;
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

/** Whom a tile is shared with, as its owner sees it. */
export type Audience = {
  lists: Array<ListShare>;
  persons?: Array<PersonShare>;
  instance: ForEveryone;
  public: PublicLink | null;
  page: boolean;
  /** The tile knows its people. */
  people?: true;
};

/** Whom a tile is to be shared with, besides the people it is shared with one by one. */
export type AudienceUpdate = {
  lists: Array<ToList>;
  instance: ForEveryone;
  /** On the owner's page; it stays as it is when this is left out. */
  page?: boolean;
  /** The tile is to know its people; that stays as it is when this is left out. */
  people?: boolean;
};

/** The same as its page gets it. */
export type BehindLink = {
  appName: string;
  owner: {
    name: string;
  };
  manifest: WidgetManifest;
  revision: string;
  url: string;
  theme: ThemeFile;
  data: unknown;
  updatedAt: Time | null;
  by: TileWriter | null;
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

/** The marks to clear: under one key, or under several as one change. One's own, or everybody's, which is for the owner. */
export type ClearsMarks = {
  /** The key that a tile chose for what is marked, such as the id of a to-do. */
  key: string;
  all?: boolean;
} | {
  keys: Array<string>;
  all?: boolean;
};

/** The name of a connector of an account. */
export type ConnectorName = string;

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

export type EmbedHosts = {
  hosts: Array<string>;
};

/** How a tile of somebody else's shows another site. */
export type EmbedShown = {
  url: string;
  /** As it is allowed: with its port, when that is not 443. */
  host: string;
  /** The tile is there only when its owner allowed that site. */
  allowed: true;
};

/** The id of a page or of a fact: what somebody else can be shown. */
export type EntryId = string;

/** The lasting id of a fact: `f-3c8q1dzt`. */
export type FactId = string;

export type FarShareWanted = {
  widget: TileName;
  /** By their whole address. */
  person: string;
};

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

/** What everyone on the server may do with a tile. */
export type ForEveryone = false | ShareAccess;

/** A tile that somebody here shares with a person on another server, or offers to them. */
export type GivenAway = {
  /** `N` bytes that are written in base64url without padding, in exactly one way. */
  share: string;
  title: SharedTitle;
  state: State;
  /** For one that ended. */
  why: Reason | null;
  offeredAt: Time;
  answeredAt: Time | null;
  endedAt: Time | null;
  widget: string;
  /** By their whole address. */
  person: string;
  /** What they call themselves, once they took it. */
  name: string | null;
  /** Their server has yet to hear of it, or of its end. */
  onItsWay: boolean;
};

export type GivesAnswer = {
  /** The number of the answer, from 0. */
  answer: number;
};

export type GradientPreset = 'travertine' | 'terracotta' | 'moss' | 'mist' | 'ember' | 'meadow' | 'dusk' | 'aurora';

/** The reader that a tile has. */
export type Intake = {
  command: string;
  /** The ends of the names of the files that it reads. */
  files: Array<string>;
};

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

/** A question as `widget.json` has it, its labels trimmed. */
export type JobAsk = {
  type: 'choice';
  label: string;
  choices: Array<JobAskChoice>;
  default?: string;
} | {
  type: 'date';
  label: string;
  /** The first or the last day that an answer may be. */
  min?: string;
  /** The first or the last day that an answer may be. */
  max?: string;
  default?: string;
};

export type JobAskChoice = {
  /** What the script gets, as it is. */
  value: string;
  label: string;
};

/** A language that Tilee speaks: the page, its mails and its messages. English is the one it falls back to. */
export type Language = 'en' | 'de';

export type LineForLater = {
  until: Time;
};

/** The name of a new list, or a new name of one. */
export type ListCalled = {
  /** What a list is called. */
  name: string;
};

export type ListShare = {
  id: string;
  name: string;
  access: ShareAccess;
};

/** A page that its account wants in the server's list. */
export type ListedPage = {
  handle: string;
  name: string;
  kind: AccountKind;
  about: string;
};

export type ListedPages = {
  pages: Array<ListedPage>;
};

export type Lists = {
  owned: Array<OwnedList>;
  memberOf: Array<MemberOf>;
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

/** A tile's words in one language; one that is left out is the tile's own. */
export type ManifestWords = {
  title?: string;
  description?: string;
  /** The title of the button that connects it. */
  connect?: string;
  /** The titles of its steps, by their ids. */
  steps?: Record<string, string>;
};

export type ManyShares = {
  widgets: Array<TileName>;
  lists: Array<ToList>;
  persons?: Array<ToPerson>;
  instance: ForEveryone;
};

/** The id of a suggestion: `c-3c8q1dzt`. */
export type MarkId = string;

/** What is left: under the one key, or under each of several. */
export type MarksLeft = MarksOfKey | {
  keys: Record<string, Array<TileMark>>;
};

/** The marks under a key as they are now. */
export type MarksOfKey = {
  marks: Array<TileMark>;
};

/** A way in which somebody else shares with a person by name. */
export type MemberOf = {
  /** The list they are on; `None` for what is shared with them alone. */
  id: string | null;
  owner: AccountUser;
  /** What they see through it, so that they know what leaving it ends. */
  tiles: Array<TitledTile>;
};

/** What a person said to a tile, as their settings show it. */
export type MyAnswer = {
  owner: AccountUser;
  widget: string;
  title: string;
  answer: PeopleAnswer;
  at: string;
  marks: Array<OwnMark>;
};

export type MyAnswers = {
  answers: Array<MyAnswer>;
};

export type NamedList = {
  id: string;
  name: string;
};

export type NewLink = {
  url: string;
};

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

/** The newest first, with what ended within the last year. */
export type OtherServers = {
  given: Array<GivenAway>;
  received: Array<TakenIn>;
};

/** Somebody else's page or fact, as a link names it: `@nora/p-7k2m9xq4`. Whether the person sees it is another question. */
export type OthersNote = string;

/** What a look is drawn from. As JSON it is what the page is given of a look of a person's own, which it has no table for. */
export type OwnLookValues = {
  light: Palette;
  dark: Palette;
  /** Something there is once for light and once for dark. */
  accent: {
    /** A colour, written `#4f7cff`. */
    light: string;
    /** A colour, written `#4f7cff`. */
    dark: string;
  };
  /** Pixels. */
  radius: number;
  font: ThemeFont;
};

export type OwnMark = {
  key: string;
  value: unknown;
  at: string;
};

export type OwnedList = {
  id: string;
  name: string;
  members: Array<AccountUser>;
};

/** Who is said to have made a page. */
export type PageAuthor = {
  kind: 'gallery';
  name: string;
} | {
  kind: 'source';
  name: string;
} | {
  kind: 'unknown';
};

/** What somebody chose anew; the rest stays as it is. */
export type PageChosen = {
  enabled?: boolean;
  /** What an account says of its page. */
  about?: string;
  indexing?: boolean;
  background?: boolean;
  listed?: boolean;
};

/** The lasting id of a page: `p-7k2m9xq4`. It is drawn at random, never made of a title or a place, and never used twice. */
export type PageId = string;

/** What a page is about. */
export type PageKind = 'person' | 'place' | 'plan' | 'habit' | 'topic';

export type PageOwner = {
  handle: string;
  name: string;
  about: string;
  kind: AccountKind;
};

/** What an account chose for its page; nothing of it without a choice. */
export type PageSettings = {
  enabled: boolean;
  about: string;
  /** Search engines may list it. */
  indexing: boolean;
  /** It shows the board's background. */
  background: boolean;
  /** It is in the server's list of pages. */
  listed: boolean;
  url: string;
  /** Why the account cannot have a page. */
  unavailable: 'reserved_handle' | null;
  /** The server has a list of pages. */
  explore: boolean;
};

/** A way in which an owner can look at their own page. */
export type PageView = {
  id: string;
  label: string;
};

/** Who looks at a page, as the page is told. */
export type PageViewer = {
  kind: 'anonymous';
} | {
  kind: 'user';
  handle: string;
} | {
  kind: 'owner';
  as: string;
  views: Array<PageView>;
};

export type PageWidget = {
  manifest: WidgetManifest;
  revision: string;
  /** Where its document is for this visitor, or the site that it shows. */
  url: string;
  embed?: EmbedShown;
  site?: SiteInfo;
};

export type Palette = {
  /** A colour, written `#4f7cff`. */
  bg: string;
  /** A colour, written `#4f7cff`. */
  surface: string;
  /** A colour, written `#4f7cff`. */
  fg: string;
  /** A colour, written `#4f7cff`. */
  muted: string;
  /** A colour, written `#4f7cff`. */
  border: string;
  /** A colour, written `#4f7cff`. */
  danger: string;
  /** A colour, written `#4f7cff`. */
  warning: string;
  /** A colour, written `#4f7cff`. */
  success: string;
  /** The shadow of a tile, or `none`. */
  shadow: string;
};

/** What a person said when they were asked whether a tile may show who they are. */
export type PeopleAnswer = 'yes' | 'no';

/** What a tile is given for one of its people. */
export type PeopleState = {
  people: Array<TilePerson>;
  /** The person themself, if they said yes. Whether they said no or nothing yet is not told. */
  me: string | null;
  marks: TileMarks;
};

export type PersonMay = {
  access: ShareAccess;
};

/** Somebody whom a tile is shared with, without a list. */
export type PersonShare = {
  handle: string;
  name: string;
  access: ShareAccess;
};

/** A tile on a board, and its place there. */
export type PinnedTile = {
  widget: TileRef;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Its place in the one column of a narrow screen, when the person gave it one. */
  phone?: number;
  /** Whether the person collapsed it or opened it; without this, a tile is collapsed while it says that it is empty. */
  collapsed?: boolean;
};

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

/** A question that was prepared, as its person sees it. */
export type PreparedAsk = {
  id: string;
  /** The tile as the person's board names it, and its title. */
  ref: string;
  title: string;
  text: string;
  answers: Array<string>;
  need: number;
  until: Time | null;
  /** Everybody to whom it would go. The press leaves out who cannot be asked now. */
  people: Array<AskablePerson>;
  change?: AskChange;
  run: string;
  /** The title of the routine that prepared it, if it was one. */
  routine: string | null;
  at: Time;
  /** The question that it became. */
  ask: string | null;
};

/** Those to whom the person saw that it would go. */
export type PreparedSends = {
  people: Array<string>;
};

/** Which line somebody pressed something at. */
export type PressedLine = {
  widget: string;
  text: string;
};

/** A project's name, which is also its schema's in the workspace's database: 1 to 32 small letters, digits and `_`, the first a letter, and none that the database keeps for itself. */
export type ProjectName = string;

export type PublicLink = {
  url: string;
  createdAt: string;
};

/** Who published a tile or a site from outside, and in which version: `from` in its manifest. */
export type PublishedFrom = {
  /** The source's name, which is of a tile's form. */
  source: TileName;
  version: SourceVersion;
};

/** What a parameter of a query is. */
export type QueryParamKind = 'text' | 'number' | 'date' | 'boolean';

/** Why a share ended, as this side keeps it. */
export type Reason = 'stopped' | 'declined' | 'left' | 'tile' | 'account' | 'expired' | 'blocked' | 'replaced' | 'refused';

/** `refresh.window` of a widget.json. */
export type RefreshWindow = {
  /** `05:00` */
  from: string;
  until: string;
  /** Minutes from one run to the next, written `5m`. */
  every: string;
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

/** Whether the tile may show who they are. */
export type SaysToTile = {
  answer: PeopleAnswer;
};

/** The name of a secret: 2 to 64 capital letters, digits and underscores, starting with a letter, and none of the reserved ones. */
export type SecretName = string;

export type ServerStanding = 'official' | 'unproven' | 'changed';

export type SetsMark = {
  /** The key that a tile chose for what is marked, such as the id of a to-do. */
  key: string;
  value?: unknown;
};

/** The SHA-256 of a text or a file, in lower-case hex. */
export type Sha256 = string;

/** What somebody may do with the data of a tile that is shared with them. */
export type ShareAccess = 'view' | 'edit';

export type ShareConfirmed = {
  code: string;
};

/** A line of the log as the page has it: the code for its reader's language, and the English for whoever has none. */
export type ShareLogEntry = {
  at: string;
  widget: string;
  change: string;
  changeSaid?: Said;
};

/** What would be shared, for the person to look at, and the code that confirms exactly this. */
export type ShareProposal = {
  /** `N` bytes that are written in base64url without padding, in exactly one way. */
  code: string;
  until: Time;
  widget: string;
  title: SharedTitle;
  person: string;
  /** A server's name: the host of its address in lower-case ASCII, with its port when that is not 443. Two servers are the same if and only if their names are the same text. */
  server: string;
  standing: ServerStanding;
};

/** What a tile is called, in each language it has a name in, as its manifest writes it. */
export type SharedTitle = {
  title: string;
  en?: {
    title: string;
  };
  de?: {
    title: string;
  };
};

/** A way in which a tile is shared with a visitor. */
export type SharedWay = 'list' | 'person' | 'instance' | 'page' | 'link';

/** A tile in the list of what others share, as their page has it. */
export type SharedWidget = {
  ref: string;
  owner: AccountUser;
  name: TileName;
  manifest: WidgetManifest;
  revision: string;
  /** In which ways somebody has a tile. */
  via: Array<SharedWay> | Array<'server'>;
  access: ShareAccess;
  /** Where its document is for whoever asked. */
  url: string;
  /** The tile knows its people, and they are one of them. */
  people?: TilePeople;
  /** For a tile that is on another one. */
  server?: TileServer;
};

export type SharedWidgets = {
  widgets: Array<SharedWidget>;
};

/** Every tile of the account that is shared, or some of them. */
export type Shares = {
  widgets: Record<string, Audience>;
};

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

export type SiteInfo = {
  name: TileName;
  /** Where everybody finds it, once it is published. */
  public: string | null;
};

/** The word of a source that publishes for what it publishes, such as a commit or a tag. It stands in a commit's message and in a manifest that assistants read, so it is a word and never a sentence. */
export type SourceVersion = string;

/** What a thing in a tile held, in eight characters. */
export type Stamp = string;

/** Where a share stands. */
export type State = 'offered' | 'accepted' | 'ended';

export type StopsAsks = {
  from: 'tile' | 'person';
};

/** A tile that somebody on another server shares with a person here, or offers to them. */
export type TakenIn = {
  /** `N` bytes that are written in base64url without padding, in exactly one way. */
  share: string;
  title: SharedTitle;
  state: State;
  /** For one that ended. */
  why: Reason | null;
  offeredAt: Time;
  answeredAt: Time | null;
  endedAt: Time | null;
  ref: string;
  owner: AccountUser;
  server: TileServer;
};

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

/** What is behind the tiles. */
export type ThemeBackground = {
  kind: 'none';
} | {
  kind: 'gradient';
  preset: GradientPreset;
  dim?: number;
  /** Pixels. */
  blur?: number;
} | {
  kind: 'image';
  dim?: number;
  /** Pixels. */
  blur?: number;
};

/** Where the button of the chat is. */
export type ThemeChat = 'bar' | 'float';

export type ThemeDensity = 'comfortable' | 'compact';

/** A theme as a page gets it: with what is drawn of a look of the person's own, which is in no table of the page's. */
export type ThemeFile = {
  /** The one version there is of a file's format. */
  version: 1;
  mode: ThemeMode;
  style: ThemeStyle;
  fontSize: ThemeFontSize;
  density: ThemeDensity;
  background: ThemeBackground;
  tileOpacity: number;
  variant?: ThemeVariant;
  today?: ThemeToday;
  chat?: ThemeChat;
  pattern?: ThemePattern;
  palette?: ThemePalette;
  /** A colour, written `#4f7cff`. */
  accent?: string;
  radius?: number;
  font?: ThemeFont;
  /** A look of the person's own, which takes the place of a variant. Its name goes to nobody but them. */
  look?: TileName;
  wears?: OwnLookValues;
};

export type ThemeFont = 'atelier' | 'system' | 'serif' | 'mono' | 'rounded';

export type ThemeFontSize = 'small' | 'medium' | 'large' | 'xlarge';

export type ThemeMode = 'auto' | 'light' | 'dark';

/** Colours in the place of the style's: some of a fixed list, never free ones. */
export type ThemePalette = 'travertine' | 'alabaster' | 'linen' | 'sage' | 'slate' | 'clay';

/** What the free places show in a look with a pattern. */
export type ThemePattern = 'arches' | 'leaves' | 'diamonds' | 'checks' | 'none';

export type ThemeStyle = 'day' | 'glaze' | 'leaf' | 'lines' | 'terminal' | 'calm' | 'atelier' | 'clean' | 'paper' | 'contrast' | 'soft' | 'neon';

/** Where the day stands on the board. */
export type ThemeToday = 'headline' | 'card';

/** A look in other colours. Which style has which, its look says. */
export type ThemeVariant = 'calm' | 'atelier' | 'clean' | 'paper' | 'soft' | 'neon' | 'mint' | 'butter' | 'sky' | 'stone' | 'green' | 'amber' | 'blue';

/** What kind of tile a `widget.json` makes: what the tile has, and how far it may go. The page decides that too (`shell/src/rules/tile-kinds.ts`); `docs/test-vectors/tile-kinds.json` has the cases for both. */
export type TileKind = 'widget' | 'embed' | 'site' | 'memory' | 'script';

/** A mark as the tile is told of it. */
export type TileMark = {
  by: {
    id: string;
    name: string;
  };
  value: unknown;
  at: string;
};

/** The marks of a tile by their keys, under each in the order in which they were set. */
export type TileMarks = Record<string, Array<TileMark>>;

/** A tile's name, `widgets/<name>/` in a workspace. A folder of a board, a site and a source that publishes are named by the same rule. */
export type TileName = string;

/** Whether a tile's lines go to the person's phone. */
export type TileOnPhone = {
  on: boolean;
};

/** What a page is told to ask one of a tile's people before it shows them the tile. */
export type TilePeople = {
  /** What they said; `None` until they said something. */
  answer: PeopleAnswer | null;
  /** How many people have the tile besides them. */
  others: number;
  author?: PageAuthor;
  /** Where else the tile is shown, without its people. */
  alsoShown?: Array<'page' | 'link'>;
};

/** Somebody who said yes, as the tile is told of them. */
export type TilePerson = {
  id: string;
  name: string;
  owner?: true;
};

/** What names a tile on a board: `shopping` for one of the account's own, `@anna/shopping` for one that somebody shares. */
export type TileRef = string;

/** The server that somebody's tile is on. */
export type TileServer = {
  /** A server's name: the host of its address in lower-case ASCII, with its port when that is not 443. Two servers are the same if and only if their names are the same text. */
  name: string;
  /** What is known of the build that it runs. */
  standing: ServerStanding | null;
};

/** Somebody as others are told of them. */
export type TileWriter = {
  /** Their handle; in a tile that knows its people, the id by which it knows them. */
  id: string;
  name: string;
};

/** A moment, in milliseconds since 1970. As text, in JSON too, it is what JavaScript makes of a date, `2026-12-24T08:00:00.000Z`. */
export type Time = string;

export type TitledTile = {
  ref: string;
  title: string;
};

export type ToList = {
  id: string;
  access?: ShareAccess;
};

export type ToPerson = {
  handle: string;
  access: ShareAccess;
};

/** One that was finished, by what its answer gave for that. */
export type Undo = {
  undo: string;
};

/** A day of the week, in JSON as `mon` to `sun`. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** The script that connects a service, which only the person starts. */
export type WidgetConnect = {
  command: string;
  /** What the button says. */
  title: string;
  secrets?: Array<SecretName>;
};

/** Another site in a frame. */
export type WidgetEmbed = {
  /** An https address without a name and a password. */
  url: string;
};

/** `from` of a copy: the entry of the library, the starter or the idea it was taken from. */
export type WidgetFrom = {
  entry: string;
  version: number;
  /** The name of who offered it. */
  by: string;
  /** The version of a gallery's project that came with it. */
  project?: number;
  /** The language of a starter from when a starter had only one. Nothing reads it; people's files have it. */
  lang?: Language;
  /** The hash of the files as they were taken. Only a tile with one learns of a newer version. */
  hash?: string;
};

/** A long script that the person starts. */
export type WidgetJob = {
  command: string;
  title: string;
  secrets?: Array<SecretName>;
  /** How long it may run. */
  limit: string;
  /** The one question that the person answers when they start it. */
  ask?: JobAsk;
};

/** A tile's `widget.json`, in which everything is right. What it does not have, the file did not say, or not rightly. As JSON it is what a board tells its owner of a tile. */
export type WidgetManifest = {
  /** The one version there is of a file's format. */
  version: 1;
  title: string;
  size: WidgetSize;
  /** The version of the form of its contents, counted by the tile itself. */
  dataVersion: number;
  /** Its words in English and in German, for a tile that has both. */
  en?: ManifestWords;
  de?: ManifestWords;
  description?: string;
  kind?: TileKind;
  /** What an embed shows. */
  embed?: WidgetEmbed;
  /** What a site shows: the name of its folder under `sites/`. */
  site?: TileName;
  /** Who published it from outside; `from` in the file. */
  published?: PublishedFrom;
  /** What it is a copy of. */
  from?: WidgetFrom;
  /** What the assistant can put into it from a file, a picture or a mail, in one line. */
  takes?: string;
  /** The project it wraps, by its name in the workspace. */
  project?: ProjectName;
  /** It is made to know the people it is shared with. That is its word alone: it switches nothing on. */
  people?: true;
  refresh?: WidgetRefresh;
  connect?: WidgetConnect;
  intake?: Intake;
  queries?: Record<string, WidgetQuery>;
  /** Long scripts that the person starts. */
  jobs?: Record<string, WidgetJob>;
  /** What the person does to set it up, in this order. */
  setup?: Array<WidgetSetupStep>;
  runsAt?: WidgetRunsAt;
};

/** One statement that reads. */
export type WidgetQuery = {
  sql: string;
  /** The kinds of its `$1`, `$2`, and so on. */
  params: Array<QueryParamKind>;
};

/** A place in a home's network. */
export type WidgetReach = {
  /** The script finds the address in `BOARD_REACH_<NAME>`. */
  name: string;
  /** What the person is asked for. */
  label: string;
};

/** The script that fetches the tile's contents again and again. */
export type WidgetRefresh = {
  command: string;
  /** A span of time as the file writes it: a number and `m`, `h` or `d`. */
  every: string;
  secrets?: Array<SecretName>;
  /** Outside its window too it runs while nobody looks: a workspace that sleeps is woken for it. */
  whileAsleep?: true;
  window?: RefreshWindow;
};

/** The refresh script runs at a connector of the account and never in the workspace. */
export type WidgetRunsAt = {
  connector: ConnectorName;
  /** What it wants to reach there; the person gives the addresses. */
  reaches: Array<WidgetReach>;
  /** The tile has something that a connector does not run, so its script runs nowhere. */
  refused?: true;
  /** The codes of the problems that say what. */
  refusedFor?: Array<string>;
};

export type WidgetSetupStep = {
  id: string;
  title: string;
  /** What a step starts. */
  does: string;
};

/** Columns and rows of the grid. */
export type WidgetSize = {
  w: number;
  h: number;
};

export interface Routes {
  'DELETE /api/arranged': { answer: ArrangedDropped };
  'GET /api/asks': { answer: Asks };
  'POST /api/asks': { body: AskRequest; answer: Ask };
  'DELETE /api/asks/prepared/{ask}': { answer: Done };
  'POST /api/asks/prepared/{ask}/send': { body: PreparedSends; answer: Ask };
  'DELETE /api/asks/{ask}': { answer: Done };
  'POST /api/asks/{ask}/again': { answer: Ask };
  'PUT /api/asks/{ask}/answer': { body: GivesAnswer; answer: Ask };
  'POST /api/asks/{ask}/close': { answer: Ask };
  'POST /api/asks/{ask}/stop': { body: StopsAsks; answer: Done };
  'GET /api/asks/{owner}/{tile}/people': { answer: AskablePeople };
  'GET /api/channels': { answer: ChannelsResponse };
  'PATCH /api/channels/device': { body: DeviceSwitches; answer: ChannelsResponse };
  'POST /api/channels/device': { body: DeviceSubscription; answer: DeviceAllowedResponse };
  'DELETE /api/channels/device/{device}': { answer: ChannelsResponse };
  'PATCH /api/channels/mail': { body: MailSwitches; answer: ChannelsResponse };
  'DELETE /api/channels/telegram': { answer: ChannelsResponse };
  'PATCH /api/channels/telegram': { body: TelegramSwitches; answer: ChannelsResponse };
  'POST /api/channels/telegram/pairing': { answer: TelegramPairingResponse };
  'GET /api/explore': { answer: ListedPages };
  'GET /api/lists': { answer: Lists };
  'POST /api/lists': { body: ListCalled; answer: OwnedList };
  'DELETE /api/lists/{list}': { answer: Done };
  'PATCH /api/lists/{list}': { body: ListCalled; answer: NamedList };
  'DELETE /api/lists/{list}/members/{handle}': { answer: Done };
  'PUT /api/lists/{list}/members/{handle}': { answer: Done };
  'GET /api/me/ask-stops': { answer: AskStops };
  'DELETE /api/me/ask-stops/{stop}': { answer: AskStops };
  'GET /api/me/embed-hosts': { answer: EmbedHosts };
  'PUT /api/me/embed-hosts': { body: EmbedHosts; answer: EmbedHosts };
  'GET /api/me/page': { answer: PageSettings };
  'PUT /api/me/page': { body: PageChosen; answer: PageSettings };
  'GET /api/me/people': { answer: MyAnswers };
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
  'GET /api/other-servers': { answer: OtherServers };
  'POST /api/other-servers/given': { body: FarShareWanted; answer: ShareProposal };
  'POST /api/other-servers/given/confirm': { body: ShareConfirmed; answer: GivenAway };
  'DELETE /api/other-servers/given/{share}': { answer: GivenAway };
  'DELETE /api/other-servers/received/{server}/{share}': { answer: TakenIn };
  'POST /api/other-servers/received/{server}/{share}/accept': { answer: TakenIn };
  'GET /api/pages/{handle}': { query: {
  as?: string;
}; answer: AccountPage };
  'GET /api/people/{owner}/{tile}': { answer: PeopleState };
  'PUT /api/people/{owner}/{tile}/answer': { body: SaysToTile; answer: SaysToTile };
  'PUT /api/people/{owner}/{tile}/marks': { body: SetsMark; answer: MarksOfKey };
  'POST /api/people/{owner}/{tile}/marks/clear': { body: ClearsMarks; answer: MarksLeft };
  'GET /api/playbooks': { answer: PlaybooksResponse };
  'PUT /api/playbooks/{tile}': { body: PlaybookSwitch; answer: PlaybookSwitched };
  'GET /api/public/{token}': { answer: BehindLink };
  'GET /api/routines': { answer: Routines };
  'POST /api/routines': { body: RoutineInput; answer: Routine };
  'DELETE /api/routines/{id}': { answer: Done };
  'PATCH /api/routines/{id}': { body: RoutineWanted; answer: Routine };
  'DELETE /api/routines/{id}/change': { answer: Routine };
  'POST /api/routines/{id}/run': { answer: RoutineBegun };
  'GET /api/rules': { answer: FitRules };
  'DELETE /api/rules/{id}': { answer: Nothing };
  'PATCH /api/rules/{id}': { body: FitPress; answer: FitRuleInfo };
  'GET /api/shared': { answer: SharedWidgets };
  'DELETE /api/shared/{owner}': { answer: Done };
  'GET /api/shares': { answer: Shares };
  'POST /api/shares': { body: ManyShares; answer: Shares };
  'GET /api/shares/log': { answer: Array<ShareLogEntry> };
  'PUT /api/shares/{tile}': { body: AudienceUpdate; answer: Audience };
  'DELETE /api/shares/{tile}/people/{handle}': { answer: Audience };
  'PUT /api/shares/{tile}/people/{handle}': { body: PersonMay; answer: Audience };
  'DELETE /api/shares/{tile}/public-link': { answer: Done };
  'POST /api/shares/{tile}/public-link': { answer: NewLink };
  'GET /api/shown-notes': { answer: NotesFromOthers };
  'PUT /api/shown-notes/{owner}': { body: ShownNotesAnswered; answer: NotesFromOthers };
  'DELETE /api/tile-phone/{tile}': { answer: TileOnPhone };
  'PUT /api/tile-phone/{tile}': { answer: TileOnPhone };
}
