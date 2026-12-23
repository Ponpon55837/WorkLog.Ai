// Where a language can come from without a browser, and what the stored text itself can tell. Nothing here is product
// code: `chosen` and `written` are the smallest formulas that keep every Chinese user on Chinese, tried on made-up cases.
//   node docs/experiments/exit-english-text/language.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { collect as hooks } from './surfaces/hooks.mjs'
import { environment, folder, load, run, strings } from './world.mjs'

let failed = 0
const expect = (name, ok, detail) => {
  if (!ok) failed += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`)
}

// 1. The process environment. gettext order: LC_ALL, LC_MESSAGES, LANG; an empty variable counts as absent.
// C and POSIX name no language, so they are "unknown", and unknown is Chinese: that is what everyone reads today.
const chosen = (app, env) => {
  if (app) return app === 'en' ? 'en' : 'zh-TW'
  const name = env.LC_ALL || env.LC_MESSAGES || env.LANG || ''
  return name === '' || /^(?:C|POSIX)(?:\.|$)/i.test(name) || /^zh/i.test(name) ? 'zh-TW' : 'en'
}
const usageToday = (env) => (/^zh/i.test(env.LANG ?? '') ? 'zh-TW' : 'en')
const CASES = [
  // [environment, language of the person]
  [{ LANG: 'zh_TW.UTF-8' }, 'zh-TW'],
  [{ LANG: 'en_US.UTF-8' }, 'en'],
  [{ LANG: 'en_US.UTF-8', LC_ALL: 'zh_TW.UTF-8' }, 'zh-TW'],
  [{ LANG: 'en_US.UTF-8', LC_MESSAGES: 'zh_TW.UTF-8' }, 'zh-TW'],
  [{ LANG: 'zh_TW.UTF-8', LC_ALL: 'en_US.UTF-8' }, 'en'],
  [{}, 'zh-TW'],
  [{ LANG: 'C.UTF-8' }, 'zh-TW']
]
console.log('environment | Intl in Node | usage CLI today | formula')
const intl = await Promise.all(
  CASES.map(([env], index) =>
    run(['-p', 'Intl.DateTimeFormat().resolvedOptions().locale'], { ...environment(`intl-${index}`), LANG: '', ...env })
  )
)
CASES.forEach(([env], index) =>
  console.log(`  ${JSON.stringify(env)} | ${intl[index].stdout.trim()} | ${usageToday(env)} | ${chosen(undefined, env)}`)
)
expect('formula keeps every Chinese case', CASES.every(([env, person]) => chosen(undefined, env) === person), `${CASES.length} cases`)
expect(
  'usage CLI today misses some',
  CASES.some(([env, person]) => usageToday(env) !== person),
  `${CASES.filter(([env, person]) => usageToday(env) !== person).length} of ${CASES.length} cases differ from the person`
)

// 2. The hooks do not ask: the same text whatever the environment says.
const said = async (home, language) => {
  const lines = []
  await hooks((name, value) => lines.push([name, strings(value).join(' ').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, ':time')]), language, home)
  return JSON.stringify(lines.sort((a, b) => (a[0] < b[0] ? -1 : 1)))
}
const english = await said('hooks-en', { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' })
const chinese = await said('hooks-zh', { LANG: 'zh_TW.UTF-8', LC_ALL: 'zh_TW.UTF-8' })
expect('hooks say the same in both languages', english === chinese, `${english.length} characters each`)

// 3. The desktop App: its choice is a file next to its settings, and the launcher root already holds a pointer there.
const { writeLanguagePreference, LANGUAGE_PREFERENCES_FILE_NAME } = await load('packages/desktop-core/dist/shell/language.js')
const { DESKTOP_SETTINGS_POINTER_FILE_NAME } = await load('packages/desktop-core/dist/runtime/desktop-database.js')
const data = folder('app/data')
const launcher = folder('app/launcher')
writeFileSync(join(data, 'settings.json'), '{}')
writeFileSync(join(launcher, DESKTOP_SETTINGS_POINTER_FILE_NAME), `${join(data, 'settings.json')}\n`)
const throughPointer = () => {
  const settings = readFileSync(join(launcher, DESKTOP_SETTINGS_POINTER_FILE_NAME), 'utf8').trim()
  const file = join(dirname(settings), LANGUAGE_PREFERENCES_FILE_NAME)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).language : undefined
}
const preferences = join(data, LANGUAGE_PREFERENCES_FILE_NAME)
for (const [choice, read] of [['en', 'en'], ['zh-TW', 'zh-TW'], ['system', undefined]]) {
  await writeLanguagePreference(preferences, choice)
  expect(`App choice "${choice}" read through the pointer`, throughPointer() === read, String(throughPointer()))
}
expect('App choice wins over the environment', chosen('zh-TW', { LANG: 'en_US.UTF-8' }) === 'zh-TW', 'zh-TW')

// 4. The language of text an Agent wrote: H Han characters against W Latin words. English needs positive evidence,
// W >= 20 and H / (H + W) < 0.1; everything else is Chinese. One pass over the text.
const written = (text) => {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0
  const words = text.match(/[A-Za-z]{2,}/g)?.length ?? 0
  return words >= 20 && han / (han + words) < 0.1 ? 'en' : 'zh-TW'
}
const LONG = 'The export now checks the file before it writes and keeps the old copy when the check fails, so a broken disk cannot lose the only good one.'
const TEXTS = [
  ['Chinese sentence', '匯出前先檢查檔案，檢查失敗時保留舊檔。', 'zh-TW'],
  ['Chinese full of identifiers', '修正 report service 的 period summary，改用 local time zone；typecheck、lint、build、test 通過，Windows 與 macOS 未執行。', 'zh-TW'],
  ['Chinese user, one short title', 'Fix #12', 'zh-TW'],
  ['no text at all', '', 'zh-TW'],
  ['English sentence', LONG, 'en'],
  ['English that quotes one Chinese word', `${LONG} The page still says 資料.`, 'en']
]
for (const [name, text, language] of TEXTS) expect(`written: ${name}`, written(text) === language, written(text))
// The product writes Chinese titles, questions and event lines into the records of everybody.
expect('written: English page with the default title added', written(`${LONG} 架構與慣例 這個專案的架構、模組分工與開發慣例是什麼？`) === 'zh-TW', 'zh-TW, wrong: leave product text out')

// The counterexample: both people have the same bytes, so no function of the records can tell them apart.
const records = { page: '匯出前先檢查檔案，檢查失敗時保留舊檔。', sessions: LONG }
const people = [
  { who: 'Chinese user whose Agent writes Sessions in English', records, wants: 'zh-TW' },
  { who: 'English user whose page was written under the Chinese default', records, wants: 'en' }
]
const fromRecords = ({ page, sessions }) => (page ? written(page) : written(sessions))
const wrong = people.filter((person) => fromRecords(person.records) !== person.wants).map(({ who }) => who)
expect('same records, two languages', wrong.length === 1, `the page decides, wrong for: ${wrong.join()}`)
process.exit(failed === 0 ? 0 : 1)
