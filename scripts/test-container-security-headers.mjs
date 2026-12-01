import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'

const [image, expectedSha] = process.argv.slice(2)
assert.ok(image && (expectedSha === undefined || /^[0-9a-f]{40}$/.test(expectedSha)),
  'Usage: node scripts/test-container-security-headers.mjs IMAGE [BUILD_SHA]')

const template = await readFile(new URL('../config/_headers.template', import.meta.url), 'utf8')
const [globalBlock] = template.trim().split(/\r?\n\r?\n/)
const runtimePrefix = 'window.__KUCHITORU_RUNTIME_CONFIG__ = '
const fixtureKey = 'sb_publishable_ci_fixture"\\\n\u2028'

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim()
}

function containerLogs(id) {
  const { stdout, stderr } = spawnSync('docker', ['logs', id], { encoding: 'utf8' })
  return stdout + stderr
}

async function withContainer(environment, verify) {
  const args = Object.entries(environment).flatMap(([name, value]) => ['--env', `${name}=${value}`])
  const id = docker('run', '--detach', expectedSha === undefined ? '--pull=missing' : '--pull=never',
    '--publish', '127.0.0.1::8080', ...args, image)
  try {
    await verify(id)
  } catch (error) {
    console.error(containerLogs(id))
    throw error
  } finally {
    docker('rm', '--force', id)
  }
}

function request(base, route) {
  return fetch(new URL(route, base), { redirect: 'error', signal: AbortSignal.timeout(2000) })
}

async function waitForHttp(id) {
  const base = `http://${docker('port', id, '8080/tcp')}`
  for (let attempt = 0; attempt < 80; attempt++) {
    const health = await request(base, '/healthz').catch(() => null)
    if (health?.ok) return base
    if (docker('inspect', '--format', '{{.State.Status}}', id) === 'exited') break
    await setTimeout(250)
  }
  throw new Error('Container did not answer /healthz')
}

async function verifyReleaseFiles(base) {
  const metadata = await request(base, '/_deployment.json')
  assert.equal(metadata.status, 200, '/_deployment.json')
  const { buildSha, releaseChannel } = await metadata.json()
  assert.equal(buildSha, expectedSha, 'The container must serve the expected build SHA')
  assert.equal(releaseChannel, 'production', 'The container must report the production release channel')

  const demo = await request(base, '/demo/index.html')
  assert.equal(demo.status, 200, '/demo/index.html')
  const expectedDemo = await readFile(new URL('../public/demo/index.html', import.meta.url))
  const servedDemo = Buffer.from(await demo.arrayBuffer())
  assert.ok(servedDemo.equals(expectedDemo), 'The served demo must match public/demo/index.html byte for byte')
  console.log('Container build SHA, production channel, and demo bytes verified')
}

