import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultDirectory = fileURLToPath(new URL('../dist', import.meta.url))
const directory = path.resolve(process.argv[2] ?? defaultDirectory)
const textExtensions = new Set(['.css', '.html', '.js', '.json', '.map', '.mjs', '.svg', '.txt', '.webmanifest', '.xml', ''])

const forbiddenMarkers = [
  ['synthetic survey screenshot fixture', /browser-compat-synthetic-store|sb_publishable_browser_compat_fixture/],
  ['test authentication', /e2e-owner-access-token|owner@example\.test|e2ePasswordRecovery/],
  ['test Turnstile bypass', /e2e-turnstile-token/],
  ['synthetic store and review fixtures', /midori-cafe-e2e|aoba-cafe-e2e|analyst@example\.test|クチトルZero E2E|希望を丁寧に聞いてもらえたので安心できました/],
  ['synthetic survey revision fixture', /テスト店舗アンケート|保存した設問が公開画面へ反映されています/],
  ['development-only MEO workspace chunk', /\b(?:P[01]WorkspacePages|MeoWorkspace)-[\w-]+\.(?:js|css)\b/],
]

async function verify() {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
    .sort()
  if (!files.includes('index.html') || !files.some((file) => file.startsWith(`assets${path.sep}`) && file.endsWith('.js'))) {
    throw new Error('Expected a production index.html and JavaScript assets. Run pnpm build first.')
  }

  const findings = []
  for (const file of files) {
    const content = textExtensions.has(path.extname(file))
      ? await readFile(path.join(directory, file), 'utf8')
      : ''
    for (const [label, pattern] of forbiddenMarkers) {
      if (pattern.test(file) || pattern.test(content)) findings.push(`${file}: ${label}`)
    }
  }

  if (findings.length > 0) {
    throw new Error(`Production bundle contains development-only artifacts:\n${findings.join('\n')}`)
  }
  console.log('Production fixture check passed')
}

verify().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
