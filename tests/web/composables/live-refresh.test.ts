// Changes that come faster than a read answers (#659): every read finishes and is shown, and one more follows the last.
import { useQueryCache } from "@pinia/colada";
import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANGE_POSITION_HEADER } from "../../../packages/core/src/index.js";
import {
  expectAnnouncedChange,
  invalidateActiveQueries,
  startAppRefreshEvents,
} from "../../../apps/web/src/composables/useAppRefresh.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { useRelatedWorkStore } from "../../../apps/web/src/stores/related-work.js";
import { useTimelineStore } from "../../../apps/web/src/stores/timeline.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { nextTask } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

const PROJECTS = "/api/projects";
const TIMELINE = "/api/insights/timeline";
let harness: ReturnType<typeof createStoreHarness>;
let stop: () => void;
/** The server announcing a write. */
let announce: () => void;
/** The stream opening, telling the position it announces changes after. */
let open: (position: string) => void;
/** The stream breaking off, or opening again, which the browser does by itself. */
let emit: (event: "error" | "open") => void;
/** What the server holds; an answer shows it as it was when the request was sent. */
let version: number;
/** Reads of everything but the projects waiting to be answered, oldest first. */
let held: Array<() => void>;

class Stream {
  public static readonly OPEN = 1;
  public readonly readyState = Stream.OPEN;
  private readonly listeners = new Map<string, () => void>();
  public addEventListener(name: string, listener: (event?: { data: string }) => void): void {
    this.listeners.set(name, listener);
    emit = (event) => this.listeners.get(event)?.();
    if (name === "changed") announce = listener;
    if (name === "position") open = (data) => listener({ data });
  }
  public close(): void {}
}

/** An answer as the server gives it: `position` is the one of the moment it was read. */
const positioned = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { [CHANGE_POSITION_HEADER]: `db:${version}` } });

const relatedCalls = () => harness.calls.filter(({ url }) => url.pathname.endsWith("/related")).length;

/** Gives what a promise started a turn of the event loop to go on. */
const turn = nextTask;

async function answerNext(): Promise<void> {
  await eventually(() => expect(held).not.toHaveLength(0));
  held.shift()!();
  await turn();
}

function openRelatedWork() {
  const related = useRelatedWorkStore();
  related.setSource("s1");
  return related;
}

beforeEach(() => {
  version = 1;
  held = [];
  harness = createStoreHarness(({ url, signal }) => {
    if (url.pathname === PROJECTS) return positioned([{ id: `p${version}`, name: "Fictional" }]);
    const answer =
      url.pathname === TIMELINE
        ? { outcome: "timeline", projects: [{ id: `p${version}` }], sessions: [], knowledgeEvents: [], links: [] }
        : { outcome: "related_work", sessionId: "s1", coverage: { version } };
    return new Promise((resolve, reject) => {
      held.push(() => resolve(answer));
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
  });
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener() {}, removeEventListener() {} });
  stop = startAppRefreshEvents();
});

afterEach(async () => {
  stop();
  vi.useRealTimers();
  await harness.cleanup();
});

