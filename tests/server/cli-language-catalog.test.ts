import { describe, expect, it } from "vitest";
import { TEXT as cliArgs } from "../../apps/server/src/cli-args.js";
import { CLI_TEXT, COMMAND_SUMMARIES } from "../../apps/server/src/cli-text.js";
import { TEXT as databaseBusy } from "../../apps/server/src/database-busy-diagnosis.js";
import { DOCTOR_TEXT } from "../../apps/server/src/doctor-text.js";
import { TEXT as listenError } from "../../apps/server/src/listen-error.js";
import { TEXT as serviceCli } from "../../apps/server/src/service-cli-core.js";
import { TEXT as standalone } from "../../apps/server/src/standalone-cli.js";
import { TEXT as startApi } from "../../apps/server/src/start-api.js";
import { TEXT as startupCheck } from "../../apps/server/src/startup-check.js";
import { TEXT as track } from "../../apps/server/src/track-cli.js";
import { TEXT as usage } from "../../apps/server/src/usage-cli.js";
import { USER_SERVICE_TEXT } from "../../apps/server/src/user-service-text.js";

const TABLES = {
  cliArgs,
  CLI_TEXT,
  databaseBusy,
  DOCTOR_TEXT,
  listenError,
  serviceCli,
  standalone,
  startApi,
  startupCheck,
  track,
  usage,
  USER_SERVICE_TEXT,
};

/** One value that serves as any parameter: a list, a record with the fields the tables read, and the text "x". */
const ANY = Object.assign(["x"], {
  state: "running",
  status: "x",
  manager: "x",
  enabled: true,
  directories: ["x"],
  path: "x",
  mode: "600",
  version: "1",
  affected: true,
  executable: "x",
  toString: () => "x",
});

type Sentence = (...params: unknown[]) => unknown;

// Han characters and the full-width punctuation that would give a Chinese sentence away.
const CHINESE = /[\p{Script=Han}，。：；！？（）「」、]/u;

/** Every sentence of every table, written with all parameters present and then with all of them empty. */
function written(language: "zh-TW" | "en-US"): Array<{ code: string; text: string }> {
  return Object.entries(TABLES).flatMap(([table, entries]) =>
    Object.entries(entries as unknown as Record<string, Record<string, Sentence>>).flatMap(([code, sentences]) => {
      const sentence = sentences[language]!;
      const present = JSON.stringify(sentence(...Array<unknown>(8).fill(ANY)));
      let empty: string | undefined;
      try {
        empty = JSON.stringify(sentence(...Array<unknown>(8).fill(undefined)));
      } catch {
        // A sentence that reads a list or a record has no empty form.
      }
      return [present, empty]
        .filter((text): text is string => text !== undefined)
        .map((text) => ({ code: `${table}.${code}`, text }));
    }),
  );
}

describe("command line text catalog", () => {
  it("writes every sentence in en-US without Chinese", () => {
    const chinese = [...written("en-US"), { code: "summaries", text: JSON.stringify(COMMAND_SUMMARIES["en-US"]) }]
      .filter(({ text }) => CHINESE.test(text))
      .map(({ code }) => code);
    expect(chinese).toEqual([]);
  });

  // Most of these need a broken database, a failed build or a registered plugin to print, so the transcript cannot
  // reach them. Every Chinese run in the snapshot was checked to exist in the sources before the change.
  it("keeps every zh-TW sentence", async () => {
    const lines = written("zh-TW").map(({ code, text }) => `${code} ${text}`);
    await expect(lines.join("\n") + "\n").toMatchFileSnapshot("./__golden__/cli-language-zh-TW-catalog.txt");
  });
});
