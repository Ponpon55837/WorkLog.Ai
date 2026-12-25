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

function claudePluginKeys(settings: Record<string, unknown> | undefined): string[] {
  return Object.entries(record(settings?.enabledPlugins) ?? {})
    .filter(([key, value]) => key.startsWith(PLUGIN_PREFIX) && value === true)
    .map(([key]) => key);
}

function codexPluginKeys(config: Record<string, unknown> | undefined): string[] {
  return Object.entries(record(config?.plugins) ?? {})
    .filter(([key, value]) => key.startsWith(PLUGIN_PREFIX) && record(value)?.enabled === true)
    .map(([key]) => key);
}

export function claudePluginEnabled(settings: Record<string, unknown> | undefined): boolean {
  return claudePluginKeys(settings).length > 0;
}

export function codexPluginEnabled(config: Record<string, unknown> | undefined): boolean {
  return codexPluginKeys(config).length > 0;
}

/** A command inside a sentence; several of them on lines of their own. */
export function commandList(commands: readonly string[]): string {
  return commands.length === 1 ? commands[0]! : `\n${commands.join("\n")}\n`;
}

/** One command per enabled key; the keys come from the Agent's own file, so a renamed marketplace is named right. */
export function claudePluginRemoveCommands(claudeConfigDirectory: string): string[] {
  try {
    const text = readFileSync(join(claudeConfigDirectory, "settings.json"), "utf8");
    return claudePluginKeys(record(JSON.parse(text))).map((key) => `claude plugin uninstall ${key}`);
  } catch {
    return [];
  }
}

export function codexPluginRemoveCommands(codexHomeDirectory: string): string[] {
  try {
    const text = readFileSync(join(codexHomeDirectory, "config.toml"), "utf8");
    return codexPluginKeys(parseTomlDocument(text)).map((key) => `codex plugin remove ${key}`);
  } catch {
    return [];
  }
}
