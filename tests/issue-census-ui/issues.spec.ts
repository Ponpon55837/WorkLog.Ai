// What each open issue asks of the screen, walked once in a real browser. Synthetic data only.
// Where tests/e2e already covers an issue, the walk here takes the part that suite leaves out.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { nameStartingWith } from "../e2e/helpers/accessible-name.js";
import { saveKnowledgePageAfterReading, withAgentStore } from "../e2e/helpers/agent-store.js";
import { filterSelect } from "../e2e/helpers/filter-select.js";
import { tt } from "../e2e/helpers/i18n.js";

// The lists are virtual: a tall window renders every row of a page.
test.use({ viewport: { width: 1440, height: 1800 } });

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

type Project = { id: string; root: string; name: string };

async function trackedProject(request: APIRequestContext, name: string): Promise<Project> {
  const root = mkdtempSync(join(tmpdir(), "census-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name, rootPath: root } });
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  return { id, root, name };
}

async function finalize(
  request: APIRequestContext,
  project: Project,
  title: string,
  options: { completedAt?: string; files?: string[]; nextSteps?: string[] } = {},
): Promise<string> {
  const { completedAt, files = ["src/a.ts"], nextSteps = [] } = options;
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: project.root,
      idempotencyKey: `census-${title}`,
      title,
      summary: "Fictional session.",
      ...(completedAt ? { completedAt } : {}),
      changedFiles: files,
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return ((await saved.json()) as { session: { id: string } }).session.id;
}

async function addKnowledge(request: APIRequestContext, project: Project, title: string, body: string) {
  const saved = await request.post("/api/knowledge", {
    data: { projectRoot: project.root, idempotencyKey: `census-${title}-${body}`, kind: "gotcha", title, body },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return ((await saved.json()) as { knowledge: { id: string } }).knowledge.id;
}

/** A knowledge page whose version N says "Body of version N." and cites the Session of version N. */
async function versionedPage(request: APIRequestContext, project: Project, title: string, versions: number) {
  const slug = `census-${runTag()}`;
  const source = (version: number) => finalize(request, project, `${title} source ${version}`);
  const section = (version: number, sessionId: string, padding = 0) => ({
    heading: "Body",
    content: `Body of version ${version}. ${"a".repeat(padding)}`.trim(),
    sourceSessionIds: [sessionId],
  });
  const first = await source(1);
  const saved = withAgentStore((store) => {
    store.requestKnowledgePageUpdate({ projectRoot: project.root, slug, title, question: "Which body?" });
    return saveKnowledgePageAfterReading(store, {
      projectRoot: project.root,
      slug,
      idempotencyKey: slug,
      sections: [section(1, first, 1_850)],
    });
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  const pageId = saved.page.id;
  const update = async (version: number) => {
    const response = await request.patch(`/api/knowledge-pages/${pageId}`, {
      data: { baseVersion: version - 1, sections: [section(version, await source(version), 1_850)] },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
  };
  for (let version = 2; version <= versions; version += 1) await update(version);
  return { pageId, title, update };
}

function pageRow(page: Page, title: string) {
  return page.getByTestId("knowledge-page-row").filter({ hasText: title }).getByRole("button");
}

function versionButton(page: Page, version: number): Locator {
  return page
    .getByTestId("knowledge-page-history")
    .getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version })) });
}

async function openVersions(page: Page): Promise<void> {
  await page
    .getByTestId("knowledge-page-history")
    .locator("summary", { hasText: tt("knowledge.versionHistory") })
    .click();
}

const reader = (page: Page) => page.getByTestId("knowledge-page-reader");
const sessionPanel = (page: Page) => page.locator(".ui-side-panel");
const panelTitle = (page: Page, title: string) =>
  sessionPanel(page).getByRole("heading", { level: 2, name: title, exact: true });

test.describe("#532 opening a knowledge page", () => {
  test("sends no text of an unselected version, and a quick switch ends on the last page chosen", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const project = await trackedProject(request, `Reading ${runTag()}`);
    const many = await versionedPage(request, project, `Reading many ${runTag()}`, 50);
    const other = await versionedPage(request, project, `Reading other ${runTag()}`, 2);
    const answers: Array<{ path: string; body: string }> = [];
    page.on("response", async (response) => {
      const { pathname } = new URL(response.url());
      if (pathname.startsWith("/api/knowledge-pages")) answers.push({ path: pathname, body: await response.text() });
    });
    await page.goto(`/knowledge/pages?project=${project.id}`);
    await pageRow(page, many.title).click();
    await expect(reader(page)).toContainText("Body of version 50.");
    await page.waitForLoadState("networkidle");
    const sent = answers.map(
      ({ path, body }) => `${path.replaceAll(/[0-9a-f-]{36}/g, ":id")} ${Buffer.byteLength(body)}`,
    );
    console.log(`#532 requests: ${sent.join(" | ")}`);
    const texts = answers.flatMap(({ body }) => body.match(/Body of version \d+\./g) ?? []);
    expect([...new Set(texts)].filter((text) => !/version (50|2)\./.test(text))).toEqual([]);

    await pageRow(page, other.title).click();
    await pageRow(page, many.title).click();
    await pageRow(page, other.title).click();
    await expect(reader(page)).toContainText("Body of version 2.");
    await expect(reader(page)).not.toContainText("Body of version 50.");
  });
});

test.describe("#569 a saved view that recomputes its dates", () => {
  test("the work history offers a named view", async ({ page, request }) => {
    const tag = runTag();
    const project = await trackedProject(request, `Views ${tag}`);
    for (const day of [12, 18, 19])
      await finalize(request, project, `View day ${day} ${tag}`, { completedAt: `2026-11-${day}T09:00:00.000Z` });
    await page.clock.install({ time: new Date("2026-11-18T12:00:00") });
    await page.goto(`/sessions?project=${project.id}`);
    await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
    await page.locator(".ui-date-range__trigger").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: tt("ui.last7Days"), exact: true })
      .click();
    await expect.poll(() => new URL(page.url()).searchParams.get("from")).toBe("2026-11-12");
    await expect(page.getByTestId("session-row")).toHaveCount(2);
    const link = page.url();
    // The next day the same link still shows the day before's range: it is a fixed range, as the issue says.
    await page.clock.setFixedTime(new Date("2026-11-19T12:00:00"));
    await page.goto(link);
    await expect(page.getByTestId("session-row")).toHaveCount(2);
    expect(new URL(page.url()).searchParams.get("to")).toBe("2026-11-18");
    await expect(page.getByRole("button", { name: /常用檢視|儲存檢視/ })).toBeVisible();
  });
});

