// adv-675 part 6: the same rulings through the REST API and the MCP tools. Synthetic data only.
import { createServer, type Server } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { isPrivateBlock, listItemsOfText, listTextOf, listTextRange } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const PB = "[REDACTED:private_block]";
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function seeded(status: "passed" | "in_progress" = "passed") {
  const directory = makeTemporaryDirectory("adv675-apps-");
  const root = join(directory, "project");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
  );
  const project = store.addProject("Apps", root);
  store.updateProject(project.id, { status: "tracked" });
  const made = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "apps",
    title: "Apps",
    summary: "Apps summary.",
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: ["Next"] },
    changedFiles: ["src/a.ts"],
    verification: { status },
  } as never) as Any;
  const sessionId = made.session.id as string;
  const read = () => store.getSessionById(sessionId) as Any;
  return { store, root, sessionId, read };
}

async function rest(store: WorkIntelligenceStore) {
  const server: Server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address() as { port: number };
  return async (method: string, path: string, body: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Any };
  };
}

/** What the editor does: its text becomes list items, and a stretch chosen in its text becomes a range of the list. */
function editorSelection(field: string, text: string, from: string, to: string) {
  const start = text.indexOf(from);
  const range = listTextRange(text, start, text.indexOf(to, start) + to.length)!;
  return { items: listItemsOfText(text), block: { field, ...range } };
}

describe("Web: one save over REST", () => {
  it("a chosen block in an editor text with blank lines and padding is the block the server hides", async () => {
    const s = seeded();
    const call = await rest(s.store);
    const text = "  First line  \n\n   keep <private>secret one\n\n   still secret</private> tail  \n  Last ";
    const picked = editorSelection("workSummary.outcomes", text, "<private>", "</private>");
    expect(isPrivateBlock(listTextOf(picked.items), picked.block.start, picked.block.end)).toBe(true);
    const summary = "S <private>s</private>";
    const answer = await call("PUT", `/api/sessions/${s.sessionId}/edits`, {
      idempotencyKey: "web-1",
      title: "Renamed",
      summary,
      workSummary: { outcomes: picked.items },
      verification: { status: "failed", summary: "bad" },
      baseVersion: s.read().writeRevision,
      privateBlocks: [{ field: "summary", start: 2, end: summary.length }, picked.block],
    });
    expect(answer.status).toBe(200);
    expect(answer.body.outcome).toBe("session_edits_saved");
    const now = s.read();
    expect(now.title).toBe("Renamed");
    expect(now.summary).toBe(`S ${PB}`);
    expect(JSON.stringify(now.workSummary.outcomes)).not.toContain("secret");
    expect(now.workSummary.outcomes[0].text ?? now.workSummary.outcomes[0]).toBe("First line");
    expect(now.verification.status).toBe("failed");
  });

  it("a selection alone is a save; a stale one is 409 and stores nothing of any part", async () => {
    const s = seeded();
    const call = await rest(s.store);
    const base = s.read().writeRevision;
    const first = await call("PATCH", `/api/sessions/${s.sessionId}/title`, { title: "Other tab" });
    expect(first.status).toBe(200);
    const before = JSON.stringify(s.read());
    const summary = "Apps summary. <private>x</private>";
    const stale = await call("PUT", `/api/sessions/${s.sessionId}/edits`, {
      idempotencyKey: "web-2",
      title: "Mine",
      summary,
      verification: { status: "failed" },
      baseVersion: base,
      privateBlocks: [{ field: "summary", start: 14, end: summary.length }],
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("conflict");
    expect(stale.body.details.outcome).toBe("session_edits_stale");
    expect(stale.body.details.currentVersion).toBe(s.read().writeRevision);
    expect(JSON.stringify(s.read())).toBe(before);
    const patched = await call("PATCH", `/api/sessions/${s.sessionId}/summary`, {
      idempotencyKey: "web-3",
      mode: "replace",
      summary,
      privateSelection: { baseVersion: base, blocks: [{ start: 14, end: summary.length }] },
    });
    expect(patched.status).toBe(409);
    const again = await call("PUT", `/api/sessions/${s.sessionId}/edits`, {
      idempotencyKey: "web-2",
      summary,
      baseVersion: s.read().writeRevision,
      privateBlocks: [{ field: "summary", start: 14, end: summary.length }],
    });
    expect(again.status).toBe(200);
    expect(s.read().summary).toBe(`Apps summary. ${PB}`);
  });

  it("a refused write carries the store's code beside its sentence", async () => {
    const s = seeded();
    const call = await rest(s.store);
    const path = `/api/sessions/${s.sessionId}`;
    const save = (title: string) =>
      call("PUT", `${path}/edits`, { idempotencyKey: "web-code", title, baseVersion: s.read().writeRevision });
    expect((await save("One")).status).toBe(200);
    const conflict = await save("Two");
    expect(conflict.status).toBe(409);
    expect(conflict.body.details).toMatchObject({
      outcome: "session_edits_idempotency_conflict",
      cause: "content_differs",
      reason: expect.any(String),
    });
    const link = await call("POST", `${path}/links`, { relatedSessionId: s.sessionId, relation: "related" });
    expect(link.body).toMatchObject({ outcome: "invalid_link", code: "same_session", reason: expect.any(String) });
    const metadata = await call("PATCH", `${path}/metadata`, { appliedKnowledgeIds: ["missing"] });
    expect(metadata.body.knowledgeWarningItems).toEqual([{ id: "missing", code: "applied_not_found" }]);
    s.store.setSessionVoid({ sessionId: s.sessionId, voided: true, reason: "Test" });
    const evidence = await call("POST", `${path}/evidence`, { kind: "test", reference: "synthetic.log" });
    expect(evidence.body).toMatchObject({ outcome: "skipped", cause: "session_voided", reason: expect.any(String) });
    // Its text is written as any other's: only what is attached waits for the Session to be restored.
    const title = await call("PATCH", `${path}/title`, { title: "Three" });
    expect(title.body).toMatchObject({ outcome: "title_updated", session: { title: "Three", voided: {} } });
  });

  it("property: a block of the editor's text maps to a whole block of the list text", () => {
    let seed = 20261211;
    const next = (n: number) => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) % n;
    const bits = ["a", "bc", " ", "  ", "\n", "\n\n", " \n ", "\t", "x y"];
    let checked = 0;
    for (let round = 0; round < 20000; round += 1) {
      const piece = () => Array.from({ length: next(4) }, () => bits[next(bits.length)]).join("");
      const text = `${piece()}<private>${piece()}q${piece()}</private>${piece()}`;
      const start = text.indexOf("<private>");
      const end = text.indexOf("</private>") + "</private>".length;
      const range = listTextRange(text, start, end);
      const listed = listTextOf(listItemsOfText(text));
      expect(range, JSON.stringify(text)).toBeDefined();
      expect(isPrivateBlock(listed, range!.start, range!.end), JSON.stringify({ text, listed, range })).toBe(true);
      checked += 1;
    }
    expect(checked).toBe(20000);
  });
});
