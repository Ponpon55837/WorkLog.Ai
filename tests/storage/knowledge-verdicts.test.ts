// Two computers that decide opposite things about one group of rules (#722): each case says what the import lists and
// what both computers hold afterwards.
import { describe, expect, it } from "vitest";
import type { ProjectDataImportResult, ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import {
  activeRules,
  forkReminders,
  keep,
  machine,
  record,
  setStatus,
  type Machine,
} from "../helpers/knowledge-machines.js";

const STRATEGIES = ["newer-wins", "merge"] as const;

function nextMillisecond(): void {
  const now = Date.now();
  while (Date.now() === now);
}

function carry(
  from: Machine,
  to: Machine,
  path: ImportPath = "bundle",
  strategy: ProjectDataImportStrategy = "newer-wins",
  file = from.store.exportProjectData({ type: "project", projectId: from.projectId }),
): ProjectDataImportResult {
  const input = () => importInputThrough(path, file, { strategy, remap: [{ from: from.root, to: to.root }] });
  const preview = to.store.previewProjectDataImport(input());
  const result = to.store.importProjectData(input());
  expect([preview.conflictDetails, preview.additions]).toEqual([result.conflictDetails, result.additions]);
  return result;
}

const fileOf = (m: Machine) => m.store.exportProjectData({ type: "project", projectId: m.projectId });
const later = <T>(act: () => T): T => {
  nextMillisecond();
  return act();
};
const rule = (m: Machine, title: string, replaces?: string) => later(() => record(m, title, replaces));
const archive = (m: Machine, id: string) => later(() => setStatus(m, id, "archived"));
const restore = (m: Machine, id: string) => later(() => setStatus(m, id, "active"));
const decide = (m: Machine, about: string, ...rules: string[]) =>
  later(() => expect(keep(m, about, rules)).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false }));

/** The Knowledge whose group the import left alone. */
const opposed = (result: ProjectDataImportResult) =>
  result.conflictDetails
    .filter(({ table, reason }) => table === "knowledge" && reason.startsWith("兩台電腦"))
    .map(({ id }) => id)
    .sort();

const rows = (m: Machine, table: "knowledge" | "knowledge_audit") =>
  m.store.databaseHandle.prepare(`SELECT * FROM ${table} WHERE project_id = ? ORDER BY id`).all(m.projectId);
/** Every cell of the Knowledge and its history. */
const everything = (m: Machine) => [rows(m, "knowledge"), rows(m, "knowledge_audit")];
const statuses = (m: Machine, ...ids: string[]) =>
  ids.map(
    (id) =>
      (m.store.databaseHandle.prepare("SELECT status FROM knowledge WHERE id = ?").get(id) as { status: string })
        .status,
  );
const decisions = (m: Machine) =>
  rows(m, "knowledge_audit").filter((row) => String((row as { after_json: string }).after_json).includes("keptSucc"))
    .length;

/** `to` imports `from`'s file three times: each lists the group and writes nothing of it. */
function held(from: Machine, to: Machine, ids: string[], path: ImportPath, strategy: ProjectDataImportStrategy): void {
  const before = everything(to);
  for (let time = 0; time < 3; time += 1) {
    expect(opposed(carry(from, to, path, strategy))).toEqual([...ids].sort());
    expect(everything(to)).toEqual(before);
  }
}

/** Two computers that share P and its replacements X and Y. */
function shared() {
  const [a, b] = [machine(), machine()];
  const p = rule(a, "P");
  const x = rule(a, "X", p);
  const y = rule(a, "Y", p);
  carry(a, b);
  return { a, b, p, x, y, group: [p, x, y] };
}

/** Each computer imports the other's file, and both then hold the same with nothing left to answer. */
function settles(a: Machine, b: Machine, path: ImportPath): void {
  for (const [from, to] of [
    [a, b],
    [b, a],
    [a, b],
  ] as const)
    expect(opposed(carry(from, to, path))).toEqual([]);
  const state = (m: Machine) =>
    rows(m, "knowledge").map((row) => [(row as { id: string }).id, (row as { status: string }).status]);
  expect(state(a)).toEqual(state(b));
}

