import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createReportSynthesisRequestInputSchema,
  finalizeSessionInputSchema,
  updateSessionMetadataInputSchema,
} from "../../packages/schema/src/index.js";
import { BackupExportStore } from "../../packages/storage/src/backup-export-store.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import {
  ProjectDataTransferError,
  StoredValueTooLargeError,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import {
  contentOf,
  fillRow,
  finalizeInput,
  maskedExport,
  nested,
  oracle,
  R,
  textOf,
  V,
} from "../helpers/write-bounds.js";
import { copyRows, type Fixture, fixture } from "../helpers/repro-fixture.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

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

const exported = (f: Fixture, projectId: string) => maskedExport(f, { projectIds: [projectId] });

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
    // A finalize has no mode to replace with: it is shortened and sent again.
    expect(error.message).toContain("send the call again with the same idempotencyKey");
    expect(f.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    const shorter = changedFilesProvenance.map((one) => ({ ...one, references: one.references.slice(0, 2) }));
    expect(session(f, root, "p", { changedFiles: files, changedFilesProvenance: shorter })).toBeTruthy();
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
      add({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        idempotency_key: `k${i}`,
        completed_at: `2026-03-${i % 2 ? "01" : "20"}T00:00:00.000Z`,
      });
    f.db.exec("COMMIT");
    const ask = (period: "month" | "day") =>
      f.store.createReportSynthesisRequest(
        createReportSynthesisRequestInputSchema.parse({
          idempotencyKey: "r",
          period,
          date: "2026-03-01",
          timeZone: "UTC",
        }) as never,
      );
    const error = refusalOf(() => ask("month"));
    expect(error.field).toBe("sourceSessionIds");
    expect(error.describe("zh-TW")).toContain("請改用較短的期間");
    expect(f.db.prepare("SELECT count(*) AS n FROM report_synthesis_requests").get()).toEqual({ n: 0 });
    ask("day");
    expect(f.db.prepare("SELECT count(*) AS n FROM report_synthesis_requests").get()).toEqual({ n: 1 });
  }, 60_000);

  it("refuses a report summary over a limit by the field of the request, and takes it shortened", () => {
    const f = fixture();
    const { root, id } = f.project("report");
    session(f, root);
    const asked = f.store.createReportSynthesisRequest(
      createReportSynthesisRequestInputSchema.parse({
        idempotencyKey: "r",
        period: "month",
        date: "2026-03-01",
        timeZone: "UTC",
      }) as never,
    ) as unknown as { request: { id: string } };
    const blocks = (n: number, unit = "w") => [{ title: "T", content: textOf(unit, n), sourceSessionIds: [] }];
    const publish = (more: object) =>
      f.store.saveReportSummary({
        requestId: asked.request.id,
        title: "Report",
        executiveSummary: "Fine.",
        highlights: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: [],
        generatedByAgent: "agent",
        promptVersion: "1",
        ...more,
      } as never);
    const wide = blocks(V - 1_000, "\u6f22");
    for (const [field, more] of [
      ["themes", { themes: blocks(V) }],
      ["nextSteps", { nextSteps: blocks(V) }],
      ["executiveSummary", { executiveSummary: "w".repeat(V + 1) }],
      ["report", { themes: wide, highlights: wide, risks: wide, decisions: wide, nextSteps: wide, comparison: wide }],
    ] as const) {
      const error = refusalOf(() => publish(more));
      expect(error.field).toBe(field);
      expect(error.message).toContain("Shorten the blocks and publish again.");
      expect(f.db.prepare("SELECT count(*) AS n FROM report_summaries").get()).toEqual({ n: 0 });
    }
    expect(publish({ themes: blocks(100) })).toMatchObject({ outcome: "report_summary_saved" });
    expect(overAfter(f, id)).toEqual([]);
  }, 60_000);

  const provenance = (files: number, reference: string) => ({
    changedFiles: Array.from({ length: files }, (_, i) => `src/f${i}.ts`),
    changedFilesProvenance: Array.from({ length: files }, (_, i) => ({
      path: `src/f${i}.ts`,
      sources: ["agent"],
      references: Array.from({ length: 20 }, (_, j) => `${j} ${reference}`),
    })),
  });
  const stored = (f: Fixture) =>
    f.db.prepare("SELECT length(changed_files_provenance_json) AS n FROM sessions").get() as { n: number } | undefined;

  it("refuses one finalize whose value is just past the limit", () => {
    const f = fixture();
    const { root } = f.project("just");
    const error = refusalOf(() => session(f, root, "k", provenance(115, "y".repeat(900))));
    expect(error.field).toBe("changedFilesProvenance");
    expect(error.excess.size).toBeLessThan(1.1 * V);
    expect(stored(f)).toBeUndefined();
  });

  it("completes a start record over a limit with a value that is over it by less", () => {
    const f = fixture();
    const { root } = f.project("less");
    session(f, root, "k", { verification: { status: "in_progress" } });
    const larger = provenance(125, "y".repeat(900)).changedFilesProvenance;
    f.db.prepare("UPDATE sessions SET changed_files_provenance_json = ?").run(JSON.stringify(larger));
    const { n } = stored(f)!;
    session(f, root, "k", provenance(115, "y".repeat(900)));
    expect(stored(f)!.n).toBeGreaterThan(V);
    expect(stored(f)!.n).toBeLessThan(n);
  });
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
        "Send a shorter value to replace it (mode `replace`; for file lists changedFilesMode `replace`, with changedFiles sent in the same call), " +
        "or record the rest in another Session linked to this one.",
    );
    expect(error.describe("zh-TW")).toBe(
      "summary 會變成 2,000,011 字元，上限是 2,000,000，目前是 2,000,005。這次沒有寫入任何資料。" +
        "請用取代的方式寫入較短的內容（摘要用 mode `replace`，檔案清單用 changedFilesMode `replace`，並在同一次呼叫連同 changedFiles 一起送），或另開一筆接續這筆的工作記下其餘部分。",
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

  it("measures the row as JSON, where a control character takes six bytes", () => {
    const f = fixture();
    const { root, id } = f.project("control");
    const sessionId = session(f, root);
    const text = "\u0001".repeat(Math.floor((R - 6_000) / 6 / 4));
    f.db
      .prepare("UPDATE sessions SET void_reason = ?, agent_model = ?, commit_sha = ?, git_branch = ?")
      .run(text, text, text, text);
    const error = refusalOf(() =>
      f.store.updateSessionSummary({ sessionId, idempotencyKey: "a", mode: "append", summary: "q".repeat(9_000) }),
    );
    expect(error.excess.limit).toBe("bytes");
    expect(overAfter(f, id)).toEqual([]);
  });

  it.each([
    [
      "a work summary",
      (f: Fixture, sessionId: string, scope: string[]) =>
        f.store.updateSessionWorkSummary(
          {
            sessionId,
            idempotencyKey: "w",
            mode: "patch",
            workSummary: { scope },
          } as never,
          "web",
        ),
    ],
    [
      "a Web save",
      (f: Fixture, sessionId: string, scope: string[]) =>
        f.store.saveSessionEdits(
          {
            sessionId,
            idempotencyKey: "w",
            baseVersion: (f.store.getSessionById(sessionId) as unknown as { writeRevision: string }).writeRevision,
            workSummary: { scope },
          } as never,
          "web",
        ),
    ],
    [
      "a verification",
      (f: Fixture, sessionId: string, gaps: string[]) =>
        f.store.updateSessionVerification(sessionId, { status: "passed", gaps }, "agent"),
    ],
  ])(
    "refuses %s that takes the whole row past the row limit, and takes a shorter one",
    (_, write) => {
      const f = fixture();
      const { root, id } = f.project("near");
      const sessionId = session(f, root);
      fillRow(f, sessionId);
      const held = contentOf(f);
      const error = refusalOf(() => write(f, sessionId, [`x${"\u0001".repeat(900)}x`]));
      expect(error).toMatchObject({ field: undefined, excess: { limit: "bytes" } });
      expect(contentOf(f)).toBe(held);
      write(f, sessionId, ["x"]);
      expect(contentOf(f)).not.toBe(held);
      expect(overAfter(f, id)).toEqual([]);
    },
    60_000,
  );

  it("voids, with a reason, a Session an older version stored past the row limit, and then deletes it", () => {
    const f = fixture({ onDisk: true });
    const { root, id } = f.project("discard");
    const sessionId = session(f, root);
    fillRow(f, sessionId, -5_000);
    expect(overAfter(f, id)).toEqual(["sessions:bytes"]);
    const voided = f.store.setSessionVoid({ sessionId, voided: true, reason: "r".repeat(1_000) });
    expect(voided).toMatchObject({ outcome: "session_void_updated", duplicate: false });
    f.store.deleteSession(sessionId);
    expect(overAfter(f, id)).toEqual([]);
    expect(() => f.store.writeProjectDataExport(everyProject(f.store), workspace())).not.toThrow();
  }, 60_000);
});

