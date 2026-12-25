// The Web half of #670: the "took" label of a Session whose start is after its completion.
import { accept, done, note, symptom } from "./lib.mjs";
import { openWeb } from "./web.mjs";

const web = await openWeb();
const session = {
  id: "s",
  projectId: "p",
  projectName: "orchard",
  title: "Fictional",
  summary: "Fictional.",
  completedAt: "2029-12-20T09:00:00.000Z",
  updatedAt: "2029-12-20T09:00:00.000Z",
  changedFiles: [],
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
};
const label = web.t("session.took", { value: "" }).trim();
const shows = async (startedAt, compact) =>
  (await web.panel({ compact, detail: { session: { ...session, startedAt }, project: { name: "orchard" } } })).includes(label);
note("label", label);
for (const compact of [false, true]) {
  const where = compact ? "compact" : "wide";
  symptom(`${where}: no "took" label without a duration`, await shows("2029-12-22T09:00:00.000Z", compact), false);
  accept(3, `${where}: a real duration keeps its label`, await shows("2029-12-20T08:00:00.000Z", compact), true);
}
await web.close();
done("670-web");
