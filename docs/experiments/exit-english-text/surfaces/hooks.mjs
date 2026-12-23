// Every event of both reminders, each started the way an Agent starts it: a process, JSON on stdin.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { environment, folder, load, run } from '../world.mjs'

export async function collect(say, language = {}, home = 'hooks') {
  const env = environment(home, language)
  folder(`${home}/data`)
  const project = folder(`${home}/project`)
  const { WorkIntelligenceStore } = await load('packages/storage/dist/index.js')
  const store = new WorkIntelligenceStore(env.WORK_INTELLIGENCE_DB)
  const { id } = store.addProject('Synthetic project', project)
  store.updateProject(id, { status: 'tracked' })
  store.close()

  const transcript = join(project, '../transcript.jsonl')
  const edits = Array.from({ length: 32 }, (_, index) => ({
    type: 'assistant',
    message: {
      content: [{ type: 'tool_use', name: 'Edit', input: { file_path: join(project, 'src', `file-${index}.ts`) } }]
    }
  }))
  const lines = [{ type: 'user', timestamp: '2030-01-01T08:00:00.000Z', message: { content: 'task' } }, ...edits]
  writeFileSync(transcript, lines.map((line) => JSON.stringify(line)).join('\n'))

  const save = {
    tool_name: 'mcp__work-intelligence__work_write_idempotent',
    tool_input: { operation: 'work_finalize_session', arguments: { changedFiles: ['src/file-0.ts'] } }
  }
  const events = [
    ['UserPromptSubmit', { prompt: 'task' }],
    ['PostToolUse', { tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: src/file-0.ts\n@@\n-1\n+2\n*** End Patch' } }],
    ['PreToolUse', save],
    ['PreCompact', { trigger: 'auto' }],
    ['SessionStart', { source: 'compact' }],
    ['Stop', {}]
  ]
  mkdirSync(join(project, 'src'), { recursive: true })
  writeFileSync(join(project, 'src/file-0.ts'), '2\n')
  const runs = async (agent, script) => {
    for (const [event, more] of events) {
      const input = { session_id: `${agent}-1`, cwd: project, transcript_path: transcript, hook_event_name: event }
      const answer = await run([join('apps/mcp/dist', script)], env, { input: JSON.stringify({ ...input, ...more }) })
      say(`${agent} ${event}`, [answer.stdout, answer.stderr])
    }
  }
  await Promise.all([runs('claude', 'finalize-reminder.js'), runs('codex', 'codex-finalize-reminder.js')])

  const { hookResponseForUnsupportedNode } = await load('plugins/work-intelligence/scripts/node-range.mjs')
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreCompact', 'Stop']) {
    const answer = hookResponseForUnsupportedNode('>=24', JSON.stringify({ hook_event_name: event }), '20.0.0')
    say(`old Node ${event}`, answer.response ?? '')
  }
}
