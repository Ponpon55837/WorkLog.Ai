import { expect, test, type Page, type Route } from "@playwright/test";
import type { SystemStatus } from "../../packages/core/src/index.js";
import { tt } from "./helpers/i18n.js";
import { TEN_THOUSANDS, USAGE_PROJECTS, usageScanFixture } from "./helpers/usage-fixture.js";

/** The right column of the management pages. Everything read here is synthetic, so the shared database is untouched. */
const createdAt = "2031-01-01T00:00:00.000Z";

const backup = (index: number) => ({
  fileName: `synthetic-${String(index).padStart(3, "0")}.sqlite`,
  createdAt,
  bytes: 4096,
  kind: index % 2 === 0 ? "automatic" : "manual",
});

function healthyStatus(): SystemStatus {
  const agent = { mcpRegistered: "registered", hook: "installed", hookSource: "app" } as const;
  return {
    version: "9.9.9",
    schemaVersion: 1,
    database: { path: "/synthetic/database.sqlite", bytes: 4096, state: "ok", schemaVersion: 1 },
    backups: { available: true, latestAutomatic: backup(0), count: 1, totalBytes: 4096 },
    maintenance: null,
    userService: {
      supported: true,
      manager: "systemd --user",
      state: "running",
      enabled: true,
      running: true,
      configPath: null,
      databasePath: "/synthetic/database.sqlite",
      backupDirectory: "/synthetic/backups",
      logPath: "/synthetic/service.log",
    },
    desktop: { managed: true, loginItem: { supported: true, desired: true, system: "enabled" } },
    mcp: {
      restartRequired: false,
      monitoringAvailable: true,
      activeProcesses: 1,
      outdatedProcesses: 0,
      updateAvailableProcesses: 0,
    },
    agents: {
      codex: { ...agent, canonicalSkill: "current", legacySkill: "current" },
      claudeCode: { ...agent, skill: "current" },
    },
    sseConnections: 1,
    sqlite: { version: "3.51.3", walResetFixed: true },
  } as SystemStatus;
}

/** Server events would reread the status in the middle of an assertion. */
async function serveStatus(
  page: Page,
  current: () => SystemStatus | undefined,
  addedAt = "2020-01-01T00:00:00.000Z",
): Promise<void> {
  await page.route("**/api/events", (route: Route) => route.abort());
  // The test database was made today; how old the projects are decides whether a backup is already due.
  await page.route("**/api/projects", (route: Route) =>
    route.fulfill({
      json: [
        {
          id: "layout-project",
          name: "Synthetic project",
          rootPath: "/synthetic/project",
          status: "tracked",
          createdAt: addedAt,
          updatedAt: addedAt,
          folderStatus: "found",
          gitSource: { state: "own", followWorktrees: false },
        },
      ],
    }),
  );
  await page.route("**/api/system/status", (route: Route) => {
    const status = current();
    return status ? route.fulfill({ json: status }) : route.fulfill({ status: 500, json: { error: "synthetic" } });
  });
}

const heading = (page: Page) => page.getByTestId("page-view").getByRole("heading", { level: 1 });
const reader = (page: Page) => page.locator(".workbench__reader");
const fold = (page: Page, key: string) => page.getByTestId(`status-fold-${key}`);
const recheck = (page: Page) => page.getByRole("button", { name: tt("manage.checkAgain"), exact: true });

const breakages: [string, (status: SystemStatus) => void][] = [
  ["the database is damaged", (s) => (s.database.state = "unhealthy")],
  ["the database is missing", (s) => (s.database.state = "missing")],
  ["the database cannot be read", (s) => (s.database.state = "unreadable")],
  ["the database size cannot be read", (s) => (s.database.bytes = null)],
  ["the database format cannot be read", (s) => (s.database.schemaVersion = null)],
  ["more space can be reclaimed", (s) => (s.database.reclaimSuggested = true)],
  ["SQLite needs an update", (s) => (s.sqlite.walResetFixed = false)],
  ["the storage is a synced folder", (s) => (s.desktop!.storageRisk = { risk: "cloud-sync", migrationBlocked: false })],
  ["the storage cannot be checked", (s) => (s.desktop!.storageRisk = { risk: "unknown", migrationBlocked: false })],
  ["the Agent must reconnect", (s) => (s.mcp.restartRequired = true)],
  ["the connections cannot be confirmed", (s) => (s.mcp.monitoringAvailable = false)],
  [
    "an Agent was seen without a connection record",
    (s) => Object.assign(s.mcp, { activeProcesses: 0, agentObservedWithoutLease: true }),
  ],
  ["the backups cannot be read", (s) => (s.backups.available = false)],
  ["there is no automatic backup", (s) => (s.backups.latestAutomatic = null)],
  [
    "maintenance failed",
    (s) =>
      (s.maintenance = {
        status: "failed",
        startedAt: createdAt,
        completedAt: createdAt,
        backupFileName: "synthetic-000.sqlite",
        indexedSessions: 0,
        indexedKnowledge: 0,
        indexedChunks: 0,
        indexedPaths: 0,
        failureCode: null,
      }),
  ],
  ["the login item differs", (s) => (s.desktop!.loginItem!.system = "disabled")],
  ["the login item cannot be read", (s) => (s.desktop!.loginItem!.system = "unknown")],
  ["the old service is still there", (s) => (s.desktop!.legacyService = { running: "running" })],
  ["the service needs checking", (s) => (delete s.desktop, (s.userService.state = "stopped"))],
  ["an Agent skill is out of date", (s) => (s.agents.claudeCode.skill = "stale")],
  ["an Agent is not registered", (s) => (s.agents.codex.mcpRegistered = "missing")],
];

