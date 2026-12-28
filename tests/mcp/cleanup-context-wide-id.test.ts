import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { connect, openWorld, times, type World } from "./write-receipt-bounds/harness.js";
import { hours } from "./write-receipt-bounds/shared.js";

type Json = Record<string, unknown>;

const WIDE = "w".repeat(30_000);
const SOURCES = 3;
const worlds: World[] = [];

afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});

/** Gives every id of `table` a wide one, with its references, as only an import could have brought it. */
function widen(db: DatabaseSync, table: string, references: ReadonlyArray<[table: string, column: string]>): void {
  const rows = db.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: string }>;
  rows.forEach(({ id }, index) => {
    if (id.length === 200) return;
    for (const [target, column] of [[table, "id"] as const, ...references]) {
      db.prepare(`UPDATE ${target} SET ${column} = ? WHERE ${column} = ?`).run(`${index}${WIDE}`, id);
    }
  });
}

describe("work_get_outstanding_cleanup_context with ids too wide to show", () => {
  it("marks them, sends no part of them, and keeps each page within one answer", async () => {
    const world = await openWorld();
    worlds.push(world);
    for (const index of times(SOURCES, (value) => value)) {
      world.seedSession(`source-${index}`, {
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [`Next ${index}`] },
        completedAt: hours(index),
      });
    }
    const later = world.seedSession("later", { completedAt: hours(SOURCES) });
    world.store.requestOutstandingCleanup({ projectRoot: world.root });
    // Two writes in one millisecond would not be one after the other.
    const requested = Date.now();
    while (Date.now() === requested);
    world.seedSession("after-the-request");
    const db = (world.store as unknown as { db: DatabaseSync }).db;
    db.exec("PRAGMA foreign_keys = OFF");
    // One id a proposal still accepts stays as it is.
    const kept = "k".repeat(200);
    db.prepare("UPDATE sessions SET id = ? WHERE id = ?").run(kept, later.id);
    widen(db, "sessions", [
      ["outstanding_items", "source_session_id"],
      ["outstanding_cleanup_request_items", "source_session_id"],
    ]);
    widen(db, "outstanding_items", [["outstanding_cleanup_request_items", "item_id"]]);
    widen(db, "outstanding_cleanup_requests", [["outstanding_cleanup_request_items", "request_id"]]);
    db.exec("PRAGMA foreign_keys = ON");

    const client = await connect(world.store);
    const pages: Json[] = [];
    let cursor: string | undefined;
    do {
      const response = await client.callTool({
        name: "work_read",
        arguments: {
          operation: "work_get_outstanding_cleanup_context",
          arguments: { projectRoot: world.root, ...(cursor && { cursor }) },
        },
      });
      const { text } = (response.content as Array<{ text: string }>)[0]!;
      const structured = response.structuredContent ? JSON.stringify(response.structuredContent).length : 0;
      expect(Math.max(text.length, structured)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(text).not.toContain("wwwwwwww");
      const page = JSON.parse(text) as Json;
      expect(page.outcome, text.slice(0, 300)).toBe("outstanding_cleanup_context");
      pages.push(page);
      cursor = (page.completeness as { nextCursor?: string } | undefined)?.nextCursor;
    } while (cursor);
    await client.close();

    const rows = (key: string) => pages.flatMap((page) => page[key] as Json[]);
    expect(rows("items")).toHaveLength(SOURCES);
    for (const item of rows("items")) {
      expect(item).toMatchObject({ idOmitted: "too_wide", sourceSessionIdOmitted: "too_wide" });
      expect(item).not.toHaveProperty("id");
      expect(item).not.toHaveProperty("sourceSessionId");
    }
    const after = (pages[0]!.completedAfterRequest as { sessions: Json[] }).sessions;
    expect(after.length).toBeGreaterThan(0);
    expect(rows("sessions").length).toBeGreaterThan(0);
    expect(rows("sessions").map((session) => session.id)).toContain(kept);
    for (const session of [...rows("sessions"), ...after].filter((row) => row.id !== kept)) {
      expect(session).toMatchObject({ idOmitted: "too_wide" });
      expect(session).not.toHaveProperty("id");
    }
    for (const page of pages) expect(page.request).toMatchObject({ idOmitted: "too_wide" });
  });

  it("keeps the refusal of a request in progress elsewhere within one answer", async () => {
    const world = await openWorld();
    worlds.push(world);
    world.seedSession("source", {
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Next"] },
      completedAt: hours(0),
    });
    world.store.requestOutstandingCleanup({ projectRoot: world.root });
    const db = (world.store as unknown as { db: DatabaseSync }).db;
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE outstanding_cleanup_requests SET status = 'elsewhere'").run();
    db.prepare("UPDATE projects SET name = ?").run(WIDE);
    widen(db, "outstanding_cleanup_requests", [["outstanding_cleanup_request_items", "request_id"]]);
    db.exec("PRAGMA foreign_keys = ON");

    const client = await connect(world.store);
    const response = await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_outstanding_cleanup_context", arguments: { projectRoot: world.root } },
    });
    await client.close();

    const { text } = (response.content as Array<{ text: string }>)[0]!;
    expect(text.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    const answer = JSON.parse(text) as Json;
    expect(answer, text.slice(0, 300)).toMatchObject({
      outcome: "request_not_open",
      request: { status: "elsewhere", idOmitted: "too_wide", projectNameTruncated: true },
    });
    expect(answer.request).not.toHaveProperty("id");
  });
});
