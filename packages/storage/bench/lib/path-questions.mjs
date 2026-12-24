/*
 * The fixed path-search questions: a pure function of (data, seed, excluded keys). The holdout list is the same
 * function with another seed and the fixed list's keys excluded, so the two cannot share a question. Endpoints name a
 * project by its place (`{p0}`), because project ids differ between generated files.
 */
import { mulberry32 } from "./synthetic-scale.mjs";

export const FIXED_SEED = 659001;
export const HOLDOUT_SEED = 659002;
/** 40 questions per group: one question is 2.5 points of a group's partial rate, and an L run stays within minutes. */
export const QUESTIONS_PER_GROUP = 40;

/**
 * @typedef {{ from: string, to: string, project?: number, includeDerived?: boolean }} PathQuestion
 * @typedef {Record<string, PathQuestion[]>} QuestionGroups
 */

/** One question whichever end it starts from. */
export function questionKey(question) {
  const [a, b] = [question.from, question.to].sort();
  return `${question.includeDerived ? "derived" : "recorded"} ${a} ${b}`;
}

export function serializeQuestions(groups) {
  return `${JSON.stringify(groups)}\n`;
}

/**
 * @param {import("./path-truth.mjs").PathModel} model
 * @param {{ seed: number, perGroup?: number, exclude?: Set<string> }} options
 * @returns {QuestionGroups}
 */
export function generateQuestions(model, { seed, perGroup = QUESTIONS_PER_GROUP, exclude = new Set() }) {
  const random = mulberry32(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const projects = model.projects.map((project, place) => {
    const sessions = [...model.sessions.values()]
      .filter((session) => session.projectId === project.id && session.id.startsWith("s-"))
      .sort((a, b) => compare(a.id, b.id));
    const files = new Set();
    for (const session of model.sessions.values())
      if (session.projectId === project.id) for (const file of session.files) files.add(file);
    return { place, id: project.id, sessions, files: [...files].sort(compare) };
  });
  const usable = projects.filter((project) => project.sessions.length > 0 && project.files.length > 0);
  const large = usable.reduce((most, project) => (project.sessions.length > most.sessions.length ? project : most));
  const file = (project, path) => `file:{p${project.place}}:${path}`;
  const session = (item) => `session:${item.id}`;

  // A Session's connectivity: the other Sessions its files lead to, counted per file, plus its links.
  const sessionsOfFile = new Map();
  for (const item of large.sessions)
    for (const path of item.files) sessionsOfFile.set(path, (sessionsOfFile.get(path) ?? 0) + 1);
  const linkCount = new Map();
  for (const ends of model.links) for (const id of ends) linkCount.set(id, (linkCount.get(id) ?? 0) + 1);
  const degree = (item) =>
    item.files.reduce((sum, path) => sum + sessionsOfFile.get(path) - 1, linkCount.get(item.id) ?? 0);
  const byDegree = [...large.sessions].sort((a, b) => degree(a) - degree(b) || compare(a.id, b.id));
  const tenth = Math.max(2, Math.ceil(byDegree.length / 10));
  const newest = [...large.sessions]
    .sort((a, b) => compare(b.completedAt, a.completedAt) || compare(a.id, b.id))
    .slice(0, 10);
  const newestFiles = [...new Set(newest.flatMap((item) => item.files))].sort(compare);

  const taken = new Set(exclude);
  /** @returns {PathQuestion[]} */
  const group = (name, draw) => {
    const questions = [];
    for (let attempt = 0; questions.length < perGroup; attempt += 1) {
      if (attempt > perGroup * 1_000) throw new Error(`Not enough distinct questions for group "${name}".`);
      const question = draw(questions.length);
      if (question.from === question.to || taken.has(questionKey(question))) continue;
      taken.add(questionKey(question));
      questions.push(question);
    }
    return questions;
  };
  const between = (pool) => () => ({ from: session(pick(pool)), to: session(pick(pool)), project: large.place });
  const end = (project, asFile) => (asFile ? file(project, pick(project.files)) : session(pick(project.sessions)));
  return {
    projectToFile: group("projectToFile", () => {
      const project = pick(usable);
      return { from: `project:{p${project.place}}`, to: file(project, pick(project.files)), project: project.place };
    }),
    fileToFileLarge: group("fileToFileLarge", () => ({
      from: file(large, pick(large.files)),
      to: file(large, pick(large.files)),
      project: large.place,
    })),
    sessionLowDegree: group("sessionLowDegree", between(byDegree.slice(0, tenth))),
    sessionHighDegree: group("sessionHighDegree", between(byDegree.slice(-tenth))),
    // Ends in two projects, without a project scope. No relation of the data crosses projects in the synthetic file;
    // the run checks each one against the truth.
    disconnected: group("disconnected", (place) => {
      const a = pick(usable);
      let b = pick(usable);
      while (b === a) b = pick(usable);
      return { from: end(a, place % 2 === 0), to: end(b, place % 4 < 2) };
    }),
    // Half the files come from the 10 newest Sessions of the large project, half from anywhere in it.
    derived: group("derived", (place) => {
      const pool = place % 2 === 0 ? newestFiles : large.files;
      return { from: file(large, pick(pool)), to: file(large, pick(pool)), project: large.place, includeDerived: true };
    }),
  };
}

/** A question's endpoints and scope with the generated file's project ids. */
export function resolveQuestion(model, question) {
  const resolve = (id) => id.replace(/\{p(\d+)\}/, (_, place) => model.projects[Number(place)].id);
  return {
    from: resolve(question.from),
    to: resolve(question.to),
    ...(question.project === undefined ? {} : { projectId: model.projects[question.project].id }),
    ...(question.includeDerived ? { includeDerived: true } : {}),
  };
}
