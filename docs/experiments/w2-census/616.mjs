import { World, accept, done, note, symptom, tick } from "./lib.mjs";

const one = new World("orchard");
const two = new World("harbor", one.store);
const relay = one.session("relay");
const a = one.session("a");
const b = two.session("b");
for (const [sessionId, relation] of [[a, "continues"], [b, "related"]]) {
  tick();
  one.store.linkSessions({ sessionId, relatedSessionId: relay, relation, linked: true }, "web");
}
let count = 2;
const fill = (total) => {
  for (; count < total; count += 1) one.session(`f${count}`);
};
const path = (more = {}) => one.store.getGraphPath({ from: `session:${a}`, to: `session:${b}`, ...more });
const see = (answer) => ({ found: answer.found, state: answer.completeness?.state, steps: answer.edges?.length ?? answer.steps?.length });
fill(50);
accept(1, "50 Sessions, the relay among them: found", path().found, true);
fill(51);
const answer = path();
symptom("51 Sessions: the path through the oldest one is found", answer.found, true);
note("answer at 51", see(answer));
fill(400);
accept(1, "400 Sessions: still found", path().found, true);
const scoped = path({ projectId: one.project.id });
accept(3, "a project scope does not reach the other project", scoped.found ?? false, false);
one.void(relay);
const gone = path();
accept(2, "a voided relay: no path, and the search is complete", [gone.found, gone.completeness?.state], [false, "complete"]);
done(616);