test.describe("#630 a Knowledge result of the command palette", () => {
  test("opens the record chosen by Enter, whichever of two projects it is in", async ({ page, request }) => {
    const tag = runTag();
    const title = `Palette rule ${tag}`;
    const alpha = await trackedProject(request, `Enter Alpha ${tag}`);
    const beta = await trackedProject(request, `Enter Beta ${tag}`);
    await finalize(request, alpha, `Enter source ${tag}`);
    const ids = new Map([
      [await addKnowledge(request, alpha, title, `Body of alpha ${tag}`), `Body of alpha ${tag}`],
      [await addKnowledge(request, beta, title, `Body of beta ${tag}`), `Body of beta ${tag}`],
    ]);
    await page.goto("/dashboard");
    await expect(page.locator(".workbench__find")).toBeVisible();
    const opened = new Set<string>();
    for (const down of [0, 1]) {
      const before = new URL(page.url()).searchParams.get("knowledge");
      await page.getByRole("button", { name: tt("layout.searchSessionsKnowledgeOrJump") }).click();
      const palette = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
      const input = palette.getByRole("combobox");
      await input.fill(title);
      const options = palette.getByRole("option", { name: new RegExp(title) });
      await expect(options).toHaveCount(2);
      for (let steps = 0; steps < 12; steps += 1) {
        if ((await options.nth(down).getAttribute("aria-selected")) === "true") break;
        await input.press("ArrowDown");
      }
      await expect(options.nth(down)).toHaveAttribute("aria-selected", "true");
      await input.press("Enter");
      await expect.poll(() => new URL(page.url()).searchParams.get("knowledge")).not.toBe(before);
      const id = new URL(page.url()).searchParams.get("knowledge")!;
      opened.add(id);
      await expect(page.getByTestId("knowledge-reader")).toContainText(ids.get(id)!);
    }
    expect([...opened].sort()).toEqual([...ids.keys()].sort());
  });

  // The reader falls back to the first record of the list, which here is the other one with the same title.
  for (const gone of ["its project is no longer tracked", "it no longer exists"] as const) {
    test(`a link opens no other record of the same title when ${gone}`, async ({ page, request }) => {
      const tag = runTag();
      const title = `Link rule ${tag}`;
      const alpha = await trackedProject(request, `Link Alpha ${tag}`);
      const beta = await trackedProject(request, `Link Beta ${tag}`);
      const wanted = await addKnowledge(request, alpha, title, `Body of alpha ${tag}`);
      const paused = gone === "its project is no longer tracked";
      await addKnowledge(request, paused ? beta : alpha, title, `Body of the other ${tag}`);
      if (paused)
        expect((await request.patch(`/api/projects/${alpha.id}`, { data: { status: "paused" } })).ok()).toBeTruthy();
      const id = paused ? wanted : "00000000-0000-4000-8000-000000000000";
      await page.goto(`/knowledge/list?project=${alpha.id}&knowledge=${id}`);
      const reason = tt(paused ? "knowledge.knowledgeProjectNotFound" : "knowledge.knowledgeGone");
      await expect(page.locator(".ui-toast-host")).toContainText(paused ? reason : /\S/);
      console.log(`#630 ${gone}: ${(await page.locator(".ui-toast-host").innerText()).split("\n")[0]}`);
      await page.waitForTimeout(1_000);
      const reader = page.getByTestId("knowledge-reader").filter({ hasText: `Body of the other ${tag}` });
      await expect(reader).toHaveCount(0);
    });
  }
});

