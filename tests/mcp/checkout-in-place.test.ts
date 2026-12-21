import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { FINALIZE_RECEIPT_GUIDE, toFinalizeReceipt } from "../../apps/mcp/src/finalize-receipt.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

// What the finalize receipt says of the checkout (#706 A3): its kind and where this call ran, never a worktree's name.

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
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function repo(): string {
  const root = directory("work-intelligence-receipt-checkout-");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return root;
}
function worktree(root: string, name: string): string {
  const path = join(directory("work-intelligence-receipt-wt-"), name);
  git(root, "worktree", "add", "-q", "-b", `b${name.length}-${name.slice(0, 8)}`, path);
  return realpathSync(path);
}

type Response = { content: Array<{ text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

async function connect(projects: string[]) {
  const store = new WorkIntelligenceStore(":memory:");
  for (const [index, root] of projects.entries()) {
    store.updateProject(store.addProject(`Synthetic ${index}`, root).id, { status: "tracked" });
  }
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "checkout-receipt-test", version: "1.0.0" });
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
      changedFiles: [],
      verification: { status: "passed", summary: "Ran the fictional suite." },
      ...extra,
    });
    return {
      response,
      text: JSON.parse(response.content[0]!.text) as Record<string, unknown> & { session?: Record<string, unknown> },
    };
  };
  const detail = async (sessionId: string) =>
    JSON.parse((await call("work_read", "work_get_session", { sessionId })).content[0]!.text) as Record<
      string,
      unknown
    >;
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { store, db, finalize, detail, call };
}

describe("the receipt names the kind of checkout, never the name of a worktree (R-name)", () => {
  for (const name of ["w", "n".repeat(64)]) {
    it(`a linked worktree named with ${name.length} character(s)`, async () => {
      const root = repo();
      // The folder name is what the checkout is called: as long as the schema lets one be.
      const path = worktree(root, name);
      const { finalize, detail } = await connect([path]);
      const { response, text } = await finalize(path, `name-${name.length}`);
      expect(text.session?.checkout).toBe("linked");
      expect(text.position).toBe("linked");
      expect(JSON.stringify(response.content)).not.toContain(name);
      expect(JSON.stringify(response.structuredContent)).not.toContain(name);
      const read = await detail(text.session!.id as string);
      expect(JSON.stringify(read)).toContain("linked:");
    });
  }

  it("a name no worktree may have gives no kind and no name", async () => {
    const root = repo();
    const path = worktree(root, "ok");
    // A 65-character name fits no worktree: the folder is then no checkout this server names.
    const { finalize } = await connect([path]);
    const { text } = await finalize(path, "name-65");
    expect(JSON.stringify(text)).not.toContain(path);
  });
});

describe("position and elsewhere (R-pos, R-else)", () => {
  it("a record stored as made in a worktree: its own replay is not elsewhere, another's is", async () => {
    const root = repo();
    const a = worktree(root, "a");
    const { finalize, db } = await connect([a]);
    const first = await finalize(a, "else-a");
    expect(first.text.session?.checkout).toBe("linked");
    expect(first.text.session).not.toHaveProperty("elsewhere");
    const replay = await finalize(a, "else-a");
    expect(replay.text).toMatchObject({ duplicate: true, position: "linked", session: { checkout: "linked" } });
    expect(replay.text.session).not.toHaveProperty("elsewhere");
    // Another worktree has the same kind and the same HEAD: only the whole label tells them apart.
    db.prepare("UPDATE sessions SET checkout = 'linked:b' WHERE idempotency_key = 'else-a'").run();
    const elsewhere = await finalize(a, "else-a");
    expect(elsewhere.text.session).toMatchObject({ checkout: "linked", elsewhere: true });
  });

  it("replayed from the main checkout, a linked record reads position main, checkout linked, elsewhere", async () => {
    const root = repo();
    const { finalize, db } = await connect([root]);
    await finalize(root, "pos-main");
    db.prepare("UPDATE sessions SET checkout = 'linked:z' WHERE idempotency_key = 'pos-main'").run();
    const replay = await finalize(root, "pos-main");
    expect(replay.text).toMatchObject({ position: "main", session: { checkout: "linked", elsewhere: true } });
  });

  it("registered root with a worktree beside it: a claim is unknown, shows no commit and no gitOmitted", async () => {
    const root = repo();
    worktree(root, "side");
    const head = git(root, "rev-parse", "HEAD");
    const { finalize } = await connect([root]);
    const { text } = await finalize(root, "pos-claim", { git: { commitSha: head } });
    expect(text).toMatchObject({ position: "main", session: { checkout: "unknown" } });
    expect(text).not.toHaveProperty("gitOmitted");
    expect(text.session).not.toHaveProperty("commitSha");
    const omitted = await finalize(root, "pos-none");
    expect(omitted.text).toMatchObject({ gitOmitted: "multiple_worktrees", session: { checkout: "unknown" } });
  });
});

