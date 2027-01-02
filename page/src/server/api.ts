// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.

/** How an account came to be here. */
export type AccountCame =
/** A person made it as a page account. */
| {
  how: 'page';
}
/** By an invitation: `by` is the administrator, while they have an account, and `recorded` whether the invitation is still kept. */
| {
  how: 'invitation';
  by: string | null;
  recorded: boolean;
}
| {
  how: 'registration';
};

/** What the page is told whose person had an account deleted. */
export type AccountDeleted = {
  deleted: boolean;
};

/** What goes with an account that is deleted, or why it is not to be. */
export type AccountDeletion = {
  handle: string;
  kind: AccountKind;
  /** The page accounts that nobody else manages. */
  pageAccounts: Array<string>;
  workspaces: Array<{
    handle: string;
    mode: WorkspaceMode;
  }>;
  /** How many of their tiles somebody else can see. */
  sharedTiles: number;
  refusal: {
    code: string;
    message: string;
  } | null;
};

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

export type AccountSettings = {
  /** Whether the account's workspace may sleep. */
  sleep: boolean;
};

export type AccountSettingsResponse = {
  sleep: boolean;
  workspace: WorkspaceStatus;
};

export type AccountState = 'active' | 'suspended' | 'deleting';

/** Whether an agent builds for a person. */
export type AccountSwitch = {
  on: boolean;
};

/** An account as others are told of it. */
export type AccountUser = {
  handle: string;
  name: string;
};

export type AccountWorkspace = {
  mode: WorkspaceMode;
  sleep: SleepState | null;
  runnerSeen: string | null;
  /** Nothing of a board on the hub, as of the next one. */
  setup: WorkspaceSetup | null;
  agentConnected: boolean | null;
};

/** The handles of all accounts that are deleted from now on. */
export type AccountsDeleted = {
  deleted: Array<string>;
};

export type ActAs = {
  handle: string;
};

/** What the tile's script printed, or null. */
export type ActionAnswer = {
  answer: unknown;
};

/** The values for an action, by their names. Nothing sent is none. */
export type ActionInput = {
  input?: Record<string, unknown>;
};

/** What the page showed when its person agreed. */
export type ActionsAllowed = {
  digest: string;
};

/** What a person agrees to for one tile. */
export type ActionsOfTile = {
  widget: TileName;
  stand: ActionsStand;
  /** Says what is shown here. Whoever agrees to it names it. */
  digest: string;
  actions: Array<{
    name: string;
    title: string;
    reads: boolean;
  }>;
  /** The hosts that a project's programs reach, in the order a person is shown them, each once. Two lists of the same hosts are equal, whatever their order. */
  hosts: Array<Host>;
  secrets: Array<SecretName>;
  /** When they agreed or switched them off, and what of this they had never agreed to until then. Both are left out while they were never asked. */
  at?: Time;
  added?: {
    actions: Array<string>;
    hosts: Array<string>;
    secrets: Array<SecretName>;
  };
};

/** How the actions of a tile stand. */
export type ActionsStand = 'allowed' | 'off' | 'waiting';

/** The one that answers it now. */
export type ActiveAgent = {
  active: AgentName;
};

export type AddressProven = {
  address: string;
};

/** A code is on its way to it. */
export type AddressStarted = {
  address: string;
  expiresAt: Time;
  /** Null when the code is not sent again. */
  resendAt: Time | null;
  sendsLeft: number;
};

export type AdminAccount = {
  handle: string;
  name: string;
  kind: AccountKind;
  /** Of a page account, the owner first. */
  managers: Array<string>;
  address: ConfirmedAddress | null;
  came: AccountCame;
  createdAt: string;
  workspace: AccountWorkspace;
  /** When its person last used the page, or somebody last acted for it. */
  lastSeen: string | null;
  state: AccountState;
  /** They run this server. */
  admin: boolean;
  /** Nothing for a page account, for which the persons count who act for it. */
  builder?: boolean;
};

