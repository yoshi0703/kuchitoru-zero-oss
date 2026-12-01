import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DestinationDenied, postToPinnedDestination, resolveDestination } from './destination.mjs'
import { destinationKey, signDelivery, verifyDelivery } from './signature.mjs'
import { deliver, registerDestination, runBatch } from './worker.mjs'

const master = '23'.repeat(32)
const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const claim = {
  deliveryId: id(1),
  attempt: 1,
  destinationId: id(2),
  leaseToken: id(3),
  url: 'https://receiver.example.com/hooks/outbox',
  event: {
    version: 1,
    id: id(4),
    type: 'report.generated',
    origin: 'developer_report',
    storeId: id(5),
    resourceId: id(6),
    occurredAt: '2026-08-29T00:00:00.000000Z',
  },
}
const freshClaim = () => ({ ...claim, leaseUntil: Date.now() + 60_000 })

test('systemd upgrade preparation stops the timer before verifying worker exit', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'outbox-systemd-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(join(directory, 'systemctl'), `#!/bin/sh
case "$1:$2" in
  show:--property=LoadState) printf 'loaded\\n' ;;
  show:--property=Unit) printf '%s\\n' "$TEST_TIMER_TARGET" ;;
  show:--property=KillMode) printf '%s\\n' "$TEST_KILL_MODE" ;;
  show:--property=ActiveState) printf 'inactive\\n' ;;
  show:--property=ControlGroup) printf '\\n' ;;
  show:--property=MainPID) printf '%s\\n' "$TEST_WORKER_PID" ;;
  show:--property=ControlPID) printf '0\\n' ;;
  stop:--) printf '%s\\n' "$3" >> "$TEST_STOP_LOG" ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 })

  const script = fileURLToPath(new URL('./quiesce-systemd.sh', import.meta.url))
  const timer = 'kuchitoru-outbox.timer'
  const worker = 'kuchitoru-outbox.service'
  for (const scenario of [
    { target: worker, pid: '0', stopped: [timer, worker], error: null },
    { target: worker, pid: '1234', stopped: [timer, worker], error: /worker process still present/ },
    { target: 'different.service', pid: '0', stopped: [], error: /timer target mismatch/ },
    { target: worker, mode: 'process', pid: '0', stopped: [], error: /KillMode must be control-group/ },
  ]) {
    const log = join(directory, 'stopped-units')
    await writeFile(log, '')
    const result = spawnSync('sh', [script, timer, worker], {
      encoding: 'utf8',
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        TEST_STOP_LOG: log,
        TEST_TIMER_TARGET: scenario.target,
        TEST_WORKER_PID: scenario.pid,
        TEST_KILL_MODE: scenario.mode ?? 'control-group',
      },
    })
    assert.equal(result.status, scenario.error ? 1 : 0)
    assert.deepEqual((await readFile(log, 'utf8')).split('\n').filter(Boolean), scenario.stopped)
    if (scenario.error) assert.match(result.stderr, scenario.error)
    else assert.match(result.stdout, /verified worker exit/)
  }
})

