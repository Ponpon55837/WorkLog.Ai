import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entryComputer, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const DIRECTORY = ".openspec/handoffs";
const NEVER = ["2026-02-30", "2026-02-29", "2026-06-31", "2026-13-01", "2026-00-10", "9999-99-99"];
const REAL = "2028-02-29";
const pathOf = (date: string) => `${DIRECTORY}/${date}.md`;
const sourcePaths = [...NEVER, REAL].map(pathOf);

const invalid = (date: string) =>
  expect.objectContaining({
    sourcePath: pathOf(date),
    reason: "invalid_date",
    detail: expect.stringContaining(`"${date}"`),
  });

const ENTRIES = {
  MCP: {
    preview: ({ agent, root }: EntryComputer) => agent("work_preview_handoff_import", { projectRoot: root }),
    apply: ({ agent, root }: EntryComputer) => agent("work_import_handoffs", { projectRoot: root, sourcePaths }),
    applied: { outcome: "imported", imported: 1, skipped: { invalid_date: NEVER.map((_date, place) => place) } },
  },
  REST: {
    preview: ({ person, project }: EntryComputer) => person("GET", `/imports/handoffs/preview?${project}`),
    apply: ({ person, root }: EntryComputer) => person("POST", "/imports/handoffs", { projectRoot: root, sourcePaths }),
    applied: {
      outcome: "imported",
      imported: [{ title: `Orchard ${REAL}` }],
      skipped: NEVER.map(invalid),
      failures: [],
    },
  },
};

describe.each(Object.entries(ENTRIES))("handoff files with dates that never were, over %s (#669)", (_name, entry) => {
  it("are skipped with their date quoted, and the file beside them is imported", async () => {
    const computer = await entryComputer();
    mkdirSync(join(computer.root, DIRECTORY), { recursive: true });
    for (const date of [...NEVER, REAL]) {
      const text = `# Orchard ${date}\n\nStatus: complete\nRecorded date: ${date}\n\n## Summary\nPruned a tree.\n`;
      writeFileSync(join(computer.root, pathOf(date)), text);
    }

    const { items } = await entry.preview(computer);
    expect(items).toHaveLength(sourcePaths.length);
    expect(items).toEqual(expect.arrayContaining(NEVER.map(invalid)));

    expect(await entry.apply(computer)).toMatchObject(entry.applied);
    const { items: sessions } = await computer.person("GET", `/sessions?${computer.project}`);
    expect(sessions.map((session: Answered) => session.completedAt)).toEqual([`${REAL}T12:00:00.000Z`]);
  });
});
