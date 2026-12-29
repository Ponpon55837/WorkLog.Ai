// Random histories of three computers that share a project and two keys, step by step against the rule (#659):
//
//   S(k) = the records made under k, here or elsewhere, and the permanently deleted ones
//   a call under k     the record it stored; a new one where S is empty; the only one, made here; else a question
//   a file             each record under its address, the text made knowing the one here whole with its diagrams,
//                      else the one here, no deleted one
//
// WI_IMPORT_KEY_STEPS sets how many steps are walked and WI_IMPORT_KEY_SEED where they begin.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionResult } from "../../packages/core/src/index.js";
import { randomFrom } from "../helpers/random-text.js";
import {
  bringIn,
  deleteForGood,
  exportOf,
  firstComputer,
  nextComputer,
  type Computer,
} from "../helpers/two-computers.js";

const STEPS = Number(process.env.WI_IMPORT_KEY_STEPS ?? 180);
const SEED = Number(process.env.WI_IMPORT_KEY_SEED ?? 1060);
const HISTORY = 60;
const KEYS = ["k1", "k2"];

interface Call {
  key: string;
  text: string;
  open: boolean;
}

interface Row {
  key: string;
  first: string | null;
  text: string;
  open: boolean;
  /** How many diagrams the finalize that wrote it had, and for which text. */
  diagrams: string[];
  /** How often each computer wrote the record: what a text was made knowing. */
  counts: ReadonlyMap<string, number>;
  /** The call this computer stored last in the record. */
  print?: string;
}

interface Model {
  rows: Map<string, Row>;
  /** The key each permanently deleted record was made under, by id. */
  deleted: Map<string, string>;
  /** The name it counts under: another one after its project was put back. */
  author: string;
}

const addressOf = (id: string) => `record:${id}`;
const madeUnder = (row: Row) => row.first ?? row.key;
const printOf = ({ text, open }: Call) => `${text} ${open}`;
/** A text says how many diagrams come with it: 0, 1 or 2. */
const diagramsOf = (text: string) =>
  Array.from({ length: Number(/\d+$/.exec(text)![0]) % 3 }, (_, index) => `${text} #${index}`);
const source = JSON.stringify({ version: 1, nodes: [{ id: "n", label: "Hive" }], edges: [] });

type Answer =
  | { is: "new" | "rewritten" | "repeated" | "differs" | "unconfirmed"; id?: string }
  | { is: "which_record"; total: number; deleted: number }
  | { is: "record_deleted" | "record_not_here" };

function toRecord(id: string, row: Row, call: Call): Answer {
  if (row.print === printOf(call)) return { is: "repeated", id };
  if (row.open) return { is: "rewritten", id };
  return { is: row.print === undefined ? "unconfirmed" : "differs", id };
}

function answerOf({ rows, deleted }: Model, call: Call): Answer {
  if (call.key.startsWith("record:")) {
    const id = call.key.slice("record:".length);
    const row = rows.get(id);
    if (row) return toRecord(id, row, call);
    return { is: deleted.has(id) ? "record_deleted" : "record_not_here" };
  }
  const under = [...rows].filter(([, row]) => madeUnder(row) === call.key);
  const repeated = under.find(([, row]) => row.print === printOf(call));
  if (repeated) return { is: "repeated", id: repeated[0] };
  const gone = [...deleted.values()].filter((key) => key === call.key).length;
  if (under.length === 0) return { is: gone === 0 ? "new" : "record_deleted" };
  const [[id, row]] = under as [[string, Row]];
  if (under.length === 1 && gone === 0 && row.key === call.key) return toRecord(id, row, call);
  return { is: "which_record", total: under.length, deleted: gone };
}

type Counts = Row["counts"];
const atMost = (left: Counts, right: Counts) => [...left].every(([author, count]) => count <= (right.get(author) ?? 0));
const joined = (left: Counts, right: Counts): Counts =>
  new Map([...left, ...right].map(([author]) => [author, Math.max(left.get(author) ?? 0, right.get(author) ?? 0)]));
const once = (counts: Counts, author: string): Counts => new Map(counts).set(author, (counts.get(author) ?? 0) + 1);

