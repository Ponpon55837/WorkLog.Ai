// #659: the version a page holds is never older than the one its own last save was answered with.
import { afterEach, describe, expect, it } from "vitest";
import { useAttentionStore } from "../../../apps/web/src/stores/attention.js";
import { useKnowledgePagesStore } from "../../../apps/web/src/stores/knowledge-pages.js";
import { useReportPresentationStore } from "../../../apps/web/src/stores/report-presentation.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

type Case = {
  name: string;
  /** What the server answers a read with while it holds this version. */
  reading: (version: number) => unknown;
  /** What the server answers the save that made this version with. */
  answer: (version: number) => unknown;
  show: () => Promise<unknown> | void;
  save: () => Promise<unknown>;
  shown: () => unknown;
};

const never = new Promise<never>(() => undefined);
const session = (version: number) => ({ id: "s1", summary: `Text ${version}`, writeRevision: `db.${version}` });
const presentation = (revision: number) => ({
  summaryId: "r1",
  revision,
  state: { pinned: [], hidden: [], overrides: [] },
  history: { items: [], completeness: { state: "complete" } },
});
const reminder = { kind: "decision" as const, projectId: "p1", sourceId: "d1", sourceRevision: "source-1" };
const item = (revision: number, other: Partial<Record<keyof typeof reminder, string>> = {}) => ({
  id: Object.values({ ...reminder, ...other }).join(),
  ...reminder,
  ...other,
  preference: { revision, state: revision === 1 ? "visible" : "hidden" },
});
/** Reminders that differ from the saved one in a single part of its identity. */
const otherReminders = [{ kind: "session" }, { projectId: "p2" }, { sourceId: "d0" }, { sourceRevision: "source-2" }];
const sessionShown = () => useSessionsStore().selectedDetail?.session.writeRevision;

/** A reminder saved while the list shows it as the row `row` makes of it. */
function reminderCase(name: string, row: (own: ReturnType<typeof item>) => unknown): Case {
  return {
    name,
    reading: (revision) => ({
      outcome: "attention",
      items: [row(item(revision)), ...otherReminders.map((other) => item(1, other))],
      groups: [],
    }),
    answer: (revision) => ({ outcome: "attention_preference", preference: item(revision).preference }),
    show: () => useAttentionStore().setActive(true),
    save: () => useAttentionStore().setPreference({ ...reminder, expectedRevision: 1, action: "hide" }),
    shown: () => {
      const [own, ...others] = useAttentionStore()
        .entries.flatMap((entry) => ("preview" in entry ? entry.preview : [entry]))
        .map(({ preference }) => preference?.revision);
      return others.length === otherReminders.length && others.every((revision) => revision === 1) ? own : undefined;
    },
  };
}

const cases: Case[] = [
  {
    name: "Session edits",
    reading: (version) => ({ session: session(version), links: { items: [] } }),
    answer: (version) => ({ outcome: "session_edits_saved", duplicate: false, session: session(version) }),
    show: () => useSessionsStore().openSessionDetail("s1") as Promise<unknown>,
    save: () =>
      useSessionsStore().saveSessionEdits({ sessionId: "s1", baseVersion: "db.1", idempotencyKey: "k", summary: "x" }),
    shown: () => Number(sessionShown()?.split(".")[1]),
  },
  {
    name: "voiding a Session",
    reading: (version) => ({ session: session(version), links: { items: [] } }),
    answer: (version) => ({ outcome: "session_void_updated", duplicate: false, session: session(version) }),
    show: () => useSessionsStore().openSessionDetail("s1") as Promise<unknown>,
    save: () => useSessionsStore().setSessionVoid({ sessionId: "s1", voided: true, reason: "r" }),
    shown: () => Number(sessionShown()?.split(".")[1]),
  },
  {
    name: "a report's presentation",
    reading: presentation,
    answer: presentation,
    show: () => useReportPresentationStore().setSummary("r1"),
    save: () =>
      useReportPresentationStore().save({ summaryId: "r1", expectedRevision: 1, state: presentation(1).state }),
    shown: () => useReportPresentationStore().data?.revision,
  },
  {
    name: "a Knowledge page",
    reading: (version) => ({
      outcome: "knowledge_pages",
      items: [
        { id: "k0", version: 1 },
        { id: "k1", version },
      ],
    }),
    answer: (version) => ({ outcome: "knowledge_page_updated", page: { id: "k1", version } }),
    show: () => useKnowledgePagesStore().setListActive(true),
    save: () => useKnowledgePagesStore().updatePage({ pageId: "k1", baseVersion: 1, sections: [] }),
    shown: () => {
      const [other, page] = useKnowledgePagesStore().pages;
      return other?.version === 1 ? page?.version : undefined;
    },
  },
  reminderCase("a reminder", (own) => own),
  reminderCase("a reminder of a group", (own) => ({ id: "decision:pending:p", count: 200, preview: [own] })),
];

