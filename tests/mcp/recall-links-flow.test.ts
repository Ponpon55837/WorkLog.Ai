// A2.4 (review MF1-c): recall is a ranked list without links; a Session's links are read from the Session, page by
// page, through the real MCP server.
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { readConnectionDatabaseId } from "../../packages/storage/src/data-revision-cache.js";
import { cursorForRow } from "../../packages/storage/src/query/keyset.js";
import { SESSION_LINKS_BY_WALK } from "../../packages/storage/src/query/keyset-specs.js";
import { LINK_READS } from "../../packages/storage/src/query/link-candidates.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// The empty page in the middle of a walk needs a spent meter: at 1 the meter is the page's own limit, so 140 links
// reach it. tests/storage/link-candidate-limit.test.ts runs the real constant.
vi.mock("../../packages/storage/src/query/link-candidates.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  LINK_CANDIDATE_METER: 1,
}));

interface Served {
  isError: boolean;
  length: number;
  bytes: number;
  value: Record<string, unknown>;
}

interface LinkItem {
  sessionId: string;
  voided?: true;
}

interface LinksPage {
  items: LinkItem[];
  completeness?: { state: string; reason?: string; nextCursor?: string };
}

type LinkKind = "live" | "voided" | "paused" | "removed";

const cleanups: Array<() => Promise<void> | void> = [];
const QUERY = "zeppelin harbour migration";
/** Text that costs more as JSON than as characters: Chinese, emoji (two UTF-16 units each) and escaped quotes. */
const MIXED = '齊柏林港口遷移 "quoted" \\path\\ 🚀🧭 zeppelin harbour migration';

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect() {
  const directory = makeTemporaryDirectory("work-intelligence-recall-links-");
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  const db = (store as unknown as { db: DatabaseSync }).db;
  const project = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root, { recursive: true });
    const record = store.addProject(`Synthetic ${name}`, root);
    store.updateProject(record.id, { status: "tracked" });
    return { id: record.id, root };
  };
  let key = 0;
  const finalize = (root: string, title: string, summary = `${title} summary.`) => {
    key += 1;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `recall-links-${key}`,
      title,
      summary,
      completedAt: new Date(Date.UTC(2026, 0, 1, 0, key)).toISOString(),
      workSummary: { outcomes: [summary], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [`src/file-${key}.ts`],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(`Could not finalize ${title}.`);
    return result.session.id;
  };
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "recall-links-flow", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  const read = async (operation: string, args: Record<string, unknown>): Promise<Served> => {
    const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: args } });
    const text = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")!.text!;
    return {
      isError: result.isError === true,
      length: text.length,
      bytes: Buffer.byteLength(text),
      value: JSON.parse(text) as Record<string, unknown>,
    };
  };
  return { store, db, project, finalize, read };
}

type Connected = Awaited<ReturnType<typeof connect>>;

