import { createMemoryHistory, createRouter, type Router } from "vue-router";

const page = { render: () => null };

/** The app's route names over an in-memory history, so navigating needs no browser and loads no view. */
export function createTestRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: ["dashboard", "sessions", "reports", "projects"].map((name) => ({
      name,
      path: name === "sessions" || name === "reports" ? `/${name}/:tab?` : `/${name}`,
      component: page,
    })),
  });
}