function expectedHeaders(html, { appOrigin, supabaseUrl }) {
  const scripts = [...html.matchAll(/<script(?=\s|>)([^>]*)>([^]*?)<\/script\s*>/gi)]
  assert.ok(scripts.some(([, attrs]) => /\bsrc=["']\/runtime-config\.js["']/i.test(attrs)))
  const hashes = scripts.filter(([, attrs]) => !/\ssrc\s*=/i.test(attrs)).map(([, , source]) => {
    const digest = createHash('sha256').update(source.replace(/\r\n?/g, '\n')).digest('base64')
    return `'sha256-${digest}'`
  })
  assert.ok(hashes.length > 0, 'Expected at least one inline script in served index.html')
  return globalBlock
    .replaceAll('__INLINE_SCRIPT_HASHES__', hashes.join(' '))
    .replaceAll(' __APP_ORIGIN__', appOrigin ? ` ${appOrigin}` : '')
    .replaceAll(' __SUPABASE_ORIGIN__', supabaseUrl ? ` ${supabaseUrl}` : '')
    .split(/\r?\n/).slice(1).map((line) => {
      const header = line.trim()
      const separator = header.indexOf(': ')
      assert.ok(separator > 0, 'Expected a header name and value in the canonical policy')
      return [header.slice(0, separator), header.slice(separator + 2)]
    })
}

async function verifyServing(id, config, policyOrigins = config) {
  const base = await waitForHttp(id)
  const landing = await request(base, '/')
  const html = await landing.text()
  const policy = expectedHeaders(html, policyOrigins)
  const htmlWithTagWhitespace = html.replace(/<\/script\s*>/gi, '</script >')
  assert.deepEqual(expectedHeaders(htmlWithTagWhitespace, policyOrigins), policy)
  const assetPath = html.match(/<script\b[^>]*\ssrc=["'](\/assets\/[^"']+)["']/i)?.[1]
  assert.ok(assetPath, 'Expected a JavaScript asset in served index.html')

  const pages = [
    ['/', 200, ['no-cache']],
    ['/dashboard/welcome', 200, ['no-cache']],
    ['/runtime-config.js', 200, ['no-store']],
    ['/sw.js', 200, ['no-cache']],
    ['/manifest.webmanifest', 200, ['no-cache']],
    [assetPath, 200, ['max-age=31536000', 'public', 'immutable']],
    ['/assets/kuchitoru-smoke-missing.js', 404, []],
  ]
  for (const [route, status, cache] of pages) {
    const response = route === '/' ? landing : await request(base, route)
    assert.equal(response.status, status, route)
    for (const [name, value] of policy) {
      assert.equal(response.headers.get(name), value, `${route}: ${name}`)
    }
    const cacheControl = response.headers.get('cache-control')
    assert.deepEqual(cacheControl?.split(',').map((value) => value.trim()).sort() ?? [], cache.sort(), route)
    if (route === '/dashboard/welcome') assert.equal(await response.text(), html)
    else if (route === '/runtime-config.js') {
      const runtime = await response.text()
      assert.ok(runtime.startsWith(runtimePrefix) && runtime.endsWith(';\n'))
      assert.deepEqual(JSON.parse(runtime.slice(runtimePrefix.length, -2)), config)
    } else if (route !== '/') await response.body?.cancel()
  }
  return base
}

await withContainer({}, async (id) => {
  const base = await verifyServing(id, {
    appOrigin: 'https://community.example.invalid',
    supabaseUrl: 'https://project.example.invalid',
  })
  if (expectedSha !== undefined) await verifyReleaseFiles(base)
})
await withContainer({
  KUCHITORU_APP_ORIGIN: 'http://localhost:3000',
  KUCHITORU_SUPABASE_URL: 'http://localhost:8000',
  KUCHITORU_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_ci_fixture',
  KUCHITORU_TURNSTILE_SITE_KEY: '',
}, (id) => verifyServing(id, {
  appOrigin: 'http://localhost:3000',
  supabaseUrl: 'http://localhost:8000',
  supabasePublishableKey: 'sb_publishable_ci_fixture',
  turnstileSiteKey: '',
}))
await withContainer({
  KUCHITORU_APP_ORIGIN: 'HTTPS://COMMUNITY.DEPLOYMENT.INVALID:443/',
  KUCHITORU_SUPABASE_URL: 'https://supabase.deployment.invalid:8443/',
  KUCHITORU_SUPABASE_PUBLISHABLE_KEY: fixtureKey,
  KUCHITORU_TURNSTILE_SITE_KEY: 'turnstile_ci_fixture',
}, (id) => verifyServing(id, {
  appOrigin: 'https://community.deployment.invalid',
  supabaseUrl: 'https://supabase.deployment.invalid:8443',
  supabasePublishableKey: fixtureKey,
  turnstileSiteKey: 'turnstile_ci_fixture',
}))

await withContainer({
  KUCHITORU_APP_ORIGIN: 'http://localhost:3000',
  KUCHITORU_SUPABASE_URL: 'http://127.0.0.1:8000',
}, (id) => verifyServing(id, {
  appOrigin: 'http://localhost:3000',
  supabaseUrl: 'http://127.0.0.1:8000',
}))
await withContainer({
  KUCHITORU_APP_ORIGIN: 'http://[::1]:3000',
  KUCHITORU_SUPABASE_URL: 'http://[0:0:0:0:0:0:0:1]:3000/',
}, (id) => verifyServing(id, {
  appOrigin: 'http://[::1]:3000',
  supabaseUrl: 'http://[0:0:0:0:0:0:0:1]:3000',
}, {
  appOrigin: '',
  supabaseUrl: '',
}))

const invalidOrigin = 'must be an HTTPS origin'
const unsupportedIp = 'Use a DNS hostname or a same-origin reverse proxy.'
for (const [variable, value, diagnostic] of [
  ['KUCHITORU_APP_ORIGIN', 'http://community.deployment.invalid', invalidOrigin],
  ['KUCHITORU_SUPABASE_URL', 'https://supabase.deployment.invalid/path', invalidOrigin],
  ['KUCHITORU_SUPABASE_URL', 'https://192.0.2.10:8443', unsupportedIp],
  ['KUCHITORU_SUPABASE_URL', 'https://[2001:db8::10]:8443', unsupportedIp],
]) {
  await withContainer({ [variable]: value }, async (id) => {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (docker('inspect', '--format', '{{.State.Status}}', id) === 'exited') {
        assert.notEqual(docker('inspect', '--format', '{{.State.ExitCode}}', id), '0', variable)
        const logs = containerLogs(id)
        assert.ok(logs.includes(variable) && logs.includes(diagnostic), variable)
        assert.ok(!logs.includes(value), `${variable}: invalid input must not be logged`)
        return
      }
      await setTimeout(250)
    }
    throw new Error(`Container did not reject invalid ${variable}`)
  })
}

console.log('Container CSP, security headers, cache policy, and runtime configuration verified')
