// The rules of a request that travels between computers, without the product: what a file's copy becomes here and how
// two copies merge. The rules a test can break are named in `BrokenRule`.

type State = "elsewhere" | "open" | "cancelled" | "completed";

interface ModelItem {
  /** 0 until the item is concluded; what orders two conclusions after that. */
  rank: number;
  /** When it was concluded. */
  at: number;
  /** What tells two copies apart: how the source hash is spelled, or the conclusion. */
  text: string;
}

export interface ModelRequest {
  state: State;
  rank: number;
  key: string;
  completedAt: number | null;
  items: ModelItem[];
}

/** The id of the request: the key an import stores. */
const ID = "id";

export const BROKEN_RULES = [
  "an open request is left out",
  "a carried request is still open",
  "elsewhere has the level of open",
  "an item is merged without the level of its request",
  "the key is replaced and still compared",
] as const;
export type BrokenRule = (typeof BROKEN_RULES)[number];

export function openRequest(key: string, items: number, now: number, hash = "hash"): ModelRequest {
  const item = () => ({ rank: 0, at: 0, text: hash });
  return { state: "open", rank: now, key, completedAt: null, items: Array.from({ length: items }, item) };
}

function completed(request: ModelRequest, completedAt: number): ModelRequest {
  return { ...request, state: "completed", rank: completedAt, completedAt };
}

/** Every item of an open request is concluded: it was completed 1 ms before the last of them. */
function settled(request: ModelRequest): ModelRequest {
  if (request.state !== "open" || request.items.length === 0 || request.items.some(({ rank }) => rank === 0))
    return request;
  return completed(request, Math.max(...request.items.map(({ at }) => at)) - 1);
}

type Key = [number, number, string];
const larger = (left: Key, right: Key): boolean => {
  const at = left.findIndex((part, index) => part !== right[index]);
  return at >= 0 && left[at]! > right[at]!;
};

export function requestModel(broken?: BrokenRule) {
  const level = (state: State): number => {
    if (state === "elsewhere") return broken === "elsewhere has the level of open" ? 0 : -1;
    return ["open", "cancelled", "completed"].indexOf(state);
  };
  const keyIsCompared = broken === "the key is replaced and still compared";
  const requestKey = ({ state, rank, key }: ModelRequest): Key => [
    level(state),
    rank,
    `${keyIsCompared ? key : ""} ${state}`,
  ];
  const itemKey = (item: ModelItem, { state }: ModelRequest): Key => [
    item.rank,
    broken === "an item is merged without the level of its request" ? 0 : level(state),
    item.text,
  ];

  /** The file's request as this computer holds it; undefined when it is left out. */
  function projected(file: ModelRequest): ModelRequest | undefined {
    const own = { ...settled(file), key: ID };
    if (own.state !== "open" || broken === "a carried request is still open") return own;
    return broken === "an open request is left out" ? undefined : { ...own, state: "elsewhere" };
  }

  function merged(local: ModelRequest | undefined, file: ModelRequest | undefined): ModelRequest | undefined {
    const theirs = file && projected(file);
    if (!local || !theirs) return local ?? theirs;
    const newer = larger(requestKey(theirs), requestKey(local));
    return settled({
      ...(newer ? theirs : local),
      key: newer && keyIsCompared ? theirs.key : local.key,
      items: local.items.map((item, index) => {
        const other = theirs.items[index]!;
        return larger(itemKey(other, theirs), itemKey(item, local)) ? other : item;
      }),
    });
  }

  return { projected, merged };
}

/** A conclusion of item `index`; the last one completes the request. `rank` is given where the time does not order. */
export function concluded(request: ModelRequest, index: number, now: number, text: string, rank = now): ModelRequest {
  const items = request.items.map((item, at) => (at === index ? { rank, at: now, text } : item));
  const next = { ...request, rank: now, items };
  return items.every((item) => item.rank > 0) ? completed(next, now) : next;
}

export function cancelled(request: ModelRequest, now: number): ModelRequest {
  return { ...request, state: "cancelled", rank: now };
}

/** What the upgrade does to the source hash of an item still to be judged here. */
export function respelled(request: ModelRequest, hash: string): ModelRequest {
  if (request.state !== "open") return request;
  return { ...request, items: request.items.map((item) => (item.rank > 0 ? item : { ...item, text: hash })) };
}
