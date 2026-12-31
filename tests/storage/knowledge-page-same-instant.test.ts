import { describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { at, section, setup } from "../helpers/page-machines.js";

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
