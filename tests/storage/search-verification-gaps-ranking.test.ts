import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";

/*
 * Ranking with verification gaps in the index (#527), against adversarial records. The right answer of every question is
 * the one the rules that generate the records give, never one read off the search.
 */

/** A: a newer Session that decided something, against three older ones that only left it unverified. */
const DECIDED = [
  ["wayland", "scaling"],
  ["sqlite", "vacuum"],
  ["webhook", "retry"],
  ["tooltip", "clipping"],
  ["proxy", "timeout"],
  ["夜間", "備份"],
  ["鍵盤", "焦點"],
  ["installer", "signing"],
  ["locale", "fallback"],
  ["cursor", "pagination"],
] as const;

/** B: the sentence one Session writes as verification, and another writes there and again as a gap. */
const REPEATED = [
  "safari drag preview checked by hand",
  "arm64 packaging ran on one machine",
  "printer margins compared with the old layout",
  "offline sync replayed from a fixture",
  "dark theme contrast measured on two pages",
  "匯出檔案在合成資料上比對過",
  "通知權限只在預設設定下確認",
  "tray icon redraw watched after sleep",
  "archive restore tried with a small file",
  "shortcut conflicts listed from the menu",
];

/** C: nothing was recorded about these. */
const UNRELATED = [
  "quantum billing ledger",
  "submarine telemetry uplink",
  "vineyard frost sensor",
  "火星探測車輪胎",
  "braille embosser driver",
  "tidal turbine calibration",
];

/** D: a gap asked for in its own words. */
const GAPS = [
  "Fractional scaling under Wayland was not tried",
  "Screen reader output on Windows is still unheard",
  "No run against a database above two gigabytes",
  "The migration was never interrupted by power loss",
  "尚未在高對比模式下看過對話框",
  "沒有用真的印表機列印過報告",
  "IPv6 only networks were not exercised",
  "Right to left layout has no screenshot",
];

const stores: WorkIntelligenceStore[] = [];
const base = mkdtempSync(join(tmpdir(), "wi-gaps-ranking-"));
const names = new Map<string, string>();
let store: WorkIntelligenceStore;
let clock = Date.UTC(2026, 0, 1);
let serial = 0;

function save(name: string, extra: Record<string, unknown>, gaps: string[] = []): void {
  vi.setSystemTime(new Date((clock += 86_400_000)));
  const result = store.finalizeSession({
    projectRoot: base,
    idempotencyKey: `r${(serial += 1)}`,
    title: "Routine pass",
    summary: "Tidied the workspace.",
    verification: { status: "passed", ...(gaps.length > 0 ? { gaps } : {}) },
    ...extra,
  } as never);
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  names.set(result.session.id, name);
}

const sections = (part: Record<string, string[]>) => ({
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], ...part },
});

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  store.updateProject(store.addProject("Apiary", base).id, { status: "tracked" });
  for (let index = 0; index < 60; index += 1) {
    save(`filler ${index}`, {
      summary: `Ordinary maintenance number ${index} of the comb and frame.`,
      ...sections({ outcomes: ["Kept the hive records current."] }),
    });
  }
  DECIDED.forEach(([first, second], index) => {
    for (const old of [1, 2, 3]) save(`A${index} gap ${old}`, {}, [`${first} ${second} was not verified`]);
    const decided = `Chose how ${first} ${second} is handled.`;
    save(`A${index} decided`, index % 2 === 0 ? { summary: decided } : sections({ decisions: [decided] }));
  });
  REPEATED.forEach((sentence, index) => {
    save(`B${index} double`, sections({ verification: [sentence] }), [sentence]);
    save(`B${index} single`, sections({ verification: [sentence] }));
  });
  GAPS.forEach((gap, index) => save(`D${index}`, {}, [gap]));
  buildProjections(store);
  vi.useRealTimers();
});

afterAll(() => {
  for (const each of stores.splice(0)) each.close();
  rmSync(base, { recursive: true, force: true });
});

function ask(q: string) {
  const result = store.recall({ q, limit: 10 });
  if (result.outcome !== "recall") throw new Error(result.outcome);
  return {
    confidence: result.confidence,
    names: result.hits.map((hit) => names.get(hit.id)!),
    fields: result.hits.map((hit) => hit.matchedIn),
  };
}

describe("ranking with verification gaps", () => {
  it.each(DECIDED.map(([first, second], index) => [`A${index}`, `${first} ${second}`]))(
    "%s: a newer short decision comes before the older gaps (%s)",
    (key, q) => {
      expect(ask(q).names[0]).toBe(`${key} decided`);
    },
  );

  it.each(REPEATED.map((sentence, index) => [`B${index}`, sentence]))(
    "%s: a sentence written twice is one hit and no higher for it (%s)",
    (key, q) => {
      const own = ask(q).names.filter((name) => name.startsWith(`${key} `));
      expect(own).toEqual([`${key} single`, `${key} double`]);
    },
  );

  it.each(UNRELATED)("C: finds nothing for %s", (q) => {
    expect(ask(q)).toMatchObject({ confidence: "none", names: [] });
  });

  it.each(GAPS.map((gap, index) => [`D${index}`, gap]))("%s: finds the Session by its gap (%s)", (key, q) => {
    const answer = ask(q);
    expect(answer.names[0]).toBe(key);
    expect(answer.fields[0]).toContain("verificationGaps");
    expect(answer.confidence).toBe("low");
  });
});

/** E: an old gap, one short sentence, against a newer decision that says `extra` more words. */
const FILLER = (
  "The settings page now reads the value once when it opens and keeps it until the reader changes it again " +
  "so the two panels never disagree about what is stored and the list no longer jumps while loading"
).split(" ");

describe("an old gap against a newer decision of an ordinary length", () => {
  it.each([0, 10, 20, 35])("the decision comes first when it says %i more words", (extra) => {
    store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    store.updateProject(store.addProject(`Apiary ${extra}`, base).id, { status: "tracked" });
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let index = 0; index < 60; index += 1) {
      save(`filler ${index}`, { summary: `Ordinary maintenance number ${index} of the comb and frame.` });
    }
    DECIDED.forEach(([first, second], index) => {
      save(`A${index} gap`, {}, [`${first} ${second} was not verified`]);
      const decided = `Chose how ${first} ${second} is handled. ${FILLER.slice(0, extra).join(" ")}`;
      save(`A${index} decided`, index % 2 === 0 ? { summary: decided } : sections({ decisions: [decided] }));
    });
    buildProjections(store);
    vi.useRealTimers();
    expect(DECIDED.map(([first, second]) => ask(`${first} ${second}`).names[0])).toEqual(
      DECIDED.map((_, index) => `A${index} decided`),
    );
  });
});