describe("exclusions of the receipt's own keys (R-excl)", () => {
  const stored = ["main", "linked:a", "linked:" + "x".repeat(64), undefined];
  const commit = "a".repeat(40);
  it("holds for every combination of what a result can carry", () => {
    for (const checkout of stored) {
      for (const duplicate of [true, false]) {
        for (const gitOmitted of [undefined, "backfill", "multiple_worktrees", "unreadable"] as const) {
          for (const elsewhere of [undefined, true as const]) {
            // The store never makes these: nothing is omitted from a record that holds observed facts, and a record
            // with no checkout is no other checkout's.
            if (gitOmitted && checkout) continue;
            if (elsewhere && !checkout) continue;
            const result = {
              outcome: "finalized",
              duplicate,
              position: "main",
              ...(gitOmitted ? { gitOmitted } : {}),
              ...(elsewhere ? { elsewhere } : {}),
              session: {
                id: "00000000-0000-4000-8000-000000000001",
                changedFiles: [],
                verification: { status: "passed" },
                commitSha: commit,
                ...(checkout ? { checkout } : {}),
              },
            } as unknown as Parameters<typeof toFinalizeReceipt>[1];
            const text = JSON.parse(JSON.stringify(toFinalizeReceipt({ changedFiles: [] }, result))) as {
              session: Record<string, unknown>;
              gitOmitted?: string;
              duplicate: boolean;
            };
            if (duplicate) expect(text).not.toHaveProperty("gitOmitted");
            if (text.session.checkout === "unknown") expect(text.session).not.toHaveProperty("commitSha");
            if (text.gitOmitted) expect(text.session).not.toHaveProperty("commitSha");
            if (elsewhere) expect(text.session.checkout).not.toBe("unknown");
            expect(["main", "linked", "unknown"]).toContain(text.session.checkout);
          }
        }
      }
    }
  });
});

describe("the tool description's table (R-guide)", () => {
  it("has one line for each gitOmitted code, and says the checkout is a kind only", () => {
    expect(FINALIZE_RECEIPT_GUIDE).toContain("- backfill:");
    expect(FINALIZE_RECEIPT_GUIDE).toContain("- multiple_worktrees:");
    expect(FINALIZE_RECEIPT_GUIDE).toContain("- unreadable:");
    expect(FINALIZE_RECEIPT_GUIDE).toContain("`linked:<n>`");
    expect(FINALIZE_RECEIPT_GUIDE).toContain("work_get_session");
  });
});

describe("following the text of gitOmitted (M-5)", () => {
  /** A request that stores no HEAD, for each cause the table names. */
  const causes: Record<string, (root: string) => Record<string, unknown>> = {
    backfill: () => ({ completedAt: "2026-01-01T00:00:00.000Z" }),
    multiple_worktrees: (root) => {
      worktree(root, "side");
      return {};
    },
    unreadable: (root) => {
      // A census that cannot be read: the worktrees entry of the git dir is not a directory.
      writeFileSync(join(root, ".git", "worktrees"), "not a directory\n");
      return {};
    },
  };

  for (const [cause, prepare] of Object.entries(causes)) {
    it(`${cause}: sending your checkout's full HEAD as the guide says stores it`, async () => {
      const root = repo();
      const extra = prepare(root);
      const head = git(root, "rev-parse", "HEAD");
      const { finalize, call, db } = await connect([root]);
      const { text } = await finalize(root, `follow-${cause}`, extra);
      expect(text.gitOmitted).toBe(cause);
      // The sentence of the guide is the instruction: read the parameter and the tool from it, as an Agent does.
      const instruction = /send your checkout's full HEAD as (\S+) via (\w+)/.exec(FINALIZE_RECEIPT_GUIDE);
      expect(instruction).not.toBeNull();
      const [, parameter, tool] = instruction!;
      const [outer, inner] = parameter!.split(".");
      const response = await call("work_write_overwrite", tool!, {
        sessionId: text.session!.id,
        [outer!]: { [inner!]: head },
      });
      expect(response.isError).not.toBe(true);
      expect(JSON.parse(response.content[0]!.text)).toMatchObject({ outcome: "updated" });
      expect(
        db.prepare("SELECT commit_sha, checkout FROM sessions WHERE idempotency_key = ?").get(`follow-${cause}`),
      ).toEqual({ commit_sha: head, checkout: null });
    });
  }
});
