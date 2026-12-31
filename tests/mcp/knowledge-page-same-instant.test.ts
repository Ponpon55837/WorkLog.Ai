import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entryComputer, tick, type Answered } from "../helpers/entry-computer.js";

const DIRECTORY = ".openspec/handoffs";
const DATE = "2029-12-20";
const SLUG = "orchard-rules";
const TWELVE = Array.from({ length: 12 }, (_, index) => `apple-${index}`);

/** A computer whose page is written from, and reviewed through, a handoff of `DATE`: files with a date alone share noon. */
async function reviewedPage() {
  const { root, agent } = await entryComputer();
  mkdirSync(join(root, DIRECTORY), { recursive: true });
  const importFiles = async (names: readonly string[]): Promise<Answered> => {
    for (const name of names) {
      const lines = [`# ${name}`, "Status: complete", `Recorded date: ${DATE}`, "## Summary", `Pruned ${name}.`];
      writeFileSync(join(root, DIRECTORY, `${name}.md`), [...lines, `changedFiles: ["src/${name}.ts"]`].join("\n\n"));
    }
    tick();
    const sourcePaths = names.map((name) => `${DIRECTORY}/${name}.md`);
    return agent("work_import_handoffs", { projectRoot: root, sourcePaths });
  };
  const [source] = (await importFiles(["source"])).sessionIds as string[];
  const read = () => agent("work_get_knowledge_page_context", { projectRoot: root, slug: SLUG });
  const save = async (content: string) => {
    const { reviewToken } = await read();
    tick();
    const sections = [{ heading: "Rules", content, sourceSessionIds: [source] }];
    const input = { projectRoot: root, slug: SLUG, idempotencyKey: content, reviewToken, sections };
    expect(await agent("work_save_knowledge_page", input)).toMatchObject({ outcome: "knowledge_page_saved" });
  };
  const waiting = async (): Promise<number> => {
    const { page, notListed, sessions } = await read();
    expect(sessions).toHaveLength(page.newSessionCount);
    expect(notListed).toBeUndefined();
    return page.newSessionCount;
  };

  await agent("work_request_knowledge_page_update", {
    projectRoot: root,
    slug: SLUG,
    title: "Rules",
    question: "Which?",
  });
  await save("First.");
  return { importFiles, save, waiting };
}

describe("a Knowledge page and handoffs of the day it is reviewed through (#659)", () => {
  it.each([1, 2, 3])("counts every one until it is reviewed, and none again: run %i", async () => {
    const { importFiles, save, waiting } = await reviewedPage();
    expect(await waiting()).toBe(0);

    expect(await importFiles(TWELVE)).toMatchObject({ imported: 12 });
    expect(await waiting()).toBe(12);

    await save("Second.");
    expect(await waiting()).toBe(0);
    expect(await importFiles(TWELVE)).toMatchObject({ imported: 0 });
    expect(await waiting()).toBe(0);

    expect(await importFiles(["pear"])).toMatchObject({ imported: 1 });
    expect(await waiting()).toBe(1);
  });
});
