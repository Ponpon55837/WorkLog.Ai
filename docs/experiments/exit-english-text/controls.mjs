// Control group: the same detector over exits known to have English must report 0, the same exits asked for Chinese must
// report more than 0 (the detector is not blind), and one Chinese text put back must be caught and named.
// No product file is touched: the usage text changes while Node loads it, the Web text in a copy of the build.
//   node docs/experiments/exit-english-text/controls.mjs
import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { exitOf } from './classify.mjs'
import { HAN, allLiterals } from './literals.mjs'
import { matcher } from './match.mjs'
import { PAGES, collect as walkWeb } from './surfaces/web.mjs'
import { PRODUCT, environment, folder, load, run, scratch, start } from './world.mjs'

const ENDONYM = '繁體中文'
// These two show server text over an empty database already; they are findings, not controls.
const TRANSLATED = PAGES.filter((path) => !/^\/(?:reports|system-status)/.test(path))
const { values: options } = parseArgs({ options: { web: { type: 'string' }, out: { type: 'string' } } })

const attribute = matcher(allLiterals())
const found = (texts) => texts.map((text) => text.replaceAll(ENDONYM, '')).filter((text) => HAN.test(text))
const sources = (texts) => [
  ...new Set(texts.flatMap((text) => attribute(text).places.flatMap(({ places }) => places.map(({ file, line }) => `${file}:${line}`))))
]

if (options.web) {
  const texts = []
  let pages = 0
  await walkWeb((_, said) => ((pages += 1), texts.push(...said)), {}, { locale: options.web, only: TRANSLATED })
  writeFileSync(options.out, JSON.stringify({ pages, texts: found(texts) }))
  process.exit(0)
}

function web(name, locale, env = {}) {
  const out = join(scratch, `${name}.json`)
  const child = start([fileURLToPath(import.meta.url), '--web', locale, '--out', out], { ...process.env, ...env }, { script: true })
  child.stderr.pipe(process.stderr)
  return new Promise((resolve, reject) =>
    child.once('exit', (code) => (code === 0 ? resolve(JSON.parse(readFileSync(out, 'utf8'))) : reject(new Error(`${name} ended with ${code}`))))
  )
}

async function usage(name, language, preload = []) {
  const env = environment(name, language)
  const { WorkIntelligenceStore } = await load('packages/storage/dist/index.js')
  folder(`${name}/data`)
  const store = new WorkIntelligenceStore(env.WORK_INTELLIGENCE_DB)
  const project = folder(`${name}/project`)
  store.updateProject(store.addProject('Synthetic project', project).id, { status: 'tracked' })
  store.close()
  // One synthetic conversation, so the report has rows and not only its title.
  const common = { sessionId: 's1', cwd: project, timestamp: new Date().toISOString() }
  const tokens = { input_tokens: 900, output_tokens: 90, cache_read_input_tokens: 9, cache_creation_input_tokens: 9 }
  const calls = ['Edit', 'mcp__work-intelligence__work_read'].map((tool, index) => ({
    type: 'tool_use', id: `t${index}`, name: tool, input: { file_path: join(project, 'a.ts'), operation: 'work_get_context' }
  }))
  const lines = [
    { ...common, type: 'user', uuid: 'u1', message: { role: 'user', content: 'task' } },
    { ...common, type: 'assistant', uuid: 'u2', message: { id: 'm1', role: 'assistant', model: 'synthetic', usage: tokens, content: calls } }
  ]
  writeFileSync(join(folder(`${name}/.claude/projects/${project.replace(/[^a-zA-Z0-9]/g, '-')}`), 's1.jsonl'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
  const answers = await Promise.all(
    [[], ['--all'], ['--for-agent'], ['--json']].map((format) =>
      run([...preload, '--no-warnings', 'apps/server/dist/cli.js', 'usage', ...format], env)
    )
  )
  const failed = answers.find(({ status }) => status !== 0)
  if (failed) throw new Error(`usage failed: ${failed.stderr}`)
  if (!answers[0].stdout.includes('synthetic')) throw new Error(`the synthetic conversation is not in the report: ${answers[0].stdout}`)
  return found(answers.flatMap(({ stdout, stderr }) => [stdout, stderr]).flatMap((text) => text.split('\n')))
}

const put = join(folder('mutant'), 'preload.mjs')
writeFileSync(
  put,
  `import { registerHooks } from 'node:module'
registerHooks({ load(url, context, next) {
  const loaded = next(url, context)
  if (!url.endsWith('/shared/dist/agent-usage/report.js')) return loaded
  return { ...loaded, source: loaded.source.toString().replace(/"Agent usage report[^"]*"/, '"Agent 用量報告（依本機 Agent 紀錄估算；不含訊息內容、路徑或工具輸入）"') }
} })
`
)
const copy = join(scratch, 'mutant/web')
cpSync(join(PRODUCT, 'apps/web/dist'), copy, { recursive: true })
const TEXT = 'Skip to main content'
let replaced = 0
for (const name of readdirSync(join(copy, 'assets')).filter((file) => file.endsWith('.js'))) {
  const path = join(copy, 'assets', name)
  const text = readFileSync(path, 'utf8')
  if (!text.includes(TEXT)) continue
  writeFileSync(path, text.replaceAll(TEXT, '跳到主要內容'))
  replaced += 1
}
if (replaced === 0) throw new Error(`no chunk of ${dirname(copy)} holds "${TEXT}"`)

const [english, chinese, mutant, webEnglish, webChinese, webMutant] = await Promise.all([
  usage('usage-en', {}),
  usage('usage-zh', { LANG: 'zh_TW.UTF-8' }),
  usage('usage-mutant', {}, ['--import', put]),
  web('web-en', 'en-US'),
  web('web-zh', 'zh-TW'),
  web('web-mutant', 'en-US', { WI_WEB_DIST: copy })
])

let failed = 0
const expect = (name, ok, detail) => {
  if (!ok) failed += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`)
}
expect('usage report, English', english.length === 0, `${english.length} lines with Chinese in 4 formats`)
expect('usage report, Chinese', chinese.length > 0, `${chinese.length} lines with Chinese in 4 formats`)
expect('usage report, one Chinese text put back', mutant.length > 0, `${mutant.length} caught, from ${sources(mutant).join(', ')}`)
const { pages } = webEnglish
expect('Web translations, English', webEnglish.texts.length === 0, `${webEnglish.texts.length} texts with Chinese on ${pages} pages (the language's own name ${ENDONYM} not counted)`)
expect('Web translations, Chinese', webChinese.texts.length > 0, `${webChinese.texts.length} texts with Chinese on ${webChinese.pages} pages`)
expect('Web translations, one Chinese text put back', webMutant.texts.length > 0, `${webMutant.texts.length} caught, from ${sources(webMutant.texts).join(', ')}`)

// The two ways the table itself could hide a text.
const unknown = '全新的句子'
expect('text missing from the sources is left over', attribute(`Done. ${unknown}`).left !== '', JSON.stringify(attribute(`Done. ${unknown}`).left))
const literal = { file: 'apps/server/src/new-exit.ts', line: 1, form: 'string', parts: [unknown] }
expect('text of a new source file has no class', exitOf(literal) === undefined, literal.file)
process.exit(failed === 0 ? 0 : 1)
