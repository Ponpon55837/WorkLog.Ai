import type { ReportMetricComparison, WorkReport } from "@work-intelligence/core";
import { calendarDateIn } from "@work-intelligence/core";

import { reportMarkdownText } from "./report-presentation-export.js";

function markdownInline(value: string | number | undefined): string {
  return reportMarkdownText(
    String(value ?? "—")
      .replace(/\r?\n/g, " ")
      .trim(),
  );
}

function reportMetricMarkdown(label: string, metric: ReportMetricComparison): string {
  const delta = metric.delta > 0 ? "+" + metric.delta : String(metric.delta);
  return "| " + label + " | " + metric.current + " | " + metric.previous + " | " + delta + " |";
}

const reportPeriodNames: Record<string, string> = {
  day: "日報",
  week: "週報",
  month: "月報",
  quarter: "季報",
  year: "年報",
  custom: "自訂期間",
};

export class ReportBuilder {
  public filenamePart(value: string): string {
    const normalized = value
      .normalize("NFKC")
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
    return normalized || "all-projects";
  }

  public toMarkdown(report: WorkReport): string {
    const projectLabel = report.project?.name ?? "所有 tracked projects";
    const lines: string[] = [
      "# Work Intelligence 工作報告",
      "",
      "- 報告類型：" + (reportPeriodNames[report.period] ?? report.period),
      "- 報告區間：" + report.range.from + " 至 " + report.range.to,
      "- 上一期：" + report.previousRange.from + " 至 " + report.previousRange.to,
      "- 專案範圍：" + markdownInline(projectLabel),
      "- 時區：" + report.timezone,
      "",
    ];

    if (report.sessionTruncation.currentPeriod) {
      lines.push(
        "## 資料範圍提醒",
        "",
        "本期符合條件的 Session 超過 200 筆，部分資料未納入報告。",
        "",
        "Session 明細：顯示 " + report.sessions.length + "／共 " + report.totals.sessions + "。",
        "",
        ...(report.evidenceTotal === undefined
          ? []
          : ["來源證據：顯示 " + report.evidence.length + "／共 " + report.evidenceTotal + "。", ""]),
        "期間摘要、上一期比較、專案分布、verification 統計、風險、決策、趨勢與時段涵蓋整個期間；完成事項與來源證據只列出清單內的 Session。",
        "",
      );
    }

    lines.push(
      "## 期間摘要",
      "",
      report.periodSummary,
      "",
      "## 上一期比較",
      "",
      "| 指標 | 本期 | 上一期 | 差異 |",
      "| --- | ---: | ---: | ---: |",
      reportMetricMarkdown("Sessions", report.comparison.sessions),
      reportMetricMarkdown("Events", report.comparison.events),
      reportMetricMarkdown("Changed files", report.comparison.changedFiles),
      "",
      "Changed files 不計入列出超過 20 個檔案的 Session，這類 Session 多半混入了無關的未提交變更。",
      "",
      "## 主要完成事項",
      "",
    );

    if (report.sessions.length === 0) {
      lines.push("這段期間沒有可彙整的完成工作。", "");
    } else {
      for (const session of report.sessions) {
        const projectSuffix = session.projectName ? " · " + markdownInline(session.projectName) : "";
        lines.push(
          "- **" +
            markdownInline(session.title) +
            "** — " +
            markdownInline(session.summary) +
            "（" +
            calendarDateIn(report.timezone, session.completedAt) +
            projectSuffix +
            "）",
        );
      }
      lines.push("");
    }

    lines.push(
      "## Verification 狀態",
      "",
      "| 狀態 | 筆數 |",
      "| --- | ---: |",
      "| Passed | " + report.totals.verification.passed + " |",
      ...(report.totals.passedWithGaps > 0 ? ["| Passed（部分驗證） | " + report.totals.passedWithGaps + " |"] : []),
      "| Failed | " + report.totals.verification.failed + " |",
      "| Not run | " + report.totals.verification.not_run + " |",
      "| Not supplied | " + report.totals.verification.not_supplied + " |",
      "",
    );

    lines.push("## 風險與待確認事項", "");
    if (report.risks.length === 0) {
      lines.push("目前期間沒有資料型風險。", "");
    } else {
      for (const risk of report.risks) {
        lines.push(
          "- **" +
            markdownInline(risk.label) +
            "** — " +
            markdownInline(risk.detail) +
            "（來源 Session：" +
            (risk.sourceSessionCount ?? risk.sourceSessionIds.length) +
            "）",
        );
      }
      lines.push("");
    }

    lines.push("## 決策與 Closing", "");
    if (report.decisions.length === 0) {
      lines.push("這段期間沒有決策事件。", "");
    } else {
      for (const decision of report.decisions) {
        lines.push(
          "- **" +
            markdownInline(decision.summary) +
            "** — " +
            markdownInline(decision.sessionTitle) +
            "（" +
            decision.occurredAt +
            "）",
        );
      }
      if (report.decisionCount !== undefined) {
        lines.push("- 另有 " + (report.decisionCount - report.decisions.length) + " 筆未列出");
      }
      lines.push("");
    }

    if (report.inProgress.total > 0) {
      lines.push(
        "## 進行中（未計入完成）",
        "",
        "這些是尚未完成的工作記錄（verification 為 in_progress），不計入上方的完成數字。",
        "",
      );
      for (const item of report.inProgress.sessions) {
        const started = item.startedAt ? "開始 " + item.startedAt + "，" : "";
        lines.push("- " + markdownInline(item.title) + "（" + started + "更新 " + item.updatedAt + "）");
      }
      if (report.inProgress.total > report.inProgress.sessions.length) {
        lines.push("- 另有 " + (report.inProgress.total - report.inProgress.sessions.length) + " 筆未列出");
      }
      lines.push("");
    }

    const totals = report.spanning.totals;
    const spanningGroups = [
      ["更早開始、在這段期間完成", report.spanning.startedEarlier, totals?.startedEarlier],
      ["在這段期間開始、之後才完成", report.spanning.continuedLater, totals?.continuedLater],
      ["更早完成、在這段期間修改", report.spanning.updatedInPeriod, totals?.updatedInPeriod],
    ] as const;
    if (spanningGroups.some(([, items]) => items.length > 0)) {
      lines.push("## 跨期工作", "", "數字只計算這段期間完成的 Session；以下列出跨越期間邊界的工作，不重複計算。", "");
      for (const [title, items, total = items.length] of spanningGroups) {
        if (items.length === 0) {
          continue;
        }
        lines.push("### " + title, "");
        for (const item of items) {
          const started = item.startedAt ? "開始 " + item.startedAt + "，" : "";
          lines.push(
            "- " +
              markdownInline(item.title) +
              "（" +
              started +
              "完成 " +
              item.completedAt +
              "，更新 " +
              item.updatedAt +
              "）",
          );
        }
        if (total > items.length) {
          lines.push("- 另有 " + (total - items.length) + " 筆未列出");
        }
        lines.push("");
      }
    }

    lines.push("## 活動趨勢", "", "| 日期 | Sessions | Events |", "| --- | ---: | ---: |");
    for (const trend of report.trends) {
      lines.push("| " + trend.date + " | " + trend.sessions + " | " + trend.events + " |");
    }
    lines.push("");

    if (report.timeSlots.length > 0) {
      lines.push("## 時段分布", "", "| 時段 | Sessions | Events |", "| --- | ---: | ---: |");
      for (const slot of report.timeSlots) {
        const label =
          String(slot.startHour).padStart(2, "0") + ":00–" + String(slot.startHour + 3).padStart(2, "0") + ":59";
        lines.push("| " + label + " | " + slot.sessions + " | " + slot.events + " |");
      }
      lines.push("");
    }

    lines.push("## 專案分布", "");
    if (report.projects.length === 0) {
      lines.push("目前期間沒有 tracked project 資料。", "");
    } else {
      lines.push("| 專案 | Sessions | Events | Source sessions |", "| --- | ---: | ---: | ---: |");
      for (const project of report.projects) {
        lines.push(
          "| " +
            markdownInline(project.projectName) +
            " | " +
            project.sessionCount +
            " | " +
            project.eventCount +
            " | " +
            project.sourceSessionIds.length +
            " |",
        );
      }
      lines.push("");
    }

    lines.push("## 來源證據", "");
    if (report.evidence.length === 0) {
      lines.push("目前期間沒有可呈現的來源證據。", "");
    } else {
      for (const evidence of report.evidence) {
        const reference = evidence.reference ? " · " + markdownInline(evidence.reference) : "";
        lines.push(
          "- **" +
            markdownInline(evidence.label) +
            "** — " +
            markdownInline(evidence.detail) +
            "（" +
            markdownInline(evidence.sessionTitle) +
            reference +
            "）",
        );
      }
      lines.push("");
    }

    lines.push(
      "---",
      "",
      "來源 Session IDs：" + (report.sourceSessionIds.length ? report.sourceSessionIds.join(", ") : "無"),
    );
    return lines.join("\n") + "\n";
  }
}
