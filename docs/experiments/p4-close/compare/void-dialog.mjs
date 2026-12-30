/*
 * #571: the dialog that voids a Session, in 1.7.36 and now, on the same database (made by 1.7.36, a copy upgraded): which
 * of the pages and reports that cite the Session can a person name before confirming, and are any others named.
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { open, project, workspace } from "./builds.mjs";
import { closeBrowser, person } from "./browser.mjs";

const VERSIONS = ["1.7.36", "now"];

export async function voidDialog() {
  const folder = workspace();
  const files = { "1.7.36": join(folder, "old.sqlite"), now: join(folder, "now.sqlite") };
  const old = await open("1.7.36", files["1.7.36"]);
  const { id: projectId, root } = project(old.store, folder, "orchard");
  const api = `${await old.listen()}/api`;
  const send = async (path, body) => {
    const response = await globalThis.fetch(`${api}${path}`, {
      ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`${path}: ${await response.text()}`);
    return response.json();
  };
  const work = async (key, completedAt) => {
    const { session } = await send("/work/finalize", {
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional work ${key}`,
      summary: "Fictional completed work.",
      completedAt,
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
    });
    return session.id;
  };
  const report = async (title, date, source) => {
    const { request } = await send("/reports/synthesis-requests", { period: "week", date, projectId });
    await send(`/reports/synthesis-requests/${request.id}/context`);
    await send("/reports/summaries", {
      requestId: request.id,
      title,
      executiveSummary: "Fictional text.",
      themes: [{ title: "Theme", detail: "Detail.", sourceSessionIds: [source] }],
      ...{ highlights: [], verification: [], risks: [], decisions: [], nextSteps: [] },
      sourceSessionIds: [source],
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    });
  };
  const page = (title, slug, source, headings) => {
    old.store.requestKnowledgePageUpdate({ projectRoot: root, slug, title, question: "What is where?" });
    for (const start = Date.now(); Date.now() === start; );
    const { reviewToken } = old.store.getKnowledgePageContext({ projectRoot: root, slug });
    const saved = old.store.saveKnowledgePage({
      projectRoot: root,
      slug,
      idempotencyKey: slug,
      reviewToken,
      sections: headings.map((heading) => ({ heading, content: "Fictional text.", sourceSessionIds: [source] })),
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  };
  const a = await work("A", "2026-09-10T12:00:00Z");
  const b = await work("B", "2026-09-17T12:00:00Z");
  page("Page citing A", "of-a", a, ["Ropes", "Sails"]);
  page("Page citing B", "of-b", b, ["Anchors"]);
  await report("Report citing A", "2026-09-10", a);
  await report("Report citing B", "2026-09-17", b);
  await old.close();
  copyFileSync(files["1.7.36"], files.now);

  const rows = [];
  for (const version of VERSIONS) {
    const side = await open(version, files[version]);
    side.settle();
    const user = await person(side);
    await user.goto(`/sessions?session=${a}`);
    const { page: tab, word } = user;
    const item = tab.getByRole(version === "now" ? "menuitem" : "button", { name: word("session.voidSession") });
    if (version === "now") await user.click(tab.getByRole("button", { name: word("session.moreActions") }), "more actions");
    await user.click(item, "void Session");
    const dialog = tab.getByRole("dialog", { name: word("session.voidSession") });
    await dialog.waitFor();
    if (version === "now")
      await user.click(dialog.getByText(word("session.voidImpactShowList")), "show what cites it");
    await tab.waitForLoadState("networkidle");
    const text = await dialog.innerText();
    const named = (title) => text.includes(title);
    rows.push({
      version,
      affectedNamed: ["Page citing A", "Report citing A"].filter(named),
      affected: 2,
      othersNamed: ["Page citing B", "Report citing B"].filter(named),
      steps: user.taken().steps,
      dialog: text.replace(/\s+/g, " ").trim(),
    });
    await user.close();
    await side.close();
  }
  await closeBrowser();
  return { rows };
}
