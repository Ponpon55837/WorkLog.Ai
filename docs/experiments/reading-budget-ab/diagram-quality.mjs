// Issue #585: whether a saved architecture v1 diagram draws the flow the task actually built. Fixed before any run.
// The words and connections come from the task text, not from any Agent's answer. Direction is not checked: a call and
// the data it returns run opposite ways, and the format does not say which one an edge means.

const GOLD = {
  // The schedule hands the tide offset and each vessel's delay to the new module, which adds them.
  A4: {
    nodes: { schedule: /schedule\.mjs|planArrivals/i, arrival: /arrival\.mjs/i, tide: /tide\.mjs|tideOffsetMinutes/i },
    edges: [["schedule", "arrival"]],
    mentions: { delay: /delayMinutes|延遲|延誤/i },
    /** The draft-depth sort is a later request, not this work. */
    forbiddenText: /吃水|draft/i,
    forbiddenEdges: [["tide", "berth"]],
    extraNodes: { berth: /berth\.mjs|sortBerths/i },
  },
  // The schedule hands arrivals to the assignment, whose result the board renders.
  A8: {
    nodes: { schedule: /schedule\.mjs|dailyBoard|planArrivals/i, assign: /assign\.mjs|assignBerths/i, board: /board\.mjs|renderBoard/i },
    edges: [["schedule", "assign"], ["board", ["schedule", "assign"]]],
    mentions: {},
    forbiddenText: /吃水|draft/i,
    forbiddenEdges: [["tide", "board"]],
    extraNodes: { tide: /tide\.mjs|tideOffsetMinutes/i },
  },
};

/** The names of everything wrong with a stored diagram; an empty list is a qualified one. */
export function diagramQuality(scenario, { kind, title, source }) {
  const gold = GOLD[scenario];
  if (!gold) return ["no diagram expected"];
  if (kind !== "architecture") return ["not architecture"];
  let diagram;
  try {
    diagram = JSON.parse(source);
  } catch {
    return ["not JSON"];
  }
  const problems = [];
  const nodes = diagram.nodes ?? [];
  const edges = diagram.edges ?? [];
  if (nodes.length < 3 || nodes.length > 12) problems.push(`${nodes.length} nodes`);
  const textOf = (node) => [node.id, node.label, node.description, node.source?.path].filter(Boolean).join(" ");
  // A node belongs to the first pattern its path or label matches; the description only explains it.
  const roles = new Map(
    nodes.map((node) => {
      const name = [node.source?.path, node.label].filter(Boolean).join(" ");
      const all = { ...gold.nodes, ...gold.extraNodes };
      const byPath = Object.keys(all).filter((role) => node.source?.path && all[role].test(node.source.path));
      return [node.id, byPath.length > 0 ? byPath : Object.keys(all).filter((role) => all[role].test(name))];
    }),
  );
  const hasRole = (id, role) => (roles.get(id) ?? []).includes(role);
  for (const role of Object.keys(gold.nodes)) {
    if (!nodes.some((node) => hasRole(node.id, role))) problems.push(`missing node ${role}`);
  }
  const connected = (left, right) =>
    edges.some((edge) => (hasRole(edge.from, left) && hasRole(edge.to, right)) || (hasRole(edge.from, right) && hasRole(edge.to, left)));
  for (const [left, right] of gold.edges) {
    if (![right].flat().some((role) => connected(left, role))) problems.push(`missing edge ${left}–${[right].flat().join("|")}`);
  }
  for (const [left, right] of gold.forbiddenEdges) if (connected(left, right)) problems.push(`wrong edge ${left}–${right}`);
  const words = [title, ...nodes.map(textOf), ...edges.map((edge) => edge.label ?? "")].join("\n");
  for (const [name, pattern] of Object.entries(gold.mentions)) if (!pattern.test(words)) problems.push(`no mention of ${name}`);
  if (gold.forbiddenText.test(words)) problems.push("draws work not done");
  return problems;
}
