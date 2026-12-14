// What the pages do while a stage is active, at a set rate, whether or not the hub has answered
// what came before (as people do: nobody waits for a stranger's request to end):
//
// - the board's own work, `rate` actions per page and second, spread over the pages at random:
//   reading a tile's data (40 %), writing it (25 %), a visit to the tile the neighbour shares
//   (15 %), the query tile's query (10 %), a search by words (10 %);
// - `boardFactor` multiplies the reads, writes and visits only (the ramp raises them): a query and
//   a search are limited per account and minute by the hub, and raising them would measure those
//   limits instead of the hub;
// - chats: one page in ten starts one a minute, each from a page whose account's runner is
//   connected (at most one open per page).
//
// At most `maxInFlight` actions are under way at once; what would go beyond is counted as skipped
// and reported, as a sign that the benchmark, not the hub, set the pace.

const TICK_MS = 50;
const MIX = [
  ['readData', 0.4, true],
  ['writeData', 0.25, true],
  ['visitShared', 0.15, true],
  ['query', 0.1, false],
  ['search', 0.1, false],
];

export class Activity {
  /** @param {import('./page.mjs').StandInPage[]} pages */
  constructor(pages, { rate, boardFactor = 1, chatsPerPageMinute = 0.1, maxInFlight = 2000 }) {
    this.pages = pages.filter((p) => p.board);
    this.chatPages = this.pages.filter((p) => p.options.chat);
    this.rate = rate;
    this.boardFactor = boardFactor;
    this.chatsPerPageMinute = chatsPerPageMinute;
    this.maxInFlight = maxInFlight;
    this.inFlight = 0;
    this.skipped = 0;
    this.started = 0;
    this.owed = { board: 0, other: 0, chat: 0 };
    this.timer = null;
    this.pending = new Set();
  }

  #launch(work) {
    if (this.inFlight >= this.maxInFlight) {
      this.skipped += 1;
      return;
    }
    this.inFlight += 1;
    this.started += 1;
    const done = work().finally(() => {
      this.inFlight -= 1;
      this.pending.delete(done);
    });
    this.pending.add(done);
  }

  #tick() {
    const seconds = TICK_MS / 1000;
    const n = this.pages.length;
    if (n === 0) return;
    const boardShare = MIX.filter((m) => m[2]).reduce((sum, m) => sum + m[1], 0);
    this.owed.board += this.rate * this.boardFactor * boardShare * n * seconds;
    this.owed.other += this.rate * (1 - boardShare) * n * seconds;
    this.owed.chat += (this.chatsPerPageMinute * n * seconds) / 60;
    const pick = (board) => {
      const choices = MIX.filter((m) => m[2] === board);
      const total = choices.reduce((sum, m) => sum + m[1], 0);
      let r = Math.random() * total;
      for (const [action, weight] of choices) {
        r -= weight;
        if (r <= 0) return action;
      }
      return choices.at(-1)[0];
    };
    for (; this.owed.board >= 1; this.owed.board -= 1) {
      const page = this.pages[Math.floor(Math.random() * n)];
      const action = pick(true);
      this.#launch(() => page[action]());
    }
    for (; this.owed.other >= 1; this.owed.other -= 1) {
      const page = this.pages[Math.floor(Math.random() * n)];
      const action = pick(false);
      this.#launch(() => page[action]());
    }
    for (; this.owed.chat >= 1; this.owed.chat -= 1) {
      const free = this.chatPages.filter((p) => p.chatsOpen === 0);
      if (free.length === 0) continue;
      const page = free[Math.floor(Math.random() * free.length)];
      this.#launch(() => page.chat());
    }
  }

  start() {
    this.timer = setInterval(() => this.#tick(), TICK_MS);
  }

  /** Starts nothing more; `wait` also waits for what is under way. */
  async stop({ wait = false } = {}) {
    clearInterval(this.timer);
    this.timer = null;
    if (wait) await Promise.allSettled([...this.pending]);
  }
}