test('the distribution migrate command only runs the migration service for an existing installation', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'outbox-distribution-test-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  assert.equal(spawnSync('git', ['init', '--quiet', parent]).status, 0)
  assert.equal(spawnSync('git', [
    '-C', parent, '-c', 'user.name=Archive Test', '-c', 'user.email=archive@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null',
    'commit', '--quiet', '--allow-empty', '-m', 'Unrelated enclosing commit',
  ]).status, 0)
  const root = join(parent, 'release')
  const bin = join(root, 'scripts')
  const bundle = join(root, 'deploy/self-hosted/supabase')
  await mkdir(bin, { recursive: true })
  const script = join(bin, 'self-host.sh')
  await copyFile(new URL('../self-host.sh', import.meta.url), script)
  await writeFile(join(bin, 'docker'), [
    '#!/bin/sh',
    'if [ "$1" = version ]; then echo "$TEST_ENGINE"; exit 0; fi',
    'printf \'build-sha=%s\\n\' "$COMMUNITY_BUILD_SHA"',
    'printf \'%s\\n\' "$@"',
    'exit "$TEST_COMPOSE_EXIT"',
  ].join('\n'), { mode: 0o700 })

  const migrate = (exit = '0', engine = '28.0.0') => spawnSync('sh', [script, 'migrate'], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, TEST_COMPOSE_EXIT: exit, TEST_ENGINE: engine },
  })
  const missing = migrate()
  assert.equal(missing.status, 1)
  assert.equal(missing.stdout, '')
  assert.match(missing.stderr, /existing Community installation/)

  await mkdir(bundle, { recursive: true })
  await writeFile(join(bundle, '.env'), '')
  await writeFile(join(bundle, 'docker-compose.yml'), '')
  const envoy = join(bundle, 'volumes/api/envoy')
  await mkdir(envoy, { recursive: true })
  await writeFile(join(envoy, 'lds.template.yaml'), [
    'resources:',
    '  - resource:',
    '    name: supabase',
    '      inline_string: "%DOWNSTREAM_REMOTE_ADDRESS_WITHOUT_PORT% %REQ(REFERER)%"',
    '',
  ].join('\n'))
  await copyFile(new URL('../../deploy/self-hosted/envoy-ingress.awk', import.meta.url), join(root, 'deploy/self-hosted/envoy-ingress.awk'))
  const enclosingCommit = spawnSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' })
  assert.equal(enclosingCommit.status, 0, 'Git can find the enclosing repository')
  assert.match(enclosingCommit.stdout.trim(), /^[0-9a-f]{40}$/)
  const releaseMarker = join(root, 'RELEASE_COMMIT')
  await writeFile(releaseMarker, '$Format:%H$\n')
  const unidentified = migrate()
  assert.equal(unidentified.status, 1)
  assert.equal(unidentified.stdout, '')
  assert.match(unidentified.stderr, /Cannot determine the Community source commit/)

  const releaseCommit = 'a'.repeat(40)
  assert.notEqual(releaseCommit, enclosingCommit.stdout.trim())
  await writeFile(releaseMarker, `${releaseCommit}\n`)
  const oldEngine = migrate('0', '27.0.0')
  assert.equal(oldEngine.status, 1)
  assert.match(oldEngine.stderr, /Docker Engine 28/)
  assert.equal(oldEngine.stdout, '')
  const ready = migrate()
  assert.equal(ready.status, 0)
  assert.deepEqual(ready.stdout.trim().split('\n'), [
    `build-sha=${releaseCommit}`,
    'compose', '--env-file', '.env', '-f', 'docker-compose.yml',
    '-f', join(root, 'deploy/self-hosted/community.compose.yml'),
    '-f', join(root, 'deploy/self-hosted/community.dev.compose.yml'),
    'run', '--rm', '--no-deps', 'community-migrate',
  ])
  assert.equal(migrate('17').status, 17)
})

test('authenticates exact bytes and rejects tampering, stale and future requests', () => {
  const key = destinationKey(master, claim.destinationId)
  const raw = Buffer.from(JSON.stringify(claim.event))
  const now = 1_800_000_000_000
  const headers = signDelivery(raw, key, claim.deliveryId, claim.attempt, now)
  assert.equal(verifyDelivery(raw, headers, key, now + 300_000), true)
  assert.equal(verifyDelivery(raw, headers, key, now + 301_000), false)
  assert.equal(verifyDelivery(raw, headers, key, now - 301_000), false)
  assert.equal(verifyDelivery(Buffer.concat([raw, Buffer.from(' ')]), headers, key, now), false)
  assert.equal(verifyDelivery(raw, { ...headers, 'x-kuchitoru-attempt': '2' }, key, now), false)
  assert.equal(verifyDelivery(raw, { ...headers, 'x-kuchitoru-delivery': id(99) }, key, now), false)
  assert.equal(verifyDelivery(raw, headers, destinationKey(master, id(99)), now), false)
})