test("System status says all is normal only when every item is", async ({ page }) => {
  await serveStatus(page, () => healthyStatus());
  await page.goto("/system-status");
  await expect(heading(page)).toHaveText(tt("manage.statusAllNormal"));
  await expect(page.getByTestId("status-problems")).toHaveCount(0);
  for (const key of ["autostart", "files", "maintenance", "connections"]) {
    await expect(fold(page, key)).not.toHaveAttribute("open");
  }
});

for (const [name, breakIt] of breakages) {
  test(`System status does not say all is normal when ${name}`, async ({ page }) => {
    const status = healthyStatus();
    breakIt(status);
    await serveStatus(page, () => status);
    await page.goto("/system-status");
    await expect(heading(page)).toHaveText(tt("manage.statusProblems", { count: 1 }));
    await expect(page.getByTestId("status-problems").getByRole("listitem")).toHaveCount(1);
  });
}

test("a database made today says when the first backup comes instead of asking for one", async ({ page }) => {
  const status = healthyStatus();
  status.backups.latestAutomatic = null;
  await serveStatus(page, () => status, new Date().toISOString());
  await page.goto("/system-status");
  await expect(heading(page)).toHaveText(tt("manage.statusAllNormal"));
  await expect(page.getByText(tt("manage.firstBackupTomorrow"))).toBeVisible();
  await expect(page.getByTestId("status-problems")).toHaveCount(0);
});

test("a newer connection is named beside the version without counting as a problem", async ({ page }) => {
  const status = healthyStatus();
  status.mcp.updateAvailable = true;
  await serveStatus(page, () => status);
  await page.goto("/system-status");
  await expect(heading(page)).toHaveText(tt("manage.statusAllNormal"));
  await expect(page.getByTestId("version-update")).toHaveText(tt("manage.updateAvailableNote"));
});

test("a status that cannot be read, or can no longer be read, is not normal", async ({ page }) => {
  let status: SystemStatus | undefined;
  await serveStatus(page, () => status);
  await page.goto("/system-status");
  await expect(heading(page)).toHaveText(tt("manage.statusUnreadable"));

  status = healthyStatus();
  await recheck(page).click();
  await expect(heading(page)).toHaveText(tt("manage.statusAllNormal"));

  status = undefined;
  await recheck(page).click();
  await expect(heading(page)).toHaveText(tt("manage.statusProblems", { count: 1 }));
  await expect(page.getByText(tt("systemStatus.couldNotLoadSystemStatus"))).toBeVisible();
});

test("usage says the number may be low whenever something could not be read", async ({ page }) => {
  let unread: Partial<ReturnType<typeof usageScanFixture>> = {};
  await page.route("**/api/usage/projects", (route: Route) => route.fulfill({ json: USAGE_PROJECTS }));
  await page.route("**/api/usage/scan", (route: Route) =>
    route.fulfill({
      json: { ...usageScanFixture(), problems: [], unreadableFiles: 0, unattributedFiles: 0, ...unread },
    }),
  );
  const note = page.getByText(tt("manage.usageMayBeLow"));
  await page.goto("/usage");
  await expect(heading(page)).toContainText(`210 ${TEN_THOUSANDS}`);
  await expect(note).toHaveCount(0);

  for (const missing of [
    { unreadableFiles: 1 },
    { unattributedFiles: 1 },
    { problems: [{ projectId: "usage-p1", code: "unreadable_source" }] },
  ]) {
    unread = missing as typeof unread;
    await page.reload();
    await expect(heading(page)).toContainText(`210 ${TEN_THOUSANDS}`);
    await expect(note, JSON.stringify(missing)).toBeVisible();
  }
});

test("sections open from the keyboard and stay open, in place, after another reading @cross-browser", async ({
  page,
}) => {
  const status = healthyStatus();
  await serveStatus(page, () => status);
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto("/system-status");
  for (const key of ["autostart", "files", "maintenance", "connections"]) {
    await fold(page, key).locator("summary").first().press("Enter");
    await expect(fold(page, key)).toHaveAttribute("open");
  }
  const column = () => reader(page).evaluate((element) => element.scrollTop);
  await reader(page).evaluate((element) => (element.scrollTop = element.scrollHeight));
  const place = await column();
  expect(place).toBeGreaterThan(0);

  status.version = "9.9.10";
  // The button is scrolled out of sight; pressing it must not be what moves the column.
  await recheck(page).evaluate((element: HTMLButtonElement) => element.click());
  await expect(page.getByTestId("status-now")).toContainText("9.9.10");
  for (const key of ["autostart", "files", "maintenance", "connections"]) {
    await expect(fold(page, key)).toHaveAttribute("open");
  }
  expect(await column()).toBe(place);
});

