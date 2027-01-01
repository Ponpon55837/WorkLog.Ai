import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const ids = Array.from({ length: 60 }, (_, i) => `s${i + 1}`);
let harness: any;
function respond({ url }: any): unknown {
  if (url.pathname === "/api/sessions") {
    const page = Number(url.searchParams.get("page") ?? 1),
      pageSize = Number(url.searchParams.get("pageSize"));
    return {
      outcome: "sessions",
      items: ids.slice((page - 1) * pageSize, page * pageSize).map((id) => ({ id })),
      pageInfo: { page, pageSize, total: 60, totalPages: Math.ceil(60 / pageSize) },
    };
  }
  const [, id, adj] = /^\/api\/sessions\/([^/]+?)(\/adjacent)?$/.exec(url.pathname) ?? [];
  if (!id) return {};
  if (!adj) return { session: { id } };
  const i = ids.indexOf(id);
  return {
    outcome: "adjacent",
    previousId: ids[i - 1] ?? null,
    nextId: ids[i + 1] ?? null,
    position: i + 1,
    total: 60,
  };
}
beforeEach(() => {
  harness = createStoreHarness(respond as any);
});
afterEach(async () => harness.cleanup());
async function open(id: string) {
  const s = useSessionsStore();
  s.searchTerm = "review";
  s.setSessionsListActive(true);
  await eventually(() => expect(s.sessions).toHaveLength(50));
  await s.openListedSession(id);
  return s;
}
const hold = () => {
  const held: any[] = [];
  harness.setResponder(async (r: any) => {
    if (r.url.pathname.endsWith("/adjacent")) await new Promise<void>((x) => held.push(x));
    return respond(r);
  });
  return held;
};
it("keeps the search and Agent the user picks right after closing", async () => {
  const s = await open("s50");
  const held = hold();
  s.closeSessionDetail();
  await eventually(() => expect(held.length).toBeGreaterThan(0));
  s.searchTerm = "deploy";
  s.selectedAgent = "codex";
  held.splice(0).forEach((r) => r());
  await letPass(50, "the released answers are applied, and nothing changes");
  expect({ q: s.searchTerm, a: s.selectedAgent }).toEqual({ q: "deploy", a: "codex" });
});
it("keeps the length the user loads right after closing", async () => {
  const s = await open("s1");
  const held = hold();
  s.closeSessionDetail();
  await eventually(() => expect(held.length).toBeGreaterThan(0));
  void s.loadMoreSessions();
  held.splice(0).forEach((r) => r());
  await letPass(50, "the released answers are applied, and nothing changes");
  expect(s.sessionRows).toBe(100);
});
it("fast presses then close: no panel, the length that holds the shown one", async () => {
  const s = await open("s50");
  const held = hold();
  s.openAdjacentSession(1);
  s.openAdjacentSession(1);
  s.closeSessionDetail();
  await letPass(20, "the presses have sent their requests");
  held.splice(0).forEach((r) => r());
  await letPass(50, "the released answers are applied, and nothing changes");
  expect(s.selectedDetail).toBeFalsy();
  expect(s.sessionRows).toBe(50);
});