const transferRefusal = (f: Fixture, target: string) =>
  refused(() => f.store.writeProjectDataExport(everyProject(f.store), target));

function refused(write: () => unknown): ProjectDataTransferError {
  try {
    write();
  } catch (error) {
    if (error instanceof ProjectDataTransferError) return error;
    throw error;
  }
  throw new Error("The export was written.");
}

function workspace() {
  const directory = makeTemporaryDirectory("work-intelligence-oversize-");
  directories.push(directory);
  return join(directory, "export.json");
}

describe("write bounds: an export refuses what no import takes", () => {
  it("lists every value over a limit at once and leaves no file, an existing one untouched", () => {
    const f = fixture();
    const { root } = f.project("oversize");
    const ids = [session(f, root, "long"), session(f, root, "deep")];
    f.db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run("w".repeat(V + 1), ids[0]!);
    f.db
      .prepare("UPDATE work_events SET details_json = ? WHERE session_id = ?")
      .run(JSON.stringify(nested(101)), ids[1]!);
    fillRow(f, ids[1]!, -5_000);
    const target = workspace();
    const { code, limit, oversize } = transferRefusal(f, target);
    expect([code, limit]).toEqual(["export_too_large", "values"]);
    const over = oracle(maskedExport(f));
    expect(oversize!.total).toBe(over.length);
    expect(
      oversize!.items.map((item) => `${item.table}${item.column ? `.${item.column}` : ""}:${item.limit}`).sort(),
    ).toEqual(over);
    expect(oversize!.items[0]!.sessionTitle).toBeTruthy();
    expect(existsSync(target)).toBe(false);
    expect(existsSync(`${target}.later`)).toBe(false);
    writeFileSync(target, "kept");
    expect(() => f.store.writeProjectDataExport(everyProject(f.store), target)).toThrow();
    expect(readFileSync(target, "utf8")).toBe("kept");
  }, 60_000);

  it("names the first 20 and counts the rest, with the title masked", () => {
    const f = fixture();
    const { root } = f.project("many");
    const sessionId = session(f, root);
    f.db.prepare("UPDATE sessions SET title = ?").run("password: hunter2abcdef");
    const add = copyRows(f.db, "work_events", {
      id: "seed",
      session_id: sessionId,
      type: "note",
      summary: "E",
      occurred_at: "2026-03-01T00:00:00.000Z",
    });
    const long = "w".repeat(V + 1);
    for (let i = 0; i < 23; i += 1) add({ id: `event-${String(i).padStart(2, "0")}`, summary: long });
    const { oversize } = transferRefusal(f, workspace());
    expect(oversize?.total).toBe(23);
    expect(oversize?.items).toHaveLength(20);
    expect(oversize?.items[0]).toMatchObject({
      table: "work_events",
      column: "summary",
      limit: "length",
      size: V + 1,
      max: V,
    });
    expect(JSON.stringify(oversize)).not.toContain("hunter2");
  }, 60_000);

  it("measures the masked value, which is what an import reads", () => {
    const f = fixture();
    const { root } = f.project("masked");
    session(f, root);
    // Stored under the limit; masking replaces each short value with a longer marker.
    const text = "cookie:a=\n".repeat(150_000);
    expect(text.length).toBeLessThan(V);
    f.db.prepare("UPDATE sessions SET summary = ?").run(text);
    const { oversize } = transferRefusal(f, workspace());
    expect(oversize?.items[0]).toMatchObject({ table: "sessions", column: "summary", limit: "length" });
    expect(oversize!.items[0]!.size).toBeGreaterThan(V);
  });
});

