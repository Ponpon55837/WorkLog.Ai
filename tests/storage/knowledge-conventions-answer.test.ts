import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KNOWLEDGE_CONVENTION_LIMIT,
  knowledgeSeenOf,
  type KnowledgeRecord,
  type UpdateKnowledgeByPersonInput,
} from "../../packages/core/src/index.js";
import { lostToDoubt } from "../../packages/storage/src/knowledge-conventions.js";
import { CONVENTION_LOST_SQL } from "../../packages/storage/src/knowledge-feedback.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1, 12) }));

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A computer with a rule of a fictional project, and what people and Agents do there. */
class Computer {
  readonly store = new WorkIntelligenceStore(":memory:");
  readonly db = (this.store as unknown as { db: DatabaseSync }).db;
  private keys = 0;

  constructor(
    readonly projectRoot: string,
    private readonly projectId: string | undefined,
  ) {
    stores.push(this.store);
  }

  tick(): void {
    vi.setSystemTime(Date.now() + 60_000);
  }

  record(title: string, supersedesId?: string): string {
    this.tick();
    const { projectRoot } = this;
    const result = this.store.recordKnowledge(
      {
        ...{ projectRoot, idempotencyKey: `${title}-${(this.keys += 1)}`, kind: "pattern", title, body: `${title}.` },
        ...(supersedesId && { supersedesId, review: this.reviewed(supersedesId) }),
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(result));
    return result.knowledge.id;
  }

  mark(knowledgeId: string, confirmed = true): void {
    this.tick();
    const result = this.store.setKnowledgeConvention({ projectRoot: this.projectRoot, knowledgeId, confirmed });
    if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
  }

  person(input: Omit<UpdateKnowledgeByPersonInput, "projectRoot">) {
    this.tick();
    const result = this.store.updateKnowledgeByPerson({ projectRoot: this.projectRoot, ...input });
    if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
    return result;
  }

  archive(knowledgeId: string) {
    return this.person({ knowledgeId, status: "archived" });
  }

  restore(knowledgeId: string) {
    return this.person({ knowledgeId, status: "active" });
  }

  agentArchives(knowledgeId: string): void {
    this.tick();
    const { projectRoot } = this;
    const review = this.reviewed(knowledgeId);
    const result = this.store.updateKnowledge({ projectRoot, knowledgeId, status: "archived", review }, "agent");
    if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
  }

  overturn(itemId: string) {
    this.tick();
    const { projectRoot, db, store } = this;
    const result = overturnAsListed(store, db, { projectRoot, itemKind: "knowledge", itemId });
    if (result.outcome !== "agent_review_overturned") throw new Error(JSON.stringify(result));
    return result;
  }

  /** The Session that reports the rule as not holding. */
  contradict(knowledgeId: string): string {
    this.tick();
    const saved = this.store.finalizeSession({
      ...{ projectRoot: this.projectRoot, idempotencyKey: `doubt-${(this.keys += 1)}` },
      ...{ title: "A fictional doubt", summary: "Fictional.", contradictedKnowledgeIds: [knowledgeId] },
    });
    if (!("session" in saved)) throw new Error(JSON.stringify(saved));
    return saved.session.id;
  }

  void(sessionId: string): void {
    this.tick();
    this.store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." });
  }

  export() {
    return this.store.exportProjectData({ projectIds: [this.projectId!] });
  }

  take(bundle: ReturnType<Computer["export"]>, strategy: "merge" | "newer-wins" = "newer-wins") {
    this.tick();
    const input = { bundle, remap: [], strategy };
    const preview = this.store.previewProjectDataImport(input);
    const result = this.store.importProjectData(input);
    this.store.updateProject(this.projectId!, { status: "tracked" });
    expect([preview.conventionsBrought, preview.conventionsKeptLocal]).toEqual([
      result.conventionsBrought,
      result.conventionsKeptLocal,
    ]);
    return result;
  }

  read(knowledgeId: string): KnowledgeRecord {
    return this.current(knowledgeId).knowledge;
  }

