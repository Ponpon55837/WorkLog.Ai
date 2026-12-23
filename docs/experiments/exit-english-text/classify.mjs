// The exit of every fixed text: a closed list read from top to bottom, first match wins. A text no entry matches is
// an error, so a new source file or a new kind of text cannot stay unclassified.
//
// kind: what the text is to the product.
//   display       shown only; the words are free to change per language
//   directive     tells an Agent which language to write, or a marker to write
//   stored        copied into the database when written; rows of today keep their words
//   compared      a program tests it; a change needs a reader that accepts the old words too
//   matcher       recognizes what people wrote; it is an input, never an output
//   localized     both languages exist and are chosen by a locale
//   bilingual     correct in every language: a language's own name, two languages side by side, a Chinese guide
//   developer     only a person who works on this repository runs it
const STORAGE = 'packages/storage/src/'
const at = (...names) => new RegExp(`^(?:${names.map((name) => name.replaceAll('.', '\\.').replaceAll('*', '.*')).join('|')})$`)

const NONE = 'not known'
const BROWSER = 'browser: the page knows its locale, the server does not ask'

export const EXITS = [
  {
    id: 'developer-scripts', reader: 'developer', language: NONE, kind: 'developer',
    where: [
      [at('apps/desktop/scripts/*', 'scripts/smoke-standalone.mjs', 'scripts/desktop-runtime-spike/*', 'scripts/check-work-baseline.mjs')]
    ],
    breaks: ['scripts/smoke-standalone.mjs:196,346,354,369,373,392-393 compares texts of the CLI and MCP exits']
  },
  {
    id: 'standalone-readme', reader: 'person', language: NONE, kind: 'display',
    where: [[at('scripts/build-standalone.mjs')]]
  },
  {
    id: 'insufficient-marker', reader: 'both', language: NONE, kind: 'compared',
    where: [
      [at('packages/core/src/index.ts'), /^資料不足$/],
      [at('apps/web/src/components/domain/SynthesisBlock.vue')]
    ],
    breaks: [
      'packages/schema/src/index.ts:1319 accepts a page section without sources only with this exact text',
      'packages/storage/src/knowledge-page-service.ts:735 same rule on save',
      'apps/web/src/components/domain/KnowledgePageEditorDialog.vue:309 same rule in the editor',
      'apps/web/src/components/domain/KnowledgePagePanel.vue:216 decides how a section is shown',
      'apps/web/src/components/domain/SynthesisBlock.vue:14 `includes`, from its own copy of the text',
      'stored in the sections of existing pages and reports'
    ]
  },
  {
    id: 'default-page-titles', reader: 'both', language: NONE, kind: 'stored',
    where: [[at('packages/core/src/index.ts')]],
    breaks: [
      'packages/storage/src/knowledge-page-service.ts:953,972,978 copy the title and question into the page row on creation',
      'apps/web/src/components/domain/KnowledgePagesBox.vue:79 shows the constant before the page exists',
      'the slug, not the title, is the identity: no reader compares the title'
    ]
  },
  {
    id: 'work-summary-schema', reader: 'agent', language: NONE, kind: 'display',
    where: [[at('packages/schema/src/index.ts'), /^(?:成果|範圍|決策|驗證|狀態／未結項)：/]]
  },
  {
    id: 'import-errors', reader: 'both', language: BROWSER, kind: 'display',
    where: [
      [at('packages/schema/src/index.ts')],
      [at('apps/server/src/staged-imports.ts', 'apps/server/src/transfer-workspace.ts')],
      [new RegExp(`^${STORAGE}project-data-`)]
    ],
    breaks: ['the Web dialog and `cli import` print the message as it comes; only `code` is compared']
  },
  {
    id: 'mcp-language-directives', reader: 'agent', language: NONE, kind: 'directive',
    where: [
      [at('apps/mcp/src/contracts.ts'), /Traditional Chinese|資料不足/],
      [at('apps/mcp/src/server.ts'), /資料不足/]
    ],
    breaks: ['English reports and pages change language; the marker in them must stay the one the save accepts (insufficient-marker)']
  },
  {
    id: 'mcp-instructions', reader: 'agent', language: NONE, kind: 'display',
    where: [
      [at('apps/mcp/src/contracts.ts', 'apps/mcp/src/agent-resources.ts')],
      [at('apps/mcp/src/server.ts'), /[a-z]{3} [a-z]+ [a-z]+/]
    ],
    note: 'English text that quotes the words a Chinese user says as triggers; the quotes stay'
  },
  {
    id: 'mcp-prompts', reader: 'both', language: 'client: the prompt list is shown by the Agent application, which sends no language', kind: 'display',
    where: [[at('apps/mcp/src/server.ts'), /^請(?:把|整理)|^[起迄]日未提供$|^[日週月季年]$/]],
    breaks: ['the custom-period prompt also fixes the output language (繁體中文摘要)']
  },
  {
    id: 'mcp-connection', reader: 'both', language: NONE, kind: 'display',
    where: [
      [at('apps/mcp/src/server.ts', 'apps/mcp/src/index-main.ts', 'apps/mcp/src/store-access.ts', 'apps/mcp/src/supervision.ts', 'packages/shared/src/mcp-runtime.ts', `${STORAGE}schema-write-gate.ts`)]
    ],
    breaks: [
      'packages/shared/src/mcp-runtime.ts:89-92,710-711 also reach the System status page, which prefers them to its own translation (apps/web/src/views/SystemStatusView.vue:154,161,400)',
      'scripts/smoke-standalone.mjs:196 compares 無法確認'
    ]
  },
  {
    id: 'mcp-launcher', reader: 'both', language: NONE, kind: 'display',
    where: [[at('apps/mcp/src/launcher.ts')]],
    breaks: ['the hash of the launcher file is its identity: any edit asks every supervised connection to reconnect once (tests/mcp/launcher-identity.test.ts)']
  },
  {
    id: 'mcp-guidance', reader: 'agent', language: NONE, kind: 'display',
    where: [
      [at(`${STORAGE}agent-review-service.ts`, `${STORAGE}knowledge-candidates.ts`), /^(?!UPDATE)/],
      [at(`${STORAGE}agent-review-unchecked.ts`, `${STORAGE}outstanding-cleanup-service.ts`)],
      [at(`${STORAGE}outstanding-item-service.ts`)],
      [at(`${STORAGE}verification-gaps-hint.ts`), /verification/],
      [at(`${STORAGE}transient-next-steps.ts`), /^這些 nextSteps/],
      [at(`${STORAGE}knowledge-page-service.ts`), /請檢查|需要核對|更新請求|新 Session|無法存取/],
      [at(`${STORAGE}metadata-backfill-service.ts`), /目前沒有需要/]
    ]
  },
  {
    id: 'recall-omission-reasons', reader: 'agent', language: NONE, kind: 'compared',
    where: [[at(`${STORAGE}context-recall-service.ts`)]],
    breaks: [`${STORAGE}context-recall-service.ts:2054 finds its own line again with startsWith("待結項省略 ")`, 'the length of the reasons counts in the response budget']
  },
  {
    id: 'transient-step-patterns', reader: 'none', language: 'input', kind: 'matcher',
    where: [[at(`${STORAGE}transient-next-steps.ts`)]],
    breaks: ['recognizes the next steps of Chinese users; the same file also holds the English patterns']
  },
  {
    id: 'search-words', reader: 'none', language: 'input', kind: 'matcher',
    where: [[at(`${STORAGE}search-repository.ts`, `${STORAGE}search-text.ts`)]],
    breaks: ['stop words and boundaries of the full-text query; a change alters which records a Chinese query finds']
  },
  {
    id: 'text-patterns', reader: 'none', language: 'input', kind: 'matcher',
    where: [
      [at(`${STORAGE}handoff-parser.ts`, `${STORAGE}verification-gaps-hint.ts`, 'apps/web/src/utils/knowledge-page-text.ts')]
    ],
    breaks: ['handoff files written in Chinese are not parsed without them']
  },
  {
    id: 'page-source-heading', reader: 'both', language: NONE, kind: 'display',
    where: [[at(`${STORAGE}knowledge-page-service.ts`)]],
    note: 'heading of the sources in the text copy of a page'
  },
  {
    id: 'request-failure-reasons', reader: 'both', language: NONE, kind: 'stored',
    where: [
      [new RegExp(`^${STORAGE}`), /^UPDATE |超過 30 分鐘|^使用者取消這次/]
    ],
    breaks: [
      'column failure_reason; exported and imported (packages/storage/src/project-data-export.ts:79,89,105); no reader compares the text',
      'some are inside the SQL statement, so the language is needed where the statement is made'
    ]
  },
  {
    id: 'session-events', reader: 'both', language: NONE, kind: 'stored',
    where: [
      [at(`${STORAGE}baseline-reattribution.ts`, `${STORAGE}changed-file-observation.ts`, `${STORAGE}segment-base.ts`, `${STORAGE}start-source.ts`)],
      [at(`${STORAGE}session-record-service.ts`), /原本的值保留|^(?:完成|開始)時間|^補上開始時間|^標題已更新/],
      [at(`${STORAGE}store.ts`), /^開始時間取自/]
    ],
    breaks: ['work_events.summary; indexed for search, shown on the Session page and read back by MCP; no reader compares the text']
  },
  {
    id: 'record-errors', reader: 'both', language: 'browser for REST, not known for MCP', kind: 'display',
    where: [
      [at(`${STORAGE}session-record-service.ts`, `${STORAGE}session-text-writes.ts`, `${STORAGE}metadata-backfill-service.ts`, `${STORAGE}report-synthesis-service.ts`, `${STORAGE}report-versions.ts`)],
      [at(`${STORAGE}store.ts`), /idempotencyKey|此交接已匯入/]
    ],
    breaks: ['one text for both exits: the result already carries `outcome` or `code`, and that is what programs read']
  },
  {
    id: 'database-errors', reader: 'both', language: 'browser for REST, not known for MCP and CLI', kind: 'display',
    where: [
      [at(`${STORAGE}sqlite-errors.ts`, `${STORAGE}database-connection.ts`, `${STORAGE}database-initialization.ts`, `${STORAGE}backup.ts`, 'packages/shared/src/database-path.ts', 'packages/shared/src/app-version.ts', 'packages/shared/src/sqlite-version.ts')],
      [at(`${STORAGE}store.ts`), /資料庫/]
    ]
  },
  {
    id: 'database-maintenance', reader: 'person', language: NONE, kind: 'display',
    where: [[at(`${STORAGE}database-maintenance.ts`, `${STORAGE}database-redaction.ts`)]]
  },
  {
    id: 'report-text', reader: 'both', language: BROWSER, kind: 'display',
    where: [
      [at(`${STORAGE}report-service.ts`, `${STORAGE}report-builder.ts`, `${STORAGE}report-utils.ts`, `${STORAGE}report-source-evidence.ts`)],
      [at(`${STORAGE}store.ts`)]
    ],
    breaks: [
      'computed at read time, never stored: old reports change with the words',
      `packages/storage/bench/read-paths.bench.mjs:1782 compares "Verification 進行中" (${STORAGE}report-utils.ts:31)`
    ]
  },
  {
    id: 'report-presentation-export', reader: 'person', language: 'request: `locale`, default zh-TW (packages/schema/src/report-presentation.ts:50)', kind: 'localized',
    where: [[at(`${STORAGE}report-presentation-export.ts`)]]
  },
  {
    id: 'graph-reasons', reader: 'both', language: BROWSER, kind: 'display',
    where: [[new RegExp(`^${STORAGE}graph-`)]],
    breaks: ['graph-derivation.ts texts are made per edge at read time; none is stored']
  },
  {
    id: 'rest-errors', reader: 'person', language: BROWSER, kind: 'display',
    where: [[at('apps/server/src/routes/*', 'apps/server/src/http.ts', 'apps/server/src/server.ts', 'apps/server/src/folder-picker.ts', 'apps/server/src/desktop-child.ts')]],
    breaks: ['the Web shows `error` when it has no text of its own for the code; `code` is what it compares']
  },
  {
    id: 'usage-report', reader: 'both', language: 'browser (Accept-Language) in REST, LANG in the CLI', kind: 'localized',
    where: [[at('packages/shared/src/agent-usage/report.ts')]]
  },
  {
    id: 'cli', reader: 'person', language: 'system: only `usage` reads LANG', kind: 'display',
    where: [
      [at('apps/server/src/cli-core.ts', 'apps/server/src/cli-args.ts', 'apps/server/src/track-cli.ts', 'apps/server/src/usage-cli.ts', 'apps/server/src/standalone-cli.ts', 'apps/mcp/src/eval-recall-core.ts')]
    ],
    breaks: ['scripts/smoke-standalone.mjs:346,354,369,373 compares help and `track` texts']
  },
  {
    id: 'service-and-start', reader: 'person', language: NONE, kind: 'display',
    where: [
      [at('apps/server/src/service-cli-core.ts', 'apps/server/src/user-service.ts', 'apps/server/src/listen-error.ts', 'apps/server/src/start-api.ts', 'apps/server/src/startup-check.ts', 'apps/server/src/database-busy-diagnosis.ts', 'scripts/start.mjs', 'scripts/run-pnpm.mjs', 'scripts/bootstrap-core.mjs')]
    ]
  },
  { id: 'doctor', reader: 'person', language: NONE, kind: 'display', where: [[at('apps/server/src/doctor-core.ts')]], breaks: ['scripts/smoke-standalone.mjs:392-393 compares two lines'] },
  {
    id: 'agent-setup', reader: 'person', language: 'not known in the CLI; the desktop App knows its locale and shows these lines untranslated', kind: 'display',
    where: [[at('apps/server/src/agent-setup.ts', 'apps/server/src/setup-agents.ts', 'packages/agent-setup/src/*')]],
    breaks: ['conflict texts are deduplicated by equality within one plan (packages/agent-setup/src/adopt.ts:705)']
  },
  {
    id: 'hook-reminders', reader: 'both', language: NONE, kind: 'display',
    where: [[at('apps/mcp/src/finalize-reminder-core.ts', 'apps/mcp/src/codex-finalize-reminder-core.ts')]]
  },
  { id: 'hook-old-node', reader: 'both', language: NONE, kind: 'display', where: [[at('plugins/work-intelligence/scripts/node-range.mjs')]] },
  {
    id: 'desktop-runtime', reader: 'person', language: 'App setting exists, not passed to these modules', kind: 'display',
    where: [[at('packages/desktop-core/src/runtime/*', 'packages/desktop-core/src/agents/status.ts')]]
  },
  {
    id: 'desktop-shell', reader: 'person', language: 'App setting, else the system', kind: 'localized',
    where: [[at('packages/desktop-core/src/shell/*', 'packages/desktop-core/src/settings/schema.ts')]]
  },
  {
    id: 'web-catalog', reader: 'person', language: 'browser or App setting', kind: 'localized',
    where: [[at('apps/web/src/i18n/locales/zh-TW.json')]]
  },
  {
    id: 'web-marker-in-english', reader: 'person', language: 'browser or App setting', kind: 'compared',
    where: [[at('apps/web/src/i18n/locales/en-US.json')]],
    breaks: ['tells an English user to type the marker the save accepts (insufficient-marker)']
  },
  { id: 'web-bilingual', reader: 'person', language: 'none needed', kind: 'bilingual', where: [[at('apps/web/src/i18n/index.ts', 'apps/web/index.html')]] },
  {
    id: 'served-guide-chinese', reader: 'agent', language: 'chosen by the Agent', kind: 'bilingual',
    where: [[at('*/worklog-report-writing/references/zh-TW.md')]]
  },
  {
    id: 'served-documents', reader: 'agent', language: NONE, kind: 'directive',
    where: [[at('.agents/skills/work-intelligence/*', 'plugins/*.md', 'docs/work-record-and-report-format.md')]],
    breaks: ['the plugin copy must equal the .agents copy', 'trigger phrases and the marker stay; display labels are Chinese only']
  }
]

export function exitOf({ file, parts }) {
  const text = parts.join('◇').trim()
  return EXITS.find(({ where }) => where.some(([path, words]) => path.test(file) && (!words || words.test(text))))
}
