import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { ROOT, World, accept, done, folder, note, storage, symptom, tick } from "./lib.mjs";

const { createWorkIntelligenceMcpServer } = await import(pathToFileURL(join(ROOT, "apps/mcp/dist/server.js")).href);
const sdk = createRequire(join(ROOT, "apps/mcp/package.json"));
const esm = (name) => import(pathToFileURL(sdk.resolve(name).replace("/cjs/", "/esm/")).href);
const { Client } = await esm("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await esm("@modelcontextprotocol/sdk/inMemory.js");

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const commit = (cwd, name) => {
  writeFileSync(join(cwd, name), `${name}\n`);
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", name);
  return git(cwd, "rev-parse", "HEAD");
};

async function connect(w) {
  const server = createWorkIntelligenceMcpServer(w.store, "0.0.0", storage.LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "synthetic-agent", version: "1.0.0" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
  const call = async (dispatcher, operation, args) => {
    tick();
    const answer = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    return JSON.parse(answer.content[0].text);
  };
  const finalize = async (key, more = {}) => {
    const receipt = await call("work_write_idempotent", "work_finalize_session", {
      projectRoot: w.root,
      idempotencyKey: key,
      title: key,
      summary: `${key} summary.`,
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["a.txt"],
      verification: { status: "passed" },
      ...more,
    });
    const row = w.db.prepare("SELECT id, commit_sha, git_branch FROM sessions WHERE idempotency_key = ?").get(key);
    return { id: row?.id, stored: [row?.commit_sha ?? null, row?.git_branch ?? null], omitted: receipt.gitOmitted ?? receipt.session?.gitOmitted };
  };
  return { call, finalize, close: () => client.close() };
}

const w = new World();
git(w.root, "init", "-q", "-b", "main");
const first = commit(w.root, "a.txt");
const head = commit(w.root, "b.txt");
const mcp = await connect(w);
const plain = await mcp.finalize("plain");
accept(1, "one checkout, work just done: HEAD is stored", [plain.stored, plain.omitted], [[head, "main"], undefined]);

const past = { completedAt: "2029-12-01T08:00:00.000Z" };
const backfill = await mcp.finalize("backfill", past);
symptom("a backfill stores no HEAD", backfill.stored, [null, null]);
accept(2, "the receipt says backfill", backfill.omitted, "backfill");
const listed = async (sha) =>
  JSON.stringify(await mcp.call("work_read", "work_list_sessions", { projectRoot: w.root, commitSha: sha })).includes(backfill.id);
accept(6, "the root's HEAD does not find it", await listed(head), false);
await mcp.call("work_write_overwrite", "work_update_session_metadata", { sessionId: backfill.id, git: { branch: "main", commitSha: first } });
accept(6, "after the commit is sent it is found by it", await listed(first), true);
const sent = await mcp.finalize("backfill-sent", { ...past, git: { branch: "main", commitSha: first } });
accept(5, "a backfill that sends git stores what was sent", [sent.stored, sent.omitted], [[first, "main"], undefined]);

const side = join(folder("side"), "wt");
git(w.root, "worktree", "add", "-q", "-b", "feature", side);
const sideHead = commit(side, "c.txt");
const wide = await mcp.finalize("beside");
symptom("a root with another worktree stores no HEAD", wide.stored, [null, null]);
accept(3, "the receipt says multiple_worktrees", wide.omitted, "multiple_worktrees");
const wideSent = await mcp.finalize("beside-sent", { git: { branch: "feature", commitSha: sideHead } });
accept(5, "with git sent, what was sent is stored", [wideSent.stored, wideSent.omitted], [[sideHead, "feature"], undefined]);
await mcp.finalize("started", { verification: { status: "in_progress" } });
const finished = await mcp.finalize("started");
accept(7, "started, then finished: the same rule", [finished.stored, finished.omitted], [[null, null], "multiple_worktrees"]);
await mcp.close();

// The registered root is itself a linked worktree: the issue asks for no HEAD; the work was done in that checkout.
const linked = new World("linked", w.store);
linked.root = side;
linked.project = w.store.addProject("side", side);
w.store.updateProject(linked.project.id, { status: "tracked" });
const inside = await connect(linked);
const own = await inside.finalize("own");
accept(4, "a registered linked worktree: no HEAD (as the issue words it)", [own.stored, own.omitted], [[null, null], "multiple_worktrees"]);
note("what it stores", { stored: own.stored, itsOwnHead: own.stored[0] === sideHead, omitted: own.omitted });
await inside.close();
done(674);
