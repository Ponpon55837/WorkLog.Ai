import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { toSessionDigest } from "../../packages/storage/src/digest.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const OID = "d".repeat(40);
const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

// #706 A2b: a read leaves `checkout` out when nothing was observed (the column is NULL) and says `main` or `linked:<name>`
// otherwise. The key's absence is the "no observation" of rule I_src; an output that wrote `unknown` would cost every
// legacy row 21 characters of a budgeted page, and one that left a source out would read as no observation.
describe("a read of sessions.checkout", () => {
  function world(origin = false) {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-checkout-read-"));
    directories.push(directory);
    const root = join(directory, "orchard");
    mkdirSync(root);
    const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
    stores.push(store);
    const project = store.addProject("Orchard", root);
    store.updateProject(project.id, { status: "tracked" });
    const ids = new Map<string, string>();
    for (const [name, checkout] of [
      ...(origin ? ([["origin", null]] as const) : []),
      ["none", null],
      ["main", "main"],
      ["linked", "linked:feature-x"],
    ] as const) {
      const made = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `read-${name}`,
        title: `Fictional ${name}`,
        summary: "Fictional work.",
        git: { branch: "main", commitSha: OID },
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: [`Fictional ${name} item`],
        },
      });
      if (made.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      handle(store).prepare("UPDATE sessions SET checkout = ? WHERE id = ?").run(checkout, made.session.id);
      ids.set(name, made.session.id);
    }
    return { store, ids };
  }

  it("has the key only for an observed source, in the record and in the digest", () => {
    const { store, ids } = world();
    const record = (name: string) => store.getSessionById(ids.get(name)!)!;
    expect("checkout" in record("none")).toBe(false);
    expect(record("main").checkout).toBe("main");
    expect(record("linked").checkout).toBe("linked:feature-x");
    expect("checkout" in toSessionDigest(record("none"), [])).toBe(false);
    expect(toSessionDigest(record("main"), []).checkout).toBe("main");
    expect(toSessionDigest(record("linked"), []).checkout).toBe("linked:feature-x");
    expect(JSON.stringify(record("none"))).not.toContain("unknown");
  });

  it("is in the list and is not in the export (it is this computer's own, #706 A3 r4 F2)", () => {
    const { store, ids } = world();
    const listed = new Map(store.listSessions({}).map((session) => [session.id, session]));
    expect("checkout" in listed.get(ids.get("none")!)!).toBe(false);
    expect(listed.get(ids.get("main")!)!.checkout).toBe("main");
    const projectId = [...listed.values()][0]!.projectId;
    const exported = store.exportProjectData({ type: "project", projectId }).tables.sessions;
    // The export carries the commit and the branch, never where this computer saw them.
    expect(exported).toHaveLength(3);
    for (const row of exported) expect(row).not.toHaveProperty("checkout");
  });

  it("is in the selected Git of work_get_session, absent for a record without a source", () => {
    const { store, ids } = world();
    const git = (name: string) => {
      const read = store.getSessionDetailForAgent({ sessionId: ids.get(name)!, select: ["session.git"] });
      if (read.outcome !== "session_detail") throw new Error("Expected a Session detail.");
      return read.session;
    };
    expect("checkout" in git("none")).toBe(false);
    expect(git("none")).toMatchObject({ commitSha: OID, gitBranch: "main" });
    expect(git("main")).toMatchObject({ commitSha: OID, gitBranch: "main", checkout: "main" });
    expect(git("linked").checkout).toBe("linked:feature-x");
  });

  it("is on the cleanup review's evidence card for a Session that has a source", () => {
    const { store, ids } = world(true);
    const [project] = store.listProjects();
    const created = store.createOutstandingCleanupRequest({ projectId: project!.id, idempotencyKey: "cleanup-card" });
    if (created.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected a cleanup request.");
    const context = store.getOutstandingCleanupContext({ requestId: created.request.id });
    if (!("sessions" in context)) throw new Error("Expected a cleanup context.");
    const cards = new Map(context.sessions.map((card) => [card.id, card]));
    expect(cards.size).toBe(3);
    expect("checkout" in cards.get(ids.get("none")!)!).toBe(false);
    expect(cards.get(ids.get("main")!)!.checkout).toBe("main");
    expect(cards.get(ids.get("linked")!)!.checkout).toBe("linked:feature-x");
  });
});
