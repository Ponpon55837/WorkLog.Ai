import { describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { again, at, section, setup } from "../helpers/page-machines.js";

/** Below, and above, every id a store gives. */
const LEAST = "00000000-0000-4000-8000-000000000000";
const GREATEST = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const POSITION = at(10, 1);

type Machine = ReturnType<ReturnType<typeof setup>["machine"]>;

/** Machines that hold one page, of src/a.ts and src/b.ts, reviewed through the Session `id` at `POSITION`. */
function reviewedThrough(id: string) {
  const { machine, written } = setup();
  const { left, a, b } = written();
  const file = JSON.parse(JSON.stringify(left.dump()).replaceAll(b, id)) as ProjectDataExport;
  return { open: () => machine(file), a };
}

const listed = (on: Machine) => on.read().sessions.map(({ id }) => id);
const apart = (on: Machine) => on.read().notListed?.confirmedUnrelated ?? 0;

describe("work of the instant a Knowledge page is reviewed through (#659)", () => {
  it.each([GREATEST, LEAST])("waits though nothing ties it to a source, on either side of the id %s", (id) => {
    const { open } = reviewedThrough(id);
    const here = open();
    const arrived = [here.finalize(["src/z.ts"], POSITION), here.finalize(["src/y.ts"], POSITION)].sort();

    expect(here.state()).toBe("has_new_data/2");
    expect(listed(here).sort()).toEqual(arrived);
    expect(apart(here)).toBe(0);

    here.mark();
    expect(here.state()).toBe("fresh/0");
    expect([listed(here), apart(here)]).toEqual([[], 0]);
  });

  it("is told apart from work of a moment before, which only a tie to a source lists", () => {
    const here = reviewedThrough(GREATEST).open();
    here.finalize(["src/z.ts"], new Date(Date.parse(POSITION) - 1).toISOString());

    expect(here.state()).toBe("fresh/0");
    expect([listed(here), apart(here)]).toEqual([[], 1]);
  });

  it("comes back once reviewed only when a source comes to share its file", () => {
    const { open, a } = reviewedThrough(GREATEST);
    const here = open();
    const shares = here.finalize(["src/z.ts"], POSITION);
    for (const name of ["w", "x", "y"]) here.finalize([`src/${name}.ts`], POSITION);
    here.mark();

    here.setFiles(a, ["src/a.ts", "src/z.ts"]);

    const late = here.read().sessions.filter(({ reasons }) => reasons?.includes("late"));
    expect(late.map(({ id }) => id)).toEqual([shares]);
  });

  it.each(["voided", "deleted"] as const)("waits when the Session of the position is %s", (how) => {
    const { open, a } = reviewedThrough(GREATEST);
    const here = open();
    here.save({ reviewToken: here.read().reviewToken, sections: [section("A", [a])] });
    const position = here.row();
    here.store.setSessionVoid({ sessionId: GREATEST, voided: true, reason: "Fixture." });
    if (how === "deleted") here.store.deleteSession(GREATEST);

    const arrived = here.finalize(["src/z.ts"], POSITION);

    expect(here.row()).toMatchObject({ c: position.c });
    expect([here.state(), listed(here), apart(here)]).toEqual(["has_new_data/1", [arrived], 0]);
  });

  it("is not told as work about the page, so a reminder that was hidden stays hidden", () => {
    const here = reviewedThrough(GREATEST).open();
    buildProjections(here.store);
    const projectId = here.store.listProjects()[0]!.id;
    const reminder = () => {
      const found = here.store.getAttention({ projectId, kind: "knowledge_page", limit: 50 });
      if (found.outcome !== "attention") throw new Error(found.outcome);
      return shownReminders(found.items)[0];
    };
    for (let hour = 11; hour < 14; hour += 1) here.finalize(["src/z.ts"], at(hour));
    const shown = reminder()!;
    here.store.updateAttentionPreference({
      projectId,
      kind: "knowledge_page",
      sourceId: shown.sourceId,
      sourceRevision: shown.sourceRevision,
      expectedRevision: shown.preference!.revision,
      action: "hide",
    });

    here.finalize(["src/y.ts"], POSITION);
    expect([here.state(), reminder()]).toEqual(["has_new_data/4", undefined]);

    here.finalize(["src/a.ts"], POSITION);
    expect(reminder()).toBeDefined();
  });
});

describe("a file with the same page, reviewed further on another machine (#659)", () => {
  /** There reviewed a day on; here a Session of `POSITION` arrived that the file does not have. */
  function reviewedFurther(id: string, files = ["src/z.ts"]) {
    const { open, a } = reviewedThrough(id);
    const [here, there] = [open(), open()];
    const next = there.finalize(["src/y.ts"], at(12));
    there.mark();
    expect(there.row()).toMatchObject({ i: next });
    const arrived = here.finalize(files, POSITION);
    return { here, there, next, arrived, a };
  }

  it.each([GREATEST, LEAST])("leaves what nobody saw of that instant waiting, on either side of the id %s", (id) => {
    const { here, there, arrived } = reviewedFurther(id);
    expect(here.state()).toBe("has_new_data/1");
    const position = here.row();
    const file = there.dump();

    here.load(file);

    expect(here.row()).toMatchObject({ c: position.c, i: position.i });
    expect(listed(here)).toContain(arrived);
    expect(apart(here)).toBe(0);
    again(here, file);
  });

  it("moves on once it has been seen here", () => {
    const { here, there, next } = reviewedFurther(GREATEST);
    here.mark();

    here.load(there.dump());

    expect(here.row()).toMatchObject({ i: next });
    expect(here.state()).toBe("fresh/0");
  });

  it("moves on where the file vouches for it", () => {
    const { here, there, next } = reviewedFurther(GREATEST);
    there.load(here.dump());
    there.drain();

    here.load(there.dump());

    expect(here.row()).toMatchObject({ i: next });
    expect([here.state(), apart(here)]).toEqual(["fresh/0", 0]);
  });

  it("moves on past work of a moment before", () => {
    const { open } = reviewedThrough(GREATEST);
    const [here, there] = [open(), open()];
    const next = there.finalize(["src/y.ts"], at(12));
    there.mark();
    here.finalize(["src/z.ts"], new Date(Date.parse(POSITION) - 1).toISOString());

    here.load(there.dump());

    expect(here.row()).toMatchObject({ i: next });
    expect([here.state(), apart(here)]).toEqual(["fresh/0", 2]);

    // Nor does a read of other late work name the Session of the new position.
    const late = here.finalize(["src/a.ts"], at(9));
    expect([here.state(), listed(here)]).toEqual(["has_new_data/1", [late]]);
  });

  it("is not held by the Session of the position itself, changed here since it was reviewed", () => {
    const { open } = reviewedThrough(LEAST);
    const [here, there] = [open(), open()];
    const position = there.finalize(["src/z.ts"], POSITION);
    there.mark();
    here.load(there.dump());
    const next = there.finalize(["src/y.ts"], at(12));
    there.mark();
    here.setFiles(position, ["src/x.ts"]);

    here.load(there.dump());

    expect(here.row()).toMatchObject({ i: next });
  });

  it("is not held by a cited Session of that instant, which the page's sources account for", () => {
    const { open } = reviewedThrough(LEAST);
    const [here, there] = [open(), open()];
    there.finalize(["src/z.ts"], POSITION);
    there.mark();
    here.load(there.dump());
    const next = there.finalize(["src/y.ts"], at(12));
    there.mark();
    // Its new files make the source received again here.
    here.setFiles(LEAST, ["src/b.ts", "src/c.ts"]);

    here.load(there.dump());

    expect(here.row()).toMatchObject({ i: next });
  });
});

describe("a file with newer content of the page, reviewed through the same instant (#659)", () => {
  /** There writes the page anew without reviewing further; here Sessions arrived that the file does not have. */
  function writtenAnew(completedAt: string) {
    const { open, a } = reviewedThrough(GREATEST);
    const [here, there] = [open(), open()];
    there.save({
      reviewToken: there.read().reviewToken,
      sections: [section("A", [a]), section("B", [GREATEST], "New.")],
    });
    const arrived = [here.finalize(["src/z.ts"], completedAt), here.finalize(["src/y.ts"], completedAt)].sort();
    const file = there.dump();
    const result = here.load(file);
    expect(here.row().version).toBe(there.row().version);
    return { here, file, arrived, passed: result.knowledgePagesConfirmedUnrelated };
  }

  it("leaves what the file never had waiting", () => {
    const { here, file, arrived, passed } = writtenAnew(POSITION);

    expect(listed(here)).toEqual(expect.arrayContaining(arrived));
    expect(passed).toBeUndefined();
    again(here, file);
  });

  it("passes work of a moment before and tells how much", () => {
    const { here, passed } = writtenAnew(new Date(Date.parse(POSITION) - 1).toISOString());

    expect(here.row()).toMatchObject({ c: POSITION, i: GREATEST });
    expect(here.state()).toBe("fresh/0");
    expect(passed).toBe(2);
  });
});