  rows(): unknown[] {
    return this.db.prepare("SELECT * FROM knowledge ORDER BY id").all();
  }

  marks(): Array<[string, string]> {
    return (
      this.db
        .prepare(
          "SELECT id, convention_confirmed_at AS at FROM knowledge WHERE convention_confirmed_at <> '' ORDER BY id",
        )
        .all() as Array<{ id: string; at: string }>
    ).map(({ id, at }) => [id, at]);
  }

  private current(knowledgeId: string) {
    const read = this.store.getKnowledgeHistory({ projectRoot: this.projectRoot, knowledgeId, view: "current" });
    if (read.outcome !== "knowledge_current") throw new Error(JSON.stringify(read));
    return read;
  }

  private reviewed(knowledgeId: string) {
    return { seen: this.current(knowledgeId).seen, reason: "Fictional: outdated." };
  }
}

function computers(count: number): { all: Computer[]; id: string } {
  const directory = mkdtempSync(join(tmpdir(), "wi-convention-answer-"));
  tempDirs.push(directory);
  const first = new WorkIntelligenceStore(":memory:");
  stores.push(first);
  const { id: projectId } = first.addProject("Fictional yard", directory);
  first.updateProject(projectId, { status: "tracked" });
  const seed = first.exportProjectData({ projectIds: [projectId] });
  const all = Array.from({ length: count }, () => {
    const computer = new Computer(directory, projectId);
    computer.take(seed);
    return computer;
  });
  const id = all[0]!.record("Sweep the yard");
  for (const other of all.slice(1)) other.take(all[0]!.export());
  return { all, id };
}

/** Two computers with one convention, marked on the first. */
function pair() {
  const { all, id } = computers(2);
  const [here, there] = all as [Computer, Computer];
  here.mark(id);
  there.take(here.export());
  return { here, there, id, markedAt: here.read(id).conventionConfirmedAt! };
}

describe("a mark that nobody took away here", () => {
  it.each<[string, (there: Computer, id: string) => void, (there: Computer, id: string) => void]>([
    ["archived it", (there, id) => there.agentArchives(id), (there, id) => void there.overturn(id)],
    ["replaced it", (there, id) => void there.record("Rake the yard", id), (there, id) => void there.overturn(id)],
    [
      "saw a person archive it",
      (there, id) => void there.archive(id),
      (there, id) => {
        there.restore(id);
        there.mark(id);
      },
    ],
  ])("comes back with the file after the other computer %s and took that back", (_name, away, back) => {
    const { here, there, id } = pair();
    away(there, id);
    here.take(there.export());
    expect(here.read(id)).toMatchObject({ status: "archived", conventionWithdrawal: { by: "system" } });
    back(there, id);
    expect(there.read(id).conventionConfirmedAt).toEqual(expect.any(String));

    expect(here.take(there.export())).toMatchObject({ conventionsBrought: 1 });
    expect(here.marks()).toEqual(there.marks());
    expect(here.read(id).conventionWithdrawal).toBeUndefined();
  });

  it("comes back with the file after an Agent archived it here and a person restored it on the other computer", () => {
    const { here, there, id } = pair();
    here.agentArchives(id);
    there.take(here.export());
    expect(there.restore(id)).toMatchObject({ convention: "restored" });
    expect(here.read(id)).toMatchObject({ conventionWithdrawal: { by: "agent", reason: "archived" } });

    expect(here.take(there.export())).toMatchObject({ conventionsBrought: 1 });
    expect(here.marks()).toEqual(there.marks());
  });

  it.each<[string, (here: Computer, id: string) => void]>([
    ["an Agent archived it", (here, id) => here.agentArchives(id)],
    [
      "an Agent replaced it and a person archived the replacement",
      (here, id) => void here.archive(here.record("Rake the yard", id)),
    ],
  ])("comes back with its own time when a person restores the rule after %s", (_name, away) => {
    const { here, id, markedAt } = pair();
    away(here, id);

    expect(here.restore(id)).toMatchObject({
      convention: "restored",
      knowledge: { status: "active", conventionConfirmedAt: markedAt },
    });
    expect(here.read(id)).toMatchObject({ conventionConfirmedAt: markedAt });
    expect(here.read(id).conventionWithdrawal).toBeUndefined();
  });

  it("is not brought to a rule that only a newer version hides here", () => {
    const { all, id } = computers(3);
    const [here, marks, replaces] = all as [Computer, Computer, Computer];
    replaces.record("Rake the yard", id);
    here.take(replaces.export(), "merge");
    expect(here.read(id).status).toBe("archived");
    marks.mark(id);

    expect(here.take(marks.export())).toMatchObject({ conventionsKeptLocal: 1 });
    expect(here.marks()).toEqual([]);
  });

  it("is not put back, by a file or a restore, where nobody can read who took it away", () => {
    const { here, there, id } = pair();
    here.agentArchives(id);
    there.agentArchives(id);
    there.restore(id);
    expect(there.marks()).toHaveLength(1);
    const text = '{"reason":"archived","by":7}';
    here.db.prepare("UPDATE knowledge SET convention_withdrawal_json = ? WHERE id = ?").run(text, id);
    const stored = () =>
      here.db.prepare("SELECT status, convention_withdrawal_json AS text FROM knowledge WHERE id = ?").get(id);

    expect(here.restore(id)).not.toMatchObject({ convention: "restored" });
    expect([stored(), here.marks()]).toEqual([{ status: "active", text }, []]);
    expect(here.read(id)).toMatchObject({ unreadable: ["conventionWithdrawal"] });

    expect(here.take(there.export())).toMatchObject({ conventionsKeptLocal: 1 });
    expect([stored(), here.marks()]).toEqual([{ status: "active", text }, []]);
  });

  it("is the same on both computers after three rounds, and then no file changes a row", () => {
    const { here, there, id } = pair();
    there.agentArchives(id);
    here.take(there.export());
    there.restore(id);
    for (let round = 0; round < 3; round += 1) {
      here.take(there.export());
      there.take(here.export());
    }
    expect(here.marks()).toHaveLength(1);
    expect(there.marks()).toEqual(here.marks());
    const before = [here.rows(), there.rows()];
    expect(here.take(there.export()).changed).toBe(false);
    expect(there.take(here.export()).changed).toBe(false);
    expect([here.rows(), there.rows()]).toEqual(before);
  });

  it("is the same on three computers that read each other in turn", () => {
    const { all, id } = computers(3);
    const [first, second, third] = all as [Computer, Computer, Computer];
    first.mark(id);
    second.take(first.export());
    third.take(second.export());
    third.agentArchives(id);
    first.take(third.export());
    second.take(first.export());
    third.restore(id);
    for (const [from, to] of [
      [third, first],
      [first, second],
      [second, third],
    ] as const) {
      to.take(from.export());
    }
    expect(first.marks()).toHaveLength(1);
    for (const computer of [second, third]) expect(computer.marks()).toEqual(first.marks());
    const before = all.map((computer) => computer.rows());
    expect(second.take(first.export()).changed).toBe(false);
    expect(all.map((computer) => computer.rows())).toEqual(before);
  });
});

describe("a mark that a file took away first", () => {
  /** The rule is active on both again, unmarked here by the file, and `file` still has it marked. */
  function takenByFile() {
    const { here, there, id } = pair();
    there.archive(id);
    here.take(there.export());
    there.restore(id);
    here.take(there.export());
    expect(here.read(id)).toMatchObject({ status: "active", conventionWithdrawal: { by: "system" } });
    return { here, there, id };
  }

  it("stays away after a person archived the rule here, though it had no mark then", () => {
    const { here, there, id } = takenByFile();
    here.archive(id);
    here.restore(id);
    there.take(here.export());
    there.mark(id);

    expect(here.take(there.export())).toMatchObject({ conventionsKeptLocal: 1 });
    expect(here.marks()).toEqual([]);
    expect(here.read(id).conventionWithdrawal).toMatchObject({ by: "user", reason: "archived" });
  });

  it.each(["before", "after"])("stays away after a report against the rule that is void %s the file", (when) => {
    const { here, there, id } = takenByFile();
    there.mark(id);
    const file = there.export();
    const session = here.contradict(id);
    if (when === "after") expect(here.take(file)).toMatchObject({ conventionsKeptLocal: 1 });
    here.void(session);

    expect(here.take(file)).toMatchObject({ conventionsKeptLocal: 1 });
    expect(here.marks()).toEqual([]);
    expect(here.read(id).conventionWithdrawal).toMatchObject({ by: "system", reason: "needs_review" });
  });

  it("stays away after a file brought the report, once that is void", () => {
    const { here, there, id } = takenByFile();
    const session = there.contradict(id);
    here.take(there.export());
    expect(here.read(id).conventionWithdrawal).toMatchObject({ by: "system", reason: "needs_review" });
    there.void(session);
    there.mark(id);

    expect(here.take(there.export())).toMatchObject({ conventionsKeptLocal: 1 });
    expect(here.marks()).toEqual([]);
  });

  it("tells nobody that a report took a convention the rule no longer was", () => {
    const { here, id } = takenByFile();
    const saved = here.store.updateSessionMetadata({
      ...{ projectRoot: here.projectRoot, sessionId: here.contradict(here.record("Another rule")) },
      contradictedKnowledgeIds: [id],
    });
    expect(saved).not.toHaveProperty("conventionsWithdrawn");
    expect(here.read(id).conventionWithdrawal).toMatchObject({ reason: "needs_review" });
  });

  it("writes no withdrawal on a rule that never was a convention", () => {
    const { all, id } = computers(1);
    const here = all[0]!;
    here.archive(id);
    here.restore(id);
    here.void(here.contradict(id));
    expect(here.read(id).conventionWithdrawal).toBeUndefined();
  });
});

describe("a rule a person restores", () => {
  it("says nothing of the mark of a rule that a person had archived", () => {
    const { here, id } = pair();
    here.archive(id);
    expect(here.restore(id)).not.toHaveProperty("convention");
    expect(here.marks()).toEqual([]);
  });

  it("says that the project is full, and that the rule needs review, and that its text changed", () => {
    const { here, id } = pair();
    here.agentArchives(id);
    const others = Array.from({ length: KNOWLEDGE_CONVENTION_LIMIT }, (_, index) => here.record(`Rule ${index}`));
    for (const other of others) here.mark(other);
    expect(here.restore(id)).toMatchObject({ convention: "convention_limit_reached" });
    expect(here.marks().map(([marked]) => marked)).toEqual([...others].sort());

    const doubted = others[0]!;
    here.agentArchives(doubted);
    here.contradict(doubted);
    expect(here.restore(doubted)).toMatchObject({ convention: "needs_review" });

    const edited = others[1]!;
    here.agentArchives(edited);
    expect(here.person({ knowledgeId: edited, status: "active", body: "Another text." })).toMatchObject({
      convention: "text_changed",
    });
    expect(here.marks()).toHaveLength(KNOWLEDGE_CONVENTION_LIMIT - 2);
  });

  it("gives the place of the rule it replaces to its own mark", () => {
    const { here, id } = pair();
    const newer = here.record("Rake the yard", id);
    here.mark(newer);
    for (let index = 1; index < KNOWLEDGE_CONVENTION_LIMIT - 1; index += 1) here.mark(here.record(`Rule ${index}`));
    here.agentArchives(newer);
    here.restore(id);
    expect(here.marks()).toHaveLength(KNOWLEDGE_CONVENTION_LIMIT - 1);
    here.mark(here.record("The last place"));

    expect(here.restore(newer)).toMatchObject({ convention: "restored" });
    expect(here.read(id)).toMatchObject({ status: "archived", conventionWithdrawal: { reason: "superseded" } });
    expect(here.marks()).toHaveLength(KNOWLEDGE_CONVENTION_LIMIT);
  });

  it.each(["restored", "convention_limit_reached"] as const)(
    "is answered the same when it is sent again: %s",
    (said) => {
      const { here, id } = pair();
      here.agentArchives(id);
      const others = Array.from({ length: KNOWLEDGE_CONVENTION_LIMIT }, (_, index) => here.record(`Rule ${index}`));
      if (said === "convention_limit_reached") for (const other of others) here.mark(other);
      const sent = {
        ...{ knowledgeId: id, status: "active" as const, operationId: randomUUID() },
        basedOn: knowledgeSeenOf(here.read(id)),
      };
      expect(here.person(sent)).toMatchObject({ convention: said });
      // What happened since changes the record, not what the write did.
      if (said === "restored") here.mark(id, false);
      else here.mark(others[0]!, false);
      const before = here.rows();

      expect(here.person(sent)).toMatchObject({ duplicate: true, convention: said });
      expect(here.rows()).toEqual(before);
    },
  );

  it("is restored once when two tabs send it, and the second is told what holds", () => {
    const { here, id, markedAt } = pair();
    here.agentArchives(id);
    const basedOn = knowledgeSeenOf(here.read(id));
    const send = () =>
      here.store.updateKnowledgeByPerson({
        ...{ projectRoot: here.projectRoot, knowledgeId: id, status: "active" },
        ...{ basedOn, operationId: randomUUID() },
      });
    expect(send()).toMatchObject({ outcome: "knowledge_updated", convention: "restored" });
    const before = here.rows();
    expect(send()).toMatchObject({
      outcome: "version_conflict",
      knowledge: { status: "active", conventionConfirmedAt: markedAt },
    });
    expect(here.rows()).toEqual(before);
  });
});

describe("a mark that a doubt took away", () => {
  const withdrawnFor = (reason: string) => JSON.stringify({ at: "2030-01-01T00:00:00.000Z", by: "user", reason });

  it.each<[string | null, string | null, boolean]>([
    [null, null, false],
    [null, "", false],
    [null, "null", false],
    [null, withdrawnFor("needs_review"), true],
    [null, withdrawnFor("archived"), false],
    [null, "{", true],
    [null, '{"reason":"needs_review"}', true],
    ["2030-01-01T00:00:00.000Z", null, false],
    ["2030-01-01T00:00:00.000Z", "{", false],
  ])("is one in SQL and in TypeScript: confirmed %s, withdrawal %s: %s", (confirmed, withdrawal, lost) => {
    const { all, id } = computers(1);
    const [here] = all as [Computer];
    here.db
      .prepare("UPDATE knowledge SET convention_confirmed_at = ?, convention_withdrawal_json = ? WHERE id = ?")
      .run(confirmed, withdrawal, id);
    const inSql = here.db.prepare(`SELECT ${CONVENTION_LOST_SQL("k")} AS lost FROM knowledge k WHERE k.id = ?`).get(id);
    expect({ inSql, inTypeScript: lostToDoubt(here.read(id)) }).toEqual({
      inSql: { lost: lost ? 1 : 0 },
      inTypeScript: lost,
    });
  });

  it("is not told of Knowledge that never was a convention, when its contradiction is voided or reported again", () => {
    const { all, id } = computers(1);
    const [here] = all as [Computer];
    here.tick();
    const call = {
      ...{ projectRoot: here.projectRoot, idempotencyKey: "fictional-doubt", title: "A fictional doubt" },
      ...{ summary: "Fictional.", contradictedKnowledgeIds: [id] },
    };
    const first = here.store.finalizeSession(call);
    if (!("session" in first)) throw new Error(JSON.stringify(first));
    here.tick();
    const again = here.store.finalizeSession(call);
    const voided = here.store.setSessionVoid({ sessionId: first.session.id, voided: true, reason: "Fictional." });
    for (const answer of [first, again, voided]) expect(JSON.stringify(answer)).not.toMatch(/convention/i);
  });
});
