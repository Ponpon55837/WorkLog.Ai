import { describe, expect, it } from "vitest";
import type { ImportDifferenceField, ProjectDataTable } from "@work-intelligence/core";
import { t } from "../../../apps/web/src/i18n/index.js";
import { differenceText } from "../../../apps/web/src/utils/import-difference-text.js";

const REASON = "Fictional reason.\nagent";

describe("a field of a difference in the words of the page", () => {
  it.each<[ProjectDataTable, ImportDifferenceField, string, string]>([
    ["sessions", "status", "completed", t("common.completedStatus")],
    ["sessions", "verification", `failed\n${REASON}`, `${t("common.failed")}\n${REASON}`],
    ["sessions", "void_state", `voided\n${REASON}`, `${t("session.voidedLabel")}\n${REASON}`],
    ["sessions", "diagrams", `Valve\tvoided\n${REASON}\nPump`, `Valve · ${t("session.voidedLabel")}\n${REASON}\nPump`],
    ["sessions", "diagrams", "Two\tcolumns", "Two\tcolumns"],
    [
      "sessions",
      "decisions",
      "Keep it dry.\tagent_autonomous\nKeep it cold.",
      `Keep it dry. · ${t("session.agentSOwnChoice")}\nKeep it cold.`,
    ],
    [
      "sessions",
      "decisions",
      `Keep it dry.\tuser_requested\tconfirmed\tagent\n${REASON}`,
      `Keep it dry. · ${t("session.requestedByYou")} · ${t("common.confirmed")} · ${t("labels.agent")}\n${REASON}`,
    ],
    ["sessions", "open_items", "Oil it.\tpending\nTurn it.", `Oil it. · ${t("outstanding.notDone")}\nTurn it.`],
    ["session_links", "void_state", "removed", t("importDifferences.linkRemoved")],
    ["session_links", "kind", "continues", t("labels.continues")],
    ["evidence", "kind", "screenshot", t("session.kindScreenshot")],
    ["evidence", "kind", "a kind of its own", "a kind of its own"],
    ["knowledge", "kind", "gotcha", t("status.gotcha")],
    ["knowledge", "status", "archived", t("status.archived")],
    ["knowledge_candidates", "status", "proposed", t("status.awaitingReview")],
    ["knowledge_candidates", "review", `user\n${REASON}`, `${t("importDifferences.reviewedByYou")}\n${REASON}`],
    ["session_decisions", "kind", "agent_autonomous", t("session.agentSOwnChoice")],
    [
      "session_decisions",
      "review",
      `rejected\nagent\n${REASON}`,
      `${t("status.decisionOverturned")}\n${t("labels.agent")}\n${REASON}`,
    ],
    [
      "session_decisions",
      "open_items",
      "\trule\n  Oil it.\n\tunsaid",
      ` · ${t("importDifferences.leftRule")}\n  Oil it.\n · ${t("importDifferences.leftUnsaid")}`,
    ],
    ["sessions", "decisions", "Keep it dry.\n\tnothing_left", `Keep it dry.\n · ${t("importDifferences.leftNothing")}`],
    ["session_diagrams", "kind", "architecture", t("importDifferences.diagramArchitecture")],
    ["outstanding_items", "status", "not_needed", t("common.noLongerNeeded")],
  ])("%s %s: %j", (table, field, stored, shown) => {
    expect(differenceText(table, field, stored)).toBe(shown);
  });

  it("leaves what was written as it is, and an empty side empty", () => {
    expect(differenceText("sessions", "title", "completed")).toBe("completed");
    expect(differenceText("sessions", "status", null)).toBeNull();
  });
});