describe("write bounds: an export of no project", () => {
  it("is refused by every storage export, leaving no file, and says why", async () => {
    const f = fixture({ onDisk: true });
    const directory = makeTemporaryDirectory("rt659-empty-");
    directories.push(directory);
    const path = join(directory, "none.sqlite");
    const target = join(directory, "export.json");
    new WorkIntelligenceStore(path).close();
    const database = new BackupExportStore(path, { expectedSchemaVersion: LATEST_SCHEMA_VERSION });
    const refusal = { code: "invalid_input", message: "請至少選擇一個要匯出的專案。" };
    const refused = () => {
      expect(() => f.store.exportProjectData(everyProject(f.store))).toThrow(expect.objectContaining(refusal));
      expect(() => f.store.writeProjectDataExport(everyProject(f.store), target)).toThrow(
        expect.objectContaining(refusal),
      );
      expect([existsSync(target), existsSync(`${target}.later`)]).toEqual([false, false]);
    };
    refused();
    await expect(database.exportProjectData(everyProject(f.store))).rejects.toMatchObject(refusal);
    await expect(database.writeProjectData(everyProject(f.store), target)).rejects.toMatchObject(refusal);
    expect(existsSync(target)).toBe(false);
    // Every project deleted for good is the same database to an export.
    const { root, id } = f.project("gone");
    f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "gone")) as never);
    f.store.writeProjectDataExport(everyProject(f.store), target);
    rmSync(target);
    f.store.deleteProject(id, "Repro gone");
    refused();
    database.close();
  });
});
