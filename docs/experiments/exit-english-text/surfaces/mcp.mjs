// One MCP connection over stdio: what the protocol lists, then every operation with a wrong call, an unknown
// project, unknown ids, and one working life of a project from start record to report.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectMcp, environment, folder, load } from '../world.mjs'

const CONTRACT = 'work-intelligence://agent/tool-contracts'

export async function collect(say, language = {}) {
  const env = environment('mcp', language)
  folder('mcp/data')
  const root = folder('mcp/project')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], { cwd: root })
  git('init', '-q')
  writeFileSync(join(root, 'a.ts'), '1\n')
  git('add', '.')
  git('commit', '-qm', 'one')
  const storage = await load('packages/storage/dist/index.js')
  const store = new storage.WorkIntelligenceStore(env.WORK_INTELLIGENCE_DB)
  const project = store.addProject('Synthetic project', root)
  store.updateProject(project.id, { status: 'tracked' })

  const { client, log } = await connectMcp(env)
  say('initialize instructions', client.getInstructions())
  say('tools/list', await client.listTools())
  say('prompts/list', await client.listPrompts())
  say('prompts/get finalize-work', await client.getPrompt({ name: 'finalize-work' }))
  for (const period of [undefined, 'day', 'week', 'month', 'quarter', 'year', 'custom'])
    say(`prompts/get synthesize-report ${period ?? '(none)'}`, await client.getPrompt({
      name: 'synthesize-report', arguments: period ? { period } : {}
    }))
  const { resources } = await client.listResources()
  say('resources/list', resources)
  for (const { uri } of resources) say(`resources/read ${uri}`, await client.readResource({ uri }))
  const index = (await client.readResource({ uri: CONTRACT })).contents[0].text
  const operations = []
  let tool
  for (const line of index.split('\n')) {
    tool = /^## (work_\w+)/.exec(line)?.[1] ?? tool
    const operation = /^- (work_\w+)(?:: (.*))?$/.exec(line)
    if (operation) operations.push({ tool, name: operation[1], keys: operation[2]?.split(', ') ?? [] })
  }
  const toolOf = new Map(operations.map(({ name, tool: owner }) => [name, owner]))
  for (const { name } of operations)
    say(`contract ${name}`, await client.readResource({ uri: `${CONTRACT}/${name}` }))

  const call = async (name, args, note) => {
    const answer = await client
      .callTool({ name: toolOf.get(name), arguments: { operation: name, arguments: args } })
      .catch((error) => ({ error: error.message }))
    say(`call ${name}: ${note}`, answer)
    return answer.structuredContent ?? JSON.parse(answer.content?.[0]?.text.match(/^\s*{[\s\S]*$/)?.[0] ?? '{}')
  }
  const five = (more = {}) => ({
    outcomes: ['Done'], scope: ['a.ts'], decisions: ['Kept the format'], verification: ['Tests passed'], nextSteps: [], ...more
  })
  const VALUES = {
    projectRoot: root, sessionId: 'none', requestId: 'none', idempotencyKey: 'probe', slug: 'architecture', q: 'format',
    paths: ['a.ts'], from: 'none', to: 'nothing', title: 'T', summary: 'S.', workSummary: five(), changedFiles: ['a.ts'],
    verification: { status: 'passed', summary: 'ok' }, examinedItemIds: [], proposals: [], kind: 'fact', reference: 'r',
    source: '{}', formatVersion: 1, body: 'B', executiveSummary: 'E', highlights: [], risks: [], decisions: [],
    nextSteps: [], sourceSessionIds: ['none'], generatedByAgent: 'codex', promptVersion: 'report-synthesis-v4', verdicts: [],
    relatedSessionId: 'other', evidenceId: 'none', knowledgeId: 'none', updates: [], candidates: [], sourcePaths: ['a.ts']
  }
  const outside = folder('mcp/unregistered')
  for (const { name, keys } of operations) {
    const args = Object.fromEntries(keys.map((key) => [key, VALUES[key]]))
    await call(name, { unknownKey: 1 }, 'wrong arguments')
    if (name === 'work_finalize_session') continue
    await call(name, args, 'unknown ids')
    if (keys.includes('projectRoot')) await call(name, { ...args, projectRoot: outside }, 'unregistered project')
    else await call(name, { ...args, projectRoot: root }, 'with projectRoot')
  }

  const finalize = (key, more, note) => call('work_finalize_session', {
    projectRoot: root, idempotencyKey: key, title: `Work ${key}`, summary: `Finished ${key}.`, workSummary: five(),
    changedFiles: ['a.ts'], verification: { status: 'passed', summary: 'ok' }, ...more
  }, note)
  await finalize('one', { verification: { status: 'in_progress', summary: 'started' } }, 'start record')
  writeFileSync(join(root, 'a.ts'), '2\n')
  git('commit', '-qam', 'two')
  const one = await finalize('one', {
    verification: { status: 'passed', summary: 'ok, Windows not run' },
    workSummary: five({ nextSteps: ['PR pending merge', 'Test on Windows', 'Fix #12 later'] })
  }, 'complete the start record')
  await finalize('one', { summary: 'Other.' }, 'same key, other content')
  await finalize('two', {
    verification: { status: 'passed', summary: 'ok', gaps: ['Windows'] }
  }, 'gaps')
  await finalize('reversed', { startedAt: '2025-01-02T00:00:00Z', completedAt: '2025-01-01T00:00:00Z' }, 'reversed times')
  const two = await finalize('three', {
    verification: { status: 'failed', summary: 'a test failed' }, workSummary: five({ nextSteps: ['Fix #12'] })
  }, 'failed verification')
  await finalize('four', { verification: { status: 'not_run', summary: 'not run' }, changedFiles: [] }, 'not run')
  const [first, second] = store.listSessions({ limit: 10 }).items?.map((item) => item.id) ?? []
  const ids = [one.session?.id ?? first, two.session?.id ?? second]

  await call('work_get_context', { projectRoot: root, task: 'fix #12 in a.ts', paths: ['a.ts'] }, 'with records')
  await call('work_get_context', { projectRoot: root, task: 'nothing alike' }, 'other task')
  await call('work_recall', { q: 'format fix windows', projectRoot: root }, 'with records')
  for (const view of ['handoff', 'full', undefined])
    await call('work_get_session', { sessionId: ids[0], ...(view ? { view } : {}) }, `view ${view}`)
  await call('work_update_session_title', { sessionId: ids[0], title: 'Renamed' }, 'real Session')
  await call('work_update_session_metadata', { sessionId: ids[0], startedAt: '2025-01-01T00:00:00Z' }, 'real Session')
  await call('work_update_session_metadata', { sessionId: ids[0], startedAt: '2025-01-02T00:00:00Z' }, 'start again')
  await call('work_update_session_work_summary', { sessionId: ids[0], idempotencyKey: 'w', workSummary: five() }, 'real Session')
  await call('work_update_session_work_summary', { sessionId: ids[0], idempotencyKey: 'w', workSummary: five({ scope: ['b'] }) }, 'same key')
  await call('work_link_sessions', { sessionId: ids[0], relatedSessionId: ids[1] }, 'real Sessions')
  await call('work_get_session', { sessionId: ids[0], view: 'full' }, 'after the updates')

  await call('work_record_knowledge', { projectRoot: root, idempotencyKey: 'k', kind: 'pattern', title: 'Use tabs', body: 'Tabs.', sessionId: ids[0] }, 'real source')
  for (const slug of ['architecture', 'in-progress', 'pitfalls', 'custom-page'])
    await call('work_request_knowledge_page_update', { projectRoot: root, slug, title: 'Custom', question: 'What?' }, slug)
  const page = await call('work_get_knowledge_page_context', { projectRoot: root, slug: 'architecture' }, 'requested page')
  await call('work_save_knowledge_page', { projectRoot: root, slug: 'architecture', idempotencyKey: 'p', reviewToken: page.reviewToken, sections: [{ heading: 'A', content: 'insufficient data', sourceSessionIds: [] }] }, 'an English marker for no data')
  await call('work_save_knowledge_page', { projectRoot: root, slug: 'architecture', idempotencyKey: 'p', reviewToken: page.reviewToken, sections: [{ heading: 'A', content: 'Fact.', sourceSessionIds: [ids[0]] }] }, 'real source')
  await call('work_get_knowledge_page_context', { projectRoot: root, slug: 'architecture', reviewOnly: true }, 'review only')

  await call('work_get_graph', { projectRoot: root }, 'with records')
  await call('work_get_graph_path', { projectRoot: root, from: `session:${ids[0]}`, to: `session:${ids[1]}` }, 'linked')
  await call('work_get_graph_path', { projectRoot: root, from: ids[0], to: ids[1] }, 'linked, bare ids')
  for (const period of ['day', 'week', 'month', 'quarter', 'year']) {
    await call('work_get_report', { period, projectId: project.id }, period)
    await call('work_export_report', { period, projectId: project.id }, period)
  }
  await call('work_get_report', { from: '2001-01-01', to: '2001-01-02' }, 'empty period')
  await call('work_export_report', { from: '2001-01-01', to: '2001-01-02' }, 'empty period')
  const report = await call('work_request_report_synthesis', { period: 'week', idempotencyKey: 'r', projectRoot: root }, 'week')
  await call('work_request_report_synthesis', { period: 'day', idempotencyKey: 'r', projectRoot: root }, 'same key, other period')
  const requestId = report.request?.id ?? report.requestId ?? 'none'
  await call('work_get_report_context', { requestId }, 'real request')
  await call('work_cancel_report_synthesis', { requestId }, 'real request')
  await call('work_cancel_report_synthesis', { requestId }, 'cancelled twice')
  await call('work_get_report_context', { requestId }, 'cancelled request')
  const flows = [
    ['work_request_outstanding_cleanup', 'work_get_outstanding_cleanup_context'],
    ['work_request_agent_review', 'work_get_agent_review_context'],
    ['work_request_knowledge_candidates', 'work_get_knowledge_candidate_context'],
    ['work_request_metadata_backfill', 'work_get_metadata_backfill_context']
  ]
  for (const [ask, read] of flows) {
    const made = await call(ask, { projectRoot: root, idempotencyKey: ask }, 'with records')
    await call(read, { requestId: made.request?.id ?? made.requestId ?? 'none' }, 'real request')
    await call(ask, { projectRoot: root, idempotencyKey: ask }, 'asked again')
  }
  const backfill = await call('work_list_metadata_backfill_requests', {}, 'with records')
  const backfillId = backfill.items?.[0]?.id ?? 'none'
  await call('work_cancel_metadata_backfill', { requestId: backfillId }, 'real request')
  await call('work_get_metadata_backfill_context', { requestId: backfillId }, 'cancelled request')
  await call('work_void_session', { sessionId: ids[1], reason: 'wrong' }, 'real Session')
  await call('work_update_session_title', { sessionId: ids[1], title: 'X' }, 'voided Session')
  await call('work_resolve_outstanding_items', { sessionId: ids[1], resolvedItemIds: ['none'] }, 'voided Session')
  await call('work_resolve_outstanding_items', { sessionId: ids[0], resolvedItemIds: ['none'] }, 'unknown item')

  await client.close()
  say('stderr', log())
  store.close()

  const broken = environment('mcp-broken', { ...language, WORK_INTELLIGENCE_DB: join(root, 'a.ts') })
  await connectMcp(broken).then(
    async (other) => {
      const tools = other.client
      say('unreadable database', await tools
        .callTool({ name: 'work_read', arguments: { operation: 'work_list_sessions', arguments: {} } })
        .catch((error) => error.message))
      await tools.close()
      say('unreadable database stderr', other.log())
    },
    (error) => say('unreadable database', error.message)
  )
}