describe.each(IMPORT_PATHS)("opposite decisions on two computers (%s)", (path) => {
  it.each(STRATEGIES)("holds a later keep-all against an earlier archive (%s)", (strategy) => {
    const { a, b, p, x, y, group } = shared();
    archive(b, y);
    decide(a, p, x, y);
    // Under "merge" the archived copy is not taken at all, so A has nothing to lose and only reports newer content.
    if (strategy === "newer-wins") held(b, a, group, path, strategy);
    else expect(opposed(carry(b, a, path, strategy))).toEqual([]);
    held(a, b, group, path, strategy);
    expect([statuses(a, x, y), statuses(b, x, y), decisions(b)]).toEqual([
      ["active", "active"],
      ["active", "archived"],
      0,
    ]);
  });

  it("holds it just the same when the archive is the later one", () => {
    const { a, b, p, x, y, group } = shared();
    decide(a, p, x, y);
    archive(b, y);
    held(b, a, group, path, "newer-wins");
    held(a, b, group, path, "newer-wins");
    expect([statuses(a, x, y), statuses(b, x, y), decisions(b)]).toEqual([
      ["active", "active"],
      ["active", "archived"],
      0,
    ]);
  });

  it.each(["accepts", "restores"] as const)("asks no more once a computer %s", (answer) => {
    const { a, b, p, x, y, group } = shared();
    decide(a, p, x, y);
    archive(b, y);
    held(b, a, group, path, "newer-wins");
    if (answer === "accepts") archive(a, y);
    else restore(b, y);
    settles(a, b, path);
    expect(statuses(b, x, y)).toEqual(["active", answer === "accepts" ? "archived" : "active"]);
    expect([decisions(a), decisions(b)]).toEqual([1, 1]);
  });

  it("holds two archives that would leave no rule, and keeps one on each computer", () => {
    const { a, b, x, y, group } = shared();
    archive(a, y);
    archive(b, x);
    held(b, a, group, path, "newer-wins");
    held(a, b, group, path, "newer-wins");
    expect([statuses(a, x, y), statuses(b, x, y)]).toEqual([
      ["active", "archived"],
      ["archived", "active"],
    ]);
    restore(a, y);
    settles(a, b, path);
    expect(statuses(b, x, y)).toEqual(["archived", "active"]);
  });

  it("holds an archive of one rule under a branch that was kept from above", () => {
    const [a, b] = [machine(), machine()];
    const p = rule(a, "P");
    const [one, two] = [rule(a, "A", p), rule(a, "B", p)];
    const [one1, one2] = [rule(a, "A1", one), rule(a, "A2", one)];
    carry(a, b);
    decide(a, p, one1, one2, two);
    archive(b, one1);
    const group = [p, one, two, one1, one2];
    held(b, a, group, path, "newer-wins");
    held(a, b, group, path, "newer-wins");
    expect([statuses(a, one1), statuses(b, one1)]).toEqual([["active"], ["archived"]]);
  });

  it("holds two archives that empty one fork of a group that keeps another rule", () => {
    const [a, b] = [machine(), machine()];
    const top = rule(a, "P0");
    const [p, w] = [rule(a, "P", top), rule(a, "W", top)];
    const [x, y] = [rule(a, "X", p), rule(a, "Y", p)];
    carry(a, b);
    archive(a, y);
    archive(b, x);
    const group = [top, p, w, x, y];
    held(b, a, group, path, "newer-wins");
    held(a, b, group, path, "newer-wins");
    expect([statuses(a, w, x, y), statuses(b, w, x, y)]).toEqual([
      ["active", "active", "archived"],
      ["active", "archived", "active"],
    ]);
  });

  it("writes nothing that hangs from a rule of a held group, and imports the rest", () => {
    const { a, b, p, x, y, group } = shared();
    decide(a, p, x, y);
    archive(b, y);
    const newer = rule(b, "X, second version", x);
    const elsewhere = rule(b, "Elsewhere");
    const result = carry(b, a, path);
    expect(opposed(result)).toEqual([...group, newer].sort());
    expect([result.additions.knowledge, statuses(a, x, y, elsewhere)]).toEqual([1, ["active", "active", "active"]]);
    expect(rows(a, "knowledge").map((row) => (row as { id: string }).id)).not.toContain(newer);
    expect(result.knowledgeForks).toBeUndefined();
  });

  describe("asks nothing", () => {
    type Shared = ReturnType<typeof shared>;
    const cases: Record<string, [(s: Shared) => void, string, string]> = {
      "when only one computer archived": [(s) => archive(s.b, s.y), "archived", "archived"],
      "when only one computer kept both": [(s) => decide(s.a, s.p, s.x, s.y), "active", "active"],
      "when both kept both": [
        (s) => {
          decide(s.a, s.p, s.x, s.y);
          decide(s.b, s.p, s.x, s.y);
        },
        "active",
        "active",
      ],
      "when both archived the same rule": [
        (s) => {
          archive(s.a, s.y);
          archive(s.b, s.y);
        },
        "archived",
        "archived",
      ],
      "when the archive knew of the decision": [
        (s) => {
          decide(s.a, s.p, s.x, s.y);
          carry(s.a, s.b, path);
          archive(s.b, s.y);
        },
        "archived",
        "archived",
      ],
      "when the archive was seen and undone before the decision": [
        (s) => {
          archive(s.b, s.y);
          carry(s.b, s.a, path);
          restore(s.a, s.y);
          decide(s.a, s.p, s.x, s.y);
        },
        "active",
        "active",
      ],
      "when one computer archived the other rule after seeing the first archive": [
        (s) => {
          archive(s.a, s.y);
          carry(s.a, s.b, path);
          archive(s.b, s.x);
        },
        "archived",
        "archived",
      ],
      "when a file from before the decision comes late": [
        (s) => {
          const old = fileOf(s.b);
          decide(s.a, s.p, s.x, s.y);
          carry(s.a, s.b, path);
          archive(s.b, s.y);
          carry(s.b, s.a, path);
          expect(opposed(carry(s.b, s.a, path, "newer-wins", old))).toEqual([]);
        },
        "archived",
        "archived",
      ],
    };
    it.each(Object.entries(cases))("%s", (_name, [act, first, second]) => {
      const s = shared();
      act(s);
      expect(opposed(carry(s.b, s.a, path))).toEqual([]);
      expect(opposed(carry(s.a, s.b, path))).toEqual([]);
      for (const m of [s.a, s.b]) {
        expect(statuses(m, s.y)).toEqual([second]);
        if (_name.includes("after seeing")) expect(statuses(m, s.x)).toEqual([first]);
      }
    });

    it("about a rule of the group that the decision did not name", () => {
      const [a, b] = [machine(), machine()];
      const top = rule(a, "P0");
      const [p, w] = [rule(a, "P", top), rule(a, "W", top)];
      const [x, y] = [rule(a, "X", p), rule(a, "Y", p)];
      carry(a, b);
      decide(a, p, x, y);
      archive(b, w);
      expect(opposed(carry(b, a, path))).toEqual([]);
      expect(statuses(a, w, x, y)).toEqual(["archived", "active", "active"]);
    });

    it("about a rule that was replaced again, which the decision still covers", () => {
      const { a, b, p, x, y } = shared();
      decide(a, p, x, y);
      const newer = rule(b, "Y, second version", y);
      expect(opposed(carry(b, a, path))).toEqual([]);
      expect([statuses(a, x, y, newer), forkReminders(a)]).toEqual([["active", "archived", "active"], []]);
    });
  });

  it("asks a third computer only about what was never seen", () => {
    const [a, b, d] = [machine(), machine(), machine()];
    const p = rule(a, "P");
    const [x, y, z] = [rule(a, "X", p), rule(a, "Y", p), rule(a, "Z", p)];
    carry(a, b);
    carry(a, d);
    decide(a, p, x, y, z);
    carry(a, d, path);
    archive(b, z);
    archive(a, x);
    const group = [p, x, y, z];
    held(a, b, group, path, "newer-wins");
    held(b, d, group, path, "newer-wins");
    // Had B taken the archive of X without the decision, D would be asked about X too.
    expect(statuses(d, x, y, z)).toEqual(["active", "active", "active"]);
    archive(d, z);
    expect(opposed(carry(b, d, path))).toEqual([]);
    expect(statuses(d, x, y, z)).toEqual(["active", "active", "archived"]);
  });
});

