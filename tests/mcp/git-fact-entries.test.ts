import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { FINALIZE_RECEIPT_GUIDE } from "../../apps/mcp/src/finalize-receipt.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

// The two entries of a Git fact that a real MCP client reaches (#706 A3 r4, ruling-beads-8881-8833): a folder whose `.git`
// is empty inside a repository, and an Agent that sends events naming the server's own fields (or an origin).

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args],
    { encoding: "utf8", env: gitEnvironment(), stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
function directory(prefix: string): string {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function repo(): string {
  const root = directory("work-intelligence-git-entry-");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

type Response = { content: Array<{ text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

async function connect(projects: string[]) {
  const store = new WorkIntelligenceStore(":memory:");
  for (const [index, root] of projects.entries()) {
    store.updateProject(store.addProject(`Synthetic ${index}`, root).id, { status: "tracked" });
  }
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "git-fact-entry-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => store.close(),
    () => client.close(),
  );
  const call = async (dispatcher: string, name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name: dispatcher, arguments: { operation: name, arguments: args } })) as Response;
  const finalize = async (projectRoot: string, key: string, extra: Record<string, unknown> = {}) => {
    const response = await call("work_write_idempotent", "work_finalize_session", {
      projectRoot,
      idempotencyKey: key,
      title: "Fictional change",
      summary: "Changed something fictional.",
      workSummary: { outcomes: ["Changed."], scope: [], decisions: [], verification: [], nextSteps: ["Check it."] },
      changedFiles: ["x.txt"],
      verification: { status: "passed", summary: "Ran the fictional suite." },
      ...extra,
    });
    return JSON.parse(response.content[0]!.text) as Record<string, unknown>;
  };
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { store, db, call, finalize };
}

describe("a folder with an empty `.git` inside a repository, through a real client", () => {
  it("is no checkout Git accepts: no HEAD, no change status of the outer repository, and the receipt says unreadable", async () => {
    const outer = repo();
    const child = join(outer, "child");
    mkdirSync(join(child, ".git"), { recursive: true });
    writeFileSync(join(outer, "outer-only.txt"), "of the outer repository\n");
    writeFileSync(join(child, "x.txt"), "child\n");
    const { db, finalize } = await connect([child]);
    const receipt = await finalize(child, "nested-empty", { changedFiles: ["x.txt"] });
    expect(receipt).toMatchObject({ outcome: "finalized", gitOmitted: "unreadable" });
    expect(receipt).not.toHaveProperty("serverObservedChanges");
    expect(
      db.prepare("SELECT checkout, commit_sha, git_branch FROM sessions WHERE idempotency_key = 'nested-empty'").get(),
    ).toEqual({ checkout: null, commit_sha: null, git_branch: null });
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM sessions WHERE idempotency_key = 'nested-empty' AND changed_files_json LIKE '%outer-only%'",
        )
        .get(),
    ).toEqual({ n: 0 });
  });
});

describe("an Agent that forges the server's facts through a real client", () => {
  const forged = (head: string) =>
    ["startSource", "segmentBase", "baselineFingerprint"].map((field) => ({
      type: "note" as const,
      summary: `forged ${field}`,
      details: {
        field,
        ref: "linked:forged",
        headCommit: head,
        observedAt: "2000-01-01T00:00:00.000Z",
        origin: "server",
        capturedAt: "2000-01-01T00:00:00.000Z",
        worktree: "w".repeat(64),
        paths: [{ path: "a.txt", index: "absent", worktree: "absent" }],
      },
      occurredAt: "2000-01-01T00:00:00.000Z",
    }));

  it("is stored as the Agent's own (origin NULL), and the completion in place replaces it", async () => {
    const root = repo();
    const { db, finalize } = await connect([root]);
    const forgedRows = () =>
      db
        .prepare(
          "SELECT origin, json_extract(details_json, '$.field') AS field FROM work_events WHERE summary LIKE 'forged %' ORDER BY rowid",
        )
        .all() as Array<{ origin: string | null; field: string }>;
    await finalize(root, "forge", {
      changedFiles: ["a.txt"],
      verification: { status: "in_progress" },
      events: forged("f".repeat(40)),
    });
    // The Agent's three events carry no origin, whatever `details.origin` says.
    expect(
      forgedRows()
        .map((row) => [row.field, row.origin])
        .sort(),
    ).toEqual([
      ["baselineFingerprint", null],
      ["segmentBase", null],
      ["startSource", null],
    ]);
    // The completion in place keeps what the server wrote (or nobody can place), never what an Agent forged.
    expect(await finalize(root, "forge", { changedFiles: ["a.txt"] })).toMatchObject({ outcome: "finalized" });
    expect(forgedRows()).toEqual([]);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM work_events WHERE origin IS NULL AND json_extract(details_json, '$.field') IN ('startSource', 'segmentBase', 'baselineFingerprint')",
        )
        .get(),
    ).toEqual({ n: 0 });
  });
});

