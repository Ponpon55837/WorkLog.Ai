import { afterEach, beforeEach, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { openWorld } from "./write-receipt-bounds/harness.js";

type World = Awaited<ReturnType<typeof openWorld>>;
type Page = { updateRequestsWaiting?: number; updateRequests?: unknown[] };

const SLUG = "pitfalls";
const SHOWN = 10;

let world: World;
let sessionId: string;

/** The same page read by an Agent, whole or by one heading. */
function read(change: object = {}): { page: Page; reviewToken: string } {
  const result = world.store.getKnowledgePageContext({ projectRoot: world.root, slug: SLUG, ...change });
  if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
  return result as { page: Page; reviewToken: string };
}

async function write(operation: string, args: object): Promise<Page> {
  const { json } = await world.call(operation, { projectRoot: world.root, slug: SLUG, ...args });
  return json.page as Page;
}

function save(reviewToken: string, text: string): Promise<Page> {
  const sections = [{ heading: "Notes", content: text, sourceSessionIds: [sessionId] }];
  return write("work_save_knowledge_page", { idempotencyKey: text, reviewToken, sections });
}

beforeEach(async () => {
  world = await openWorld("Synthetic");
  sessionId = world.seedSession("one").id;
  buildProjections(world.store);
});

afterEach(() => world.close());

it("counts down to nothing as each round answers what it read", async () => {
  for (let asked = 1; asked <= 23; asked += 1)
    expect(await write("work_request_knowledge_page_update", {})).toMatchObject({ updateRequestsWaiting: asked });

  for (const waiting of [23, 13, 3]) {
    const { page, reviewToken } = read();
    expect(page).toMatchObject({ updateRequestsWaiting: waiting });
    expect(page.updateRequests).toHaveLength(Math.min(waiting, SHOWN));
    const left = waiting - SHOWN;
    const saved = await save(reviewToken, `round ${waiting}`);
    if (left > 0) expect(saved).toMatchObject({ updateRequestsWaiting: left });
    else expect(saved).not.toHaveProperty("updateRequestsWaiting");
    const focused = read({ headings: ["Notes"] }).page;
    expect(focused.updateRequestsWaiting).toBe(left > 0 ? left : undefined);
  }
  expect(read().page).not.toHaveProperty("updateRequestsWaiting");
});

it("counts a request made after the read in the receipt of the mark", async () => {
  await write("work_request_knowledge_page_update", {});
  await save(read().reviewToken, "first");
  await write("work_request_knowledge_page_update", {});
  const { reviewToken } = read();
  await write("work_request_knowledge_page_update", {});
  expect(await write("work_mark_knowledge_page_checked", { reviewToken })).toMatchObject({ updateRequestsWaiting: 1 });
});
