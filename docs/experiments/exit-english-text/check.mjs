// Which check stops the next Chinese text, and how often would it stop correct work? Three candidates over the sources
// of today, then the smallest one replayed over the history.
//   node docs/experiments/exit-english-text/check.mjs
//
//   lines    a line outside the catalogs holds a Han character
//   texts    a string, template or markup text outside the catalogs does (comments and patterns do not count)
//   ratchet  like `texts`, but only a text that is not yet in exits.json; needs no exception list
//
// A block is false when the text is right as it is: a pattern that recognizes input, a value programs compare, a
// language's own name, a guide written for Chinese, a developer script.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { exitOf } from './classify.mjs'
import { HAN, ROOT, allLiterals, isProductFile, literalsOf, productFiles } from './literals.mjs'
import { at } from './world.mjs'

const COMMITS = 600
const RIGHT = new Set(['matcher', 'compared', 'bilingual', 'developer'])
const kindOf = (literal) => (literal.form === 'regex' ? 'matcher' : (exitOf(literal)?.kind ?? 'unknown'))
const isCode = ({ file }) => !file.endsWith('.md')
const textOf = ({ parts }) => parts.join('◇').replace(/\s+/g, ' ').trim().slice(0, 80)
const row = (name, blocks, wrong) => console.log(`${name.padEnd(9)} blocks ${String(blocks).padStart(5)}, false ${String(wrong).padStart(5)}`)

const literals = allLiterals().filter(isCode)
const guarded = literals.filter((literal) => kindOf(literal) !== 'localized')

const catalogs = new Set(literals.filter((literal) => kindOf(literal) === 'localized').map(({ file }) => file))
const wanted = new Set(guarded.filter((literal) => !RIGHT.has(kindOf(literal))).flatMap(({ file, line, parts }) =>
  // A template may span lines; each of them holds text that must go.
  Array.from({ length: parts.join('').split('\n').length }, (_, index) => `${file}:${line + index}`)
))
let lines = 0
let wrongLines = 0
for (const file of productFiles().filter((name) => isCode({ file: name }) && !catalogs.has(name)))
  readFileSync(join(ROOT, file), 'utf8').split('\n').forEach((text, index) => {
    if (!HAN.test(text)) return
    lines += 1
    if (!wanted.has(`${file}:${index + 1}`)) wrongLines += 1
  })
console.log('sources of today, as if every text were new')
row('lines', lines, wrongLines)
row('texts', guarded.length, guarded.filter((literal) => RIGHT.has(kindOf(literal))).length)

const table = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'exits.json'), 'utf8'))
const known = new Set(table.exits.flatMap(({ places }) => places.map(({ at: place, text }) => `${place.replace(/:\d+$/, '')} ${text}`)))
const ratchet = (list) => list.filter((literal) => kindOf(literal) !== 'localized' && !known.has(`${literal.file} ${textOf(literal)}`))
row('ratchet', ratchet(literals).length, 0)

const FILE = 'apps/server/src/http.ts'
const probe = (name, text, expected) => {
  const caught = ratchet(literalsOf(FILE, text)).length
  console.log(`${caught === expected ? 'ok  ' : 'FAIL'} ratchet, ${name}: ${caught}`)
  if (caught !== expected) process.exitCode = 1
}
const today = readFileSync(join(ROOT, FILE), 'utf8')
probe('source of today', today, 0)
probe('one Chinese text put in', `${today}\nexport const added = "這是新的句子";\n`, 1)
probe('a Chinese comment put in', `${today}\n// 這是新的註解\n`, 0)
probe('known texts moved down', `\n\n\n${today}`, 0)
probe('KNOWN MISS: English text that orders Chinese', `${today}\nexport const added = "Write Traditional Chinese by default.";\n`, 0)

at('history')
const git = (args, input) => execFileSync('git', args, { cwd: ROOT, input, maxBuffer: 1 << 30 })
const log = git(['log', '--no-merges', `-${COMMITS}`, '--format=commit %H', '--raw', '--no-renames', '--abbrev=40']).toString()
const commits = []
for (const line of log.split('\n')) {
  if (line.startsWith('commit ')) commits.push([])
  const change = /^:\d+ \d+ (\w+) (\w+) \w\t(.*)$/.exec(line)
  if (change && isProductFile(change[3]) && isCode({ file: change[3] })) commits.at(-1).push({ before: change[1], after: change[2], file: change[3] })
}
const EMPTY = '0'.repeat(40)
const wantedBlobs = [...new Set(commits.flat().flatMap(({ before, after }) => [before, after]))].filter((id) => id !== EMPTY)
const blobs = new Map([[EMPTY, '']])
const packed = git(['cat-file', '--batch'], wantedBlobs.join('\n'))
for (let from = 0; from < packed.length; ) {
  const end = packed.indexOf(10, from)
  const [id, , size] = packed.subarray(from, end).toString().split(' ')
  blobs.set(id, packed.subarray(end + 1, end + 1 + Number(size)).toString())
  from = end + 1 + Number(size) + 1
}
const hanLines = (text) => new Set(text.split('\n').filter((line) => HAN.test(line)))
const tally = { touching: 0, lines: 0, ratchet: 0, reworded: 0, wrong: 0, partly: 0 }
let added = 0
const kinds = {}
for (const changes of commits) {
  if (changes.length === 0) continue
  tally.touching += 1
  const fresh = []
  const gone = []
  let commentOrText = false
  for (const { before, after, file } of changes) {
    const [old, now] = [blobs.get(before), blobs.get(after)]
    const [oldLines, nowLines] = [hanLines(old), hanLines(now)]
    const newLines = [...nowLines].some((line) => !oldLines.has(line))
    if (!newLines && [...oldLines].every((line) => nowLines.has(line))) continue
    const guard = (text) => literalsOf(file, text).filter((literal) => kindOf(literal) !== 'localized')
    if (newLines && !catalogs.has(file)) commentOrText = true
    fresh.push(...guard(now))
    gone.push(...guard(old))
  }
  if (commentOrText) tally.lines += 1
  // A text that moved to another file of the same commit is not new.
  const left = new Set(gone.map(textOf))
  const seen = new Set(fresh.map(textOf))
  const news = fresh.filter((literal) => !left.has(textOf(literal)))
  if (news.length === 0) continue
  tally.ratchet += 1
  added += news.length
  for (const literal of news) kinds[kindOf(literal)] = (kinds[kindOf(literal)] ?? 0) + 1
  const right = news.filter((literal) => RIGHT.has(kindOf(literal))).length
  if (right === news.length) tally.wrong += 1
  else if (right > 0) tally.partly += 1
  if (gone.filter((literal) => !seen.has(textOf(literal))).length >= news.length) tally.reworded += 1
}
console.log(`\nhistory: ${commits.length} commits, ${tally.touching} change product sources`)
console.log(`lines    stops ${tally.lines} commits`)
console.log(`ratchet  stops ${tally.ratchet} commits with ${added} texts ${JSON.stringify(kinds)}`)
console.log(`         false: ${tally.wrong} commits where every new text is right as it is; ${tally.partly} more hold some of those`)
console.log(`         ${tally.reworded} of the stopped commits only reword texts that were already Chinese`)
process.exit(process.exitCode ?? 0)
