import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import {
  carry,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";

const WORD = "WaylandFractionalScale";
const GAP = `${WORD} was not tried on the fictional tablet.`;
let c: EntryComputer;
let session: string;

beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
  session = await c.finalize("gap", { verification: { status: "passed", gaps: [GAP] } });
});

/** The hits of `q` in both reads: ids, and whether the gaps alone matched. */
async function found(q: string, at = c): Promise<Record<string, Array<[string, unknown]>>> {
  const answers: Record<string, Array<[string, unknown]>> = {};
  for (const operation of ["work_search", "work_recall"]) {
    const { hits } = await at.agent(operation, { projectRoot: at.root, q });
    answers[operation] = hits.map((hit: Answered) => [hit.sessionId ?? hit.id, [hit.matchedIn].flat()]);
  }
  return answers;
}
const byGaps = (id: string) => {
  const hits = [[id, ["verificationGaps"]]];
  return { work_search: hits, work_recall: hits };
};
const NONE = { work_search: [], work_recall: [] };
const setGaps = async (gaps: string[]): Promise<void> => {
  tick();
  await c.agent("work_update_session_metadata", {
    sessionId: session,
    verification: { status: "passed", gaps },
  });
};

describe("a word only the verification gaps of a Session say (#527)", () => {
  it("finds the Session, told as a gap, and its record holds the sentence", async () => {
    expect(await found(WORD)).toEqual(byGaps(session));
    expect(await found("zeppelin mooring")).toEqual(NONE);
    const read = await c.agent("work_get_session", { sessionId: session });
    expect(read.session.verification.gaps).toEqual([GAP]);
  });

  it("lists a Session that says it in both places once", async () => {
    const both = await c.finalize("both", {
      verification: { status: "passed", gaps: [GAP] },
      ...workSummary({ verification: [GAP] }),
    });
    for (const hits of Object.values(await found(WORD))) {
      expect(hits.map(([id]) => id).sort()).toEqual([both, session].sort());
    }
  });

  it("follows a change and a removal of the gaps", async () => {
    await setGaps(["Zeppelin mooring was not tried."]);
    expect(await found(WORD)).toEqual(NONE);
    expect(await found("zeppelin mooring")).toEqual(byGaps(session));
    await setGaps([]);
    expect(await found("zeppelin mooring")).toEqual(NONE);
  });

  it("leaves with a voided Session, comes back with it, and leaves for good with a deleted one", async () => {
    const setVoid = (voided: boolean) =>
      c.person("PATCH", `/sessions/${session}/void`, { voided, ...(voided ? { reason: "Wrong." } : {}) });
    await setVoid(true);
    expect(await found(WORD)).toEqual(NONE);
    await setVoid(false);
    expect(await found(WORD)).toEqual(byGaps(session));
    await setVoid(true);
    await c.person("DELETE", `/sessions/${session}`, { confirm: true });
    expect((await c.person("GET", `/sessions/${session}`)).session).toBeUndefined();
    expect(await found(WORD)).toEqual(NONE);
  });

  it("is found on a computer that took the project's file, and not in a paused project", async () => {
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    expect(await found(WORD, other)).toEqual(byGaps(session));
    await c.person("PATCH", `/projects/${await c.projectId()}`, { status: "paused" });
    for (const operation of ["work_search", "work_recall"]) {
      const answer = await c.agent(operation, { projectRoot: c.root, q: WORD });
      expect(answer.outcome).toBe("skipped");
      expect(JSON.stringify(answer)).not.toContain(WORD);
    }
  });
});
