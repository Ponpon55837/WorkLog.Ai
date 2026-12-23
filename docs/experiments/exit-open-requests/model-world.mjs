// Two reference machines behind the interface `breachesOf` runs. `Machine` is a parameter, so a mutant can take its place.
const at = (minute) => new Date(Date.UTC(2030, 0, 1, 10, minute)).toISOString();

export class ModelWorld {
  #machines;
  #ids = new Map();
  #Machine;

  constructor(Machine, legacy) {
    this.#Machine = Machine;
    this.#machines = { a: new Machine([], !legacy), b: new Machine([], !legacy) };
  }

  rows(machine) {
    return this.#machines[machine].rows();
  }

  checked(machine) {
    return this.#machines[machine].upgraded;
  }

  step(step, now) {
    const machine = this.#machines[step.on ?? step.to];
    if (step.op === "old") return this.#old(step, machine);
    if (step.op === "upgrade") return machine.upgraded ? undefined : machine.upgrade(now);
    if (!machine.upgraded) return undefined;
    const id = this.#ids.get(step.label);
    if (step.op === "create") {
      const made = machine.create({ id: step.label, key: `key-${step.label}`, projectId: step.scope }, now);
      this.#ids.set(step.label, made);
    } else if (step.op === "resend") {
      // Only where the request is known: one key used for two requests on two machines is a clash an import reports.
      if (machine.rows().some((row) => row.id === id))
        machine.create({ id: `${step.label}-again`, key: `key-${id}`, projectId: step.scope }, now);
    } else if (step.op === "timeout") machine.read(undefined, now);
    else if (step.op === "share") this.#share(step, id);
    else if (id) machine[step.op](id, now);
    return undefined;
  }

  /** A request of a database an older version wrote. */
  #old(step, machine) {
    if (machine.upgraded) return;
    const read = step.read === null ? null : at(step.asked + step.read);
    const status = read ? "processing" : "pending";
    const times = { requestedAt: at(step.asked), startedAt: read, completedAt: null };
    const row = { id: step.label, key: `key-${step.label}`, projectId: step.scope, status, ...times, reason: null };
    this.#ids.set(step.label, step.label);
    this.#machines[step.on] = new this.#Machine([...machine.rows(), row], false);
  }

  /** An older version's import carried an open request to a machine whose scope was free: both now hold it. */
  #share({ from, to }, id) {
    const row = this.rows(from).find((entry) => entry.id === id);
    const held = this.rows(to);
    if (!row || !["pending", "processing"].includes(row.status)) return;
    const open = held.some((e) => e.projectId === row.projectId && ["pending", "processing"].includes(e.status));
    if (open || held.some((entry) => entry.id === id || entry.key === row.key)) return;
    this.#machines[to] = new this.#Machine([...held, row]);
  }

  /** Returns the same import again, or undefined when it did not run. */
  import({ from, to, strategy, entry }) {
    const target = this.#machines[to];
    if (!target.upgraded) return undefined;
    const file = this.rows(from);
    target.import(file, { strategy, entry });
    return () => {
      target.import(file, { strategy, entry });
      return false;
    };
  }
}
