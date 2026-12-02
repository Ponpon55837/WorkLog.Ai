// Reproduction of #662 (removed Session link), written only against calls that exist on the base ref (3028c80a).
import { mkdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { at, fixture } from "../../helpers/repro-fixture.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("#662 link", () => {
  it("#662: a Session link removed on one computer stays removed after importing the other computer's export", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 0, 1));
    const tick = () => vi.setSystemTime(Date.now() + 60_000);
    const a = fixture();
    const b = fixture();
    const shared = a.project("shared");
    const rootOnB = `${shared.root}-on-b`;
    mkdirSync(rootOnB);
    const earlier = a.finalize(shared, "link-earlier", { completedAt: at(1), files: ["src/a.ts"] });
    const later = a.finalize(shared, "link-later", { completedAt: at(2), files: ["src/b.ts"] });
    tick();
    const linked = a.store.linkSessions({
      sessionId: later,
      relatedSessionId: earlier,
      relation: "continues",
      linked: true,
    });
    expect(linked).toMatchObject({ outcome: "session_link_updated", links: [{ sessionId: earlier }] });

    tick();
    b.store.importProjectData({
      bundle: a.store.exportProjectData({ type: "project", projectId: shared.id }),
      remap: [{ from: shared.root, to: rootOnB }],
      strategy: "newer-wins",
    });
    b.store.updateProject(shared.id, { status: "tracked" });

    tick();
    a.store.linkSessions({ sessionId: later, relatedSessionId: earlier, relation: "continues", linked: false });

    tick();
    a.store.importProjectData({
      bundle: b.store.exportProjectData({ type: "project", projectId: shared.id }),
      strategy: "newer-wins",
    });
    expect(a.store.getSessionDetail(later)?.links ?? []).toEqual([]);
  });
});
