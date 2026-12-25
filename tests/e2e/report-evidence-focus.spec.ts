// #636: choosing an attachment in a report's source evidence opens its Session at that attachment.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { filterSelect } from "./helpers/filter-select.js";
import { textIn } from "./helpers/i18n.js";

// Design change: the page names the generated verification evidence with its result.
const verificationPassed = `${textIn("zh-TW", "common.verification")}：${textIn("zh-TW", "common.passed")}`;

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

async function sessionWithTwoAttachments(request: APIRequestContext, tag: string) {
  const root = mkdtempSync(join(tmpdir(), "boundary-fictional-"));
  roots.push(root);
  const project = (await (
    await request.post("/api/projects", { data: { name: `Boundary ${tag}`, rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `boundary-${tag}`,
      title: `Boundary check ${tag}`,
      summary: "Fictional session.",
      changedFiles: ["src/boundary.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(saved.ok()).toBeTruthy();
  const sessionId = ((await saved.json()) as { session: { id: string } }).session.id;
  // Two attachments of the same kind under the same file name: the report shows both as "Evidence · test".
  const attach = async (folder: string, summary: string) => {
    const attached = await request.post(`/api/sessions/${sessionId}/evidence`, {
      data: { kind: "test", reference: `artifacts/${folder}/boundary.txt`, summary },
    });
    expect(attached.ok()).toBeTruthy();
    return ((await attached.json()) as { evidence: { id: string } }).evidence.id;
  };
  const before = await attach("before", `Before the fix ${tag}.`);
  const after = await attach("after", `After the fix ${tag}.`);
  return { project: `Boundary ${tag}`, sessionId, before, after };
}

async function openReportEvidence(page: Page, project: string): Promise<void> {
  await page.goto("/reports");
  await expect(page.getByTestId("page-view")).toHaveAttribute("data-page", "reports");
  await filterSelect(page, textIn("zh-TW", "common.project")).selectOption({ label: project });
  await page.getByRole("tab", { name: new RegExp(textIn("zh-TW", "labels.evidence")) }).click();
}

// A report row is chosen by its link, which covers the whole row (a stretched link): find the row by the attachment's
// own text, then take its link. Both links read "Evidence · test"; the row's text is what tells them apart.
function reportEvidenceLink(page: Page, text: string) {
  return page.getByRole("tabpanel").locator(".ui-box-row", { hasText: text }).getByRole("button");
}

// Design change: from 768px the Session opens beside the report, as a region of the page instead of a dialog over it.
function sessionPanel(page: Page) {
  return page.locator(".ui-side-panel");
}

function focusedEvidence(page: Page) {
  return sessionPanel(page).locator('[data-testid="session-evidence"][aria-current="true"]');
}

test("an attachment chosen in a report opens its Session at that attachment, from either one @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const { project, before, after } = await sessionWithTwoAttachments(request, tag);
  await openReportEvidence(page, project);
  const evidenceSection = sessionPanel(page).locator("details", {
    hasText: textIn("zh-TW", "session.sectionEvidence"),
  });

  // 1. The first attachment: the Session opens with its Evidence section open, at that attachment.
  await reportEvidenceLink(page, `Before the fix ${tag}.`).click();
  await expect(page).toHaveURL(new RegExp(`[?&]evidence=${before}(?:&|$)`));
  await expect(evidenceSection.first()).toHaveAttribute("open", "");
  await expect(focusedEvidence(page)).toHaveCount(1);
  await expect(focusedEvidence(page)).toHaveAttribute("data-evidence-id", before);
  await expect(focusedEvidence(page)).toContainText(`Before the fix ${tag}.`);
  await expect(focusedEvidence(page)).toBeFocused();

  // 2. Close it and choose the other: a different address, the section open again, the other attachment marked.
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/[?&](?:session|evidence)=/);
  await reportEvidenceLink(page, `After the fix ${tag}.`).click();
  await expect(page).toHaveURL(new RegExp(`[?&]evidence=${after}(?:&|$)`));
  await expect(evidenceSection.first()).toHaveAttribute("open", "");
  await expect(focusedEvidence(page)).toHaveAttribute("data-evidence-id", after);
  await expect(focusedEvidence(page)).toContainText(`After the fix ${tag}.`);

  // 3. The address alone reopens it at the same attachment (a copied link, a reload).
  await page.reload();
  await expect(focusedEvidence(page)).toHaveAttribute("data-evidence-id", after);

  // Other source evidence still opens its Session, with no attachment marked and none in the address.
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/[?&](?:session|evidence)=/);
  await page.getByRole("tabpanel").getByText(verificationPassed).first().click();
  await expect(page).toHaveURL(/[?&]session=/);
  await expect(page).not.toHaveURL(/[?&]evidence=/);
  await expect(sessionPanel(page).getByRole("heading", { level: 2, name: `Boundary check ${tag}` })).toBeVisible();
  await expect(focusedEvidence(page)).toHaveCount(0);
});

test("an attachment voided or removed since is said so, and its Session still opens @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const { sessionId, before, after } = await sessionWithTwoAttachments(request, tag);
  const heading = sessionPanel(page).getByRole("heading", { level: 2, name: `Boundary check ${tag}` });
  // Another tab or an Agent marks one wrong after the report or a copied link named it; reports drop it from then on,
  // so the address is how it is still reached.
  const voided = await request.patch(`/api/evidence/${after}/void`, {
    data: { voided: true, reason: `Wrong build ${tag}` },
  });
  expect(voided.ok()).toBeTruthy();

  await page.goto(`/reports?session=${sessionId}&evidence=${after}`);
  await expect(heading).toBeVisible();
  await expect(page.getByTestId("session-evidence-voided")).toContainText(`Wrong build ${tag}`);
  await expect(focusedEvidence(page)).toHaveAttribute("data-evidence-id", after);

  // An attachment the Session no longer holds opens the Session with a notice and marks nothing.
  await page.goto(`/reports?session=${sessionId}&evidence=${before}-removed`);
  await expect(heading).toBeVisible();
  await expect(page.getByTestId("session-evidence-missing")).toHaveText(
    textIn("zh-TW", "session.selectedEvidenceMissing"),
  );
  await expect(focusedEvidence(page)).toHaveCount(0);
});
