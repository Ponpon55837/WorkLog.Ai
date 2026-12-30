// Changes that come faster than a read answers (#659): every read finishes and is shown, and one more follows the last.
import { useQueryCache } from "@pinia/colada";
import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectAnnouncedChange,
  invalidateActiveQueries,
  startAppRefreshEvents,
} from "../../../apps/web/src/composables/useAppRefresh.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { useRelatedWorkStore } from "../../../apps/web/src/stores/related-work.js";
import { useTimelineStore } from "../../../apps/web/src/stores/timeline.js";
import { createStoreHarness } from "../helpers/store-harness.js";

const PROJECTS = "/api/projects";
const TIMELINE = "/api/insights/timeline";
let harness: ReturnType<typeof createStoreHarness>;
let stop: () => void;
/** The server announcing a write. */
let announce: () => void;
/** What the server holds; an answer shows it as it was when the request was sent. */
let version: number;
/** Reads of everything but the projects waiting to be answered, oldest first. */
let held: Array<() => void>;

class Stream {
  public static readonly OPEN = 1;
  public readonly readyState = Stream.OPEN;
  public addEventListener(name: string, listener: () => void): void {
    if (name === "changed") announce = listener;
  }
  public close(): void {}
}

const relatedCalls = () => harness.calls.filter(({ url }) => url.pathname.endsWith("/related")).length;

/** Gives what a promise started a turn of the event loop to go on. */
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

async function answerNext(): Promise<void> {
  await vi.waitFor(() => expect(held).not.toHaveLength(0));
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
    if (url.pathname === PROJECTS) return [{ id: `p${version}`, name: "Fictional" }];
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
    await vi.waitFor(() => expect(held).toHaveLength(1));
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

  it("reads a quick query again for each of them while a slow one is held", async () => {
    openRelatedWork();
    await useProjectsStore().loadProjects();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    for (version = 2; version <= 5; version += 1) {
      announce();
      await vi.waitFor(() => expect(useProjectsStore().projects.map(({ id }) => id)).toEqual([`p${version}`]));
    }
    expect(relatedCalls()).toBe(1);
  });

  it("reads again at once on the way back to a page left while it was being read", async () => {
    const store = useTimelineStore();
    store.setActive(true);
    await vi.waitFor(() => expect(held).toHaveLength(1));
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
    await vi.waitFor(() => expect(held).toHaveLength(1));
    announce();
    useQueryCache().cancelQueries();
    await turn();
    expect(relatedCalls()).toBe(2);
    expect(related.data?.coverage).toEqual({ version: 1 });
    expect(useQueryCache().getEntries({ status: "success", stale: false })).toHaveLength(0);
  });

  it("follows the read that the refresh button put in the place of the one on its way, and adds none", async () => {
    const related = openRelatedWork();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    announce();
    version = 2;
    void invalidateActiveQueries();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held.shift();
    await answerNext();
    expect(related.data?.coverage).toEqual({ version: 2 });
    expect(relatedCalls()).toBe(2);
  });

  it("leaves a slow read alone within the limit, and takes it for lost at the first change past it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const related = openRelatedWork();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    const sent = useQueryCache().getEntries({ active: true })[0]!.pending!.when;
    vi.setSystemTime(sent + 120_000);
    announce();
    await turn();
    expect(relatedCalls()).toBe(1);

    vi.setSystemTime(sent + 120_001);
    version = 2;
    announce();
    await vi.waitFor(() => expect(relatedCalls()).toBe(2));
    held.shift();
    await answerNext();
    expect(related.data?.coverage).toEqual({ version: 2 });
    expect(relatedCalls()).toBe(2);
  });
});

describe("a write that waits to be announced", () => {
  it("is over once a read that started after the announcement has answered, not the one on its way", async () => {
    const related = openRelatedWork();
    await vi.waitFor(() => expect(held).toHaveLength(1));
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