test('rejects unsafe registration URLs without DNS or touching storage', async () => {
  const rpc = () => assert.fail('registration must not write')
  for (const url of [
    'http://receiver.example.com/', 'https://localhost/', 'https://machine.internal/',
    'https://127.0.0.1/', 'https://2130706433/', 'https://[::1]/',
    'https://receiver.example.com:444/', 'https://@receiver.example.com/',
    'https://user:pass@receiver.example.com/', 'https://receiver.example.com/?',
    'https://receiver.example.com/#', 'https://receiver.example.com\\@127.0.0.1/',
  ]) await assert.rejects(registerDestination(rpc, id(5), url, id(7)), DestinationDenied)
})

test('requires every DNS answer to be public and revalidates instead of reusing a pin', async () => {
  const publicAnswer = { address: '93.184.216.34', family: 4 }
  const signal = AbortSignal.timeout(2_000)
  let lookupCount = 0
  const changingDns = (name, options) => {
    assert.equal(name, 'receiver.example.com.')
    assert.equal(options.all, true)
    return ++lookupCount === 1
      ? [publicAnswer, { address: '2606:4700::1111', family: 6 }]
      : [publicAnswer, { address: '127.0.0.1', family: 4 }]
  }
  const pin = await resolveDestination(claim.url, signal, changingDns)
  assert.equal(pin.address, publicAnswer.address)
  assert.equal(pin.url.hostname, 'receiver.example.com')
  assert.equal(await deliver(freshClaim(), master, {
    authorize: () => true,
    resolve: (value, deadline) => resolveDestination(value, deadline, changingDns),
    post: () => assert.fail('mixed DNS answers must not dial'),
  }).then(({ outcome }) => outcome), 'destination_denied')
  assert.equal(lookupCount, 2)

  for (const [address, family] of [
    ['0.0.0.0', 4], ['10.0.0.1', 4], ['100.64.0.1', 4], ['169.254.169.254', 4],
    ['172.16.0.1', 4], ['192.168.0.1', 4], ['198.18.0.1', 4], ['224.0.0.1', 4],
    ['240.0.0.1', 4], ['168.63.129.16', 4], ['::', 6], ['::1', 6], ['fc00::1', 6],
    ['fe80::1', 6], ['::ffff:93.184.216.34', 6], ['64:ff9b::a00:1', 6],
    ['2001:db8::1', 6], ['2002:a00:100::1', 6], ['3fff::1', 6],
  ]) await assert.rejects(
    resolveDestination(claim.url, signal, () => [{ address, family }]),
    DestinationDenied,
    address,
  )
})

test('forwards only allowlisted fields and keeps the event UUID and body stable on retry', async () => {
  const attempts = []
  const injected = {
    authorize: () => true,
    resolve: () => ({ address: '93.184.216.34', family: 4, url: new URL(claim.url) }),
    post: async (_pin, body, headers, _signal, { beforeSend }) => {
      await beforeSend()
      attempts.push({ body, headers })
      return attempts.length === 1 ? 503 : 204
    },
  }
  const first = { ...freshClaim(), event: { ...claim.event, notes: 'synthetic extra field' } }
  assert.deepEqual(await deliver(first, master, injected), { outcome: 'http', status: 503 })
  assert.deepEqual(await deliver({ ...first, attempt: 2 }, master, injected), { outcome: 'http', status: 204 })
  assert.deepEqual(attempts[1].body, attempts[0].body)
  assert.deepEqual(JSON.parse(attempts[0].body), claim.event)
  assert.notEqual(attempts[1].headers['x-kuchitoru-signature'], attempts[0].headers['x-kuchitoru-signature'])
  assert.equal(attempts[1].headers['x-kuchitoru-delivery'], claim.deliveryId)
  assert.deepEqual(await deliver({ ...first, leaseUntil: Date.now() - 1 }, master, {
    resolve: () => assert.fail('expired lease must not resolve'),
  }), { outcome: 'network_error', status: null })
})

