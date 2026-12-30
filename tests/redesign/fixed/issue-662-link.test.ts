// Reproduction of #662 (removed Session link), written only against calls that exist on the base ref (3028c80a).
import { mkdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { at, fixture } from "../../helpers/repro-fixture.js";

afterEach(() => {
  vi.useRealTimers();
});

// The links became an embedded Page in 1.8.0 ({ items, completeness }); the base answers with an array.
const linkItems = (links: unknown): unknown[] =>
  Array.isArray(links) ? links : ((links as { items?: unknown[] } | undefined)?.items ?? []);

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
    const linked = a.store.linkSessions(
      {
        sessionId: later,
        relatedSessionId: earlier,
        relation: "continues",
        linked: true,
      },
      "agent",
    );
    expect(linked).toMatchObject({ outcome: "session_link_updated" });
    expect(linkItems((linked as { links?: unknown }).links)).toMatchObject([{ sessionId: earlier }]);

    tick();
    b.store.importProjectData({
      bundle: a.store.exportProjectData({ projectIds: [shared.id] }),
      remap: [{ from: shared.root, to: rootOnB }],
      strategy: "newer-wins",
    });
    b.store.updateProject(shared.id, { status: "tracked" });

    tick();
    a.store.linkSessions(
      { sessionId: later, relatedSessionId: earlier, relation: "continues", linked: false },
      "agent",
    );

    tick();
    a.store.importProjectData({
      bundle: b.store.exportProjectData({ projectIds: [shared.id] }),
      strategy: "newer-wins",
    });
    expect(linkItems(a.store.getSessionDetail(later)?.links)).toEqual([]);
  });
});
