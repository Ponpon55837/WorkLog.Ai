import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { importedGitFacts } from "../../packages/storage/src/project-data-stored-lists.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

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
  const directory = mkdtempSync(join(tmpdir(), `work-intelligence-checkout-import-${name}-`));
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

  it("keeps a source beside a complete id (lower-cased) or none, and drops everything else to NULL", () => {
    expect(importedGitFacts("sessions", row(OID.toUpperCase(), "main", "main"))).toMatchObject({
      commit_sha: OID,
      checkout: "main",
    });
    expect(importedGitFacts("sessions", row(OID64, "main", "linked:wt"))).toMatchObject({ checkout: "linked:wt" });
    expect(importedGitFacts("sessions", row(null, null, "main"))).toMatchObject({ checkout: "main" });
    // A source beside an abbreviation would fail the column CHECK and so the whole file: it becomes a claim instead.
    expect(importedGitFacts("sessions", row("abc1234", "main", "main"))).toMatchObject({
      commit_sha: "abc1234",
      checkout: null,
    });
    for (const bad of ["MAIN", "linked:", "linked:a/b", "linked:a\\b", "linked:.", "linked:..", "elsewhere", "", 7]) {
      expect(importedGitFacts("sessions", row(OID, "main", bad)), String(bad)).toMatchObject({ checkout: null });
    }
    // 255 characters is a name, 256 is not (the folder name limit of a worktree).
    expect(importedGitFacts("sessions", row(OID, "main", `linked:${"n".repeat(255)}`))).toMatchObject({
      checkout: `linked:${"n".repeat(255)}`,
    });
    expect(importedGitFacts("sessions", row(OID, "main", `linked:${"n".repeat(256)}`))).toMatchObject({
      checkout: null,
    });
  });

  it("returns a row of an older file, which has no checkout, as it is", () => {
    const older = { id: "s", commit_sha: OID, git_branch: "main" } as never;
    expect(importedGitFacts("sessions", older)).toBe(older);
  });
});

describe("importing a file with the column", () => {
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
    const bundle = source.store.exportProjectData({ type: "project", projectId: source.project.id });
    return { source, bundle, id: made.session.id };
  }

  it("exports checkout and never exports follow_worktrees", () => {
    const { source, bundle } = exported();
    expect(bundle.tables.sessions[0]).toMatchObject({ checkout: "main", commit_sha: OID });
    expect(JSON.stringify(bundle)).not.toContain("follow_worktrees");
    expect(source.store.getSessionById(bundle.tables.sessions[0]!.id as string)).toMatchObject({ checkout: "main" });
  });

  it("stores each disposition, never refuses the file, and leaves a project's grant as the machine had it", () => {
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
    expect(stored.get(id)).toMatchObject({ commit_sha: OID, checkout: "main" });
    expect(stored.get("imported-abbrev-with-source")).toMatchObject({ commit_sha: "abc1234", checkout: null });
    expect(stored.get("imported-bad-source")).toMatchObject({ commit_sha: OID, checkout: null });
    expect(stored.get("imported-bad-commit")).toMatchObject({ commit_sha: null, checkout: null });
    expect(stored.get("imported-bad-branch")).toMatchObject({ git_branch: null });
    expect(stored.get("imported-upper-oid")).toMatchObject({ commit_sha: OID, checkout: "main" });
    // The project row came from the file and does not carry the grant: the machine's own value stays. Read by id: the
    // stored root is the real path, which differs from the temporary path on Windows (8.3 short names).
    const follow = handle(target.store)
      .prepare("SELECT follow_worktrees AS f FROM projects WHERE id = ?")
      .get(target.project.id) as { f: number } | undefined;
    expect(follow?.f).toBe(1);
  });
});
