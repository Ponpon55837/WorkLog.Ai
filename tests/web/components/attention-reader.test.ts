import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "../../../packages/core/src/index.js";
import AttentionReader from "../../../apps/web/src/components/domain/AttentionReader.vue";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const RouterLinkStub = defineComponent({
  props: { to: { type: Object, required: true } },
  setup:
    (props, { slots }) =>
    () =>
      h("a", { "data-to": JSON.stringify(props.to) }, slots.default?.()),
});

let harness: ReturnType<typeof createStoreHarness>;

const decision: AttentionItem = {
  id: "decision:d1",
  kind: "decision",
  sourceId: "d1",
  projectId: "p1",
  projectName: "Orchard",
  title: "Use one queue for retries",
  reason: "pending",
  count: 1,
  updatedAt: "2026-11-01T00:00:00Z",
  sourceRevision: "revision",
  preference: { revision: 0, state: "visible" },
  target: { kind: "decision", sourceId: "d1", projectId: "p1" },
};

type RowProps = InstanceType<typeof AttentionReader>["$props"];

async function render(props: Partial<RowProps>): Promise<string> {
  const base: RowProps = {
    item: decision,
    view: "visible",
    waiting: false,
    saving: false,
    reviewing: false,
    position: 1,
    total: 2,
  };
  const app = createSSRApp({ render: () => h(AttentionReader, { ...base, ...props }) });
  app.component("RouterLink", RouterLinkStub);
  return renderToString(app);
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(async () => {
  harness = createStoreHarness(() => []);
  useProjectsStore();
});

afterEach(async () => {
  await harness.cleanup();
  vi.restoreAllMocks();
});

describe("AttentionReader", () => {
  it("offers Confirm and Reject for a pending decision", async () => {
    const html = await render({});
    expect(html).toContain(t("common.confirm"));
    expect(html).toContain(t("knowledge.overturnDecision"));
    expect(html).toContain(t("attention.reasons.decisionPending"));
  });

  it("shows Waiting for Agent instead of Pending for a decision inside an Agent request", async () => {
    const html = await render({ waiting: true });
    expect(html).toContain(t("attention.waitingForAgent"));
    expect(html).not.toContain(`>${t("attention.reasons.decisionPending")}<`);
  });

  it("leaves out the decision actions in the suppressed view and for other kinds", async () => {
    expect(await render({ view: "suppressed" })).not.toContain(t("knowledge.overturnDecision"));
    const knowledge: AttentionItem = {
      ...decision,
      kind: "knowledge" as const,
      reason: "stale" as const,
      target: { ...decision.target, kind: "knowledge" as const },
    };
    expect(await render({ item: knowledge })).not.toContain(t("knowledge.overturnDecision"));
  });

  it("offers snooze as an icon and keeps restore for the suppressed view", async () => {
    const visible = await render({});
    expect(visible).toContain(`aria-label="${t("attention.snooze")}"`);
    expect(visible).not.toContain(t("attention.restore"));
    const hidden = await render({
      view: "suppressed",
      item: { ...decision, preference: { revision: 1, state: "hidden" } },
    });
    expect(hidden).toContain(t("attention.restore"));
    expect(hidden).not.toContain(`aria-label="${t("attention.snooze")}"`);
  });

  it("says that some records could not be told to be about a hidden reminder", async () => {
    const hidden = { ...decision, preference: { revision: 1, state: "hidden" as const } };
    const suppressed = (item: AttentionItem) => render({ view: "suppressed", item });
    expect(await suppressed({ ...hidden, undetermined: 1284 })).toContain(
      t("attention.relatedUndeterminedCount", { count: "1,284" }),
    );
    // Not counted yet: the sentence without a number.
    expect(await suppressed({ ...hidden, undetermined: "pending" })).toContain(t("attention.relatedUndetermined"));
    expect(await suppressed(hidden)).not.toContain(t("attention.relatedLabel"));
  });

  it("says so when the pointer it shows is no longer listed", async () => {
    expect(await render({ position: 0 })).toContain(t("attention.leftTheList"));
    expect(await render({})).not.toContain(t("attention.leftTheList"));
  });

  it("counts a project's open items in the title, once", async () => {
    const open: AttentionItem = {
      ...decision,
      kind: "outstanding" as const,
      reason: "open" as const,
      count: 12,
      title: "",
    };
    const html = await render({ item: open });
    expect(html).toContain("12 items still open");
    expect(html).not.toContain("attention-reader__reason");
  });
});
