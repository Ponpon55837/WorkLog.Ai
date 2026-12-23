// What every reproduction shares: gates instead of delays, so a test states the order it needs and never a duration.
/* global document, Event, setTimeout, clearTimeout */
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

/** The verdict a test must get. `message` is the text the original failure had in CI. */
export const RED = (message) => ({ annotation: { type: "expect-red", description: message } });
export const GREEN = { annotation: { type: "expect-green" } };

/** The repair the served app was built with, or `head`; the function below gives the verdict of a red test once one is applied. */
export const variant = process.env.EXIT_FLAKY_VARIANT ?? "head";
export const redUntilRepaired = (message) => (variant === "head" ? RED(message) : GREEN);

/** A promise with its resolver, and a limit that names the step it was waiting for. */
export function gate(step, limitMs = 8_000) {
  const { promise, resolve } = Promise.withResolvers();
  return {
    open: resolve,
    async wait() {
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`STEP TIMEOUT: ${step}`)), limitMs);
      });
      try {
        return await Promise.race([promise, late]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * Leaves the change stream unanswered, so the only refresh is the one the test asks for: another worker's write must not
 * fall into the order under test. Ending the stream instead would count as going offline, and coming back refreshes.
 */
export const holdChangeStream = (page) => page.route("**/api/events", () => undefined);

/** The app reads every active query again on this event, exactly as it does when the server announces a change. */
export const refreshAll = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

let created = 0;

/** A tracked fictional project with one finished Session. */
export async function seed(request, { decisions = 0, nextSteps = 0, completedAt } = {}) {
  created += 1;
  const name = `Fictional ${process.pid}-${Date.now().toString(36)}-${created}`;
  const projectRoot = join(tmpdir(), "exit-e2e-flaky-fictional", name);
  const project = await (await request.post("/api/projects", { data: { name, rootPath: projectRoot } })).json();
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot,
      idempotencyKey: name,
      title: name,
      summary: "Fictional session.",
      changedFiles: [],
      completedAt,
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: Array.from({ length: decisions }, (_, at) => ({
          text: `Decision ${at}`,
          origin: "agent_autonomous",
        })),
        verification: [],
        nextSteps: Array.from({ length: nextSteps }, (_, at) => `Fictional step ${at} of ${name}`),
      },
    },
  });
  if (!saved.ok()) throw new Error(`finalize answered ${saved.status()}: ${await saved.text()}`);
  return { id: project.id, name, projectRoot };
}
