// Walks every exit as an English user (LANG=en_US.UTF-8, browser en-US, new database) and writes exits.json:
// which source line each Chinese text of each output comes from, and the class of every text, seen or not.
//   node docs/experiments/exit-english-text/collect.mjs           write exits.json
//   node docs/experiments/exit-english-text/collect.mjs --check   compare with it, exit 1 on a difference
// Every Han character of an output must be explained by a source text and every source text must have a class;
// otherwise the run fails, because the table would have a hole nobody sees.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { EXITS, exitOf } from './classify.mjs'
import { HAN, allLiterals } from './literals.mjs'
import { matcher } from './match.mjs'
import { at, scratch, start, strings } from './world.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
// The files whose text each surface can load. A short word ("專案") occurs in many files, so without this an MCP output
// would be explained by a Web catalog; with it, a text from an unexpected file is left over and fails the run.
const SHARED = 'packages/(?:core|schema|shared|storage)/'
const SERVER = 'apps/server/src/(?:routes/|http|server|staged-imports|transfer-workspace|start-api|startup-check)'
const LOADS = {
  hooks: new RegExp(`^(?:apps/mcp/src/|plugins/.*\\.mjs$|${SHARED})`),
  mcp: new RegExp(`^(?:apps/mcp/src/|\\.agents/|docs/|${SHARED})`),
  rest: new RegExp(`^(?:${SERVER}|${SHARED})`),
  web: new RegExp(`^(?:apps/web/|${SERVER}|${SHARED})`),
  cli: new RegExp(`^(?:apps/server/src/|apps/mcp/src/eval|scripts/|packages/agent-setup/|${SHARED})`),
  setup: /^(?:packages\/agent-setup\/|apps\/server\/src\/(?:agent-setup|setup-agents))/
}
const SURFACES = Object.keys(LOADS)
/** Ids and tokens differ on every run. */
const stable = (name) => name.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/staged\/[\w-]{40,}/g, 'staged/:id')
const { values: options } = parseArgs({
  options: { check: { type: 'boolean' }, surface: { type: 'string' }, out: { type: 'string' } }
})

async function child(surface) {
  const cases = []
  const { collect } = await import(`./surfaces/${surface}.mjs`)
  await collect((name, value) => cases.push([name, strings(value).filter((text) => HAN.test(text))]))
  writeFileSync(options.out, JSON.stringify(cases))
  process.exit(0)
}

const outputs = (surface) =>
  new Promise((resolve, reject) => {
    const out = join(scratch, `${surface}.json`)
    const run = start([fileURLToPath(import.meta.url), '--surface', surface, '--out', out], process.env, { script: true })
    run.stderr.pipe(process.stderr)
    run.once('exit', (code) =>
      code === 0 ? resolve(JSON.parse(readFileSync(out, 'utf8'))) : reject(new Error(`${surface} ended with ${code}`))
    )
  })

const place = ({ file, line }) => `${file}:${line}`
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

async function main() {
  const literals = allLiterals()
  const problems = literals.filter((literal) => !exitOf(literal)).map((literal) => `no class: ${place(literal)}`)
  // Never part of an output: developer scripts, and patterns that recognize input.
  const shipped = literals.filter((literal) => !['developer', 'matcher'].includes(exitOf(literal)?.kind))
  const seen = new Map()
  const listing = {}
  const totals = {}
  at('surfaces')
  await Promise.all(
    SURFACES.map(async (surface) => {
      const cases = await outputs(surface)
      const attribute = matcher(shipped.filter(({ file }) => LOADS[surface].test(file)))
      const rows = []
      for (const [name, texts] of cases) {
        const sources = new Set()
        for (const text of texts) {
          const { places, left } = attribute(text)
          if (left) problems.push(`no source: ${surface}, ${name}: ${left.slice(0, 200)}`)
          for (const { places: same } of places) sources.add(same.map(place).join(' = '))
          for (const literal of places.flatMap((entry) => entry.places)) {
            if (!seen.has(literal)) seen.set(literal, new Set())
            seen.get(literal).add(surface)
          }
        }
        if (sources.size > 0) rows.push([stable(name), [...sources].sort(byName)])
      }
      listing[surface] = Object.fromEntries(rows.sort((a, b) => byName(a[0], b[0])))
      totals[surface] = { outputs: cases.length, withChinese: rows.length }
    })
  )

  const exits = EXITS.map((entry) => {
    const exit = Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'where'))
    const own = literals.filter((literal) => exitOf(literal)?.id === exit.id)
    return {
      ...exit,
      texts: own.length,
      seenInRun: own.filter((literal) => seen.has(literal)).length,
      surfaces: [...new Set(own.flatMap((literal) => [...(seen.get(literal) ?? [])]))].sort(byName),
      places: own.map((literal) => ({
        at: place(literal),
        form: literal.form,
        seen: seen.has(literal),
        text: literal.parts.join('◇').replace(/\s+/g, ' ').trim().slice(0, 80)
      }))
    }
  })
  // The catalogs are rows without places: their 3,000 texts already stand next to the English ones.
  for (const exit of exits) if (exit.kind === 'localized') exit.places = exit.places.filter(({ seen: was }) => was)

  const table = { totals: Object.fromEntries(SURFACES.map((name) => [name, totals[name]])), exits, outputs: Object.fromEntries(SURFACES.map((name) => [name, listing[name]])) }
  // One line per place and per output, so a diff names the text that moved.
  const text = `${JSON.stringify(table, null, 1).replace(/\{\s+"at": ([^\n]*)\n\s+"form": ([^\n]*)\n\s+"seen": ([^\n]*)\n\s+"text": ([^\n]*)\n\s+\}/g, '{ "at": $1 "form": $2 "seen": $3 "text": $4 }')}\n`

  for (const surface of SURFACES) console.log(`${surface.padEnd(6)} outputs ${String(totals[surface].outputs).padStart(4)}, with Chinese ${totals[surface].withChinese}`)
  for (const exit of exits) console.log(`${exit.id.padEnd(28)} ${exit.kind.padEnd(10)} texts ${String(exit.texts).padStart(4)}, seen ${String(exit.seenInRun).padStart(4)}  ${exit.surfaces.join(' ')}`)
  console.log(`texts ${literals.length}, seen ${seen.size}, unexplained or without a class ${problems.length}`)
  if (problems.length > 0) {
    console.error(problems.slice(0, 20).join('\n'))
    process.exit(1)
  }
  const target = join(HERE, 'exits.json')
  if (options.check) {
    const old = readFileSync(target, 'utf8').split('\n')
    const now = text.split('\n')
    const known = new Set(old)
    const current = new Set(now)
    const changed = [...now.filter((line) => !known.has(line)).map((line) => `+ ${line}`), ...old.filter((line) => !current.has(line)).map((line) => `- ${line}`)]
    console.log(changed.length === 0 ? 'exits.json is current' : `exits.json differs:\n${changed.slice(0, 30).join('\n')}`)
    process.exit(changed.length === 0 ? 0 : 1)
  }
  writeFileSync(target, text)
  process.exit(0)
}

await (options.surface ? child(options.surface) : main())