test('claims and settles each delivery against its lease and skips recovered leases', async () => {
  const claims = [{ skipped: true }, freshClaim(), null]
  const settlements = []
  const rpc = (name, params) => {
    if (name === 'internal_outbox_claim_v2') return claims.shift()
    if (name === 'internal_outbox_authorize_delivery') {
      assert.deepEqual(params, {
        p_delivery_id: claim.deliveryId, p_lease_token: claim.leaseToken, p_expected_url: claim.url,
      })
      return true
    }
    assert.equal(name, 'internal_outbox_settle')
    settlements.push(params)
    return true
  }
  assert.equal(await runBatch(rpc, master, { attemptDelivery: async (_claim, _master, { authorize }) => {
    assert.equal(await authorize(), true)
    return { outcome: 'http', status: 429 }
  } }), 1)
  assert.deepEqual(settlements, [{
    p_delivery_id: claim.deliveryId,
    p_lease_token: claim.leaseToken,
    p_outcome: 'http',
    p_http_status: 429,
  }])
})

test('delivers to an isolated TLS receiver, checks hostname and rejects redirects', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'outbox-tls-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const keyPath = join(directory, 'key.pem')
  const certPath = join(directory, 'cert.pem')
  const generated = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=receiver.example.com', '-addext', 'subjectAltName=DNS:receiver.example.com',
    '-keyout', keyPath, '-out', certPath,
  ])
  assert.equal(generated.status, 0)
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)])
  const received = []
  const processed = new Set()
  let requests = 0
  const server = createServer({ key, cert }, async (incoming, response) => {
    requests++
    const raw = Buffer.concat(await Array.fromAsync(incoming))
    const valid = verifyDelivery(raw, incoming.headers, destinationKey(master, claim.destinationId))
    received.push({ valid, host: incoming.headers.host, path: incoming.url })
    if (!valid) {
      response.writeHead(401).end()
    } else if (incoming.url === '/redirect') {
      response.writeHead(302, { location: '/must-not-follow' }).end()
    } else {
      processed.add(JSON.parse(raw).id)
      response.writeHead(204).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))

  // Only this fixture substitutes the dial address, port, and CA. Real DNS and
  // registration policy still deny loopback regardless of the certificate.
  const local = {
    authorize: () => true,
    resolve: (url, signal) => resolveDestination(url, signal, () => [{ address: '93.184.216.34', family: 4 }]),
    post: (pin, body, headers, signal, options) => postToPinnedDestination(
      { ...pin, address: '127.0.0.1' }, body, headers, signal, { ca: cert, port: server.address().port, ...options },
    ),
  }
  assert.deepEqual(await deliver(freshClaim(), master, local), { outcome: 'http', status: 204 })
  assert.deepEqual(await deliver({ ...freshClaim(), attempt: 2 }, master, local), { outcome: 'http', status: 204 })
  assert.deepEqual([...processed], [claim.event.id])
  assert.deepEqual(received[0], { valid: true, host: 'receiver.example.com', path: '/hooks/outbox' })
  assert.deepEqual(await deliver({ ...freshClaim(), url: 'https://wrong.example.com/hooks/outbox' }, master, local), {
    outcome: 'network_error', status: null,
  })
  assert.equal(requests, 2, 'hostname mismatch must not send HTTP bytes')
  assert.deepEqual(await deliver({ ...freshClaim(), url: 'https://receiver.example.com/redirect' }, master, local), {
    outcome: 'http', status: 302,
  })
  assert.equal(requests, 3, 'redirect location was never requested')
  assert.deepEqual(await deliver(freshClaim(), master, { ...local, authorize: () => false }),
    { outcome: 'authorization_denied', status: null })
  assert.deepEqual(await deliver(freshClaim(), master, { ...local, authorize: undefined }),
    { outcome: 'authorization_denied', status: null })
  assert.deepEqual(await deliver({
    ...freshClaim(), event: { ...claim.event, type: 'feedback.received', origin: 'public_interview' },
  }, master, { ...local, authorize: () => false }), { outcome: 'authorization_denied', status: null })
  assert.equal(requests, 3, 'authorization failure and legacy feedback never send HTTP bytes')
})