function takeFile(into: Model, file: ReadonlyMap<string, Row>): void {
  for (const [id, sent] of file) {
    if (into.deleted.has(id)) continue;
    const here = into.rows.get(id);
    const { text, open, diagrams, counts } = sent;
    if (!here) {
      into.rows.set(id, { key: addressOf(id), first: madeUnder(sent), text, open, diagrams, counts });
    } else if ((text === here.text && open === here.open) || atMost(here.counts, counts)) {
      into.rows.set(id, { ...here, text, open, diagrams, counts: joined(here.counts, counts) });
    }
  }
}

/** What the product answered, in the words of the model. */
function answered(result: FinalizeSessionResult, rows: Model["rows"]): Answer {
  if (result.outcome === "finalized") {
    const { id } = result.session;
    return { is: result.duplicate ? "repeated" : rows.has(id) ? "rewritten" : "new", id };
  }
  if (result.outcome !== "idempotency_conflict") throw new Error(JSON.stringify(result));
  const { cause, candidates, sessionId } = result;
  if (cause === "which_record") return { is: cause, total: candidates!.total, deleted: candidates!.deleted };
  if (cause === "record_deleted" || cause === "record_not_here") return { is: cause };
  return { is: cause === "unconfirmed" ? "unconfirmed" : "differs", id: sessionId! };
}

function stored(on: Computer) {
  const rows = on.f.db
    .prepare(
      `SELECT id, idempotency_key AS key, first_idempotency_key AS first, summary AS text,
              json_extract(verification_json, '$.status') = 'in_progress' AS open,
              (SELECT group_concat(title, '|') FROM (SELECT title FROM session_diagrams d WHERE d.session_id = s.id
                 ORDER BY title)) AS diagrams
         FROM sessions s WHERE project_id = ? AND id <> ? ORDER BY id`,
    )
    .all(on.id, on.shared) as Array<
    Record<"id" | "key" | "text", string> & { first: string; open: number; diagrams: string }
  >;
  return rows.map((row) => ({ ...row, open: row.open === 1, diagrams: row.diagrams?.split("|") ?? [] }));
}

const expected = ({ rows }: Model) =>
  [...rows]
    .map(([id, { key, first, text, open, diagrams }]) => ({ id, key, first, text, open, diagrams }))
    .sort((left, right) => (left.id < right.id ? -1 : 1));

function send(on: Computer, { key, text, open }: Call): FinalizeSessionResult {
  return on.f.store.finalizeSession({
    projectRoot: on.root,
    idempotencyKey: key,
    title: "Hive",
    summary: text,
    verification: { status: open ? "in_progress" : "passed" },
    diagrams: diagramsOf(text).map((title) => ({ kind: "architecture", formatVersion: 1, title, source })),
  });
}

