// A path outside the project, at every way in: refused with the entry named and how to write it, in one sentence.
import { describe, expect, it } from "vitest";
import { outsideProjectMessage } from "../../packages/schema/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, type EntryComputer } from "../helpers/entry-computer.js";
import { send } from "../helpers/mcp-write-entries.js";

const HANDOFF = "# Handoff\n## Gotcha\nA fictional failure and its fix.";
const OUTSIDE = ["../a.ts", "src/../../b.ts", "/etc/hosts", "src\\..\\b.ts", "src/\u0000a.ts"];
const RULE = { kind: "gotcha", title: "Fictional rule", body: "Synthetic." };

const stored = ({ store }: EntryComputer, sql: string, ...values: string[]) =>
  store.databaseHandle.prepare(sql).run(...values);
const waiting = async (c: EntryComputer) => (await c.person("GET", `/knowledge/candidates?${c.project}`)).items;

/** A Knowledge and a candidate that hold a path outside the project, as an earlier version stored them. */
async function older() {
  const c = await entryComputer();
  const source = await c.finalize("a", { handoffContent: HANDOFF });
  const { knowledge } = await c.person("POST", "/knowledge", {
    projectRoot: c.root,
    idempotencyKey: "k",
    ...RULE,
    appliesTo: ["src/a.ts"],
  });
  const { request } = await c.agent("work_request_knowledge_candidates", { projectRoot: c.root });
  await c.agent("work_get_knowledge_candidate_context", { requestId: request.id });
  await c.agent("work_submit_knowledge_candidates", {
    requestId: request.id,
    candidates: [{ sourceSessionId: source, ...RULE, title: "Proposed", rationale: "Reusable." }],
  });
  const old = JSON.stringify(["src/a.ts", "../old.ts"]);
  stored(c, "UPDATE knowledge SET applies_to_json = ?", old);
  stored(c, "UPDATE knowledge_candidates SET applies_to_json = ?", old);
  const [candidate] = await waiting(c);
  return { c, knowledgeId: knowledge.id as string, candidateId: candidate!.id as string };
}

describe("a path outside the project", () => {
  it.each(OUTSIDE)("%j is refused by REST and MCP in the same words, and nothing is stored", async (path) => {
    const c = await entryComputer();
    const said = `1: ${outsideProjectMessage(path)}`;
    const rule = { projectRoot: c.root, ...RULE };
    const kept = await c.person("POST", "/knowledge", { ...rule, idempotencyKey: "kept", appliesTo: ["src/**"] });
    const change = { projectRoot: c.root, knowledgeId: kept.knowledge.id, appliesTo: ["src/a.ts", path] };
    const { knowledgeId, ...body } = change;
    const answers = [
      await c.person("POST", "/knowledge", { ...rule, idempotencyKey: "k", appliesTo: ["src/a.ts", path] }),
      await c.person("PATCH", `/knowledge/${knowledgeId}`, body),
    ];
    for (const answer of answers) {
      expect(answer.code).toBe("invalid_input");
      expect(JSON.stringify(answer)).toContain(JSON.stringify(said).slice(1, -1));
    }
    for (const [operation, input] of [
      ["work_record_knowledge", { ...rule, idempotencyKey: "k", appliesTo: ["src/a.ts", path] }],
      ["work_update_knowledge", change],
      ["work_get_context", { projectRoot: c.root, paths: ["src/a.ts", path] }],
      ["work_get_file_history", { projectRoot: c.root, paths: ["src/a.ts", path] }],
    ] as const) {
      const { failed, body: answer } = await send(c.client, operation, input);
      expect(failed, operation).toBe(true);
      expect(plain(answer), operation).toContain(plain(said));
    }
    expect((await c.knowledge("active")).map(({ appliesTo }) => appliesTo)).toEqual([["src/**"]]);
  });

  it("stays as it was stored: read, carried to another computer, and kept by a change of another field", async () => {
    const { c, knowledgeId } = await older();
    const old = ["src/a.ts", "../old.ts"];
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    for (const computer of [c, other]) {
      buildProjections(computer.store);
      const appliesTo = async () => (await computer.knowledge("active")).map((item) => item.appliesTo);
      expect([
        await appliesTo(),
        (await waiting(computer)).map((item: { appliesTo: string[] }) => item.appliesTo),
      ]).toEqual([[old], [old]]);
      const renamed = { projectRoot: computer.root, title: "Renamed" };
      expect(await computer.person("PATCH", `/knowledge/${knowledgeId}`, renamed)).toMatchObject({
        outcome: "knowledge_updated",
        knowledge: { title: "Renamed", appliesTo: old },
      });
      const context = await computer.agent("work_get_context", { projectRoot: computer.root, paths: ["src/a.ts"] });
      expect(JSON.stringify(context)).toContain(knowledgeId);
    }
  });

  it("does not become a new Knowledge with the candidate a person accepts as it is", async () => {
    const { c, candidateId } = await older();
    const accept = (body: object) =>
      c.person("POST", `/knowledge/candidates/${candidateId}/decision`, { decision: "accept", ...body });
    expect(await accept({})).toMatchObject({
      outcome: "skipped",
      projectStatus: "tracked",
      reason: `appliesTo: ${outsideProjectMessage("../old.ts")}`,
    });
    expect([(await c.knowledge("active")).length, (await waiting(c)).length]).toEqual([1, 1]);
    expect(await accept({ edits: { appliesTo: ["src/old.ts"] } })).toMatchObject({
      outcome: "knowledge_candidate_decided",
      knowledge: { appliesTo: ["src/old.ts"] },
    });
  });

  it("does not with the one an Agent review accepts, which says so of that item alone", async () => {
    const { c, candidateId } = await older();
    const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey: "review" });
    const verdict = async (key: string, more: object = {}) => {
      const { items } = await c.agent("work_get_agent_review_context", { requestId: request.id });
      const { seen } = items.find((item: { id: string }) => item.id === candidateId);
      return c.agent("work_submit_agent_review_verdicts", {
        requestId: request.id,
        idempotencyKey: key,
        verdicts: [
          { itemKind: "candidate", itemId: candidateId, seen, verdict: "accept", reason: "Checked.", ...more },
        ],
      });
    };
    expect(await verdict("as-it-is")).toMatchObject({
      results: { knowledge_rejected: [0] },
      knowledgeReason: { path_outside_project: [0] },
    });
    expect((await c.knowledge("active")).length).toBe(1);
    await verdict("edited", { edits: { appliesTo: ["src/old.ts"] } });
    expect((await c.knowledge("active")).map((item) => item.appliesTo)).toContainEqual(["src/old.ts"]);
  });
});

/** The words of an answer without its escapes, which a text within JSON has twice. */
function plain(value: unknown): string {
  return JSON.stringify(value).replaceAll("\\", "").replaceAll('"', "");
}
