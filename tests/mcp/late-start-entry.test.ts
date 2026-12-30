import { describe, expect, it } from "vitest";
import { entryComputer, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const COMPLETED = "2029-12-10T12:00:00.000Z";
const BEFORE = "2029-12-10T11:00:00.000Z";
// Releases before 1.8 stored such a start with a warning, so files and databases can hold it.
const AFTER = "2029-12-12T09:00:00.000Z";

const day = (c: EntryComputer, date: string): Promise<Answered> =>
  c.person("GET", `/insights/timeline?from=${date}&to=${date}&timeZone=UTC`);

describe("an imported Session whose start is after its completion (#670)", () => {
  it("is on the day it was completed, beside the others and without a start", async () => {
    const [from, to] = [await entryComputer(), await entryComputer({ tracked: false })];
    const none = await from.finalize("none", { completedAt: COMPLETED });
    const before = await from.finalize("before", { completedAt: COMPLETED, startedAt: BEFORE });
    const after = await from.finalize("after", { completedAt: COMPLETED });
    const bundle = await from.file();
    for (const row of bundle.tables.sessions) if (row.id === after) row.started_at = AFTER;
    const imported = await to.person("POST", "/import", { bundle, remap: [{ from: from.root, to: to.root }] });
    expect(imported.outcome).toBe("project_data_imported");
    await to.person("PATCH", `/projects/${await to.projectId()}`, { status: "tracked" });

    expect((await to.person("GET", `/sessions/${after}`)).session.startedAt).toBe(AFTER);
    const { sessions } = await day(to, "2029-12-10");
    expect(Object.fromEntries(sessions.map((item: Answered) => [item.id, item.startedAt ?? "none"]))).toEqual({
      [none]: "none",
      [before]: BEFORE,
      [after]: "none",
    });
    expect((await day(to, "2029-12-12")).sessions).toEqual([]);
  });
});
