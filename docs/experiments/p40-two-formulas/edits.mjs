// Joins this round's lines to the labs of the earlier rounds as they are loaded; nothing on disk changes. As there, an
// edit whose text does not occur exactly once stops the script, so a changed product or lab cannot pass unnoticed.
import { registerHooks } from "node:module";

export function edit(files) {
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      const edits = Object.entries(files).find(([path]) => url.endsWith(path))?.[1];
      if (!edits) return loaded;
      let source = String(loaded.source);
      for (const [from, to] of edits) {
        if (source.split(from).length !== 2) throw new Error(`Not exactly once in ${url}: ${from}`);
        source = source.replace(from, () => to.replace("$&", () => from));
      }
      return { ...loaded, source };
    },
  });
}
