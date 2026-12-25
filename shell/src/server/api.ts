// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.

/** How an account came to be here. */
export type AccountCame = {
  how: 'page';
} | {
  how: 'invitation';
  by: string | null;
  recorded: boolean;
} | {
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

export type AccountState = 'active' | 'suspended' | 'deleting';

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

/** An agent, in the order the page lists them. How each is run, the runner's adapters say. */
export type Agent = 'claude' | 'codex' | 'grok' | 'antigravity' | 'copilot' | 'opencode';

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

export type BuilderForNew = {
  builder: boolean;
};

/** Whether an agent builds for a person. */
export type BuilderSwitch = {
  on: boolean;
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

/** Where the page asks for it. What was confirmed for one place does not count for another. */
export type ConfirmPlace = 'workspace' | 'connectors' | 'address' | 'passkeys' | 'sign-ins' | 'page-accounts' | 'accounts' | 'account' | 'apps';

export type ConfirmReturn = {
  /** Where the page asked for it. */
  return: ConfirmPlace;
};

/** The e-mail address of a person, which is kept only once they have shown that it is theirs. */
export type ConfirmedAddress = {
  display: string;
  confirmedAt: string;
};

/** Where a person and an agent write to each other. Each has messages of its own, and an agent session that remembers what was said in it. */
export type Conversation = string;

export type Credentials = {
  /** A handle, a person's address on this server or, with an `@`, an e-mail address. */
  login: string;
  password: string;
};

/** The same, of a route that says it in a word. */
export type Done = {
  ok: boolean;
};

export type FinishedLine = {
  /** What takes it back for some minutes; null when somebody else had just done it. */
  undo: string | null;
};

/** The first visit as the page shows it. */
export type FirstVisit = {
  state: FirstVisitState;
  /** The one that its person chose. */
  agent: Agent | null;
  /** They went on without one. */
  skipped: boolean;
  /** Its person has said nothing in the chat yet. */
  first: boolean;
  workspace: WorkspaceSetup;
};

/** What somebody chose. */
export type FirstVisitChoice = {
  agent: Agent;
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

/** The levels, from the strictest: a run at one could do less with what it can read than at any after it. */
export type InternetLevel = 'search' | 'off' | 'sites' | 'open';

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
  set?: Record<string, unknown>;
  add?: Record<string, Record<string, unknown>>;
  once?: string;
};

/** A language that Tilee speaks: the page, its mails and its messages. English is the one it falls back to. */
export type Language = 'en' | 'de';

export type LineForLater = {
  until: Time;
};

/** What ended with a manager, and what they may have seen that goes on working: whoever remains can make it anew. */
export type ManagerRemoved = {
  /** The programs that publish to the account with a token that this manager made, by name. */
  sources: Array<string>;
  /** The tiles that have an address to which others push. */
  pushAddresses: Array<string>;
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
  workspaceMode?: WorkspaceMode;
  terms?: TermsToAccept;
};

/** What somebody chooses: their time zone, their language or both. */
export type MyChoice = {
  timezone?: string;
  language?: Language;
  /** The language is a page's guess from the browser, which never takes the place of what somebody chose. */
  ifNone?: boolean;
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
  places: Places;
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

/** The workspaces that the server has room for. */
export type Places = {
  total: number;
  used: number;
  /** By invitations that are open. */
  held: number;
  left: number;
};

/** A value that `where` can compare with: no list and no object. */
export type PlainValue = string | number | boolean | null;

/** Which line somebody pressed something at. */
export type PressedLine = {
  widget: string;
  text: string;
};

/** Where the page goes, for the person to sign in there. */
export type ProviderPage = {
  url: string;
};

export type ProviderSignIn = {
  purpose: 'signin';
  /** The code of the invitation whose page they are on. */
  invite?: string;
};

/** Who may have an account: `REGISTRATION`. */
export type Registration = 'invite' | 'open' | 'closed';

/** What is known of a link before a password is set with it. */
export type ResetLink = {
  valid: boolean;
  /** The account that it is for. */
  handle: string | null;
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

/** Who gets a workspace that the server makes. */
export type ServerWorkspaceMode = 'provisioned' | 'byo' | 'hybrid';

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
  telegram?: true;
  /** It has terms of use, which whoever makes an account accepts. */
  terms?: true;
  /** It turns speech into words. */
  voice?: true;
  /** The identity providers that one can sign in with, in the order in which the page offers them. */
  providers?: Array<IdentityProvider>;
};

export type SleepState = 'awake' | 'falling_asleep' | 'asleep' | 'waking';

/** What somebody sends who has an account deleted: that they mean it, and what goes with it. */
export type SureToDelete = {
  /** The handle, typed again. */
  handle: string;
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
  /** The page accounts that nobody else manages. */
  pageAccounts?: Array<string>;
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

/** The body of a route that takes nothing but their password, if the server wants it. */
export type WithPassword = {
  /** A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it. */
  password?: string;
};

/** The persons who did not accept the terms of use. */
export type WithoutTerms = {
  count: number;
  /** The first of them, by their handles. */
  people: Array<AccountUser>;
};

/** Where an account's board lives. */
export type WorkspaceMode = 'hub' | 'provisioned' | 'byo';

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
};

export type WorkspaceSetupState = 'queued' | 'making' | 'ready' | 'failed' | 'none' | 'starting';

export interface Routes {
  'GET /api/admin/accounts': { answer: AdminAccounts };
  'DELETE /api/admin/accounts/{handle}': { body: SureToDelete; answer: AccountsDeleted };
  'PUT /api/admin/accounts/{handle}/builder': { body: BuilderSwitch; answer: AdminAccounts };
  'GET /api/admin/accounts/{handle}/deletion': { answer: AccountDeletion };
  'POST /api/admin/invitations': { body: InvitationNote; answer: NewInvitation };
  'DELETE /api/admin/invitations/{id}': { answer: OneInvitation };
  'GET /api/admin/new-accounts': { answer: NewAccounts };
  'PUT /api/admin/new-accounts': { body: BuilderForNew; answer: NewAccounts };
  'DELETE /api/admin/workspace-removals/{handle}': { answer: AdminAccounts };
  'DELETE /api/arranged': { answer: ArrangedDropped };
  'POST /api/codes': { body: CodeWanted; answer: CodeStarted };
  'DELETE /api/codes/current': { answer: Done };
  'GET /api/codes/current': { answer: CodeCurrent };
  'POST /api/codes/current/resend': { answer: CodeResent };
  'POST /api/codes/current/verify': { body: CodeTyped; answer: CodeVerified };
  'GET /api/imprint': { answer: OperatorText };
  'GET /api/invites/{code}': { answer: InvitationLink };
  'POST /api/invites/{code}/accept': { body: NewAccount; answer: Me };
  'DELETE /api/me': { body: SureToDelete; answer: AccountDeleted };
  'GET /api/me': { answer: Me };
  'PUT /api/me': { body: MyChoice; answer: Me };
  'POST /api/me/address': { body: NewAddress; answer: AddressStarted };
  'POST /api/me/address/resend': { answer: CodeResent };
  'POST /api/me/address/verify': { body: CodeTyped; answer: AddressProven };
  'POST /api/me/confirm/{provider}': { body: ConfirmReturn; answer: ProviderPage };
  'GET /api/me/identities': { answer: Identities };
  'DELETE /api/me/identities/{id}': { answer: Done };
  'POST /api/me/identities/{id}': { body: WithPassword; answer: ProviderPage };
  'POST /api/me/terms': { body: TermsAccepted; answer: Me };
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
  'GET /api/page-accounts': { answer: PageAccounts };
  'POST /api/page-accounts': { body: NewPageAccount; answer: PageAccount };
  'DELETE /api/page-accounts/{handle}': { body: SureToDelete; answer: AccountDeleted };
  'PATCH /api/page-accounts/{handle}': { body: PageAccountName; answer: PageAccount };
  'DELETE /api/page-accounts/{handle}/managers/{person}': { answer: PageAccountWithoutManager };
  'PUT /api/page-accounts/{handle}/managers/{person}': { answer: PageAccount };
  'GET /api/passkeys': { answer: Passkeys };
  'POST /api/passkeys': { body: NewPasskey; answer: OnePasskey };
  'POST /api/passkeys/registration': { body: WithPassword; answer: PasskeyWanted };
  'DELETE /api/passkeys/{id}': { answer: Done };
  'PATCH /api/passkeys/{id}': { body: PasskeyName; answer: OnePasskey };
  'POST /api/password-reset': { body: NewPassword; answer: Me };
  'GET /api/password-resets/{code}': { answer: ResetLink };
  'POST /api/password-resets/{code}': { body: NewPassword; answer: Me };
  'GET /api/privacy': { answer: OperatorText };
  'GET /api/routines': { answer: Routines };
  'POST /api/routines': { body: RoutineInput; answer: Routine };
  'DELETE /api/routines/{id}': { answer: Done };
  'PATCH /api/routines/{id}': { body: RoutineWanted; answer: Routine };
  'DELETE /api/routines/{id}/change': { answer: Routine };
  'POST /api/routines/{id}/run': { answer: RoutineBegun };
  'GET /api/rules': { answer: FitRules };
  'DELETE /api/rules/{id}': { answer: Nothing };
  'PATCH /api/rules/{id}': { body: FitPress; answer: FitRuleInfo };
  'DELETE /api/session': { answer: Done };
  'POST /api/session': { body: Credentials; answer: Me };
  'DELETE /api/session/act-as': { answer: Me };
  'POST /api/session/act-as': { body: ActAs; answer: Me };
  'POST /api/signin/oidc/{provider}': { body: ProviderSignIn; answer: ProviderPage };
  'GET /api/signin/options': { answer: SigninOptions };
  'POST /api/signin/passkey': { body: PasskeyAnswer; answer: Me };
  'POST /api/signin/passkey/options': { answer: PasskeyAsked };
  'POST /api/signup': { body: NewAccount; answer: Me };
  'GET /api/signup/handle': { query: HandleTyped; answer: HandleCheck };
  'GET /api/signup/identity': { answer: IdentityWaiting };
  'GET /api/terms': { answer: Terms };
  'DELETE /api/tile-phone/{tile}': { answer: TileOnPhone };
  'PUT /api/tile-phone/{tile}': { answer: TileOnPhone };
}
