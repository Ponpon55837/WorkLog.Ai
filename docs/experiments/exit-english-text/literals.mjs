// Every fixed text in product sources that holds Han characters, read from the
// syntax tree so comments never count. This is the denominator: a run can only
// show the text its inputs reach, the tree shows all of it.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const ts = createRequire(join(ROOT, 'package.json'))('typescript')

export const HAN = /\p{Script=Han}/u
const SOURCE = /\.(?:[cm]?[jt]s|vue|json|html|sh|cmd|ps1|py)$/
const PRODUCT = /^(?:apps|packages|plugins|scripts)\//
// The documents MCP serves as resources, and the copies the plugin installs.
const DOCUMENT =
  /^(?:\.agents\/skills\/work-intelligence|\.agents\/skills\/worklog-report-writing|plugins)\/.*\.md$|^docs\/work-record-and-report-format\.md$/
const NOT_SHIPPED = /(?:^|\/)(?:tests?|bench|fixtures|node_modules|dist)\/|\.(?:test|spec)\./

export const isProductFile = (file) =>
  DOCUMENT.test(file) || (PRODUCT.test(file) && SOURCE.test(file) && !NOT_SHIPPED.test(file))

export function productFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 1 << 26 }).toString().split('\0').filter(isProductFile)
}

function fromScript(file, text, lineOffset = 0) {
  const kind = /\.tsx?$|\.mts$|\.vue$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const found = []
  const visit = (node) => {
    let value
    let form
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      value = [node.text]
      form = 'string'
    } else if (ts.isTemplateExpression(node)) {
      value = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)]
      form = 'template'
    } else if (ts.isRegularExpressionLiteral(node)) {
      value = [node.text]
      form = 'regex'
    }
    if (value?.some((part) => HAN.test(part))) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1 + lineOffset
      found.push({ file, line, form, parts: value.filter((part) => part !== '') })
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

function fromVue(file, text) {
  const found = []
  const script = /<script\b[^>]*>([\s\S]*?)<\/script>/g
  let template = text
  for (const match of text.matchAll(script)) {
    const start = match.index + match[0].indexOf('>') + 1
    found.push(...fromScript(file, match[1], text.slice(0, start).split('\n').length - 1))
    template = template.replace(match[0], match[0].replace(/[^\n]/g, ' '))
  }
  const visible = template
    .replace(/<!--[\s\S]*?-->/g, (part) => part.replace(/[^\n]/g, ' '))
    .replace(/<style\b[\s\S]*?<\/style>/g, (part) => part.replace(/[^\n]/g, ' '))
  return [...found, ...fromLines(file, visible, 'markup')]
}

// Shell, HTML and JSON have no tree here: whole-line comments are dropped (a Markdown "#" is a heading, not one).
function fromLines(file, text, form) {
  return text.split('\n').flatMap((content, index) =>
    HAN.test(content) && (form === 'document' || !/^\s*(?:#|\/\/|::|rem\b)/i.test(content))
      ? [{ file, line: index + 1, form, parts: [content.trim()] }]
      : []
  )
}

export function literalsOf(file, text) {
  if (!HAN.test(text)) return []
  if (file.endsWith('.vue')) return fromVue(file, text)
  if (/\.(?:[cm]?[jt]s)$/.test(file)) return fromScript(file, text)
  return fromLines(file, text, file.endsWith('.json') ? 'json' : file.endsWith('.md') ? 'document' : 'line')
}

export function allLiterals(files = productFiles()) {
  return files.flatMap((file) => literalsOf(file, readFileSync(join(ROOT, file), 'utf8')))
}
