// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.

/** An account as others are told of it. */
export type AccountUser = {
  handle: string;
  name: string;
};

/** A proposal with what an administrator sees besides. */
export type AdminProposal = {
  id: string;
  /** What it is of. */
  of: ProposalOf;
  state: ProposalState;
  /** What it is called in the gallery, and its version there. */
  name: string;
  version: number;
  madeAt: Time;
  /** Where its pull request is. */
  link: string | null;
  /** What the administrator who did not send it wrote. */
  reason: string | null;
  /** Why it was refused. */
  problems: Array<LibraryProblem>;
  /** The version of the entry that it was made of. */
  entryVersion: number;
  /** The gallery has this version already, and so it could not be sent. */
  galleryHas: number | null;
  title: string;
  /** What its person was called here when they proposed it. The gallery is told that name. */
  handle: string;
  /** What it was made of, and which tile that is of its person's while they offer it. */
  entry: string | null;
  hash: string;
  /** Which text its person said yes to. */
  consent: string;
  sentAt: Time | null;
  /** When the gallery last said how it stands there, and since when it has not. */
  checkedAt: Time | null;
  checkFailedAt: Time | null;
  /** Why the last try to send or to merge it came to nothing. */
  failure: ProposalFailure | null;
  /** The version that the gallery had when it was sent. */
  replaces: number | null;
  project: ProposalProject | null;
};

/** A proposal with its files. */
export type AdminProposalFull = {
  id: string;
  /** What it is of. */
  of: ProposalOf;
  state: ProposalState;
  /** What it is called in the gallery, and its version there. */
  name: string;
  version: number;
  madeAt: Time;
  /** Where its pull request is. */
  link: string | null;
  /** What the administrator who did not send it wrote. */
  reason: string | null;
  /** Why it was refused. */
  problems: Array<LibraryProblem>;
  /** The version of the entry that it was made of. */
  entryVersion: number;
  /** The gallery has this version already, and so it could not be sent. */
  galleryHas: number | null;
  title: string;
  /** What its person was called here when they proposed it. The gallery is told that name. */
  handle: string;
  /** What it was made of, and which tile that is of its person's while they offer it. */
  entry: string | null;
  hash: string;
  /** Which text its person said yes to. */
  consent: string;
  sentAt: Time | null;
  /** When the gallery last said how it stands there, and since when it has not. */
  checkedAt: Time | null;
  checkFailedAt: Time | null;
  /** Why the last try to send or to merge it came to nothing. */
  failure: ProposalFailure | null;
  /** The version that the gallery had when it was sent. */
  replaces: number | null;
  project: ProposalProject | null;
  files: Array<LibraryFile>;
  /** Those of the project that goes with it. */
  projectFiles: Array<LibraryFile>;
  example: unknown;
  /** Where its preview is, for this administrator. */
  preview?: string;
  /** What a proposal of a look is drawn from, while its file is there. */
  look: ProposedLook | null;
};

/** All proposals, and how this server stands at the gallery. */
export type AdminProposalsResponse = {
  account: GalleryAccountView;
  proposals: Array<AdminProposal>;
};

export type ArrangedDropped = {
  /** There was an order for today. */
  dropped: boolean;
};

/** What the page reads of a table. */
export type AssistantGrant = {
  table: TableName;
  /** Empty while nothing is allowed. */
  privileges: Array<TableRight>;
  oid: number | null;
  /** One of them at least, always in the same order. */
  wants: Array<TableRight> | null;
  wantsOid: number | null;
  facts: TableFacts | null;
  /** Names the question as it is shown. The yes to it says it again. */
  wantsDigest: Sha256 | null;
  previousFacts: TableFacts | null;
  requestedAt: Time | null;
  decidedAt: Time | null;
  held: boolean | null;
  reason: GrantReason | null;
  /** A text of a workspace, of at most `MAX` characters. A page shows it as it is. */
  detail: string | null;
};

