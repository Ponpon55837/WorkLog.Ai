import { describe, expect, it } from "vitest";
import { agentClientName, agentReadActionKey } from "../../../apps/web/src/utils/agent-reads";
import { t } from "../../../apps/web/src/i18n";

describe("agent reads", () => {
  it("words a known reading tool and falls back for one the App does not know", () => {
    expect(agentReadActionKey("work_recall")).toBe("systemStatus.agentReadActionContext");
    expect(agentReadActionKey("work_new_tool")).toBe("systemStatus.agentReadActionOther");
  });

  it("names the two known clients and keeps any other name", () => {
    expect(agentClientName("claude-code")).toBe(t("usage.agentClaudeCode"));
    expect(agentClientName("codex-cli")).toBe(t("usage.agentCodex"));
    expect(agentClientName("harbour-bot")).toBe("harbour-bot");
  });
});
