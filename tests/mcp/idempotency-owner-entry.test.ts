// An idempotencyKey belongs to the project that used it (#660), as an Agent of another project meets it over MCP.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entryComputer, workSummary } from "../helpers/entry-computer.js";

describe("an idempotencyKey another project holds (#660)", () => {
  it("writes nothing, names nothing of the other project, and asks for another key", async () => {
    const { root, agent, person } = await entryComputer();
    const other = join(root, "..", "meadow");
    mkdirSync(other);
    const created = await person("POST", "/projects", { name: "Meadow", rootPath: other });
    await person("PATCH", `/projects/${created.id as string}`, { status: "tracked" });
    const same = {
      idempotencyKey: "shared-key",
      title: "Same work",
      summary: "The same words.",
      changedFiles: [],
      ...workSummary({}),
    };
    const finalize = (projectRoot: string, more: object = {}) =>
      agent("work_finalize_session", { projectRoot, ...same, ...more });
    const held = await finalize(root, { verification: { status: "passed" } });

    const answer = await finalize(other, { verification: { status: "passed" } });
    expect(answer).toMatchObject({ outcome: "idempotency_conflict", cause: "key_held_elsewhere" });
    expect(JSON.stringify(answer)).not.toContain(held.session.id as string);
    expect(JSON.stringify(answer)).not.toContain("Orchard");

    const retried = await finalize(other, { idempotencyKey: "meadow-key", verification: { status: "passed" } });
    expect(retried).toMatchObject({ outcome: "finalized" });
    expect(retried.session.id).not.toBe(held.session.id);
  });
});
