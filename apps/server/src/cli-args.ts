import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import type { TextTable } from "./text-table.js";

export interface CliOptionSpec {
  flags?: readonly string[];
  valued?: readonly string[];
  /** Valued options whose value may be the empty text (`--read=` names a stored empty text). */
  emptyAllowed?: readonly string[];
}

/** @internal test-only */
export const TEXT = {
  dashHelp: {
    "zh-TW": () => "路徑若以 - 開頭，請寫成 ./-name；選項的值若以 - 開頭，請寫成 --選項=-值。",
    "en-US": () =>
      "Write a path that starts with - as ./-name; write an option value that starts with - as --option=-value.",
  },
  emptyArgument: {
    "zh-TW": () => "參數不可以是空字串。",
    "en-US": () => "An argument cannot be an empty string.",
  },
  optionLikeValue: {
    "zh-TW": (name: string, value: string) =>
      `${name} 的值不可以像選項：${value}（若值以 - 開頭，請寫成 ${name}=${value}）`,
    "en-US": (name: string, value: string) =>
      `The value of ${name} cannot look like an option: ${value} (if the value starts with -, write ${name}=${value})`,
  },
  missingValue: {
    "zh-TW": (name: string) => `${name} 需要一個值。`,
    "en-US": (name: string) => `${name} needs a value.`,
  },
  unknownOption: {
    "zh-TW": (option: string) => `看不懂的選項：${option}（若這是以 - 開頭的路徑或名稱，請寫成 ./${option}）`,
    "en-US": (option: string) =>
      `Unknown option: ${option} (if this is a path or name that starts with -, write ./${option})`,
  },
} satisfies TextTable;

export function cliDashHelp(language: DisplayLanguage): string {
  return TEXT.dashHelp[language]();
}

const HELP_FLAGS: ReadonlySet<string> = new Set(["--help", "-h"]);

function looksLikeOption(arg: string): boolean {
  return arg.startsWith("-");
}

export function isHelpFlag(arg: string | undefined): boolean {
  return arg !== undefined && HELP_FLAGS.has(arg);
}

/** A help flag anywhere among a command's arguments asks for its help text instead of running it. */
export function asksForHelp(args: readonly string[]): boolean {
  return args.some(isHelpFlag);
}

export interface ParsedCliArgs {
  kind: "ok";
  flags: ReadonlySet<string>;
  values: ReadonlyMap<string, readonly string[]>;
  /** The valued options in the order given, for options that pair with each other (`--read` then its `--as`). */
  valuedInOrder: ReadonlyArray<{ name: string; value: string }>;
  positionals: readonly string[];
}

export type CliArgsCheck = ParsedCliArgs | { kind: "help" } | { kind: "error"; message: string };

export function parseCliArgs(
  args: readonly string[],
  spec: CliOptionSpec,
  language: DisplayLanguage,
): ParsedCliArgs | { kind: "error"; message: string } {
  const knownFlags = new Set(spec.flags ?? []);
  const valued = new Set(spec.valued ?? []);
  const emptyAllowed = new Set(spec.emptyAllowed ?? []);
  const flags = new Set<string>();
  const values = new Map<string, string[]>();
  const valuedInOrder: Array<{ name: string; value: string }> = [];
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (!looksLikeOption(arg)) {
      if (!arg) return { kind: "error", message: TEXT.emptyArgument[language]() };
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const name = equals > 0 ? arg.slice(0, equals) : arg;
    if (valued.has(name)) {
      let value: string | undefined;
      if (equals > 0) {
        value = arg.slice(equals + 1);
      } else {
        value = args[index + 1];
        index += 1;
        if (value !== undefined && looksLikeOption(value)) {
          return { kind: "error", message: TEXT.optionLikeValue[language](name, value) };
        }
      }
      if (value === undefined || (!value && !emptyAllowed.has(name)))
        return { kind: "error", message: TEXT.missingValue[language](name) };
      const existing = values.get(name);
      if (existing) existing.push(value);
      else values.set(name, [value]);
      valuedInOrder.push({ name, value });
    } else if (knownFlags.has(arg)) {
      flags.add(arg);
    } else {
      return { kind: "error", message: TEXT.unknownOption[language](arg) };
    }
  }
  return { kind: "ok", flags, values, valuedInOrder, positionals };
}

export function checkCliArgs(args: readonly string[], spec: CliOptionSpec, language: DisplayLanguage): CliArgsCheck {
  if (asksForHelp(args)) return { kind: "help" };
  return parseCliArgs(args, spec, language);
}
