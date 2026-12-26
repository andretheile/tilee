// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.

/** A proposal with what an administrator sees besides. */
export type AdminProposal = {
  id: string;
  state: ProposalState;
  /** What the idea is called in the gallery, and its version there. */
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
  state: ProposalState;
  /** What the idea is called in the gallery, and its version there. */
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

/** What a card says of an idea. */
export type CardWords = {
  title: string;
  description: string;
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

/** The same, of a route that says it in a word. */
export type Done = {
  ok: boolean;
};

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
export type LibraryFault = 'missing' | 'not_allowed' | 'too_large' | 'too_large_total' | 'not_text' | 'link' | 'invalid_json' | 'widget_json' | 'control_characters' | 'script_missing' | 'embed' | 'site' | 'memory' | 'script_tile' | 'script' | 'queries' | 'jobs' | 'project' | 'from' | 'name' | 'index' | 'version' | 'hash' | 'idea_json' | 'licence' | 'project_json' | 'lock' | 'email' | 'looks_like_key' | 'owner_data' | 'secret_value' | 'playbook' | 'page' | 'cover_field' | 'cover_size';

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

export type LineForLater = {
  until: Time;
};

/** The answer of a route that has nothing to say but that it is done. */
export type Nothing = Record<string, never>;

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

/** The name of a package of PyPI, as somebody wrote it. Two are equal when PyPI takes them for the same package: `Flask_Login` is `flask-login`. */
export type PackageName = string;

/** A package and its exact version, as a lock names them. */
export type PackageVersion = {
  name: PackageName;
  version: string;
};

/** A value that `where` can compare with: no list and no object. */
export type PlainValue = string | number | boolean | null;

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

/** How the project of a tile stands beside what the gallery has. */
export type ProjectBeside = 'new' | 'there' | 'changed';

/** A project's name, which is also its schema's in the workspace's database: 1 to 32 small letters, digits and `_`, the first a letter, and none that the database keeps for itself. */
export type ProjectName = string;

/** What the next proposal of an entry starts from. */
export type ProposalCard = {
  name: string;
  /** The gallery took the idea by this name. */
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
  state: ProposalState;
  /** What the idea is called in the gallery, and its version there. */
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

/** What a script of a tile is for, which its name says: `refresh.py`, `connect.mjs`, `job.sh`. */
export type ScriptKind = 'refresh' | 'connect' | 'job';

/** The SHA-256 of a text or a file, in lower-case hex. */
export type Sha256 = string;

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

/** A tile of the reader's that was taken from an entry: "On your board" on its card. */
export type TakenTile = {
  widget: TileName;
  title: string;
  /** The version that was taken. The number of a starter says nothing of its files, so it is left out. */
  version: number | null;
  /** There is a newer version that it can be updated to. */
  newer: boolean;
};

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

/** A day of the week, in JSON as `mon` to `sun`. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface Routes {
  'GET /api/admin/proposals': { answer: AdminProposalsResponse };
  'GET /api/admin/proposals/{id}': { answer: AdminProposalFull };
  'POST /api/admin/proposals/{id}/decline': { body: ProposalDeclined; answer: ProposalChanged };
  'POST /api/admin/proposals/{id}/merge': { answer: ProposalChanged };
  'POST /api/admin/proposals/{id}/send': { answer: ProposalChanged };
  'DELETE /api/arranged': { answer: ArrangedDropped };
  'GET /api/gallery/ideas': { query: LibraryAsked; answer: GalleryIdeasResponse };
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
  'PUT /api/now-lines': { body: SaidByTile; answer: SaidLines };
  'POST /api/now-lines/dismiss': { body: PressedLine; answer: Nothing };
  'POST /api/now-lines/done': { body: PressedLine; answer: FinishedLine };
  'POST /api/now-lines/later': { body: PressedLine; answer: LineForLater };
  'POST /api/now-lines/undo': { body: Undo; answer: Nothing };
  'DELETE /api/now-note': { answer: Nothing };
  'DELETE /api/now/{tile}': { answer: NowEntries };
  'GET /api/routines': { answer: Routines };
  'POST /api/routines': { body: RoutineInput; answer: Routine };
  'DELETE /api/routines/{id}': { answer: Done };
  'PATCH /api/routines/{id}': { body: RoutineWanted; answer: Routine };
  'DELETE /api/routines/{id}/change': { answer: Routine };
  'POST /api/routines/{id}/run': { answer: RoutineBegun };
  'GET /api/rules': { answer: FitRules };
  'DELETE /api/rules/{id}': { answer: Nothing };
  'PATCH /api/rules/{id}': { body: FitPress; answer: FitRuleInfo };
  'DELETE /api/tile-phone/{tile}': { answer: TileOnPhone };
  'PUT /api/tile-phone/{tile}': { answer: TileOnPhone };
  'GET /api/visitors/gallery': { query: VisitorsAsked; answer: VisitorGalleryResponse };
}
