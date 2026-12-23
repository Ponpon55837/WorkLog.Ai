// Agent setup as `pnpm setup:agents` runs it without a terminal: preview, then homes that already hold other settings.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { environment, load, run } from '../world.mjs'

const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const json = JSON.stringify
const HOMES = {
  empty: () => {},
  'other registration': (home) => {
    put(join(home, '.claude.json'), json({ mcpServers: { 'work-intelligence': { command: 'other', args: ['x'] } } }))
    put(join(home, '.codex/config.toml'), '[mcp_servers.work-intelligence]\ncommand = "other"\nargs = ["x"]\n')
    put(join(home, '.agents/skills/work-intelligence/SKILL.md'), 'other\n')
  },
  'broken files': (home) => {
    put(join(home, '.claude.json'), '[]')
    put(join(home, '.claude/settings.json'), '{')
    put(join(home, '.codex/config.toml'), '= broken')
    put(join(home, '.work-intelligence-agent-setup.json'), '{')
  },
  'odd shapes': (home) => {
    put(join(home, '.claude.json'), json({ mcpServers: [] }))
    put(join(home, '.claude/settings.json'), json({ hooks: { Stop: {} } }))
    put(join(home, '.codex/config.toml'), 'mcp_servers = 1\n[features]\nhooks = false\n')
  },
  'plugin already on': (home) => {
    put(join(home, '.claude/settings.json'), json({ enabledPlugins: { 'work-intelligence@work-intelligence': true } }))
    put(join(home, '.codex/config.toml'), '[plugins."work-intelligence@work-intelligence"]\nenabled = true\n')
  }
}

export async function collect(say, language = {}) {
  const script = ['--no-warnings', 'apps/server/dist/setup-agents.js']
  await Promise.all(
    Object.entries(HOMES).map(async ([name, prepare], index) => {
      const env = environment(`setup-${index}`, language)
      prepare(env.HOME)
      for (const flag of [[], ['--uninstall'], ['--nonsense']]) {
        const answer = await run([...script, ...flag], env)
        say(`${name} ${flag.join(' ') || 'preview'}`, [answer.stdout, answer.stderr])
      }
    })
  )

  // The write path needs a terminal; its function takes the answer instead, against a private home.
  const { runAgentSetupCli } = await load('apps/server/dist/agent-setup.js')
  const { PRODUCT } = await import('../world.mjs')
  const env = environment('setup-write', language)
  const said = []
  const dependencies = (answer) => ({
    homeDirectory: env.HOME, repositoryRoot: PRODUCT, codexHomeDirectory: env.CODEX_HOME,
    claudeConfigDirectory: env.CLAUDE_CONFIG_DIR, print: (text) => said.push(text),
    confirm: (question) => (said.push(question), Promise.resolve(answer))
  })
  await runAgentSetupCli([], dependencies(false))
  await runAgentSetupCli([], dependencies(true))
  await runAgentSetupCli([], dependencies(true))
  put(join(env.HOME, '.agents/skills/work-intelligence/SKILL.md'), 'changed by hand\n')
  await runAgentSetupCli([], dependencies(true))
  await runAgentSetupCli(['--uninstall'], dependencies(true))
  say('write, repeat, hand edit, uninstall', said)
}
