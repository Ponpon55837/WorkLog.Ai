import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseTomlDocument } from "./toml.js";

const JSON_OBJECT_SCHEMA = z.record(z.string(), z.unknown());

function record(value: unknown): Record<string, unknown> | undefined {
  const result = JSON_OBJECT_SCHEMA.safeParse(value);
  return result.success ? result.data : undefined;
}

const PLUGIN_PREFIX = "work-intelligence@";
/** A key every shell reads as one plain word; any other is never put into a command. */
const PASTEABLE_KEY = /^[A-Za-z0-9][\w.-]*@[\w.-]+$/;

function claudePluginKeys(settings: Record<string, unknown> | undefined): string[] {
  return Object.entries(record(settings?.enabledPlugins) ?? {})
    .filter(([key, value]) => key.startsWith(PLUGIN_PREFIX) && value === true)
    .map(([key]) => key);
}

/** As Codex reads it: a plugin table is on unless it says `enabled = false`. */
function codexPluginKeys(config: Record<string, unknown> | undefined): string[] {
  return Object.entries(record(config?.plugins) ?? {})
    .filter(([key, value]) => {
      const table = record(value);
      return key.startsWith(PLUGIN_PREFIX) && table !== undefined && table.enabled !== false;
    })
    .map(([key]) => key);
}

export function claudePluginEnabled(settings: Record<string, unknown> | undefined): boolean {
  return claudePluginKeys(settings).length > 0;
}

export function codexPluginEnabled(config: Record<string, unknown> | undefined): boolean {
  return codexPluginKeys(config).length > 0;
}

/** A command inside a sentence; several of them on lines of their own. */
function commandList(commands: readonly string[]): string {
  return commands.length === 1 ? commands[0]! : `\n${commands.join("\n")}\n`;
}

/** The sentence around its commands; a line that follows a list of them does not open with its punctuation. */
export function sentenceWithCommands(commands: readonly string[], sentence: (listed: string) => string): string {
  return sentence(commandList(commands)).replace(/\n[，。,. ] */g, "\n");
}

export interface PluginCommands {
  /** One per enabled key that can be typed as it is. */
  remove: string[];
  /** For a plugin the terminal cannot find to remove: Claude Code still loads it until it is disabled. */
  disable: string[];
  /** The file to turn the plugin off in, when an enabled key cannot be typed. */
  turnOffIn?: string;
}

/** The keys come from the Agent's own file, so a renamed marketplace is named right. */
function pluginCommands(
  path: string,
  parse: (text: string) => string[],
  remove: string,
  disable?: string,
): PluginCommands {
  let keys: string[] = [];
  try {
    keys = parse(readFileSync(path, "utf8"));
  } catch {
    // A missing or broken file names no plugin.
  }
  const typed = keys.filter((key) => PASTEABLE_KEY.test(key));
  return {
    remove: typed.map((key) => `${remove} ${key}`),
    disable: disable ? typed.map((key) => `${disable} ${key}`) : [],
    ...(typed.length < keys.length ? { turnOffIn: path } : {}),
  };
}

export function claudePluginCommands(claudeConfigDirectory: string): PluginCommands {
  return pluginCommands(
    join(claudeConfigDirectory, "settings.json"),
    (text) => claudePluginKeys(record(JSON.parse(text))),
    "claude plugin uninstall",
    "claude plugin disable",
  );
}

export function codexPluginCommands(codexHomeDirectory: string): PluginCommands {
  return pluginCommands(
    join(codexHomeDirectory, "config.toml"),
    (text) => codexPluginKeys(parseTomlDocument(text)),
    "codex plugin remove",
  );
}
