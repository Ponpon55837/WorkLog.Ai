import { describe, expect, it } from "vitest";
import type { ProjectDataImportPreview } from "../../packages/core/src/index.js";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";
import { choicesOf } from "../helpers/import-choices.js";

const FIELDS = ["importedAt", "additions", "skipped", "conflicts", "updates", "keptLocal", "strategy", "changed"];

const listed = (c: EntryComputer): Promise<Answered> => c.person("GET", "/import/history");
const numbers = (answer: Answered) => Object.fromEntries(FIELDS.map((field) => [field, answer[field]]));

describe("the last imports of a computer (#575)", () => {
  it("are listed with the numbers each import answered, and nothing else is", async () => {
    const [from, to] = [await entryComputer(), await entryComputer({ tracked: false })];
    const session = await from.finalize("one");
    expect(await listed(to)).toEqual({ items: [], hasOlder: false });

    const bundle = await from.file();
    const remap = [{ from: from.root, to: to.root }];
    await to.person("POST", "/import/preview", { bundle, remap });
    const refused = await to.person("POST", "/import", { bundle: { ...bundle, tables: null }, remap });
    expect(refused.outcome).not.toBe("project_data_imported");
    expect((await listed(to)).items).toEqual([]);

    const first = await carry(from, to);
    const again = await carry(from, to);
    expect([first.changed, again.changed]).toEqual([true, false]);
    tick();
    await from.agent("work_update_session_summary", { sessionId: session, idempotencyKey: "a", summary: "Theirs." });
    await to.agent("work_update_session_summary", { sessionId: session, idempotencyKey: "b", summary: "Ours." });
    await from.finalize("two");
    tick();
    const merge = { bundle: await from.file(), remap, strategy: "merge" };
    expect((await to.person("POST", "/import", merge)).code).toBe("import_choices_required");
    const preview = (await to.person("POST", "/import/preview", merge)) as unknown as ProjectDataImportPreview;
    const mixed = await to.person("POST", "/import", { ...merge, choices: choicesOf(preview, "undecided") });
    expect([mixed.additions.sessions, mixed.taken]).toEqual([1, { file: 0, local: 0, undecided: 1 }]);

    const { items, hasOlder } = await listed(to);
    expect(hasOlder).toBe(false);
    expect(items.map(numbers)).toEqual([mixed, again, first].map(numbers));
    expect(JSON.stringify(await to.file())).not.toContain("sameSourceAsPrevious");
    expect(JSON.stringify(items)).not.toContain(session);
  });
});
