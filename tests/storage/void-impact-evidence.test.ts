// What voiding a Session leaves without a closer that stands, when the Session is evidence of a cleanup verdict:
//
//   closed(S) = |{i not of S : closed(i) ∧ (S closed i ∨ (a verdict citing S closed i ∧ its other evidence stands))}|
import { describe, expect, it, vi } from "vitest";
import { sessionVoidItems } from "../../packages/storage/src/void-impact.js";
import { computers, type Computer } from "../helpers/cleanup-evidence-world.js";
import { observeReads } from "../helpers/observe-reads.js";

const closedBy = ({ db }: Computer, sessionId: string) => sessionVoidItems(db, sessionId).closed;

describe("the items a cleanup verdict closed on a Session", () => {
  it.each(["completed", "not_needed", "acknowledged"] as const)(
    "counts one closed as %s, says the same once the Session is voided, and marks that one",
    (status) => {
      const [here] = computers() as [Computer];
      const [first, second] = here.closeOn(2, status);
      expect(here.store.getSessionVoidImpact(first!)).toMatchObject({ outstandingItems: { pending: 0, closed: 1 } });
      const written = here.store.setSessionVoid({ sessionId: first!, voided: true, reason: "Fictional." });
      expect(written).toMatchObject({ outstandingItems: { pending: 0, closed: 1 } });
      expect(here.followUp().parts[0]).toMatchObject({ reason: "voided" });
      // Without the first it stood on nothing any more: voiding the second changes nothing of it.
      expect(closedBy(here, second!)).toBe(0);
    },
  );

  it("counts it for each piece while the others stand, also after a restore, and not once one is deleted", () => {
    const [here] = computers() as [Computer];
    const sessions = here.closeOn(3);
    const counts = () => sessions.map((id) => closedBy(here, id));
    expect(counts()).toEqual([1, 1, 1]);
    here.void(sessions[0]!);
    expect(counts()).toEqual([1, 0, 0]);
    here.void(sessions[0]!, false);
    expect(counts()).toEqual([1, 1, 1]);
    here.purge(sessions[0]!);
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("counts none that is open again, none of the Session itself, and none a person accepted", () => {
    const [here] = computers() as [Computer];
    const [first] = here.closeOn(1);
    expect(closedBy(here, first!)).toBe(1);
    here.store.updateOutstandingItemStatus(here.part, "pending", "web");
    expect(closedBy(here, first!)).toBe(0);

    const [accepted] = computers() as [Computer];
    const [evidence] = accepted.closeOn(1);
    // As schema 42 wrote a verdict that a person accepted.
    accepted.db.exec("DROP TRIGGER trg_outstanding_item_events_no_update");
    accepted.db.exec("UPDATE outstanding_item_events SET source = 'web' WHERE cleanup_proposal_id IS NOT NULL");
    expect(closedBy(accepted, evidence!)).toBe(0);

    const [own] = computers() as [Computer];
    const [piece] = own.closeOn(1);
    // As a file can hold it: a submission refuses evidence that is not later than the item's own Session.
    own.db.prepare("UPDATE outstanding_items SET source_session_id = ?").run(piece!);
    expect(closedBy(own, piece!)).toBe(0);
  });

  it("counts an item once that the Session and a verdict on it closed in one instant", () => {
    const [here, there] = computers(2) as [Computer, Computer];
    here.leavePart();
    const closer = here.finalize();
    there.take(here.file());
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) });
    try {
      here.review([closer]);
      there.store.resolveOutstandingItems({ sessionId: closer, resolvedOutstandingItemIds: [there.part] });
      here.take(there.file());
    } finally {
      vi.useRealTimers();
    }
    const events = here.db.prepare("SELECT COUNT(*) AS n FROM outstanding_item_events WHERE to_status = 'completed'");
    expect(events.get()).toEqual({ n: 2 });
    expect(closedBy(here, closer)).toBe(1);
  });

  it("reads through the Session's own evidence, whatever else is closed", () => {
    const [here] = computers() as [Computer];
    const [first] = here.closeOn(2);
    const cost = () => {
      const [read] = observeReads(here.db, () => closedBy(here, first!)).reads;
      expect(read!.plan).not.toMatch(/\bSCAN (?!CONSTANT ROW|\(subquery)/);
      return read!.vmSteps;
    };
    const few = cost();
    for (let index = 0; index < 30; index += 1) here.finalize({ nextSteps: [`Fictional step ${index}`] });
    expect(cost()).toBe(few);
  });
});
