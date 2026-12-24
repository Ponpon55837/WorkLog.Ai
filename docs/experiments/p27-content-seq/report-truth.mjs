// Copied from docs/experiments/p27-report-source-change/truth.mjs at 81663446aba2d3f872d041a05bdcfabf3c58ad40; only
// `backup` and `restoreBackup` are new.
//
// The truth, from the history of operations alone. It never reads the database and knows no time comparison between a
// source and a report, no stamp and no fingerprint: a report keeps a copy of what each source said on the computer where
// it was read, and a source has changed when what that source says now is something else.
//
// `rankOf` is only what an import with "newer wins" is documented to choose by: the latest clock the record holds
// (created, last written whatever the write was, voided). It is checked against the product after every step
// (`World.check`), not trusted.

const copy = (content) => globalThis.structuredClone(content);
const rankOf = ({ created, written, voidedAt }) => Math.max(created, written, voidedAt ?? -Infinity);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export class History {
  #computers = new Map();
  #files = new Map();
  /** report -> source -> what the source said when the report read it. */
  #seen = new Map();
  /** report -> { computer, tick } at the start of its reading. */
  #starts = new Map();
  #tick = 0;

  #copies(computer) {
    if (!this.#computers.has(computer)) this.#computers.set(computer, { copies: new Map(), deleted: new Set() });
    return this.#computers.get(computer);
  }

  sources(computer) {
    return this.#copies(computer).copies;
  }

  create(computer, source, content, clock) {
    this.sources(computer).set(source, {
      content: copy(content),
      created: clock,
      written: clock,
      tick: (this.#tick += 1),
    });
  }

  /** A write of what the source says. A write that leaves it as it was is no change. Without `clock` no time moves. */
  write(computer, source, change, clock) {
    const held = this.sources(computer).get(source);
    const next = { ...held.content, ...copy(change) };
    if (!same(held.content, next)) held.tick = this.#tick += 1;
    held.content = next;
    if (clock === undefined) return;
    held.written = clock;
    if ("voided" in change) held.voidedAt = change.voided ? clock : undefined;
  }

  /** A write of the record that changes nothing the source says (a link, attached evidence). */
  touch(computer, source, clock) {
    this.write(computer, source, {}, clock);
  }

  delete(computer, source) {
    const { copies, deleted } = this.#copies(computer);
    copies.delete(source);
    deleted.add(source);
  }

  export(computer, file) {
    this.#files.set(file, globalThis.structuredClone([...this.sources(computer)]));
  }

  backup(computer, file) {
    this.#files.set(file, globalThis.structuredClone(this.#copies(computer)));
  }

  restoreBackup(computer, file) {
    this.#computers.set(computer, globalThis.structuredClone(this.#files.get(file)));
  }

  hasFile(file) {
    return this.#files.has(file);
  }

  /** `newer`: whether a later copy in the file replaces the one held (the strategy), or only what is missing is added. */
  import(computer, file, newer = true) {
    const { copies, deleted } = this.#copies(computer);
    for (const [source, theirs] of globalThis.structuredClone(this.#files.get(file))) {
      const held = copies.get(source);
      if (!held) {
        if (!deleted.has(source)) copies.set(source, { ...theirs, tick: (this.#tick += 1) });
      } else if (newer && rankOf(theirs) > rankOf(held)) {
        this.write(computer, source, theirs.content);
        Object.assign(held, { created: theirs.created, written: theirs.written, voidedAt: theirs.voidedAt });
      }
    }
  }

  startReport(computer, report) {
    this.#starts.set(report, { computer, tick: this.#tick });
    this.#seen.set(report, new Map());
  }

  read(computer, report, sources) {
    for (const source of sources) this.#seen.get(report).set(source, copy(this.sources(computer).get(source).content));
  }

  /** Whether the source says something else on this computer than the report was given. A source that is gone does. */
  changed(computer, report, source) {
    const now = this.sources(computer).get(source);
    return !now || !same(this.#seen.get(report).get(source), now.content);
  }

  /**
   * The behaviour already decided in #567: any change of what the source says, or of its void state, since the reading
   * started asks for a review, one that was undone too. Unknown (null) where the report was not read on this computer.
   */
  touched(computer, report, source) {
    const start = this.#starts.get(report);
    if (start.computer !== computer) return null;
    const now = this.sources(computer).get(source);
    return !now || now.tick > start.tick;
  }

  reportSources(report) {
    return [...this.#seen.get(report).keys()].sort();
  }
}
