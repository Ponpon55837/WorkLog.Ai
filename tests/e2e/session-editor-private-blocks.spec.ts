// #675 (red team M-3): the editor lists the private blocks a save may hide, one row each. At 375 px the start of two
// blocks that share a long beginning was cut at the same character, so the rows read alike and a user could tick the
// wrong one; the field's name broke over two lines. What only a browser can show is checked here, at the three widths
// and both themes: every row shows the part of its block that differs from the others, the field name keeps one line,
// and nothing makes the dialog scroll sideways. Synthetic data only. A screenshot of each case is written to the
// folder named by E2E_SHOTS_DIR when it is set.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { withAgentStore } from "./helpers/agent-store.js";
import { tt } from "./helpers/i18n.js";

const STEM = "FICTIONAL-VALUE-THAT-IS-LONG-ENOUGH-TO-BE-CUT-AT-375-PX-";
const FIRST = `<private>${STEM}ALPHA-ONE</private>`;
const SECOND = `<private>${STEM}ALPHA-TWO</private>`;
const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** The row's own text node: what the list shows of the block. */
const shown = (rows: Locator) => rows.locator("code").allTextContents();

for (const width of [375, 768, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`private blocks that share a beginning are told apart at ${width} px, ${scheme}`, async ({
      page,
      request,
    }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const root = mkdtempSync(join(tmpdir(), "private-blocks-fictional-"));
      roots.push(root);
      const project = (await (
        await request.post("/api/projects", { data: { name: `Private blocks ${tag}`, rootPath: root } })
      ).json()) as { id: string };
      await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
      const finalized = await request.post("/api/work/finalize", {
        data: {
          projectRoot: root,
          idempotencyKey: `private-blocks-${tag}`,
          title: `Private blocks ${tag}`,
          summary: "Deploy done.",
          changedFiles: ["src/a.ts"],
          verification: { status: "passed" },
          workSummary: { outcomes: ["First outcome"], scope: [], decisions: [], verification: [], nextSteps: [] },
        },
      });
      expect(finalized.ok()).toBeTruthy();
      const sessionId = ((await finalized.json()) as { session: { id: string } }).session.id;
      withAgentStore((store) => {
        const written = store.updateSessionSummary({
          sessionId,
          idempotencyKey: `private-blocks-seed-${tag}`,
          mode: "replace",
          summary: `Deploy ${FIRST} and ${SECOND}.`,
          // Rule b: the field keeps the blocks as text, so the write names the revision it read (and selects nothing).
          privateSelection: {
            baseVersion: (store.getSessionById(sessionId) as { writeRevision: string }).writeRevision,
            blocks: [],
          },
        });
        if (written.outcome !== "summary_updated") throw new Error("Expected the seed summary to be stored.");
      });

      await page.goto(`/sessions?session=${sessionId}`);
      await page.getByRole("button", { name: tt("session.editSession") }).click();
      const editor = page.getByRole("dialog", { name: tt("session.editSession") });
      await expect(editor).toBeVisible();
      const panel = editor.getByTestId("session-editor-private-blocks");
      const rows = panel.locator(".session-editor__private-choice");
      await expect(rows).toHaveCount(2);

      // The two rows show different text, and each shows the end where its block differs from the other.
      const [first, second] = await shown(rows);
      expect(first).not.toBe(second);
      expect(first).toContain("ONE");
      expect(second).toContain("TWO");
      // The aria name is the whole block: what is tickable is not shortened.
      await expect(
        panel.getByRole("checkbox", {
          name: tt("session.hidePrivateBlock", { field: tt("session.summary"), text: FIRST }),
        }),
      ).toBeVisible();

      // The field's name keeps one line: its box is no taller than a line of its own text.
      for (const name of await rows.locator(".session-editor__private-field").all()) {
        const box = await name.evaluate((element) => {
          const { height } = element.getBoundingClientRect();
          return { height, line: Number.parseFloat(getComputedStyle(element).lineHeight) };
        });
        expect(box.height).toBeLessThan(box.line * 1.5);
      }

      // Nothing scrolls sideways: the dialog, its form and the list are as wide as what they show.
      const overflow = await page.evaluate(() => {
        const measure = (element: Element | null) =>
          element ? { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth } : null;
        return {
          page: measure(document.documentElement),
          dialog: measure(document.querySelector('[role="dialog"]')),
          form: measure(document.querySelector("#session-editor-form")),
          list: measure(document.querySelector('[data-testid="session-editor-private-blocks"]')),
        };
      });
      for (const [name, sizes] of Object.entries(overflow)) {
        expect(sizes, name).not.toBeNull();
        expect(sizes!.scrollWidth, `${name} at ${width} px`).toBe(sizes!.clientWidth);
      }

      if (process.env.E2E_SHOTS_DIR) {
        mkdirSync(process.env.E2E_SHOTS_DIR, { recursive: true });
        await panel.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(process.env.E2E_SHOTS_DIR, `editor-blocks-${width}-${scheme}.png`) });
        await info.attach(`editor-blocks-${width}-${scheme}`, {
          body: JSON.stringify(overflow),
          contentType: "application/json",
        });
      }
    });
  }
}
