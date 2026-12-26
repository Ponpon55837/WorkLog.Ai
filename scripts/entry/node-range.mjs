/**
 * The one Node.js version check. Node.js built-ins (here and in display-language.mjs, which says what language a refusal
 * is in) only: it runs before anything else loads. Every program entry is a
 * thin shell whose only static imports are `node:*` modules and this file; the shell calls a gate below and then
 * `await import()`s the real entry. That order matters because ESM links the whole static import graph before it runs
 * any module, so a gate placed first in a module that statically reaches `node:sqlite` never runs on a Node.js without
 * it. The range itself lives only in the root package.json `engines.node`, which the builds copy into the package.json
 * beside each bundle.
 */
import { readFileSync, writeSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { processLanguage } from "./display-language.mjs";

// For apps/mcp/src/launcher.ts, a program entry: entries statically import only node:* and this file.
export { processLanguage };

/** The exit code of a refusal (EX_CONFIG): a service manager that is told not to restart on it stops retrying. */
export const UNSUPPORTED_NODE_EXIT_CODE = 78;
/** Where an entry's package.json is, from the entry file: apps/<app>/dist/<entry>.js, in a checkout and in every bundle. */
const ENTRY_PACKAGE_JSON = "../../../package.json";

/** Groups: major, minor, patch, prerelease marker. A string that does not match is unreadable. */
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** A bound is `>=` or `<` followed by MAJOR[.MINOR[.PATCH]]. */
const COMPARATOR = /^(>=|<)(\d+)(?:\.(\d+))?(?:\.(\d+))?$/;

function readVersion(version) {
  const match = VERSION.exec(String(version).trim());
  return match ? { numbers: match.slice(1, 4).map(Number), prerelease: match[4] !== undefined } : undefined;
}

function compareNumbers(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/**
 * Whether `version` lies in `range`: a union (`||`) of intervals, each a run of `>=X.Y.Z` and `<X.Y.Z` bounds. Versions
 * order as in semver: a prerelease (`26.15.1-pre`, a nightly, a release candidate) comes before the release with the
 * same numbers, so it fails `>=` at its own numbers and passes `<` only below them (`25.0.0-rc.1` is not `<25`). A
 * version that cannot be read is not supported. A range that cannot be read throws: failing open would turn the check
 * off, and failing closed on every Node.js shows up at once in the tests.
 */
export function satisfiesNodeRange(range, version) {
  const intervals = String(range)
    .split("||")
    .map((interval) =>
      interval
        .trim()
        .split(/\s+/)
        .map((text) => {
          const match = COMPARATOR.exec(text);
          if (!match)
            throw new Error(`Node.js version range "${range}" has a bound that is not >=X.Y.Z or <X.Y.Z: "${text}".`);
          return { operator: match[1], numbers: [match[2], match[3] ?? 0, match[4] ?? 0].map(Number) };
        }),
    );
  const actual = readVersion(version);
  if (!actual) return false;
  return intervals.some((bounds) =>
    bounds.every(({ operator, numbers }) => {
      const order = compareNumbers(actual.numbers, numbers);
      return operator === ">=" ? order > 0 || (order === 0 && !actual.prerelease) : order < 0;
    }),
  );
}

/** Every text of a refusal, one entry per language; an entry carries its own separators. */
const TEXT = {
  noVersion: { "zh-TW": () => "讀不到版本", "en-US": () => "an unreadable version" },
  interval: {
    "zh-TW": ({ lower, upper }) => (upper ? `${lower} 以上、${upper} 以前` : `${lower} 以上`),
    "en-US": ({ lower, upper }) => (upper ? `${lower} or later and earlier than ${upper}` : `${lower} or later`),
  },
  intervals: {
    "zh-TW": ({ parts }) => parts.join("，或 "),
    "en-US": ({ parts }) => parts.join(", or "),
  },
  outsideRange: {
    "zh-TW": ({ range, found, targets }) =>
      `Work Intelligence 需要 Node.js ${range}，目前是 ${found}。請升級到 Node.js ${targets}，再重新啟動。`,
    "en-US": ({ range, found, targets }) =>
      `Work Intelligence needs Node.js ${range}; this is ${found}. Upgrade to Node.js ${targets}, then start it again.`,
  },
  unreadableRange: {
    "zh-TW": ({ found }) =>
      `Work Intelligence 讀不到這個安裝要求的 Node.js 範圍（package.json 的 engines.node），無法確認 Node.js ${found} 可用。請重新安裝或重新建置。`,
    "en-US": ({ found }) =>
      `Work Intelligence cannot read the Node.js range this installation requires (engines.node in package.json), so it cannot confirm that Node.js ${found} works. Reinstall or rebuild it.`,
  },
  hooksOff: {
    "zh-TW": ({ refusal }) => `${refusal}Work Intelligence 的保存提醒與記錄在這個 Node.js 上不會執行。`,
    "en-US": ({ refusal }) => `${refusal} Work Intelligence's save reminders and records do not run on this Node.js.`,
  },
};

/** What to upgrade to, from the range: each interval's lower bound, with its ceiling when it has one. */
function upgradeTargets(range, language) {
  const parts = range.split("||").map((interval) => {
    const bounds = interval.trim().split(/\s+/);
    const lower = bounds.find((bound) => bound.startsWith(">="))?.slice(2);
    const upper = bounds.find((bound) => bound.startsWith("<"))?.slice(1);
    return TEXT.interval[language]({ lower, upper });
  });
  return TEXT.intervals[language]({ parts });
}

/**
 * Undefined when `version` is supported, else why it is refused. A range that is missing, blank or unreadable is a
 * refusal too (fail closed): the check cannot say yes, and a throw would leave each caller to decide again.
 */
function refusalReason(range, version) {
  if (typeof range !== "string" || range.trim() === "") return "unreadableRange";
  try {
    return satisfiesNodeRange(range, version) ? undefined : "outsideRange";
  } catch {
    return "unreadableRange";
  }
}

/**
 * Undefined when `version` is supported; otherwise the refusal in `language`: the version found, the range and what to
 * upgrade to. Every caller decides with this one function.
 */
export function unsupportedNodeMessage(range, version, language) {
  const reason = refusalReason(range, version);
  if (reason === undefined) return undefined;
  const found = String(version ?? "").trim() || TEXT.noVersion[language]();
  if (reason === "unreadableRange") return TEXT.unreadableRange[language]({ found });
  return TEXT.outsideRange[language]({ range, found, targets: upgradeTargets(range, language) });
}

/** The gate for a program entry: a refusal goes to stderr and the process ends with UNSUPPORTED_NODE_EXIT_CODE, before any database or port opens. */
export function exitUnlessSupportedNode(
  range,
  { version = process.versions.node, write = (text) => writeSync(2, text), exit = (code) => process.exit(code) } = {},
) {
  // The language is read only when there is a refusal to say.
  if (refusalReason(range, version) === undefined) return;
  write(`${unsupportedNodeMessage(range, version, processLanguage())}\n`);
  exit(UNSUPPORTED_NODE_EXIT_CODE);
}

/** `engines.node` of the package.json at `packageUrl`, or undefined when it cannot be read. */
export function readEnginesNode(packageUrl) {
  try {
    const range = JSON.parse(readFileSync(packageUrl, "utf8")).engines?.node;
    return typeof range === "string" && range.trim() ? range.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** The gate for a shell at apps/<app>/dist/<entry>.js (or the same layout in a bundle): the range comes from the package.json three levels up. */
export function gateEntry(entryUrl, options) {
  exitUnlessSupportedNode(readEnginesNode(new URL(ENTRY_PACKAGE_JSON, entryUrl)), options);
}

/**
 * What a hook says when this Node.js is outside the range. A hook must not block the Agent, so it does not end with an
 * error code; it says why it does nothing, in the form each event gives the Agent: context for SessionStart and
 * UserPromptSubmit, summary instructions for PreCompact. Stop stays quiet (UserPromptSubmit already told the Agent each
 * turn; blocking Stop too would force one more turn every time). The events that fire on every tool call stay quiet.
 */
export function hookResponseForUnsupportedNode(range, raw, version, language) {
  const refusal = unsupportedNodeMessage(range, version, language);
  if (refusal === undefined) return { supported: true };
  const text = TEXT.hooksOff[language]({ refusal });
  let input = {};
  try {
    const value = JSON.parse(raw);
    if (typeof value === "object" && value !== null) input = value;
  } catch {
    // An unreadable payload names no event, so nothing is said.
  }
  switch (input.hook_event_name) {
    case "SessionStart":
    case "UserPromptSubmit":
      return {
        supported: false,
        response: JSON.stringify({
          systemMessage: text,
          hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: text },
        }),
      };
    case "PreCompact":
      return { supported: false, response: text };
    default:
      return { supported: false, response: null };
  }
}

/**
 * The gate for a hook shell. On a supported Node.js it returns at once and does not touch stdin (the real hook reads
 * it). Otherwise it reads the event, says the refusal in the form the event takes and ends with 0.
 */
export function gateHookEntry(entryUrl, { version = process.versions.node, readInput, write, exit } = {}) {
  const range = readEnginesNode(new URL(ENTRY_PACKAGE_JSON, entryUrl));
  if (refusalReason(range, version) === undefined) return;
  let raw = "";
  try {
    raw = (readInput ?? (() => readFileSync(0, "utf8")))();
  } catch {
    // No readable stdin: the event is unknown, so nothing is said.
  }
  const gate = hookResponseForUnsupportedNode(range, raw, version, processLanguage());
  if (!gate.supported && gate.response) (write ?? ((text) => writeSync(1, text)))(gate.response);
  (exit ?? ((code) => process.exit(code)))(0);
}

/** The gate for a script that sits at <root>/scripts or <root>/bin beside a package.json that holds engines.node. */
export function gateScriptEntry(scriptUrl, packageJsonRelativePath = "../package.json", options) {
  exitUnlessSupportedNode(readEnginesNode(new URL(packageJsonRelativePath, scriptUrl)), options);
}