describe("a decision about every rule below", () => {
  function nested() {
    const m = machine();
    const p = rule(m, "P");
    const [a, b] = [rule(m, "A", p), rule(m, "B", p)];
    const [a1, a2] = [rule(m, "A1", a), rule(m, "A2", a)];
    return { m, p, a, b, a1, a2 };
  }
  const asked = (m: Machine) => forkReminders(m).map((item) => item.sourceId);
  const fork = (m: Machine, id: string) => m.store.getKnowledgeFork({ projectRoot: m.root, knowledgeId: id });

  it("asks no more about the forks under it, until a rule it did not name is one side", () => {
    const { m, p, a, b, a1, a2 } = nested();
    expect(asked(m).sort()).toEqual([p, a].sort());
    decide(m, p, a1, a2, b);
    expect(asked(m)).toEqual([]);
    expect(fork(m, a)).toMatchObject({ open: false });
    archive(m, b);
    expect(asked(m)).toEqual([]);
    rule(m, "A3", a);
    expect(asked(m)).toEqual([a]);
    expect(fork(m, a)).toMatchObject({ open: true });
  });

  it("asks only about the item that got a branch of its own", () => {
    const { m, p, a1, a2, b } = nested();
    decide(m, p, a1, a2, b);
    rule(m, "C", p);
    expect(asked(m)).toEqual([p]);
  });

  /** As a decision written before it named the rules. */
  function branchesOnly(m: Machine, ...branches: string[]): void {
    m.store.databaseHandle
      .prepare(
        `UPDATE knowledge_audit SET after_json = json_set(after_json, '$.keptSuccessorIds', json(?))
         WHERE changed_fields_json = '["keptSuccessorIds"]'`,
      )
      .run(JSON.stringify(branches));
  }

  it("reads a decision that names branches only as it was: the item holds, one under it is asked", () => {
    const { m, p, a, b, a1, a2 } = nested();
    decide(m, p, a1, a2, b);
    branchesOnly(m, a, b);
    expect(asked(m)).toEqual([a]);
  });

  it("takes a history row that is not JSON for no decision, and still reads", () => {
    const { m, p, a, b, a1, a2 } = nested();
    decide(m, p, a1, a2, b);
    m.store.databaseHandle
      .prepare(`UPDATE knowledge_audit SET after_json = '{' WHERE changed_fields_json = '["keptSuccessorIds"]'`)
      .run();
    expect(asked(m).sort()).toEqual([p, a].sort());
    expect(activeRules(m)).toHaveLength(3);
    expect(fork(m, p)).toMatchObject({ open: true });
  });

  it("leaves every rule row as it was and records the row it was made on", () => {
    const { m, p, a, b, a1, a2 } = nested();
    const before = rows(m, "knowledge");
    decide(m, p, a1, a2, b);
    expect(rows(m, "knowledge")).toEqual(before);
    const [kept] = rows(m, "knowledge_audit").filter(
      (row) => (row as { changed_fields_json: string }).changed_fields_json === '["keptSuccessorIds"]',
    ) as Array<{ knowledge_id: string; before_json: string; after_json: string }>;
    expect(kept!.knowledge_id).toBe(p);
    expect(JSON.parse(kept!.before_json)).toMatchObject({ id: p, status: "archived" });
    expect(JSON.parse(kept!.after_json).keptSuccessorIds.sort()).toEqual([a, b, a1, a2].sort());
  });
});
