/*
 * Random operations on the work of two computers: saves, edits of one part, a summary that goes bad, imports both ways and
 * the statement of the upgrade. After each one, an item or a decision left its list only where a list that can be read
 * says so:
 *
 *   listed(after) = list(side), the side whose summary stays
 *   none is deleted, and none is closed, by a step over a summary nobody can read
 */
import { expect, it } from "vitest";
import { standingOf, type ProjectDataImportPreview } from "../../packages/core/src/index.js";
import { addMissingListRows, LIST_MEMBERSHIP_SQL } from "../../packages/storage/src/schema-migrations.js";
import { isUnreadableSummary, summaryList } from "../../packages/storage/src/summary-lists.js";
import { carry, entryComputer, tick, workSummary, type Answered, type EntryComputer } from "./entry-computer.js";
import { choicesOf } from "./import-choices.js";
import { randomFrom } from "./random-text.js";

const STEPS = ["Paint", "Sand", "Ship", "Oil", "Hang", "Sweep"];
const DECISIONS = ["Use blue", "Keep C", "Two coats", "No nails"];
const DAMAGES = [
  "{",
  "7",
  "null",
  '"x"',
  "[]",
  '{"nextSteps":7}',
  '{"decisions":"x","nextSteps":["Paint"]}',
  '{"scope":[7]}',
];
const OPERATIONS = 7;

interface Line {
  id: string;
  text: string;
  status: string | null;
  on: boolean;
}
interface State {
  summary: string | null;
  items: Line[];
  decisions: Line[];
}

const rowsOf = (c: EntryComputer, sql: string, sessionId: string): Line[] =>
  (c.store.databaseHandle.prepare(sql).all(sessionId) as Answered[]).map(({ id, text, status, left }) => ({
    id,
    text,
    status,
    on: left === null,
  }));

function stateOf(c: EntryComputer, sessionId: string): State {
  const row = c.store.databaseHandle
    .prepare("SELECT work_summary_json AS text FROM sessions WHERE id = ?")
    .get(sessionId);
  return {
    summary: (row as Answered).text,
    items: rowsOf(
      c,
      "SELECT id, text, status, retired_at AS left FROM outstanding_items WHERE source_session_id = ? ORDER BY position, id",
      sessionId,
    ),
    decisions: rowsOf(
      c,
      "SELECT id, text, NULL AS status, retired_at AS left FROM session_decisions WHERE session_id = ? ORDER BY position, id",
      sessionId,
    ),
  };
}

const versionOf = (c: EntryComputer, sessionId: string): string =>
  (c.store.databaseHandle.prepare("SELECT vv FROM sessions WHERE id = ?").get(sessionId) as Answered).vv;

const LISTS = [
  ["items", "nextSteps"],
  ["decisions", "decisions"],
] as const;
const listed = (lines: readonly Line[]) => lines.filter(({ on }) => on).map(({ text }) => text);
/** The list of a side: its summary's, or its listed rows where nobody can read that. */
const listOf = (side: State, [rows, section]: (typeof LISTS)[number]) =>
  summaryList(side.summary, section) ?? listed(side[rows]);

/** None deleted; and none closed, unless `closedElsewhere` says that a person or a list did. */
function expectKept(before: State, after: State, closedElsewhere: ReadonlySet<string>): void {
  for (const [rows] of LISTS) {
    const now = new Map(after[rows].map((line) => [line.id, line]));
    for (const { id, text, status } of before[rows]) {
      expect(now.has(id), `${rows}: ${text} is deleted`).toBe(true);
      if (status === "pending" && !closedElsewhere.has(id))
        expect(now.get(id)!.status, `${rows}: ${text}`).toBe(status);
    }
  }
}

type Random = (bound: number) => number;
const some = (random: Random, from: readonly string[]) => from.filter(() => random(2) === 0);
const summaryOf = (random: Random) =>
  workSummary({ outcomes: ["Did it"], nextSteps: some(random, STEPS), decisions: some(random, DECISIONS) });

interface Step {
  c: EntryComputer;
  other: EntryComputer;
  id: string;
  random: Random;
  key: string;
}

const isUnreadable = (state: State) => isUnreadableSummary(state.summary);

/** An Agent's or a person's save; the outcome it answers. */
async function save({ c, id, random, key }: Step, mode: "replace" | "patch", sent: object): Promise<string> {
  if (random(2) === 0) {
    const input = { sessionId: id, idempotencyKey: key, mode, ...sent };
    return (await c.agent("work_update_session_work_summary", input)).outcome;
  }
  const { session } = await c.person("GET", `/sessions/${id}`);
  const answer = await c.person("PUT", `/sessions/${id}/edits`, {
    idempotencyKey: key,
    baseVersion: session.writeRevision,
    ...sent,
  });
  return answer.outcome ?? answer.error?.details?.outcome ?? answer.details?.outcome;
}

