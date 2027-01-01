// A person's tab stays open while an Agent, or a file from another computer, changes what it shows.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { entryComputer, tick, type EntryComputer } from "../../helpers/entry-computer.js";
import { IMPORT_PATHS, type ImportPath } from "../../helpers/import-paths.js";
import { both, bring, HUMAN, KINDS, LATE, type Kind } from "./kinds.js";

const importedFrom = (path: ImportPath) => async (here: EntryComputer, kind: Kind, id: string) => {
  const there = await entryComputer({ tracked: false });
  await bring(here, there, path);
  await kind.change(there, id);
  expect(await bring(there, here, path)).toEqual([]);
};

const CHANGERS: Array<[string, (here: EntryComputer, kind: Kind, id: string) => Promise<unknown>]> = [
  ["on this computer", (here, kind, id) => kind.change(here, id)],
  ...IMPORT_PATHS.map((path): (typeof CHANGERS)[number] => [`by a file (${path})`, importedFrom(path)]),
];
describe.each(KINDS)("an old tab on a %s record", (_name, kind) => {
  describe.each(CHANGERS)("changed %s", (_how, change) => {
    it("writes nothing, says so, and the person's earlier words are still to be read", async () => {
      const c = await entryComputer();
      const id = await kind.make(c);
      tick();
      const tab = await kind.open(c, id);
      tick();
      await change(c, kind, id);
      tick();
      const refused = await kind.save(c, id, tab, randomUUID());
      // A 409 carries the outcome in its details.
      expect({ ...refused, ...refused.details }).toMatchObject(kind.refusal);
      expect(await kind.read(c, id)).toEqual(both(kind.changed));
      if (kind.history) expect(JSON.stringify(await kind.history(c, id))).toContain(HUMAN);

      const key = randomUUID();
      const fresh = await kind.open(c, id);
      await kind.save(c, id, fresh, key);
      expect(await kind.read(c, id)).toEqual(both(kind.saved));
      const rows = c.store.databaseHandle.prepare("SELECT total_changes() AS n");
      const before = rows.get()!.n;
      await kind.save(c, id, fresh, key);
      expect(rows.get()!.n).toBe(before);
      expect(await kind.read(c, id)).toEqual(both(kind.saved));
    });

    it("sent again after its first save was stored puts nothing back over the change", async () => {
      const c = await entryComputer();
      const id = await kind.make(c);
      tick();
      const [tab, key] = [await kind.open(c, id), randomUUID()];
      await kind.save(c, id, tab, key);
      tick();
      const later = { ...kind, ...kind.afterSave };
      await change(c, later, id);
      tick();
      await kind.save(c, id, tab, key);
      expect(await kind.read(c, id)).toEqual(both(later.changed));
      if (kind.history) expect(JSON.stringify(await kind.history(c, id))).toContain(LATE);
    });
  });

  describe.each(IMPORT_PATHS)("saved here and changed on another computer, by a file (%s)", (path) => {
    it.each(["local", "file"] as const)("holds the %s side after it was chosen, also when sent again", async (take) => {
      const [here, there] = [await entryComputer(), await entryComputer({ tracked: false })];
      const id = await kind.make(here);
      await bring(here, there, path);
      const [tab, key] = [await kind.open(here, id), randomUUID()];
      await kind.save(here, id, tab, key);
      tick();
      await kind.change(there, id);
      const asked = await bring(there, here, path, take);
      expect(asked.includes(id)).toBe(!kind.joins);
      const chosen = both(take === "file" || kind.joins ? kind.changed : kind.saved);
      expect(await kind.read(here, id)).toEqual(chosen);
      await kind.save(here, id, tab, key);
      expect(await kind.read(here, id)).toEqual(chosen);
      const readable = [await kind.open(here, id), await kind.history?.(here, id)];
      if (kind.history) expect(JSON.stringify(readable)).toContain(LATE);
      // The answer goes back without being asked again.
      expect(await bring(here, there, path)).toEqual([]);
      expect(await kind.read(there, id)).toEqual(chosen);
    });
  });
});