test.describe("#632 previous and next across the pages of the work history", () => {
  test("J moves from 10 of 12 to 11 of 12, and closing shows page 2", async ({ page, request }) => {
    const tag = runTag();
    const project = await trackedProject(request, `Pages ${tag}`);
    for (let index = 1; index <= 12; index += 1)
      await finalize(request, project, `Page item ${index} ${tag}`, {
        completedAt: new Date(Date.UTC(2026, 0, 20, 12, 60 - index)).toISOString(),
      });
    await page.goto(`/sessions?project=${project.id}&size=10`);
    await page
      .getByTestId("session-row")
      .getByRole("button", { name: `Page item 10 ${tag}`, exact: true })
      .click();
    const details = page.getByRole("region", { name: tt("session.sessionDetails") });
    await expect(details).toContainText(tt("session.readerPosition", { index: 10, total: 12 }));
    await page.keyboard.press("j");
    await expect(details.getByRole("heading", { level: 2, name: `Page item 11 ${tag}`, exact: true })).toBeVisible();
    await expect(details).toContainText(tt("session.readerPosition", { index: 11, total: 12 }));
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/[?&]page=2(?:&|$)/);
  });
});

test.describe("#636 an attachment chosen in a report", () => {
  test("opens its Session at that attachment, though another has the same kind and name", async ({ page, request }) => {
    const tag = runTag();
    const project = await trackedProject(request, `Attach ${tag}`);
    const sessionId = await finalize(request, project, `Attach session ${tag}`);
    const ids: string[] = [];
    for (const folder of ["one", "two"]) {
      const saved = await request.post(`/api/sessions/${sessionId}/evidence`, {
        data: { kind: "test", reference: `out/${folder}/same.txt`, summary: `Attachment ${folder} ${tag}` },
      });
      ids.push(((await saved.json()) as { evidence: { id: string } }).evidence.id);
    }
    await page.goto("/reports");
    await expect(page.getByTestId("page-view")).toHaveAttribute("data-page", "reports");
    await filterSelect(page, tt("common.project")).selectOption({ label: project.name });
    await page.getByRole("tab", { name: new RegExp(tt("labels.evidence")) }).click();
    for (const [index, folder] of ["one", "two"].entries()) {
      await page
        .getByRole("tabpanel")
        .locator(".ui-box-row", { hasText: `Attachment ${folder} ${tag}` })
        .getByRole("button")
        .click();
      const focused = sessionPanel(page).locator('[data-testid="session-evidence"][aria-current="true"]');
      await expect(focused).toHaveAttribute("data-evidence-id", ids[index]!);
      await expect(focused).toBeInViewport();
      await page.keyboard.press("Escape");
      await expect(page).not.toHaveURL(/[?&]evidence=/);
    }
  });
});

