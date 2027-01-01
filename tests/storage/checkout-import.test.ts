import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { importedGitFacts } from "../../packages/storage/src/imported-git-facts.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { countedUp } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const OID = "d".repeat(40);
const OID64 = "e".repeat(64);
const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

function fixture(name: string) {
  const directory = makeTemporaryDirectory(`work-intelligence-checkout-import-${name}-`);
  directories.push(directory);
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  stores.push(store);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  return { directory, root, store, project };
}

describe("the import disposition of Git facts", () => {
  const row = (commit_sha: unknown, git_branch: unknown, checkout: unknown) =>
    ({ id: "s", commit_sha, git_branch, checkout }) as never;

  it("keeps a complete id (lower-cased) or an abbreviation of 7 or more digits, and drops everything else to NULL", () => {
    expect(importedGitFacts("sessions", row(OID.toUpperCase(), "main", null))).toMatchObject({ commit_sha: OID });
    expect(importedGitFacts("sessions", row(OID64, "main", null))).toMatchObject({ commit_sha: OID64 });
    expect(importedGitFacts("sessions", row("ABC1234", "main", null))).toMatchObject({ commit_sha: "abc1234" });
    expect(importedGitFacts("sessions", row("Not-A-Sha", "main", null))).toMatchObject({ commit_sha: null });
    expect(importedGitFacts("sessions", row(OID, ".invalid", null))).toMatchObject({ git_branch: null });
  });

  it("does not read checkout: where a commit was seen is what this machine saw, a file cannot say it (#706 A3 r4 F2)", () => {
    // The unit leaves the key alone; what is stored is decided by the columns the import writes (see below).
    const older = { id: "s", commit_sha: OID, git_branch: "main" } as never;
    expect(importedGitFacts("sessions", older)).toBe(older);
    expect(importedGitFacts("sessions", row(OID, "main", "main"))).toMatchObject({
      commit_sha: OID,
      git_branch: "main",
    });
  });
});

