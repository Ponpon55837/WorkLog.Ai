import { describe, expect, it } from "vitest";
import type { SessionDecisionRecord, SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { decisionStanding } from "../../../apps/web/src/utils/decision-follow-up.js";
import { formatDate } from "../../../apps/web/src/utils/format.js";
import { sessionMarkdown } from "../../../apps/web/src/utils/session-markdown.js";

const COMPLETED_AT = "2026-03-04T09:30:00.000Z";

function detail(
  overrides: Partial<WorkSessionRecord> = {},
  decisions: Partial<SessionDecisionRecord>[] = [],
): SessionDetail {
  const session = {
    id: "session-0001",
    title: "Add the sample widget",
    summary: "Built the sample widget.\nIt renders a list.",
    completedAt: COMPLETED_AT,
    changedFiles: [],
    ...overrides,
  } as WorkSessionRecord;
  return { session, project: { name: "Sample Project" }, decisions } as SessionDetail;
}

describe("sessionMarkdown", () => {
  it("says which stored parts cannot be read, for the copy leaves them out", () => {
    const notes = (unreadable: WorkSessionRecord["unreadable"]) =>
      sessionMarkdown(detail({ unreadable }))
        .split("\n")
        .filter((line) => line.startsWith("> "));
    expect(notes(undefined)).toEqual([]);
    expect(notes(["workSummary"])).toEqual([`> ${t("session.summaryUnreadable")}`]);
    const named = t("unreadable.parts", { names: t("labels.changedFiles") });
    expect(notes(["workSummary", "changedFiles"])).toEqual([`> ${named}`, `> ${t("session.summaryUnreadable")}`]);
  });

  it("renders a full Session with every section in order", () => {
    const markdown = sessionMarkdown(
      detail({
        verification: { status: "passed", summary: "Unit tests green" },
        gitBranch: "feat/widget",
        agentClient: "fiction-agent-cli",
        agentModel: "fiction-model-1",
        commitSha: "abcdef1234567890",
        workSummary: {
          outcomes: ["Widget shipped"],
          scope: ["Widget only"],
          decisions: ["Keep it simple"],
          verification: ["Ran unit tests"],
          nextSteps: ["Add docs"],
        },
        changedFiles: ["src/widget.ts", "src/widget.test.ts"],
      }),
    );

    expect(markdown).toBe(
      [
        "# Add the sample widget",
        [
          `- ${t("common.project")}: Sample Project`,
          `- ${t("common.completed")}: ${formatDate(COMPLETED_AT)}`,
          `- ${t("common.verification")}: ${t("common.passed")} — Unit tests green`,
          `- ${t("labels.git")}: feat/widget @ abcdef1 — ${t("session.gitNotObserved")}`,
          `- ${t("common.agent")}: fiction-agent-cli · fiction-model-1`,
        ].join("\n"),
        "Built the sample widget.\nIt renders a list.",
        `## ${t("labels.outcomes")}\n- Widget shipped`,
        `## ${t("labels.scope")}\n- Widget only`,
        `## ${t("common.decisions")}\n- Keep it simple`,
        `## ${t("common.verification")}\n- Ran unit tests`,
        `## ${t("session.nextUp")}\n- Add docs`,
        `## ${t("labels.changedFiles")}\n_${t("common.notTheSameAsGit")}_\n\n- \`src/widget.ts\`\n- \`src/widget.test.ts\``,
      ].join("\n\n") + "\n",
    );
    expect(markdown).not.toContain("session-0001");
  });

  it("labels a missing verification as not reported, never not run, and omits empty parts", () => {
    const markdown = sessionMarkdown(detail({ summary: "  " }));

    expect(markdown).toContain(`- ${t("common.verification")}: ${t("common.notReported")}`);
    expect(markdown).not.toContain(t("common.notRun"));
    expect(markdown).not.toContain("## ");
    expect(markdown).not.toContain(`${t("labels.git")}:`);
    expect(markdown).not.toContain(t("session.voidedLabel"));
    expect(markdown).not.toContain(`${t("common.agent")}:`);
  });

  it("marks a voided Session", () => {
    const markdown = sessionMarkdown(detail({ voided: { at: COMPLETED_AT, reason: "Recorded twice." } }));

    expect(markdown).toContain(`- ${t("session.voidedLabel")}`);
  });

  it("omits empty workSummary sections", () => {
    const markdown = sessionMarkdown(
      detail({ workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] } }),
    );

    expect(markdown).toContain(`## ${t("labels.outcomes")}`);
    expect(markdown).not.toContain(`## ${t("labels.scope")}`);
    expect(markdown).not.toContain(`## ${t("session.nextUp")}`);
  });

  it("says after each next step where it stands, with the original words", () => {
    const nextSteps = ["Done step", "Dropped step", "Open step", "Old step"];
    const markdown = sessionMarkdown({
      ...detail({ workSummary: { outcomes: ["Shipped"], scope: [], decisions: [], verification: [], nextSteps } }),
      nextStepStatuses: [
        {
          status: "completed",
          closedBy: "later_session",
          closedBySession: {
            id: "s2",
            title: "Fix *it*",
            completedAt: "2030-01-02T00:00:00.000Z",
            verification: "failed",
          },
        },
        { status: "not_needed", closedBy: "user" },
        { status: "pending" },
        { status: "unknown" },
      ],
    });

    expect(markdown).toContain(
      [
        `## ${t("session.nextUp")}`,
        `- Done step — ${t("common.completedStatus")} — ${t("outstanding.closingWithMark", {
          sentence: t("outstanding.closedBySession", { title: "Fix \\*it\\*" }),
          mark: t("outstanding.closerFailed"),
        })}`,
        `- Dropped step — ${t("common.noLongerNeeded")} — ${t("outstanding.closedByHandNotNeeded")}`,
        `- Open step — ${t("outstanding.notDone")}`,
        `- Old step — ${t("session.nextStepStatusUnknown")}`,
      ].join("\n"),
    );
    expect(markdown).toContain("- Shipped\n");
  });

  it("lists at most 20 changed files and counts the rest", () => {
    const changedFiles = Array.from({ length: 23 }, (_, index) => `src/file-${index + 1}.ts`);
    const markdown = sessionMarkdown(detail({ changedFiles }));

    expect(markdown).toContain("- `src/file-20.ts`");
    expect(markdown).not.toContain("src/file-21.ts");
    expect(markdown).toContain(`- ${t("session.markdownMoreFiles", { count: 3 })}`);
  });
});