test.describe("#647 previous and next stay in the list the panel was opened from", () => {
  test("a Session opened from a report after a wider search does not lead to another project", async ({
    page,
    request,
  }) => {
    const tag = runTag();
    const alpha = await trackedProject(request, `Scope Alpha ${tag}`);
    const beta = await trackedProject(request, `Scope Beta ${tag}`);
    await finalize(request, alpha, `Scope one ${tag}`);
    await finalize(request, beta, `Scope other ${tag}`);
    await page.goto(`/sessions?q=${tag}`);
    await page
      .getByTestId("session-row")
      .getByRole("button", { name: `Scope other ${tag}` })
      .click();
    await expect(panelTitle(page, `Scope other ${tag}`)).toBeVisible();
    // The panel is left open: only the page changes, inside the App.
    await page
      .getByRole("link", { name: tt("nav.reports"), exact: true })
      .first()
      .click();
    await expect(page.getByTestId("page-view")).toHaveAttribute("data-page", "reports");
    await filterSelect(page, tt("common.project")).selectOption({ label: alpha.name });
    await page.getByRole("tab", { name: new RegExp(tt("labels.evidence")) }).click();
    await page.getByRole("tabpanel").getByText(tt("reports.groupPassed")).first().click();
    await expect(panelTitle(page, `Scope one ${tag}`)).toBeVisible();
    for (const key of ["j", "k", "j"]) {
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
      await expect(panelTitle(page, `Scope one ${tag}`)).toBeVisible();
    }
  });
});

test.describe("#648 maintaining Knowledge from the work graph", () => {
  test("opens the editor of the chosen record whatever the Knowledge list holds, and says when it is gone", async ({
    page,
    request,
  }) => {
    const tag = runTag();
    const project = await trackedProject(request, `Graph ${tag}`);
    const target = await addKnowledge(request, project, `Target ${tag}`, `Target body ${tag}`);
    for (let index = 1; index <= 12; index += 1)
      await addKnowledge(request, project, `Rule ${index} ${tag}`, `Rule body ${index} ${tag}`);
    const editor = page.getByRole("dialog", { name: tt("knowledge.editKnowledge") });
    const chooseTarget = async () => {
      await page.getByRole("button", { name: tt("threads.findConnection") }).click();
      const from = page.getByTestId("graph-path").getByLabel(tt("threads.pathFrom"));
      await from.selectOption(`knowledge:${target}`);
    };
    const maintain = page.getByRole("button", { name: tt("graph.maintainKnowledge") });
    const openAndCheck = async () => {
      await chooseTarget();
      await maintain.click();
      await expect(editor).toBeVisible();
      await expect(editor.getByLabel(tt("common.body"))).toHaveValue(`Target body ${tag}`);
      await expect(page).toHaveURL(/\/graph/);
      await editor.getByRole("button", { name: tt("common.cancel") }).click();
      await expect(editor).toHaveCount(0);
    };
    const toGraph = async () => {
      await page
        .getByRole("link", { name: tt("nav.workGraph"), exact: true })
        .first()
        .click();
      await expect(page).toHaveURL(/\/graph/);
      await filterSelect(page, tt("threads.chooseProject")).selectOption({ label: project.name });
    };

    // 1. A new tab, straight to the graph.
    await page.goto(`/graph?project=${project.id}`);
    await openAndCheck();
    // 2. After the first page of the list, which does not hold the target.
    await page.goto(`/knowledge/list?project=${project.id}`);
    await expect(page.locator("main")).toContainText(`Rule 12 ${tag}`);
    await expect(page.locator("main")).not.toContainText(`Target ${tag}`);
    await toGraph();
    await openAndCheck();
    // 3. After a search that loaded it.
    await page.goto(`/knowledge/list?project=${project.id}&q=${encodeURIComponent(`Target ${tag}`)}`);
    await expect(page.locator("main")).toContainText(`Target ${tag}`);
    await toGraph();
    await openAndCheck();

    // The record is gone by the time it is asked for: a reason, and the graph stays.
    await chooseTarget();
    await page.route(
      (url) => url.pathname.includes(target),
      (route) => route.fulfill({ status: 404, json: { error: "Knowledge does not exist.", code: "not_found" } }),
    );
    await maintain.click();
    await expect(page.locator(".ui-toast-host")).toContainText(/\S/);
    await expect(editor).toHaveCount(0);
    await expect(page.getByTestId("graph-path")).toBeVisible();
    await expect(page).toHaveURL(/\/graph/);
  });
});

