// The built Web UI in a browser set to en-US: every page and tab over an empty database, then over a project with
// records, and the import dialog with files it must refuse. What a person can see or hear: text, titles, labels.
/* global document */
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { environment, folder, startServer, at } from '../world.mjs'
import { finalize, seed } from './rest.mjs'

export const PAGES = [
  '/dashboard', '/sessions', '/sessions/review', '/sessions/outstanding', '/reports', '/reports/overview', '/reports/work',
  '/reports/risks', '/reports/trends', '/reports/evidence', '/reports/raw', '/knowledge', '/knowledge/pages',
  '/knowledge/candidates', '/knowledge/review', '/graph', '/graph/timeline', '/graph/hotspots', '/projects',
  '/projects/backup', '/projects/backfill', '/projects/deletion-audit', '/system-status', '/usage'
]

const visible = () => {
  const said = [document.title, document.body.innerText]
  for (const element of document.querySelectorAll('[title],[aria-label],[placeholder],[alt]'))
    for (const name of ['title', 'aria-label', 'placeholder', 'alt']) said.push(element.getAttribute(name) ?? '')
  return said.filter(Boolean)
}

export async function collect(say, language = {}, { locale = 'en-US', only } = {}) {
  const { chromium } = createRequire('/')('playwright')
  const env = environment('web', language)
  folder('web/data')
  const root = folder('web/project')
  const server = await startServer(env)
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ locale })
    context.setDefaultTimeout(6_000)
    const walk = async (note, pages = PAGES) => {
      const queue = [...pages]
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          const page = await context.newPage()
          for (let path = queue.shift(); path; path = queue.shift()) {
            at(`page ${path}`)
            await page.goto(server.url + path)
            await page.locator('main h1, main h2').first().waitFor()
            // The event stream stays open, so the page is settled when no skeleton or spinner is left.
            await page.waitForFunction(() => !document.querySelector('.ui-skeleton, .ui-spinner'))
            say(`${path}: ${note}`, await page.evaluate(visible))
          }
          await page.close()
        })
      )
    }
    await walk('empty database', only)
    if (only) return
    const { store, project } = await seed(env, root)
    for (const [key, status] of [['one', 'passed'], ['two', 'failed'], ['three', 'not_run'], ['four', 'in_progress']])
      await finalize(server.url, root, key, { verification: { status, summary: 'x' } })
    const ids = store.listSessions({ limit: 10 }).items?.map((item) => item.id) ?? []
    await walk('records')
    await walk('records, project chosen', [
      ...PAGES.map((path) => `${path}?project=${project.id}`), `/sessions?session=${ids[0]}`, `/graph?project=${project.id}&node=session:${ids[0]}`
    ])
    store.close()

    const page = await context.newPage()
    const files = { 'text.json': 'plain text', 'other.json': '{"a":1}', 'newer.json': '{"format":"work-intelligence-export","formatVersion":999}' }
    for (const [name, text] of Object.entries(files)) {
      at(`import ${name}`)
      const path = join(folder('web/files'), name)
      writeFileSync(path, text)
      await page.goto(`${server.url}/projects/backup`)
      const answered = page.waitForResponse((answer) => answer.url().includes('/api/import'))
      await page.locator('[data-testid="project-import-dropzone"] input[type=file], input[type=file]').first().setInputFiles(path)
      await answered
      await page.waitForFunction(() => document.querySelector('[role=alert], .ui-flash--danger'))
      say(`import dialog: ${name}`, await page.evaluate(visible))
    }
  } finally {
    await browser.close()
    server.child.kill()
  }
}
