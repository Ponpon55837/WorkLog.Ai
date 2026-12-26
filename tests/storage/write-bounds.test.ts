import { describe, expect, it } from "vitest";
import {
  createReportSynthesisRequestInputSchema,
  finalizeSessionInputSchema,
  updateSessionMetadataInputSchema,
} from "../../packages/schema/src/index.js";
import { StoredValueTooLargeError } from "../../packages/storage/src/index.js";
import { contentOf, fillRow, finalizeInput, nested, oracle, textOf, V } from "../helpers/write-bounds.js";
import { copyRows, type Fixture, fixture } from "../helpers/repro-fixture.js";

function session(f: Fixture, root: string, key = "k", more: object = {}) {
  const result = f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, key, more)) as never);
  return (result as unknown as { session: { id: string } }).session.id;
}

function refusalOf(write: () => unknown): StoredValueTooLargeError {
  try {
    write();
  } catch (error) {
    if (error instanceof StoredValueTooLargeError) return error;
    throw error;
  }
  throw new Error("The write was stored.");
}

const exported = (f: Fixture, projectId: string) => f.store.exportProjectData({ type: "project", projectId });

const overAfter = (f: Fixture, projectId: string) => oracle(exported(f, projectId));

describe("write bounds: one write", () => {
  it("refuses event details that masking or number spelling takes past the value limit, and stores nothing", () => {
    const f = fixture();
    const { root, id } = f.project("events");
    for (const [key, details] of [
      ["masked", { log: "cookie:a=\n".repeat(130_000) }],
      ["numbers", { n: Array.from({ length: 290_000 }, () => 1e20) }],
    ] as const) {
      const error = refusalOf(() => session(f, root, key, { events: [{ type: "note", summary: "E", details }] }));
      expect(error.field).toBe("events[0].details");
      expect(error.excess.size).toBeGreaterThan(V);
      expect(error.message).toContain(error.excess.size.toLocaleString("en-US"));
    }
    expect(f.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    expect(overAfter(f, id)).toEqual([]);
    expect(session(f, root, "masked")).toBeTruthy();
  });

  it("refuses the provenance one finalize builds past the value limit", () => {
    const f = fixture();
    const { root } = f.project("provenance");
    const files = Array.from({ length: 70 }, (_, i) => `src/f${i}.ts`);
    const changedFilesProvenance = files.map((path) => ({
      path,
      sources: ["agent"],
      references: Array.from({ length: 20 }, (_, n) => `${n} ${"cookie:a= \n".repeat(85)}`),
    }));
    const error = refusalOf(() => session(f, root, "p", { changedFiles: files, changedFilesProvenance }));
    expect(error.field).toBe("changedFilesProvenance");
    expect(f.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("takes details of exactly 100 levels and refuses 101 at the schema and in storage", () => {
    const f = fixture();
    const { root } = f.project("depth");
    const input = (depth: number, key: string) =>
      finalizeInput(root, key, { events: [{ type: "note", summary: "E", details: nested(depth) }] });
    expect(finalizeSessionInputSchema.safeParse(input(101, "no")).success).toBe(false);
    f.store.finalizeSession(finalizeSessionInputSchema.parse(input(100, "ok")) as never);
    const error = refusalOf(() => f.store.finalizeSession(input(101, "no") as never));
    expect(error.excess).toMatchObject({ limit: "depth", size: 101, max: 100 });
    expect(error.describe("zh-TW")).toBe(
      "events[0].details 會變成 101 層巢狀，上限是 100。這次沒有寫入任何資料。請縮短內容（留下結論，不必貼整段輸出），用同一個 idempotencyKey 重送。",
    );
    expect(error.message).toBe(
      "events[0].details would be 101 levels of nesting; the limit is 100. Nothing was stored. " +
        "Shorten it (keep the conclusion, not the whole output) and send the call again with the same idempotencyKey.",
    );
  });

  it("refuses details of any depth in linear time with a message, not a stack error", () => {
    for (const depth of [5_000, 180_000, 700_000]) {
      const text = JSON.stringify(
        finalizeInput("/tmp/x", "deep", { events: [{ type: "note", summary: "E", details: { n: "@@" } }] }),
      ).replace('"@@"', `${"[".repeat(depth)}${"]".repeat(depth)}`);
      const parsed = finalizeSessionInputSchema.safeParse(JSON.parse(text) as unknown);
      expect(parsed.error?.issues[0]).toMatchObject({
        path: ["events", 0, "details"],
        message: expect.stringContaining("nest deeper than 100 levels"),
      });
    }
    const wide = { n: Array.from({ length: 300_000 }, () => [1]) };
    expect(
      finalizeSessionInputSchema.safeParse(
        finalizeInput("/tmp/x", "wide", { events: [{ type: "note", summary: "E", details: wide }] }),
      ).success,
    ).toBe(true);
  });

  it("refuses a report request whose list of source Sessions passes the value limit", () => {
    const f = fixture();
    const { root } = f.project("sources");
    session(f, root);
    const add = copyRows(f.db, "sessions", f.db.prepare("SELECT * FROM sessions").get() as Record<string, unknown>);
    f.db.exec("BEGIN");
    for (let i = 0; i < 51_400; i += 1)
      add({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, idempotency_key: `k${i}` });
    f.db.exec("COMMIT");
    const error = refusalOf(() =>
      f.store.createReportSynthesisRequest(
        createReportSynthesisRequestInputSchema.parse({
          idempotencyKey: "r",
          period: "month",
          date: "2026-03-01",
          timeZone: "UTC",
        }) as never,
      ),
    );
    expect(error.field).toBe("sourceSessionIds");
    expect(error.describe("zh-TW")).toContain("請改用較短的期間");
    expect(f.db.prepare("SELECT count(*) AS n FROM report_synthesis_requests").get()).toEqual({ n: 0 });
  }, 60_000);
});

describe("write bounds: growth over many writes", () => {
  it("takes exactly the limit and refuses one more unit, astral text counting two", () => {
    for (const unit of ["w", "\u{1f600}"]) {
      const f = fixture();
      const { root, id } = f.project("exact");
      const sessionId = session(f, root);
      f.db.prepare("UPDATE sessions SET summary = ?").run(textOf(unit, V - 12));
      const append = (key: string, summary: string) =>
        f.store.updateSessionSummary({ sessionId, idempotencyKey: key, mode: "append", summary });
      const held = contentOf(f);
      const error = refusalOf(() => append("over", "0123456789A"));
      expect(error).toMatchObject({ field: "summary", held: V - 12, excess: { size: V + 1 } });
      expect(contentOf(f)).toBe(held);
      append("over", "0123456789");
      expect((exported(f, id).tables.sessions[0] as unknown as { summary: string }).summary).toHaveLength(V);
    }
  });

  it("refuses a merge that takes the changed files past the value limit, and a replacement is stored", () => {
    const f = fixture();
    const { root, id } = f.project("merge");
    const sessionId = session(f, root);
    const merge = (mode: "merge" | "replace", round: number) =>
      f.store.updateSessionMetadata(
        updateSessionMetadataInputSchema.parse({
          sessionId,
          changedFilesMode: mode,
          changedFiles: Array.from({ length: 200 }, (_, i) => `r${round}/f${i}-${"x".repeat(960)}`),
        }) as never,
      );
    let refused: StoredValueTooLargeError | undefined;
    for (let round = 0; round < 15 && !refused; round += 1) {
      const held = contentOf(f);
      try {
        merge("merge", round);
      } catch (error) {
        refused = error as StoredValueTooLargeError;
        expect(contentOf(f)).toBe(held);
      }
    }
    expect(refused).toBeInstanceOf(StoredValueTooLargeError);
    expect(refused!.excess).toMatchObject({ limit: "length", max: V });
    merge("replace", 99);
    expect(overAfter(f, id)).toEqual([]);
  });

  it("lets an older Session over a limit be edited and shortened, and refuses only what grows it", () => {
    const f = fixture();
    const { root, id } = f.project("legacy");
    const sessionId = session(f, root);
    f.db.prepare("UPDATE sessions SET summary = ?").run("w".repeat(V + 5));
    f.store.updateSessionTitle({ sessionId, idempotencyKey: "t", title: "New" } as never);
    f.store.updateSessionMetadata({ sessionId, changedFilesMode: "merge", changedFiles: ["src/b.ts"] });
    const error = refusalOf(() =>
      f.store.updateSessionSummary({ sessionId, idempotencyKey: "a", mode: "append", summary: "more" }),
    );
    expect(error.message).toBe(
      "summary would be 2,000,011 characters; the limit is 2,000,000 and it now holds 2,000,005. Nothing was stored. " +
        "Send a shorter value to replace it (mode `replace`, or changedFilesMode `replace` for file lists), " +
        "or record the rest in another Session linked to this one.",
    );
    expect(error.describe("zh-TW")).toBe(
      "summary 會變成 2,000,011 字元，上限是 2,000,000，目前是 2,000,005。這次沒有寫入任何資料。" +
        "請用取代的方式寫入較短的內容（摘要用 mode `replace`，檔案清單用 changedFilesMode `replace`），或另開一筆接續這筆的工作記下其餘部分。",
    );
    f.store.updateSessionSummary({ sessionId, idempotencyKey: "r", mode: "replace", summary: "Short." });
    expect(overAfter(f, id)).toEqual([]);
  });

  it("completes a start record that an older version stored over a limit, when the completion is not larger", () => {
    const f = fixture();
    const { root, id } = f.project("start");
    const start = finalizeInput(root, "s", { verification: { status: "in_progress" } });
    f.store.finalizeSession(finalizeSessionInputSchema.parse(start) as never);
    f.db.prepare("UPDATE sessions SET summary = ?").run("w".repeat(V + 5));
    session(f, root, "s", { summary: "Done." });
    expect(overAfter(f, id)).toEqual([]);
  });

  it("refuses a write that takes the whole row past the row limit though every value fits", () => {
    const f = fixture();
    const { root, id } = f.project("row");
    const sessionId = session(f, root);
    fillRow(f, sessionId);
    expect(overAfter(f, id)).toEqual([]);
    const error = refusalOf(() =>
      f.store.updateSessionSummary({
        sessionId,
        idempotencyKey: "a",
        mode: "append",
        summary: `x${"\u0001".repeat(19_000)}x`,
      }),
    );
    expect(error.field).toBeUndefined();
    expect(error.message).toMatch(/^The whole Session would be [\d,]+ bytes; the limit is 33,554,432\./);
    expect(error.describe("zh-TW")).toMatch(/^這筆工作記錄整筆會變成 [\d,]+ 位元組，/);
    expect(overAfter(f, id)).toEqual([]);
  }, 60_000);
});
