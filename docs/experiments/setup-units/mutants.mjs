// Each entry breaks one rule of the design. The random histories must report a violation for every one of them.
const PLAN = "plan.ts";

export const MUTANTS = {
  "keep-writes": {
    rule: "有衝突的單元，草稿裡的寫入全部丟掉",
    edits: [
      [
        PLAN,
        "  if (conflicts.length) return;\n  plan.actions.push(...draft.actions);",
        "  if (conflicts.length) { plan.mutations.push(...draft.mutations); return; }\n  plan.actions.push(...draft.actions);",
      ],
    ],
  },
  "keep-records": {
    rule: "有衝突的單元，安裝紀錄維持舊的",
    edits: [
      [
        PLAN,
        "  if (conflicts.length) return;\n  plan.actions.push(...draft.actions);",
        "  if (conflicts.length) { components.splice(0, components.length, ...draftComponents); return; }\n  plan.actions.push(...draft.actions);",
      ],
    ],
  },
  "first-file-only": {
    rule: "同一個 Agent 的註冊與 hooks 是一個單元（改成註冊衝突時仍寫 hooks）",
    edits: [
      [
        PLAN,
        "  if (conflicts.length) return;\n  plan.actions.push(...draft.actions);",
        "  if (conflicts.length) { plan.mutations.push(...draft.mutations.filter((m) => /hooks\\.json$|settings\\.json$/.test(m.path))); return; }\n  plan.actions.push(...draft.actions);",
      ],
    ],
  },
  "silent-keep": {
    rule: "保留的單元一定連同原因列出",
    edits: [
      [
        PLAN,
        "changed: conflicts.length === 0 && draft.mutations.length > 0, conflicts });",
        "changed: draft.mutations.length > 0, conflicts: [] });",
      ],
    ],
  },
  "record-unreadable-as-empty": {
    rule: "安裝紀錄讀不懂時整批拒絕（設定）",
    edits: [[PLAN, "  if (parsedManifest.conflict) addConflict(plan, parsedManifest.conflict(language));\n", ""]],
  },
  "remove-record-unreadable-as-empty": {
    rule: "安裝紀錄讀不懂時整批拒絕（移除）",
    edits: [[PLAN, "  if (parsed.conflict) addConflict(plan, parsed.conflict(language));\n", ""]],
  },
  "other-directories": {
    rule: "紀錄屬於另一組設定目錄時整批拒絕",
    edits: [[PLAN, "    addConflict(plan, SETUP_TEXT.directoriesChanged[language]());\n", ""]],
  },
  "no-replan": {
    rule: "套用前重新計畫，不同就整批拒絕",
    edits: [
      [
        PLAN,
        "  return essence(plan) === essence(createAgentSetupPlan(options, plan.mode));",
        "  return true || essence(plan) === essence(createAgentSetupPlan(options, plan.mode));",
      ],
    ],
  },
  "skip-changed-file": {
    rule: "預覽後被改動的檔案讓整批拒絕，不是只略過那個檔案",
    edits: [
      [
        PLAN,
        "  return essence(plan) === essence(createAgentSetupPlan(options, plan.mode));",
        "  return true || essence(plan) === essence(createAgentSetupPlan(options, plan.mode));",
      ],
      [
        "apply.ts",
        '        entry.state = "planned";\n        result.status = "externally-modified";\n        result.code = "externally-modified";\n        stopCode = "externally-modified";\n        break;\n      }\n      code = "write-failed";',
        '        entry.state = "planned";\n        continue;\n      }\n      code = "write-failed";',
      ],
      ["apply.ts", "if (!stopCode && options.verify) {", "if (!stopCode && options.verify && false) {"],
    ],
  },
  "remove-drops-kept-record": {
    rule: "移除時，保留的單元留在安裝紀錄裡",
    edits: [
      [
        PLAN,
        "    planUnit(plan, remaining, id, (draft, remaining) => planUnitRemoval(draft, remaining, entries, options));",
        "    planUnit(plan, remaining, id, (draft, remaining) => planUnitRemoval(draft, remaining, entries, options));\n    for (const entry of entries) removeEntry(remaining, entry.id);",
      ],
    ],
  },
  "remove-by-component": {
    rule: "移除時，同一個 Agent 的註冊與 hooks 也是一個單元",
    edits: [
      [
        PLAN,
        "    planUnit(plan, remaining, id, (draft, remaining) => planUnitRemoval(draft, remaining, entries, options));",
        '    for (const mcp of [true, false]) { const part = entries.filter((entry) => entry.id.endsWith("Mcp") === mcp); if (part.length) planUnit(plan, remaining, id, (draft, remaining) => planUnitRemoval(draft, remaining, part, options)); }',
      ],
    ],
  },
  "adopt-on-shared-record": {
    rule: "接手寫的是草稿的紀錄，不是整份計畫的紀錄",
    edits: [
      [
        PLAN,
        "adoptContext && { ...adoptContext, plan: draft, components }),",
        "adoptContext && { ...adoptContext, plan: draft }),",
      ],
    ],
  },
};