/** `c` takes the file of `other` in; where both sides changed a record, `take` is the side a person picks. */
async function importInto(c: EntryComputer, other: EntryComputer, take: "local" | "file"): Promise<void> {
  const bundle = await other.file();
  const asked = { bundle, remap: [{ from: other.root, to: c.root }], strategy: "newer-wins" };
  const choices = choicesOf((await c.person("POST", "/import/preview", asked)) as ProjectDataImportPreview, take);
  const answer = await c.person("POST", "/import", { ...asked, ...(choices ? { choices } : {}) });
  expect(answer.outcome, JSON.stringify(answer)).toBe("project_data_imported");
}

/** Each operation with what has to hold after it. */
const STEP: Readonly<Record<string, (step: Step) => Promise<void>>> = {
  async whole(step) {
    const before = stateOf(step.c, step.id);
    const sent = summaryOf(step.random);
    await save(step, "replace", sent);
    const after = stateOf(step.c, step.id);
    expect(listed(after.items)).toEqual(sent.workSummary.nextSteps);
    expect(listed(after.decisions)).toEqual(sent.workSummary.decisions);
    if (isUnreadable(before)) expectKept(before, after, new Set());
  },
  async part(step) {
    const before = stateOf(step.c, step.id);
    const outcome = await save(step, "patch", { workSummary: { outcomes: [`Did ${step.key}`] } });
    const after = stateOf(step.c, step.id);
    if (isUnreadable(before)) {
      expect(outcome).toBe("stored_value_unreadable");
      expect(after).toEqual(before);
    }
    expect([after.items, after.decisions]).toEqual([before.items, before.decisions]);
  },
  async title({ c, id, key }) {
    const before = stateOf(c, id);
    await c.person("PATCH", `/sessions/${id}/title`, { title: `Title ${key}` });
    expect(stateOf(c, id)).toEqual(before);
  },
  async damage({ c, id, random }) {
    const db = c.store.databaseHandle;
    const vv = versionOf(c, id);
    db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(DAMAGES[random(DAMAGES.length)]!, id);
    // Half of them are nobody's edit: the count of the record stays.
    if (random(2) === 0) db.prepare("UPDATE sessions SET vv = ? WHERE id = ?").run(vv, id);
  },
  async upgrade({ c, id }) {
    const before = stateOf(c, id);
    c.store.databaseHandle.exec(LIST_MEMBERSHIP_SQL);
    addMissingListRows(c.store.databaseHandle);
    const after = stateOf(c, id);
    expect(after.decisions).toEqual(before.decisions);
    expect(listed(after.items)).toEqual(listOf(before, LISTS[0]));
    expectKept(before, after, new Set());
  },
  async import({ c, other, id, random }) {
    const [here, there] = [stateOf(c, id), stateOf(other, id)];
    const older = standingOf(versionOf(other, id), versionOf(c, id)) === "older";
    await importInto(c, other, random(2) === 0 ? "local" : "file");
    const after = stateOf(c, id);
    // One that can be read is never lost to one nobody can, and of two nobody can read the one here stays. A readable
    // one of an older file is no answer to what the newer record here says.
    if (isUnreadable(there)) expect(after.summary).toBe(here.summary);
    expect(isUnreadable(after)).toBe(isUnreadable(here) && (isUnreadable(there) || older));
    // Where both hold the same text, either is the side that stays.
    const sides = [here, there].filter(({ summary }) => summary === after.summary);
    for (const list of LISTS) expect(sides.map((side) => listOf(side, list))).toContainEqual(listed(after[list[0]]));
    const closed = there.items.filter(({ status }) => status !== "pending").map((line) => line.id);
    if (sides.some(isUnreadable)) expectKept(here, after, new Set(closed));
  },
};
const NAMES = ["whole", "part", "title", "damage", "damage", "upgrade", "import", "import"];

/** `count` sequences from the seed `first` on, a work each; a red one names its seed and its steps. */
export function testUnreadableSequences(first: number, count: number): void {
  it(`${count} sequences from seed ${first}`, { timeout: 300_000 }, async () => {
    const a = await entryComputer();
    await a.finalize("start");
    const b = await entryComputer({ tracked: false });
    await carry(a, b);
    let unread = 0;
    for (let seed = first; seed < first + count; seed += 1) {
      const random = randomFrom(seed);
      tick();
      const id = await a.finalize(`seed ${seed}`, summaryOf(random));
      await importInto(b, a, "file");
      const steps: string[] = [];
      try {
        for (let index = 0; index < OPERATIONS; index += 1) {
          tick();
          const name = NAMES[random(NAMES.length)]!;
          const [c, other, at] = random(2) === 0 ? ([a, b, "A"] as const) : ([b, a, "B"] as const);
          steps.push(`${name} at ${at}`);
          if (name !== "damage" && isUnreadable(stateOf(c, id))) unread += 1;
          await STEP[name]!({ c, other, id, random, key: `${seed}-${index}` });
        }
        // Written whole, it reads again, and the files of the next sequences are taken.
        for (const [at, c, other] of [
          ["A", a, b],
          ["B", b, a],
        ] as const)
          if (isUnreadable(stateOf(c, id))) await STEP.whole!({ c, other, id, random, key: `${seed}-end-${at}` });
      } catch (error) {
        throw new Error(`seed ${seed}: ${steps.join(", ")}`, { cause: error });
      }
    }
    expect(unread, "steps over a summary nobody can read").toBeGreaterThan(count / 2);
  });
}
