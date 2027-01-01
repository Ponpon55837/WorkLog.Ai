import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { projectDataExportSchema } from "../../packages/schema/src/index.js";
import { readProjectDataImportBytes } from "../../packages/storage/src/project-data-import-stream.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { contradictDirectly } from "../helpers/doubt-knowledge.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

function createStore(name: string, directory: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(join(directory, name));
  stores.push(store);
  return store;
}

function createSource(count: number) {
  const directory = makeTemporaryDirectory("work-intelligence-conventions-transfer-");
  tempDirs.push(directory);
  const store = createStore("source.sqlite", directory);
  const project = store.addProject("Yard", directory);
  store.updateProject(project.id, { status: "tracked" });
  const ids = Array.from({ length: count }, (_, index) => {
    const result = store.recordKnowledge(
      {
        projectRoot: directory,
        idempotencyKey: `yard-${index}`,
        kind: "pattern",
        title: `Yard rule ${index}`,
        body: `Yard rule body ${index}.`,
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    return result.knowledge.id;
  });
  return { directory, store, project, ids };
}

function flagDirectly(store: WorkIntelligenceStore, ids: readonly string[]): void {
  const db = new DatabaseSync(store.databasePath);
  try {
    ids.forEach((id, index) =>
      db
        .prepare("UPDATE knowledge SET convention_confirmed_at = ? WHERE id = ?")
        .run(`2030-01-01T00:00:0${index}.000Z`, id),
    );
  } finally {
    db.close();
  }
}

function flagged(store: WorkIntelligenceStore): Array<{ id: string; withdrawal: string | null }> {
  const db = new DatabaseSync(store.databasePath, { readOnly: true });
  try {
    return (
      db
        .prepare(
          "SELECT id, convention_withdrawal_json AS withdrawal FROM knowledge WHERE convention_confirmed_at IS NOT NULL ORDER BY id",
        )
        .all() as Array<{ id: string; withdrawal: string | null }>
    ).map((row) => ({ id: row.id, withdrawal: row.withdrawal }));
  } finally {
    db.close();
  }
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("project conventions in export and import", () => {
  it("round-trips the flag into a fresh database", () => {
    const { directory, store, project, ids } = createSource(3);
    store.setKnowledgeConvention({ projectRoot: directory, knowledgeId: ids[0]!, confirmed: true });
    const bundle = store.exportProjectData({ projectIds: [project.id] });
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    expect(bundle.tables.knowledge.find((row) => row.id === ids[0])?.convention_confirmed_at).toEqual(
      expect.any(String),
    );

    const destination = createStore("destination.sqlite", directory);
    const preview = destination.previewProjectDataImport({ bundle, remap: [] });
    expect(preview.conventionsWithdrawn).toBeUndefined();
    destination.importProjectData({ bundle, remap: [] });
    expect(flagged(destination).map((row) => row.id)).toEqual([ids[0]]);
  });

  it("imports an export made before the columns existed", () => {
    const { directory, store, project, ids } = createSource(1);
    const bundle = structuredClone(store.exportProjectData({ projectIds: [project.id] }));
    for (const row of bundle.tables.knowledge) {
      delete row.convention_confirmed_at;
      delete row.convention_withdrawal_json;
    }
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    const destination = createStore("legacy.sqlite", directory);
    destination.importProjectData({ bundle, remap: [] });
    expect(flagged(destination)).toEqual([]);
    const db = new DatabaseSync(destination.databasePath, { readOnly: true });
    try {
      expect(db.prepare("SELECT id FROM knowledge").all()).toEqual([{ id: ids[0] }]);
    } finally {
      db.close();
    }
  });

  it("withdraws copies beyond the limit of 5 and counts them in the preview", () => {
    const { directory, store, project, ids } = createSource(7);
    flagDirectly(store, ids);
    const bundle = store.exportProjectData({ projectIds: [project.id] });

    const destination = createStore("capped.sqlite", directory);
    const preview = destination.previewProjectDataImport({ bundle, remap: [] });
    expect(preview.conventionsWithdrawn).toBe(2);
    destination.importProjectData({ bundle, remap: [] });

    const rows = flagged(destination);
    expect(rows).toHaveLength(5);
    const db = new DatabaseSync(destination.databasePath, { readOnly: true });
    try {
      const withdrawn = db
        .prepare("SELECT convention_withdrawal_json AS withdrawal FROM knowledge WHERE convention_confirmed_at IS NULL")
        .all() as Array<{ withdrawal: string }>;
      expect(withdrawn).toHaveLength(2);
      for (const row of withdrawn) {
        expect(JSON.parse(row.withdrawal)).toMatchObject({ by: "system", reason: "import_cap" });
      }
    } finally {
      db.close();
    }
  });

  it("has the marks of both computers after an import, with no conflict", () => {
    const { directory, store, project, ids } = createSource(2);
    const first = store.exportProjectData({ projectIds: [project.id] });
    const other = createStore("other.sqlite", directory);
    other.importProjectData({ bundle: first, remap: [] });
    other.updateProject(project.id, { status: "tracked" });

    store.setKnowledgeConvention({ projectRoot: directory, knowledgeId: ids[0]!, confirmed: true });
    other.setKnowledgeConvention({ projectRoot: directory, knowledgeId: ids[1]!, confirmed: true });

    const preview = other.previewProjectDataImport({
      bundle: store.exportProjectData({ projectIds: [project.id] }),
      remap: [],
    });
    expect(Object.values(preview.conflicts).reduce((sum, count) => sum + (count ?? 0), 0)).toBe(0);
    expect([preview.conventionsBrought, preview.conventionsKeptLocal]).toEqual([1, undefined]);
    expect(preview.updates.knowledge).toBe(1);
    other.importProjectData({
      bundle: store.exportProjectData({ projectIds: [project.id] }),
      remap: [],
      strategy: "newer-wins",
    });
    expect(flagged(other).map((row) => row.id)).toEqual([...ids].sort());
  });
});

describe("the marks of a file on rules that are here already", () => {
  /** Each computer has the rules of the first one; `carry` answers with what the import said of the marks. */
  function computers(rules: number, names: readonly string[]) {
    const { directory, store, project, ids } = createSource(rules);
    vi.useFakeTimers({ toFake: ["Date"] });
    const dbOf = (computer: WorkIntelligenceStore) => (computer as unknown as { db: DatabaseSync }).db;
    const mark = (computer: WorkIntelligenceStore, index: number, confirmed = true) => {
      vi.setSystemTime(Date.now() + 1_000);
      const knowledgeId = ids[index]!;
      const result = computer.setKnowledgeConvention({ projectRoot: directory, knowledgeId, confirmed });
      if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
    };
    const carry = (from: WorkIntelligenceStore, to: WorkIntelligenceStore) => {
      vi.setSystemTime(Date.now() + 60_000);
      const input = {
        bundle: from.exportProjectData({ projectIds: [project.id] }),
        remap: [],
        strategy: "newer-wins" as const,
      };
      const preview = to.previewProjectDataImport(input);
      const result = to.importProjectData(input);
      const said = [preview.conventionsBrought ?? 0, preview.conventionsKeptLocal ?? 0];
      expect([result.conventionsBrought ?? 0, result.conventionsKeptLocal ?? 0]).toEqual(said);
      expect(result.changed).toBe(preview.writesData);
      return said;
    };
    const rows = (computer: WorkIntelligenceStore) =>
      dbOf(computer).prepare("SELECT * FROM knowledge ORDER BY id").all() as Array<Record<string, unknown>>;
    const marks = (computer: WorkIntelligenceStore) =>
      ids.flatMap((id, index) =>
        rows(computer).some((row) => row.id === id && row.convention_confirmed_at !== null) ? [index] : [],
      );
    const others = names.map((name) => {
      const other = createStore(`${name}.sqlite`, directory);
      carry(store, other);
      other.updateProject(project.id, { status: "tracked" });
      return other;
    });
    return { directory, ids, first: store, others, dbOf, mark, carry, rows, marks };
  }

  it("does not bring back a mark that a person took away here, and says that the two differ", () => {
    const { first, others, mark, carry, marks } = computers(1, ["second"]);
    const second = others[0]!;
    mark(second, 0);
    mark(second, 0, false);
    mark(first, 0);
    expect(carry(first, second)).toEqual([0, 1]);
    expect(marks(second)).toEqual([]);
    // The other way round the mark stays too: a mark travels, taking one away does not.
    expect(carry(second, first)).toEqual([0, 1]);
    expect(marks(first)).toEqual([0]);
  });

  it("does not put a mark given to the earlier text on the text here", () => {
    const { directory, ids, first, others, mark, carry, marks } = computers(1, ["second"]);
    const second = others[0]!;
    mark(first, 0);
    second.updateKnowledge(
      { projectRoot: directory, knowledgeId: ids[0]!, body: "The Agent changed the yard rule." },
      "agent",
    );
    expect(carry(first, second)).toEqual([0, 1]);
    expect(marks(second)).toEqual([]);
  });

  it("brings the mark with the newer text it was given to", () => {
    const { directory, ids, first, others, mark, carry, rows } = computers(1, ["second"]);
    first.updateKnowledge(
      { projectRoot: directory, knowledgeId: ids[0]!, body: "The Agent changed the yard rule." },
      "agent",
    );
    mark(first, 0);
    expect(carry(first, others[0]!)).toEqual([1, 0]);
    expect(rows(others[0]!)[0]).toMatchObject({
      body: "The Agent changed the yard rule.",
      convention_confirmed_at: rows(first)[0]!.convention_confirmed_at,
      convention_withdrawal_json: null,
      vv: rows(first)[0]!.vv,
    });
  });

  it("keeps the mark of both computers when a person edited the text on one of them", () => {
    const { directory, ids, first, others, mark, carry, marks, rows } = computers(1, ["second"]);
    const second = others[0]!;
    mark(first, 0);
    expect(carry(first, second)).toEqual([1, 0]);
    first.updateKnowledge({ projectRoot: directory, knowledgeId: ids[0]!, body: "I say it another way." }, "user");
    expect(marks(first)).toEqual([0]);
    expect(carry(first, second)).toEqual([0, 0]);
    expect(rows(second)[0]).toMatchObject({ body: "I say it another way." });
    expect(marks(second)).toEqual([0]);
  });

  it.each(["archived", "in doubt"])("does not mark a rule that is %s here", (state) => {
    const { directory, ids, first, others, dbOf, mark, carry, marks } = computers(1, ["second"]);
    const second = others[0]!;
    mark(first, 0);
    if (state === "archived") {
      second.updateKnowledge({ projectRoot: directory, knowledgeId: ids[0]!, status: "archived" }, "user");
    } else contradictDirectly(second, dbOf(second), directory, ids[0]!);
    expect(carry(first, second)).toEqual([0, 1]);
    expect(marks(second)).toEqual([]);
  });

  it("fills the places left, oldest mark first, and writes nothing on the rules beyond them", () => {
    const { ids, first, others, mark, carry, marks, rows } = computers(8, ["second"]);
    const second = others[0]!;
    for (const index of [0, 1, 2]) mark(second, index);
    for (const index of [7, 6, 5, 4, 3]) mark(first, index);
    const before = rows(second);
    expect(carry(first, second)).toEqual([2, 3]);
    expect(marks(second)).toEqual([0, 1, 2, 6, 7]);
    const beyond = new Set([3, 4, 5].map((index) => ids[index]));
    expect(rows(second).filter(({ id }) => beyond.has(id as string))).toEqual(
      before.filter(({ id }) => beyond.has(id as string)),
    );
    const between = rows(second);
    expect(carry(first, second)).toEqual([0, 3]);
    expect(rows(second)).toEqual(between);
    // A place given back is filled by the oldest mark still waiting.
    mark(second, 0, false);
    expect(carry(first, second)).toEqual([1, 2]);
    expect(marks(second)).toEqual([1, 2, 5, 6, 7]);
  });

  it("fills a place for a rule whose mark only the limit withdrew when it came", () => {
    const { directory, first, others, mark, carry, marks, ids } = computers(5, ["second"]);
    const second = others[0]!;
    for (const index of [0, 1, 2, 3, 4]) mark(second, index);
    const added = first.recordKnowledge(
      {
        projectRoot: directory,
        idempotencyKey: "sixth",
        kind: "pattern",
        title: "Sixth yard rule",
        body: "Sixth yard rule body.",
      },
      "agent",
    );
    if (added.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    ids.push(added.knowledge.id);
    mark(first, 5);
    expect(carry(first, second)).toEqual([0, 0]);
    expect(marks(second)).toEqual([0, 1, 2, 3, 4]);
    mark(second, 2, false);
    expect(carry(first, second)).toEqual([1, 0]);
    expect(marks(second)).toEqual([0, 1, 3, 4, 5]);
  });

  it("changes no row and makes no backup when the same file comes twice", () => {
    const { first, others, dbOf, mark, carry, rows } = computers(3, ["second"]);
    const second = others[0]!;
    mark(first, 0);
    mark(second, 1);
    expect(carry(first, second)).toEqual([1, 0]);
    const before = rows(second);
    const audits = () => dbOf(second).prepare("SELECT * FROM knowledge_audit ORDER BY id").all();
    const history = audits();
    expect(carry(first, second)).toEqual([0, 0]);
    expect(rows(second)).toEqual(before);
    expect(audits()).toEqual(history);
  });

  it("leaves three computers with the same marks once each has read the others in turn", () => {
    const { first, others, mark, carry, marks, rows } = computers(5, ["second", "third"]);
    const [second, third] = [others[0]!, others[1]!];
    mark(first, 0);
    mark(second, 1);
    mark(third, 2);
    mark(third, 3);
    for (const [from, to] of [
      [first, second],
      [second, third],
      [third, first],
      [first, second],
    ] as const) {
      carry(from, to);
    }
    const stated = (computer: WorkIntelligenceStore) =>
      rows(computer).map(({ id, convention_confirmed_at, vv }) => [id, convention_confirmed_at, vv]);
    for (const computer of [first, second, third]) expect(marks(computer)).toEqual([0, 1, 2, 3]);
    expect(stated(second)).toEqual(stated(first));
    expect(stated(third)).toEqual(stated(first));
  });
});

describe("project conventions when an import updates an existing row", () => {
  function importedPair() {
    const { directory, store, project, ids } = createSource(2);
    vi.useFakeTimers({ toFake: ["Date"] });
    const other = createStore("local.sqlite", directory);
    other.importProjectData({ bundle: store.exportProjectData({ projectIds: [project.id] }), remap: [] });
    other.updateProject(project.id, { status: "tracked" });
    other.setKnowledgeConvention({ projectRoot: directory, knowledgeId: ids[0]!, confirmed: true });
    vi.setSystemTime(Date.now() + 60_000);
    const newerImport = () =>
      other.importProjectData({
        bundle: store.exportProjectData({ projectIds: [project.id] }),
        remap: [],
        strategy: "newer-wins",
      });
    const preview = () =>
      other.previewProjectDataImport({
        bundle: store.exportProjectData({ projectIds: [project.id] }),
        remap: [],
        strategy: "newer-wins",
      });
    return { directory, store, other, ids, newerImport, preview };
  }

  function localRow(store: WorkIntelligenceStore, id: string) {
    const db = new DatabaseSync(store.databasePath, { readOnly: true });
    try {
      return db
        .prepare(
          "SELECT title, body, status, convention_confirmed_at AS flag, convention_withdrawal_json AS withdrawal FROM knowledge WHERE id = ?",
        )
        .get(id) as { title: string; body: string; status: string; flag: string | null; withdrawal: string | null };
    } finally {
      db.close();
    }
  }

  it("withdraws the flag when the newer imported row has another body", () => {
    const { directory, store, other, ids, newerImport, preview } = importedPair();
    store.updateKnowledge(
      { projectRoot: directory, knowledgeId: ids[0]!, body: "Agent rewrote the yard rule." },
      "agent",
    );
    expect(preview().conventionsWithdrawn).toBe(1);
    newerImport();
    const row = localRow(other, ids[0]!);
    expect(row.body).toBe("Agent rewrote the yard rule.");
    expect(row.flag).toBeNull();
    expect(JSON.parse(row.withdrawal!)).toMatchObject({ by: "system", reason: "import_changed" });
  });

  it("withdraws the flag when the newer imported row is archived", () => {
    const { directory, store, other, ids, newerImport } = importedPair();
    store.updateKnowledge({ projectRoot: directory, knowledgeId: ids[0]!, status: "archived" }, "user");
    newerImport();
    const row = localRow(other, ids[0]!);
    expect(row.status).toBe("archived");
    expect(row.flag).toBeNull();
    expect(JSON.parse(row.withdrawal!)).toMatchObject({ reason: "archived" });
  });

  it("keeps the flag when the newer imported row only changes tags", () => {
    const { directory, store, other, ids, newerImport, preview } = importedPair();
    store.updateKnowledge({ projectRoot: directory, knowledgeId: ids[0]!, tags: ["yard"] }, "agent");
    expect(preview().conventionsWithdrawn).toBeUndefined();
    newerImport();
    expect(localRow(other, ids[0]!).flag).toEqual(expect.any(String));
  });

  it("does not let an archived or doubted imported copy take a slot or keep a flag", () => {
    const { directory, store, project, ids } = createSource(2);
    flagDirectly(store, ids);
    const db = new DatabaseSync(store.databasePath);
    try {
      db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = ?").run(ids[0]!);
      contradictDirectly(store, db, directory, ids[1]!);
    } finally {
      db.close();
    }
    const destination = createStore("ineligible.sqlite", directory);
    const bundle = store.exportProjectData({ projectIds: [project.id] });
    expect(destination.previewProjectDataImport({ bundle, remap: [] }).conventionsWithdrawn).toBe(2);
    destination.importProjectData({ bundle, remap: [] });
    expect(flagged(destination)).toEqual([]);
  });

  it("clears an empty flag without counting it", () => {
    const { directory, store, project, ids } = createSource(1);
    const bundle = structuredClone(store.exportProjectData({ projectIds: [project.id] }));
    bundle.tables.knowledge[0]!.convention_confirmed_at = "";
    const destination = createStore("empty.sqlite", directory);
    expect(destination.previewProjectDataImport({ bundle, remap: [] }).conventionsWithdrawn).toBeUndefined();
    destination.importProjectData({ bundle, remap: [] });
    expect(localRow(destination, ids[0]!).flag).toBeNull();
  });
});

describe("overturning here what an Agent archived on another computer", () => {
  it.each([
    ["gives the mark of that computer back", false],
    ["does not bring back a mark the person took away here", true],
  ])("%s", (_name, takenAwayHere) => {
    const { directory, store, project, ids } = createSource(1);
    const id = ids[0]!;
    vi.useFakeTimers({ toFake: ["Date"] });
    const other = createStore("archiving.sqlite", directory);
    const carry = (from: WorkIntelligenceStore, to: WorkIntelligenceStore) => {
      vi.setSystemTime(Date.now() + 60_000);
      const bundle = from.exportProjectData({ projectIds: [project.id] });
      to.importProjectData({ bundle, remap: [], strategy: "newer-wins" });
      to.updateProject(project.id, { status: "tracked" });
    };
    carry(store, other);
    const marks = takenAwayHere ? [true, false] : [];
    for (const confirmed of marks) {
      store.setKnowledgeConvention({ projectRoot: directory, knowledgeId: id, confirmed });
    }
    other.setKnowledgeConvention({ projectRoot: directory, knowledgeId: id, confirmed: true });
    const read = other.getKnowledgeHistory({ projectRoot: directory, knowledgeId: id, view: "current" });
    if (read.outcome !== "knowledge_current") throw new Error("Expected the Knowledge.");
    const archived = other.updateKnowledge(
      {
        projectRoot: directory,
        knowledgeId: id,
        status: "archived",
        review: { seen: read.seen, reason: "Fictional: outdated." },
      },
      "agent",
    );
    expect(archived.outcome).toBe("knowledge_updated");
    carry(other, store);

    const db = (store as unknown as { db: DatabaseSync }).db;
    const answer = overturnAsListed(store, db, { projectRoot: directory, itemKind: "knowledge", itemId: id });
    if (answer.outcome !== "agent_review_overturned") throw new Error(`Got ${answer.outcome}.`);
    expect(answer.reviewedKnowledge).toMatchObject({ action: "restored" });
    expect(answer.reviewedKnowledge?.convention).toBe(takenAwayHere ? undefined : "restored");
    expect(flagged(store).map((row) => row.id)).toEqual(takenAwayHere ? [] : [id]);
  });
});

describe("project conventions when the import is a streamed file", () => {
  const reads = [
    [
      "a parsed bundle",
      (bundle: ProjectDataExport, _root: string) => ({ bundle, remap: [], strategy: "newer-wins" as const }),
    ],
    [
      "a streamed file",
      (bundle: ProjectDataExport, root: string) =>
        readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, remap: [], strategy: "newer-wins" })), {
          envelope: "request",
          spillPath: join(root, `import-${Math.random().toString(36).slice(2)}.spill`),
        }),
    ],
  ] as const;

  function pair() {
    const { directory, store, project, ids } = createSource(2);
    vi.useFakeTimers({ toFake: ["Date"] });
    const other = createStore("streamed-local.sqlite", directory);
    other.importProjectData({ bundle: store.exportProjectData({ projectIds: [project.id] }), remap: [] });
    other.updateProject(project.id, { status: "tracked" });
    other.setKnowledgeConvention({ projectRoot: directory, knowledgeId: ids[0]!, confirmed: true });
    vi.setSystemTime(Date.now() + 60_000);
    const bundle = () => store.exportProjectData({ projectIds: [project.id] });
    return { directory, store, other, ids, bundle };
  }

  function row(store: WorkIntelligenceStore, id: string) {
    const db = new DatabaseSync(store.databasePath, { readOnly: true });
    try {
      return db
        .prepare(
          "SELECT convention_confirmed_at AS flag, convention_withdrawal_json AS withdrawal FROM knowledge WHERE id = ?",
        )
        .get(id) as { flag: string | null; withdrawal: string | null };
    } finally {
      db.close();
    }
  }

  it.each(reads)("keeps the flag when the newer row has the same title and body, from %s", (_, read) => {
    const { directory, store, other, ids, bundle } = pair();
    store.updateKnowledge({ projectRoot: directory, knowledgeId: ids[0]!, tags: ["yard"] }, "agent");
    const input = read(bundle(), directory);
    expect(other.previewProjectDataImport(input).conventionsWithdrawn).toBeUndefined();
    other.importProjectData(read(bundle(), directory));
    expect(row(other, ids[0]!).flag).toEqual(expect.any(String));
  });

  it.each(reads)("withdraws the flag when the newer row has another body, from %s", (_, read) => {
    const { directory, store, other, ids, bundle } = pair();
    store.updateKnowledge({ projectRoot: directory, knowledgeId: ids[0]!, body: "Agent rewrote it." }, "agent");
    expect(other.previewProjectDataImport(read(bundle(), directory)).conventionsWithdrawn).toBe(1);
    other.importProjectData(read(bundle(), directory));
    const result = row(other, ids[0]!);
    expect(result.flag).toBeNull();
    expect(JSON.parse(result.withdrawal!)).toMatchObject({ reason: "import_changed" });
  });

  it.each(reads)("withdraws the flag when the newer row needs review, from %s", (_, read) => {
    const { directory, store, other, ids, bundle } = pair();
    const db = new DatabaseSync(store.databasePath);
    try {
      contradictDirectly(store, db, directory, ids[0]!);
    } finally {
      db.close();
    }
    other.importProjectData(read(bundle(), directory));
    expect(JSON.parse(row(other, ids[0]!).withdrawal!)).toMatchObject({ reason: "needs_review" });
    expect(row(other, ids[0]!).flag).toBeNull();
  });

  it.each(reads)("does not keep or count a doubted row on the add path, from %s", (_, read) => {
    const { directory, store, project, ids } = createSource(6);
    flagDirectly(store, ids);
    const db = new DatabaseSync(store.databasePath);
    try {
      contradictDirectly(store, db, directory, ids[0]!);
    } finally {
      db.close();
    }
    const destination = createStore("streamed-add.sqlite", directory);
    const bundle = store.exportProjectData({ projectIds: [project.id] });
    expect(destination.previewProjectDataImport(read(bundle, directory)).conventionsWithdrawn).toBe(1);
    destination.importProjectData(read(bundle, directory));
    expect(flagged(destination)).toHaveLength(5);
    expect(row(destination, ids[0]!).flag).toBeNull();
    expect(JSON.parse(row(destination, ids[0]!).withdrawal!)).toMatchObject({ reason: "needs_review" });
  });

  it("frees a slot for later adds when an update withdraws a convention", () => {
    const { directory, store, project, ids } = createSource(5);
    vi.useFakeTimers({ toFake: ["Date"] });
    flagDirectly(store, ids);
    const other = createStore("slots.sqlite", directory);
    other.importProjectData({ bundle: store.exportProjectData({ projectIds: [project.id] }), remap: [] });
    other.updateProject(project.id, { status: "tracked" });
    vi.setSystemTime(Date.now() + 60_000);
    store.updateKnowledge({ projectRoot: directory, knowledgeId: ids[0]!, status: "archived" }, "user");
    const added = store.recordKnowledge(
      {
        projectRoot: directory,
        idempotencyKey: "extra",
        kind: "pattern",
        title: "Extra rule",
        body: "Extra body.",
      },
      "agent",
    );
    if (added.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    flagDirectly(store, [added.knowledge.id]);
    other.importProjectData({
      bundle: store.exportProjectData({ projectIds: [project.id] }),
      remap: [],
      strategy: "newer-wins",
    });
    expect(row(other, ids[0]!).flag).toBeNull();
    expect(row(other, added.knowledge.id).flag).toEqual(expect.any(String));
  });
});