describe("changes announced while a read is on its way", () => {
  it("lets the read finish and show, and reads once more however many there were", async () => {
    const related = openRelatedWork();
    await eventually(() => expect(held).toHaveLength(1));
    for (version = 2; version <= 51; version += 1) announce();
    version = 51;
    await turn();
    expect(relatedCalls()).toBe(1);

    await answerNext();
    expect(related.data?.coverage).toEqual({ version: 1 });

    await answerNext();
    expect(related.data?.coverage).toEqual({ version: 51 });
    expect(relatedCalls()).toBe(2);
    expect(harness.calls.filter(({ signal }) => signal?.aborted)).toHaveLength(0);
  });

  it("reads once more also when the read on its way fails", async () => {
    let fail = () => {};
    const answer = { outcome: "related_work", sessionId: "s1", coverage: { version: 2 } };
    harness.setResponder(() =>
      relatedCalls() > 1 ? answer : new Promise((_, reject) => (fail = () => reject(new TypeError("Broken off.")))),
    );
    const related = openRelatedWork();
    await eventually(() => expect(relatedCalls()).toBe(1));
    announce();
    announce();
    fail();
    await eventually(() => expect(related.data?.coverage).toEqual({ version: 2 }));
    await turn();
    expect(relatedCalls()).toBe(2);
  });

  it("reads a quick query again for each of them while a slow one is held", async () => {
    openRelatedWork();
    await useProjectsStore().loadProjects();
    await eventually(() => expect(held).toHaveLength(1));
    for (version = 2; version <= 5; version += 1) {
      announce();
      await eventually(() => expect(useProjectsStore().projects.map(({ id }) => id)).toEqual([`p${version}`]));
    }
    expect(relatedCalls()).toBe(1);
  });

  it("reads again at once on the way back to a page left while it was being read", async () => {
    const store = useTimelineStore();
    store.setActive(true);
    await eventually(() => expect(held).toHaveLength(1));
    version = 2;
    announce();
    store.setActive(false);
    await nextTick();
    await answerNext();
    expect(store.timeline?.projects).toEqual([{ id: "p1" }]);
    expect(harness.count(TIMELINE)).toBe(1);

    store.setActive(true);
    await answerNext();
    expect(store.timeline?.projects).toEqual([{ id: "p2" }]);
    expect(harness.count(TIMELINE)).toBe(2);
  });

  it("does not ask again for whoever cancelled the read, and leaves the answer it had stale", async () => {
    const related = openRelatedWork();
    await answerNext();
    void related.reload();
    await eventually(() => expect(held).toHaveLength(1));
    announce();
    useQueryCache().cancelQueries();
    await turn();
    expect(relatedCalls()).toBe(2);
    expect(related.data?.coverage).toEqual({ version: 1 });
    expect(useQueryCache().getEntries({ status: "success", stale: false })).toHaveLength(0);
  });

  it("follows the read that the refresh button put in the place of the one on its way, and adds none", async () => {
    const related = openRelatedWork();
    await eventually(() => expect(held).toHaveLength(1));
    announce();
    version = 2;
    void invalidateActiveQueries();
    await eventually(() => expect(held).toHaveLength(2));
    held.shift();
    await answerNext();
    expect(related.data?.coverage).toEqual({ version: 2 });
    expect(relatedCalls()).toBe(2);
  });

  it("leaves a slow read alone within the limit, and takes it for lost at the first change past it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const related = openRelatedWork();
    await eventually(() => expect(held).toHaveLength(1));
    const sent = useQueryCache().getEntries({ active: true })[0]!.pending!.when;
    vi.setSystemTime(sent + 120_000);
    announce();
    await turn();
    expect(relatedCalls()).toBe(1);

    vi.setSystemTime(sent + 120_001);
    version = 2;
    announce();
    await eventually(() => expect(relatedCalls()).toBe(2));
    held.shift();
    await answerNext();
    expect(related.data?.coverage).toEqual({ version: 2 });
    expect(relatedCalls()).toBe(2);
  });
});

describe("a write that waits to be announced", () => {
  it("is over once a read that started after the announcement has answered, not the one on its way", async () => {
    const related = openRelatedWork();
    await eventually(() => expect(held).toHaveLength(1));
    const announcedRead = expectAnnouncedChange();
    version = 2;
    announce();
    let over = false;
    const waiting = announcedRead().then((inTime) => {
      over = true;
      return inTime;
    });

    await answerNext();
    expect(over).toBe(false);

    await answerNext();
    expect(await waiting).toBe(true);
    expect(related.data?.coverage).toEqual({ version: 2 });
  });
});

describe("a change stream that opens after the first reads", () => {
  const projectCalls = () => harness.count(PROJECTS);
  const shown = () => useProjectsStore().projects.map(({ id }) => id);

  it("reads again what was read before a change that nobody announced", async () => {
    await useProjectsStore().loadProjects();
    version = 2;
    open("db:2");
    await eventually(() => expect(shown()).toEqual(["p2"]));
    expect(projectCalls()).toBe(2);
  });

  it("reads nothing again when nothing changed, or an answer is newer than the opening", async () => {
    await useProjectsStore().loadProjects();
    open("db:1");
    await turn();
    expect(projectCalls()).toBe(1);
    version = 3;
    await useProjectsStore().loadProjects();
    await turn();
    expect(projectCalls()).toBe(2);
  });

  it("reads again an answer that comes in after the opening and was read before it", async () => {
    harness.setResponder(() => new Promise((resolve) => held.push(() => resolve(positioned([{ id: "p1" }])))));
    const loaded = useProjectsStore().loadProjects();
    await eventually(() => expect(held).toHaveLength(1));
    open("db:2");
    await answerNext();
    await loaded;
    version = 2;
    await answerNext();
    await turn();
    expect(projectCalls()).toBe(2);
  });

  it("reads once after an interruption, which asks for everything in any case", async () => {
    await useProjectsStore().loadProjects();
    version = 2;
    emit("error");
    await turn();
    emit("open");
    open("db:2");
    await eventually(() => expect(shown()).toEqual(["p2"]));
    await turn();
    expect(projectCalls()).toBe(2);
  });

  it("reads again after another database took the place of the first, also when its number is lower", async () => {
    await useProjectsStore().loadProjects();
    open("restored:0");
    await eventually(() => expect(projectCalls()).toBe(2));
    await turn();
    expect(projectCalls()).toBe(2);
  });
});