/** Links `hub` to one new Session per kind, in order; a voided or paused-project Session is made so after the link. */
function linkKinds(f: Connected, hub: string, kinds: readonly LinkKind[], tracked: string, paused: string): void {
  const insert = f.db.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, 'related', 'web', ?)`,
  );
  kinds.forEach((kind, index) => {
    const other = f.finalize(kind === "paused" ? paused : tracked, `Neighbour ${hub.slice(0, 4)} ${index}`);
    const id = `link-${hub}-${index}`;
    // Both directions: even links are made by the hub, odd ones to it.
    if (index % 2 === 0) insert.run(id, hub, other, new Date(Date.UTC(2026, 1, 1, 0, 0, index)).toISOString());
    else insert.run(id, other, hub, new Date(Date.UTC(2026, 1, 1, 0, 0, index)).toISOString());
    if (kind === "voided")
      f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run("2026-03-01T00:00:00.000Z", other);
    if (kind === "removed")
      f.db.prepare("UPDATE session_links SET removed_at = ? WHERE id = ?").run("2026-03-01T00:00:00.000Z", id);
  });
}

/** Every live link of `hub` whose other Session is in a tracked project, in walk order: the complete query. */
function completeQuery(db: DatabaseSync, hub: string): string[] {
  return (
    db
      .prepare(
        `SELECT CASE WHEN l.session_id = ? THEN l.related_session_id ELSE l.session_id END AS other
           FROM session_links l
           JOIN sessions s ON s.id = CASE WHEN l.session_id = ? THEN l.related_session_id ELSE l.session_id END
           JOIN projects p ON p.id = s.project_id
          WHERE (l.session_id = ? OR l.related_session_id = ?) AND l.removed_at IS NULL AND p.status = 'tracked'
          ORDER BY l.walk_seq`,
      )
      .all(hub, hub, hub, hub) as Array<{ other: string }>
  ).map((row) => row.other);
}

describe("recall without links, links read from the Session (A2.4)", () => {
  it("serves recall without related, then walks the hit's links to complete through work_get_session", async () => {
    const f = await connect();
    const home = f.project("home");
    const pausedProject = f.project("paused");
    const hub = f.finalize(home.root, "Zeppelin harbour migration", "Moved the zeppelin harbour migration forward.");
    // 140 links: 40 of every kind (30 live ones, as a removed link is no candidate), then 70 links to a paused
    // project, then 30 more of every kind. A page decides 50 candidates: the first takes the 30 and 20 paused, the
    // second meets only paused links and is empty, the third reads the rest.
    const cycle: LinkKind[] = ["live", "voided", "paused", "removed"];
    const kinds: LinkKind[] = [
      ...Array.from({ length: 40 }, (_, index) => cycle[index % 4]!),
      ...Array.from({ length: 70 }, (): LinkKind => "paused"),
      ...Array.from({ length: 30 }, (_, index) => cycle[index % 4]!),
    ];
    linkKinds(f, hub, kinds, home.root, pausedProject.root);
    f.store.updateProject(pausedProject.id, { status: "paused" });

    // 1. Recall: no related, within the limits; and the links are not read for the output.
    buildProjections(f.store);
    const probed = withReadProbe(f.db, () => f.store.recall({ projectRoot: home.root, q: QUERY, limit: 5 }));
    // No link read runs (the ranking's own continuation query also names session_links, so the readers are named).
    const linkReads = new Set(Object.values(LINK_READS).map((sql) => sql.replace(/\s+/g, " ").trim()));
    expect([...probed.totals.bySql.keys()].filter((sql) => linkReads.has(sql))).toEqual([]);
    const recallFive = await f.read("work_recall", { projectRoot: home.root, q: QUERY, limit: 5 });
    const recallDefault = await f.read("work_recall", { projectRoot: home.root, q: QUERY });
    const hits = recallFive.value.hits as Array<Record<string, unknown>>;
    expect(hits[0]?.id).toBe(hub);
    for (const served of [recallFive, recallDefault]) {
      expect((served.value.hits as Array<Record<string, unknown>>).every((hit) => !("related" in hit))).toBe(true);
    }
    expect(recallFive.length).toBeLessThanOrEqual(2_400);
    expect(recallDefault.length).toBeLessThanOrEqual(3_500);

    // 2. The first links page in the detail mode: a voided endpoint is listed and flagged; paused and removed are not.
    const detail = await f.read("work_get_session", { sessionId: hub });
    const pages: LinksPage[] = [detail.value.links as LinksPage];
    // 3–4. Follow the cursor to the end; a page that met only paused links is empty and still has a cursor.
    while (pages.at(-1)!.completeness?.nextCursor !== undefined) {
      const next = await f.read("work_get_session", {
        sessionId: hub,
        linksCursor: pages.at(-1)!.completeness!.nextCursor,
      });
      expect(next.isError).toBe(false);
      expect(next.value.outcome).toBe("session_links_page");
      pages.push(next.value as unknown as LinksPage);
    }
    expect(pages.length).toBe(3);
    expect(pages[1]).toMatchObject({ items: [], completeness: { state: "partial", reason: "work_budget" } });
    const walked = pages.flatMap((page) => page.items);
    expect(walked.map((item) => item.sessionId)).toEqual(completeQuery(f.db, hub));
    expect(new Set(walked.map((item) => item.sessionId)).size).toBe(walked.length);
    expect(walked.filter((item) => item.voided === true)).toHaveLength(
      kinds.filter((kind) => kind === "voided").length,
    );
    for (const page of pages)
      expect(page.items.some((item) => item.voided === true) || page.items.length === 0).toBe(true);

    // 5. A cursor of another read mode is refused. The links page has one read mode ("detail"); this cursor names a mode
    // no reader uses, built by hand, as a guard for a later reader with another eligibility rule.
    const otherMode = cursorForRow(
      SESSION_LINKS_BY_WALK,
      { walk_seq: 1 },
      { filter: { sessionId: hub, mode: "supplement" } },
      { databaseId: readConnectionDatabaseId(f.db) },
    );
    const refused = await f.read("work_get_session", { sessionId: hub, linksCursor: otherMode });
    expect(refused.value).toMatchObject({ outcome: "invalid_cursor", reason: "other_query" });

    // The same recall with the hit's links gone is the same text.
    f.db.prepare("DELETE FROM session_links WHERE session_id = ? OR related_session_id = ?").run(hub, hub);
    const without = await f.read("work_recall", { projectRoot: home.root, q: QUERY, limit: 5 });
    expect(without.length).toBe(recallFive.length);
  });

  it("keeps five and eight high-degree hits with mixed text within 2,400 and 3,500 characters", async () => {
    const f = await connect();
    const home = f.project("home");
    const hubs = Array.from({ length: 10 }, (_, index) =>
      f.finalize(home.root, `${MIXED} ${index}`, `${MIXED}: 已完成 "step ${index}" \\ ✅ ${"detail ".repeat(20)}`),
    );
    for (const hub of hubs.slice(-4))
      linkKinds(
        f,
        hub,
        Array.from({ length: 60 }, (): LinkKind => "live"),
        home.root,
        home.root,
      );
    const five = await f.read("work_recall", { projectRoot: home.root, q: QUERY, limit: 5 });
    const eight = await f.read("work_recall", { projectRoot: home.root, q: QUERY });
    expect(five.value.hits).toHaveLength(5);
    expect(eight.value.hits).toHaveLength(8);
    // The measured case is the high-degree one: Sessions with 60 links are among the hits.
    const highDegree = new Set(hubs.slice(-4));
    const ids = (served: Served) => (served.value.hits as Array<{ id: string }>).map((hit) => hit.id);
    for (const served of [five, eight]) expect(ids(served).filter((id) => highDegree.has(id))).toHaveLength(4);
    expect(five.length).toBeLessThanOrEqual(2_400);
    expect(eight.length).toBeLessThanOrEqual(3_500);
    console.info(
      `Recall with high-degree mixed-text hits: ${JSON.stringify({
        recallFive: five.length,
        recallFiveBytes: five.bytes,
        recallDefault: eight.length,
        recallDefaultBytes: eight.bytes,
      })}`,
    );
  });

  it("serves a partial context to the Agent when a supplement link read was cut (MF1-c review, S1)", async () => {
    const f = await connect();
    const home = f.project("home");
    const source = f.finalize(home.root, "Zeppelin harbour migration", "Moved the zeppelin harbour migration forward.");
    // The source continues 40 voided Sessions, more than its parents read may pass over, and then a live parent.
    const titles = [
      ...Array.from({ length: 40 }, (_, index) => `Withdrawn mooring plan ${index}`),
      "Mooring mast survey",
    ];
    for (const title of titles) {
      const parent = f.finalize(home.root, title);
      f.store.linkSessions(
        { sessionId: source, relatedSessionId: parent, relation: "continues", linked: true },
        "agent",
      );
      if (title.startsWith("Withdrawn")) f.store.setSessionVoid({ sessionId: parent, voided: true, reason: "test" });
    }
    const served = await f.read("work_get_context", { projectRoot: home.root, task: QUERY });
    expect(served.isError).toBe(false);
    expect(served.value.completeness).toMatchObject({
      state: "partial",
      reason: "work_budget",
      unresumable: { window: "context.supplementLinks" },
    });
  });
});
