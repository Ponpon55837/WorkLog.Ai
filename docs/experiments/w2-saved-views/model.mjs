/* global URLSearchParams */
/**
 * The prototype: an address may hold a relative day, a saved view is a name and an address, and everything a screen
 * shows is computed from those two. No clock is read here; the caller passes today (`YYYY-MM-DD`).
 */
export const FILTER_KEYS = ["q", "project", "agent", "from", "to", "voided"];
export const VIEW_PREFIX = "work-intelligence:sessions-view:";
export const MAX_NAME_LENGTH = 80;

const RELATIVE_DAY = /^today(?:-([1-9]\d{0,2}))?$/;

const pad = (value, length) => String(value).padStart(length, "0");

/** A stored day is itself; `today-N` is N local calendar days before today; any other text is left for the API to refuse. */
export function resolveDay(value, today) {
  const match = RELATIVE_DAY.exec(value);
  if (!match) return value;
  const [year, month, day] = today.split("-").map(Number);
  const date = new Date(year, month - 1, day - Number(match[1] ?? 0));
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}

/** The filters of an address, without the ones that are off, in one order, so equal filters are equal text. */
export function filtersOf(query) {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = (query[key] ?? "").trim();
    if (value && !(key === "voided" && value === "exclude")) params.set(key, value);
  }
  return params.toString();
}

/** What the list is asked for: the address with its days resolved. */
export function requestOf(query, today) {
  const filters = Object.fromEntries(new URLSearchParams(filtersOf(query)));
  for (const key of ["from", "to"]) if (filters[key]) filters[key] = resolveDay(filters[key], today);
  return filters;
}

/** The address to store for the chosen date mode. */
export function addressFor(query, mode, today) {
  const rest = { ...query, from: "", to: "" };
  if (mode === "any") return filtersOf(rest);
  if (mode === "last7") return filtersOf({ ...rest, from: "today-6", to: "today" });
  const { from = "", to = "" } = requestOf(query, today);
  return filtersOf({ ...rest, from, to });
}

/** Opening replaces every filter and leaves out the page; what is not a filter of this list stays. */
export function openedQuery(current, address) {
  const kept = Object.entries(current).filter(([key]) => key !== "page" && !FILTER_KEYS.includes(key));
  return { ...Object.fromEntries(kept), ...Object.fromEntries(new URLSearchParams(address)) };
}

/** Why the list of a project is empty whatever the other filters are; `undefined` while the projects are not known. */
export function projectProblem(projectId, projects) {
  if (!projectId || !projects) return undefined;
  const project = projects.find((item) => item.id === projectId);
  if (!project) return "missing";
  return project.status === "tracked" ? undefined : "not_tracked";
}

export function viewName(raw) {
  const name = raw.normalize("NFC").trim();
  return name && [...name].length <= MAX_NAME_LENGTH ? name : undefined;
}

/** The views are what the storage holds, read again each time: one key per view, so two tabs never write over a list. */
export function readViews(storage) {
  try {
    const views = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(VIEW_PREFIX)) views.push({ name: key.slice(VIEW_PREFIX.length), address: storage.getItem(key) });
    }
    return views.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return undefined;
  }
}

function holds(storage, name, address) {
  return storage.getItem(VIEW_PREFIX + name) === address;
}

/** `exists` asks the reader before a view is replaced; `failed` means the storage does not hold it now. */
export function saveView(storage, rawName, address, { replace = false } = {}) {
  const name = viewName(rawName);
  if (!name) return "invalid_name";
  try {
    if (!replace && storage.getItem(VIEW_PREFIX + name) !== null) return "exists";
    storage.setItem(VIEW_PREFIX + name, address);
    return holds(storage, name, address) ? "saved" : "failed";
  } catch {
    return "failed";
  }
}

/** The new name is stored and read back before the old one goes, so a failure in between never loses the view. */
export function renameView(storage, oldName, rawName) {
  const name = viewName(rawName);
  if (!name) return "invalid_name";
  if (name === oldName) return "saved";
  try {
    const address = storage.getItem(VIEW_PREFIX + oldName);
    if (address === null) return "missing";
    const outcome = saveView(storage, name, address);
    if (outcome !== "saved") return outcome;
    storage.removeItem(VIEW_PREFIX + oldName);
    return "saved";
  } catch {
    return "failed";
  }
}

export function removeView(storage, name) {
  try {
    storage.removeItem(VIEW_PREFIX + name);
    return storage.getItem(VIEW_PREFIX + name) === null ? "removed" : "failed";
  } catch {
    return "failed";
  }
}

/** The names whose filters are the ones on screen: computed, so a filter changed by hand is never marked as a view. */
export function matchingViews(views, query) {
  const shown = filtersOf(query);
  return views.filter((view) => view.address === shown).map((view) => view.name);
}