test("200 backups and 200 projects leave the toolbar where it is @cross-browser", async ({ page }) => {
  await page.route("**/api/events", (route: Route) => route.abort());
  await page.route("**/api/backups", (route: Route) =>
    route.fulfill({
      json: {
        outcome: "database_backups",
        keep: 200,
        automaticKeep: 200,
        backups: Array.from({ length: 200 }, (_, index) => backup(index)),
      },
    }),
  );
  await page.route("**/api/projects", (route: Route) =>
    route.fulfill({
      json: Array.from({ length: 200 }, (_, index) => ({
        id: `layout-${index}`,
        name: `Synthetic project ${index}`,
        rootPath: `/synthetic/layout/${index}`,
        status: "paused",
        createdAt,
        updatedAt: createdAt,
        folderStatus: "found",
        gitSource: { state: "own", followWorktrees: false },
      })),
    }),
  );
  const toolbar = page.getByTestId("page-view").locator(".page-toolbar").first();
  for (const width of [1800, 1440, 1024]) {
    await page.setViewportSize({ width, height: 600 });
    await page.goto("/projects/backup");
    await expect(page.getByRole("button", { name: /synthetic-000/ })).toBeVisible();
    // The backups are counted beside their heading.
    await expect(page.getByRole("heading", { level: 2, name: /200/ })).toHaveCount(1);
    const before = await toolbar.boundingBox();
    await reader(page).evaluate((element) => (element.scrollTop = element.scrollHeight));
    expect(await reader(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await toolbar.boundingBox()).toEqual(before);
    await expect(toolbar).toBeInViewport();
  }
});

test("no management section is wider than the window @cross-browser", async ({ page }) => {
  const paths = [
    "/projects/backup",
    "/system-status",
    "/usage",
    "/system-status?section=preferences",
    "/projects/backfill",
    "/projects/import",
    "/projects/deletion-audit",
  ];
  for (const width of [390, 1024, 1440, 1800]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of paths) {
      await page.goto(path);
      await expect(page.locator(".manage-page h1")).toBeVisible();
      const overflow = await page.evaluate(() => ({
        document: document.documentElement.scrollWidth - window.innerWidth,
        // The reader clips what is wider than it, so what is inside it has to be measured too.
        reader: (() => {
          const element = document.querySelector(".workbench__reader")!;
          return element.scrollWidth - element.clientWidth;
        })(),
      }));
      expect(overflow.document, `${path} at ${width}`).toBeLessThanOrEqual(1);
      expect(overflow.reader, `${path} at ${width}`).toBeLessThanOrEqual(1);
    }
  }
});

test("Tab reaches a skip link, and the arrow keys walk the projects", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.route("**/api/events", (route: Route) => route.abort());
  await page.route("**/api/projects", (route: Route) =>
    route.fulfill({
      json: [0, 1, 2].map((index) => ({
        id: `keys-${index}`,
        name: `Keyboard project ${index}`,
        rootPath: `/synthetic/keys/${index}`,
        status: "paused",
        createdAt,
        updatedAt: createdAt,
        folderStatus: "found",
        gitSource: { state: "own", followWorktrees: false },
      })),
    }),
  );
  await page.goto("/projects/backup");
  const row = (index: number) =>
    page
      .getByRole("list", { name: tt("projects.projectList") })
      .getByRole("button", { name: `Keyboard project ${index}`, exact: true });
  await expect(row(2)).toBeVisible();

  await row(0).focus();
  await row(0).press("ArrowDown");
  await expect(row(1)).toBeFocused();
  await row(1).press("ArrowUp");
  await expect(row(0)).toBeFocused();
  for (const index of [1, 2]) await expect(row(index)).toHaveAttribute("tabindex", "-1");

  const skip = page.getByRole("button", { name: tt("layout.skipToContent") });
  await expect(skip).not.toBeInViewport();
  await skip.focus();
  await expect(skip).toBeInViewport();
  await skip.press("Enter");
  await expect(page.locator(".workbench__main")).toBeFocused();
});

/** The item sits wholly on screen, inside whatever scrolls it. */
const onScreen = (page: Page, key: string) =>
  expect(page.locator(`[data-manage-item="${key}"]`)).toBeInViewport({ ratio: 1 });

test("the list scrolls to the chosen item however it was chosen", async ({ page }) => {
  await serveStatus(page, () => healthyStatus());
  await page.setViewportSize({ width: 1280, height: 420 });
  for (const [path, key] of [
    ["/system-status?section=agents", "agents"],
    ["/system-status?section=reads", "reads"],
    ["/system-status?section=preferences", "preferences"],
  ] as const) {
    await page.goto(path);
    await onScreen(page, key);
  }

  // Keys walk up the list from its end, then back down.
  await page.keyboard.press("k");
  await onScreen(page, "reads");
  await page.keyboard.press("j");
  await onScreen(page, "preferences");
});
