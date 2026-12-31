import { SHORT_ID_MINIMUM } from "@work-intelligence/core";

/** A project of the set a choice is made from; the path is absent where the caller has none. */
export interface NamedProject {
  id: string;
  name: string;
  rootPath?: string;
}

const folders = (project: NamedProject): string[] => project.rootPath?.split(/[\\/]/).filter(Boolean) ?? [];
const tail = (parts: readonly string[], length: number): string => parts.slice(-length).join("/");

/** The fewest folders from the end of the path no other of these ends with; all of them when none do. */
function shortestTail(own: readonly string[], others: readonly string[][]): { path: string; alone: boolean } {
  for (let length = 1; length <= own.length; length += 1) {
    const path = tail(own, length);
    if (!others.some((other) => tail(other, length) === path)) return { path, alone: true };
  }
  return { path: tail(own, 2), alone: false };
}

/** The start of the ID, from SHORT_ID_MINIMUM characters, that no other of these starts with. */
function shortId(id: string, others: readonly string[]): string {
  let length = SHORT_ID_MINIMUM;
  while (length < id.length && others.some((other) => other.startsWith(id.slice(0, length)))) length += 1;
  return id.slice(0, length);
}

function toldApart(project: NamedProject, namesakes: readonly NamedProject[]): string {
  const others = namesakes.filter((other) => other.id !== project.id);
  const { path, alone } = shortestTail(folders(project), others.map(folders));
  const id = alone
    ? ""
    : shortId(
        project.id,
        others.map((other) => other.id),
      );
  return [project.name, path, id].filter(Boolean).join(" · ");
}

/**
 * The name each project of a set is chosen by. A name only one of them has stands alone; namesakes add the end of their
 * folder, and a short ID where no folder tells them apart. Give it the whole set, so a name does not change with a
 * filter or a page.
 */
export function projectDisplayNames(projects: readonly NamedProject[]): ReadonlyMap<string, string> {
  const byName = new Map<string, NamedProject[]>();
  for (const project of projects) {
    const namesakes = byName.get(project.name);
    if (namesakes) namesakes.push(project);
    else byName.set(project.name, [project]);
  }
  return new Map(
    [...byName.values()].flatMap((namesakes) =>
      namesakes.map((project) => [project.id, namesakes.length > 1 ? toldApart(project, namesakes) : project.name]),
    ),
  );
}
