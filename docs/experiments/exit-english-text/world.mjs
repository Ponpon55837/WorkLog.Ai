// A fresh machine with an English user: private home, new database, LANG=en_US.UTF-8. Every name written here is
// ASCII, so each Han character that comes back is the product's own fixed text and needs no judgement.
/* global clearTimeout, fetch, setTimeout */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import { ROOT } from './literals.mjs'

export const PRODUCT = process.env.WI_PRODUCT_ROOT ?? ROOT
export const load = (path) => import(pathToFileURL(join(PRODUCT, path)).href)
export const productRequire = (path) => createRequire(join(PRODUCT, path))

// A script of this folder is asked to stop, so it can stop its own children and remove its files; a product process has
// nothing to clean outside the scratch folder and is killed.
const children = new Map()
export const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'wi-exit-english-')))
process.on('exit', () => {
  for (const [child, signal] of children) child.kill(signal)
  rmSync(scratch, { recursive: true, force: true })
})

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(1))

let step = '(start)'
export const at = (name) => (step = name)
setTimeout(() => {
  console.error(`stopped after 55 s at step "${step}"`)
  process.exit(2)
}, 55_000).unref()

export function folder(name) {
  const path = join(scratch, name)
  mkdirSync(path, { recursive: true })
  return path
}

/** Only PATH is inherited: no language, location or Agent setting of this machine reaches the product. */
export function environment(name, extra = {}) {
  const home = folder(name)
  return {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: folder(`${name}/tmp`),
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, '.work-intelligence'),
    WORK_INTELLIGENCE_DB: join(home, 'data', 'work-intelligence.sqlite'),
    LANG: 'en_US.UTF-8',
    ...extra
  }
}

export function start(args, env, options = {}) {
  const child = spawn(process.execPath, args, { env, cwd: options.cwd ?? PRODUCT, stdio: 'pipe' })
  children.set(child, options.script ? 'SIGTERM' : 'SIGKILL')
  child.once('exit', () => children.delete(child))
  return child
}

/** Runs one node command to its end; 20 s at most. */
export function run(args, env, { input = '', cwd } = {}) {
  at(args.slice(0, 4).join(' '))
  return new Promise((resolve, reject) => {
    const child = start(args, env, { cwd })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text))
    child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`no end after 20 s: ${args.join(' ')}`))
    }, 20_000)
    child.once('close', (status) => {
      clearTimeout(timer)
      resolve({ stdout, stderr, status })
    })
  })
}

export const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

export async function startServer(env) {
  const port = await freePort()
  const web = join(PRODUCT, 'apps/web/dist')
  const child = start(['--no-warnings', 'apps/server/dist/index.js'], {
    ...env,
    WORK_INTELLIGENCE_PORT: String(port),
    WORK_INTELLIGENCE_WEB_DIST: process.env.WI_WEB_DIST ?? web
  })
  let log = ''
  child.stdout.on('data', (text) => (log += text))
  child.stderr.on('data', (text) => (log += text))
  const url = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 15_000
  at('wait for the server')
  while (Date.now() < deadline) {
    const ready = await fetch(`${url}/api/health`).then((answer) => answer.ok).catch(() => false)
    if (ready) return { url, port, child, log: () => log }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`the server did not answer in 15 s: ${log}`)
}

export async function connectMcp(env) {
  const sdk = productRequire('apps/mcp/package.json')
  const esm = (name) => import(pathToFileURL(sdk.resolve(name).replace('/cjs/', '/esm/')).href)
  const { Client } = await esm('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await esm('@modelcontextprotocol/sdk/client/stdio.js')
  const client = new Client({ name: 'synthetic-agent', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(PRODUCT, 'apps/mcp/dist/index.js')],
    env,
    stderr: 'pipe'
  })
  let log = ''
  transport.stderr?.on('data', (text) => (log += text))
  at('connect MCP')
  await client.connect(transport)
  return { client, log: () => log }
}

/** Every string in a value, JSON inside a string included, so nothing is matched through its escapes. */
export function strings(value) {
  if (typeof value === 'string') {
    if (/^\s*[[{]/.test(value)) {
      try {
        return strings(JSON.parse(value))
      } catch {
        // Not JSON: the text itself.
      }
    }
    return [value]
  }
  if (Array.isArray(value)) return value.flatMap(strings)
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => [key, ...strings(item)])
  return []
}