/** One history: every step is done to the product and to the model, and what each holds is compared. */
function walk(seed: number, length: number, count: Map<string, number>): void {
  const random = randomFrom(seed);
  const pick = <T>(items: readonly T[]): T => items[random(items.length)]!;
  const a = firstComputer();
  const computers = [a, nextComputer(a), nextComputer(a)];
  const models: Model[] = computers.map((_, on) => ({ rows: new Map(), deleted: new Map(), author: `${on}` }));
  const calls: Array<Call & { on: number }> = [];
  const ids: string[] = [];
  const history: string[] = [];

  const call = (on: number, made: Call) => {
    const model = models[on]!;
    const answer = answerOf(model, made);
    const actual = answered(send(computers[on]!, made), model.rows);
    if (answer.is === "new" && "id" in actual) answer.id = actual.id!;
    expect(actual, history.join("\n")).toEqual(answer);
    count.set(answer.is, (count.get(answer.is) ?? 0) + 1);
    if (answer.is !== "new" && answer.is !== "rewritten") return;
    const { text, open } = made;
    const kept = model.rows.get(answer.id!) ?? { key: made.key, first: null, counts: new Map() };
    const counts = once(kept.counts, model.author);
    const written = { text, open, diagrams: diagramsOf(text), counts, print: printOf(made) };
    model.rows.set(answer.id!, { ...kept, ...written });
    if (answer.is === "new") ids.push(answer.id!);
  };

  const moves: Record<string, (on: number) => string | undefined> = {
    finalize: (on) => {
      const key = ids.length > 0 && random(10) < 3 ? addressOf(pick(ids)) : pick(KEYS);
      const made = { key, text: `Work ${calls.length}`, open: random(2) === 0 };
      calls.push({ ...made, on });
      history.push(`finalize on ${on} ${JSON.stringify(made)}`);
      call(on, made);
      return undefined;
    },
    resend: () => {
      if (calls.length === 0) return "none";
      const { on, ...made } = pick(calls.slice(-8));
      history.push(`resend on ${on} ${JSON.stringify(made)}`);
      call(on, made);
      return undefined;
    },
    update: (on) => {
      const model = models[on]!;
      const finished = [...model.rows].filter(([, row]) => !row.open);
      if (finished.length === 0) return "none";
      const [id, row] = pick(finished);
      const text = `Corrected ${history.length}`;
      history.push(`update ${id} on ${on}`);
      computers[on]!.f.store.updateSessionSummary({ sessionId: id, idempotencyKey: text, summary: text });
      model.rows.set(id, { ...row, text, counts: once(row.counts, model.author) });
      return undefined;
    },
    delete: (on) => {
      const { rows, deleted } = models[on]!;
      if (rows.size === 0) return "none";
      const id = pick([...rows.keys()]);
      history.push(`delete ${id} on ${on}`);
      deleteForGood(computers[on]!, id);
      deleted.set(id, madeUnder(rows.get(id)!));
      rows.delete(id);
      return undefined;
    },
    import: (on) => {
      const from = (on + 1 + random(2)) % 3;
      history.push(`import ${from} into ${on}`);
      bringIn(computers[on]!, exportOf(computers[from]!));
      takeFile(models[on]!, models[from]!.rows);
      return undefined;
    },
    "put back": (on) => {
      const from = (on + 1) % 3;
      const { f, id, root } = computers[on]!;
      history.push(`delete the project on ${on} and put it back from ${from}`);
      f.store.deleteProject(id, f.store.listProjects().find((project) => project.id === id)!.name);
      f.store.importProjectData({
        bundle: exportOf(computers[from]!),
        strategy: "newer-wins",
        takeBack: [id],
        remap: [{ from: computers[from]!.root, to: root }],
      });
      f.store.updateProject(id, { status: "tracked" });
      models[on]!.rows.clear();
      models[on]!.author += "+";
      takeFile(models[on]!, models[from]!.rows);
      return undefined;
    },
  };
  const weighted = [
    "finalize",
    "finalize",
    "finalize",
    "resend",
    "resend",
    "import",
    "import",
    "import",
    "update",
    "delete",
  ];
  for (let step = 0; step < length; step += 1) {
    vi.setSystemTime(Date.now() + 1000);
    const on = random(3);
    const name = random(50) === 0 ? "put back" : pick(weighted);
    if (moves[name]!(on) === undefined) count.set(name, (count.get(name) ?? 0) + 1);
    for (const [index, computer] of computers.entries())
      expect(stored(computer), `${index} after\n${history.join("\n")}`).toEqual(expected(models[index]!));
  }

  // As does a computer that takes the three files, in any order.
  for (const order of [
    [0, 1, 2],
    [2, 1, 0],
    [1, 0, 2],
  ]) {
    const last = nextComputer(a);
    const model: Model = { rows: new Map(), deleted: new Map(), author: "last" };
    for (const from of [0, ...order]) {
      bringIn(last, exportOf(computers[from]!));
      takeFile(model, models[from]!.rows);
    }
    expect(stored(last), `${order.join()} of\n${history.join("\n")}`).toEqual(expected(model));
  }
}

describe("random histories of three computers under two shared keys", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T00:00:00.000Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const count = new Map<string, number>();
  const histories = Array.from({ length: Math.ceil(STEPS / HISTORY) }, (_, index) => SEED + index * HISTORY);

  it.each(histories)("do what the rule says at every step (seed %i)", (seed) => walk(seed, HISTORY, count), 120_000);

  it("gave every answer of the rule", () => {
    if (process.env.WI_IMPORT_KEY_STEPS) console.log(JSON.stringify(Object.fromEntries([...count].sort())));
    const everyAnswer = [
      "new",
      "rewritten",
      "repeated",
      "differs",
      "which_record",
      "record_deleted",
      "record_not_here",
    ];
    expect(everyAnswer.filter((answer) => !count.has(answer))).toEqual([]);
  });
});
