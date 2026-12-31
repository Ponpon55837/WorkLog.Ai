// The shortest histories in which the import model (`docs/experiments/p4-core`) loses a change, played by the product.
import { setTimeout as pause } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../../packages/core/src/index.js";
import { hideSessionCopies } from "../../../packages/storage/src/database-redaction.js";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { reviewAsEarlier } from "../../helpers/earlier-review.js";
import { bring, cleanup, conflicts, DIAGRAM, fileOf, first, openPc, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

/** The computer as 1.7 left it, opened by this version. */
function upgraded(pc: Pc): Pc {
  undoMigrationsAfter(pc.db, 94);
  pc.store.close();
  return openPc(pc.name, pc.path, pc.projectId);
}
/** The file as 1.7 writes it: no row has a count. */
function uncounted(pc: Pc): ProjectDataExport {
  const file = fileOf(pc);
  for (const rows of Object.values(file.tables)) for (const each of rows as ProjectDataRow[]) delete each.vv;
  return file;
}
/** Every write of these histories has a time of its own. */
const later = () => pause(3);
const take = (to: Pc, from: Pc | ProjectDataExport, strategy: "merge" | "newer-wins" = "newer-wins") =>
  conflicts(bring(to, "tables" in from ? from : fileOf(from), strategy));

const setVoid = (pc: Pc, voided: boolean) =>
  pc.store.setEvidenceVoid({ evidenceId: String(row(pc, "evidence").id), voided, reason: "Synthetic." });
const isVoid = (pc: Pc) => row(pc, "evidence").voided_at !== null;
const decision = (pc: Pc) => row(pc, "session_decisions");
const review = (pc: Pc, verdict: { reviewStatus: "confirmed" } | { reviewStatus: "promoted"; knowledgeId: string }) =>
  reviewAsEarlier(pc, { decisionId: String(decision(pc).id), projectRoot: pc.root, ...verdict });

describe("the shortest histories in which the model says a change went", () => {
  it.each(["the copy taken stays", "a third computer takes it"])(
    "takes a void of Evidence that nobody else changed, and %s (17825, 2790)",
    async (then) => {
      const start = first("A");
      const [one, two] = [twin(start, "B"), twin(start, "C")];
      await later();
      setVoid(one, true);
      const [a, b, c] = [upgraded(start), upgraded(one), upgraded(two)];
      await later();
      setVoid(b, false);
      expect(take(a, b)).toEqual([]);
      await later();
      setVoid(b, true);
      expect([take(a, b), isVoid(a)]).toEqual([[], true]);
      // A and C only ever had the Evidence as it was first written: neither has a change to lose.
      const [to, from] = then === "the copy taken stays" ? [a, c] : [c, a];
      expect([take(to, from), isVoid(to)]).toEqual([[], true]);
    },
  );

  it("keeps Knowledge replaced where its other copy is put in force again (19191)", async () => {
    const a = first("A");
    const [b, c] = [twin(a, "B"), twin(a, "C")].map(upgraded) as [Pc, Pc];
    const id = String(row(a, "knowledge").id);
    await later();
    b.store.updateKnowledge({ projectRoot: b.root, knowledgeId: id, status: "archived" }, "agent");
    await later();
    a.store.recordKnowledge(
      {
        projectRoot: a.root,
        idempotencyKey: "successor",
        kind: "gotcha",
        title: "Successor",
        body: "Oiled.",
        supersedesId: id,
      },
      "agent",
    );
    expect([take(c, b), take(c, uncounted(a), "merge")]).toEqual([[], []]);
    await later();
    b.store.updateKnowledge({ projectRoot: b.root, knowledgeId: id, status: "active" }, "agent");
    expect([take(c, b), take(c, uncounted(a))]).toEqual([[], []]);
    expect(["K 0", "Successor"].map((title) => row(c, "knowledge", `title = '${title}'`).status)).toEqual([
      "archived",
      "active",
    ]);
  });

  it("keeps a decision left out whose review was overturned (13681)", async () => {
    const a = first("A");
    const c = upgraded(twin(a, "C"));
    const old = uncounted(a);
    const write = (decisions: Array<{ text: string; origin: "user_requested" }>, key: string) =>
      c.store.updateSessionWorkSummary(
        {
          sessionId: String(decision(c).session_id),
          idempotencyKey: key,
          mode: "patch",
          workSummary: { decisions },
        },
        "web",
      );
    await later();
    review(c, { reviewStatus: "confirmed" });
    write([{ text: "Keep it dry.", origin: "user_requested" }], "origin");
    write([], "left out");
    // As an overturned review leaves it: waiting again, with its time.
    c.db.exec("UPDATE session_decisions SET review_status = 'pending', reviewed_by = NULL, review_reason = NULL");
    const before = decision(c);
    expect(before).toMatchObject({ origin: "user_requested", review_status: "pending" });
    expect([take(c, old), decision(c)]).toEqual([[], before]);
  });

  it("asks before a diagram masked before the upgrade is replaced by the one with its text (15536)", async () => {
    const start = first("A", {
      diagrams: [{ kind: "architecture", formatVersion: 1, title: "Plan of the Valve", source: DIAGRAM("x") }],
    });
    const [masks, c] = [twin(start, "B"), upgraded(twin(start, "C"))];
    const id = String(row(masks, "session_diagrams").session_id);
    await later();
    expect(hideSessionCopies(masks.db, id, [{ field: "title", literal: "Valve" }]).rows).toBe(1);
    masks.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    const b = upgraded(masks);
    const hidden = row(b, "session_diagrams").title;
    expect(take(b, b)).toEqual([]);
    expect(take(b, c)).toEqual(["sessions:order_unknown"]);
    expect([hidden, row(b, "session_diagrams").title]).toEqual([hidden, "Plan of the [REDACTED:private_block]"]);
  });

  it("asks before a void taken back in 1.7 goes for the same void made elsewhere (the shortest of 23722)", async () => {
    const a = first("A");
    const [b, c] = [twin(a, "B"), twin(a, "C")].map(upgraded) as [Pc, Pc];
    await later();
    setVoid(a, true);
    await later();
    setVoid(b, true);
    expect(take(b, uncounted(a))).toEqual([]);
    await later();
    setVoid(a, false);
    expect([take(c, uncounted(a)), isVoid(c)]).toEqual([[], false]);
    expect([take(c, b), isVoid(c)]).toEqual([["evidence:both_changed"], false]);
  });

  // A's choice joins C's as the same content and leaves no count: only the first code of each says that they differ.
  it("asks before a choice made in 1.7 goes for an answer that never saw it (23722)", async () => {
    const start = first("A");
    for (const title of ["N1", "N2"])
      start.store.recordKnowledge(
        {
          projectRoot: start.root,
          idempotencyKey: title,
          kind: "gotcha",
          title,
          body: "N",
          sessionId: String(decision(start).session_id),
        },
        "agent",
      );
    const target = (title: string) => String(row(start, "knowledge", `title = '${title}'`).id);
    const point = async (pc: Pc, title: string) => {
      await later();
      review(pc, { reviewStatus: "promoted", knowledgeId: target(title) });
    };
    const [b, c] = [twin(start, "B"), twin(start, "C")].map(upgraded) as [Pc, Pc];
    await point(start, "N1");
    await point(c, "N2");
    expect(take(b, c)).toEqual([]);
    expect(take(b, uncounted(start))).toEqual(["session_decisions:order_unknown"]);
    // The answer "the file's": the counts of both, and one more made here.
    const theirs = decision(upgraded(twin(start, "D"))).vv!;
    await point(b, "N1");
    const counts = Object.entries({ ...JSON.parse(decision(b).vv!), ...JSON.parse(theirs) } as Record<string, number>);
    const joined = Object.fromEntries(counts.sort(([one], [other]) => (one < other ? -1 : 1)));
    b.db.prepare("UPDATE session_decisions SET vv = ?").run(JSON.stringify(joined));

    await point(start, "N2");
    expect([take(c, uncounted(start)), decision(c).knowledge_id]).toEqual([[], target("N2")]);
    const asked = take(c, b);
    expect([asked, decision(c).knowledge_id]).toEqual([["session_decisions:both_changed"], target("N2")]);
  });
});

/** Who made a decision is content of its Session too: what the Session has counted says it knows the maker. */
describe("an import of only what is new, of a Session where only the maker of a decision is newer", () => {
  const session = (pc: Pc) => row(pc, "sessions", `id = '${decision(pc).session_id}'`);
  const state = (pc: Pc) => [decision(pc).origin, session(pc).title, session(pc).vv];
  const NEWER = ["sessions:newer_content", "session_decisions:newer_content"];
  async function made() {
    const a = first("A");
    const [b, c] = [twin(a, "B"), twin(a, "C")];
    await later();
    const saved = a.store.updateSessionWorkSummary(
      {
        sessionId: String(decision(a).session_id),
        idempotencyKey: "maker",
        mode: "patch",
        workSummary: { decisions: [{ text: "Keep it dry.", origin: "user_requested" }] },
      },
      "web",
    );
    expect([saved.outcome, decision(a).origin]).toEqual(["work_summary_updated", "user_requested"]);
    await later();
    return { a, b, c, file: fileOf(a) };
  }

  it("moves neither the maker nor the count of the Session, and tells of it each time the file comes", async () => {
    const { b, c, file } = await made();
    const before = state(b);
    for (let time = 0; time < 2; time += 1) expect([take(b, file, "merge"), state(b)]).toEqual([NEWER, before]);
    // What the third computer gets from it says nothing of the change either.
    expect([take(c, b), state(c)]).toEqual([[], before]);
    expect([take(c, file, "merge"), state(c)]).toEqual([NEWER, before]);
    expect([take(c, file), decision(c).origin]).toEqual([[], "user_requested"]);
    expect([take(b, c), decision(b).origin]).toEqual([[], "user_requested"]);
  });

  it("asks where the Session is changed after it, on the computer of either change and on a third one", async () => {
    const { a, b, c, file } = await made();
    expect(take(b, file, "merge")).toEqual(NEWER);
    b.db.prepare("UPDATE sessions SET title = 'Title B' WHERE id = ?").run(String(session(b).id));
    const changed = state(a);
    expect([take(a, b), state(a)]).toEqual([["sessions:both_changed"], changed]);
    expect(take(c, file)).toEqual([]);
    expect([take(c, b), state(c)]).toEqual([["sessions:both_changed"], changed]);
    expect([take(b, file), session(b).title]).toEqual([["sessions:both_changed"], "Title B"]);
  });
});
