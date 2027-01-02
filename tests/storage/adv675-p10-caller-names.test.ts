// adv-675 part 10 (item 2): a name a caller gives itself or its model is text a caller writes, so it is stored
// masked like the rest: on the write, in a lookup by name (which matches the name as stored now and as given, so it
// also finds a row stored before names were masked), and for rows an older version stored, by `db:redact`, export and import.
// Synthetic data only.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { redactCallerName, redactText } from "../../packages/storage/src/secret-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fixture } from "../helpers/repro-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const KEY = "AKIA" + "ABCDEFGHIJKLMNOP";
const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const CLIENT = `  cli ${KEY}  `;
const MODEL = `model ${TOKEN}`;
const CLIENT_STORED = "cli [REDACTED:aws_access_key]";
const MODEL_STORED = "model [REDACTED:github_token]";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function write(store: WorkIntelligenceStore, root: string, key: string, extra: Any = {}, context: Any = {}): Any {
  return store.finalizeSession(
    {
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      completedAt: "2031-03-01T00:00:00.000Z",
      workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: ["Next"] },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      ...extra,
    } as never,
    context,
  ) as Any;
}

describe("item 2: the names a caller gives are masked", () => {
  it("the stored name is the first 100 characters of E(the trimmed name), and E of that again is the same", () => {
    for (const name of [
      CLIENT,
      MODEL,
      "claude-code",
      `${"n".repeat(95)}${KEY}`,
      `${KEY} ${"n".repeat(200)}`,
      `   ${"n".repeat(120)}`,
    ]) {
      const stored = redactCallerName(name)!.value;
      expect(stored).toBe(redactText(name.trim(), 100).value.slice(0, 100));
      expect(stored.length).toBeLessThanOrEqual(100);
      // Masked before it is cut: no part of the key is left at the end.
      expect(stored).not.toContain("AKIA");
      expect(redactCallerName(stored)!.value).toBe(stored);
    }
    expect(redactCallerName("claude-code")).toEqual({ value: "claude-code", redactions: { total: 0, byKind: {} } });
    expect(redactCallerName("   ")).toBeUndefined();
    expect(redactCallerName(undefined)).toBeUndefined();
  });

  it("a Session write stores both names masked, counts them, and a lookup by the name as given finds the Session", () => {
    const f = fixture();
    const owner = f.project("names");
    const result = write(f.store, owner.root, "n1", { agentModel: MODEL }, { agentClient: CLIENT });
    const plain = write(f.store, owner.root, "n2", {}, { agentClient: "claude-code" });
    const row = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(result.session.id) as Any;
    expect([row.agent_client, row.agent_model]).toEqual([CLIENT_STORED, MODEL_STORED]);
    // The two markers are part of what the write hid; the other write hid nothing.
    expect(row.redaction_count).toBe(2);
    expect((f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(plain.session.id) as Any).redaction_count).toBe(0);
    expect(JSON.stringify(f.store.getSessionById(result.session.id))).not.toMatch(/AKIA|ghp_/);
    for (const asked of [CLIENT, CLIENT.trim(), CLIENT_STORED]) {
      expect(f.store.listSessions({ agentClient: asked }).map((session) => session.id)).toEqual([result.session.id]);
    }
    expect(f.store.listSessions({ agentClient: "claude-code" }).map((session) => session.id)).toEqual([
      plain.session.id,
    ]);
  });

  it("the read audit stores the client's name masked and filters by the name as given", () => {
    const f = fixture();
    const owner = f.project("audit");
    f.store.recordAgentRead({ tool: "get_session", agentClient: CLIENT, projectId: owner.id, result: {} });
    f.store.recordAgentRead({ tool: "get_session", agentClient: "claude-code", projectId: owner.id, result: {} });
    expect(f.db.prepare("SELECT agent_client FROM agent_read_audit ORDER BY agent_client").all()).toEqual([
      { agent_client: "claude-code" },
      { agent_client: CLIENT_STORED },
    ]);
    const listed = f.store.listAgentReads({ agentClient: CLIENT }) as Any;
    expect(listed.items.map((item: Any) => item.agentClient)).toEqual([CLIENT_STORED]);
    f.db.prepare("UPDATE agent_read_audit SET agent_client = ? WHERE agent_client = ?").run(CLIENT, CLIENT_STORED);
    expect((f.store.listAgentReads({ agentClient: CLIENT }) as Any).items).toHaveLength(1);
  });

  it("rows an older version stored are masked by db:redact, by export and by import", () => {
    const directory = makeTemporaryDirectory("adv675-names-");
    directories.push(directory);
    const databasePath = join(directory, "test.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const root = join(directory, "A");
    const project = store.addProject("A", root);
    store.updateProject(project.id, { status: "tracked" });
    write(store, root, "old", {}, { agentClient: "claude-code" });
    store.recordAgentRead({ tool: "get_session", agentClient: "claude-code", projectId: project.id, result: {} });
    const db = (store as unknown as { db: DatabaseSync }).db;
    // As 1.7 stored them: as given.
    db.prepare("UPDATE sessions SET agent_client = ?, agent_model = ?").run(CLIENT.trim(), MODEL);
    db.prepare("UPDATE agent_read_audit SET agent_client = ?").run(CLIENT.trim());

    const exported = store.exportProjectData({ projectIds: [project.id] });
    expect(exported.tables.sessions[0]).toMatchObject({ agent_client: CLIENT_STORED, agent_model: MODEL_STORED });
    // A bundle another tool wrote, names as given: the import stores what a write would have.
    const foreign = JSON.parse(JSON.stringify(exported)) as Any;
    Object.assign(foreign.tables.sessions[0], { agent_client: CLIENT.trim(), agent_model: MODEL });
    const target = fixture();
    target.store.importProjectData({ bundle: foreign, remap: [] } as never);
    expect(target.db.prepare("SELECT agent_client, agent_model FROM sessions").all()).toEqual([
      { agent_client: CLIENT_STORED, agent_model: MODEL_STORED },
    ]);
    store.close();

    const result = redactDatabase({ databasePath, apply: true, backup: { directory: join(directory, "backups") } });
    expect(result.redactions.byKind).toEqual({ aws_access_key: 2, github_token: 1 });
    const after = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(after.prepare("SELECT agent_client, agent_model, redaction_count FROM sessions").all()).toEqual([
        { agent_client: CLIENT_STORED, agent_model: MODEL_STORED, redaction_count: 2 },
      ]);
      expect(after.prepare("SELECT agent_client FROM agent_read_audit").all()).toEqual([
        { agent_client: CLIENT_STORED },
      ]);
    } finally {
      after.close();
    }
  });
});
