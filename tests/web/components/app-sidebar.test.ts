import { createSSRApp, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import AppSidebar from "../../../apps/web/src/components/layout/AppSidebar.vue";
import { navItems, navTarget } from "../../../apps/web/src/components/layout/navigation.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

async function render(path: string, trouble?: string): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "dashboard", component: { render: () => null } },
      ...navItems
        .filter((item) => item.name !== "dashboard" && item.name !== "outstanding")
        .map((item) => ({ path: `/${item.name}/:tab?`, name: item.name, component: { render: () => null } })),
    ],
  });
  await router.push(path);
  const app = createSSRApp({ render: () => h(AppSidebar, trouble ? { trouble } : {}) });
  app.use(router);
  return renderToString(app);
}

function link(html: string, name: string): string {
  const match = html.match(new RegExp(`<a [^>]*data-testid="nav-${name}"[^>]*>.*?</a>`));
  if (!match) throw new Error(`nav-${name} is not rendered`);
  return match[0];
}

function navItem(name: string): (typeof navItems)[number] {
  return navItems.find((item) => item.name === name)!;
}

/** The trigger of the menu named by its visible label. */
function menu(html: string, label: string): string {
  const match = [...html.matchAll(/<button [^>]*aria-haspopup="menu"[^>]*>.*?<\/button>/g)].find(([button]) =>
    button.includes(`>${label}</span>`),
  );
  if (!match) throw new Error(`The ${label} menu is not rendered`);
  return match[0];
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

describe("AppSidebar", () => {
  it("lists the primary entries in the approved order, each with its label", async () => {
    const html = await render("/");

    const names = [...html.matchAll(/data-testid="nav-([a-z-]+)"/g)].map((match) => match[1]);
    expect(names).toEqual(["dashboard", "sessions", "knowledge", "graph", "reports"]);
    expect(link(html, "dashboard")).toContain(t("nav.today"));
    expect(link(html, "sessions")).toContain(t("nav.history"));
  });

  it("calls Connections what its page and address bar title call it", async () => {
    const page = navItem("graph").label;

    expect(link(await render("/graph"), "graph")).toMatch(new RegExp(`app-sidebar__label"[^>]*>${page}<`));
  });

  it("names every entry in its tooltip and leads to its page", async () => {
    const html = await render("/");

    for (const name of ["dashboard", "sessions", "knowledge", "graph", "reports"])
      expect(link(html, name)).toContain(`title="${navItem(name).label}"`);
    expect(link(html, "knowledge")).toContain('href="/knowledge"');
  });

  it("marks History current on both of its tabs, and the other entries by their page", async () => {
    for (const path of ["/sessions", "/sessions/outstanding"]) {
      const html = await render(path);
      expect(link(html, "sessions")).toContain('aria-current="page"');
      expect(link(html, "dashboard")).not.toContain("aria-current");
    }

    expect(link(await render("/reports/week"), "reports")).toContain('aria-current="page"');
  });

  it("marks Manage current on each page it leads to, and More on everything the narrow bar leaves out", async () => {
    for (const path of ["/projects", "/usage", "/system-status"]) {
      const html = await render(path);
      expect(menu(html, t("nav.manage"))).toContain('aria-current="true"');
      expect(menu(html, t("nav.more"))).toContain('aria-current="true"');
    }

    const graph = await render("/graph");
    expect(menu(graph, t("nav.manage"))).not.toContain("aria-current");
    expect(menu(graph, t("nav.more"))).toContain('aria-current="true"');

    const today = await render("/");
    expect(menu(today, t("nav.more"))).not.toContain("aria-current");
  });

  it("marks Manage only when something is wrong", async () => {
    const quiet = await render("/");
    expect(menu(quiet, t("nav.manage"))).not.toContain("status");
    expect(menu(await render("/", "The service does not answer"), t("nav.manage"))).toContain(
      "The service does not answer",
    );
  });

  it("offers refresh, and leaves search to the page's own box", async () => {
    const html = await render("/");

    expect(html).not.toContain(`aria-label="${t("layout.searchSessionsKnowledgeOrJump")}"`);
    expect(html).toContain(`aria-label="${t("common.refresh")}"`);
  });

  it("opens the Open items tab from its shortcut target", () => {
    const item = navItem("outstanding");

    expect(item.shortcut).toBe("g o");
    expect(navTarget(item)).toEqual({ name: "sessions", params: { tab: "outstanding" } });
  });
});