let harness: ReturnType<typeof createStoreHarness>;
afterEach(async () => harness.cleanup());

describe("a save's own answer in the cache", () => {
  for (const { name, reading, answer, show, save, shown } of cases) {
    it(`${name}: shows the answer while the re-read is unanswered`, async () => {
      harness = createStoreHarness(() => reading(1));
      await show();
      await eventually(() => expect(shown()).toBe(1));
      harness.setResponder(({ method }) => (method === "GET" ? never : answer(2)));

      void save();

      await eventually(() => expect(shown()).toBe(2));
    });

    it(`${name}: keeps a newer version that was read before the answer arrived`, async () => {
      harness = createStoreHarness(() => reading(1));
      await show();
      await eventually(() => expect(shown()).toBe(1));
      let release: (value: unknown) => void = () => undefined;
      let reads = (): unknown => reading(3);
      harness.setResponder(({ method }) =>
        method === "GET" ? reads() : new Promise((resolve) => (release = resolve)),
      );
      void save();
      await harness.invalidateAll();
      await eventually(() => expect(shown()).toBe(3));
      let reread = false;
      reads = () => {
        reread = true;
        return never;
      };

      release(answer(2));

      await eventually(() => expect(reread).toBe(true));
      expect(shown()).toBe(3);
    });
  }
});

describe("a Session read outside its detail query", () => {
  async function openedAt(writeRevision: string) {
    harness = createStoreHarness(() => ({ session: { ...session(5), writeRevision }, links: { items: [] } }));
    await useSessionsStore().openSessionDetail("s1");
    expect(sessionShown()).toBe(writeRevision);
  }

  for (const read of ["reloadSession", "openSessionDetail"] as const) {
    it(`${read}: a reading that began before a save does not put the older version back`, async () => {
      await openedAt("db.10");
      harness.setResponder(() => ({ session: session(9), links: { items: [] } }));
      await useSessionsStore()[read]("s1");
      expect(sessionShown()).toBe("db.10");
    });

    it(`${read}: takes a reading of the restored database, whose count started elsewhere`, async () => {
      await openedAt("db.10");
      harness.setResponder(() => ({
        session: { ...session(9), writeRevision: "restored.9" },
        links: { items: [] },
      }));
      await useSessionsStore()[read]("s1");
      expect(sessionShown()).toBe("restored.9");
    });
  }
});

describe("the next step statuses of a saved Session", () => {
  const listed = (version: number, nextSteps: string[]) => ({
    ...session(version),
    workSummary: { nextSteps },
  });

  for (const [name, rewritten, expected] of [
    ["keeps them while the list is the same", ["Step A"], [{ status: "completed" }]],
    ["drops them when the list was rewritten", ["Step B"], undefined],
  ] as const) {
    it(`${name}, until the re-read answers`, async () => {
      harness = createStoreHarness(() => ({
        session: listed(1, ["Step A"]),
        links: { items: [] },
        nextStepStatuses: [{ status: "completed" }],
      }));
      await useSessionsStore().openSessionDetail("s1");
      harness.setResponder(({ method }) =>
        method === "GET"
          ? never
          : { outcome: "session_edits_saved", duplicate: false, session: listed(2, [...rewritten]) },
      );

      void useSessionsStore().saveSessionEdits({
        sessionId: "s1",
        baseVersion: "db.1",
        idempotencyKey: "k",
        summary: "x",
      });

      await eventually(() => expect(sessionShown()).toBe("db.2"));
      expect(useSessionsStore().selectedDetail?.nextStepStatuses).toEqual(expected);
    });
  }
});
