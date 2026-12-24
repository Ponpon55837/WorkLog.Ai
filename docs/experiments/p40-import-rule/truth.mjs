// Computers that edit and import through the product, and the truth: which edit of a person each cell shows.
//
// For each content column of a row on each computer: the set of edits that wrote the value there (`by`). An edit's
// parents are the edits its author saw in that cell. Everything comes from the operations and from comparing values in
// JavaScript before and after; no vector, verdict, trigger or rule is read. A value neither side had, or one an import
// wrote itself, is nobody's edit. The only thing asked of an import is the set of rows it lists.
//
//   lost here     the cell showed edit e, now shows another value, and nobody who saw e wrote that value
//   not taken     the file shows an edit e that nobody here saw, and the cell does not show it afterwards
// Either is a fault unless the row is listed by this very import. "told": every edit lost was in a row some computer
// listed before; those are counted apart, not excused.
import { content, history, versions } from "./lab.mjs";
import { importFile } from "./rule.mjs";

const { contentColumns, CLEARED, CLEARED_PAIR } = content;
const { contentsOf, exported } = versions;
const tableOf = (key) => key.slice(0, key.indexOf(" "));
const REFERS = { session_id: "sessions", last_confirmed_session_id: "sessions", last_confirmed_at: "sessions", knowledge_id: "knowledge", review_request_id: "agent_review_requests" };
const cellsOf = (contents) => new Map([...contents].map(([key, text]) => [key, JSON.parse(text)]));
const union = (...sets) => new Set(sets.flatMap((set) => [...set]));
/** The product as it is, for what happened before the upgrade. */
function byTime(machine, file) {
  const result = machine.store.importProjectData({ bundle: file.bundle, strategy: "newer-wins" });
  return { result, listed: new Map(), rounds: 0, walked: [] };
}
const NOBODY = { by: new Set(), over: new Set() };

export class World extends history.World {
  /** `options` go to every import: strategy, rule, off, wrong. `pick`: a person's answers to what the preview lists. */
  constructor(name, count, { skew = 0, ...options } = {}) {
    super(name, count, "compared", { skew });
    Object.assign(this, { options, edits: [], told: new Set(), faults: [], lists: [], chosen: 0, rounds: 0, walked: [], removed: 0 });
    for (const machine of this.machines) machine.facts = new Map();
  }

  edit(machine, run, { deletes = false } = {}) {
    const before = cellsOf(contentsOf(machine.store.db));
    // The clock of the last round's world, without its truth.
    const result = super.edit(machine, run, { deletes });
    for (const [key, now] of cellsOf(contentsOf(machine.store.db))) {
      const was = before.get(key);
      const facts = machine.facts.get(key) ?? now.map(() => NOBODY);
      machine.facts.set(key, now.map((value, at) => {
        if (was && was[at] === value) return facts[at];
        // What a permanent deletion empties in a row that stays is no edit of it.
        if (was && deletes) return facts[at];
        this.edits.push(union(facts[at].by, facts[at].over));
        return { by: new Set([this.edits.length - 1]), over: new Set() };
      }));
    }
    return result;
  }

  export(machine) {
    const file = { ...exported(machine), from: machine.name, contents: contentsOf(machine.store.db), facts: new Map(machine.facts) };
    file.heads = new Map();
    return file;
  }

  /** The edits of `wanted` that no edit of `shown` was made on top of. */
  unseen(wanted, shown) {
    const past = new Set();
    const open = [...shown];
    while (open.length > 0) {
      const edit = open.pop();
      if (past.has(edit)) continue;
      past.add(edit);
      open.push(...this.edits[edit]);
    }
    return [...wanted].filter((edit) => !past.has(edit));
  }