test.describe("#651 loading the rest of the work graph", () => {
  test("the finder's load-more reaches every file and ends", async ({ page, request }) => {
    test.setTimeout(60_000);
    const tag = runTag();
    const project = await trackedProject(request, `Edges ${tag}`);
    const files = Array.from({ length: 18 }, (_, index) => `src/graph/file-${index}.ts`);
    const ids: string[] = [];
    for (let index = 0; index < 50; index += 1)
      ids.push(await finalize(request, project, `Edge ${index} ${tag}`, { files }));
    withAgentStore((store) =>
      store.linkSessions({ sessionId: ids[49]!, relatedSessionId: ids[0]!, relation: "related", linked: true }),
    );
    const nodes = new Set<string>();
    const edges = new Set<string>();
    page.on("response", async (response) => {
      const url = new URL(response.url());
      if (url.pathname !== "/api/graph") return;
      const body = (await response.json()) as { nodes: Array<{ id: string }>; edges: Array<{ id: string }> };
      console.log(`#651 ${url.search.slice(0, 160)} -> ${body.nodes.length} nodes, ${body.edges.length} edges`);
      for (const node of body.nodes) nodes.add(node.id);
      for (const edge of body.edges) edges.add(edge.id);
    });
    await page.goto(`/graph?project=${project.id}`);
    await page.getByRole("button", { name: tt("threads.moreActions") }).click();
    await page.getByRole("menuitem", { name: tt("threads.findConnection") }).click();
    const more = page.getByRole("button", { name: tt("graph.loadMoreData") });
    await expect(more).toBeVisible();
    for (let clicks = 0; clicks < 10 && (await more.count()) > 0; clicks += 1) {
      const before = edges.size;
      await more.click();
      await expect.poll(() => edges.size).toBeGreaterThan(before);
      await page.waitForTimeout(200);
    }
    await expect(more).toHaveCount(0);
    expect(nodes.size).toBe(69);
    expect(edges.size).toBe(951);
  });
});

