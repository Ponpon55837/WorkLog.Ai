import { mkdirSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { everyProject } from "../helpers/every-project.js";
import { countByTime } from "../helpers/row-versions.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Every Session of a world is one history of its own: an import plans each Session's lists apart, so one file carries
// the next step of all of them. Fictional data only; the string a masking rule hides is put together at run time.
const seeded = vi.hoisted(() => ({ random: Math.random }));

// A failing world has to fail again: its IDs, which decide ties, come from its seed, as the clock does below.
vi.mock("node:crypto", async (original) => ({
  ...(await original<typeof import("node:crypto")>()),
  randomUUID: () => {
    const hex = Array.from({ length: 32 }, () => Math.floor(seeded.random() * 16).toString(16)).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
  },
}));

const TOKEN = `ghp_${"A1b2".repeat(9)}`;
const WORDS = ["Prune the pears", "Water the figs", `Rotate ${TOKEN}`];
const MASKED = "Rotate [REDACTED:github_token]";
const OLD = "2026-10-01T00:00:00.000Z";
const HISTORIES_A_WORLD = 250;
const STEPS = 3;

interface Machine {
  store: WorkIntelligenceStore;
  root: string;
  db: DatabaseSync;
}

interface Placed {
  id: string;
  session: string;
  text: string;
  position: number;
  retired: number;
  /** What an import must leave as it is on a row that only leaves the list. */
  kept: string;
}

type Table = "session_decisions" | "outstanding_items";
type Random = ReturnType<typeof mulberry32>;

const COLUMNS: Record<Table, string> = {
  session_decisions:
    "id, session_id AS session, text, position, retired_at IS NOT NULL AS retired, json_array(origin, review_status, reviewed_at, reviewed_by) AS kept",
  outstanding_items:
    "id, source_session_id AS session, text, position, retired_at IS NOT NULL AS retired, json_array(created_at) AS kept",
};
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  seeded.random = Math.random;
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const words = (text: string) => text.replaceAll(TOKEN, "[REDACTED:github_token]");
const pick = <T>(random: Random, values: readonly T[]) => values[Math.floor(random() * values.length)]!;
const someWords = (random: Random) => Array.from({ length: Math.floor(random() * 4) }, () => pick(random, WORDS));

const rowsOf = (on: Machine, table: Table) =>
  on.db.prepare(`SELECT ${COLUMNS[table]} FROM ${table} ORDER BY id`).all() as unknown as Placed[];

const versionsOf = (on: Machine) =>
  new Map(
    (
      on.db
        .prepare(
          `SELECT id, json_array(updated_at, content_updated_at) AS version, work_summary_json AS json FROM sessions`,
        )
        .all() as Array<{ id: string; version: string; json: string }>
    ).map((row) => [row.id, row]),
  );

const fileOf = (from: Machine): ProjectDataExport => from.store.exportProjectData(everyProject(from.store));

function world(seed: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 10, 1));
  seeded.random = mulberry32(seed + 1_000);
  const parent = makeTemporaryDirectory("wi-set-histories-");
  directories.push(parent);
  const open = (name: string): Machine => {
    const root = join(parent, name);
    mkdirSync(root);
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    return { store, root, db: store.databaseHandle };
  };
  const [a, b] = [open("a"), open("b")];
  const project = a.store.addProject("Orchard", a.root);
  a.store.updateProject(project.id, { status: "tracked" });
  const random = mulberry32(seed);
  for (let index = 0; index < HISTORIES_A_WORLD; index += 1) {
    a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: `history-${index}`,
      title: `History ${index}`,
      summary: "Fictional summary.",
      completedAt: OLD,
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: someWords(random).map((text) => ({ text, origin: "agent_autonomous" as const })),
        verification: [],
        nextSteps: someWords(random),
      },
    });
  }
  importInto(b, fileOf(a), "newer-wins", a);
  b.store.updateProject(project.id, { status: "tracked" });
  return { a, b, random, projectId: project.id };
}

function importInto(into: Machine, bundle: ProjectDataExport, strategy: ProjectDataImportStrategy, from: Machine) {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(into.root) }];
  const preview = into.store.previewProjectDataImport({ bundle: structuredClone(bundle), strategy, remap });
  const result = importChoosing(into.store, { bundle: structuredClone(bundle), strategy, remap });
  return { preview, result };
}

let keys = 0;