describe("importing a file", () => {
  function exported() {
    const source = fixture("source");
    const made = source.store.finalizeSession({
      projectRoot: source.root,
      idempotencyKey: "import-source",
      title: "Fictional source",
      summary: "Fictional work.",
      git: { branch: "main", commitSha: OID },
    });
    if (made.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    handle(source.store).prepare("UPDATE sessions SET checkout = 'main' WHERE id = ?").run(made.session.id);
    const bundle = source.store.exportProjectData({ projectIds: [source.project.id] });
    return { source, bundle, id: made.session.id };
  }
  const storedOf = (store: WorkIntelligenceStore, id: string) =>
    handle(store).prepare("SELECT commit_sha, git_branch, checkout FROM sessions WHERE id = ?").get(id) as
      { commit_sha: string | null; git_branch: string | null; checkout: string | null } | undefined;
  const LATER = "2999-01-01T00:00:00.000Z";

  it("never exports checkout or follow_worktrees", () => {
    const { source, bundle } = exported();
    expect(bundle.tables.sessions[0]).toMatchObject({ commit_sha: OID, git_branch: "main" });
    expect(bundle.tables.sessions[0]).not.toHaveProperty("checkout");
    expect(JSON.stringify(bundle)).not.toContain("follow_worktrees");
    expect(source.store.getSessionById(bundle.tables.sessions[0]!.id as string)).toMatchObject({ checkout: "main" });
  });

  it("reads a file that carries checkout without refusing it and never stores the value", () => {
    const { source, bundle, id } = exported();
    const template = bundle.tables.sessions[0]!;
    const variants: Array<[string, Record<string, unknown>]> = [
      ["kept", {}],
      ["abbrev-with-source", { commit_sha: "ABC1234" }],
      ["bad-source", { checkout: "linked:a/b" }],
      ["bad-commit", { commit_sha: "Not-A-Sha" }],
      ["bad-branch", { git_branch: ".invalid" }],
      ["upper-oid", { commit_sha: OID.toUpperCase() }],
    ];
    bundle.tables.sessions = variants.map(([name, change], index) => ({
      ...template,
      checkout: "main",
      ...change,
      id: index === 0 ? id : `imported-${name}`,
      idempotency_key: `import-${name}`,
    }));
    const target = fixture("target");
    handle(target.store).prepare("UPDATE projects SET follow_worktrees = 1 WHERE id = ?").run(target.project.id);
    const remap = [{ from: source.root, to: target.root }];
    const result = target.store.importProjectData({ bundle, remap, strategy: "newer-wins" } as never);
    expect(result.conflicts).toBeDefined();
    const stored = new Map(
      (
        handle(target.store).prepare("SELECT id, commit_sha, git_branch, checkout FROM sessions").all() as Array<{
          id: string;
          commit_sha: string | null;
          git_branch: string | null;
          checkout: string | null;
        }>
      ).map((entry) => [entry.id, entry]),
    );
    expect(stored.get(id)).toMatchObject({ commit_sha: OID, checkout: null });
    expect(stored.get("imported-abbrev-with-source")).toMatchObject({ commit_sha: "abc1234", checkout: null });
    expect(stored.get("imported-bad-source")).toMatchObject({ commit_sha: OID, checkout: null });
    expect(stored.get("imported-bad-commit")).toMatchObject({ commit_sha: null, checkout: null });
    expect(stored.get("imported-bad-branch")).toMatchObject({ git_branch: null });
    expect(stored.get("imported-upper-oid")).toMatchObject({ commit_sha: OID, checkout: null });
    // The project row came from the file and does not carry the grant: the machine's own value stays. Read by id: the
    // stored root is the real path, which differs from the temporary path on Windows (8.3 short names).
    const follow = handle(target.store)
      .prepare("SELECT follow_worktrees AS f FROM projects WHERE id = ?")
      .get(target.project.id) as { f: number } | undefined;
    expect(follow?.f).toBe(1);
  });

  describe("a newer row that updates a Session this machine observed (#706 A3 r4: F2)", () => {
    /** The Session is on the target with `checkout = main`; the file then replaces it with `change`. */
    function updated(change: Record<string, unknown>) {
      const { source, bundle, id } = exported();
      const target = fixture("update");
      const remap = [{ from: source.root, to: target.root }];
      target.store.importProjectData({ bundle, remap, strategy: "newer-wins" } as never);
      handle(target.store).prepare("UPDATE sessions SET checkout = 'main' WHERE id = ?").run(id);
      expect(storedOf(target.store, id)).toMatchObject({ commit_sha: OID, git_branch: "main", checkout: "main" });
      const sent = bundle.tables.sessions[0]!;
      const row = { ...sent, vv: countedUp(sent), updated_at: LATER, content_updated_at: LATER, ...change };
      target.store.importProjectData({
        bundle: { ...bundle, tables: { ...bundle.tables, sessions: [row] } },
        remap,
        strategy: "newer-wins",
      } as never);
      return storedOf(target.store, id);
    }

    it("clears the source when the file replaces the commit", () => {
      expect(updated({ commit_sha: "f".repeat(40) })).toMatchObject({ commit_sha: "f".repeat(40), checkout: null });
    });

    it("clears the source when the file replaces only the branch", () => {
      expect(updated({ git_branch: "release" })).toMatchObject({
        commit_sha: OID,
        git_branch: "release",
        checkout: null,
      });
    });

    it("clears the source when the file drops the commit", () => {
      expect(updated({ commit_sha: null, git_branch: null })).toMatchObject({ commit_sha: null, checkout: null });
    });

    it("keeps the source when the file leaves the commit and the branch as they are", () => {
      const stored = updated({ title: "Another title" });
      expect(stored).toMatchObject({ commit_sha: OID, git_branch: "main", checkout: "main" });
    });
  });
});
