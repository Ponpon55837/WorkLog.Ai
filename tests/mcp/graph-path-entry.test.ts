import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

let c: EntryComputer;
let ends: { from: string; to: string };
let relay: string;

/** Two ends in two projects, both linked to the oldest of 51 Sessions of the first. */
beforeEach(async () => {
  c = await entryComputer();
  const rootPath = join(dirname(c.root), "elsewhere");
  mkdirSync(rootPath);
  const other = await c.person("POST", "/projects", { name: "Elsewhere", rootPath });
  await c.person("PATCH", `/projects/${other.id}`, { status: "tracked" });
  relay = await c.finalize("relay");
  for (let index = 0; index < 49; index += 1) {
    tick();
    await c.finalize(`filler-${index}`);
  }
  const near = await c.finalize("near");
  const far = await c.finalize("far", { projectRoot: rootPath });
  for (const sessionId of [near, far]) {
    await c.agent("work_link_sessions", { sessionId, relatedSessionId: relay, relation: "related", linked: true });
  }
  buildProjections(c.store);
  ends = { from: `session:${near}`, to: `session:${far}` };
});

const asked = async (scope: Record<string, string> = {}): Promise<Answered[]> => [
  await c.agent("work_get_graph_path", { ...ends, ...scope }),
  await c.person("GET", `/graph/path?${new URLSearchParams({ ...ends, ...scope })}`),
];

describe("a path between two projects through their older Sessions (#616)", () => {
  it("is found over MCP and REST, through the links the Sessions themselves show", async () => {
    for (const answer of await asked()) {
      expect(answer.found).toBe(true);
      expect(answer.steps.map((step: Answered) => [step.from.id, step.to.id])).toEqual([
        [ends.from, `session:${relay}`],
        [`session:${relay}`, ends.to],
      ]);
    }
    for (const end of Object.values(ends)) {
      const { links } = await c.agent("work_get_session", { sessionId: end.slice("session:".length) });
      expect(links.items.map((link: Answered) => link.sessionId)).toEqual([relay]);
    }
  });

  it("is told as missing, not as unfinished, once the relay is voided or an end is out of scope", async () => {
    const scoped = await asked({ projectId: await c.projectId() });
    await c.person("PATCH", `/sessions/${relay}/void`, { voided: true, reason: "Wrong." });
    for (const answer of [...scoped, ...(await asked())]) {
      expect(answer).toMatchObject({ found: false, reason: expect.any(String) });
      expect(answer.completeness?.state ?? "complete").toBe("complete");
    }
  });
});
