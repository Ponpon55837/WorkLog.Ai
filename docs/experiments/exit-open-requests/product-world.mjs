// The product behind the interface `breachesOf` runs. The upgrade is not here: run-product-cases.mjs judges it.
import { holdsPlace } from "./truth.mjs";
import { seedIds, setClock, share, twoMachines } from "./world.mjs";

export class ProductWorld {
  #machines;
  #ids = new Map();

  constructor(seed) {
    seedIds(seed);
    setClock(Date.UTC(2030, 0, 1, 8));
    this.#machines = twoMachines();
  }

  rows(machine) {
    return this.#machines[machine].rows();
  }

  checked() {
    return true;
  }

  step(step, now) {
    setClock(now);
    const machine = this.#machines[step.on ?? step.to];
    const id = this.#ids.get(step.label);
    const known = machine.rows().find((row) => row.id === id);
    if (step.op === "create") {
      machine.session(step.scope ?? "p1");
      this.#ids.set(step.label, machine.create(step.scope, `key-${step.label}`));
    } else if (step.op === "resend") {
      if (known) machine.create(step.scope, known.key);
    } else if (step.op === "timeout") machine.timeOut();
    else if (step.op === "share") this.#share(step, id);
    else if (known) machine[step.op](id);
  }

  #share({ from, to }, id) {
    const row = this.rows(from).find((entry) => entry.id === id);
    const held = this.rows(to);
    if (!row || !holdsPlace(row) || held.some((entry) => entry.id === id)) return;
    if (held.some((entry) => holdsPlace(entry) && entry.projectId === row.projectId)) return;
    share(this.#machines[from], this.#machines[to], id);
  }

  import({ from, to, strategy, entry }, now) {
    setClock(now);
    const file = this.#machines[from].file();
    this.#machines[to].import(file, { strategy, entry });
    return () => this.#machines[to].import(file, { strategy, entry }).changed;
  }

  close() {
    for (const machine of Object.values(this.#machines)) machine.close();
  }
}