/** One local change of one history, by a product write or as an older release or an edited file could have left it. */
function change(on: Machine, sessionId: string, projectId: string, random: Random): void {
  const kind = Math.floor(random() * 6);
  // Now and then both computers change a Session in one millisecond.
  if (random() < 0.95) vi.setSystemTime(Date.now() + 1);
  const rows = (table: Table, owner: string) =>
    on.db.prepare(`SELECT id, position FROM ${table} WHERE ${owner} = ? ORDER BY position`).all(sessionId) as Array<{
      id: string;
      position: number;
    }>;
  if (kind <= 1) {
    on.store.updateSessionWorkSummary(
      {
        sessionId,
        idempotencyKey: `change-${(keys += 1)}`,
        mode: "patch",
        workSummary: {
          decisions: someWords(random).map((text) => ({ text, origin: "agent_autonomous" as const })),
          nextSteps: someWords(random),
        },
      },
      "web",
    );
  } else if (kind === 2) {
    const items = rows("outstanding_items", "source_session_id");
    if (items.length > 0)
      on.store.updateOutstandingItemStatus(
        pick(random, items).id,
        pick(random, ["completed", "pending"] as const),
        "web",
      );
  } else if (kind === 3) {
    const decisions = rows("session_decisions", "session_id");
    if (decisions.length > 0)
      on.db
        .prepare(
          "UPDATE session_decisions SET review_status = 'confirmed', reviewed_at = ?, reviewed_by = 'user' WHERE id = ?",
        )
        .run(new Date().toISOString(), pick(random, decisions).id);
  } else if (kind === 4) {
    const last = rows("session_decisions", "session_id").at(-1)?.position ?? -1;
    on.db
      .prepare(
        `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
         VALUES (?, ?, ?, ?, ?, 'agent_autonomous', 'pending')`,
      )
      .run(`extra-${(keys += 1)}`, sessionId, projectId, last + 1, pick(random, WORDS).replace(TOKEN, "the key"));
  } else {
    // As a release from before the rule stored them: the summary and its rows alike.
    const raw = [MASKED, `Rotate ${TOKEN}`, sessionId];
    on.db.prepare("UPDATE sessions SET work_summary_json = replace(work_summary_json, ?, ?) WHERE id = ?").run(...raw);
    on.db.prepare("UPDATE session_decisions SET text = replace(text, ?, ?) WHERE session_id = ?").run(...raw);
    on.db.prepare("UPDATE outstanding_items SET text = replace(text, ?, ?) WHERE source_session_id = ?").run(...raw);
  }
}