test('the n8n verifier accepts only a current signature over the raw body', async () => {
  const workflow = JSON.parse(await readFile(new URL(
    '../../docs/examples/n8n-first-party-outbox.json', import.meta.url,
  ), 'utf8'))
  const code = workflow.nodes.find((node) => node.name === 'Verify signature').parameters.jsCode
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const verify = new AsyncFunction('require', '$input', '$env', code)
  const key = destinationKey(master, claim.destinationId)
  const body = Buffer.from(JSON.stringify(claim.event))
  const check = (raw, headers, binary = { data: {} }) => verify.call(
    { helpers: { getBinaryDataBuffer: async () => raw } },
    createRequire(import.meta.url),
    { first: () => ({ json: { headers }, binary }) },
    { OUTBOX_DESTINATION_KEY: key.toString('hex') },
  )
  const headers = signDelivery(body, key, claim.deliveryId, 1)
  assert.deepEqual(await check(body, headers), [{
    json: { accepted: true, eventId: claim.event.id, eventType: claim.event.type },
  }])
  assert.deepEqual(await check(body, headers, {}), [{ json: { accepted: false } }])
  assert.deepEqual(await check(Buffer.concat([body, Buffer.from(' ')]), headers), [{
    json: { accepted: false },
  }])
  assert.deepEqual(await check(body, signDelivery(body, key, claim.deliveryId, 1, Date.now() - 301_000)), [{
    json: { accepted: false },
  }])

  const signed = (event) => {
    const raw = Buffer.from(JSON.stringify(event))
    return check(raw, signDelivery(raw, key, claim.deliveryId, 1))
  }
  for (const [type, origin] of [['feedback.received', 'public_interview'], ['proposal.created', 'developer_proposal']]) {
    assert.deepEqual(await signed({ ...claim.event, type, origin }), [{
      json: { accepted: true, eventId: claim.event.id, eventType: type },
    }])
  }
  for (const change of [
    { type: 'ranking.updated', origin: 'manual_rank' },
    { type: 'action.completed', origin: 'workspace_change_request' },
    { type: 'action.failed', origin: 'workspace_change_request' },
    { type: 'audit.completed', origin: 'manual_health_audit' },
    { type: 'action.approval_requested', origin: 'workspace_change_request' },
    { extraField: 'synthetic' }, { resourceId: null }, { occurredAt: 'unknown' },
  ]) {
    assert.deepEqual(await signed({ ...claim.event, ...change }), [{ json: { accepted: false } }])
  }

  for (const [type, origin, legacyOrigin] of [
    ['action.approval_requested', 'developer_proposal_review', 'workspace_change_request'],
    ['audit.completed', 'local_first_party_audit', 'manual_health_audit'],
  ]) {
    const event = { ...claim.event, type, origin }
    const notify = {
      authorize: () => true,
      resolve: () => ({}),
      post: async (_pin, raw, deliveryHeaders, _signal, { beforeSend }) => {
        await beforeSend()
        assert.deepEqual(JSON.parse(raw), event)
        assert.deepEqual(await check(raw, deliveryHeaders), [{
          json: { accepted: true, eventId: event.id, eventType: event.type },
        }])
        return 204
      },
    }
    assert.deepEqual(await deliver({
      ...freshClaim(), event: { ...event, privateContent: 'Synthetic content' },
    }, master, notify), { outcome: 'http', status: 204 })
    let resolved = false
    assert.deepEqual(await deliver({
      ...freshClaim(), event: { ...event, origin: legacyOrigin },
    }, master, { ...notify, resolve: () => { resolved = true } }), { outcome: 'network_error', status: null })
    assert.equal(resolved, false, 'legacy events never reach DNS or transport')
  }
})
