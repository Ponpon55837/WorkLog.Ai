import { describe, expect, it } from "vitest";
import {
  diskFilledText,
  leftoverJournalText,
  notCommittedText,
  spaceShortfallText,
  type SpaceShortfall,
  type UpgradeOutcome,
} from "../../packages/storage/src/upgrade-stop-text.js";
import type { LanguageText } from "../../packages/shared/src/language-error.js";
import type { UpgradeVolume } from "../../packages/storage/src/upgrade-space.js";

const GIB = 1024 ** 3;
const CHINESE = /[\p{Script=Han}，。：；（）「」、]/u;
/** The amounts and folders a sentence names. The order differs by language. */
const factsIn = (text: string) => (text.match(/\d+\.\d+ GiB|\/[a-z]+/g) ?? []).sort();

const shortfalls: SpaceShortfall[] = (["kept", "compared", "none"] as const).flatMap((copy) =>
  (["database", "backup", "temporary"] as const).flatMap((volume) =>
    [0, 2 * GIB].flatMap((temporaryBytes) =>
      [0, 5 * GIB].map((journalBytes) => ({
        copy,
        volume,
        directory: "/scratch",
        neededBytes: 20 * GIB,
        freeBytes: 7 * GIB,
        headroomBytes: GIB / 16,
        backupBytes: 3 * GIB,
        temporaryBytes,
        earlier: { count: 1, bytes: 4 * GIB },
        leftoverJournal: leftoverJournalText(journalBytes),
      })),
    ),
  ),
);
const outcomes: UpgradeOutcome[] = [true, false].flatMap((unchanged) => [
  { unchanged, backupBytes: 3 * GIB, withdrawn: false },
  { unchanged, backupBytes: undefined, withdrawn: true },
  { unchanged, backupBytes: undefined, withdrawn: false },
]);
const volumes: UpgradeVolume[][] = [
  [],
  [
    { folders: [{ name: "database", directory: "/data" }], freeBytes: GIB },
    { folders: [{ name: "temporary", directory: "/scratch" }], freeBytes: undefined },
  ],
];
const stops: LanguageText[] = [
  ...shortfalls.map(spaceShortfallText),
  ...outcomes.flatMap((outcome) => [
    ...volumes.flatMap((written) =>
      [
        { bytes: 0, emptied: true },
        { bytes: 6 * GIB, emptied: true },
        { bytes: 6 * GIB, emptied: false },
      ].map((journal) => diskFilledText(written, outcome, journal)),
    ),
    ...[true, false].flatMap((diskError) =>
      [undefined, { "zh-TW": "缺少的紀錄", "en-US": "missing records" }].map((missing) =>
        notCommittedText(outcome, diskError, missing),
      ),
    ),
  ]),
];

describe("why an upgrade stopped, in each language", () => {
  it("names the same amounts and folders in both, and no Chinese in the English one", () => {
    expect(stops).toHaveLength(96);
    for (const { "zh-TW": chinese, "en-US": english } of stops) {
      expect(factsIn(english), english).toEqual(factsIn(chinese));
      expect(english).not.toMatch(CHINESE);
    }
  });

  it("tells stops apart in English wherever Chinese does", () => {
    const english = new Map(stops.map((stop) => [stop["zh-TW"], stop["en-US"]]));
    expect(new Set(english.values()).size).toBe(english.size);
  });
});