describe("sessionMarkdown with characters Markdown reads as markup", () => {
  it("keeps names, tags and backticks as they were written", () => {
    const markdown = sessionMarkdown(
      detail({
        summary: "# not a heading\n- keeps __init__ in a list",
        workSummary: {
          outcomes: ["Use __init__ and List<String>"],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: [],
        },
        changedFiles: ["src/__init__.py", "docs/a`b.md"],
      }),
    );
    expect(markdown).toContain("- Use \\_\\_init\\_\\_ and List&lt;String&gt;");
    expect(markdown).toContain("\\# not a heading\n- keeps \\_\\_init\\_\\_ in a list");
    expect(markdown).toContain("- `src/__init__.py`\n- docs/a\\`b.md");
  });

  it("says of each decision the user made what the pages say of it, and nothing more of the others", () => {
    const decision = (position: number, text: string, rest: Partial<SessionDecisionRecord> = {}) =>
      ({ sessionId: "session-0001", origin: "user_requested", position, text, ...rest }) as const;
    const open = decision(0, "Show the real count", {
      followUp: { state: "open", parts: [{ state: "open", text: "The *API* half" }] },
    });
    const markdown = sessionMarkdown(
      detail(
        {
          workSummary: {
            outcomes: [],
            scope: [],
            decisions: ["Show the real count", "Count after the list", "Rewritten since"],
            verification: [],
            nextSteps: [],
          },
        },
        [
          open,
          decision(1, "Count after the list", { origin: "agent_autonomous" }),
          decision(2, "As it was saved", { retiredAt: COMPLETED_AT }),
        ],
      ),
    );
    const { visual } = decisionStanding(open)!;

    expect(markdown).toContain(
      `## ${t("common.decisions")}\n- Show the real count — ${visual.label} — 還剩 1 處：The \\*API\\* half\n- Count after the list\n- Rewritten since\n`,
    );
  });
});
