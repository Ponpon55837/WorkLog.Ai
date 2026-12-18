/**
 * The one Node.js version check. Node.js built-ins only: it runs before anything else loads. Every program entry is a
 * thin shell whose only static imports are `node:*` modules and this file; the shell calls a gate below and then
 * `await import()`s the real entry. That order matters because ESM links the whole static import graph before it runs
 * any module, so a gate placed first in a module that statically reaches `node:sqlite` never runs on a Node.js without
 * it. The range itself lives only in the root package.json `engines.node`, which the builds copy into the package.json
 * beside each bundle.
 */
import { readFileSync, writeSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";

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

/** What to upgrade to, from the range: each interval's lower bound, with its ceiling when it has one. */
function upgradeTargets(range) {
  return range
    .split("||")
    .map((interval) => {
      const bounds = interval.trim().split(/\s+/);
      const lower = bounds.find((bound) => bound.startsWith(">="))?.slice(2);
      const upper = bounds.find((bound) => bound.startsWith("<"))?.slice(1);
      return upper ? `${lower} 以上、${upper} 以前` : `${lower} 以上`;
    })
    .join("，或 ");
}

/** Undefined when `version` is supported; otherwise the refusal: the version found, the range and what to upgrade to. */
export function unsupportedNodeMessage(range, version) {
  if (satisfiesNodeRange(range, version)) return undefined;
  return `Work Intelligence 需要 Node.js ${range}，目前是 ${String(version).trim() || "讀不到版本"}。請升級到 Node.js ${upgradeTargets(range)}，再重新啟動。`;
}

/**
 * The gate for a program entry: a refusal goes to stderr and the process ends with UNSUPPORTED_NODE_EXIT_CODE, before
 * any database or port opens. A range that is missing or unreadable refuses too (fail closed): the check cannot say yes.
 */
export function exitUnlessSupportedNode(
  range,
  { version = process.versions.node, write = (text) => writeSync(2, text), exit = (code) => process.exit(code) } = {},
) {
  let message;
  try {
    if (typeof range !== "string" || range.trim() === "") {
      message = `Work Intelligence 讀不到這個安裝要求的 Node.js 範圍（package.json 的 engines.node），無法確認 Node.js ${version} 可用，已拒絕啟動。請重新安裝或重新建置。`;
    } else {
      message = unsupportedNodeMessage(range, version);
    }
  } catch (error) {
    message = `Work Intelligence 無法判讀要求的 Node.js 範圍：${error instanceof Error ? error.message : String(error)}已拒絕啟動。`;
  }
  if (message === undefined) return;
  write(`${message}\n`);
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
export function hookResponseForUnsupportedNode(range, raw, version = process.versions.node) {
  let message;
  try {
    message = typeof range === "string" && range.trim() ? unsupportedNodeMessage(range, version) : "unreadable";
  } catch {
    message = "unreadable";
  }
  if (message === undefined) return { supported: true };
  if (message === "unreadable") {
    message = `Work Intelligence 讀不到這個安裝要求的 Node.js 範圍，無法確認 Node.js ${version} 可用。`;
  }
  const text = `${message}Work Intelligence 的保存提醒與記錄在這個 Node.js 上不會執行。`;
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
  try {
    if (typeof range === "string" && satisfiesNodeRange(range, version)) return;
  } catch {
    // A range that cannot be read is refused below, like a missing one.
  }
  let raw = "";
  try {
    raw = (readInput ?? (() => readFileSync(0, "utf8")))();
  } catch {
    // No readable stdin: the event is unknown, so nothing is said.
  }
  const gate = hookResponseForUnsupportedNode(range, raw, version);
  if (!gate.supported && gate.response) (write ?? ((text) => writeSync(1, text)))(gate.response);
  (exit ?? ((code) => process.exit(code)))(0);
}

/** The gate for a script that sits at <root>/scripts or <root>/bin beside a package.json that holds engines.node. */
export function gateScriptEntry(scriptUrl, packageJsonRelativePath = "../package.json", options) {
  exitUnlessSupportedNode(readEnginesNode(new URL(packageJsonRelativePath, scriptUrl)), options);
}
