import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AttentionItem, AttentionItemGroup, KnowledgeRecord } from "../../../packages/core/src/index.js";
import {
  attentionGroupReasonKey,
  attentionGroupRoute,
  attentionReasonKey,
  attentionRoute,
  isWaitingForAgent,
  knowledgeDoubt,
  remindersIn,
  reminderPlaces,
  waitingInGroup,
} from "../../../apps/web/src/utils/attention.js";
import { formatPointerDay } from "../../../apps/web/src/utils/format.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

function item(
  id: string,
  kind: AttentionItem["kind"],
  projectId: string | undefined,
  updatedAt = "2026-11-01T00:00:00Z",
) {
  return {
    id: `${kind}:${id}`,
    kind,
    sourceId: id,
    projectId,
    title: id,
    reason: "pending",
    updatedAt,
    sourceRevision: "revision",
    target: { kind, sourceId: id, projectId },
  } satisfies AttentionItem;
}

/** A group of decisions finished at `days`, the newest first, that holds `count` of them. */
function group(count: number, days: readonly number[]): AttentionItemGroup {
  const preview = days.map((day) => item(`d${day}`, "decision", "p1", `2026-11-0${day}T00:00:00Z`));
  const updatedAt = preview[0]!.updatedAt;
  return { id: "decision:pending:p1", kind: "decision", reason: "pending", projectId: "p1", count, updatedAt, preview };
}

describe("remindersIn", () => {
  it("counts a group as all its members and any other row as one", () => {
    expect(remindersIn([])).toBe(0);
    expect(remindersIn([item("o1", "outstanding", "p1"), group(200, [3, 2, 1]), item("k1", "knowledge", "p1")])).toBe(
      202,
    );
  });
});

describe("reminderPlaces", () => {
  it("counts every member of a group that stands before, listed or not", () => {
    const places = reminderPlaces([
      item("o1", "outstanding", "p1"),
      group(200, [3, 2, 1]),
      item("k1", "knowledge", "p1"),
    ]);
    expect([...places]).toEqual([
      ["outstanding:o1", 1],
      ["decision:d3", 2],
      ["decision:d2", 3],
      ["decision:d1", 4],
      ["knowledge:k1", 202],
    ]);
  });
});

describe("knowledgeDoubt", () => {
  const at = "2026-11-01T00:00:00Z";
  const review = { at } as KnowledgeRecord["review"];
  const voided = { sourceState: "voided", review: { reason: "source_voided", at } } as const;
  const possiblyStale = { completedAt: at, paths: ["src/fictional.ts"] } as KnowledgeRecord["possiblyStale"];

  beforeAll(() => loadCatalog("en-US"));

  afterEach(() => {
    locale.value = "zh-TW";
  });

  it("puts a space between two English sentences, and none between two Chinese ones", () => {
    locale.value = "en-US";
    expect(knowledgeDoubt({ review, possiblyStale })).toMatch(/does not hold\. Later work/);
    locale.value = "zh-TW";
    expect(knowledgeDoubt({ review, possiblyStale })).toMatch(/不成立。\S/);
  });

  it("says once that the source is voided, and beside another doubt what is wrong with the source", () => {
    const reported = t("attention.detail.staleReported", { when: formatPointerDay(at) });
    expect(knowledgeDoubt(voided)).toBe(t("attention.detail.staleSourceVoided", { when: formatPointerDay(at) }));
    expect(knowledgeDoubt({ review, sourceState: "voided" })).toBe(`${reported}。${t("knowledge.sourceIsVoided")}`);
    expect(knowledgeDoubt({ sourceState: "verification_failed" })).toBe(t("knowledge.sourceVerificationFailed"));
  });

  it("ends without a period, whatever is known", () => {
    locale.value = "en-US";
    for (const knowledge of [{}, { review }, { possiblyStale }, { review, possiblyStale }, voided])
      expect(knowledgeDoubt(knowledge)).not.toMatch(/[.\s]$/);
  });
});

describe("isWaitingForAgent", () => {
  const requests = new Map([["p1", "2026-11-02T00:00:00Z"]]);

  it("holds for a decision whose Session finished before the project's open request", () => {
    expect(isWaitingForAgent(item("d1", "decision", "p1", "2026-11-01T00:00:00Z"), requests)).toBe(true);
  });

  it("does not hold for a later decision, another project, or another kind", () => {
    expect(isWaitingForAgent(item("d1", "decision", "p1", "2026-11-03T00:00:00Z"), requests)).toBe(false);
    expect(isWaitingForAgent(item("d1", "decision", "p2"), requests)).toBe(false);
    expect(isWaitingForAgent(item("k1", "knowledge", "p1"), requests)).toBe(false);
    expect(isWaitingForAgent(item("d1", "decision", undefined), requests)).toBe(false);
  });
});

describe("waitingInGroup", () => {
  const requests = new Map([["p1", "2026-11-02T00:00:00Z"]]);

  it("is all of a group whose newest member waits", () => {
    expect(waitingInGroup(group(200, [2, 2, 1]), requests)).toBe(200);
  });

  it("leaves out the members newer than the request", () => {
    expect(waitingInGroup(group(200, [4, 3, 2]), requests)).toBe(198);
    expect(waitingInGroup(group(2, [3, 1]), requests)).toBe(1);
  });

  it("does not say when the preview shows none that waits", () => {
    expect(waitingInGroup(group(200, [5, 4, 3]), requests)).toBeUndefined();
    expect(waitingInGroup(group(200, [3, 2, 1]), new Map())).toBeUndefined();
  });
});

describe("attention routes", () => {
  it("carries the decision id so the target page can find the record", () => {
    expect(attentionRoute(item("d1", "decision", "p1"))).toEqual({
      name: "knowledge",
      params: { tab: "decisions" },
      query: { project: "p1", decision: "d1" },
    });
  });

  it("sends a group to its list page without pointing at one record", () => {
    expect(attentionGroupRoute(group(2, [2, 1]))).toEqual({
      name: "knowledge",
      params: { tab: "decisions" },
      query: { project: "p1" },
    });
  });
});

describe("attentionGroupRoute", () => {
  it("points each kind at its own list and keeps the project", () => {
    const routeOf = (kind: "decision" | "knowledge" | "knowledge_page") =>
      attentionGroupRoute({ kind, projectId: "p1" });
    const route = (tab: string) => ({ name: "knowledge", params: { tab }, query: { project: "p1" } });
    expect(routeOf("decision")).toEqual(route("decisions"));
    expect(routeOf("knowledge")).toEqual(route("list"));
    expect(routeOf("knowledge_page")).toEqual(route("pages"));
  });
});

describe("why Knowledge under review waits", () => {
  it("tells a voided source from a report against it, and names both for a group", () => {
    const key = (sourceVoided?: true) => attentionReasonKey({ kind: "knowledge", sourceVoided }, "review");
    expect([key(true), key()]).toEqual([
      "attention.reasons.knowledgeSourceVoided",
      "attention.reasons.knowledgeReview",
    ]);
    const group = { id: "g", projectId: "p", count: 2, updatedAt: "2026-09-10T12:00:00Z", preview: [] };
    expect(attentionGroupReasonKey({ ...group, kind: "knowledge", reason: "review" })).toBe(
      "attention.reasons.knowledgeReviewGroup",
    );
    expect(attentionGroupReasonKey({ ...group, kind: "knowledge", reason: "stale" })).toBe(
      "attention.reasons.knowledgeStale",
    );
  });
});