/** Counts of a Session's rows by the words they hold. */
function byWords(rows: readonly Placed[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.session} ${words(row.text)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Imports and checks what the change did to every history. */
function checkedImport(into: Machine, from: Machine, strategy: ProjectDataImportStrategy, label: string) {
  const before = { decisions: rowsOf(into, "session_decisions"), items: rowsOf(into, "outstanding_items") };
  const versions = versionsOf(into);
  const bundle = fileOf(from);
  const { preview, result } = importInto(into, bundle, strategy, from);
  const after = { decisions: rowsOf(into, "session_decisions"), items: rowsOf(into, "outstanding_items") };

  expect(result.changed, label).toBe(preview.writesData);
  for (const count of ["additions", "updates", "skipped", "conflicts", "keptLocal", "replacedLocal"] as const)
    expect(result[count], `${label}: ${count}`).toEqual(preview[count]);
  const gone: Record<Table, number> = { session_decisions: 0, outstanding_items: 0 };
  const stays = new Set(
    [...versionsOf(into)]
      .filter(([id, now]) => versions.get(id)?.json === now.json && versions.get(id)?.version === now.version)
      .map(([id]) => id),
  );
  for (const [table, had, has] of [
    ["outstanding_items", before.items, after.items],
    ["session_decisions", before.decisions, after.decisions],
  ] as const) {
    const now = new Map(has.map((row) => [row.id, row]));
    for (const row of had) {
      const next = now.get(row.id);
      if (!next || (!row.retired && next.retired)) gone[table] += 1;
      if (table === "outstanding_items") expect(next, `${label}: an item is deleted`).toBeDefined();
      if (JSON.parse(row.kept)[2]) expect(next, `${label}: a review is lost`).toBeDefined();
    }
  }
  const counts = byWords(after.decisions);
  const mine = before.decisions.filter((row) => stays.has(row.session));
  for (const [key, count] of byWords(mine)) {
    expect(counts.get(key) ?? 0, `${label}: decisions of a list that stays`).toBeGreaterThanOrEqual(count);
  }
  const replaced = Object.fromEntries(Object.entries(gone).filter(([, count]) => count > 0));
  expect(result.replacedLocal, `${label}: what the database lost`).toEqual(replaced);
  expect(importInto(into, bundle, strategy, from).result.changed, `${label}: again`).toBe(false);
  return result;
}

/** The listed rows of the Sessions whose rows are the ones their summary lists. */
function listed(on: Machine, table: Table, section: "decisions" | "nextSteps") {
  const rows = new Map<string, Placed[]>();
  for (const row of rowsOf(on, table).filter((entry) => !entry.retired)) {
    rows.set(row.session, [...(rows.get(row.session) ?? []), row]);
  }
  const lists = new Map<string, string[]>();
  for (const [id, { json }] of versionsOf(on)) {
    const list = (JSON.parse(json) as Record<typeof section, string[]>)[section];
    const own = (rows.get(id) ?? []).sort((left, right) => left.position - right.position);
    if (JSON.stringify(own.map((row) => words(row.text))) === JSON.stringify(list.map(words))) {
      lists.set(
        id,
        own.map((row) => row.id),
      );
    }
  }
  return lists;
}

describe("the lists of two computers over random histories", () => {
  // Four worlds of 250 Sessions: 1,000 histories. Counted by time, every later copy was made knowing the earlier one, so
  // most lists travel; by the changes as they were made, what both computers changed apart stays apart.
  it.each([
    [1, "time"],
    [2, "time"],
    [3, "change"],
    [4, "change"],
  ])(
    "world %i, counted by %s: loses no row, counts what it writes and comes to rest",
    { timeout: 120_000 },
    (seed, counted) => {
      const { a, b, random, projectId } = world(seed);
      const recount = () => (counted === "time" ? countByTime(a.store, b.store) : undefined);
      const ids = [...versionsOf(a).keys()].sort();
      for (let step = 0; step < STEPS; step += 1) {
        for (const id of ids) {
          for (const machine of [a, b]) if (random() < 0.6) change(machine, id, projectId, random);
        }
        const [into, from] = random() < 0.5 ? [a, b] : [b, a];
        const strategy = pick<ProjectDataImportStrategy>(random, ["merge", "newer-wins"]);
        recount();
        checkedImport(into, from, strategy, `world ${seed} step ${step} ${strategy}`);
      }
      let rounds = 0;
      recount();
      const exchange = (into: Machine, from: Machine) =>
        checkedImport(into, from, "newer-wins", `world ${seed} round ${rounds}`);
      let last = [exchange(a, b), exchange(b, a)];
      while (last.some(({ changed }) => changed)) {
        expect((rounds += 1)).toBeLessThan(4);
        last = [exchange(a, b), exchange(b, a)];
      }

      const [here, there] = [versionsOf(a), versionsOf(b)];
      const raw = new Set(ids.filter((id) => (here.get(id)!.json + there.get(id)!.json).includes(TOKEN)));
      const settled = ids.filter((id) => words(here.get(id)!.json) === words(there.get(id)!.json));
      // Every Session that is not one list on both computers is told of: on both, or where only one of them lacks what
      // the other says of the same words, on that one.
      const told = new Set(
        last.flatMap(({ conflictDetails, asked }) =>
          [...conflictDetails.filter(({ category }) => category !== "content"), ...asked]
            .filter(({ table }) => table === "sessions")
            .map(({ id }) => id),
        ),
      );
      expect(ids.filter((id) => !settled.includes(id) && !told.has(id))).toEqual([]);
      if (counted === "time") expect(settled.length).toBeGreaterThan(ids.length * 0.95);
      else expect(ids.length - settled.length).toBeGreaterThan(ids.length * 0.25);
      const open = new Set(last.flatMap(({ asked }) => asked.map(({ id }) => id)));
      for (const [table, section] of [
        ["outstanding_items", "nextSteps"],
        ["session_decisions", "decisions"],
      ] as const) {
        const [mine, theirs] = [listed(a, table, section), listed(b, table, section)];
        for (const id of settled) {
          // Where one side stored its list before the rule, each keeps its own rows for the same words; so does each
          // where somebody is asked which of two rows of the same words stays, which nobody answers here.
          if (mine.has(id) && theirs.has(id) && !raw.has(id) && !open.has(id))
            expect(mine.get(id), `${table} ${id}`).toEqual(theirs.get(id));
        }
        if (table === "outstanding_items") expect([mine.size, theirs.size]).toEqual([ids.length, ids.length]);
      }

      // Once each question is answered with the file, on both computers, every Session is one list of the same rows.
      const answer = (into: Machine, from: Machine) => {
        const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(into.root) }];
        return importChoosing(into.store, { bundle: fileOf(from), strategy: "newer-wins", remap }, "file");
      };
      for (let round = 0; round < 2; round += 1)
        for (const pair of [
          [a, b],
          [b, a],
        ] as const)
          answer(...pair);
      const rest = [answer(a, b), answer(b, a)];
      expect(rest.map(({ asked, changed }) => [asked.length, changed])).toEqual([
        [0, false],
        [0, false],
      ]);
      const [ours, others] = [versionsOf(a), versionsOf(b)];
      for (const id of ids) expect(words(ours.get(id)!.json), id).toBe(words(others.get(id)!.json));
      for (const [table, section] of [
        ["outstanding_items", "nextSteps"],
        ["session_decisions", "decisions"],
      ] as const) {
        const [mine, theirs] = [listed(a, table, section), listed(b, table, section)];
        for (const id of ids)
          if (mine.has(id) && theirs.has(id) && !raw.has(id))
            expect(mine.get(id), `${table} ${id} answered`).toEqual(theirs.get(id));
      }
    },
  );
});
