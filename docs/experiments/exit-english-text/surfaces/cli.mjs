// Every command and subcommand: its help, a wrong call, and what it says over an empty, a used and a broken database.
/* global fetch, setTimeout */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { environment, folder, load, run, start, freePort, scratch } from '../world.mjs'

const CLI = 'apps/server/dist/cli.js'
const DATABASE = ['maintain', 'repair-instants', 'redact', 'backup', 'backups', 'export', 'import', 'restore']

export async function collect(say, language = {}) {
  const jobs = []
  const queue = (name, args, env, options) => jobs.push([name, args, env, options])
  const machine = (name) => {
    const env = environment(name, language)
    folder(`${name}/data`)
    return env
  }

  const empty = machine('cli-empty')
  queue('cli --help', [CLI, '--help'], empty)
  queue('cli (nothing)', [CLI], empty)
  queue('cli unknown', [CLI, 'nonsense'], empty)
  for (const command of [...DATABASE, 'track', 'usage']) {
    queue(`${command} --help`, [CLI, command, '--help'], empty)
    queue(`${command} --nonsense`, [CLI, command, '--nonsense'], empty)
    queue(`${command} empty option value`, [CLI, command, '--project', '--x'], empty)
  }
  for (const command of ['maintain', 'redact', 'backups', 'import', 'restore', 'export'])
    queue(`${command} without a database`, [CLI, command], machine(`cli-none-${command}`))
  queue('track missing folder', [CLI, 'track', join(scratch, 'nowhere')], empty)
  queue('track preview', [CLI, 'track', folder('cli-folder')], machine('cli-track'))
  queue('usage unknown project', [CLI, 'usage', '--project', 'none'], empty)
  queue('usage bad time', [CLI, 'usage', '--since', 'yesterday'], empty)
  queue('usage two formats', [CLI, 'usage', '--json', '--for-agent'], empty)

  // One database that holds a project, used by one command after the other.
  const used = machine('cli-used')
  const files = folder('cli-files')
  const project = folder('cli-project')
  const chain = [
    ['track --yes', ['track', project, '--name', 'Synthetic project', '--yes']],
    ['track again', ['track', project, '--yes']],
    ['track overlapping', ['track', folder('cli-project/inner')]],
    ['backup', ['backup']],
    ['backups', ['backups']],
    ['backups --delete unknown', ['backups', '--delete', 'none.sqlite']],
    ['maintain', ['maintain']],
    ['redact --dry-run', ['redact', '--dry-run']],
    ['redact --private-blocks', ['redact', '--private-blocks', '--all']],
    ['redact --private-blocks no range', ['redact', '--private-blocks']],
    ['redact --apply', ['redact', '--apply']],
    ['repair-instants', ['repair-instants']],
    ['repair-instants wrong pair', ['repair-instants', '--as=x']],
    ['export file', ['export', join(files, 'all.sqlite')]],
    ['export --all', ['export', '--all', '--out', join(files, 'all.json')]],
    ['export unknown project', ['export', '--project', 'none']],
    ['export --project', ['export', '--project', 'Synthetic project', '--out', join(files, 'one.json')]],
    ['import preview', ['import', join(files, 'all.json'), '--dry-run']],
    ['import', ['import', join(files, 'all.json')]],
    ['import missing file', ['import', join(files, 'none.json')]],
    ['import not JSON', ['import', join(files, 'text.json')]],
    ['import wrong JSON', ['import', join(files, 'wrong.json')]],
    ['import wrong strategy', ['import', join(files, 'all.json'), '--strategy', 'x']],
    ['restore missing file', ['restore', join(files, 'none.sqlite')]],
    ['restore not a database', ['restore', join(files, 'text.json')]],
    ['restore', ['restore', join(files, 'all.sqlite')]]
  ]
  writeFileSync(join(files, 'text.json'), 'plain text')
  writeFileSync(join(files, 'wrong.json'), '{"format":"x"}')
  const sequence = async () => {
    for (const [name, args] of chain) {
      const answer = await run(['--no-warnings', CLI, ...args], used)
      say(name, [answer.stdout, answer.stderr])
    }
    for (const args of [['usage'], ['usage', '--all'], ['usage', '--for-agent'], ['usage', '--json']]) {
      const answer = await run(['--no-warnings', CLI, ...args], used)
      say(args.join(' '), [answer.stdout, answer.stderr])
    }
  }

  const broken = machine('cli-broken')
  writeFileSync(broken.WORK_INTELLIGENCE_DB, 'not a database, only text'.repeat(200))
  for (const command of ['maintain', 'redact', 'backup', 'export', 'repair-instants'])
    queue(`${command} on a broken file`, ['--no-warnings', CLI, command], broken)
  queue('server on a broken file', ['--no-warnings', 'apps/server/dist/index.js'], broken)
  queue('doctor on a new machine', ['--no-warnings', 'apps/server/dist/doctor.js'], machine('cli-doctor'))
  queue('doctor on a broken file', ['--no-warnings', 'apps/server/dist/doctor.js'], broken)

  // `install` and `uninstall` stop at the preview without a terminal; `restart` finds no service in a private home.
  for (const command of ['status', 'install', 'restart', 'uninstall', 'nonsense'])
    queue(`service ${command}`, ['--no-warnings', 'apps/server/dist/service-cli.js', command], machine(`service-${command}`))
  for (const flag of ['--help', '--nonsense', '']) {
    const args = ['--no-warnings', 'apps/mcp/dist/eval-recall.js', ...(flag ? [flag] : [])]
    queue(`eval-recall ${flag || '(nothing)'}`, args, empty)
  }
  queue('eval-recall wrong file', ['--no-warnings', 'apps/mcp/dist/eval-recall.js', join(files, 'wrong.json')], empty)
  queue('bootstrap --help', ['scripts/bootstrap.mjs', '--help'], empty)
  queue('bootstrap --nonsense', ['scripts/bootstrap.mjs', '--nonsense'], empty)

  const port = await freePort()
  const { createServer } = await import('node:net')
  const holder = createServer()
  await new Promise((resolve) => holder.listen(port, '127.0.0.1', resolve))
  queue('start on a used port', ['--no-warnings', 'scripts/start.mjs'], {
    ...machine('cli-port'), WORK_INTELLIGENCE_PORT: String(port)
  })

  const workers = Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [name, args, env, options] = job
      const answer = await run(args, env, options)
      say(name, [answer.stdout, answer.stderr])
    }
  })
  await Promise.all([sequence(), ...workers])
  holder.close()

  const { runStandaloneCli } = await load('apps/server/dist/standalone-cli.js')
  for (const args of [['--help'], ['nonsense'], ['check', 'x'], ['--version', 'x'], ['db', 'x']]) {
    const said = []
    const never = () => Promise.reject(new Error('refused'))
    await runStandaloneCli(args, {
      log: (text) => said.push(text), error: (text) => said.push(text), database: never, check: never, start: never,
      startDesktop: never, mcp: never, trackUsage: never
    })
    say(`standalone ${args.join(' ')}`, said)
  }

  // A database another process holds: what `maintain` says about who holds it.
  const busy = machine('cli-busy')
  const child = start(['--no-warnings', 'apps/server/dist/index.js'], { ...busy, WORK_INTELLIGENCE_PORT: String(port) })
  let output = ''
  child.stdout.on('data', (text) => (output += text))
  child.stderr.on('data', (text) => (output += text))
  for (let tries = 0; tries < 100; tries += 1) {
    if (await fetch(`http://127.0.0.1:${port}/api/health`).then((answer) => answer.ok, () => false)) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const held = await run(['--no-warnings', CLI, 'maintain'], { ...busy, WORK_INTELLIGENCE_PORT: String(port) })
  say('maintain while the server runs', [held.stdout, held.stderr, output])
  child.kill()
}