/** The versions of the list. */
export type AssistantGrants = {
  grants: Array<AssistantGrant>;
  version: number;
  /** -1 when there is none yet. */
  confirmed: number;
  confirmedAt: Time | null;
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

/** What came of a cancel: what the runner was asked, if it is there, or that it was over already. */
export type Cancelled = {
  trigger: string | null;
} | {
  ok: boolean;
};

/** What a card says of an idea. */
export type CardWords = {
  title: string;
  description: string;
};

/** A file that differs, with the lines added and removed. None: it is no text. */
export type ChangedFile = {
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  path: string;
  added: number | null;
  removed: number | null;
};

export type Changes = {
  /** Its page is another one. */
  page: boolean;
  scripts: Array<TileUpdateScript>;
  secretsAdded: Array<string>;
  secretsRemoved: Array<string>;
  hostsAdded: Array<string>;
  /** It keeps what it holds in another form. */
  dataVersion: {
    from: number;
    to: number;
  } | null;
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

/** A commit named in full: the 40 hex digits of a SHA-1, or the 64 of a SHA-256. */
export type Commit = string;

export type CommitSubject = {
  commit: Commit;
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  subject: string;
};

/** The id of what began. */
export type ConnectBegun = {
  connect: string;
};

/** One that goes on. */
export type ConnectGoing = {
  id: string;
  widget: TileName;
  startedAt: Time;
  /** The last one; null before the first. */
  step: {
    step: 'link';
    url: string;
    /** What a program says, as one line of at most so many characters. */
    note: string | null;
  } | {
    step: 'need-code';
    publicKey: PublicKey;
    /** What a program says, as one line of at most so many characters. */
    label: string | null;
  } | {
    step: 'done';
    ok: boolean;
    /** What a program says, as one line of at most so many characters. */
    message: string;
    messageSaid?: Said;
  } | null;
};

/** What a page is told of one: each step, and how it ended. */
export type ConnectTold = {
  connect: string;
  widget: TileName;
} & ({
  step: 'link';
  url: string;
  /** What a program says, as one line of at most so many characters. */
  note: string | null;
} | {
  step: 'need-code';
  publicKey: PublicKey;
  /** What a program says, as one line of at most so many characters. */
  label: string | null;
} | {
  step: 'done';
  ok: boolean;
  /** What a program says, as one line of at most so many characters. */
  message: string;
  messageSaid?: Said;
});

export type Connector = {
  id: string;
  name: string;
  createdAt: Time;
  hasToken: boolean;
  firstUsedAt: Time | null;
  online: boolean;
  since: Time | null;
  lastSeen: Time | null;
  tiles: Array<ConnectorTile>;
  secrets: Array<Secret>;
  wanted: Array<WantedSecret>;
  publicKey: PublicKey | null;
};

export type ConnectorAsked = {
  name?: string;
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
};

export type ConnectorTile = {
  widget: TileName;
  title: string;
  state: TileRunState;
  reason?: TileRunReason;
};

/** The one answer that has a token in it. */
export type ConnectorToken = {
  id: string;
  name: string;
  token: string;
  hubUrl: string;
  createdAt: Time;
};

export type Connectors = {
  connectors: Array<Connector>;
  /** So many an account has at most, and so many tiles a connector. */
  max: number;
  maxTiles: number;
  unavailable: 'hub_board' | null;
};

/** The account's connection that goes on, and how its last one ended, as `Guided` writes them. */
export type Connects = {
  connect: ConnectGoing | null;
  /** For a page that did not hear it, for some minutes. */
  ended?: ConnectTold;
};

/** The project of a folder as a page shows it. */
export type ContributionProject = {
  kind: ProjectBeside;
  name: ProjectName;
  package: string;
  version: string;
  packages: number;
  /** The hosts that a project's programs reach, in the order a person is shown them, each once. Two lists of the same hosts are equal, whatever their order. */
  hosts: Array<Host>;
  /** The version that the gallery has, where this one replaces it, and the one that the tile needs there. */
  from: number | null;
  to: number;
  files: Array<LibraryFile>;
};

/** What somebody types to share a tile with everyone, and what they were shown of it. */
export type ContributionRequest = {
  /** The version of the text that they said yes to. */
  consent: string;
  /** The version of their offer that they saw. */
  entryVersion: number;
  /** What names the project that the text named. */
  project?: string;
  name: TileName;
  version: number;
  credit?: string;
  en: CardWords;
  de?: CardWords;
  tags?: Array<string>;
  /** What the project is for, when it goes with the tile. */
  purpose?: {
    en?: string;
    de?: string;
  };
};

/** The folder that the gallery would get, for its person to read. */
export type ContributionResponse = {
  name: TileName;
  files: Array<LibraryFile>;
  project: ContributionProject | null;
  /** What names all of it. A proposal says it back. */
  hash: string;
};

/** How the project of a tile stands beside the gallery's, before anything is typed. */
export type ContributionStanding = {
  /** None for a tile that runs none. */
  project: {
    kind: ProjectBeside;
    name: ProjectName;
    gallery: {
      en: string;
      de: string | null;
    } | null;
  } | null;
};

/** Where a person and an agent write to each other. Each has messages of its own, and an agent session that remembers what was said in it. */
export type Conversation = string;

/** What a copy changes in what is offered. */
export type CopyChanges = {
  /** The version that is offered. */
  since: number;
  /** Its page is another one. */
  page: boolean;
  scripts: Array<TileUpdateScript>;
  secretsAdded: Array<string>;
  secretsRemoved: Array<string>;
  hostsAdded: Array<string>;
  /** It keeps what it holds in another form. */
  dataVersion: {
    from: number;
    to: number;
  } | null;
  /** What it is called or described as. */
  card: boolean;
  example: boolean;
  playbook: boolean;
};

/** Where a tile stands in this server's gallery. */
export type CopyStanding = {
  entry: OwnEntryState | null;
  /** When its copy came, if there is one. */
  preparedAt: string | null;
};

/** What is in the database, and how much room it takes. */
export type Database = {
  available: boolean;
  /** Whether there is one yet; left out where nobody knows. */
  present?: boolean;
  /** Why nothing of it is shown. */
  reason: NoDatabase | null;
  tables: Array<DbTable> | null;
  bytes: number | null;
  usage: WorkspaceUsage | null;
  asOf: Time | null;
};

export type DbColumn = {
  name: string;
  type: string;
};

export type DbTable = {
  name: string;
  columns: Array<DbColumn>;
  /** As the database estimates it; -1 while it did not. */
  rows: number;
  bytes: number;
};

/** One value that the package's programs read: no secret, and the project's alone. */
export type DeclaredSetting = {
  env: SettingName;
  /** As a program gets it; an empty one is not set. Without a default the package needs a value. */
  default?: string;
  label?: SettingWords;
  help?: SettingWords;
  /** Whether the page shows it under "More". */
  advanced?: true;
} & ({
  type: 'text';
  max_length: number;
} | {
  type: 'number';
  min?: number;
  max?: number;
} | {
  type: 'switch';
  consent?: 'health';
} | {
  type: 'choice';
  choices: Array<SettingChoice>;
} | {
  type: 'choices';
  choices: Array<SettingChoice>;
} | {
  type: 'time_zone';
} | {
  type: 'language';
});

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

/** A project as a page shows it, before somebody says yes to it. */
export type EntryProjectView = {
  name: ProjectName;
  /** The main package, and its version. */
  package: string;
  version: string;
  /** All of them, the main one as well. */
  packages: Array<PackageVersion>;
  lockSha256: Sha256;
  /** The hosts that a project's programs reach, in the order a person is shown them, each once. Two lists of the same hosts are equal, whatever their order. */
  hosts: Array<Host>;
  purpose: string;
  /** What the page sends back with the yes. */
  digest: string;
};

/** The lasting id of a fact: `f-3c8q1dzt`. */
export type FactId = string;

/** The person's secret that a repository is read with, and the one host it goes to. */
export type FetchSecret = {
  name: SecretName;
  host: Host;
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

/** How this server's app stands at the gallery, for the administrators. */
export type GalleryAccountView = {
  repository: string;
  url: string;
  appId: string;
  /** `<its name>[bot]`. */
  login: string | null;
  checkedAt: Time | null;
  failure: ProposalFailure | null;
};

/** One of the product's ideas in words for the assistant. */
export type GalleryIdea = {
  id: string;
  title: string;
  text: string;
  /** What the assistant is asked. */
  ask: string;
  /** What the person must have for it, such as a mailbox that is connected. */
  needs: string | null;
};

export type GalleryIdeasResponse = {
  ideas: Array<GalleryIdea>;
};

/** A look that everybody on this server may take. */
export type GalleryLook = {
  id: string;
  version: number;
  title: string;
  description: string;
  /** What it is drawn from. */
  look: OwnLook;
  /** Who it is said to be from; empty when nobody is named. */
  by: string;
  /** The gallery that has it; none for a look that somebody shares here. */
  gallery: {
    id: string;
    /** Where it is, unless it is the product's own. */
    host: string | null;
  } | null;
  /** The look that it was made from, if that was another one of the gallery. */
  after: LookAfter | null;
  /** How often somebody took it. */
  taken: number;
  /** The looks on the reader's board that were taken from it. */
  onBoard: Array<LookOnBoard>;
  /** For whoever shares it. */
  mine: SharedLook | null;
};

export type GalleryLooksResponse = {
  looks: Array<GalleryLook>;
};

export type GivenFile = {
  id: string;
  /** How an assistant names it in the chat; none for a tile's picture. */
  ref: string | null;
  kind: 'chat' | 'widget';
  name: string;
  size: number;
  picture: boolean;
  type: string;
  widget: string | null;
  key: string | null;
  createdAt: Time;
  expiresAt: Time | null;
  expired: boolean;
};

export type GivenFiles = {
  /** The bytes of these files. */
  used: number;
  /** What the account's workspace keeps on this server in all: its snapshots, sites and history with these. */
  kept: number;
  /** For all of `kept`. */
  limit: number;
  files: Array<GivenFile>;
};

/** The versions of the list. */
export type GrantAllowed = {
  grant: AssistantGrant | null;
  /** The workspace confirmed the change. */
  synced: boolean;
  version: number;
  /** -1 when there is none yet. */
  confirmed: number;
  confirmedAt: Time | null;
};

export type GrantDeclined = {
  ok: boolean;
  /** What they allowed before, which stays. */
  remaining: AssistantGrant | null;
};

export type GrantReason = 'invalid' | 'gone' | 'not_a_table' | 'has_rule' | 'has_children' | 'cascade' | 'no_database' | 'database_starting' | 'over_allowance' | 'failed' | 'changed';

/** The versions of the list. */
export type GrantTakenBack = {
  ok: boolean;
  /** The workspace confirmed the change. */
  synced: boolean;
  version: number;
  /** -1 when there is none yet. */
  confirmed: number;
  confirmedAt: Time | null;
};

/** What a person says yes to: what they were shown. */
export type GrantYes = {
  /** One of them at least, always in the same order. */
  privileges: Array<TableRight>;
  oid: number;
  digest: Sha256;
};

/** `Left` without the texts, which are downloaded. */
export type HandoverLeft = {
  at: Time;
  until: Time;
  by: HandoverLeftBy;
  files: Array<HandoverLeftFile>;
};

/** Who left it. */
export type HandoverLeftBy = 'workspace' | 'tries' | 'administrator';

export type HandoverLeftFile = {
  path: string;
  reason: string;
};

export type HandoverNotHeld = {
  path: string;
  why: HandoverWhy;
};

export type HandoverWhy = 'missing' | 'different';

/** Where a tile's script may go in the home network: one address, or a network such as `192.168.1.0/24`, that lies wholly in the ranges of home networks. Never a name, as whoever answers for it could lead the script anywhere. */
export type HomeAddress = string;

/** A host that a project may reach, in small letters, or `*.` and a name, for that name and every one below it. Its last part starts with a letter, so an address of a machine is none. */
export type Host = string;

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

/** A job as the page shows it, with its last run. */
export type Job = {
  widget: TileName;
  job: string;
  title: string;
  limit: string;
  command: string;
  secrets: Array<string>;
  ask?: JobAsk;
  digest: string;
  run: JobRun | null;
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

export type JobChanged = {
  run: JobRun;
};

/** What a person is shown of a job before they start it. */
export type JobDefinition = {
  command: string;
  secrets: Array<string>;
  limit: string;
  project?: string;
  ask?: JobAsk;
};

export type JobEndCode = 'job_changed';

/** What the builder asks for, with what the job is called now. */
export type JobRequest = {
  id: string;
  /** The builder's run that asked. */
  run: string;
  widget: string;
  job: string;
  state: JobRequestState;
  createdAt: Time;
  /** What the person is shown, which is what they start. */
  definition: JobDefinition;
  /** What the builder proposes as the answer to the job's question. */
  input: string | null;
  title: string;
};

export type JobRequestState = 'waiting' | 'started' | 'declined' | 'expired' | 'changed';

/** As the pages see it. */
export type JobRun = {
  id: string;
  widget: string;
  job: string;
  state: JobState;
  /** From 0 to 1; `None` before the script said. */
  progress: number | null;
  /** What the script says it does. */
  note: string | null;
  /** Its last words. */
  message: string | null;
  /** The code of these, when they are the runner's own or the hub's, and not the script's. */
  messageSaid?: Said;
  startedAt: Time;
  endedAt: Time | null;
  /** The runner was told to stop it, and has not said that it did. */
  stopping: boolean;
  /** What the person answered to its question. */
  input: string | null;
  code: JobEndCode | null;
  /** Its person has seen how it ended, and no page shows that any more. */
  putAway: boolean;
};

export type JobStart = {
  /** Of what the page showed; a tool that starts a job may leave it out. */
  digest?: string;
  input?: string;
};

/** The id of its run. */
export type JobStarted = {
  id: string;
};

export type JobState = 'running' | 'done' | 'failed' | 'stopped';

export type Jobs = {
  available: boolean;
  /** Why the workspace runs none. */
  reason: 'not_protected' | null;
  jobs: Array<Job>;
  /** The id of the run that goes on. */
  running: string | null;
  requests: Array<JobRequest>;
  workspace: WorkspaceStatus;
  /** The workspace has no room left, and starts none. */
  over: boolean;
};

/** A page of the list, as the workspace gives it and the page gets it. */
export type Kept = {
  available: boolean;
  reason: NoKeptFiles | null;
  files: Array<KeptFileInfo>;
  /** Of all, and not of this page. */
  total: number;
  bytes: number;
  /** Files in the folder that somebody put there by hand. */
  unrecorded: number;
  /** A check is under way. */
  verifying: boolean;
  lastCheck: KeptCheck | null;
};

export type KeptCheck = {
  at: string;
  checked: number;
  changed: number;
  missing: number;
};

/** A file that a person keeps for a tile: `<tile>/<name>`. */
export type KeptFile = string;

export type KeptFileInfo = {
  /** The tile whose script or job kept it. */
  widget: TileName;
  name: KeptName;
  bytes: number;
  sha256: Sha256;
  keptAt: string;
  /** What the last check found. */
  status: KeptStatus;
  checkedAt?: string;
};

export type KeptFiles = {
  refs: Array<KeptFile>;
};

/** The name of a file that a person keeps in the workspace: one part of a path, which does not begin with a dot. */
export type KeptName = string;

export type KeptNotRemoved = {
  ref: string;
  message: string;
};

/** Which page of the list: from which file on, and how many at most. */
export type KeptPart = {
  offset?: string;
  limit?: string;
};

/** What a workspace says that it removed. */
export type KeptRemoved = {
  removed: Array<KeptFile>;
  failed: Array<KeptNotRemoved>;
};

export type KeptStatus = 'unchecked' | 'ok' | 'changed' | 'missing';

export type KeptToCheck = {
  refs?: Array<KeptFile>;
};

/** A language that Tilee speaks: the page, its mails and its messages. English is the one it falls back to. */
export type Language = 'en' | 'de';

/** What stands behind the `?` of a request. */
export type LibraryAsked = {
  /** What is searched for. */
  q?: string;
  /** The language to answer in; the person's own when none is named. */
  lang?: string;
};

/** An entry of the library as somebody with an account is shown it. */
export type LibraryEntry = {
  id: string;
  version: number;
  title: string;
  description: string;
  tags: Array<string>;
  /** Who it is said to be from; empty when nobody is named. */
  by: {
    name: string;
  };
  hasScript: boolean;
  /** The hosts that its scripts name. */
  contacts: Array<string>;
  /** The secrets that its scripts need. */
  wantsSecrets: Array<string>;
  /** It is of the product. */
  starter: boolean;
  /** What a tile taken from it is called, where that name is free. */
  widget: string;
  /** The gallery that it is an idea of. */
  gallery?: {
    id: string;
    /** Where it is, unless it is the product's own. */
    host: string | null;
  };
  project?: EntryProjectView;
  /** It has instructions for the assistant. */
  playbook?: boolean;
  /** The bytes of its files, with the example. */
  size: number;
  /** How often somebody else took it. */
  taken: number;
  /** The reader offers it. */
  mine: boolean;
  offeredAt: string | null;
  /** Where its preview is, for this session and for some hours. */
  preview?: string;
  /** The reader's tiles that were taken from it. */
  onBoard?: Array<TakenTile>;
  /** The last proposal of it, for whoever offers it. Null for none. */
  proposal?: ProposalView | null;
  /** What the next one starts from. Null before the first. */
  proposalCard?: ProposalCard | null;
};

/** An entry with its files, as a page gets it. */
export type LibraryEntryFull = {
  id: string;
  version: number;
  title: string;
  description: string;
  tags: Array<string>;
  /** Who it is said to be from; empty when nobody is named. */
  by: {
    name: string;
  };
  hasScript: boolean;
  /** The hosts that its scripts name. */
  contacts: Array<string>;
  /** The secrets that its scripts need. */
  wantsSecrets: Array<string>;
  /** It is of the product. */
  starter: boolean;
  /** What a tile taken from it is called, where that name is free. */
  widget: string;
  /** The gallery that it is an idea of. */
  gallery?: {
    id: string;
    /** Where it is, unless it is the product's own. */
    host: string | null;
  };
  project?: EntryProjectView;
  /** It has instructions for the assistant. */
  playbook?: boolean;
  /** The bytes of its files, with the example. */
  size: number;
  /** How often somebody else took it. */
  taken: number;
  /** The reader offers it. */
  mine: boolean;
  offeredAt: string | null;
  /** Where its preview is, for this session and for some hours. */
  preview?: string;
  /** The reader's tiles that were taken from it. */
  onBoard?: Array<TakenTile>;
  /** The last proposal of it, for whoever offers it. Null for none. */
  proposal?: ProposalView | null;
  /** What the next one starts from. Null before the first. */
  proposalCard?: ProposalCard | null;
  /** What a take writes into the tile's folder. */
  files: Array<LibraryFile>;
  /** The made-up data that it is shown with. */
  example: unknown;
  /** The hash of these files. Whoever takes the tile names it. */
  hash: Sha256;
  /** What it would have the reader's assistant do, for them to agree to. */
  instructions?: {
    text: string;
    sha256: string;
  };
};

/** What kind of problem it is, for a program that reads it. */
export type LibraryFault = 'missing' | 'not_allowed' | 'too_large' | 'too_large_total' | 'not_text' | 'link' | 'invalid_json' | 'widget_json' | 'control_characters' | 'script_missing' | 'embed' | 'site' | 'memory' | 'script_tile' | 'script' | 'queries' | 'jobs' | 'project' | 'from' | 'name' | 'index' | 'version' | 'hash' | 'idea_json' | 'licence' | 'project_json' | 'lock' | 'look_json' | 'email' | 'looks_like_key' | 'owner_data' | 'secret_value' | 'playbook' | 'page' | 'cover_field' | 'cover_size';

/** A file of a tile: its name in the tile's folder, and its text. */
export type LibraryFile = {
  path: string;
  content: string;
};

/** An entry in a list of the library. */
export type LibraryFound = {
  id: string;
  version: number;
  title: string;
  description: string;
  tags: Array<string>;
  /** Who it is said to be from; empty when nobody is named. */
  by: {
    name: string;
  };
  hasScript: boolean;
  /** The hosts that its scripts name. */
  contacts: Array<string>;
  /** The secrets that its scripts need. */
  wantsSecrets: Array<string>;
  /** It is of the product. */
  starter: boolean;
  /** What a tile taken from it is called, where that name is free. */
  widget: string;
  /** The gallery that it is an idea of. */
  gallery?: {
    id: string;
    /** Where it is, unless it is the product's own. */
    host: string | null;
  };
  project?: EntryProjectView;
  /** It has instructions for the assistant. */
  playbook?: boolean;
  /** The bytes of its files, with the example. */
  size: number;
  /** How often somebody else took it. */
  taken: number;
  /** The reader offers it. */
  mine: boolean;
  offeredAt: string | null;
  /** Where its preview is, for this session and for some hours. */
  preview?: string;
  /** The reader's tiles that were taken from it. */
  onBoard?: Array<TakenTile>;
  /** The last proposal of it, for whoever offers it. Null for none. */
  proposal?: ProposalView | null;
  /** What the next one starts from. Null before the first. */
  proposalCard?: ProposalCard | null;
  /** How well it fits, or null when only words were compared. */
  score?: number | null;
};

export type LibraryListResponse = {
  /** How they were searched for. */
  by?: 'meaning' | 'words';
  entries: Array<LibraryFound>;
};

/** What a person says yes to when they offer a tile to the others here. */
export type LibraryOffer = {
  widget: TileName;
  /** Which version of the text the person said yes to. */
  consent: string;
  /** The hash of the copy that they were shown. */
  shown: Sha256;
};

/** Something about one file, for the person whose tile it is. */
export type LibraryProblem = {
  file: string;
  /** The line, from 1; none for the whole file. */
  line: number | null;
  reason: LibraryFault;
  message: string;
  /** The same as a code, for the page's own sentence. */
  messageSaid?: Said;
};

/** A repository's licence as it states it: a file and its first line, or a field of its manifest. */
export type Licence = {
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  file?: string;
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  line?: string;
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  spdx?: string;
};

export type LineForLater = {
  until: Time;
};

/** A file by which a repository says exactly what is installed for it. */
export type LockFile = 'requirements.lock' | 'requirements.txt' | 'uv.lock' | 'package-lock.json' | 'yarn.lock' | 'pnpm-lock.yaml';

/** Another look, by what it is called, and whoever is credited for it. */
export type LookAfter = {
  title: string;
  credit?: string;
};

/** A look on the reader's board that was taken from the gallery. */
export type LookOnBoard = {
  name: TileName;
  version: number;
  /** Whether the reader changed it since. */
  changed: boolean;
};

/** A proposal, as its person is told of it. */
export type LookProposalMade = {
  proposal: ProposalView;
};

/** What a person says yes to when they give a look to everyone. */
export type LookProposalRequest = {
  /** The version of the text that they said yes to. */
  consent: string;
  /** The version of what they share here that they saw. */
  version: number;
  credit?: string;
};

/** Where a look was taken from. */
export type LookTaken = {
  /** Its id in the gallery. */
  entry: string;
  version: number;
  /** Whether it has other values by now than it was taken with. */
  changed: boolean;
};

/** What stands behind the `?` of a request. */
export type LooksAsked = {
  /** The language to answer in; the person's own when none is named. */
  lang?: string;
};

/** A source with its token, which is shown this once. */
export type MadeSource = {
  source: PublishSource;
  token: string;
};

export type MailChannel = {
  /** The one that the account confirmed; without one mail cannot be switched on. */
  address: string | null;
  assistant: boolean;
  on: boolean;
  sentToday: number;
};

/** The server of a mailbox that a person connects for their assistant: a host's name in lower case with a letter at the beginning of its last part. No address of a machine, no wildcard, and no port, which is always 993. */
export type MailServer = string;

export type MailSwitches = {
  on?: boolean;
  assistant?: boolean;
};

/** The runner's word, and the mailbox as it is after it. */
export type MailboxAnswer = {
  ok: boolean;
  message: string;
  messageSaid?: Said;
  mailbox: MailboxHeld | null;
};

/** How the runner says it, and the page gets it. */
export type MailboxHeld = {
  server: MailServer;
  setAt: Time;
  refused: boolean;
};

/** The name of the server, and beside it the user name and the password for the runner alone. */
export type MailboxSignIn = {
  ephemeralKey: PublicKey;
  iv: string;
  ciphertext: string;
  server: MailServer;
};

export type MailboxStands = {
  available: boolean;
  reason: SecretsUnavailable | null;
  mailbox: MailboxHeld | null;
  publicKey: PublicKey | null;
  workspace: WorkspaceStatus;
};

/** The id of a suggestion: `c-3c8q1dzt`. */
export type MarkId = string;

/** A colour that is shown in another shade, because nobody could read this one. */
export type MovedColour = {
  /** `accent.light` */
  field: string;
  /** A colour, written `#4f7cff`. */
  from: string;
  /** A colour, written `#4f7cff`. */
  to: string;
};

export type NewPushAddress = {
  url: string;
};

export type NewScript = {
  script: OwnScript;
};

/** A source as its person describes it. */
export type NewSource = {
  name: TileName;
  widgets?: Array<TileName>;
  sites?: Array<TileName>;
  place?: boolean;
  ends?: string;
};

export type NoDatabase = 'workspace_offline' | 'unavailable' | Without;

/** Why the page gets no list. */
export type NoKeptFiles = 'workspace_offline' | 'not_protected' | 'no_file_space' | 'unavailable';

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

/** What the page is told that wants a tile in a workspace. */
export type OnItsWay = {
  /** By this the page hears how it went. */
  trigger: string;
  /** How the project stands that it runs, if it runs one. */
  project?: 'there' | 'installing';
};

/** Somebody else's page or fact, as a link names it: `@nora/p-7k2m9xq4`. Whether the person sees it is another question. */
export type OthersNote = string;

/** What its owner offers of it already. */
export type OwnEntryState = {
  id: string;
  version: number;
  offeredAt: string | null;
  /** It is the very copy that is prepared. */
  same: boolean;
  /** An administrator took it down. */
  removed: boolean;
};

/** A look of a person's own that can be worn. */
export type OwnLook = {
  title: string;
  /** The title in a language, where it has another one there. */
  titles?: {
    de?: string;
    en?: string;
  };
  /** Which of Tilee's looks it is laid over. */
  base: ThemeStyle;
  /** What it is drawn from. */
  wears: OwnLookValues;
  from?: LookTaken;
};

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

/** A script in which everything is right, as the page's form has it. */
export type OwnScript = {
  title: string;
  language: ScriptLanguage;
  code: string;
  every: string;
  /** It also runs while nobody looks at the board, and wakes a workspace that sleeps for it. */
  whileAsleep: boolean;
  secrets: Array<SecretName>;
};

/** What changes from one lock to another. */
export type PackageChanges = {
  added: Array<PackageVersion>;
  removed: Array<PackageVersion>;
  changed: Array<PackageMoved>;
};

/** A package that another version takes the place of. */
export type PackageMoved = {
  name: PackageName;
  from: string;
  to: string;
};

/** The name of a package of PyPI, as somebody wrote it. Two are equal when PyPI takes them for the same package: `Flask_Login` is `flask-login`. */
export type PackageName = string;

/** A package and its exact version, as a lock names them. */
export type PackageVersion = {
  name: PackageName;
  version: string;
};

/** The lasting id of a page: `p-7k2m9xq4`. It is drawn at random, never made of a title or a place, and never used twice. */
export type PageId = string;

/** What a page is about. */
export type PageKind = 'person' | 'place' | 'plan' | 'habit' | 'topic';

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

/** A copy as its owner is shown it. */
export type PreparedOffer = {
  widget: TileName;
  commit: string;
  files: Array<LibraryFile>;
  example: unknown;
  title: string;
  description: string;
  contacts: Array<string>;
  wantsSecrets: Array<string>;
  hasScript: boolean;
  /** What names all of it. It comes back with the yes. */
  shown: string;
  /** Why it cannot be offered. */
  problems: Array<LibraryProblem>;
  /** What would be better, which keeps nobody from offering it. */
  warnings: Array<LibraryProblem>;
  preview: string | null;
  preparedAt: string;
  entry: OwnEntryState | null;
  /** When something in its folder changed last, if the workspace said so. */
  tileChangedAt: string | null;
  /** What it changes in what is offered, if it changes anything. */
  changes: CopyChanges | null;
  /** The project of packages that goes with it. */
  project: EntryProjectView | null;
};

/** Which line somebody pressed something at. */
export type PressedLine = {
  widget: string;
  text: string;
};

/** A project as the page shows it. */
export type Project = {
  name: ProjectName;
  /** The hosts that a project's programs reach, in the order a person is shown them, each once. Two lists of the same hosts are equal, whatever their order. */
  hosts: Array<Host>;
  /** What it is for, as its person read it. */
  purpose: string;
  /** When they agreed to it as it is. */
  agreedAt: Time;
  state: ProjectState;
  env: ProjectRuns | null;
  /** What the workspace says of the state. */
  message: string | null;
  settings: ProjectSettingsSummary;
} & ({
  source: 'repository';
} & ProjectRepository | {
  source: 'packages';
  package: PackageName;
  version: string;
  packages: Array<PackageVersion>;
  lockSha256: Sha256;
  /** None: the builder asked for it. */
  offered: {
    /** None: the entry is not in the library any more. */
    by: string | null;
  } | null;
  stateLock: Sha256 | null;
});

/** How the project of a tile stands beside what the gallery has. */
export type ProjectBeside = 'new' | 'there' | 'changed';

/** A project's name, which is also its schema's in the workspace's database: 1 to 32 small letters, digits and `_`, the first a letter, and none that the database keeps for itself. */
export type ProjectName = string;

export type ProjectRepository = {
  url: RepositoryAddress;
  commit: Commit;
  fetchSecret: FetchSecret | null;
  licence: Licence | null;
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  committedAt: string | null;
  /** The commit that the workspace has. */
  stateCommit: Commit | null;
};

/** A request as the page shows it. */
export type ProjectRequest = {
  id: string;
  kind: ProjectRequestKind;
  name: ProjectName;
  /** The hosts that a project's programs reach, in the order a person is shown them, each once. Two lists of the same hosts are equal, whatever their order. */
  hosts: Array<Host>;
  purpose: string;
  status: ProjectRequestStatus;
  message: string | null;
  requestedAt: Time;
  /** It took the place of one that waited, so that its person reads it again instead of answering what they read before. */
  replaced?: boolean;
  /** The hosts that the project may reach now, which a change of it may change. */
  currentHosts: Array<Host>;
} & ({
  source: 'repository';
  url: RepositoryAddress;
  commit: Commit;
  /** The commit that the project is at. Null: the project is new. */
  fromCommit: Commit | null;
  /** How the builder named the commit: `commit`, or `tag` and the tag. */
  how?: string;
  /** The page tells by this one, which is always said, whether something was seen of a new repository. */
  fetchSecret: FetchSecret | null;
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  committedAt?: string;
  licence?: Licence;
  bytes?: number;
  fileCount?: number;
  /** At most `MAX` of something. */
  locks?: Array<LockFile>;
  /** Whether every package that its lock file pins has a hash. Without one, the same version need not be the same file. */
  hashed?: boolean;
  history?: RepositoryHistory;
  /** How many commits lie between. None: they were not counted. */
  commits?: number;
  /** At most `MAX` of something. */
  subjects?: Array<CommitSubject>;
  /** How many more there are than `subjects` has. */
  subjectsMore?: number;
  /** At most `MAX` of something. */
  changed?: Array<ChangedFile>;
  changedMore?: number;
  /** At most `MAX` of something. */
  lockFiles?: Array<LockFile>;
  /** What changes in the lock files, and so in what will be installed. */
  lockDiff?: string;
  lockDiffBytes?: number;
  lockDiffCut?: boolean;
} | {
  source: 'packages';
  package: PackageName;
  version: string;
  packages: Array<PackageVersion>;
  lockSha256: Sha256;
  fromLockSha256: Sha256 | null;
  changes?: PackageChanges;
  /** The tile of others that it goes with. */
  take?: {
    entry: string;
    title: string;
    /** Who offers it. None: the entry is not in the library any more. */
    by: string | null;
  };
});

export type ProjectRequestKind = 'add' | 'update';

export type ProjectRequestStatus = 'pending' | 'applied' | 'declined' | 'failed' | 'expired' | 'applying';

/** What its programs run with. */
export type ProjectRuns = 'python' | 'node';

/** One value that the package's programs read: no secret, and the project's alone. */
export type ProjectSetting = {
  env: SettingName;
  /** As a program gets it; an empty one is not set. Without a default the package needs a value. */
  default?: string;
  label?: SettingWords;
  help?: SettingWords;
  /** Whether the page shows it under "More". */
  advanced?: true;
  required: boolean;
  /** What the programs get; empty when that is nothing. */
  value: string;
  from: SettingFrom | null;
  change: ProjectSettingChange | null;
} & ({
  type: 'text';
  max_length: number;
} | {
  type: 'number';
  min?: number;
  max?: number;
} | {
  type: 'switch';
  consent?: 'health';
} | {
  type: 'choice';
  choices: Array<SettingChoice>;
} | {
  type: 'choices';
  choices: Array<SettingChoice>;
} | {
  type: 'time_zone';
} | {
  type: 'language';
});

export type ProjectSettingChange = {
  how: 'person' | 'proposal:builder' | 'proposal:assistant' | 'reset';
  at: Time;
  /** The package and its version that sent it back. */
  package?: string;
};

export type ProjectSettingProposal = {
  id: string;
  value: string;
  by: 'builder' | 'assistant';
  /** The run under whose answer it stands. */
  run: string;
  at: Time;
  project: ProjectName;
  /** How a person reads the project. */
  projectTitle: string;
  setting: DeclaredSetting;
  /** What the programs get for it now. */
  current: string;
};

/** By the names of the settings: a text, a number, a switch's true or false, a list of choices, or null for the default. */
export type ProjectSettingValues = {
  values: Record<string, string | number | boolean | Array<string> | null>;
};

/** A project's settings as the page shows them. */
export type ProjectSettings = {
  project: ProjectName;
  state: ProjectSettingsState;
  /** Why none count, though the package has a contract. */
  problem: string | null;
  package: string | null;
  settings: Array<ProjectSetting>;
  /** Those that need a value and have none, so that the programs do not start. */
  missing: Array<SettingName>;
  proposals: Array<ProjectSettingProposal>;
  savedAt: Time | null;
  /** What a project always has from its person's account. */
  account: {
    timeZone: string;
    language: Language;
  };
};

export type ProjectSettingsState = 'declared' | 'none' | 'refused' | 'not_read' | 'repository';

/** Of a project's settings what the list of all projects says. */
export type ProjectSettingsSummary = {
  state: ProjectSettingsState;
  count: number;
  missing: Array<SettingName>;
  savedAt: Time | null;
  proposals: Array<ProjectSettingProposal>;
};

export type ProjectState = 'ready' | 'fetching' | 'building' | 'failed' | 'missing';

export type Projects = {
  projects: Array<Project>;
  requests: Array<ProjectRequest>;
  /** How many projects a workspace may have. */
  slots: number;
  workspace: WorkspaceStatus;
};

/** What the next proposal of an entry starts from. */
export type ProposalCard = {
  name: string;
  /** The gallery took it by this name. */
  nameFixed: boolean;
  version: number;
  credit: string | null;
  en: CardWords;
  de: CardWords | null;
};

/** A proposal after an administrator did something with it. */
export type ProposalChanged = {
  proposal: AdminProposal;
};

/** Why something is not sent, for its person to read. */
export type ProposalDeclined = {
  reason?: string;
};

/** Why something was not done at the gallery. */
export type ProposalFailure = {
  code: string;
  status: number | null;
  detail: string;
  at: Time;
};

/** A proposal, as whoever asked for something with it is told of it. */
export type ProposalMade = {
  proposal: ProposalView;
};

/** What a proposal is of. */
export type ProposalOf = 'tile' | 'look';

/** The project that a proposed tile runs, and how that stood beside the gallery's. */
export type ProposalProject = {
  kind: ProjectBeside;
  name: ProjectName;
  /** The version that the gallery had, and the one that the tile needs there. */
  from: number | null;
  to: number;
  /** When the gallery had the very project: what that was, which it still has to be. */
  lockSha256: string;
  /** The hosts that a project's programs reach, in the order a person is shown them, each once. Two lists of the same hosts are equal, whatever their order. */
  hosts: Array<Host>;
  /** What the person's yes to the project named. */
  digest: string;
};

/** What a person proposes: what they typed, and the hash of the folder that they saw. */
export type ProposalRequest = {
  /** The version of the text that they said yes to. */
  consent: string;
  /** The version of their offer that they saw. */
  entryVersion: number;
  /** What names the project that the text named. */
  project?: string;
  name: TileName;
  version: number;
  credit?: string;
  en: CardWords;
  de?: CardWords;
  tags?: Array<string>;
  /** What the project is for, when it goes with the tile. */
  purpose?: {
    en?: string;
    de?: string;
  };
  hash: string;
};

/** Where a proposal stands. */
export type ProposalState = 'sending' | 'waiting' | 'sent' | 'merged' | 'closed' | 'declined' | 'refused';

/** A proposal as its person sees it. */
export type ProposalView = {
  id: string;
  /** What it is of. */
  of: ProposalOf;
  state: ProposalState;
  /** What it is called in the gallery, and its version there. */
  name: string;
  version: number;
  madeAt: Time;
  /** Where its pull request is. */
  link: string | null;
  /** What the administrator who did not send it wrote. */
  reason: string | null;
  /** Why it was refused. */
  problems: Array<LibraryProblem>;
  /** The version of the entry that it was made of. */
  entryVersion: number;
  /** The gallery has this version already, and so it could not be sent. */
  galleryHas: number | null;
};

/** What became of proposing an entry, and what the next proposal of it starts from. */
export type Proposed = {
  /** The last proposal of it, for whoever offers it. Null for none. */
  proposal: ProposalView | null;
  /** What the next one starts from. Null before the first. */
  proposalCard: ProposalCard | null;
};

/** What an administrator looks at before a look goes to the gallery. */
export type ProposedLook = {
  look: OwnLook;
  en: CardWords;
  de: CardWords | null;
  credit: string | null;
  after: LookAfter | null;
  /** The colours that are shown otherwise than they were chosen, because nobody could read them. */
  moved: Array<MovedColour>;
  /** The lowest contrast of any text of a look. */
  contrast: {
    light: number;
    dark: number;
  };
};

/** The key for which a page encrypts, of an exchange over the curve P-256. */
export type PublicKey = {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
};

/** The most of everything, as the page says it to the person who makes a source. */
export type PublishLimits = {
  sourcesPerAccount: number;
  widgetsPerSource: number;
  sitesPerSource: number;
  /** With what the tiles are to hold. An hour's are a source's, and a day's its account's. */
  widgetsPerHour: number;
  widgetsPerDay: number;
  sitesPerHour: number;
  sitesPerDay: number;
};

/** A source as its account's person sees it, without anything of its token. */
export type PublishSource = {
  id: string;
  name: string;
  widgets: Array<TileName>;
  sites: Array<TileName>;
  place: boolean;
  /** The last day on which it may publish, as the account has its days. */
  ends: string | null;
  /** That day is over. */
  ended: boolean;
  createdAt: Time;
  createdBy: AccountUser | null;
  last: SourcePublish | null;
};

/** The address of a tile, as its person sees it. */
export type PushAddress = {
  /** The secret in it, until it is shown as a whole. */
  url: string;
  createdAt: Time;
  /** When something was stored last that was sent there. */
  lastUsed: Time | null;
};

/** The tiles that have an address, by their names. */
export type PushAddresses = {
  widgets: Record<string, PushAddress>;
};

/** Where a repository is: `https://<host>/<owner>/<repository>`, written in one way however somebody typed it. */
export type RepositoryAddress = string;

/** Whether a new commit continues the one that a project is at. */
export type RepositoryHistory = 'continues' | 'rewritten' | 'unknown' | 'gone';

export type RequestedJobStart = {
  input?: string;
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

export type ScriptChange = {
  script: OwnScript;
  /** Of the script that was shown. It is changed while it is still that one. */
  base: Sha256;
};

/** What a script of a tile is for, which its name says: `refresh.py`, `connect.mjs`, `job.sh`. */
export type ScriptKind = 'refresh' | 'connect' | 'job';

export type ScriptLanguage = 'python' | 'javascript' | 'shell';

/** What a page encrypted. */
export type Sealed = {
  ephemeralKey: PublicKey;
  iv: string;
  ciphertext: string;
};

/** A secret as its person sees it. */
export type Secret = {
  name: SecretName;
  updatedAt: Time;
  usedBy: Array<string>;
};

/** The name of a secret: 2 to 64 capital letters, digits and underscores, starting with a letter, and none of the reserved ones. */
export type SecretName = string;

export type Secrets = {
  /** Whether the workspace can keep secrets. */
  available: boolean;
  reason: SecretsUnavailable | null;
  /** Null while its runner is not there, or did not say it yet. */
  publicKey: PublicKey | null;
  workspace: WorkspaceStatus;
  secrets: Array<Secret>;
  wanted: Array<WantedSecret>;
};

/** Why the workspace is given no secrets. */
export type SecretsUnavailable = 'not_protected' | 'not_reported';

/** Who gets a workspace that the server makes. */
export type ServerWorkspaceMode = 'provisioned' | 'byo' | 'hybrid';

export type SettingChoice = {
  value: string;
  label?: SettingWords;
};

/** Where the value of a setting comes from. */
export type SettingFrom = 'person' | 'default' | 'account' | 'unfit' | 'missing';

/** A setting's name, which is that of a variable in the environment of the project's programs. It is none that could change where a program connects, which code it runs, or how the workspace's tools run. */
export type SettingName = string;

/** A text in up to eight languages, of which English is always one. */
export type SettingWords = Record<string, string>;

/** The SHA-256 of a text or a file, in lower-case hex. */
export type Sha256 = string;

/** What a person says yes to when they share a look of theirs with the others here. */
export type ShareLookRequest = {
  /** The look of their board, by its name there. */
  look: TileName;
  /** Which version of the text the person said yes to. */
  consent: string;
  en: CardWords;
  de?: CardWords;
};

export type ShareLookResponse = {
  id: string;
};

/** What whoever shares a look is told of it besides. */
export type SharedLook = {
  /** The look of their board that it was made of. */
  name: TileName;
  en: CardWords;
  de: CardWords | null;
  sharedAt: string;
  /** Whether that look of their board is as it was then. False when it is gone. */
  isCurrent: boolean;
  /** An administrator took it down, and nobody else is shown it. */
  isRemoved: boolean;
  /** What became of proposing it to the product's gallery. None where nothing can be proposed. */
  proposed: Proposed | null;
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

/** The script of a tile as its workspace shows it, to be changed on the page. */
export type ShownScript = {
  script: OwnScript;
  /** The hash of the files that it is from (`crate::taken::Tile::hash`). A change is made while they are the same. */
  base: Sha256;
};

/** Somebody whom the person shows notes to, with the pages. */
export type ShownToPerson = {
  handle: string;
  name: string;
  pages: Array<NotePageOfReader>;
};

export type SleepState = 'awake' | 'falling_asleep' | 'asleep' | 'waking';

/** What it did last, and when. */
export type SourcePublish = {
  at: Time;
  /** `widget`, `site`, or `data` for what a tile holds. */
  kind: string;
  name: string;
  /** The source's own word for what it published. */
  version: string | null;
  /** `taken`, `stored`, `waiting`, `lost`, or why the workspace does not have it. */
  outcome: string;
  commit: string | null;
  /** More about that for the account's person. The source never gets it. */
  message: string | null;
};

export type Sources = {
  sources: Array<PublishSource>;
  limits: PublishLimits;
};

/** What a thing in a tile held, in eight characters. */
export type Stamp = string;

/** How much room everything of an account takes: what its tiles hold, which the hub keeps, and its workspace. */
export type StorageUse = {
  used: number;
  limit: number;
  workspace: WorkspaceUsage | null;
};

export type TableCascade = {
  /** A text of a workspace, of at most `MAX` characters. A page shows it as it is. */
  from: string;
  on: 'delete' | 'update';
  action: 'cascade' | 'set null' | 'set default';
};

export type TableColumn = {
  /** A text of a workspace, of at most `MAX` characters. A page shows it as it is. */
  name: string;
  /** A text of a workspace, of at most `MAX` characters. A page shows it as it is. */
  type: string;
};

/** What the database says of a table. A person reads all of it before they say yes. */
export type TableFacts = {
  table: TableName;
  exists: boolean;
  /** Its number in the database: another table under the same name has another. */
  oid?: number;
  /** `table`, `partitioned table`, `view`, …. */
  kind?: string;
  /** As the database estimates it; -1 while it did not. */
  rows?: number;
  /** At most `MAX` of something. */
  columns?: Array<TableColumn>;
  /** Rules on it, tables below it, and the keys by which other tables change with it. The workspace opens no table that has one. */
  rules?: number;
  /** At most `MAX` of something. */
  children?: Array<string>;
  /** At most `MAX` of something. */
  cascades?: Array<TableCascade>;
  /** The digest of its columns, all of them. */
  shape?: Sha256;
};

/** The name of a table that can be asked for. */
export type TableName = string;

/** What an assistant may do to the rows of a table. */
export type TableRight = 'insert' | 'update' | 'delete';

/** A take, by the version of the look that the person was shown. */
export type TakeLookRequest = {
  version: number;
  /** The look of their board that a newer version is to replace. */
  replaces?: TileName;
  /** Also when they changed that one. */
  overwrite?: boolean;
  /** The board's theme from now on, if the board is to wear the look: the page's own, whatever it says for the look's name. */
  theme?: unknown;
};

export type TakeLookResponse = {
  /** What the look is called on the board. */
  look: TileName;
  /** By this the page hears how it went. */
  trigger: string;
  /** How it went, where the hub keeps the board. */
  outcome?: unknown;
};

/** How a take went on a board that the hub keeps. */
export type TakeOutcome = {
  id: string;
  type: 'library-take';
  ok: boolean;
  message: string;
  messageSaid?: Said;
  entry: string;
  /** What the tile is called. */
  widget: TileName;
};

/** A take, by the version of the entry that the person was shown. */
export type TakeRequest = {
  version: number;
  /** What the tile is to be called. */
  as?: TileName;
  /** Whether it is to stand on the board, and not only be there. */
  place?: boolean;
  /** The files that a take writes. */
  hash?: Sha256;
  /** The script that somebody else wrote. */
  script?: 'seen';
  /** The project of packages that is set up. */
  project?: Sha256;
  playbook?: Sha256 | 'no';
};

/** What the page is told that takes something. On a board that the hub keeps the tile is there at once, and the board says how that went. */
export type TakeResponse = {
  /** By this the page hears how it went. */
  trigger: string;
  /** How the project stands that it runs, if it runs one. */
  project?: 'there' | 'installing';
  outcome?: TakeOutcome;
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

/** A tile of the reader's that was taken from an entry: "On your board" on its card. */
export type TakenTile = {
  widget: TileName;
  title: string;
  /** The version that was taken. The number of a starter says nothing of its files, so it is left out. */
  version: number | null;
  /** There is a newer version that it can be updated to. */
  newer: boolean;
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

export type ThemeFont = 'atelier' | 'system' | 'serif' | 'mono' | 'rounded';

export type ThemeStyle = 'day' | 'glaze' | 'leaf' | 'lines' | 'terminal' | 'calm' | 'atelier' | 'clean' | 'paper' | 'contrast' | 'soft' | 'neon';

/** The two that the builder is to merge, as the person was shown them. */
export type TileMergeRequest = {
  /** The hash of the new version. */
  hash: Sha256;
  /** The hash of the tile as it was. */
  base: Sha256;
};

/** A tile's name, `widgets/<name>/` in a workspace. A folder of a board, a site and a source that publishes are named by the same rule. */
export type TileName = string;

/** Whether a tile's lines go to the person's phone. */
export type TileOnPhone = {
  on: boolean;
};

/** What names a tile on a board: `shopping` for one of the account's own, `@anna/shopping` for one that somebody shares. */
export type TileRef = string;

export type TileRun = {
  widget: TileName;
  title: string;
  state: TileRunState;
  /** Of the files that the connector would run; null before the workspace sent them. */
  digest: string | null;
  commit: string | null;
  files: Array<TileRunFile>;
  refresh: TileRunRefresh | null;
  /** The places that the tile names. The person gives the address of each. */
  reaches: Array<WidgetReach>;
  /** Their last yes. */
  approved: TileRunApproved | null;
  reason?: TileRunReason;
};

export type TileRunAllowed = {
  ok: boolean;
  state: TileRunState;
};

/** To which files it was, with which addresses, and when. */
export type TileRunApproved = {
  digest: string;
  reaches: Record<string, HomeAddress>;
  at: Time;
};

export type TileRunFile = {
  path: string;
  bytes: number;
  exec: boolean;
  text: string | null;
};

/** Why the tile is refused, as a problem of the board says it. */
export type TileRunReason = {
  message: string;
  messageSaid?: Said;
};

export type TileRunRefresh = {
  command: string;
  /** A span of time as the file writes it: a number and `m`, `h` or `d`. */
  every: string;
  secrets: Array<SecretName>;
};

export type TileRunState = 'no_connector' | 'refused' | 'no_files' | 'waits' | 'changed' | 'approved';

export type TileRunYes = {
  digest?: string;
  reaches?: Record<string, string>;
};

/** What an update changes in a tile. */
export type TileUpdate = {
  widget: TileName;
  title: string;
  /** What a tile was taken from: something that somebody here offers, a starter, or an idea of a gallery. */
  kind: 'entry' | 'starter' | 'idea';
  /** The versions. The number of a starter says nothing. */
  from: number | null;
  to: number | null;
  source: LibraryEntry;
  /** Its page is another one. */
  page: boolean;
  scripts: Array<TileUpdateScript>;
  secretsAdded: Array<string>;
  secretsRemoved: Array<string>;
  hostsAdded: Array<string>;
  /** It keeps what it holds in another form. */
  dataVersion: {
    from: number;
    to: number;
  } | null;
  /** The scripts that come or change, when somebody else wrote them. */
  scriptFiles: Array<LibraryFile>;
  /** A project of packages that the new version needs otherwise than it is in the workspace. */
  project: {
    /** What becomes of something. */
    change: 'added' | 'changed' | 'removed';
    view: EntryProjectView;
  } | null;
  /** Somebody changed the tile since it was taken. That would be gone with the new version alone. */
  edited: boolean;
  /** The tile with both, what they changed and what is new. Null when nobody changed it, and when its workspace is too old to merge them. */
  merge: TileUpdateMerge | null;
  /** What the yes names: the new version, and the tile as it is. */
  hash: string;
  base: string;
  playbook: TileUpdatePlaybook | null;
};

/** How far a tile that somebody changed and its new version are one. */
export type TileUpdateMerge = {
  /** What came of it. Null while there is something that the builder has to settle. */
  tile: TileUpdateMerged | null;
  /** The builder merged them. */
  byBuilder: boolean;
  /** The files in which both changed the same. */
  both: Array<string>;
  /** Nobody knows how the tile was when it was taken, so nobody can tell what was changed in it. */
  unknown: boolean;
  /** The builder has what it needs to merge them. */
  laidOut: boolean;
};

/** A tile with what its person changed in it and with what is new. */
export type TileUpdateMerged = {
  /** What the yes names. */
  hash: string;
  /** Where it is shown. */
  preview: string | null;
  /** What it changes of the tile as it is now. */
  changes: Changes;
};

/** What becomes of the instructions that the assistant follows for the tile. */
export type TileUpdatePlaybook = {
  /** What becomes of something. */
  change: 'added' | 'changed' | 'removed' | null;
  before: string | null;
  after: string | null;
  /** What it follows now is not what came with the tile. */
  editedByBuilder: boolean;
  /** The text stays, but the project whose commands it names is another one. */
  reask: boolean;
  /** The person's yes or no is needed. */
  asked: boolean;
  /** What names the new text, for the yes. */
  sha: string | null;
  /** What names the text that is followed now, for the yes as well. */
  base: string | null;
};

/** What a person says yes to when their tile gets a newer version. */
export type TileUpdateRequest = {
  /** The files that a take writes. */
  hash?: Sha256;
  /** The script that somebody else wrote. */
  script?: 'seen';
  /** The project of packages that is set up. */
  project?: Sha256;
  playbook?: Sha256 | 'no';
  /** The hash of the tile as it was when they read what changes. */
  base: Sha256;
  /** The hash of the merged tile that they saw, when their own changes are to stay. */
  merged?: Sha256;
  /** The hash of the instructions that the assistant followed then, or null. Missing when none were shown. */
  playbookBase?: Sha256 | null;
};

export type TileUpdateScript = {
  path: string;
  kind: ScriptKind;
  /** What becomes of something. */
  change: 'added' | 'changed' | 'removed';
};

/** A moment, in milliseconds since 1970. As text, in JSON too, it is what JavaScript makes of a date, `2026-12-24T08:00:00.000Z`. */
export type Time = string;

/** What a workspace or a connector was asked just now. Its account's pages hear by this id how it went. */
export type Trigger = {
  trigger: string;
};

/** One that was finished, by what its answer gave for that. */
export type Undo = {
  undo: string;
};

/** An entry as a visitor sees it. */
export type VisitorEntry = {
  id: string;
  version: number;
  title: string;
  description: string;
  tags: Array<string>;
  /** Who it is said to be from; empty when nobody is named. */
  by: {
    name: string;
  };
  hasScript: boolean;
  /** The hosts that its scripts name. */
  contacts: Array<string>;
  /** The secrets that its scripts need. */
  wantsSecrets: Array<string>;
  /** It is of the product. */
  starter: boolean;
  /** What a tile taken from it is called, where that name is free. */
  widget: string;
  /** The gallery that it is an idea of. */
  gallery?: {
    id: string;
    /** Where it is, unless it is the product's own. */
    host: string | null;
  };
  project?: EntryProjectView;
  /** It has instructions for the assistant. */
  playbook?: boolean;
  /** Where its preview is. */
  preview: string;
  /** The made-up data that it is shown with. */
  example: unknown;
};

/** The starters, and the ideas of the galleries. */
export type VisitorGalleryResponse = {
  entries: Array<VisitorEntry>;
};

export type VisitorsAsked = {
  lang?: string;
};

/** Why it did not wake, as far as its person is told. */
export type WakeTrouble = 'start' | 'full';

/** One that tiles use, and that is not set. */
export type WantedSecret = {
  name: string;
  widgets: Array<string>;
};

/** A day of the week, in JSON as `mon` to `sun`. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** A place in a home's network. */
export type WidgetReach = {
  /** The script finds the address in `BOARD_REACH_<NAME>`. */
  name: string;
  /** What the person is asked for. */
  label: string;
};

/** The body of a route that takes nothing but their password, if the server wants it. */
export type WithPassword = {
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
};

/** Why tiles have no database. */
export type Without = 'no_workspace' | 'not_protected' | 'no_database';

/** Where an account's board lives. */
export type WorkspaceMode = 'hub' | 'provisioned' | 'byo';

/** Where the board lives from now on. */
export type WorkspaceMoved = {
  ok: boolean;
  mode: WorkspaceMode;
};

/** What a person has chosen for their board, and what else they may choose. */
export type WorkspacePairing = {
  mode: WorkspaceMode;
  serverMode: ServerWorkspaceMode;
  hasToken: boolean;
  /** The person made it. */
  ownToken: boolean;
  tokenCreatedAt: string | null;
  online: boolean;
  lastSeen: Time | null;
  /** Whether the server makes workspaces for those who ask. */
  managedAvailable: boolean;
  /** How many more it can make for them. */
  managedSlotsLeft: number;
  /** The person asked for one, and waits. */
  request: WorkspaceRequest | null;
  /** The board waits to be taken over. */
  handover: boolean;
  /** What the last board that was refused did not hold of it, and how many more are refused. */
  handoverNotHeld: Array<HandoverNotHeld>;
  handoverTriesLeft: number;
  /** What the workspace did not take, while it is kept. */
  handoverLeft: HandoverLeft | null;
};

/** Somebody asked for a workspace that the server makes. */
export type WorkspaceRequest = {
  requestedAt: Time;
  endsAt: Time;
};

/** How a workspace sleeps, for its account's pages. */
export type WorkspaceSleep = {
  state: SleepState;
  since: Time;
  /** Why it did not wake, until it is tried again. */
  failed: WakeTrouble | null;
  /** Whether it can sleep at all: this server lets workspaces sleep, and the machine of this one starts and stops it. */
  possible: boolean;
  /** Its account lets it sleep. */
  on: boolean;
};

/** How a workspace stands, as pages are told it (`workspace` in many answers, and the event of that name). */
export type WorkspaceStatus = {
  online: boolean;
  /** When it was last heard from, which is now while it is connected; `None` when it never was. */
  lastSeen: Time | null;
  /** It runs on its person's own computer, and not on the server. */
  ownMachine?: true;
  /** How it sleeps, on a server that has machines for workspaces. */
  sleep?: WorkspaceSleep;
};

/** The one answer that has the token in it. */
export type WorkspaceToken = {
  token: string;
  hubUrl: string;
  createdAt: Time;
  mode: WorkspaceMode;
};

/** In bytes. */
export type WorkspaceUsage = {
  files: number;
  database: number;
  databasePresent: boolean;
  /** For both together. */
  limit: number;
  over: boolean;
  reportedAt: Time;
};

export interface Routes {
  'GET /api/admin/proposals': { answer: AdminProposalsResponse };
  'GET /api/admin/proposals/{id}': { answer: AdminProposalFull };
  'POST /api/admin/proposals/{id}/decline': { body: ProposalDeclined; answer: ProposalChanged };
  'POST /api/admin/proposals/{id}/merge': { answer: ProposalChanged };
  'POST /api/admin/proposals/{id}/send': { answer: ProposalChanged };
  'POST /api/agents/logins/{id}/cancel': { answer: Cancelled };
  'POST /api/agents/logins/{id}/code': { body: Sealed; answer: Trigger };
  'DELETE /api/arranged': { answer: ArrangedDropped };
  'GET /api/channels': { answer: ChannelsResponse };
  'PATCH /api/channels/device': { body: DeviceSwitches; answer: ChannelsResponse };
  'POST /api/channels/device': { body: DeviceSubscription; answer: DeviceAllowedResponse };
  'DELETE /api/channels/device/{device}': { answer: ChannelsResponse };
  'PATCH /api/channels/mail': { body: MailSwitches; answer: ChannelsResponse };
  'DELETE /api/channels/telegram': { answer: ChannelsResponse };
  'PATCH /api/channels/telegram': { body: TelegramSwitches; answer: ChannelsResponse };
  'POST /api/channels/telegram/pairing': { answer: TelegramPairingResponse };
  'GET /api/connectors': { answer: Connectors };
  'POST /api/connectors': { body: ConnectorAsked; answer: ConnectorToken };
  'DELETE /api/connectors/{id}': { body: WithPassword; answer: Done };
  'DELETE /api/connectors/{id}/secrets/{name}': { answer: Trigger };
  'PUT /api/connectors/{id}/secrets/{name}': { body: Sealed; answer: Trigger };
  'GET /api/connectors/{id}/tiles/{tile}': { answer: TileRun };
  'DELETE /api/connectors/{id}/tiles/{tile}/approval': { answer: Done };
  'POST /api/connectors/{id}/tiles/{tile}/approval': { body: TileRunYes; answer: TileRunAllowed };
  'POST /api/connectors/{id}/token': { body: WithPassword; answer: ConnectorToken };
  'GET /api/connects': { answer: Connects };
  'POST /api/connects/{id}/cancel': { answer: Cancelled };
  'POST /api/connects/{id}/code': { body: Sealed; answer: Trigger };
  'GET /api/db': { answer: Database };
  'GET /api/db/assistant-grants': { answer: AssistantGrants };
  'DELETE /api/db/assistant-grants/{table}': { answer: GrantTakenBack };
  'POST /api/db/assistant-grants/{table}/approve': { body: GrantYes; answer: GrantAllowed };
  'POST /api/db/assistant-grants/{table}/decline': { answer: GrantDeclined };
  'GET /api/files': { answer: GivenFiles };
  'DELETE /api/files/{id}': { answer: Done };
  'GET /api/gallery/ideas': { query: LibraryAsked; answer: GalleryIdeasResponse };
  'GET /api/gallery/looks': { query: LooksAsked; answer: GalleryLooksResponse };
  'POST /api/gallery/looks': { body: ShareLookRequest; answer: ShareLookResponse };
  'DELETE /api/gallery/looks/{id}': { answer: Done };
  'DELETE /api/gallery/looks/{id}/proposal': {  };
  'POST /api/gallery/looks/{id}/proposal': { body: LookProposalRequest; answer: LookProposalMade };
  'POST /api/gallery/looks/{id}/take': { body: TakeLookRequest; answer: TakeLookResponse };
  'GET /api/jobs': { answer: Jobs };
  'POST /api/jobs/requests/{request}/decline': { answer: Done };
  'POST /api/jobs/requests/{request}/start': { body: RequestedJobStart; answer: JobStarted };
  'POST /api/jobs/{run}/put-away': { answer: JobChanged };
  'POST /api/jobs/{run}/stop': { answer: JobChanged };
  'GET /api/kept': { query: KeptPart; answer: Kept };
  'POST /api/kept/remove': { body: KeptFiles; answer: KeptRemoved };
  'POST /api/kept/verify': { body: KeptToCheck; answer: Done };
  'GET /api/library': { query: LibraryAsked; answer: LibraryListResponse };
  'POST /api/library': { query: LibraryAsked; body: LibraryOffer; answer: LibraryEntryFull };
  'GET /api/library/prepared/{tile}': { query: LibraryAsked; answer: PreparedOffer };
  'GET /api/library/standing/{tile}': { answer: CopyStanding };
  'GET /api/library/updates/{tile}': { query: LibraryAsked; answer: TileUpdate };
  'POST /api/library/updates/{tile}': { query: LibraryAsked; body: TileUpdateRequest; answer: OnItsWay };
  'POST /api/library/updates/{tile}/merge': { query: LibraryAsked; body: TileMergeRequest; answer: Done };
  'DELETE /api/library/{id}': { answer: Done };
  'GET /api/library/{id}': { query: LibraryAsked; answer: LibraryEntryFull };
  'GET /api/library/{id}/contribution': { answer: ContributionStanding };
  'POST /api/library/{id}/contribution': { body: ContributionRequest; answer: ContributionResponse };
  'DELETE /api/library/{id}/proposal': {  };
  'POST /api/library/{id}/proposal': { body: ProposalRequest; answer: ProposalMade };
  'POST /api/library/{id}/take': { query: LibraryAsked; body: TakeRequest; answer: TakeResponse };
  'DELETE /api/mailbox': { answer: MailboxAnswer };
  'GET /api/mailbox': { answer: MailboxStands };
  'PUT /api/mailbox': { body: MailboxSignIn; answer: MailboxAnswer };
  'POST /api/mailbox/test': { answer: MailboxAnswer };
  'GET /api/me/storage': { answer: StorageUse };
  'GET /api/me/workspace': { answer: WorkspacePairing };
  'POST /api/me/workspace/request-managed': { answer: WorkspaceMoved };
  'DELETE /api/me/workspace/token': { body: WithPassword; answer: WorkspaceMoved };
  'POST /api/me/workspace/token': { body: WithPassword; answer: WorkspaceToken };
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
  'GET /api/projects': { answer: Projects };
  'POST /api/projects/requests/{request}/approve': { answer: Done };
  'POST /api/projects/requests/{request}/decline': { answer: Done };
  'DELETE /api/projects/{project}': { answer: Done };
  'GET /api/projects/{project}/settings': { answer: ProjectSettings };
  'PUT /api/projects/{project}/settings': { body: ProjectSettingValues; answer: ProjectSettings };
  'DELETE /api/projects/{project}/settings/proposals/{proposal}': { answer: Done };
  'POST /api/projects/{project}/settings/proposals/{proposal}/set': { answer: ProjectSettings };
  'GET /api/push-addresses': { answer: PushAddresses };
  'GET /api/routines': { answer: Routines };
  'POST /api/routines': { body: RoutineInput; answer: Routine };
  'DELETE /api/routines/{id}': { answer: Done };
  'PATCH /api/routines/{id}': { body: RoutineWanted; answer: Routine };
  'DELETE /api/routines/{id}/change': { answer: Routine };
  'POST /api/routines/{id}/run': { answer: RoutineBegun };
  'GET /api/rules': { answer: FitRules };
  'DELETE /api/rules/{id}': { answer: Nothing };
  'PATCH /api/rules/{id}': { body: FitPress; answer: FitRuleInfo };
  'POST /api/scripts': { body: NewScript; answer: Trigger };
  'GET /api/scripts/{tile}': { answer: ShownScript };
  'PUT /api/scripts/{tile}': { body: ScriptChange; answer: Trigger };
  'GET /api/secrets': { answer: Secrets };
  'DELETE /api/secrets/{name}': { answer: Trigger };
  'PUT /api/secrets/{name}': { body: Sealed; answer: Trigger };
  'GET /api/shown-notes': { answer: NotesFromOthers };
  'PUT /api/shown-notes/{owner}': { body: ShownNotesAnswered; answer: NotesFromOthers };
  'GET /api/sources': { answer: Sources };
  'POST /api/sources': { body: NewSource; answer: MadeSource };
  'DELETE /api/sources/{id}': { answer: Done };
  'DELETE /api/tile-phone/{tile}': { answer: TileOnPhone };
  'PUT /api/tile-phone/{tile}': { answer: TileOnPhone };
  'GET /api/visitors/gallery': { query: VisitorsAsked; answer: VisitorGalleryResponse };
  'POST /api/widgets/{tile}/connect': { answer: ConnectBegun };
  'POST /api/widgets/{tile}/jobs/{job}/start': { body: JobStart; answer: JobStarted };
  'DELETE /api/widgets/{widget}/push-address': { answer: Done };
  'POST /api/widgets/{widget}/push-address': { answer: NewPushAddress };
}
