// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.

export type ArrangedDropped = {
  /** There was an order for today. */
  dropped: boolean;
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

export type Done = {
  ok: boolean;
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
  'DELETE /api/tile-phone/{tile}': { answer: TileOnPhone };
  'PUT /api/tile-phone/{tile}': { answer: TileOnPhone };
}