  import(machine, file, answers) {
    const { db } = machine.store;
    const before = cellsOf(contentsOf(db));
    this.tick(machine);
    this.imports += 1;
    const { pick, asProduct, ...options } = this.options;
    const choices = answers ?? (pick ? pick(importFile(machine, file, { ...options, dry: true }).listed) : new Map());
    this.chosen += choices.size;
    const outcome = asProduct ? byTime(machine, file) : importFile(machine, file, { ...options, choices });
    const { listed } = outcome;
    this.rounds = Math.max(this.rounds, outcome.rounds);
    this.walked.push(...outcome.walked);
    const after = cellsOf(contentsOf(db));
    const sentCells = cellsOf(file.contents);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const [was, sent, now] = [before.get(key), sentCells.get(key), after.get(key)];
      const table = tableOf(key);
      const ours = machine.facts.get(key);
      const theirs = file.facts.get(key);
      if (!now) {
        // Which decisions and items a Session has goes with the Session.
        this.removed += 1;
        machine.facts.delete(key);
        continue;
      }
      const picked = choices.has(key) && was && sent && !listed.has(key);
      const columns = contentColumns(table);
      const refers = [...(CLEARED[table] ?? []), ...(CLEARED_PAIR[table] ?? [])];
      const lost = [];
      machine.facts.set(key, now.map((value, at) => {
        const mine = ours?.[at] ?? NOBODY;
        const other = theirs?.[at] ?? NOBODY;
        if (picked && was[at] !== sent[at]) {
          if (value !== (choices.get(key) === "file" ? sent[at] : was[at])) lost.push(["the choice was not done", columns[at], []]);
          this.edits.push(union(mine.by, mine.over, other.by, other.over));
          return { by: new Set([this.edits.length - 1]), over: new Set() };
        }
        const emptied = refers.includes(columns[at]) && !value && sent && this.lacks(db, table, columns, sent, at);
        if (was && value !== was[at]) {
          const gone = this.unseen(mine.by, sent && value === sent[at] ? other.by : []);
          if (gone.length > 0 && !(emptied && this.unseen(mine.by, other.by).length === 0)) lost.push(["lost here", columns[at], gone]);
        }
        if (sent && value !== sent[at] && !emptied) {
          const gone = this.unseen(other.by, union(mine.by, mine.over));
          if (gone.length > 0) lost.push(["not taken", columns[at], gone]);
        }
        if (!sent) return was && value !== was[at] ? { by: new Set(), over: union(mine.by, mine.over) } : mine;
        if (emptied) return other;
        if (was && was[at] === sent[at] && value === was[at]) return { by: union(mine.by, other.by), over: union(mine.over, other.over) };
        if (value === sent[at]) return other;
        if (was && value === was[at]) return mine;
        return { by: new Set(), over: union(mine.by, mine.over, other.by, other.over) };
      }));
      if (listed.has(key)) {
        this.lists.push({ at: `${file.from}->${machine.name}`, key, ...listed.get(key), needless: lost.length === 0 });
        for (const [, , gone] of lost) for (const edit of gone) this.told.add(edit);
        for (const cell of [...(ours ?? []), ...(theirs ?? [])]) if (lost.length > 0) for (const edit of cell.by) this.told.add(edit);
      } else
        for (const [kind, column, gone] of lost)
          this.faults.push({ kind, at: `${file.from}->${machine.name}`, key, column, told: gone.length > 0 && gone.every((edit) => this.told.has(edit)) });
    }
    machine.listed = listed;
    machine.outcome = outcome;
    return listed;
  }

  preview(machine, file) {
    return importFile(machine, file, { ...this.options, dry: true }).listed;
  }

  /** Whether the row an emptied reference named is not on this computer: read from the tables, not from the import. */
  lacks(db, table, columns, sent, at) {
    const name = columns[at] === "last_confirmed_at" ? "last_confirmed_session_id" : columns[at];
    const id = sent[columns.indexOf(name)];
    return typeof id === "string" && !db.prepare(`SELECT 1 FROM ${REFERS[name]} WHERE id = ?`).get(id);
  }

  /** Moves the clock as the last round's world does before an operation; that world keeps it to itself. */
  tick(machine) {
    super.edit(machine, () => undefined);
  }

  /** Rows that are active behind an active replacement: the product leaves one version of a rule active. */
  twoActive() {
    return this.machines.map(({ store }) =>
      store.db.prepare(`WITH RECURSIVE behind(head, id) AS (
          SELECT id, supersedes_id FROM knowledge WHERE status = 'active' AND supersedes_id IS NOT NULL
          UNION SELECT b.head, k.supersedes_id FROM behind b JOIN knowledge k ON k.id = b.id WHERE k.supersedes_id IS NOT NULL)
        SELECT COUNT(DISTINCT k.id) AS n FROM behind b JOIN knowledge k ON k.id = b.id WHERE k.status = 'active'`).get().n,
    );
  }

  /** One flat record of a finished history. */
  report() {
    const { rounds, listed } = this.settle();
    const { columns, ...end } = this.compare(listed);
    const names = [...columns.keys()].filter((name) => !/^knowledge_pages\.(covered|checked|reviewed)_through_/.test(name));
    const kinds = (list) => list.reduce((all, { why }) => ({ ...all, [why]: (all[why] ?? 0) + 1 }), {});
    return {
      rounds,
      imports: this.imports,
      faults: this.faults,
      silent: this.faults.filter(({ told }) => !told).length,
      later: this.faults.filter(({ told }) => told).length,
      end,
      columns: names,
      twoActive: this.twoActive().reduce((n, each) => n + each, 0),
      listed: kinds(this.lists),
      needless: this.lists.filter(({ needless }) => needless).length,
      blockRounds: this.rounds,
      chosen: this.chosen,
      walked: this.walked,
      lastLists: [...listed.values()].reduce((n, each) => n + each.size, 0),
    };
  }
}
