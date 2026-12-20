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
  function world() {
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

  it("is in the list and leaves the export as the stored column", () => {
    const { store, ids } = world();
    const listed = new Map(store.listSessions({}).map((session) => [session.id, session]));
    expect("checkout" in listed.get(ids.get("none")!)!).toBe(false);
    expect(listed.get(ids.get("main")!)!.checkout).toBe("main");
    const projectId = [...listed.values()][0]!.projectId;
    const exported = store.exportProjectData({ type: "project", projectId }).tables.sessions;
    // The export is the stored data: every row says its column, NULL included.
    expect(exported.map((row) => String(row.checkout)).sort()).toEqual(["linked:feature-x", "main", "null"]);
  });
});
