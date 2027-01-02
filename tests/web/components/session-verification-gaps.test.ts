import { createRenderer, createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import SessionPanelHistory from "../../../apps/web/src/components/domain/SessionPanelHistory.vue";
import SessionPanelSummary from "../../../apps/web/src/components/domain/SessionPanelSummary.vue";
import SessionRow from "../../../apps/web/src/components/domain/SessionRow.vue";
import VerificationGapChanges from "../../../apps/web/src/components/domain/VerificationGapChanges.vue";
import VerificationBreakdown from "../../../apps/web/src/components/domain/VerificationBreakdown.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const session = {
  id: "s1",
  projectId: "p1",
  projectName: "Orchard",
  title: "Fix the parser",
  summary: "Handled empty input.",
  completedAt: "2026-11-01T10:00:00Z",
  updatedAt: "2026-11-01T10:00:00Z",
  changedFiles: [],
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
} as unknown as WorkSessionRecord;

function render(component: object, props: Record<string, unknown>): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(component, props) }));
}

const partial = { ...session, verification: { status: "passed", gaps: ["實機未測 <b>x</b>", "Safari 未測"] } };

describe("partial verification in Session components", () => {
  it("shows 部分驗證 instead of 通過 on the row for passed with gaps", async () => {
    await loadCatalog(locale.value);
    const html = await render(SessionRow, { session: partial });

    expect(html).toContain(t("common.partiallyVerified"));
    expect(html).not.toContain(`>${t("common.passed")}<`);
  });

  it("keeps 通過 on the row for passed with no gaps", async () => {
    await loadCatalog(locale.value);
    for (const verification of [{ status: "passed" }, { status: "passed", gaps: [] }]) {
      const html = await render(SessionRow, { session: { ...session, verification } });
      expect(html).toContain(t("common.passed"));
      expect(html).not.toContain(t("common.partiallyVerified"));
    }
  });

  it("lists every gap, escaped, with the coverage note in the Session panel", async () => {
    await loadCatalog(locale.value);
    const html = await render(SessionPanelSummary, {
      detail: { session: partial, project: { name: "Orchard" } } as unknown as SessionDetail,
    });

    expect(html).toContain(t("common.partiallyVerified"));
    expect(html).toContain(t("session.verificationGaps"));
    expect(html).toContain("實機未測 &lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("Safari 未測");
    expect(html).toContain(t("session.partiallyVerifiedNote"));
  });

  it("shows no gap block or note without gaps", async () => {
    await loadCatalog(locale.value);
    const html = await render(SessionPanelSummary, {
      detail: {
        session: { ...session, verification: { status: "passed", gaps: [] } },
        project: { name: "Orchard" },
      } as unknown as SessionDetail,
    });

    expect(html).not.toContain("verification-gaps");
    expect(html).not.toContain(t("session.partiallyVerifiedNote"));
  });

  it("adds the partially verified count to the breakdown footer only when it is above zero", async () => {
    await loadCatalog(locale.value);
    const counts = { passed: 3, failed: 0, inProgress: 0, notRun: 0, notSupplied: 0, unreadable: undefined };
    const withGaps = await render(VerificationBreakdown, { counts: { ...counts, passedWithGaps: 2 } });
    expect(withGaps).toContain(t("reports.partiallyVerifiedCount", { count: 2 }));
    const without = await render(VerificationBreakdown, { counts: { ...counts, passedWithGaps: 0 } });
    expect(without).not.toContain(t("reports.partiallyVerifiedCount", { count: 0 }));
    expect(without).toContain(t("session.noFailuresOrGaps"));
    const unread = await render(VerificationBreakdown, { counts: { ...counts, passedWithGaps: 0, unreadable: 2 } });
    expect(unread).not.toContain(t("session.noFailuresOrGaps"));
    expect(unread).toContain(`2 ${t("status.unreadable")}`);
    expect(withGaps).toMatch(new RegExp(`aria-label="[^"]*${t("common.partiallyVerified")} 2`));
  });
});

describe("gap changes in the Verification history", () => {
  const change = async (previous: unknown, resulting: unknown): Promise<string> => {
    await loadCatalog(locale.value);
    return render(VerificationGapChanges, { entry: { id: "v1", source: "agent", previous, resulting } });
  };
  const passed = (gaps?: string[]) => ({ status: "passed", summary: "Unit tests", ...(gaps ? { gaps } : {}) });

  it("names what was added and removed under their own headings", async () => {
    const html = await change(passed(["Safari 真實用戶端"]), passed(["Windows 桌面端"]));

    expect(html).toContain(t("session.gapsAddedAndRemoved", { added: 1, removed: 1 }));
    const added = html.indexOf(t("session.gapsAddedHeading"), html.indexOf("</summary>"));
    const removed = html.indexOf(t("session.gapsRemovedHeading"));
    expect(html.indexOf("Windows 桌面端")).toBeGreaterThan(added);
    expect(html.indexOf("Windows 桌面端")).toBeLessThan(removed);
    expect(html.indexOf("Safari 真實用戶端")).toBeGreaterThan(removed);
    expect(html).toContain(t("session.gapsRemovedNote"));
  });

  it("tells the list when it is opened, so a row drawn again can open", async () => {
    type HostNode = { type: string; props: Record<string, unknown>; children: HostNode[] };
    const node = (type: string): HostNode => ({ type, props: {}, children: [] });
    const { createApp } = createRenderer<HostNode, HostNode>({
      patchProp: (target, key, _previous, next) => void (target.props[key] = next),
      insert: (child, parent) => void parent.children.push(child),
      createElement: node,
      createText: () => node("#text"),
      createComment: () => node("#comment"),
      remove() {},
      setText() {},
      setElementText() {},
      parentNode: () => null,
      nextSibling: () => null,
    });
    const told: boolean[] = [];
    const root = node("root");
    const entry = { id: "v1", source: "agent", previous: passed(["A"]), resulting: passed(["B"]) };
    createApp(VerificationGapChanges, { entry, "onUpdate:open": (open: boolean) => told.push(open) }).mount(root);
    const details = root.children.find((child) => child.type === "details")!;

    (details.props["onToggle"] as (event: unknown) => void)({ currentTarget: { open: true } });

    expect(told).toEqual([true]);
  });

  it("adds nothing to a row whose gaps stayed the same", async () => {
    for (const [previous, resulting] of [
      [passed(["A"]), { ...passed(["A"]), summary: "Reworded" }],
      [passed(), passed()],
    ]) {
      expect(await change(previous, resulting)).not.toMatch(/<(p|details)/);
    }
  });

  it("says in one line that only the declaration changed", async () => {
    const html = await change(passed([]), { status: "not_run" });

    expect(html).not.toContain("<details");
    expect(html).toContain(
      t("session.gapDeclarationChanged", { before: t("session.gapsNone"), after: t("session.gapsUndeclared") }),
    );
  });

  it("shows how the declaration moved when the last listed gap goes", async () => {
    const html = await change(passed(["A"]), passed());

    expect(html).toContain(
      t("session.gapDeclarationChanged", { before: t("session.gapsListed"), after: t("session.gapsUndeclared") }),
    );
  });

  it("blames the status, not a follow-up check, when the new status records no gaps", async () => {
    const html = await change(passed(["A"]), { status: "in_progress" });

    expect(html).toContain(t("session.gapsClearedByStatusNote"));
    expect(html).not.toContain(t("session.gapsRemovedNote"));
  });

  it("does not blame the status for a gap removed from a list the new status still records", async () => {
    const html = await change(passed(["A", "B"]), { status: "not_run", gaps: ["B"] });

    expect(html).toContain(t("session.gapsRemovedNote"));
    expect(html).not.toContain(t("session.gapsClearedByStatusNote"));
  });

  it("does not blame the status when it stayed the same and the gaps were left out", async () => {
    for (const status of ["in_progress", "not_run"]) {
      const html = await change({ status, gaps: ["A"] }, { status });

      expect(html).toContain(t("session.gapsRemovedNote"));
      expect(html).not.toContain(t("session.gapsClearedByStatusNote"));
    }
  });

  it("prints markup, Markdown and newlines as text", async () => {
    const html = await change(passed([]), passed(["<b>x</b> **y**\nz"]));

    expect(html).toContain("&lt;b&gt;x&lt;/b&gt; **y**\nz</span>");
  });
});

describe("corrections in the process record", () => {
  it("offers the two versions under the events that hold them, folded, and as text", async () => {
    await loadCatalog(locale.value);
    const at = "2026-11-01T10:00:00Z";
    const event = (id: string, details?: object) => ({ id, type: "note", summary: id, details, occurredAt: at });
    const html = await render(SessionPanelHistory, {
      detail: {
        events: [
          event("corrected", { field: "title", previous: "<b>Old</b>", next: "New" }),
          event("said", { field: "changedFileChanges", previous: "a", next: "b" }),
          event("plain"),
        ],
        rawSnapshots: [],
        verificationHistory: [],
        voidHistory: [],
      } as unknown as SessionDetail,
    });

    expect(html.match(/data-testid="event-correction"/g)).toHaveLength(1);
    expect(html).not.toMatch(/<details[^>]*event-correction[^>]* open/);
    expect(html).toContain("&lt;b&gt;Old&lt;/b&gt;");
    expect(html.indexOf("event-correction")).toBeLessThan(html.indexOf("said"));
  });
});