export type AdminAccounts = {
  /** The newest first. */
  accounts: Array<AdminAccount>;
  maxAccounts: number;
  /** The workspaces of deleted accounts that are still to be removed by hand. */
  removals: Array<WorkspaceRemoval>;
  /** On a server with terms of use alone. */
  terms?: WithoutTerms;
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

/** The same, as pages and the runner are told it. */
export type AgentAccess = {
  staySignedIn: StaySignedIn;
  /** The end of a time that is over stays until the next sign-in. Null for always. */
  signedInUntil: Time | null;
  paused: boolean;
  /** Null for a pause until it is resumed. */
  pausedUntil: Time | null;
};

/** For how long the agent is there now. */
export type AgentAccessNow = {
  access: AgentAccess;
};

/** The agent that is to answer the chat. */
export type AgentChoice = {
  agent: AgentName;
};

/** How the agent that answers the chat was chosen. */
export type AgentChosenBy = 'user' | 'only' | 'takeover';

/** What the runner found of an agent, for how long it is there, and whether it is kept from its login. */
export type AgentInfo = {
  access: AgentAccess;
  separation: AgentSeparation;
  installed: boolean;
  version: string | null;
  /** Nothing for one whose CLI cannot say it. */
  signedIn: boolean | null;
  method: 'subscription' | 'api-key' | null;
  /** When its login ends, where its CLI says that. */
  expiresAt: string | null;
  /** A word on it for its person. */
  detail: string;
  detailSaid?: Said;
  /** How much of the internet it can be given here. */
  internetLevels: Array<InternetLevel>;
  /** The number of the way in which the runner runs it. What a check found counts for that alone. */
  separationRev: number;
  /** Those that its CLI listed for the account that is signed in, or those of the server that the account may use. */
  models: Array<string>;
  /** What an administrator calls some of these models of the server, by the models' own names. */
  titles?: Record<string, string>;
  /** Its program, where the workspace's image leaves it to the person to put it there. Nothing where the image has it, and where nobody can have it. */
  program?: AgentProgram;
};

/** An agent, in the order the page lists them. How each is run, the runner's adapters say. `server` is the open model that the server itself has: nobody signs in to it, and whoever runs the server says who may use it. */
export type AgentName = 'claude' | 'codex' | 'grok' | 'antigravity' | 'copilot' | 'opencode' | 'server';

export type AgentPause = {
  /** Null until it is resumed, which has to be said. */
  hours: number | null;
};

/** A program that a person puts in their own workspace, from its vendor, and takes out again. */
export type AgentProgram = {
  stands: 'absent' | 'here' | 'comes' | 'failed';
  /** How much of it has come, of a hundred. */
  percent: number | null;
  /** How much is fetched, and how much of the server's disk it takes. */
  downloadMegabytes: number;
  diskMegabytes: number;
};

/** What a page shows of whether an agent is kept from its login. */
export type AgentSeparation = {
  commands: SeparationState;
  tools: SeparationState;
  network: SeparationState;
  /** How it was run in the last check, and when that was. */
  version: string | null;
  separationRev: number | null;
  checkedAt: Time | null;
  /** How much of the internet the assistant has now. */
  internet: InternetLevel;
  /** The last check counts, and ended before every step was done. These points are not known because of that. */
  incomplete: boolean;
  unfinished: Array<SeparationPoint>;
  keptFrom: Record<string, Time>;
  checking: {
    id: string;
    startedAt: Time;
  } | null;
  /** Why the last check found nothing. */
  problem: string | null;
  problemSaid?: Said;
};

export type AgentStay = {
  staySignedIn: StaySignedIn;
};

/** The agents of the account, and which of them answers. */
export type Agents = {
  /** The agent that answers the chat. */
  active: AgentName | null;
  activeChosenBy: AgentChosenBy | null;
  /** Those that are offered, by their names. */
  agents: Record<string, AgentInfo>;
  /** The sign-in that goes on. */
  login: LoginGoing | null;
  /** How the last one ended, for a page that did not hear it, for some minutes. */
  loginEnded?: LoginTold;
  /** The server's own models that this account may use. With any, the agent `server` is among them as soon as the workspace has the program for it. */
  serverAi: Array<ServerAi>;
  /** The workspace runs with separate users. Only then a check can confirm anything. */
  separateUsers: boolean;
  workspace: WorkspaceStatus;
};

export type AllAskedSettings = {
  /** The newest first. */
  proposals: Array<AskedSettings>;
};

export type AppGrant = {
  id: string;
  app: string;
  returnsTo: string;
  scopes: Array<AppScope>;
  createdAt: Time;
  lastUsedAt: Time | null;
};

/** The apps that a person let in. */
export type AppGrants = {
  /** Where an app finds the board. */
  address: string;
  grants: Array<AppGrant>;
};

/** One of `RIGHTS`. */
export type AppScope = 'board:read' | 'board:write' | 'board:assistant';

export type ArrangedDropped = {
  /** There was an order for today. */
  dropped: boolean;
};

/** An order as the page and a run have it. */
export type ArrangedShown = {
  order: Array<string>;
  /** The title of the routine that sent it. */
  routine: string;
  at: Time;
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

/** It as a page shows it. */
export type AskedChange = {
  name: AskedSetting;
  /** `default` is the agent's own model or thinking level. */
  value: string;
  /** The agent that a model or a thinking level is for. */
  agent?: AgentName;
  /** What it changes; null when it cannot be changed any longer. */
  now: string | null;
};

/** Somebody who was asked, and which answer they gave. */
export type AskedPerson = {
  id: string;
  name: string;
  answer: number | null;
};

/** A setting that can be proposed. */
export type AskedSetting = 'language' | 'timezone' | 'model.builder' | 'model.assistant' | 'model.routine' | 'thinking.builder' | 'thinking.assistant' | 'thinking.routine' | 'sleep' | 'telegram.assistant' | 'telegram.asks' | 'mail.on' | 'mail.assistant' | 'device.assistant' | 'device.waits' | 'device.asks';

/** What a run proposes, as a page shows it. */
export type AskedSettings = {
  at: Time;
  /** Null while it waits. */
  became: 'set' | 'no' | 'replaced' | null;
  changes: Array<AskedChange>;
  conversation: Conversation;
  run: string;
};

/** What a person answers. Their page has changed the settings by the time that it says so, also where it takes a yes back. */
export type AskedSettingsAnswer = {
  set: boolean;
};

/** The questions that a person asked, is asked, or that others ask about their tiles; and those prepared for them. */
export type Asks = {
  asks: Array<Ask>;
  prepared: Array<PreparedAsk>;
};

/** The picture behind the person's board. */
export type AssetsResponse = {
  background: {
    url: string;
    updatedAt: string;
    bytes: number;
  } | null;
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

/** Where the browser goes next, back to the app. */
export type AuthorizationAnswer = {
  back: string;
};

export type AuthorizationDecision = {
  /** What the app asked for, as the page has it in its address. */
  query: string;
  allow: boolean;
  /** Otherwise all that it asked for. */
  scopes?: Array<AppScope>;
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
};

export type AuthorizationProblem = 'unknown_app' | 'app_unreadable' | 'return_address' | 'request' | 'page_account' | 'too_many';

/** What the page shows of an app's request, or why the person cannot let that one in. */
export type AuthorizationView = {
  ok: true;
  app: {
    name: string;
    /** The app is of whoever has this host, as its document is there. */
    confirmedHost: string | null;
  };
  returnsTo: {
    host: string;
    /** It is this very computer. */
    loopback: boolean;
  };
  asked: Array<AppScope>;
} | {
  ok: false;
  problem: AuthorizationProblem;
  message: string;
  /** Where they go back to, once that can be trusted. */
  back: string | null;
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

/** What the page is told that changes its board. On a board that the hub keeps it is done at once; of a workspace the page hears later how it went. */
export type BoardChanged = {
  /** By this the page hears how it went. */
  trigger: string;
  outcome?: BoardOutcome;
  applied?: 'hub';
  /** The new state of the board; null when nothing is different. */
  revision?: string | null;
  /** The tile that came onto the board. */
  widget?: TileName;
};

/** A `board.json`, in which everything is right. As JSON it is what the page gets of it. */
export type BoardLayout = {
  /** The one version there is of a file's format. */
  version: 1;
  title: string;
  pinned: Array<PinnedEntry>;
  /** The order of the owner's public page, when it has one of its own. */
  page?: {
    /** Tiles of the account, which are never collapsed here and have no place on a phone. */
    pinned: Array<PinnedTile>;
  };
  /** The tiles that Today has at its top. */
  now: Array<NowOnBoard>;
};

/** How a change went that the hub made itself, as its pages are told it of a workspace too. */
export type BoardOutcome = {
  id: string;
  type: 'board-edit' | 'library-take' | 'restore';
  ok: boolean;
  message: string;
  messageSaid?: Said;
  /** What of a board was edited. */
  edit?: 'layout' | 'page' | 'theme' | 'look' | 'remove';
  /** The person's own look that it was. */
  look?: TileName;
  /** What was taken. */
  entry?: string;
  /** The state that it went back to. */
  sha?: string;
  widget?: TileName;
};

/** A board as its page gets it. */
export type BoardResponse = {
  appName: string;
  mode: HubMode;
  /** The handle of the account. */
  user: string;
  widgetOrigin: string;
  board: BoardLayout;
  theme: ThemeFile;
  /** What the board had before the server gave every board the standard look. */
  lookBefore?: ThemeFile;
  /** The person's own. */
  looks?: Array<OwnLook>;
  /** By their names on the board. Of one that cannot be shown, `problems` says why. */
  widgets: Record<string, WidgetInfo>;
  problems: Array<Problem>;
  view?: BoardView;
  hasUnpublishedChanges?: boolean;
  workspace?: WorkspaceStatus;
  /** The sites that the board shows in a frame. The page's document has to allow each of them. */
  frameHosts?: Array<string>;
  /** Whether people may have pages here. */
  pages?: boolean;
  /** The person can propose tiles to the gallery. */
  galleryProposals?: true;
  /** The day's order of the board, for its person alone. */
  arranged?: ArrangedShown;
  /** The assistant's note above the lines, until its end. */
  nowNote: NowNote | null;
  /** What the tiles on the board say to this person, with what they did with it. */
  nowLines: Array<NowLine>;
  /** While they have a phone that lines go to. */
  phone?: PhoneState;
  /** Others' tiles that the person had and that cannot be shown now, by their addresses. */
  ended?: Record<string, EndedShare>;
};

/** Which state of a board. */
export type BoardView = 'draft' | 'published';

export type BuilderForNew = {
  builder: boolean;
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

export type ChangedPassword = {
  /** The one that they have, where they have one. */
  password?: string;
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  new: string;
  /** The device that they are at, by the id it has among those of the account, if it shows notifications. */
  device?: string;
};

/** Things of one list that had the same done to them: how many, and the names of the first that have one. */
export type ChangedThings = {
  count: number;
  names: Array<string>;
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

/** A conversation, as a page opens it. */
export type Chat = {
  conversation: Conversation;
  /** The last ones, the oldest first. */
  messages: Array<ChatMessage>;
  run: CurrentRun | null;
  /** In the conversation. */
  queued: number;
  /** In the queue that it shares: the board's assistant and all tile chats have one. */
  queuedInMode: number;
};

/** Which conversation is to begin anew. */
export type ChatAnew = {
  conversation?: Conversation;
};

/** A file that goes with a message. What it holds is with the hub until the workspace has it. */
export type ChatAttachment = {
  id: string;
  name: string;
  size: number;
  /** As the browser named it. */
  type: string;
  /** A small picture of it, which the page made. */
  preview?: string;
};

/** The notice from which on a new conversation goes. */
export type ChatBegunAnew = {
  message: ChatMessage;
};

/** A message, with what is looked up whenever it is shown. */
export type ChatMessage = {
  id: string;
  conversation: Conversation;
  role: ChatRole;
  notice?: ChatNotice;
  text: string;
  /** The code of `text`, where it is the hub's. */
  textSaid?: Said;
  at: Time;
  /** The run it started, or that it is about. */
  run: string | null;
  routine?: RoutineRef;
  /** What a person's message came by, when it was not typed on the board. */
  channel?: ChannelName;
  /** The name of the app that a person's message came through. */
  app?: string;
  /** How a person said it who did not type it. */
  voice?: SpokenMessage;
  /** The files that a person sent with it. */
  attachments?: Array<ChatAttachment>;
  /** The model that answered, where the agent says it. */
  model?: string;
  /** What the person could write now, on the hub's own greeting. */
  suggestions?: Array<string>;
  /** Their codes. */
  suggestionsSaid?: Array<Said>;
  /** What the assistant proposes for the builder. */
  suggestion?: {
    request: string;
  };
  /** The ideas of the gallery that the builder offers instead of building. */
  offers?: Array<OfferCard>;
  /** The tiles whose copy for others the builder made or changed. */
  prepared?: Array<TileName>;
  /** The tiles that the builder changed while they were in the gallery, without those of `prepared`. */
  changedOffered?: Array<TileName>;
  /** The tiles that it made one of with their newer version, for the person to see. */
  merged?: Array<TileName>;
  /** The tiles whose instructions for the assistant the builder changed. */
  playbooks?: Array<TileName>;
  /** The looks of the person's own that it made or changed, for them to try. */
  looks?: Array<TileName>;
  /** The tiles whose contents it changed. */
  contents?: Array<RunContents>;
  /** The new contents that it proposed, one for each tile. */
  proposed?: Array<RunProposed>;
  /** The run proposes a change of settings (`settings::proposal`), which is found by the run. */
  settings?: true;
  /** The names of the keys that the person is asked to type. */
  keys?: Array<SecretName>;
  /** The pages of the settings that it hands over. */
  pages?: Array<SettingsPage>;
  /** What the person would likely say next, each a message as it stands. */
  next?: Array<string>;
  /** The builder's conversation has grown long, so that a new one would be faster. */
  long?: true;
  /** The files that its text names, which an agent gave. */
  files?: Array<GivenFileShown>;
};

/** What a notice of the hub's in a conversation is about. */
export type ChatNotice = 'failed' | 'welcome' | 'workspace' | 'conversation' | 'command' | 'cancelled' | 'unavailable' | 'auth' | 'signed-in' | 'agent' | 'internet' | 'model' | 'attachment' | 'reverted' | 'routine' | 'channel' | 'told';

export type ChatRole = 'user' | 'agent' | 'notice';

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

/** Which conversation to read; the one with the board's assistant when it says none. */
export type ChatWanted = {
  conversation?: Conversation;
};

/** The id of what began. */
export type CheckBegun = {
  check: string;
};

/** What the last check of an agent found. */
export type CheckDetails = {
  agent: AgentName;
  version: string | null;
  checkedAt: Time;
  /** Something for each of the ways by which an agent could get at its login. */
  points: {
    commands: SeparationState;
    tools: SeparationState;
    network: SeparationState;
  };
  steps: Array<CheckStep>;
  internet: InternetLevel;
  separationRev: number;
  /** It ended before every step was done. */
  incomplete: boolean;
  /** None of an old one. */
  progress: {
    /** How many of a point's steps were done. */
    commands: {
      done: number;
      notDone: number;
    };
    /** How many of a point's steps were done. */
    tools: {
      done: number;
      notDone: number;
    };
    /** How many of a point's steps were done. */
    network: {
      done: number;
      notDone: number;
    };
  } | null;
  /** The points that this check did not finish and an earlier one did, with when that was. */
  kept: Record<string, Time>;
};

/** What is wrong with the draft, for whoever is building it. */
export type CheckResponse = {
  ok: boolean;
  problems: Array<Problem>;
  runtimeErrors: Array<RuntimeError>;
  /** How many pages show the board. Without any, nobody can say what goes wrong in it. */
  viewers: number;
};

/** What an agent was to try, and what came of it, as the runner judged it. */
export type CheckStep = {
  /** The run and what it tried: `assistant.web-tool`. */
  id: string;
  /** The same as `outcome` says. */
  ok: boolean;
  outcome: 'ok' | 'failed' | 'not_done';
  expected: string;
  got: string;
  expectedSaid?: Said;
  gotSaid?: Said;
  /** Which time it was asked for when it came to its end. */
  round?: number;
  /** It is about an address that only the hub sees, and that this hub could not give: so it says nothing. */
  unseen?: true;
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

export type CloseProposed = {
  answer: 'no' | 'again';
};

/** What somebody claims, as the page gets it. */
export type CodeCurrent = {
  purpose: CodePurpose;
  address: string;
  state: CodeState;
  expiresAt: Time;
  /** Null when it is not sent again. */
  resendAt: Time | null;
  sendsLeft: number;
  /** Whose account it is, which only the right code tells. */
  handle: string | null;
};

/** What a code is for. */
export type CodePurpose = 'signup' | 'reset' | 'address';

/** It is on its way once more. */
export type CodeResent = {
  resendAt: Time | null;
  sendsLeft: number;
};

/** A code is on its way, as far as anybody is told. */
export type CodeStarted = {
  purpose: CodePurpose;
  address: string;
  expiresAt: Time;
  /** Null when it is not sent again. */
  resendAt: Time | null;
  sendsLeft: number;
};

/** How far a claim is. */
export type CodeState = 'sent' | 'verified';

/** What is sent with a code: `{"code":"1234 5678"}`. */
export type CodeTyped = {
  code: string;
};

/** It was the right one. */
export type CodeVerified = {
  purpose: CodePurpose;
  address: string;
  /** Of the account, or the only one that the invitation is for. */
  handle: string | null;
};

export type CodeWanted = {
  /** What somebody wants a code for who is not signed in. */
  purpose: 'signup' | 'reset';
  address: string;
  language?: Language;
  /** The code of an invitation, for an account. */
  invite?: string;
};

/** A commit named in full: the 40 hex digits of a SHA-1, or the 64 of a SHA-256. */
export type Commit = string;

export type CommitSubject = {
  commit: Commit;
  /** A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`. */
  subject: string;
};

/** What a computer does. */
export type ComputerDoes =
/** It fetches the model, and has so much of it. */
| {
  is: 'fetching';
  model: ServedName;
  percent: number;
}
/** It has the model on its disk, which the program for it loads now. */
| {
  is: 'starting';
  model: ServedName;
}
/** It answers. `context` is how many tokens a conversation and its next answer have together. `beside` is how many short questions it answers at the same time as a long one: none in what an older program says. */
| {
  is: 'serving';
  model: ServedName;
  context: number;
  beside?: number;
}
| {
  is: 'failing';
  model: ServedName;
  why: Trouble;
};

/** Where the page asks for it. What was confirmed for one place does not count for another. */
export type ConfirmPlace = 'workspace' | 'connectors' | 'address' | 'password' | 'passkeys' | 'sign-ins' | 'page-accounts' | 'accounts' | 'account' | 'apps';

export type ConfirmReturn = {
  /** Where the page asked for it. */
  return: ConfirmPlace;
};

/** The e-mail address of a person, which is kept only once they have shown that it is theirs. */
export type ConfirmedAddress = {
  display: string;
  confirmedAt: string;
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
  step:
  | {
    step: 'link';
    url: string;
    /** What a program says, as one line of at most so many characters. */
    note: string | null;
  }
  /** The person pastes something, which the page encrypts for this key. Each key is for one. */
  | {
    step: 'need-code';
    publicKey: PublicKey;
    /** What a program says, as one line of at most so many characters. */
    label: string | null;
  }
  | {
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
} & (
| {
  step: 'link';
  url: string;
  /** What a program says, as one line of at most so many characters. */
  note: string | null;
}
/** The person pastes something, which the page encrypts for this key. Each key is for one. */
| {
  step: 'need-code';
  publicKey: PublicKey;
  /** What a program says, as one line of at most so many characters. */
  label: string | null;
}
| {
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

/** The name of a connector of an account. */
export type ConnectorName = string;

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

export type ContentsWriter = {
  kind: ContentsWriterKind;
  /** The owner, or what acts for them. */
  own: boolean;
  by: TileWriter | null;
};

/** What kind of writer changed a tile's contents. */
export type ContentsWriterKind = 'person' | 'assistant' | 'routine' | 'builder' | 'app' | 'script' | 'push' | 'unknown';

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

export type Credentials = {
  /** A handle, a person's address on this server or, with an `@`, an e-mail address. */
  login: string;
  password: string;
};

/** A run that goes, with what it said and did so far. */
export type CurrentRun = {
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
  text: string;
  /** The last lines of what it does, the oldest first. */
  activity: Array<string>;
  /** Their codes, null where a line has none. */
  activitySaid: Array<Said | null>;
  /** While it waits for the server's AI: how many other people come before, or none where something else of its account does. */
  before?: number;
};

export type DataChanges = {
  lists: Array<ListChanges>;
  /** Something changed that `lists` does not say. */
  other: boolean;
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
} & (
| {
  type: 'text';
  max_length: number;
}
| {
  type: 'number';
  min?: number;
  max?: number;
}
/** With `health` it lets the package have data of the person's health, so only the person turns it on. */
| {
  type: 'switch';
  consent?: 'health';
}
| {
  type: 'choice';
  choices: Array<SettingChoice>;
}
/** Any number of the choices, joined by commas. */
| {
  type: 'choices';
  choices: Array<SettingChoice>;
}
/** Always the account's time zone, and never set for a project. */
| {
  type: 'time_zone';
}
/** Always the account's language, and never set for a project. */
| {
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

/** Contents without the contents themselves, with the change that replaced them. */
export type EarlierContents = {
  id: number;
  storedAt: Time;
  writer: ContentsWriter;
  dataVersion: number | null;
  /** The tile may not show them correctly, so that putting them back needs a second yes. */
  otherVersion: boolean;
  /** The change that replaced them. */
  change: {
    /** When it began, and when it ended: what somebody writes in a row is one change. */
    at: Time;
    until: Time;
    writer: ContentsWriter;
    /** It put earlier contents back: when those had been stored. */
    putBack: Time | null;
    /** Null when it cannot be told. */
    changes: DataChanges | null;
  };
};

/** What a tile held before its last changes. */
export type EarlierContentsResponse = {
  widget: string;
  /** The version of what is there now, from which something earlier is put back. */
  updatedAt: Time | null;
  /** The form that the tile reads now. */
  dataVersion: number | null;
  /** Null when it is not known who wrote what is there. */
  present: {
    writer: ContentsWriter;
    /** Which of the earlier contents it replaced, if they are kept. */
    replaced: number | null;
  } | null;
  /** The newest first. */
  earlier: Array<EarlierContents>;
};

export type EarlierForgotten = {
  /** How many there were. */
  deleted: number;
};

export type EmbedHosts = {
  hosts: Array<string>;
};

/** How a tile shows another site. */
export type EmbedInfo = {
  url: string;
  host: string;
  /** Whether the account lets its page show that host. */
  allowed: boolean;
};

/** How a tile of somebody else's shows another site. */
export type EmbedShown = {
  url: string;
  /** As it is allowed: with its port, when that is not 443. */
  host: string;
  /** The tile is there only when its owner allowed that site. */
  allowed: true;
};

/** One that somebody took once and that cannot be shown now. */
export type EndedShare = {
  owner: AccountUser;
  title: SharedTitle;
  /** It is still shared: its page has yet to come, or its server has not been heard for days. */
  waits?: true;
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

export type FarShareWanted = {
  widget: TileName;
  /** By their whole address. */
  person: string;
};

/** The person's secret that a repository is read with, and the one host it goes to. */
export type FetchSecret = {
  name: SecretName;
  host: Host;
};

export type FinishedLine = {
  /** What takes it back for some minutes; null when somebody else had just done it. */
  undo: string | null;
};

/** The first visit as the page shows it. */
export type FirstVisit = {
  state: FirstVisitState;
  /** The one that its person chose, or the server's own where they have not chosen and may use it. */
  agent: AgentName | null;
  /** They went on without one. */
  skipped: boolean;
  /** Its person has said nothing in the chat yet. */
  first: boolean;
  /** The server's own models that they may use. With any, its AI is one to choose. */
  serverAi: Array<ServerAi>;
  workspace: WorkspaceSetup;
};

/** What somebody chose. */
export type FirstVisitChoice = {
  agent: AgentName;
} | {
  skip: true;
};

export type FirstVisitChosen = {
  onboarding: FirstVisit;
};

/** Where an account is with its first visit. */
export type FirstVisitState = 'done' | 'agent';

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
export type FitResult =
/** What a check found, as it is kept and as the page has it. */
| {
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
}
/** It cannot be told whether all fits. */
| {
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
  look: OwnLook2;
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

/** A file with its address, which only a session gets. */
export type GivenFileShown = {
  id: string;
  name: string;
  size: number;
  /** Whether it is shown, and not only something to be saved. */
  picture: boolean;
  /** Its type, such as `image/png`. */
  type: string;
  /** Its time is over: the page says that there was one. */
  expired?: true;
  url: string | null;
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

export type GivesAnswer = {
  /** The number of the answer, from 0. */
  answer: number;
};

export type GivesTile = {
  /** Of the version that the owner has looked at. */
  revision: string;
};

export type GradientPreset = 'travertine' | 'terracotta' | 'moss' | 'mist' | 'ember' | 'meadow' | 'dusk' | 'aurora';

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

export type HandleCheck = {
  handle: string;
  available: boolean;
  /** Why it is not, for the page, which has its own words for some, and for a person. */
  problem: HandleProblem | null;
  message: string | null;
};

export type HandleProblem = 'taken' | 'invalid' | 'reserved';

export type HandleTyped = {
  handle: string;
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

export type HistoryCommit = {
  /** The name of a commit. */
  sha: string;
  /** A text of which no more than its beginning is kept. */
  message: string;
  /** A date and time as git gives it, with its time zone. */
  at: string;
  /** A text of which no more than its beginning is kept. */
  author: string;
  /** The tiles whose folder it changed, as far as the workspace could say. */
  widgets?: Array<TileName>;
};

/** The states of a board, the newest first. */
export type HistoryResponse = {
  /** The name of a commit. */
  head: string | null;
  commits: Array<HistoryCommit>;
  /** The tiles that are gone and can be brought back. */
  removedWidgets: Record<string, RemovedWidget>;
  workspace: WorkspaceStatus;
};

/** Where a tile's script may go in the home network: one address, or a network such as `192.168.1.0/24`, that lies wholly in the ranges of home networks. Never a name, as whoever answers for it could lead the script anywhere. */
export type HomeAddress = string;

/** A host that a project may reach, in small letters, or `*.` and a name, for that name and every one below it. Its last part starts with a letter, so an address of a machine is none. */
export type Host = string;

/** Whether the hub is of one board, which is a folder beside it, or has accounts. */
export type HubMode = 'local' | 'server';

export type Identities = {
  identities: Array<IdentityInfo>;
};

/** One of a person's, as the page gets it. */
export type IdentityInfo = {
  id: string;
  /** The provider's id. */
  provider: string;
  /** What people know it as. */
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Whether it signs in now. The server may not offer its provider any more. */
  available: boolean;
};

/** A provider that the page has a button for. */
export type IdentityProvider = {
  id: string;
  name: string;
};

/** Somebody who comes from a provider and has no account yet. */
export type IdentityWaiting = {
  provider: IdentityProvider;
  /** Only one that the provider proves. */
  address: string | null;
  /** They prove an e-mail address with a code first. */
  code: boolean;
};

/** The reader that a tile has. */
export type Intake = {
  command: string;
  /** The ends of the names of the files that it reads. */
  files: Array<string>;
};

/** Why a file was not read, which the page says in the person's words. */
export type IntakeFailure = 'fence' | 'file' | 'time' | 'size' | 'script' | 'busy' | 'changed' | 'away';

/** How it goes with a file that a tile reads. */
export type IntakeReading = {
  id: string;
  tile: TileName;
  /** What the file is called. */
  name: string;
} & (
| {
  state: 'reading';
}
/** What it read waits for the person. */
| {
  state: 'proposed';
  proposal: number;
}
/** The tile has all of it already. */
| {
  state: 'same';
  unsure?: Unsure;
}
/** The script knows no such file, and says so in a sentence: a stranger's text. */
| {
  state: 'refused';
  said: string;
}
| {
  state: 'failed';
  why: IntakeFailure;
});

/** Which file a tile is to read: one of the two. */
export type IntakeWanted = {
  /** The id of one that was attached for that. */
  upload?: string;
  /** It read the file of this before, and is to read it again. */
  proposal?: number;
};

export type InternetChoice = {
  assistant?: InternetLevel;
  routine?: InternetLevel;
  /** The whole list. */
  sites?: Array<string>;
};

/** The levels, from the strictest: a run at one could do less with what it can read than at any after it. */
export type InternetLevel = 'search' | 'off' | 'sites' | 'open';

/** How much of the internet the agents' own tools for the web have. The builder always has all of it. */
export type InternetSettings = {
  assistant: InternetLevel;
  routine: InternetLevel;
  /** The sites for the level that has only some. */
  sites: Array<Site>;
};

/** An invitation as its administrators see it. */
export type Invitation = {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
  endedAt: string | null;
  /** The handle of the administrator, while they have an account. */
  madeBy: string | null;
  /** The only handle that it can be used for. */
  handle: string | null;
  /** The account that it made, while there is one. */
  account: AccountUser | null;
};

/** What an invitation's page is told of it. */
export type InvitationLink = {
  valid: boolean;
  /** The only handle that it is for. */
  handle: string | null;
  /** Whoever uses it proves an e-mail address with a code first. */
  address: boolean;
};

export type InvitationNote = {
  note?: string;
};

export type InvitationState = 'open' | 'used' | 'withdrawn' | 'expired';

/** A change, checked. It is written as the tile's author writes it, but for a number's `id`, which is a text. */
export type ItemChange = {
  list: string;
  id: string;
  set?: Record<string, PlainValue>;
  add?: Record<string, Record<string, PlainValue>>;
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
  /** Open, it needs the width of a board. */
  wide?: boolean;
  /** The hash of these files. Whoever takes the tile names it. */
  hash: Sha256;
  /** What it would have the reader's assistant do, for them to agree to. */
  instructions?: {
    text: string;
    sha256: Sha256;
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
  /** How well it fits, or null for one that only has the words. */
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

/** The name of a new list, or a new name of one. */
export type ListCalled = {
  /** What a list is called. */
  name: string;
};

export type ListChanges = {
  /** The list's key in the contents; empty when the contents are the list. */
  list: string;
  added?: ChangedThings;
  removed?: ChangedThings;
  ticked?: ChangedThings;
  unticked?: ChangedThings;
  changed?: ChangedThings;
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

/** A file by which a repository says exactly what is installed for it. */
export type LockFile = 'requirements.lock' | 'requirements.txt' | 'uv.lock' | 'package-lock.json' | 'yarn.lock' | 'pnpm-lock.yaml';

/** The id of what began. */
export type LoginBegun = {
  login: string;
};

/** One that goes on, so that a page that opens in the middle of it can show it, or cancel it. */
export type LoginGoing = {
  id: string;
  agent: AgentName;
  startedAt: Time;
  /** The last one; null before the first. */
  step:
  /** The page of the vendor that the person opens, and the code that they type there if there is one. */
  | {
    step: 'link';
    /** An address on the `https` web. Whether it is the vendor's is looked at apart. */
    url: string;
    userCode: string | null;
  }
  /** The person pastes something, which the page encrypts for this key. Each key is for one. */
  | {
    step: 'need-code';
    publicKey: PublicKey;
  }
  | {
    step: 'done';
    ok: boolean;
    /** What a program says, as one line of at most so many characters. */
    message: string;
    messageSaid?: Said;
  } | null;
  /** The last link, also after other steps; null before it. */
  link: {
    step: 'link';
    /** An address on the `https` web. Whether it is the vendor's is looked at apart. */
    url: string;
    userCode: string | null;
  } | null;
};

/** What a page is told of one: each step, and how it ended. */
export type LoginTold = {
  login: string;
  agent: AgentName;
} & (
/** The page of the vendor that the person opens, and the code that they type there if there is one. */
| {
  step: 'link';
  /** An address on the `https` web. Whether it is the vendor's is looked at apart. */
  url: string;
  userCode: string | null;
}
/** The person pastes something, which the page encrypts for this key. Each key is for one. */
| {
  step: 'need-code';
  publicKey: PublicKey;
}
| {
  step: 'done';
  ok: boolean;
  /** What a program says, as one line of at most so many characters. */
  message: string;
  messageSaid?: Said;
});

/** Another look, by what it is called, and whoever is credited for it. */
export type LookAfter = {
  title: string;
  credit?: string;
};

export type LookCss = {
  /** For the board's page. */
  page?: string;
  /** For the inside of the person's own tiles. */
  tiles?: string;
};

export type LookFill =
| LookPaint
| {
  /** Two or three. */
  gradient: Array<LookPaint>;
  /** Degrees; 180 is from the top down. */
  angle?: number;
}
/** A small picture that is repeated, drawn dot by dot. */
| {
  /** Rows of digits: which of the colours a dot has. The first colour is also behind them all. */
  pixels: Array<string>;
  colours: Array<LookPaint>;
  /** Pixels of one dot. */
  size?: number;
};

/** A part that holds others, each with a colour of its own. */
export type LookFrame = {
  /** From outside to inside. */
  edge?: Array<LookRing>;
  corners?: number | Array<number>;
  shadow?: Array<LookShadow>;
  /** Per cent: how solid a tile is over the page's own fill. */
  opacity?: number;
};

/** A look on the reader's board that was taken from the gallery. */
export type LookOnBoard = {
  name: TileName;
  version: number;
  /** Whether the reader changed it since. */
  changed: boolean;
};

/** A colour that the look has anyway, a shade of one, or any other. Once for light and once for dark, if it is not the same. */
export type LookPaint =
| string
/** Something there is once for light and once for dark. */
| {
  /** `#c0c0c0`, `accent`, or `bg-12`: twelve hundredths of the way to black; with a plus it is to white. */
  light: string;
  /** `#c0c0c0`, `accent`, or `bg-12`: twelve hundredths of the way to black; with a plus it is to white. */
  dark: string;
};

export type LookParts = {
  page?: {
    fill?: LookFill;
  };
  tile?: LookFrame;
  /** The bar over a tile. */
  title?: LookTitle;
  /** The small buttons in that bar. */
  titleButtons?: LookShape;
  button?: LookShape;
  /** The one button of a place that stands out. Left out, it is as the others are. */
  main?: LookShape;
  field?: LookShape;
  /** What is ticked. Left out, it is as a field is. */
  tick?: LookShape;
  meter?: LookShape;
  /** A window over the board, a menu, the chat. Left out, it is as a tile is. */
  window?: LookFrame;
  /** The bar over the board. */
  top?: LookShape;
  /** A tile that fills the screen. */
  full?: {
    /** A whole number. */
    corners?: number;
    /** Pixels of the page that show around it. */
    margin?: number;
    /** It keeps the edge that a window has. */
    edge?: boolean;
  };
  /** Pixels between two tiles. */
  gap?: number;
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

/** A line in one colour; or a bevel, which is lit from the upper left. */
export type LookRing = {
  /** A whole number. */
  width: number;
  colour?: LookPaint;
  lit?: LookPaint;
  shade?: LookPaint;
};

export type LookShadow = {
  /** A whole number. */
  x?: number;
  /** A whole number. */
  y?: number;
  /** A whole number. */
  blur?: number;
  /** A whole number. */
  spread?: number;
  colour: LookPaint;
  /** Per cent. */
  strength?: number;
};

/** A part with one text on it. */
export type LookShape = {
  fill?: LookFill;
  text?: LookPaint;
  /** From outside to inside. */
  edge?: Array<LookRing>;
  corners?: number | Array<number>;
  shadow?: Array<LookShadow>;
};

/** Where a look was taken from. */
export type LookTaken = {
  /** Its id in the gallery. */
  entry: string;
  version: number;
  /** Whether it has other values by now than it was taken with, or CSS, which no look is taken with. */
  changed: boolean;
};

export type LookTitle = {
  fill?: LookFill;
  text?: LookPaint;
  /** Between the bar and the tile's page. */
  line?: {
    /** A whole number. */
    width: number;
    colour: LookPaint;
  };
  align?: 'left' | 'center';
  /** A whole number. */
  weight?: number;
  caps?: boolean;
  /** Pixels. Under a finger it is never lower than a finger needs. */
  height?: number;
  /** On which side the tile's menu is. */
  menu?: 'left' | 'right';
  /** What is drawn on the buttons. */
  signs?: 'lines' | 'triangles';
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
  /** The page's half of the exchange, which it made for this one thing. */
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

/** What ended with a manager, and what they may have seen that goes on working: whoever remains can make it anew. */
export type ManagerRemoved = {
  /** The programs that publish to the account with a token that this manager made, by name. */
  sources: Array<string>;
  /** The tiles that have an address to which others push. */
  pushAddresses: Array<string>;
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

/** The account that a session acts for, and what the page needs to know of it and of its person. */
export type Me = {
  /** The page account, while the session acts for one. */
  user: AccountUser;
  /** An IANA name; null until it is set. */
  timezone: string | null;
  /** Null until its person chose one. */
  language: Language | null;
  kind?: AccountKind;
  actor?: AccountUser;
  /** They run this server. */
  admin?: boolean;
  onboarding?: FirstVisitState;
  /** Their e-mail address, once they have shown that it is theirs. */
  address?: string | null;
  /** This server's name, as it is in addresses. */
  server?: string;
  /** Tiles can be shared with people on other servers. */
  otherServers?: true;
  /** They came through an identity provider, and confirm with it where others give their password again. */
  noPassword?: true;
  /** An administrator lets no agent build for them. */
  noBuilder?: true;
  /** They may use a model of the server's own, and so have the plain chat with it at `/chat`. */
  plainChat?: true;
  workspaceMode?: WorkspaceMode;
  terms?: TermsToAccept;
};

/** A way in which somebody else shares with a person by name. */
export type MemberOf = {
  /** The list they are on; `None` for what is shared with them alone. */
  id: string | null;
  owner: AccountUser;
  /** What they see through it, so that they know what leaving it ends. */
  tiles: Array<TitledTile>;
};

/** What came of a message: a run that answers it, or a notice with which the hub did. */
export type MessageTaken = {
  message: ChatMessage;
  run: ChatRun;
} | {
  message: ChatMessage;
  notice: ChatMessage;
  run: null;
};

/** What a person writes in a conversation. */
export type MessageWritten = {
  text: string;
  /** The ids of files that were uploaded for it. */
  attachments?: Array<string>;
  /** What the page made of those that are pictures, by their ids. */
  previews?: Record<string, string>;
  conversation?: Conversation;
  /** What a page names a message, so that it can send it again when it did not hear what came of it. */
  key?: string;
  /** It was spoken, and not typed. */
  voice?: SpokenMessage;
};

export type ModelChoices = {
  /** The levels at which it can think, the lowest first; none where its CLI has none. */
  efforts: Array<string>;
  /** Its person may type another name. */
  models: Array<string>;
};

/** What a computer is connected with. */
export type ModelComputerCode = {
  code: string;
  /** Until when it can be used. */
  until: string;
};

/** The same, with what there is to choose from. */
export type Models = {
  choices: {
    antigravity: ModelChoices;
    claude: ModelChoices;
    codex: ModelChoices;
    copilot: ModelChoices;
    grok: ModelChoices;
    opencode: ModelChoices;
    server: ModelChoices;
  };
  defaults: {
    antigravity: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    claude: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    codex: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    copilot: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    grok: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    opencode: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    server: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
  };
  internet: InternetSettings;
  /** The levels of who chose none. */
  internetDefaults: {
    assistant: InternetLevel;
    routine: InternetLevel;
  };
  settings: {
    antigravity: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    claude: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    codex: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    copilot: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    grok: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    opencode: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    server: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
  };
};

/** What a page sends to choose anew, as `Choice::read` reads it: some kinds of an agent's runs, how much of the internet runs have, or both. All that it does not name stays. */
export type ModelsChoice = {
  agent?: AgentName;
  /** Null goes back to the default. */
  builder?: RunSettingChoice | null;
  assistant?: RunSettingChoice | null;
  routine?: RunSettingChoice | null;
  internet?: InternetChoice;
};

/** What was chosen, for every agent there may be. */
export type ModelsChosen = {
  /** How much of the internet the runs of the assistant and of routines have. */
  internet: InternetSettings;
  settings: {
    antigravity: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    claude: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    codex: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    copilot: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    grok: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    opencode: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
    server: {
      assistant: RunSetting;
      builder: RunSetting;
      routine: RunSetting;
    };
  };
};

/** A colour that is shown in another shade, because nobody could read this one. */
export type MovedColour = {
  /** `accent.light` */
  field: string;
  /** A colour, written `#4f7cff`. */
  from: string;
  /** A colour, written `#4f7cff`. */
  to: string;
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

/** What somebody chooses: what they are called, their time zone and their language, or one of them. */
export type MyChoice = {
  name?: string;
  timezone?: string;
  language?: Language;
  /** The language is a page's guess from the browser, which never takes the place of what somebody chose. */
  ifNone?: boolean;
};

export type NamedList = {
  id: string;
  name: string;
};

/** Who somebody says they are. */
export type NewAccount = {
  handle: string;
  name: string;
  /** None is sent by whoever comes from a provider and signs in with that alone. */
  password?: string;
  /** An IANA name. */
  timezone?: string;
  language?: Language;
  /** The hash of the terms of use that they accept, on a server that has some. */
  terms?: string;
};

/** What administrators see of the accounts that are still to come. */
export type NewAccounts = {
  /** Null on a server without boards, where nobody needs one. */
  places: Places | null;
  registration: Registration;
  /** The open ones, and those that ended lately. */
  invitations: Array<Invitation>;
  /** Whoever joins may use the builder. */
  builder: boolean;
};

export type NewAddress = {
  address: string;
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
  /** Of the mail; otherwise the one that they chose. */
  language?: Language;
};

/** The one answer that has the link in it. */
export type NewInvitation = {
  invitation: Invitation;
  link: string;
};

/** What the page sends to arrange the board, or its person's public page. */
export type NewLayout = {
  pinned: Array<PinnedEntry>;
} | {
  /** Null has it follow the board again. */
  page: {
    /** Tiles of the account, which are never collapsed here and have no place on a phone. */
    pinned: Array<PinnedTile>;
  } | null;
};

export type NewLink = {
  url: string;
};

export type NewPageAccount = {
  handle: string;
  name: string;
};

export type NewPasskey = {
  name: string;
  /** What the browser gave, in the words of Web Authentication. */
  response: unknown;
};

export type NewPassword = {
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password: string;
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
export type NoteChange =
/** Another text for a fact. */
| {
  do: 'change';
  path: NotePath;
  fact: NoteFactRef;
  text: string;
}
/** A fact deleted. */
| {
  do: 'drop';
  path: NotePath;
  fact: NoteFactRef;
}
/** Another text for a file. Without a hash one that is not there, to put back what was deleted. */
| {
  do: 'text';
  path: NotePath;
  sha: Sha256 | null;
  text: string;
}
/** A file deleted. Without a hash one that cannot be shown, whatever its name is. */
| {
  do: 'delete';
  path: string;
  sha: Sha256 | null;
}
/** Everything in the set deleted. */
| {
  do: 'clear';
}
/** What somebody else wrote is right. */
| {
  do: 'confirm';
  path: NotePath;
  fact: NoteFactRef;
}
/** A suggestion is not followed, or is open again. */
| {
  do: 'keep';
  id: MarkId;
  kept: boolean;
}
/** Nobody is to offer that an assistant tidies up. */
| {
  do: 'no-offer';
}
/** A fact from a tile that says something else by now is right all the same, with what the tile holds now as its stamp, or none when the thing is no longer in the tile. */
| {
  do: 'still';
  path: NotePath;
  fact: NoteFactRef;
  stamp: Stamp | null;
}
/** A page is put into its form, so that all of it has lasting ids: what has none cannot be shown to anybody. */
| {
  do: 'ids';
  path: NotePath;
  sha: Sha256;
}
/** A page is linked with a page that somebody else shows the person, by a note of its own. */
| {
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

/** Where a fact comes from: `you`, `corrected`, `mail`, `calendar`, `web`, `table:runs`, `file:/files/a.pdf`, `service:notes`, somebody else's note (`@nora/f-3c8q1dzt`), or a tile:  - `tile:shifts`, one of the person's own, or `tile:@nora/shifts`, one that somebody else shares; - `tile:shifts#w51`, the thing with the id `w51` in it, which is an object with an `id` in a list; - `tile:shifts#w51~0f3a9c1e`, the same, and as its stamp what it held when the note was written. The stamp   says only whether the thing is the same as then: what it held is not kept anywhere.  The page reads these too (`page/src/rules/note-tiles.ts`), and makes the stamps. */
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

/** An entry behind the bell. What it is about, and so what else it has, depends on its kind. */
export type NoticeEntry = {
  /** The same thing in another version, or a problem that happens again, has another one. */
  key: string;
  group: NoticeGroup;
  at: Time | null;
  /** Only of what is new. */
  unread?: boolean;
  /** Whether the person can put it away before what it is about is done. */
  dismissable: boolean;
} & (
| {
  kind: 'workspace-failed';
}
| {
  kind: 'wake-failed';
  reason: WakeTrouble;
}
/** One on the person's own computer is switched off at times, which is normal. */
| {
  kind: 'workspace-offline';
  lastSeen: Time;
  mode: WorkspaceMode;
}
| {
  kind: 'admin-workspace-failed';
  handle: string;
  /** It was made and does not reach the hub. */
  isUnreached: boolean;
}
| {
  kind: 'admin-removal';
  handle: string;
  deletedAt: string;
}
/** A tile's script would run at a connector once the person says yes. */
| {
  kind: 'tile-run';
  tile: NoticeTile;
  connector: string;
  /** Why a script does not run at its connector yet. */
  state: 'waits' | 'changed';
}
| {
  kind: 'refresh-failed';
  tile: NoticeTile;
  /** `false` when only secrets are missing. */
  failed: boolean;
  missingSecrets: Array<SecretName>;
  /** The failing began shortly after a change of the tile, which its history can take back. */
  changed?: boolean;
}
/** The scripts of these tiles failed while there was no internet. */
| {
  kind: 'no-internet';
  tiles: Array<NoticeTile>;
}
| {
  kind: 'job-request';
  request: string;
  tile: NoticeTile;
  job: string;
}
| {
  kind: 'job-done';
  run: string;
  tile: NoticeTile;
  job: string;
}
| {
  kind: 'job-failed';
  run: string;
  tile: NoticeTile;
  job: string;
  message: string | null;
  messageSaid?: Said;
}
| {
  kind: 'project-request';
  request: string;
  name: ProjectName;
  /** How a person reads the project: its main package's name for packages, else its own. */
  title: string;
  change: ProjectRequestKind;
}
/** A run proposes a value for a setting of a project. */
| {
  kind: 'setting-proposal';
  proposal: string;
  project: ProjectName;
  /** The project's main package. */
  projectTitle: string;
  setting: SettingName;
  /** The package's words for it. */
  label: SettingWords | null;
  by: 'builder' | 'assistant';
}
| {
  kind: 'table-grant';
  table: TableName;
}
/** The workspace takes more room than it may. */
| {
  kind: 'storage-over';
}
| {
  kind: 'signin';
  agent: AgentName;
  /** A moment as the runner wrote it, in any time zone. */
  expiresAt: string;
  ended: boolean;
}
/** Contents that the assistant proposes for a tile, from a file or a mail. */
| {
  kind: 'proposed-data';
  tile: NoticeTile;
  proposed: ProposedContents;
}
/** A run proposes changes of the person's settings; they are answered under its answer in the chat. */
| {
  kind: 'settings-proposal';
  run: string;
  conversation: Conversation;
  /** Whose conversation it is. */
  by: 'assistant' | 'builder';
  settings: Array<AskedSetting>;
}
/** The hub switched off the instructions for the assistant that came with a taken tile. */
| {
  kind: 'playbook-stopped';
  tile: NoticeTile;
  why: PlaybookStopped;
}
/** One of the person's own has ended. */
| {
  kind: 'proposal';
  of: ProposalOf;
  proposal: string;
  title: string;
  version: number;
  /** How a proposal ended. */
  state: 'merged' | 'closed' | 'declined' | 'refused';
  /** What the administrator who did not send it wrote. */
  reason: string | null;
}
/** One of the person's own could not be sent: the gallery has this version of it already. */
| {
  kind: 'proposal-failed';
  of: ProposalOf;
  proposal: string;
  title: string;
  has: number;
  /** `null` when it is no longer on the board, and for a look. */
  tile: NoticeTile | null;
}
| {
  kind: 'admin-proposal';
  of: ProposalOf;
  proposal: string;
  title: string;
  handle: string;
}
/** The gallery refuses what the server's account there does. */
| {
  kind: 'admin-gallery-account';
  failure: ProposalFailure;
}
/** The gallery has something newer than the tile: this version, or other files of a starter. */
| {
  kind: 'update';
  tile: NoticeTile;
  to: number | null;
}
/** The hub put a tile of the product's on the person's board unasked, the notebook. */
| {
  kind: 'given';
  tile: NoticeTile;
}
/** The builder prepared a copy of the person's tile for others, which is not offered yet. */
| {
  kind: 'copy-ready';
  tile: NoticeTile;
}
| {
  kind: 'routine-proposed';
  routine: NoticeRoutine;
  tile: NoticeTile | null;
  /** The conversation of the run that proposed it, as far as that run is known still. */
  by: 'assistant' | 'builder' | null;
}
/** A run proposes that a routine that the person allowed does something else. */
| {
  kind: 'routine-change';
  routine: NoticeRoutine;
  tile: NoticeTile | null;
  /** As for one that is proposed. */
  by: 'assistant' | 'builder' | null;
}
| {
  kind: 'routine-wants';
  routine: NoticeRoutine;
  tile: NoticeTile | null;
  writes: Array<TileName>;
  onEvent: boolean;
  tell: Array<ChannelName>;
}
| {
  kind: 'routine-failed';
  routine: NoticeRoutine;
  tile: NoticeTile | null;
  skipped: RoutineSkip | null;
  message: string | null;
  messageSaid?: Said;
}
| {
  kind: 'routine-told';
  routine: NoticeRoutine;
  run: string;
  excerpt: string | null;
}
/** The hub can no longer check a rule. The tile is the one that it is about or another that it reads, whichever is the cause. */
| {
  kind: 'rule-unchecked';
  rule: {
    id: string;
    say: string;
  };
  tile: NoticeTile;
  why: FitWhyNot;
}
/** Somebody asks the person about a tile that they both have. */
| {
  kind: 'ask';
  ask: Ask;
  /** As the person's board names it. */
  tile: NoticeTile;
}
/** A routine prepared a question for the person to send. */
| {
  kind: 'ask-prepared';
  prepared: PreparedAsk;
  tile: NoticeTile;
}
/** A question of the person's has ended, other than by closing it. */
| {
  kind: 'ask-ended';
  ask: Ask;
  tile: NoticeTile;
}
/** Somebody wishes for something in a tile of the person's. */
| {
  kind: 'wish';
  wish: TileWish;
  tile: NoticeTile;
}
/** The builder made a new version of a tile that only the person has, until they give it to everybody or take it back. */
| {
  kind: 'built';
  tile: NoticeTile;
}
/** What the person wished for is in the tile. */
| {
  kind: 'wish-in';
  wish: TileWish;
  tile: NoticeTile;
}
/** Somebody wants to show the person pages of their notes: how many, and no word of them. No device is told of it. */
| {
  kind: 'shown-notes';
  owner: AccountUser;
  pages: number;
}
/** Somebody on another server offers the person a tile. No device is told of it: anybody anywhere may offer one. */
| {
  kind: 'tile-offer';
  offer: TakenIn;
}
| {
  kind: 'share';
  ref: string;
  owner: AccountUser;
  tile: NoticeTile;
}
/** One person shared several tiles in one go. */
| {
  kind: 'shares';
  owner: AccountUser;
  tiles: Array<{
    ref: string;
    widget: string;
    title: string;
  }>;
  /** Its owner's folder that holds them all, if one does. */
  folder: string | null;
}
| {
  kind: 'terms';
  state: TermsToAccept;
}
/** The person has none, with which they could set a new password themselves. */
| {
  kind: 'address';
}
/** So many have not accepted the terms. */
| {
  kind: 'admin-terms';
  count: number;
});

/** The parts of the list, in its order: what waits for the person's yes or sign-in, what is broken, what is new, and what is for those who run the server. */
export type NoticeGroup = 'waiting' | 'problems' | 'new' | 'admin';

export type NoticeKey = {
  key: string;
};

export type NoticeKeys = {
  keys: Array<string>;
};

export type NoticeRoutine = {
  id: string;
  title: string;
};

/** A tile, as an entry names it. */
export type NoticeTile = {
  widget: string;
  /** `null` when it is not on the account's board. */
  title: string | null;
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

/** A line of a tile as somebody sees it in Today. */
export type NowLine = {
  /** The tile, as their board names it. */
  widget: TileRef;
  text: string;
  /** Without it, the line is there from now on. */
  from?: Time;
  until: Time;
  /** The day on which its matter is due, in the calendar of whoever reads it. The page puts Today in order by it. */
  due?: string;
  /** The one change of what the tile holds that finishes its matter. */
  done?: ItemChange;
  /** They hid it, until the tile says something else. */
  dismissed?: true;
  /** The tile's script says it, and not its page. */
  script?: true;
  /** Whether they can finish it here, or its matter is done. Without it, there is nothing to press. */
  tick?: 'open' | 'made';
  /** They put it off until then. */
  later?: Time;
  /** Until when they can put it off: their next midnight, if something of it is left to be shown then. */
  tomorrow?: Time;
  /** The rule of what must fit that says it, and not the tile. */
  rule?: string;
  /** Since when that has something new to tell, which may lie ahead. */
  news?: Time;
  /** Whose tile it is, for one of somebody else's; only for who reads the lines without the board before them. */
  owner?: string;
};

export type NowNote = {
  text: string;
  until: Time;
  by: NowActor;
  at: Time;
};

/** An entry as the board's answer has it. */
export type NowOnBoard = {
  widget: TileRef;
  reason?: string;
  until: Time;
  by: NowActor;
};

/** An idea of the gallery with a sentence of the builder's on how well it fits. */
export type OfferCard = {
  entry: string;
  sentence: string;
};

/** What the page is told that wants a tile in a workspace. */
export type OnItsWay = {
  /** By this the page hears how it went. */
  trigger: string;
  /** How the project stands that it runs, if it runs one. */
  project?: 'there' | 'installing';
};

export type OneInvitation = {
  invitation: Invitation;
};

export type OnePasskey = {
  passkey: PasskeyInfo;
};

export type OperatorText = {
  /** In Markdown. */
  text: string;
};

/** The newest first, with what ended within the last year. */
export type OtherServers = {
  given: Array<GivenAway>;
  received: Array<TakenIn>;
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

/** A look of the person's own, for them to choose. */
export type OwnLook = {
  name: TileName;
  title: string;
  /** The title in a language, where it has another one there. */
  titles?: {
    de?: string;
    en?: string;
  };
  /** Which of Tilee's looks it is laid over. */
  base: ThemeStyle;
  wears: OwnLookValues;
  from?: LookTaken;
};

/** A look of a person's own that can be worn. */
export type OwnLook2 = {
  title: string;
  /** The title in a language, where it has another one there. */
  titles?: {
    de?: string;
    en?: string;
  };
  /** Which of Tilee's looks it is laid over. */
  base: ThemeStyle;
  wears: OwnLookValues;
  from?: LookTaken;
};

/** What a look of a person's own is drawn from. */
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
  /** How its parts are drawn. None of Tilee's own looks says it here: those have CSS. */
  parts?: LookParts;
  /** For its owner alone. */
  css?: LookCss;
};

export type OwnMark = {
  key: string;
  value: unknown;
  at: string;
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

/** A site of the account's own, which its tile shows. */
export type OwnSite = {
  name: TileName;
  /** Its address for everybody, while everybody sees it. */
  public: string | null;
  /** Who published it, for the tile's menu. */
  from?: PublishedFrom;
};

export type OwnedList = {
  id: string;
  name: string;
  members: Array<AccountUser>;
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

/** One of them, as those who manage it see it. */
export type PageAccount = {
  handle: string;
  name: string;
  /** The owner first. */
  managers: Array<AccountUser>;
  /** The handle of its longest-standing manager, who alone removes others and deletes it. */
  owner: string;
};

export type PageAccountName = {
  name: string;
};

/** One of them, as those who manage it see it. */
export type PageAccountWithoutManager = {
  handle: string;
  name: string;
  /** The owner first. */
  managers: Array<AccountUser>;
  /** The handle of its longest-standing manager, who alone removes others and deletes it. */
  owner: string;
  removed: ManagerRemoved;
};

export type PageAccounts = {
  accounts: Array<PageAccount>;
  /** How many a person may manage. */
  max: number;
};

/** Who is said to have made a page. */
export type PageAuthor =
| {
  kind: 'gallery';
  name: string;
}
| {
  kind: 'source';
  name: string;
}
/** The page says that it is somebody's, and the hub knows nothing of it. */
| {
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
export type PageViewer =
| {
  kind: 'anonymous';
}
| {
  kind: 'user';
  handle: string;
}
/** The owner, who sees what one of the others would. */
| {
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

/** A model that can be added. */
export type PaidModel = {
  /** As the provider knows it, such as `mistralai/mistral-large`. */
  model: ServedName;
  /** As people know it. */
  title: string;
  /** Who made it. */
  maker: string;
  /** What a million tokens cost that it reads, and that it writes, in dollars. */
  reads: number;
  writes: number;
};

/** A paid model that is to be one of the server's. */
export type PaidModelAdded = {
  model: string;
  /** What each account can spend on it a month. */
  dollars: number;
  /** The key of whoever pays, where the server has none yet or is to have another one. */
  key?: string;
};

export type PaidModelsKey = {
  key: string;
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

export type PasskeyAnswer = {
  response: unknown;
};

export type PasskeyAsked = {
  options: Record<string, unknown>;
  /** Whoever answers later is asked anew. */
  expiresAt: Time;
};

/** One of a person's, as the page gets it. */
export type PasskeyInfo = {
  id: string;
  /** The person's own words. */
  name: string;
  createdAt: Time;
  lastUsedAt: Time | null;
  /** The device says that it is on others of the person's too. */
  synced: boolean;
  /** The address of the server that it belongs to. */
  madeFor: string;
  /** Its name, as `PASSKEY_ALGORITHMS` has it. */
  algorithm: string;
  /** Whether it signs in now; if not, `problem` says why. */
  fits: boolean;
  problem: PasskeyProblem | null;
};

export type PasskeyName = {
  name: string;
};

/** Why a passkey signs nobody in. */
export type PasskeyProblem = 'address' | 'algorithm';

/** For a new passkey. */
export type PasskeyWanted = {
  options: Record<string, unknown>;
};

export type Passkeys = {
  passkeys: Array<PasskeyInfo>;
  /** So many at most. */
  max: number;
  /** What a new one is made for. */
  address: string;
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

/** What a person's page is told: the tiles whose lines they have on their phone. */
export type PhoneState = {
  on: Array<TileRef>;
  /** Those of which the day's limit held a line back. */
  held: Array<TileRef>;
};

export type PinnedEntry = PinnedTile | PinnedFolder;

/** A set of tiles that is one cover on the board. */
export type PinnedFolder = {
  /** What names it in an address and in its chat, for all its life. It is the name of a tile only when that is in it. */
  folder: TileName;
  groupTitle?: string;
  /** The tile in it whose cover is the folder's. */
  cover?: TileRef;
  x: number;
  y: number;
  w: number;
  h: number;
  phone?: number;
  /** At least one, on a grid of their own. */
  subTiles: Array<PinnedTile>;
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

/** The workspaces that the server has room for. */
export type Places = {
  total: number;
  used: number;
  /** By invitations that are open. */
  held: number;
  left: number;
};

/** A value that is no list and no object, such as what `where` can compare with. */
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

/** Those to whom the person saw that it would go. */
export type PreparedSends = {
  people: Array<string>;
};

/** Which line somebody pressed something at. */
export type PressedLine = {
  widget: string;
  text: string;
};

/** One thing that is wrong in a file. */
export type Problem = {
  level: 'warning' | 'error';
  /** The file, from the workspace's folder on: `widgets/todo/widget.json`. */
  file: string;
  message: string;
  messageSaid?: Said;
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
} & (
| {
  source: 'repository';
} & ProjectRepository
/** What a lock says, for the page. The lock itself is long, and says nothing more to a person. */
| {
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
} & (
/** A repository at a commit, and what the runner saw of it there. Of a new one that is read with a secret nothing was seen, because the secret goes nowhere before the yes. */
| {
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
}
/** What a lock says, for the page. The lock itself is long, and says nothing more to a person. */
| {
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

/** Whether a project is new, or goes to another version. */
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
} & (
| {
  type: 'text';
  max_length: number;
}
| {
  type: 'number';
  min?: number;
  max?: number;
}
/** With `health` it lets the package have data of the person's health, so only the person turns it on. */
| {
  type: 'switch';
  consent?: 'health';
}
| {
  type: 'choice';
  choices: Array<SettingChoice>;
}
/** Any number of the choices, joined by commas. */
| {
  type: 'choices';
  choices: Array<SettingChoice>;
}
/** Always the account's time zone, and never set for a project. */
| {
  type: 'time_zone';
}
/** Always the account's language, and never set for a project. */
| {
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

/** A proposal as it stands now. */
export type ProposedContents = {
  id: number;
  /** As the person's board names it. */
  tile: string;
  at: Time;
  /** What it was made from, such as the name of a file. */
  from: string;
  run: string;
  conversation: string;
  /** The one whose run made it. */
  routine?: string;
  state: ProposedState;
  /** What taking it over changes, or changed; null when that cannot be told, and once the answer was no. */
  changes: DataChanges | null;
  /** It was taken over, and what was there before can be put back. */
  undo?: true;
  /** What the tile's own reader was not sure of in the file. */
  unsure?: Unsure;
  /** The tile's own reader made it, and can do so again. */
  reader?: true;
};

/** What an administrator looks at before a look goes to the gallery. */
export type ProposedLook = {
  look: OwnLook2;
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

/** One that still waits, with the whole contents. */
export type ProposedLookResponse = {
  proposed: ProposedContents;
  /** What the tile would hold. */
  data: unknown;
};

export type ProposedResponse = {
  /** The newest first. */
  proposed: Array<ProposedContents>;
};

/** How it stands with a proposal. */
export type ProposedState = 'open' | 'taken' | 'no' | 'changed' | 'back' | 'again' | 'replaced' | 'gone';

/** Where the page goes, for the person to sign in there. */
export type ProviderPage = {
  url: string;
};

export type ProviderSignIn = {
  purpose: 'signin';
  /** The code of the invitation whose page they are on. */
  invite?: string;
};

/** The public half of a key, of an exchange over the curve P-256. */
export type PublicKey = {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
};

export type PublicLink = {
  url: string;
  createdAt: string;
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

/** Who published a tile or a site from outside, and in which version: `from` in its manifest. */
export type PublishedFrom = {
  /** The source's name, which is of a tile's form. */
  source: TileName;
  version: SourceVersion;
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

export type PutBack = {
  /** The version of the contents that the person looks at, or nothing for none. */
  base: string;
  /** They want it although the tile may not show it correctly. */
  otherVersion?: boolean;
};

/** A write that was made. */
export type PutDataResponse = {
  updatedAt: Time;
  by: TileWriter | null;
};

/** What a parameter of a query is, or a value of an action. */
export type QueryParamKind = 'text' | 'number' | 'date' | 'boolean';

/** Why a share ended, as this side keeps it. */
export type Reason = 'stopped' | 'declined' | 'left' | 'tile' | 'account' | 'expired' | 'blocked' | 'replaced' | 'refused';

/** How often in a row it failed. */
export type RefreshFailing = {
  times: number;
  since: Time;
};

/** A refresh that was asked for. */
export type RefreshResponse = {
  /** By this the page hears how it went. */
  trigger: string;
  ok?: boolean;
  message?: string;
};

export type RefreshStatus = {
  /** Whether it went well; `None` while it has not run. */
  ok: boolean | null;
  lastRun: Time | null;
  lastSuccess: Time | null;
  nextRun: Time | null;
  /** The end of what it said when it failed. */
  message: string;
  /** The message's code, when it is the runner's own sentence and not the script's. */
  messageSaid?: Said;
  /** The end of what it printed, for a tile that shows it. */
  output?: string;
  /** The secrets it wants that were not set. */
  missingSecrets?: Array<SecretName>;
  /** When it ended its window for the day. */
  windowEnded?: Time;
  failing?: RefreshFailing;
  /** It runs again, because its person entered a secret that it wants. */
  retrying?: boolean;
};

/** `refresh.window` of a widget.json. */
export type RefreshWindow = {
  /** `05:00` */
  from: string;
  until: string;
  /** Minutes from one run to the next, written `5m`. */
  every: string;
};

/** Who may have an account: `REGISTRATION`. */
export type Registration = 'invite' | 'open' | 'closed';

export type RemovedWidget = {
  /** The commit that removed it. */
  removed: string;
  /** What it was called last. */
  title: string;
};

/** Where a repository is: `https://<host>/<owner>/<repository>`, written in one way however somebody typed it. */
export type RepositoryAddress = string;

/** Whether a new commit continues the one that a project is at. */
export type RepositoryHistory = 'continues' | 'rewritten' | 'unknown' | 'gone';

export type RequestedJobStart = {
  input?: string;
};

/** What is known of a link before a password is set with it. */
export type ResetLink = {
  valid: boolean;
  /** The account that it is for. */
  handle: string | null;
};

/** The state that somebody goes back to. */
export type RestoreAsked = {
  sha: string;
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

export type RoutineSchedule =
/** So many minutes after it was made or last changed, and again and again. */
| {
  kind: 'every';
  minutes: number;
}
| {
  kind: 'daily';
  /** Each once, in order. */
  times: Array<string>;
  /** From Monday on; none for every day. */
  days?: Array<Weekday>;
}
| {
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

/** The same as a page gets it. */
export type RunContents = {
  /** As the account's board names it. */
  tile: TileRef;
  /** All that the run changed there, in short; `None` when that cannot be told. */
  changes: DataChanges | null;
  /** Whether it was undone, or can no longer be. Left out while it can, as far as the hub knows. */
  stands?: 'back' | 'gone';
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

/** New contents for a tile that wait for the person's yes. */
export type RunProposed = {
  id: number;
  tile: TileRef;
};

/** The model and the thinking level of a run; the agent's own where there is none. */
export type RunSetting = {
  model: string | null;
  effort: string | null;
};

export type RunSettingChoice = {
  model?: string | null;
  effort?: string | null;
};

export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'queued';

/** How a run stands that somebody wants to end. */
export type RunStopped = {
  run: ChatRun;
  /** The workspace is told, and the run ends once that says so. */
  stopping: boolean;
};

export type RuntimeError = {
  widget: TileName;
  message: string;
  stack: string;
  at: Time;
  /** The source that publishes the tile. What its page said is the source's, and not told. */
  source?: TileName;
};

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

export type ScriptChange = {
  script: OwnScript;
  /** Of the script that was shown. It is changed while it is still that one. */
  base: Sha256;
};

/** What a script of a tile is for, which its name says: `refresh.py`, `connect.mjs`, `job.sh`. */
export type ScriptKind = 'refresh' | 'connect' | 'job';

export type ScriptLanguage = 'python' | 'javascript' | 'shell';

/** Something that a page encrypted. */
export type Sealed = {
  /** The page's half of the exchange, which it made for this one thing. */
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

/** The three ways by which an agent could get at the login of its own CLI, each of which a check tries. */
export type SeparationPoint = 'commands' | 'tools' | 'network';

/** Whether an agent is kept from its login in one of these ways. */
export type SeparationState = 'confirmed' | 'failed' | 'unconfirmed' | 'not_possible' | 'open' | 'not_built';

/** The name by which the program that runs the server's model knows it, such as `qwen3.5:32b` or `Qwen/Qwen3.5-27B`. People see it, and it is a part of a name in the agent's configuration. */
export type ServedName = string;

/** One of the server's models, as whoever may use it has it. */
export type ServerAi = {
  /** Its own name, by which it is chosen. No two of a server have the same. */
  model: ServedName;
  /** What people here call it, where an administrator gave it another name. */
  title?: string;
  /** Where it runs, and so who could read along. */
  on: ServerAiOn;
  stands: ServerAiStands;
};

/** Where a model runs. */
export type ServerAiOn =
/** Where whoever runs the server set it up. */
| {
  is: 'server';
}
/** On a computer that an administrator connected. */
| {
  is: 'computer';
  name: string;
}
/** At the company that made it, or another one, through the provider that whoever runs the server pays. */
| {
  is: 'provider';
  maker: string;
  /** What each account can spend on it a month. */
  dollars: number;
};

/** Whether it answers. */
export type ServerAiStands = 'there' | 'away' | 'comes' | 'spent';

export type ServerModel = {
  id: number;
  /** Its own name. Nothing while a computer has not said yet which one it has. */
  model?: ServedName;
  /** What an administrator calls it in place of that, for everybody here. */
  title?: string;
  on: ServerModelOn;
  /** Those accounts alone may use it that it was given to, and otherwise every account. */
  forChosen: boolean;
  /** Whom it was given to. */
  people: Array<ServerModelPerson>;
};

/** What is to be another way with a model. What is not named stays. */
export type ServerModelChange = {
  /** Those accounts alone may use it that it is given to, or else every account. */
  forChosen?: boolean;
  /** What each account can spend on a paid one a month. */
  dollars?: number;
  /** What it is called to everybody here. Empty: by its own name. */
  title?: string;
};

export type ServerModelOn =
/** The one that whoever runs the server set up with it (`MODEL_URL`), which is changed there. */
| {
  is: 'server';
}
| {
  is: 'computer';
  name: string;
  /** When it was connected with a code. */
  since: string;
  /** It is switched on and connected. */
  there: boolean;
  /** What it said last. Nothing before it said anything since the hub was started. */
  does?: ComputerDoes;
}
| {
  is: 'provider';
  maker: string;
  /** What each account can spend on it a month. */
  dollars: number;
  /** What all accounts together spent on it this month, in dollars. */
  spent: number;
};

/** Somebody whom a model was given to. */
export type ServerModelPerson = {
  handle: string;
  name: string;
  /** What they spent on a paid one this month, in dollars. */
  spent?: number;
};

/** All models of the server, as administrators see them. */
export type ServerModels = {
  models: Array<ServerModel>;
  /** There is a key to the provider of paid ones. */
  hasKey: boolean;
};

export type ServerStanding = 'official' | 'unproven' | 'changed';

/** Who gets a workspace that the server makes. */
export type ServerWorkspaceMode = 'provisioned' | 'byo' | 'hybrid' | 'none';

export type SetsMark = {
  /** The key that a tile chose for what is marked, such as the id of a to-do. */
  key: string;
  value?: unknown;
};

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

/** The last part of the address of such a page: `/settings/<this>`. */
export type SettingsPage = string;

/** The tile's owner says how far a wish is. */
export type SettlesWish = {
  state: 'declined' | 'open' | 'in';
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

export type SharedInfo = {
  owner: AccountUser;
  /** In which ways somebody has a tile. */
  via: Array<SharedWay> | Array<'server'>;
  access: ShareAccess;
  /** The one it is on, if that is another one than this. */
  server?: TileServer;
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

/** The server, as whoever is about to sign in gets to know it. */
export type SigninOptions = {
  /** Somebody here has an e-mail address to sign in with. */
  addresses: boolean;
  /** The server sends codes by mail. */
  codes: boolean;
  /** It has a privacy notice, and an imprint. */
  privacy: boolean;
  imprint: boolean;
  appName: string;
  registration: Registration;
  workspaceMode: ServerWorkspaceMode;
  /** How many more people it takes. Null where nobody can come by themselves, or the server does not say it. */
  accountsLeft: number | null;
  /** People let apps of their own in. */
  apps?: true;
  /** It notifies devices. */
  devices?: true;
  /** A monitoring program can read what happens on it. */
  events?: true;
  /** It proposes tiles to the gallery. */
  galleryProposals?: true;
  mailboxes?: true;
  /** Tiles can be shared with people on other servers. */
  otherServers?: true;
  pages?: true;
  passkeys?: true;
  /** It has an AI model of its own, for all of its accounts or for some. */
  serverAi?: true;
  telegram?: true;
  /** It has terms of use, which whoever makes an account accepts. */
  terms?: true;
  /** It turns speech into words. */
  voice?: true;
  /** The identity providers that one can sign in with, in the order in which the page offers them. */
  providers?: Array<IdentityProvider>;
};

/** A site that a person listed: a host's name in lower case, or `*.` and one for it and its subdomains. It is taken as it is or not at all, so that what is stored is what was asked for. */
export type Site = string;

export type SiteInfo = {
  name: TileName;
  /** Where everybody finds it, once it is published. */
  public: string | null;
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

/** The word of a source that publishes for what it publishes, such as a commit or a tag. It stands in a commit's message and in a manifest that assistants read, so it is a word and never a sentence. */
export type SourceVersion = string;

export type Sources = {
  sources: Array<PublishSource>;
  limits: PublishLimits;
};

/** Somebody spoke a message, and gets the answer so. */
export type SpokenMessage = 'read' | 'aloud';

/** What a thing in a tile held, in eight characters. */
export type Stamp = string;

/** Where a share stands. */
export type State = 'offered' | 'accepted' | 'ended';

/** For how long an agent stays signed in: always, or so many hours. */
export type StaySignedIn = 'always' | 1 | 4 | 12 | 24;

export type StopsAsks = {
  from: 'tile' | 'person';
};

/** How much room everything of an account takes: what its tiles hold, which the hub keeps, and its workspace. */
export type StorageUse = {
  used: number;
  limit: number;
  workspace: WorkspaceUsage | null;
};

/** What somebody sends who has an account deleted: that they mean it, and what goes with it. */
export type SureToDelete = {
  /** The handle, typed again. */
  handle: string;
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
  /** The page accounts that nobody else manages. */
  pageAccounts?: Array<string>;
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

/** What an assistant's run may be allowed to do to a table, besides reading it. */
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

/** What the page is told that changes its board. On a board that the hub keeps it is done at once; of a workspace the page hears later how it went. */
export type TakeLookResponse = {
  /** What the look is called on the board. */
  look: TileName;
  /** By this the page hears how it went. */
  trigger: string;
  outcome?: BoardOutcome;
  applied?: 'hub';
  /** The new state of the board; null when nothing is different. */
  revision?: string | null;
  /** The tile that came onto the board. */
  widget?: TileName;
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
  applied?: 'hub';
  /** The new state of the board; null when nothing is different. */
  revision?: string | null;
  /** The tile that came onto the board. */
  widget?: TileName;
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

/** A tile of the reader's that was taken from an entry: "On your board" on its card. */
export type TakenTile = {
  widget: TileName;
  title: string;
  /** The version that was taken. The number of a starter says nothing of its files, so it is left out. */
  version: number | null;
  /** There is a newer version that it can be updated to. */
  newer: boolean;
};

/** A conversation in the list of them. */
export type Talk = {
  id: string;
  title: string;
  /** When something was last said in it. */
  at: Time;
  /** Which of the server's models it goes on with. Nothing for one from before there was more than one. */
  model: string | null;
};

/** An answer as far as it is. */
export type TalkAnswer = {
  state: TalkState;
  text: string;
  /** While it waits for its turn: how many other people come before, or none where something else of its person does. */
  before?: number;
};

export type TalkEnded = 'stopped' | 'broke_off' | 'too_long';

/** How a question is to be answered. */
export type TalkHow = {
  /** Which of the server's models answers, by its name. The conversation goes on with that. Without it, the one answers that it has, and in a new one the first that its person may use. */
  model?: string;
  /** The model is to think before it answers, which takes longer. */
  thinks?: boolean;
};

/** Something that was said. */
export type TalkLine = {
  id: string;
  role: TalkRole;
  text: string;
  at: Time;
  /** Why an answer is not a whole one. */
  ended?: TalkEnded;
};

export type TalkOpen = {
  lines: Array<TalkLine>;
  /** The answer that is being written. */
  writes?: TalkAnswer;
};

export type TalkRenamed = {
  title: string;
};

export type TalkRole = 'person' | 'answer';

/** How a question is to be answered. */
export type TalkSaid = {
  id: string;
  text: string;
  /** Which of the server's models answers, by its name. The conversation goes on with that. Without it, the one answers that it has, and in a new one the first that its person may use. */
  model?: string;
  /** The model is to think before it answers, which takes longer. */
  thinks?: boolean;
};

export type TalkState = 'thinks' | 'writes' | 'waits';

export type Talks = {
  /** Whom they can talk with. Whoever has none still reads what was said. */
  serverAi: Array<ServerAi>;
  talks: Array<Talk>;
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

export type Terms = {
  /** In Markdown. */
  text: string;
  /** What somebody who accepts them sends back, so that it is this text that they accept. */
  hash: string;
};

export type TermsAccepted = {
  /** The hash of the text that they saw. */
  terms: string;
};

/** Why somebody is to be told of the terms of use. */
export type TermsToAccept = 'new' | 'changed';

/** The theme of a board. As JSON it is the theme.json that says it. */
export type Theme = {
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
  /** The colours of the tiles, in a look that gives each tile one of its own. */
  paints?: ThemePaints;
  radius?: number;
  font?: ThemeFont;
  parts?: LookParts;
  /** For its owner alone. */
  css?: LookCss;
  /** A look of the person's own, which takes the place of a variant. Its name goes to nobody but them. */
  look?: TileName;
};

/** What is behind the tiles. */
export type ThemeBackground =
| {
  kind: 'none';
}
| {
  kind: 'gradient';
  preset: GradientPreset;
  dim?: number;
  /** Pixels. */
  blur?: number;
}
/** The person's own picture. */
| {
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
  /** The colours of the tiles, in a look that gives each tile one of its own. */
  paints?: ThemePaints;
  radius?: number;
  font?: ThemeFont;
  parts?: LookParts;
  /** For its owner alone. */
  css?: LookCss;
  /** A look of the person's own, which takes the place of a variant. Its name goes to nobody but them. */
  look?: TileName;
  wears?: OwnLookValues;
};

export type ThemeFont = 'atelier' | 'system' | 'serif' | 'mono' | 'rounded' | 'plain';

export type ThemeFontSize = 'small' | 'medium' | 'large' | 'xlarge';

export type ThemeMode = 'auto' | 'light' | 'dark';

/** What a theme.json says of the colours of the tiles. */
export type ThemePaints = {
  /** Another mix than the look's. */
  mix?: Array<string>;
  /** Which colour of it a tile (`todo`, `@sam/chores`) or a folder (`folder:trip`) has, from 1, where the person chose it. */
  of?: Record<string, number>;
};

/** Colours in the place of the style's: some of a fixed list, never free ones. */
export type ThemePalette = 'travertine' | 'alabaster' | 'linen' | 'sage' | 'slate' | 'clay';

/** What the free places show in a look with a pattern. */
export type ThemePattern = 'arches' | 'leaves' | 'diamonds' | 'checks' | 'none';

export type ThemeStyle = 'tilee' | 'day' | 'glaze' | 'leaf' | 'lines' | 'terminal' | 'calm' | 'atelier' | 'clean' | 'paper' | 'contrast' | 'soft' | 'neon';

/** Where the day stands on the board. */
export type ThemeToday = 'headline' | 'card';

/** A look in other colours. Which style has which, its look says. */
export type ThemeVariant = 'calm' | 'atelier' | 'clean' | 'paper' | 'soft' | 'neon' | 'mint' | 'butter' | 'sky' | 'stone' | 'green' | 'amber' | 'blue';

export type TileActions = {
  available: boolean;
  reason: 'not_protected' | 'needs_update' | null;
  tiles: Array<ActionsOfTile>;
};

/** One as a page gets it. */
export type TileChat = {
  conversation: Conversation;
  /** Where its topic opens in the person's chat in Telegram; null where there is none. */
  telegramLink: string | null;
  title: string;
  /** The tile, or the folder. */
  widget: TileName;
};

export type TileChatOpened = {
  tileChat: TileChat;
};

export type TileChatWanted = {
  widget: TileName;
  /** As the page shows it. */
  title?: string;
};

export type TileChats = {
  tileChats: Array<TileChat>;
};

/** Something went wrong in a tile while a page showed it. */
export type TileFailed = {
  widget: TileName;
  message: string;
  stack?: string;
  view?: BoardView;
};

/** The change that was asked for; the pages hear how it went under this id. */
export type TileGoesBack = {
  /** `null` where there was nothing to take back. */
  trigger: string | null;
};

/** What a tile holds, for somebody who may see it: `{ "data", "updatedAt", "by" }`, each null while there is nothing. */
export type TileHolds = {
  data: unknown;
  updatedAt: Time | null;
  by: TileWriter | null;
};

/** What kind of tile a `widget.json` makes: what the tile has, and how far it may go. The page decides that too (`page/src/rules/tile-kinds.ts`); `docs/test-vectors/tile-kinds.json` has the cases for both. */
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

/** The two that the builder is to merge, as the person was shown them. */
export type TileMergeRequest = {
  /** The hash of the new version. */
  hash: Sha256;
  /** The hash of the tile as it was. */
  base: Sha256;
};

/** A tile's name, `widgets/<name>/` in a workspace. A folder of a board, a site and a source that publishes are named by the same rule. */
export type TileName = string;

export type TileNews = {
  by: Array<string>;
  /** Others too, or somebody who may not be named. */
  others: boolean;
  /** What all of them did, or `Changed` when it was of more than one kind. */
  did: 'added' | 'removed' | 'ticked' | 'unticked' | 'changed';
  /** To how many things; `None` when that cannot be told. */
  n: number | null;
};

export type TileNewsSwitch = {
  /** A tile as a board names it. */
  tile: string;
  on: boolean;
};

export type TileNewsSwitched = {
  on: boolean;
};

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

/** The connector of a tile, and where the tile stands there. */
export type TileRunInfo = {
  /** The name that the tile gives. */
  connector: string;
  /** `None` when the account has none of that name. */
  connectorId: string | null;
  online: boolean;
  state: TileRunState;
  reason?: TileRunReason;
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

/** The server that somebody's tile is on. */
export type TileServer = {
  /** A server's name: the host of its address in lower-case ASCII, with its port when that is not 443. Two servers are the same if and only if their names are the same text. */
  name: string;
  /** What is known of the build that it runs. */
  standing: ServerStanding | null;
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

/** A wish as its tile's owner sees it, or whoever has it. */
export type TileWish = {
  id: string;
  /** The tile as this person's board names it. */
  ref: string;
  title: string;
  /** Whose wish it is, for the tile's owner; whose tile it is, for whoever wishes. */
  with: AccountUser;
  /** The person who sees this has the wish. */
  mine: boolean;
  text: string;
  state: WishState;
  at: Time;
  /** Since when it is so far. */
  since: Time;
};

/** The wishes for a person's tiles, and those that they have for others'. */
export type TileWishes = {
  wishes: Array<TileWish>;
};

/** What the owner's page is told of it. */
export type TileWithheld = {
  since: Time;
  /** Whether the owner sees another version than the others. */
  differs: boolean;
  goesBack: boolean;
  /** Whether the version of the others is known, to go back to. */
  canGoBack: boolean;
};

/** Somebody as others are told of them. */
export type TileWriter = {
  /** Their handle; in a tile that knows its people, the id by which it knows them. */
  id: string;
  name: string;
};

export type TilesLooked = {
  tiles: Array<string>;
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

/** What a workspace or a connector was asked just now. Its account's pages hear by this id how it went. */
export type Trigger = {
  trigger: string;
};

/** Why a computer cannot have the model at the moment. */
export type Trouble = 'fetch' | 'disk' | 'start';

/** One that was finished, by what its answer gave for that. */
export type Undo = {
  undo: string;
};

export type UndoProposed = {
  otherVersion?: boolean;
};

/** The person undoes what their assistant did. */
export type UndoRun = {
  /** Whose change of the tile is undone. */
  run: string;
  /** They want it although the tile may not show it correctly. */
  otherVersion?: boolean;
};

/** What a reader was not sure of: the first of them by name, and how many there are. */
export type Unsure = {
  names: Array<string>;
  count: number;
};

/** Whether files can be attached, and how many. */
export type Uploads = {
  available: boolean;
  maxFileBytes: number;
  /** With one message. */
  maxFiles: number;
  maxWaitingBytes: number;
  /** Why none can. */
  reason: 'not_protected' | 'no_file_space' | 'over_allowance' | 'workspace_offline' | null;
  /** What waits for the workspace now. */
  waitingBytes: number;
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
  /** Open, it needs the width of a board. */
  wide?: boolean;
};

/** The starters, and the ideas of the galleries. */
export type VisitorGalleryResponse = {
  entries: Array<VisitorEntry>;
};

export type VisitorsAsked = {
  lang?: string;
};

/** How the workspace of whoever wants it awake stands now. */
export type WakeResponse = {
  workspace: WorkspaceStatus;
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

/** One of them. */
export type WidgetAction = {
  /** What the person agrees to, in a few words. */
  title: string;
  /** It changes nothing, so the tile may have it done by itself while the person looks at it. */
  reads?: boolean;
  /** What the tile gives it, by name. */
  input?: Record<string, QueryParamKind>;
};

/** The actions of a tile, and what their script gets. */
export type WidgetActions = {
  command: string;
  /** All that the script reaches. */
  hosts: Array<Host>;
  secrets?: Array<SecretName>;
  can: Record<string, WidgetAction>;
};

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

export type WidgetHistoryCommit = {
  /** The name of a commit. */
  sha: string;
  /** A text of which no more than its beginning is kept. */
  message: string;
  /** A date and time as git gives it, with its time zone. */
  at: string;
  /** A text of which no more than its beginning is kept. */
  author: string;
  /** The form of the contents that the tile read then. */
  dataVersion: number | null;
};

/** The states of a tile, the newest first. */
export type WidgetHistoryResponse = {
  widget: TileName;
  /** In the account's language. */
  title: string;
  onBoard: boolean;
  /** The form of the contents that the tile reads now. */
  dataVersion: number | null;
  commits: Array<WidgetHistoryCommit>;
};

/** A tile as a board shows it. */
export type WidgetInfo = {
  manifest: WidgetManifest;
  /** Another one whenever the tile shows something else. */
  revision: string;
  embed?: EmbedInfo;
  /** Where the page has it from. Empty for one that the page draws itself, or that cannot be shown. */
  url: string;
  /** Others have an earlier version until the person gives them this one. */
  withheld?: TileWithheld;
  /** How its script did. */
  refresh?: RefreshStatus;
  /** For one whose script runs at a connector. */
  runsAt?: TileRunInfo;
  /** Whether the assistant goes by the tile's instructions for it. Only where there are some. */
  playbook?: 'on' | 'off';
  /** What it was taken from has something newer. */
  update?: {
    /** The files of a starter have no version. */
    to: number | null;
  };
  site?: OwnSite;
  routine?: WidgetRoutine;
  /** For one of somebody else's. */
  shared?: SharedInfo;
  /** For one that knows its people, of whom the person is one. */
  people?: TilePeople;
  /** The person can switch it to that, once they see whose page it is. */
  peopleOffer?: {
    author?: PageAuthor;
  };
  /** For one that others may change too. */
  news?: {
    /** Whether the person wants to be told. */
    on: boolean;
    /** What others did there since the person looked at it last, for a page that they come to anew. */
    line?: TileNews;
  };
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
  /** How it opens over the board. One that does not say opens at the usual size. */
  opens?: WidgetOpens;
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
  /** What its buttons do at a service, once its person agreed to it. */
  actions?: WidgetActions;
  /** What the person does to set it up, in this order. */
  setup?: Array<WidgetSetupStep>;
  runsAt?: WidgetRunsAt;
};

/** The size of an opened tile, where it is not the usual one. */
export type WidgetOpens = 'wide';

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

/** What the refresh script takes of what is sent to the tile's push address. */
export type WidgetReceives = 'json' | 'apple-health';

/** The script that fetches the tile's contents again and again. */
export type WidgetRefresh = {
  command: string;
  /** A span of time as the file writes it: a number and `m`, `h` or `d`. */
  every: string;
  secrets?: Array<SecretName>;
  /** Outside its window too it runs while nobody looks: a workspace that sleeps is woken for it. */
  whileAsleep?: true;
  window?: RefreshWindow;
  /** What is sent to the tile's push address goes to this script, and not into the tile as it is. */
  receives?: WidgetReceives;
};

/** What a tile shows of the routine that keeps it current. */
export type WidgetRoutine = {
  id: string;
  title: string;
  enabled: boolean;
  approved: boolean;
  lastRun: RoutineLastRun | null;
  nextRun: Time | null;
  /** Since when it waits for its turn behind another one. */
  waitingSince?: Time;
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

/** What somebody wishes for in a tile. */
export type WishRequest = {
  /** By their handle. */
  owner: string;
  widget: string;
  text: string;
};

/** How far a wish is. */
export type WishState = 'open' | 'taken' | 'in' | 'declined';

/** The body of a route that takes nothing but their password, if the server wants it. */
export type WithPassword = {
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
};

/** Why tiles have no database. */
export type Without = 'no_workspace' | 'not_protected' | 'no_database';

/** The persons who did not accept the terms of use. */
export type WithoutTerms = {
  count: number;
  /** The first of them, by their handles. */
  people: Array<AccountUser>;
};

/** The job that makes the workspace again. */
export type WorkspaceJob = {
  job: string;
};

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

/** The workspace of a deleted account that waits for somebody to remove it by hand. */
export type WorkspaceRemoval = {
  handle: string;
  deletedAt: string;
  since: string;
  /** The day until which the person was told it would be gone. */
  until: string;
  /** The code of why it waits. */
  reason: string;
  /** What does it, on the server. */
  command: string;
};

/** Somebody asked for a workspace that the server makes. */
export type WorkspaceRequest = {
  requestedAt: Time;
  endsAt: Time;
};

/** Where the workspace of an account is, for its person and for those who run the server. */
export type WorkspaceSetup = {
  state: WorkspaceSetupState;
  /** How far it is while it is made. */
  step: string | null;
  /** When the hub was first to have it made. */
  requestedAt: Time | null;
  /** Since when it is so, if that is known. */
  since: Time | null;
  /** What its person is told when it could not be made, and never why. */
  message: string | null;
  messageSaid?: Said;
  /** It was made, and its runner did not reach the hub: something on the server stands between them, most often a firewall. Until the runner comes, also while it is made once more. */
  isUnreached?: boolean;
};

export type WorkspaceSetupState = 'queued' | 'making' | 'ready' | 'failed' | 'none' | 'starting';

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
  'PATCH /api/account': { body: AccountSettings; answer: AccountSettingsResponse };
  'GET /api/actions': { answer: TileActions };
  'GET /api/admin/accounts': { answer: AdminAccounts };
  'DELETE /api/admin/accounts/{handle}': { body: SureToDelete; answer: AccountsDeleted };
  'PUT /api/admin/accounts/{handle}/builder': { body: AccountSwitch; answer: AdminAccounts };
  'GET /api/admin/accounts/{handle}/deletion': { answer: AccountDeletion };
  'POST /api/admin/invitations': { body: InvitationNote; answer: NewInvitation };
  'DELETE /api/admin/invitations/{id}': { answer: OneInvitation };
  'GET /api/admin/models': { answer: ServerModels };
  'POST /api/admin/models/computer': { answer: ModelComputerCode };
  'PUT /api/admin/models/key': { body: PaidModelsKey; answer: ServerModels };
  'GET /api/admin/models/paid': { answer: Array<PaidModel> };
  'POST /api/admin/models/paid': { body: PaidModelAdded; answer: ServerModels };
  'DELETE /api/admin/models/{id}': { answer: ServerModels };
  'PUT /api/admin/models/{id}': { body: ServerModelChange; answer: ServerModels };
  'DELETE /api/admin/models/{id}/people/{handle}': { answer: ServerModels };
  'PUT /api/admin/models/{id}/people/{handle}': { answer: ServerModels };
  'GET /api/admin/new-accounts': { answer: NewAccounts };
  'PUT /api/admin/new-accounts': { body: BuilderForNew; answer: NewAccounts };
  'GET /api/admin/proposals': { answer: AdminProposalsResponse };
  'GET /api/admin/proposals/{id}': { answer: AdminProposalFull };
  'POST /api/admin/proposals/{id}/decline': { body: ProposalDeclined; answer: ProposalChanged };
  'POST /api/admin/proposals/{id}/merge': { answer: ProposalChanged };
  'POST /api/admin/proposals/{id}/send': { answer: ProposalChanged };
  'DELETE /api/admin/workspace-removals/{handle}': { answer: AdminAccounts };
  'POST /api/admin/workspaces/{handle}/retry': { answer: WorkspaceJob };
  'GET /api/agents': { answer: Agents };
  'PUT /api/agents/active': { body: AgentChoice; answer: ActiveAgent };
  'POST /api/agents/logins/{id}/cancel': { answer: Cancelled };
  'POST /api/agents/logins/{id}/code': { body: Sealed; answer: Trigger };
  'GET /api/agents/models': { answer: Models };
  'PUT /api/agents/models': { body: ModelsChoice; answer: ModelsChosen };
  'PUT /api/agents/{agent}/access': { body: AgentStay; answer: AgentAccessNow };
  'GET /api/agents/{agent}/check': { answer: CheckDetails };
  'POST /api/agents/{agent}/check': { answer: CheckBegun };
  'POST /api/agents/{agent}/login': { answer: LoginBegun };
  'POST /api/agents/{agent}/logout': { answer: Trigger };
  'POST /api/agents/{agent}/pause': { body: AgentPause; answer: AgentAccessNow };
  'DELETE /api/agents/{agent}/program': { answer: Trigger };
  'POST /api/agents/{agent}/program': { answer: Trigger };
  'POST /api/agents/{agent}/resume': { answer: AgentAccessNow };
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
  'GET /api/assets': { answer: AssetsResponse };
  'DELETE /api/assets/background': { answer: Done };
  'GET /api/board': { query: {
  /** On a hub with accounts; the draft, unless it is said. */
  view?: BoardView;
  /** `1` when the person comes to the board anew. */
  visit?: string;
}; answer: BoardResponse };
  'GET /api/channels': { answer: ChannelsResponse };
  'PATCH /api/channels/device': { body: DeviceSwitches; answer: ChannelsResponse };
  'POST /api/channels/device': { body: DeviceSubscription; answer: DeviceAllowedResponse };
  'DELETE /api/channels/device/{device}': { answer: ChannelsResponse };
  'PATCH /api/channels/mail': { body: MailSwitches; answer: ChannelsResponse };
  'DELETE /api/channels/telegram': { answer: ChannelsResponse };
  'PATCH /api/channels/telegram': { body: TelegramSwitches; answer: ChannelsResponse };
  'POST /api/channels/telegram/pairing': { answer: TelegramPairingResponse };
  'GET /api/chat': { query: ChatWanted; answer: Chat };
  'POST /api/chat/messages': { body: MessageWritten; answer: MessageTaken };
  'POST /api/chat/new': { body: ChatAnew; answer: ChatBegunAnew };
  'POST /api/chat/runs/{run}/cancel': { answer: RunStopped };
  'GET /api/chat/settings': { answer: AllAskedSettings };
  'POST /api/chat/settings/{run}': { body: AskedSettingsAnswer; answer: AskedSettings };
  'GET /api/chat/tiles': { answer: TileChats };
  'POST /api/chat/tiles': { body: TileChatWanted; answer: TileChatOpened };
  'DELETE /api/chat/tiles/{tile}': { answer: Done };
  'GET /api/chat/uploads': { answer: Uploads };
  'GET /api/check': { answer: CheckResponse };
  'POST /api/codes': { body: CodeWanted; answer: CodeStarted };
  'DELETE /api/codes/current': { answer: Done };
  'GET /api/codes/current': { answer: CodeCurrent };
  'POST /api/codes/current/resend': { answer: CodeResent };
  'POST /api/codes/current/verify': { body: CodeTyped; answer: CodeVerified };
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
  'GET /api/data/{tile}': { answer: TileHolds };
  'PUT /api/data/{tile}': { query: {
  /** The `updatedAt` that the change was made from; empty where nothing was stored. Left out, it replaces whatever is there. */
  base?: string;
  /** `1` when the person looked at the tile as it was then. */
  looked?: string;
}; body: unknown; answer: PutDataResponse };
  'GET /api/db': { answer: Database };
  'GET /api/db/assistant-grants': { answer: AssistantGrants };
  'DELETE /api/db/assistant-grants/{table}': { answer: GrantTakenBack };
  'POST /api/db/assistant-grants/{table}/approve': { body: GrantYes; answer: GrantAllowed };
  'POST /api/db/assistant-grants/{table}/decline': { answer: GrantDeclined };
  'GET /api/explore': { answer: ListedPages };
  'GET /api/files': { answer: GivenFiles };
  'DELETE /api/files/{id}': { answer: Done };
  'GET /api/gallery/ideas': { query: LibraryAsked; answer: GalleryIdeasResponse };
  'GET /api/gallery/looks': { query: LooksAsked; answer: GalleryLooksResponse };
  'POST /api/gallery/looks': { body: ShareLookRequest; answer: ShareLookResponse };
  'DELETE /api/gallery/looks/{id}': { answer: Done };
  'DELETE /api/gallery/looks/{id}/proposal': {  };
  'POST /api/gallery/looks/{id}/proposal': { body: LookProposalRequest; answer: LookProposalMade };
  'POST /api/gallery/looks/{id}/take': { body: TakeLookRequest; answer: TakeLookResponse };
  'GET /api/history': { answer: HistoryResponse };
  'POST /api/history/restore': { body: RestoreAsked; answer: BoardChanged };
  'GET /api/imprint': { answer: OperatorText };
  'GET /api/intakes/{id}': { answer: IntakeReading };
  'GET /api/invites/{code}': { answer: InvitationLink };
  'POST /api/invites/{code}/accept': { body: NewAccount; answer: Me };
  'GET /api/jobs': { answer: Jobs };
  'POST /api/jobs/requests/{request}/decline': { answer: Done };
  'POST /api/jobs/requests/{request}/start': { body: RequestedJobStart; answer: JobStarted };
  'POST /api/jobs/{run}/put-away': { answer: JobChanged };
  'POST /api/jobs/{run}/stop': { answer: JobChanged };
  'GET /api/kept': { query: KeptPart; answer: Kept };
  'POST /api/kept/remove': { body: KeptFiles; answer: KeptRemoved };
  'POST /api/kept/verify': { body: KeptToCheck; answer: Done };
  'PUT /api/layout': { body: NewLayout; answer: BoardChanged };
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
  'GET /api/lists': { answer: Lists };
  'POST /api/lists': { body: ListCalled; answer: OwnedList };
  'DELETE /api/lists/{list}': { answer: Done };
  'PATCH /api/lists/{list}': { body: ListCalled; answer: NamedList };
  'DELETE /api/lists/{list}/members/{handle}': { answer: Done };
  'PUT /api/lists/{list}/members/{handle}': { answer: Done };
  'DELETE /api/looks/{name}': { answer: BoardChanged };
  'DELETE /api/mailbox': { answer: MailboxAnswer };
  'GET /api/mailbox': { answer: MailboxStands };
  'PUT /api/mailbox': { body: MailboxSignIn; answer: MailboxAnswer };
  'POST /api/mailbox/test': { answer: MailboxAnswer };
  'DELETE /api/me': { body: SureToDelete; answer: AccountDeleted };
  'GET /api/me': { answer: Me };
  'PUT /api/me': { body: MyChoice; answer: Me };
  'POST /api/me/address': { body: NewAddress; answer: AddressStarted };
  'POST /api/me/address/resend': { answer: CodeResent };
  'POST /api/me/address/verify': { body: CodeTyped; answer: AddressProven };
  'GET /api/me/ask-stops': { answer: AskStops };
  'DELETE /api/me/ask-stops/{stop}': { answer: AskStops };
  'POST /api/me/confirm/{provider}': { body: ConfirmReturn; answer: ProviderPage };
  'GET /api/me/embed-hosts': { answer: EmbedHosts };
  'PUT /api/me/embed-hosts': { body: EmbedHosts; answer: EmbedHosts };
  'GET /api/me/identities': { answer: Identities };
  'DELETE /api/me/identities/{id}': { answer: Done };
  'POST /api/me/identities/{id}': { body: WithPassword; answer: ProviderPage };
  'GET /api/me/page': { answer: PageSettings };
  'PUT /api/me/page': { body: PageChosen; answer: PageSettings };
  'POST /api/me/password': { body: ChangedPassword; answer: Done };
  'GET /api/me/people': { answer: MyAnswers };
  'GET /api/me/storage': { answer: StorageUse };
  'POST /api/me/terms': { body: TermsAccepted; answer: Me };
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
  'GET /api/oauth/authorization': { query: string; answer: AuthorizationView };
  'POST /api/oauth/authorization': { body: AuthorizationDecision; answer: AuthorizationAnswer };
  'GET /api/oauth/grants': { answer: AppGrants };
  'DELETE /api/oauth/grants/{id}': { answer: Done };
  'GET /api/onboarding': { answer: FirstVisit };
  'PUT /api/onboarding': { body: FirstVisitChoice; answer: FirstVisitChosen };
  'GET /api/other-servers': { answer: OtherServers };
  'POST /api/other-servers/given': { body: FarShareWanted; answer: ShareProposal };
  'POST /api/other-servers/given/confirm': { body: ShareConfirmed; answer: GivenAway };
  'DELETE /api/other-servers/given/{share}': { answer: GivenAway };
  'DELETE /api/other-servers/received/{server}/{share}': { answer: TakenIn };
  'POST /api/other-servers/received/{server}/{share}/accept': { answer: TakenIn };
  'GET /api/page-accounts': { answer: PageAccounts };
  'POST /api/page-accounts': { body: NewPageAccount; answer: PageAccount };
  'DELETE /api/page-accounts/{handle}': { body: SureToDelete; answer: AccountDeleted };
  'PATCH /api/page-accounts/{handle}': { body: PageAccountName; answer: PageAccount };
  'DELETE /api/page-accounts/{handle}/managers/{person}': { answer: PageAccountWithoutManager };
  'PUT /api/page-accounts/{handle}/managers/{person}': { answer: PageAccount };
  'GET /api/pages/{handle}': { query: {
  as?: string;
}; answer: AccountPage };
  'GET /api/passkeys': { answer: Passkeys };
  'POST /api/passkeys': { body: NewPasskey; answer: OnePasskey };
  'POST /api/passkeys/registration': { body: WithPassword; answer: PasskeyWanted };
  'DELETE /api/passkeys/{id}': { answer: Done };
  'PATCH /api/passkeys/{id}': { body: PasskeyName; answer: OnePasskey };
  'POST /api/password-reset': { body: NewPassword; answer: Me };
  'GET /api/password-resets/{code}': { answer: ResetLink };
  'POST /api/password-resets/{code}': { body: NewPassword; answer: Me };
  'GET /api/people/{owner}/{tile}': { answer: PeopleState };
  'PUT /api/people/{owner}/{tile}/answer': { body: SaysToTile; answer: SaysToTile };
  'PUT /api/people/{owner}/{tile}/marks': { body: SetsMark; answer: MarksOfKey };
  'POST /api/people/{owner}/{tile}/marks/clear': { body: ClearsMarks; answer: MarksLeft };
  'GET /api/playbooks': { answer: PlaybooksResponse };
  'PUT /api/playbooks/{tile}': { body: PlaybookSwitch; answer: PlaybookSwitched };
  'GET /api/privacy': { answer: OperatorText };
  'GET /api/projects': { answer: Projects };
  'POST /api/projects/requests/{request}/approve': { answer: Done };
  'POST /api/projects/requests/{request}/decline': { answer: Done };
  'DELETE /api/projects/{project}': { answer: Done };
  'GET /api/projects/{project}/settings': { answer: ProjectSettings };
  'PUT /api/projects/{project}/settings': { body: ProjectSettingValues; answer: ProjectSettings };
  'DELETE /api/projects/{project}/settings/proposals/{proposal}': { answer: Done };
  'POST /api/projects/{project}/settings/proposals/{proposal}/set': { answer: ProjectSettings };
  'GET /api/proposed': { answer: ProposedResponse };
  'GET /api/proposed/{id}': { answer: ProposedLookResponse };
  'POST /api/proposed/{id}/close': { body: CloseProposed; answer: ProposedResponse };
  'POST /api/proposed/{id}/take': { answer: ProposedResponse };
  'POST /api/proposed/{id}/undo': { body: UndoProposed; answer: ProposedResponse };
  'GET /api/public/{token}': { answer: BehindLink };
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
  'DELETE /api/session': { answer: Done };
  'POST /api/session': { body: Credentials; answer: Me };
  'DELETE /api/session/act-as': { answer: Me };
  'POST /api/session/act-as': { body: ActAs; answer: Me };
  'GET /api/shared': { answer: SharedWidgets };
  'DELETE /api/shared/{owner}': { answer: Done };
  'POST /api/shared/{owner}/{tile}/contents/undo': { body: UndoRun; answer: PutDataResponse };
  'GET /api/shared/{owner}/{tile}/data': { answer: TileHolds };
  'PUT /api/shared/{owner}/{tile}/data': { query: {
  /** The `updatedAt` that the change was made from; empty where nothing was stored. Left out, it replaces whatever is there. */
  base?: string;
  /** `1` when the person looked at the tile as it was then. */
  looked?: string;
}; body: unknown; answer: PutDataResponse };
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
  'POST /api/signin/oidc/{provider}': { body: ProviderSignIn; answer: ProviderPage };
  'GET /api/signin/options': { answer: SigninOptions };
  'POST /api/signin/passkey': { body: PasskeyAnswer; answer: Me };
  'POST /api/signin/passkey/options': { answer: PasskeyAsked };
  'POST /api/signup': { body: NewAccount; answer: Me };
  'GET /api/signup/handle': { query: HandleTyped; answer: HandleCheck };
  'GET /api/signup/identity': { answer: IdentityWaiting };
  'GET /api/sources': { answer: Sources };
  'POST /api/sources': { body: NewSource; answer: MadeSource };
  'DELETE /api/sources/{id}': { answer: Done };
  'GET /api/talks': { answer: Talks };
  'DELETE /api/talks/{talk}': { answer: Nothing };
  'GET /api/talks/{talk}': { answer: TalkOpen };
  'PATCH /api/talks/{talk}': { body: TalkRenamed; answer: Nothing };
  'POST /api/talks/{talk}/again': { body: TalkHow; answer: Nothing };
  'POST /api/talks/{talk}/lines': { body: TalkSaid; answer: Nothing };
  'POST /api/talks/{talk}/stop': { answer: Nothing };
  'GET /api/terms': { answer: Terms };
  'PUT /api/theme': { body: Theme; answer: BoardChanged };
  'POST /api/tile-news/looked': { body: TilesLooked };
  'PUT /api/tile-news/switch': { body: TileNewsSwitch; answer: TileNewsSwitched };
  'DELETE /api/tile-phone/{tile}': { answer: TileOnPhone };
  'PUT /api/tile-phone/{tile}': { answer: TileOnPhone };
  'GET /api/visitors/gallery': { query: VisitorsAsked; answer: VisitorGalleryResponse };
  'POST /api/wake': { answer: WakeResponse };
  'POST /api/widget-errors': { body: TileFailed; answer: Done };
  'DELETE /api/widgets/{tile}': { answer: BoardChanged };
  'POST /api/widgets/{tile}/actions/allow': { body: ActionsAllowed; answer: ActionsOfTile };
  'POST /api/widgets/{tile}/actions/off': { answer: ActionsOfTile };
  'POST /api/widgets/{tile}/actions/{action}/run': { body: ActionInput; answer: ActionAnswer };
  'POST /api/widgets/{tile}/connect': { answer: ConnectBegun };
  'DELETE /api/widgets/{tile}/contents': { answer: EarlierForgotten };
  'GET /api/widgets/{tile}/contents': { answer: EarlierContentsResponse };
  'POST /api/widgets/{tile}/contents/undo': { body: UndoRun; answer: PutDataResponse };
  'POST /api/widgets/{tile}/contents/{id}/restore': { body: PutBack; answer: PutDataResponse };
  'GET /api/widgets/{tile}/history': { answer: WidgetHistoryResponse };
  'POST /api/widgets/{tile}/history/restore': { body: RestoreAsked; answer: BoardChanged };
  'POST /api/widgets/{tile}/intake': { body: IntakeWanted; answer: IntakeReading };
  'POST /api/widgets/{tile}/jobs/{job}/start': { body: JobStart; answer: JobStarted };
  'DELETE /api/widgets/{widget}/push-address': { answer: Done };
  'POST /api/widgets/{widget}/push-address': { answer: NewPushAddress };
  'GET /api/wishes': { answer: TileWishes };
  'POST /api/wishes': { body: WishRequest; answer: TileWish };
  'POST /api/wishes/tiles/{tile}/back': { answer: TileGoesBack };
  'POST /api/wishes/tiles/{tile}/give': { body: GivesTile; answer: Done };
  'DELETE /api/wishes/{wish}': { answer: Done };
  'PUT /api/wishes/{wish}': { body: SettlesWish; answer: TileWish };
  'POST /api/wishes/{wish}/stop': { answer: Done };
  'POST /api/wishes/{wish}/take': { answer: TileWish };
  'POST /api/workspace/refresh/{tile}': { query: {
  /** `1`: the answer comes when the script is over, and says how it went. So whoever writes a script can try it without ever holding a secret. */
  wait?: string;
}; answer: RefreshResponse };
}
