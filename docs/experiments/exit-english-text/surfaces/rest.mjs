// Every route the server registers: a wrong body, unknown ids, then the reads and writes the Web UI makes over a
// project with records. Accept-Language is en-US on every request, as a browser of an English user sends it.
/* global AbortSignal, fetch */
import { join } from 'node:path'
import { environment, folder, load, startServer } from '../world.mjs'

export async function seed(env, root) {
  const storage = await load('packages/storage/dist/index.js')
  const store = new storage.WorkIntelligenceStore(env.WORK_INTELLIGENCE_DB)
  const project = store.addProject('Synthetic project', root)
  store.updateProject(project.id, { status: 'tracked' })
  return { store, project }
}

const five = { outcomes: ['Done'], scope: ['a.ts'], decisions: ['Kept'], verification: ['Passed'], nextSteps: ['Later'] }

export async function finalize(url, root, key, more = {}) {
  const answer = await fetch(`${url}/api/work/finalize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      projectRoot: root, idempotencyKey: key, title: `Work ${key}`, summary: `Finished ${key}.`, workSummary: five,
      changedFiles: ['a.ts', 'b.ts'], verification: { status: 'passed', summary: 'ok' }, ...more
    })
  })
  return { status: answer.status, body: await answer.json() }
}

export async function collect(say, language = {}) {
  const env = environment('rest', language)
  folder('rest/data')
  const root = folder('rest/project')
  const { store, project } = await seed(env, root)
  store.close()
  const server = await startServer(env)
  const ask = async (method, path, body, note, headers = {}) => {
    const answer = await fetch(server.url + path, {
      method,
      headers: { 'accept-language': 'en-US,en;q=0.9', 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      signal: AbortSignal.timeout(8_000)
    }).catch((error) => ({ status: 0, text: () => error.message }))
    // The database itself is the user's file, not a text of the product.
    if (answer.headers?.get('content-type')?.includes('sqlite')) return {}
    const text = await answer.text()
    say(`${method} ${path.replace(project.id, ':projectId')}: ${note} (${answer.status})`, text)
    try {
      return JSON.parse(text)
    } catch {
      return {}
    }
  }

  const { apiRoutes } = await load('apps/server/dist/routes/index.js')
  // The picker opens a window of the system and the event stream never ends.
  const skipped = new Set(['/api/events', '/api/system/pick-folder'])
  const sweep = async (note) => {
    for (const { method, pattern } of apiRoutes) {
      if (skipped.has(pattern)) continue
      const path = pattern.replace(/:\w+\*?/g, 'none')
      if (method === 'GET') {
        await ask(method, path, undefined, note)
        await ask(method, `${path}?projectId=none&cursor=x&period=x&limit=x`, undefined, `${note}, wrong query`)
      } else {
        await ask(method, path, {}, `${note}, empty body`)
        await ask(method, path, { unknownKey: 1, projectId: 'none' }, `${note}, wrong body`)
      }
    }
  }
  await sweep('empty database')

  const one = await finalize(server.url, root, 'one', { verification: { status: 'in_progress', summary: 'x' } })
  say('POST /api/work/finalize start record', one)
  for (const [key, status] of [['two', 'passed'], ['three', 'failed'], ['four', 'not_run']])
    say(`POST /api/work/finalize ${status}`, await finalize(server.url, root, key, { verification: { status, summary: 'x', ...(status === 'passed' ? { gaps: ['Windows'] } : {}) } }))
  say('POST /api/work/finalize same key', await finalize(server.url, root, 'two', { summary: 'Other.' }))

  const id = project.id
  const listed = await ask('GET', `/api/sessions?projectId=${id}`, undefined, 'records')
  const [a, b] = (listed.items ?? listed.sessions ?? []).map((session) => session.id)
  await ask('GET', `/api/sessions/${a}`, undefined, 'record')
  for (const period of ['day', 'week', 'month', 'quarter', 'year']) {
    await ask('GET', `/api/reports?period=${period}`, undefined, 'records')
    await ask('GET', `/api/reports/export?period=${period}&projectId=${id}`, undefined, 'records')
  }
  await ask('GET', '/api/reports?period=custom&from=2001-01-01&to=2001-01-02', undefined, 'empty period')
  await ask('GET', `/api/graph?projectId=${id}`, undefined, 'records')
  await ask('GET', `/api/graph/path?from=session:${a}&to=session:${b}`, undefined, 'linked by files')
  await ask('GET', `/api/graph/path?from=session:${a}&to=session:none`, undefined, 'unknown node')
  await ask('GET', '/api/insights/hotspots', undefined, 'records')
  await ask('GET', '/api/dashboard', undefined, 'records')
  await ask('GET', '/api/system/status', undefined, 'records')
  const made = await ask('POST', '/api/reports/synthesis-requests', { period: 'week', idempotencyKey: 'x' }, 'week')
  const request = made.request?.id ?? 'none'
  for (const action of ['cancel', 'cancel', 'retry'])
    await ask('POST', `/api/reports/synthesis-requests/${request}/${action}`, {}, 'real request')
  for (const path of ['agent-review-requests', 'knowledge/candidate-requests', 'backfill/metadata-requests', 'outstanding-cleanup/requests'])
    for (const note of ['first', 'again'])
      await ask('POST', `/api/${path}`, { projectId: id, projectRoot: root, idempotencyKey: 'y' }, note)
  for (const slug of ['architecture', 'in-progress', 'pitfalls'])
    await ask('POST', '/api/knowledge-pages/update-requests', { projectId: id, slug }, slug)
  await ask('GET', `/api/knowledge-pages?projectId=${id}`, undefined, 'requested pages')
  await ask('POST', '/api/usage/scan', { projectIds: [id] }, 'tracked project')
  await ask('POST', '/api/usage/scan', { projectIds: [] }, 'nothing chosen')
  await ask('POST', '/api/usage/scan', { projectIds: [], folders: ['relative'] }, 'relative folder')
  await ask('POST', '/api/usage/scan', { projectIds: [id], since: '2030-01-02T00:00:00Z', until: '2030-01-01T00:00:00Z' }, 'reversed times')
  await ask('PATCH', `/api/projects/${id}/location`, { rootPath: join(root, 'none') }, 'missing folder')
  await ask('PATCH', `/api/projects/${id}/location`, { rootPath: folder('rest') }, 'wider folder')
  await ask('PATCH', `/api/projects/${id}/git-source`, { gitSource: root }, 'not a checkout')
  await ask('PATCH', `/api/sessions/${b}/title`, { title: 'Renamed' }, 'record')
  await ask('PATCH', `/api/sessions/${b}/void`, { voided: true, reason: 'wrong' }, 'record')
  await ask('PATCH', `/api/sessions/${b}/title`, { title: 'Again' }, 'voided record')
  await ask('GET', `/api/sessions/${b}`, undefined, 'after the updates')

  const exported = await ask('POST', '/api/export', { scope: 'all' }, 'all projects')
  const files = {
    'not JSON': 'plain text',
    'other JSON': { a: 1 },
    'a newer format': { ...exported, formatVersion: 999 },
    'a broken row': { ...exported, tables: { ...exported.tables, sessions: [{ id: 1 }] } },
    'an orphan row': { ...exported, tables: { ...exported.tables, projects: [] } },
    'the same data': exported
  }
  for (const [note, file] of Object.entries(files)) {
    for (const path of ['/api/import/preview', '/api/import']) await ask('POST', path, { bundle: file }, note)
    const staged = await ask('POST', '/api/import/staged', file, note)
    await ask('POST', `/api/import/staged/${staged.stagingId ?? 'none'}/preview`, { strategy: 'merge' }, note)
  }
  await ask('DELETE', '/api/backups/none.sqlite', { confirm: true, fileName: 'none.sqlite' }, 'unknown backup')
  await ask('POST', '/api/projects', 'broken', 'broken JSON')
  await ask('POST', '/api/projects', '{}', 'form', { 'content-type': 'text/plain' })
  await ask('GET', '/api/health', undefined, 'other origin', { origin: 'http://example.com' })
  await sweep('after the writes')
  say('server log', server.log())
  server.child.kill()
}
