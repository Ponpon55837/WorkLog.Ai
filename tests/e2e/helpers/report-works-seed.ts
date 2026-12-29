import { expect, type APIRequestContext } from "@playwright/test";

/** The week every fictional report of this file covers. */
export const REPORT_DATE = "2026-09-10";
/** The titles a test looks for. */
export const TITLES = { mailWork: "到貨通知", mailAfter: "到貨通知改用新網域", cardRecord: "舊會員卡轉換" };
const OTHERS = 52;

type Response = Awaited<ReturnType<APIRequestContext["get"]>>;
type Block = { title: string; detail: string; sourceSessionIds: string[] };

export interface SeededReport {
  projectId: string;
  summaryId: string;
}

async function ok<T>(response: Response): Promise<T> {
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

async function track(request: APIRequestContext, name: string, rootPath: string): Promise<string> {
  const { id } = await ok<{ id: string }>(await request.post("/api/projects", { data: { name, rootPath } }));
  await ok(await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } }));
  return id;
}

function recorder(request: APIRequestContext, projectRoot: string) {
  let count = 0;
  return async (
    title: string,
    day: number,
    status: string,
    { gaps, items = [], continues }: { gaps?: string[]; items?: string[]; continues?: string } = {},
  ): Promise<string> => {
    count += 1;
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot,
        idempotencyKey: `${projectRoot}-${count}`,
        title,
        summary: "虛構的工作內容。",
        completedAt: `2026-09-${String(day).padStart(2, "0")}T08:00:${String(count % 60).padStart(2, "0")}Z`,
        changedFiles: ["src/returns/form.ts", "src/returns/refund.ts", "src/returns/mail.ts", "tests/returns.test.ts"],
        git: { branch: "returns-page" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: items },
        verification: { status, ...(gaps ? { gaps } : {}) },
      },
    });
    const { id } = (await ok<{ session: { id: string } }>(saved)).session;
    if (continues)
      await ok(
        await request.post(`/api/sessions/${id}/links`, {
          data: { relatedSessionId: continues, relation: "continues" },
        }),
      );
    return id;
  };
}

/** Saves a summary of the week as an Agent does: it asks, reads the week's records, then writes. */
async function summarize(
  request: APIRequestContext,
  projectId: string,
  sourceSessionIds: string[],
  data: { title: string; executiveSummary: string; promptVersion: string } & Record<string, unknown>,
): Promise<string> {
  const asked = await ok<{ request: { id: string } }>(
    await request.post("/api/reports/synthesis-requests", { data: { period: "week", date: REPORT_DATE, projectId } }),
  );
  await ok(await request.get(`/api/reports/synthesis-requests/${asked.request.id}/context`));
  const saved = await request.post("/api/reports/summaries", {
    data: {
      requestId: asked.request.id,
      themes: [],
      highlights: [],
      verification: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      generatedByAgent: "fixture",
      sourceSessionIds,
      ...data,
    },
  });
  const result = await ok<{ summary?: { id: string } }>(saved);
  expect(result, JSON.stringify(result)).toHaveProperty("summary.id");
  return result.summary!.id;
}

const block = (title: string, detail: string, ...sourceSessionIds: string[]): Block => ({
  title,
  detail,
  sourceSessionIds,
});

/** A report of a fictional bookshop with a work in each state, sources no work cites, and records made after it. */
export async function seedWorkReport(request: APIRequestContext, name: string, root: string): Promise<SeededReport> {
  const projectId = await track(request, name, root);
  const sources: string[] = [];
  const record = recorder(request, root);
  const add: typeof record = async (...input) => {
    const id = await record(...input);
    sources.push(id);
    return id;
  };
  const miscount = await add("退款金額少算運費", 7, "failed");
  const refund = await add("退款改成原路退回", 8, "passed", {
    gaps: ["沒有用真的信用卡試過"],
    continues: miscount,
  });
  const page = await add("退貨頁第一版", 9, "passed", { items: ["補上退貨原因", "寄出確認信"] });
  const stock = await add("盤點匯入失敗", 8, "failed");
  const recount = await add("盤點改用條碼", 9, "passed");
  const search = await add("書名搜尋支援注音", 9, "passed", { items: ["作者名字也要能搜"] });
  const mail = await add("到貨通知寄不出去", 10, "failed");
  const label = await add("標籤印表機連不上", 10, "failed");
  const poster = await add("換上秋季海報", 10, "not_run");
  const lost = await add(TITLES.cardRecord, 11, "passed");
  for (let index = 0; index < OTHERS; index += 1)
    await add(`零星整理 ${index + 1}`, 11, "passed", { items: [`整理第 ${index + 1} 櫃的書標`] });
  const mistaken = await add("重複登記的一筆", 11, "passed");
  const summaryId = await summarize(request, projectId, sources, {
    title: "海灣書店這一週",
    executiveSummary: "這週主要在做退貨：退款已經改成原路退回，退貨頁還在寫。到貨通知和標籤印表機都還沒修好。",
    promptVersion: "report-synthesis-v5",
    highlights: [
      block("退款改成原路退回", "少算運費是因為先扣折扣再算運費。改成照付款紀錄退，金額就對得上。", miscount, refund),
      block("退貨頁", "客人可以自己選要退的書。表單寫好了，還差退貨原因和確認信。", page),
      block("盤點改用條碼", "手動輸入一直對不起來，改成掃條碼。", stock, recount),
      block("書名可以用注音搜尋", "客人常常只記得讀音，所以加上注音比對。", search),
      block(TITLES.mailWork, "寄信服務換了網域，原本的設定被拒絕。", mail),
      block("標籤印表機", "換了三條線都連不上，先借隔壁的印表機。", label),
      block("秋季海報", "櫥窗和首頁一起換。", poster),
      block(TITLES.cardRecord, "點數照一比一轉過去。", lost),
    ],
    decisions: [
      block("退款一律走原付款方式", "現金退款會讓帳對不起來。", refund),
      block("寄信與標籤改用同一組店名", "兩邊寫法不同，客人會以為是兩家店。", mail, label),
    ],
    risks: [block("標籤印表機可能要換新", "還不知道是線還是機器的問題。", label)],
  });
  await add("退貨頁第二版", 15, "in_progress", { continues: page });
  await add(TITLES.mailAfter, 15, "passed", { continues: mail });
  for (const sessionId of [lost, mistaken])
    await ok(await request.patch(`/api/sessions/${sessionId}/void`, { data: { voided: true, reason: "重複登記" } }));
  return { projectId, summaryId };
}

/** A report in the sections used before a report was written by work. */
export async function seedSectionReport(request: APIRequestContext, name: string, root: string): Promise<SeededReport> {
  const projectId = await track(request, name, root);
  const add = recorder(request, root);
  const refund = await add("退款改成原路退回", 8, "passed");
  const mail = await add("到貨通知寄不出去", 10, "failed");
  const summaryId = await summarize(request, projectId, [refund, mail], {
    title: "海灣書店這一週（舊寫法）",
    executiveSummary: "這週主要在做退貨。",
    promptVersion: "report-synthesis-v4",
    themes: [block("退貨", "把退貨做得更簡單。", refund)],
    highlights: [block("退款改成原路退回", "金額對得上了。", refund)],
    verification: [block("到貨通知沒通過", "寄信服務拒絕新網域。", mail)],
    risks: [block("通知寄不出去", "客人不知道書到了。", mail)],
    nextSteps: [block("換寄信網域", "先問服務商。", mail)],
  });
  return { projectId, summaryId };
}