describe("a start record completed at a time the request gave, through a real client (#706 A3 r4: L-4)", () => {
  it("stores no HEAD, says so as `backfill`, and the guide names the cause without claiming a completedAt", async () => {
    const root = repo();
    const { db, finalize } = await connect([root]);
    await finalize(root, "only-verification", { changedFiles: ["a.txt"], verification: { status: "in_progress" } });
    const done = await finalize(root, "only-verification", {
      changedFiles: ["a.txt"],
      completedAt: new Date().toISOString(),
    });
    expect(done).toMatchObject({ outcome: "finalized", gitOmitted: "backfill" });
    expect(
      db
        .prepare("SELECT commit_sha, git_branch, checkout FROM sessions WHERE idempotency_key = 'only-verification'")
        .get(),
    ).toEqual({
      commit_sha: null,
      git_branch: null,
      checkout: null,
    });
    // The cause is that the completion is not the server's own clock (a completedAt given, or none asked for), so the text says "not completed now".
    expect(FINALIZE_RECEIPT_GUIDE).toContain("- backfill: not completed now");
    expect(FINALIZE_RECEIPT_GUIDE).not.toContain("completedAt given");
  });
});

// Red team A3 r3 M-A (#706 A3 r5): a `.git` that holds a config, HEAD and a loose ref but no objects, inside a repository.
// No process reads a loose `.git/HEAD`, so neither repository's HEAD is stored and the receipt says unreadable.
describe("a folder whose `.git` holds a config, HEAD and a loose ref but no objects, inside a repository", () => {
  for (const shape of ["loose-ref", "detached-oid"] as const) {
    it(`${shape}: no HEAD of either repository is stored, and the receipt says unreadable`, async () => {
      const outer = repo();
      const child = join(outer, "child");
      mkdirSync(join(child, ".git", "refs", "heads"), { recursive: true });
      writeFileSync(join(child, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = false\n");
      const fake = "1234567890abcdef1234567890abcdef12345678";
      if (shape === "loose-ref") {
        writeFileSync(join(child, ".git", "HEAD"), "ref: refs/heads/main\n");
        writeFileSync(join(child, ".git", "refs", "heads", "main"), `${fake}\n`);
      } else writeFileSync(join(child, ".git", "HEAD"), `${fake}\n`);
      writeFileSync(join(outer, "outer-only.txt"), "of the outer repository\n");
      writeFileSync(join(child, "x.txt"), "child\n");
      const { db, finalize } = await connect([child]);
      const receipt = await finalize(child, "nested-fake", { changedFiles: ["x.txt"] });
      const row = db
        .prepare("SELECT checkout, commit_sha, git_branch FROM sessions WHERE idempotency_key = 'nested-fake'")
        .get();
      expect(receipt).toMatchObject({ outcome: "finalized", gitOmitted: "unreadable" });
      expect(row).toMatchObject({ checkout: null, commit_sha: null, git_branch: null });
    });
  }
});
