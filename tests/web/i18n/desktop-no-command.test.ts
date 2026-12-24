import { describe, expect, it } from "vitest";

const SOURCES = import.meta.glob(
  [
    "../../../apps/web/src/views/SystemStatusView.vue",
    "../../../apps/web/src/views/DashboardView.vue",
    "../../../apps/web/src/components/domain/FirstRunChecklist.vue",
    "../../../apps/web/src/components/domain/BackupSection.vue",
    "../../../apps/web/src/i18n/locales/*.json",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;
const read = (relative: string): string => {
  const text = SOURCES[relative];
  if (text === undefined) throw new Error(`source not loaded: ${relative}`);
  return text;
};
const statusView = read("../../../apps/web/src/views/SystemStatusView.vue");
const checklist = read("../../../apps/web/src/components/domain/FirstRunChecklist.vue");
const backups = read("../../../apps/web/src/components/domain/BackupSection.vue");
const dashboard = read("../../../apps/web/src/views/DashboardView.vue");

describe("desktop-managed pages show no command", () => {
  it("the status page's Agent hint has a command-free desktop branch before the command branch", () => {
    const desktopBranch = statusView.indexOf('v-if="agentIssueCount > 0 && status.desktop?.managed"');
    const commandBranch = statusView.indexOf('v-else-if="agentIssueCount > 0"');
    expect(desktopBranch).toBeGreaterThan(-1);
    expect(commandBranch).toBeGreaterThan(desktopBranch);
    const desktopMarkup = statusView.slice(desktopBranch, commandBranch);
    expect(desktopMarkup).toContain("agentsInOtherProjectsNeedDesktop");
    expect(desktopMarkup).not.toMatch(/SETUP_COMMAND|UiCopyButton|copyCommand/);
    expect(statusView.indexOf("<code>{{ SETUP_COMMAND }}</code>")).toBeGreaterThan(commandBranch);
    expect(statusView.indexOf(':text="SETUP_COMMAND"')).toBeGreaterThan(commandBranch);
  });

  it("the first-run checklist hides its copy button when desktop-managed, and the Dashboard tells it so", () => {
    expect(checklist).toMatch(/<UiCopyButton\s+v-if="!desktopManaged"/);
    expect(checklist.match(/<UiCopyButton/g)).toHaveLength(1);
    expect(dashboard).toContain(':desktop-managed="systemStatus?.desktop?.managed === true"');
  });

  it("the page subtitle, the maintenance hint and the restore steps each have a command-free desktop branch", () => {
    expect(statusView).toMatch(
      /status\?\.desktop\?\.managed\s*\?\s*'systemStatus\.localServiceStatusDesktop'\s*:\s*'systemStatus\.localServiceDatabaseBackupMaintenance'/,
    );
    expect(statusView).toMatch(
      /status\.desktop\?\.managed\s*\?\s*'systemStatus\.recentResultsAppearAfterMaintenance'\s*:\s*'systemStatus\.recentResultsAppearAfterRunning'/,
    );
    const desktopBranch = backups.indexOf('v-if="desktopManaged"');
    const commandBranch = backups.indexOf("<UiDisclosure v-else");
    expect(desktopBranch).toBeGreaterThan(-1);
    expect(commandBranch).toBeGreaterThan(desktopBranch);
    expect(backups.slice(desktopBranch, commandBranch)).not.toMatch(/restoreCommand|pnpm|UiCopyButton/);
    expect(backups.indexOf("<code>{{ restoreCommand }}</code>")).toBeGreaterThan(commandBranch);
  });

  it("the desktop sentence exists in both languages and holds no command wording", () => {
    for (const file of ["zh-TW", "en-US"]) {
      const messages = JSON.parse(read(`../../../apps/web/src/i18n/locales/${file}.json`)) as {
        systemStatus: Record<string, string>;
      };
      const text = messages.systemStatus.agentsInOtherProjectsNeedDesktop;
      expect(text, file).toBeTruthy();
      expect(text, file).not.toMatch(/\b(?:pnpm|npm|npx|yarn)\b|終端|指令|命令|terminal|command/i);
    }
  });
});

const ALL_SOURCES = import.meta.glob(["../../../apps/web/src/**/*.{vue,ts}", "!../../../apps/web/src/**/*.d.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const ALL_LOCALES = import.meta.glob("../../../apps/web/src/i18n/locales/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const COMMAND_SPOTS = new Set([
  "components/ui/UiCommandBlock.vue",
  "components/ui/UiCopyButton.vue",
  "components/domain/BackupSection.vue",
  "components/domain/FirstRunChecklist.vue",
  "components/domain/AgentHandoffNotice.vue",
  "views/SystemStatusView.vue",
  "views/UiShowcaseView.vue",
]);
const COMMAND_KEYS = new Set([
  "projects.pnpmDbRestoreExportFile",
  "systemStatus.localServiceDatabaseBackupMaintenance",
  "systemStatus.recentResultsAppearAfterRunning",
]);

function flatten(value: unknown, prefix = ""): [string, string][] {
  if (typeof value === "string") return [[prefix, value]];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => flatten(child, prefix ? `${prefix}.${key}` : key));
}

describe("no new command spot appears anywhere in the web app", () => {
  it("only the registered files render a command block or copy button", () => {
    // A listed spot that is no file would keep a later file of that name exempt.
    const files = new Set(Object.keys(ALL_SOURCES).map((file) => file.split("apps/web/src/")[1]));
    expect([...COMMAND_SPOTS].filter((spot) => !files.has(spot))).toEqual([]);
    const found = Object.entries(ALL_SOURCES)
      .filter(([, text]) => /\bUiCommandBlock\b|\bUiCopyButton\b|\bpnpm [a-z:]+|\bnpx \w+/.test(text))
      .map(([file]) => file.split("apps/web/src/")[1] as string)
      .filter((file) => !file.endsWith(".test.ts"))
      .sort();
    expect(found.filter((file) => !COMMAND_SPOTS.has(file))).toEqual([]);
    expect(Object.keys(ALL_SOURCES).length).toBeGreaterThan(50);
  });

  it("only the registered locale keys hold a shell command, in both languages", () => {
    for (const [file, raw] of Object.entries(ALL_LOCALES)) {
      const commands = flatten(JSON.parse(raw))
        .filter(([, text]) => /\b(?:pnpm|npx)\s+[\w:-]+|\bnpm run\b/.test(text))
        .map(([key]) => key);
      expect(
        commands.filter((key) => !COMMAND_KEYS.has(key)),
        file,
      ).toEqual([]);
    }
  });
});
