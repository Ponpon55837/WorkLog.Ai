import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { getActivePinia } from "pinia";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AttentionItem } from "../../../packages/core/src/index.js";
import AttentionDetail from "../../../apps/web/src/components/domain/AttentionDetail.vue";
import AttentionReader from "../../../apps/web/src/components/domain/AttentionReader.vue";
import { useAttentionDetailStore } from "../../../apps/web/src/stores/attention-detail.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { eventually } from "../../helpers/eventually.js";

const RouterLinkStub = defineComponent({
  props: { to: { type: Object, required: true } },
  setup:
    (props, { slots }) =>
    () =>
      h("a", { "data-to": JSON.stringify(props.to) }, slots.default?.()),
});

let harness: ReturnType<typeof createStoreHarness>;

const pointer = (reason: "forked" | "stale"): AttentionItem => ({
  id: "knowledge:k1",
  kind: "knowledge",
  sourceId: "k1",
  projectId: "p1",
  projectName: "Orchard",
  title: "Retry three times",
  reason,
  count: 2,
  updatedAt: "2026-11-01T00:00:00Z",
  sourceRevision: "revision",
  preference: { revision: 0, state: "visible" },
  target: { kind: "knowledge", sourceId: "k1", projectId: "p1" },
});

async function read(item: AttentionItem, status: "active" | "archived"): Promise<string> {
  const knowledge = {
    id: "k1",
    projectId: "p1",
    title: "Retry three times",
    body: "Wait a second between tries.",
    updatedAt: "2026-11-01T00:00:00Z",
    status,
  };
  const rules = ["Retry five times", "Never retry"].map((title, index) => ({
    ...knowledge,
    id: `r${index}`,
    title,
    body: `${title}, whatever the server says.`,
    status: "active",
  }));
  harness.setResponder(({ url }) => {
    if (url.pathname === "/api/projects")
      return [{ id: "p1", name: "Orchard", rootPath: "/work/orchard", status: "tracked" }];
    return url.pathname.endsWith("/fork")
      ? { outcome: "knowledge_fork", replaced: knowledge, open: true, ruleIds: ["r0", "r1"], rules }
      : { outcome: "knowledge_history", knowledge, items: [] };
  });
  await useProjectsStore().loadProjects();
  const store = useAttentionDetailStore();
  store.show(item);
  await eventually(() => expect(store.answer).toBeDefined());
  const app = createSSRApp({
    render: () =>
      h(AttentionReader, {
        item,
        view: "visible",
        waiting: false,
        saving: false,
        reviewing: false,
        position: 1,
        total: 1,
      }),
  });
  app.use(getActivePinia()!);
  app.component("RouterLink", RouterLinkStub);
  return renderToString(app);
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(() => {
  harness = createStoreHarness();
});

afterEach(async () => {
  useAttentionDetailStore().show(null);
  await harness.cleanup();
});

describe("a rule that several others replaced", () => {
  it("shows every rule that holds, what they replaced and the way to it, and nothing that settles an archived record", async () => {
    const html = await read(pointer("forked"), "archived");
    expect(html).toContain(t("attention.reasons.forked"));
    expect(html).toContain("Retry five times, whatever the server says.");
    expect(html).toContain("Never retry, whatever the server says.");
    expect(html).toContain("Wait a second between tries.");
    expect(html).toContain(t("knowledge.fork.keepAll", { count: 2 }));
    expect(html).toContain(`>${t("attention.detail.openKnowledge")}<`);
    expect(html).not.toContain(t("attention.detail.gone"));
    expect(html).not.toContain(t("attention.stillHolds"));
    expect(html).not.toContain(t("attention.updateContent"));
  });

  it("is not how an archived record that was in doubt reads: that one is no longer there to confirm", async () => {
    expect(await read(pointer("stale"), "archived")).toContain(t("attention.detail.gone"));
  });

  it("keeps the answers of one record by the reason it is listed for", async () => {
    expect(await read(pointer("stale"), "active")).toContain(t("attention.stillHolds"));
    expect(await read(pointer("forked"), "archived")).not.toContain(t("attention.stillHolds"));
  });
});

it.each([undefined, ["verification"]])(
  "says work names nothing unverified only where its verification can be read (unreadable: %s)",
  async (unreadable) => {
    const session = {
      id: "s1",
      title: "Fix the parser",
      summary: "Handled empty input.",
      ...(unreadable && { unreadable }),
    };
    harness.setResponder(() => ({ session }));
    const item = { ...pointer("stale"), kind: "decision", sessionId: "s1" } as AttentionItem;
    const store = useAttentionDetailStore();
    store.show(item);
    await eventually(() => expect(store.answer).toBeDefined());
    const app = createSSRApp({ render: () => h(AttentionDetail, { item }) }).use(getActivePinia()!);
    app.component("RouterLink", RouterLinkStub);
    const html = await renderToString(app);
    expect(html.includes(t("attention.detail.gapsNotStated"))).toBe(!unreadable);
    expect(html.includes(t("unreadable.verification"))).toBe(Boolean(unreadable));
  },
);
