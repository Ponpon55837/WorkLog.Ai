/** The fixed cases and the random histories; both take the model as a parameter, so a wrong version runs the same checks. */
import assert from "node:assert/strict";
import { URLSearchParams } from "node:url";
import { daysBefore, rangeOf, sessionsOf } from "./truth.mjs";

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** A Storage that can refuse (`quota`), drop a write without a word (`silent`) or be blocked as a whole (`blocked`). */
export class FakeStorage {
  constructor(entries = []) {
    this.map = new Map(entries);
    this.mode = "ok";
  }
  #guard() {
    if (this.mode === "blocked") throw new Error("SecurityError");
  }
  get length() {
    this.#guard();
    return this.map.size;
  }
  key(index) {
    this.#guard();
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key) {
    this.#guard();
    return this.map.get(key) ?? null;
  }
  setItem(key, value) {
    this.#guard();
    if (this.mode === "quota") throw new Error("QuotaExceededError");
    if (this.mode !== "silent") this.map.set(key, String(value));
  }
  removeItem(key) {
    this.#guard();
    if (this.mode !== "silent") this.map.delete(key);
  }
}

const NONE = { q: "", project: "", agent: "", voided: "exclude" };
const parse = (address) => Object.fromEntries(new URLSearchParams(address));

/** @type {Array<[string, (model: typeof import("./model.mjs")) => void]>} */
export const CASES = [
  [
    "the issue's table: same range on day one, only the relative view moves on day two",
    (m) => {
      const screen = { project: "p1", agent: "codex", from: "2026-11-12", to: "2026-11-18" };
      const fixed = m.addressFor(screen, "fixed", "2026-11-18");
      const last7 = m.addressFor(screen, "last7", "2026-11-18");
      assert.deepEqual(m.requestOf(parse(fixed), "2026-11-18"), m.requestOf(parse(last7), "2026-11-18"));
      const next = [fixed, last7].map((address) => m.requestOf(parse(address), "2026-11-19"));
      assert.deepEqual(next, [
        { project: "p1", agent: "codex", from: "2026-11-12", to: "2026-11-18" },
        { project: "p1", agent: "codex", from: "2026-11-13", to: "2026-11-19" },
      ]);
    },
  ],
  [
    "month, year and leap-day ends",
    (m) => {
      for (const [today, from] of [
        ["2026-12-01", "2026-11-25"],
        ["2027-01-03", "2026-12-28"],
        ["2028-03-01", "2028-02-24"],
        ["2027-03-01", "2027-02-23"],
      ])
        assert.deepEqual(m.requestOf({ from: "today-6", to: "today" }, today), { from, to: today });
    },
  ],
  [
    "a day is a calendar day where a clock change makes it 23 or 25 hours long",
    (m) => {
      const zone = process.env.TZ;
      try {
        for (const [name, today] of [
          ["America/New_York", "2026-11-02"],
          ["America/New_York", "2026-03-09"],
          ["America/Santiago", "2026-09-07"],
          ["Pacific/Kiritimati", "2026-01-03"],
          ["Pacific/Pago_Pago", "2026-01-03"],
        ]) {
          process.env.TZ = name;
          assert.equal(m.resolveDay("today-6", today), daysBefore(today, 6), name);
          assert.equal(m.resolveDay("today-1", today), daysBefore(today, 1), name);
        }
      } finally {
        if (zone === undefined) delete process.env.TZ;
        else process.env.TZ = zone;
      }
    },
  ],
  [
    "a range picked by hand that equals the preset is stored as chosen",
    (m) =>
      assert.equal(
        m.addressFor({ from: "2026-11-12", to: "2026-11-18" }, "fixed", "2026-11-18"),
        "from=2026-11-12&to=2026-11-18",
      ),
  ],
  [
    "fixing a relative screen stores the days on screen",
    (m) =>
      assert.equal(
        m.addressFor({ from: "today-6", to: "today" }, "fixed", "2026-11-18"),
        "from=2026-11-12&to=2026-11-18",
      ),
  ],
  [
    "any date stores no day, whatever is on screen",
    (m) => assert.equal(m.addressFor({ q: "x", from: "2026-11-12", to: "2026-11-18" }, "any", "2026-11-18"), "q=x"),
  ],
  [
    "a day that is neither form reaches the API as it is, never as no bound",
    (m) => {
      for (const text of ["today-", "today-0", "today+1", "today-1000", "today-6d", "yesterday", "abc"])
        assert.deepEqual(m.requestOf({ from: text }, "2026-11-18"), { from: text });
    },
  ],
  [
    "opening replaces every filter, starts at page 1 and keeps the other tab and the page size",
    (m) =>
      assert.deepEqual(
        m.openedQuery(
          { q: "old", agent: "codex", voided: "only", from: "2026-01-01", page: "4", size: "50", itemProject: "p9" },
          "project=p1",
        ),
        { size: "50", itemProject: "p9", project: "p1" },
      ),
  ],
  [
    "a project that is gone or not tracked is named, and its filter stays",
    (m) => {
      const projects = [
        { id: "p1", status: "tracked" },
        { id: "p2", status: "paused" },
      ];
      assert.equal(m.projectProblem("p1", projects), undefined);
      assert.equal(m.projectProblem("p2", projects), "not_tracked");
      assert.equal(m.projectProblem("p3", projects), "missing");
      assert.equal(m.projectProblem("p3", undefined), undefined);
      assert.equal(m.projectProblem("", projects), undefined);
      assert.deepEqual(m.requestOf(m.openedQuery({}, "project=p3"), "2026-11-18"), { project: "p3" });
    },
  ],
  [
    "a save the storage refuses or drops is reported and is not in the list",
    (m) => {
      for (const mode of ["quota", "silent", "blocked"]) {
        const storage = new FakeStorage();
        storage.mode = mode;
        assert.equal(m.saveView(storage, "Daily", "q=x"), "failed", mode);
        storage.mode = "ok";
        assert.deepEqual(m.readViews(storage), []);
      }
    },
  ],
  [
    "a blocked storage reads as unavailable, not as no views",
    (m) => {
      const storage = new FakeStorage();
      storage.mode = "blocked";
      assert.equal(m.readViews(storage), undefined);
    },
  ],
  [
    "a rename that cannot be stored keeps the view under its old name",
    (m) => {
      const storage = new FakeStorage();
      m.saveView(storage, "Daily", "q=x");
      storage.mode = "quota";
      assert.equal(m.renameView(storage, "Daily", "Weekly"), "failed");
      storage.mode = "ok";
      assert.deepEqual(m.readViews(storage), [{ name: "Daily", address: "q=x" }]);
    },
  ],
  [
    "a name in use is asked about on save and refused on rename",
    (m) => {
      const storage = new FakeStorage();
      m.saveView(storage, "A", "q=a");
      m.saveView(storage, "B", "q=b");
      assert.equal(m.saveView(storage, " A ", "q=new"), "exists");
      assert.equal(m.renameView(storage, "B", "A"), "exists");
      assert.deepEqual(m.readViews(storage), [
        { name: "A", address: "q=a" },
        { name: "B", address: "q=b" },
      ]);
      assert.equal(m.saveView(storage, "A", "q=new", { replace: true }), "saved");
      assert.equal(m.readViews(storage)[0].address, "q=new");
    },
  ],
  [
    "other settings of this browser are never listed or changed",
    (m) => {
      const storage = new FakeStorage([["work-intelligence:theme", "dark"]]);
      m.saveView(storage, "A", "q=a");
      m.removeView(storage, "A");
      assert.deepEqual(m.readViews(storage), []);
      assert.equal(storage.getItem("work-intelligence:theme"), "dark");
    },
  ],
  [
    "names: empty and over 80 characters are refused, two spellings of one name are one view",
    (m) => {
      const storage = new FakeStorage();
      assert.equal(m.saveView(storage, "  ", "q=a"), "invalid_name");
      assert.equal(m.saveView(storage, "字".repeat(81), "q=a"), "invalid_name");
      assert.equal(m.saveView(storage, "字".repeat(80), "q=a"), "saved");
      assert.equal(m.saveView(storage, "Caf\u00e9", "q=a"), "saved");
      assert.equal(m.saveView(storage, "Cafe\u0301", "q=b"), "exists");
    },
  ],
  [
    "the mark follows the filters: order does not matter, a changed one takes the mark away, fixed is not relative",
    (m) => {
      const views = [
        { name: "Fixed", address: "from=2026-11-12&to=2026-11-18" },
        { name: "Rolling", address: "from=today-6&to=today" },
      ];
      assert.deepEqual(m.matchingViews(views, { to: "today", from: "today-6", voided: "exclude", page: "3" }), [
        "Rolling",
      ]);
      assert.deepEqual(m.matchingViews(views, { to: "2026-11-18", from: "2026-11-12" }), ["Fixed"]);
      assert.deepEqual(m.matchingViews(views, { to: "today", from: "today-6", agent: "codex" }), []);
    },
  ],
];