test.describe("#653 select all across pages", () => {
  type Item = { id: string; status: string };

  async function openItems(request: APIRequestContext, project: Project, count: number, tag: string) {
    const step = (index: number) => `Census step ${index} ${tag}`;
    for (let start = 0; start < count; start += 20)
      await finalize(request, project, `Items ${start} ${tag}`, {
        nextSteps: Array.from({ length: Math.min(20, count - start) }, (_, index) => step(start + index)),
      });
    return listItems(request, project, "pending");
  }

  async function listItems(request: APIRequestContext, project: Project, status: string): Promise<Item[]> {
    const items: Item[] = [];
    for (let page = 1; ; page += 1) {
      const query = `projectId=${project.id}&status=${status}&page=${page}&pageSize=100`;
      const body = (await (await request.get(`/api/outstanding-items?${query}`)).json()) as {
        items: Item[];
        pageInfo: { hasNext: boolean };
      };
      items.push(...body.items);
      if (!body.pageInfo.hasNext) return items;
    }
  }

  async function setStatus(request: APIRequestContext, id: string, status: string, expectedStatus: string) {
    const response = await request.patch("/api/outstanding-items/batch", {
      data: { itemIds: [id], status, expectedStatus },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
  }

  /** Chooses every match; `meanwhile` runs when the ids have been read and the browser does not have them yet. */
  async function selectAll(page: Page, project: Project, shown: number, meanwhile: () => Promise<void>) {
    let reads = 0;
    await page.route(
      (url) => url.pathname === "/api/outstanding-items/ids",
      async (route) => {
        const response = await route.fetch();
        reads += 1;
        if (reads === 1) await meanwhile();
        await route.fulfill({ response });
      },
    );
    await page.goto(`/sessions/outstanding?itemProject=${project.id}&itemStatus=pending&itemPage=1&itemSize=10`);
    await page.getByRole("button", { name: tt("outstanding.selectItems") }).click();
    const toolbar = page.getByTestId("outstanding-batch-toolbar");
    await page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") }).check();
    await toolbar.getByRole("button", { name: tt("outstanding.selectAllMatching", { count: shown }) }).click();
    await expect.poll(() => reads).toBe(1);
    await expect(toolbar).not.toContainText(tt("outstanding.selectedPage", { count: 10 }));
    return toolbar;
  }

  for (const count of [100, 101, 120]) {
    test(`leaves none of ${count} open when one is completed while the ids are read`, async ({ page, request }) => {
      const tag = runTag();
      const project = await trackedProject(request, `Select ${count} ${tag}`);
      const items = await openItems(request, project, count, tag);
      const toolbar = await selectAll(page, project, count, () =>
        setStatus(request, items[24]!.id, "completed", "pending"),
      );
      await toolbar.getByRole("button", { name: tt("outstanding.markDone"), exact: true }).click();
      await expect.poll(async () => (await listItems(request, project, "pending")).length).toBe(0);
      expect(await listItems(request, project, "completed")).toHaveLength(count);
    });
  }

  test("does not close an item reopened or added after the ids were read", async ({ page, request }) => {
    const tag = runTag();
    const project = await trackedProject(request, `Reopen ${tag}`);
    const items = await openItems(request, project, 120, tag);
    const reopened = items[24]!.id;
    await setStatus(request, reopened, "completed", "pending");
    const toolbar = await selectAll(page, project, 119, async () => {
      await setStatus(request, reopened, "pending", "completed");
      await finalize(request, project, `Late ${tag}`, { nextSteps: [`Late step ${tag}`] });
    });
    await toolbar.getByRole("button", { name: tt("outstanding.markDone"), exact: true }).click();
    await expect(page.getByText(tt("outstanding.updatedOpenItems", { length: 119 }), { exact: true })).toBeVisible();
    const open = await listItems(request, project, "pending");
    expect(open).toHaveLength(2);
    expect(open.map((item) => item.id)).toContain(reopened);
  });
});

test.describe("#655 the version shown is the version named", () => {
  test("version 1 keeps its text and its source while versions 50 and 51 are saved elsewhere", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const project = await trackedProject(request, `Versions ${runTag()}`);
    const doc = await versionedPage(request, project, `Versions page ${runTag()}`, 49);
    await page.goto(`/knowledge/pages?project=${project.id}`);
    await pageRow(page, doc.title).click();
    await expect(reader(page)).toContainText("Body of version 49.");
    await openVersions(page);
    await versionButton(page, 1).click();
    const showsFirst = async () => {
      await expect(reader(page)).toContainText(tt("knowledge.viewingVersion", { shownVersion: 1 }));
      await expect(reader(page)).toContainText("Body of version 1.");
      await expect(page.locator("main")).toContainText(`${doc.title} source 1`);
      await expect(reader(page)).not.toContainText(/Body of version (49|50|51)\./);
    };
    await showsFirst();
    for (const version of [50, 51]) {
      await doc.update(version);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(versionButton(page, version)).toBeVisible({ timeout: 15_000 });
      await showsFirst();
    }
    await page.getByRole("button", { name: tt("knowledge.backToCurrentVersion") }).click();
    await expect(reader(page)).toContainText("Body of version 51.");
    await expect(page.locator("main")).toContainText(`${doc.title} source 51`);
  });

  test("a version that cannot be read says so and shows no other version's text", async ({ page, request }) => {
    const project = await trackedProject(request, `Unread ${runTag()}`);
    const doc = await versionedPage(request, project, `Unread page ${runTag()}`, 3);
    await page.goto(`/knowledge/pages?project=${project.id}`);
    await pageRow(page, doc.title).click();
    await expect(reader(page)).toContainText("Body of version 3.");
    await openVersions(page);
    await page.route(
      (url) => /\/versions\/[^/]+$/.test(url.pathname),
      (route) => route.fulfill({ status: 404, json: { error: "Not found.", code: "not_found" } }),
    );
    await versionButton(page, 1).click();
    await expect(reader(page)).toContainText(tt("knowledge.versionUnavailable"), { timeout: 15_000 });
    await expect(reader(page)).not.toContainText(/Body of version \d/);
  });
});