const pick = (random, items) => items[Math.floor(random() * items.length)];

function dayAfter(day) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

const intentOf = (from, to) => (from || to ? { kind: "fixed", from, to } : { kind: "any" });
const meaning = (filter, intent) =>
  JSON.stringify([
    filter.q,
    filter.project,
    filter.agent,
    filter.voided,
    intent.kind,
    intent.from ?? "",
    intent.to ?? "",
  ]);

/**
 * One random history. The truth keeps what the person meant (filters and a date intent per name); the model keeps an
 * address and a storage. After every step both must give the same views, mark, page, range and Sessions.
 */
export function runHistory(model, seed, steps = 60) {
  const random = mulberry32(seed);
  const starts = ["2026-02-24", "2028-02-25", "2026-11-28", "2026-12-28", "2026-03-06", "2026-10-30"];
  let today = pick(random, starts);
  const world = {
    projects: ["p1", "p2", "p3"].map((id) => ({ id, status: "tracked" })),
    sessions: [],
  };
  const addSessions = () => {
    for (let index = 0; index < 4; index += 1)
      world.sessions.unshift({
        id: `s${world.sessions.length}`,
        project: pick(random, ["p1", "p2", "p3"]),
        agent: pick(random, ["codex", "claude"]),
        title: pick(random, ["release notes", "graph fix", "release graph"]),
        voided: random() < 0.2,
        day: daysBefore(today, Math.floor(random() * 12)),
      });
  };
  for (let index = 0; index < 6; index += 1) addSessions();

  const storage = new FakeStorage([["work-intelligence:theme", "dark"]]);
  let query = { size: "50", itemProject: "p2" };
  let filter = { ...NONE };
  let intent = { kind: "any" };
  let page = 1;
  /** @type {Map<string, { filter: typeof NONE, intent: any }>} */
  const meant = new Map();
  const names = ["Daily", "Release", "收工"];
  const log = [];

  function compare() {
    const where = `seed ${seed}: ${log.slice(-6).join(" > ")}`;
    const mode = storage.mode;
    storage.mode = "ok";
    const views = model.readViews(storage);
    storage.mode = mode;
    assert.deepEqual(
      views.map((view) => view.name),
      [...meant.keys()].sort((a, b) => (a < b ? -1 : 1)),
      where,
    );
    assert.deepEqual(
      model.matchingViews(views, query),
      [...meant].flatMap(([name, view]) =>
        meaning(view.filter, view.intent) === meaning(filter, intent) ? [name] : [],
      ).sort((a, b) => (a < b ? -1 : 1)),
      where,
    );
    const request = model.requestOf(query, today);
    const range = { from: request.from ?? "", to: request.to ?? "" };
    assert.deepEqual(range, rangeOf(intent, today), where);
    const asked = {
      q: request.q ?? "",
      project: request.project ?? "",
      agent: request.agent ?? "",
      voided: request.voided ?? "exclude",
    };
    assert.deepEqual(sessionsOf(world, asked, range), sessionsOf(world, filter, rangeOf(intent, today)), where);
    assert.equal(Number(query.page ?? 1), page, where);
    assert.equal(query.size, "50", where);
    assert.equal(query.itemProject, "p2", where);
    const known = world.projects.find((project) => project.id === filter.project);
    const problem = !filter.project ? undefined : !known ? "missing" : known.status === "tracked" ? undefined : "not_tracked";
    assert.equal(model.projectProblem(query.project ?? "", world.projects), problem, where);
  }

  const setQuery = (changes) => {
    query = Object.fromEntries(Object.entries({ ...query, ...changes }).filter(([, value]) => value));
  };
  const operations = {
    filter() {
      const key = pick(random, ["q", "project", "agent", "voided"]);
      const value = pick(random, {
        q: ["", "release", "graph"],
        project: ["", "p1", "p2", "p3"],
        agent: ["", "codex", "claude"],
        voided: ["exclude", "include", "only"],
      }[key]);
      filter = { ...filter, [key]: value };
      page = 1;
      setQuery({ [key]: value, page: "" });
    },
    range() {
      const preset = random() < 0.5;
      const [from, to] = preset
        ? [daysBefore(today, 6), today]
        : pick(random, [
            ["", ""],
            [daysBefore(today, 3), ""],
            ["", daysBefore(today, 2)],
            [daysBefore(today, 9), daysBefore(today, 1)],
          ]);
      intent = intentOf(from, to);
      page = 1;
      setQuery({ from, to, page: "" });
    },
    page() {
      page = 1 + Math.floor(random() * 4);
      setQuery({ page: page === 1 ? "" : String(page) });
    },
    save() {
      const name = pick(random, names);
      const mode = pick(random, ["fixed", "last7", "any"]);
      const replace = random() < 0.4;
      const outcome = model.saveView(storage, name, model.addressFor(query, mode, today), { replace });
      const refused = storage.mode !== "ok";
      const exists = meant.has(name) && !replace;
      const range = rangeOf(intent, today);
      const next = { filter, intent: mode === "fixed" ? intentOf(range.from, range.to) : { kind: mode } };
      const same = meant.has(name) && meaning(meant.get(name).filter, meant.get(name).intent) === meaning(next.filter, next.intent);
      const expected =
        storage.mode === "blocked"
          ? "failed"
          : exists
            ? "exists"
            : refused && !(storage.mode === "silent" && same)
              ? "failed"
              : "saved";
      assert.equal(outcome, expected, `seed ${seed}: save ${name} ${mode} in ${storage.mode}`);
      if (outcome === "saved") meant.set(name, next);
    },
    open() {
      const name = pick(random, names);
      if (!meant.has(name) || storage.mode === "blocked") return;
      const view = model.readViews(storage).find((item) => item.name === name);
      query = model.openedQuery(query, view.address);
      ({ filter, intent } = meant.get(name));
      page = 1;
    },
    rename() {
      const [from, to] = [pick(random, names), pick(random, names)];
      if (!meant.has(from)) return;
      const outcome = model.renameView(storage, from, to);
      const expected =
        from === to ? "saved" : storage.mode === "blocked" ? "failed" : meant.has(to) ? "exists" : storage.mode === "ok" ? "saved" : "failed";
      assert.equal(outcome, expected, `seed ${seed}: rename ${from} to ${to} in ${storage.mode}`);
      if (outcome === "saved" && from !== to) {
        meant.set(to, meant.get(from));
        meant.delete(from);
      }
    },
    remove() {
      const name = pick(random, names);
      const outcome = model.removeView(storage, name);
      const kept = storage.mode === "blocked" || (storage.mode === "silent" && meant.has(name));
      assert.equal(outcome, kept ? "failed" : "removed", `seed ${seed}: remove ${name} in ${storage.mode}`);
      if (!kept) meant.delete(name);
    },
    day() {
      for (let count = 1 + Math.floor(random() * 3); count > 0; count -= 1) today = dayAfter(today);
      addSessions();
    },
    project() {
      const id = pick(random, ["p1", "p2", "p3"]);
      const known = world.projects.find((project) => project.id === id);
      if (!known) world.projects.push({ id, status: "tracked" });
      else if (random() < 0.4) world.projects = world.projects.filter((project) => project !== known);
      else known.status = known.status === "tracked" ? "paused" : "tracked";
    },
    storage() {
      storage.mode = storage.mode === "ok" ? pick(random, ["quota", "silent", "blocked"]) : "ok";
    },
  };
  const order = ["filter", "filter", "range", "range", "page", "save", "save", "save", "open", "open", "open", "rename", "remove", "day", "day", "project", "storage"];
  compare();
  for (let step = 0; step < steps; step += 1) {
    const name = pick(random, order);
    log.push(name);
    operations[name]();
    compare();
  }
  return steps;
}

/** Samoa went from 29 to 31 December 2011: a day its clocks never showed, which no Session can be in. */
function neverHappened(day) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date).getDate() !== date;
}

/** Every day of 1999 to 2100 in zones with clock changes at midnight, across the date line and far from UTC. */
export function sweepDays(model) {
  const zone = process.env.TZ;
  let compared = 0;
  let skippedDays = 0;
  try {
    for (const name of ["Asia/Taipei", "America/New_York", "America/Santiago", "Africa/Cairo", "Pacific/Apia", "UTC"]) {
      process.env.TZ = name;
      const window = [];
      for (let day = "1999-01-01"; day < "2101-01-01"; day = dayAfter(day)) {
        window.push(day);
        if (window.length > 7) window.shift();
        if (window.length < 7) continue;
        const start = neverHappened(window[0]) ? window[1] : window[0];
        if (start !== window[0]) skippedDays += 1;
        assert.equal(model.resolveDay("today-6", day), start, `${name} ${day}`);
        compared += 1;
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  return { compared, skippedDays };
}
