import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Agent } from 'node:http'
import { availableParallelism, release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createLocalClient, rehearse, workload } from '../e2e/developer-locations.rehearsal.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const cli = join(root, 'node_modules', '.bin', 'supabase')
const dockerSocket = 'unix:///var/run/docker.sock'
const project = `locationsrehearsal${randomBytes(6).toString('hex')}`
const output = resolve(process.argv[2] ?? 'test-results/developer-locations-rehearsal.json')
const start = performance.now()
const report = {
  schemaVersion: 1,
  syntheticOnly: true,
  status: 'blocked',
  startedAt: new Date().toISOString(),
  workload,
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    kernel: release(),
    availableParallelism: availableParallelism(),
  },
  phases: [],
  limitations: [
    'Single warm loopback run with one synthetic location and one developer token.',
    'Client latency includes the local gateway, Edge Function, Data API and PostgreSQL.',
    'A small-sample rehearsal distinct from the 100/1000/10000-store database benchmark.',
  ],
}

function run(label, executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    ...options,
  })
  if (result.status !== 0) {
    // Supabase CLI output can contain keys, connection strings and local auth fixtures.
    const failure = result.error?.code ?? result.signal ?? `exit ${result.status}`
    throw new Error(`${label} failed (${failure}).`)
  }
  return result.stdout.trim()
}

function prepare(workdir) {
  const archive = join(workdir, 'supabase.tar')
  run('Archive checkout Supabase sources', 'git', [
    'archive', `--output=${archive}`, 'HEAD', 'supabase/config.toml',
    'supabase/functions', 'supabase/migrations',
  ])
  run('Extract disposable Supabase project', 'tar', ['-xf', archive, '-C', workdir])
  const path = join(workdir, 'supabase', 'config.toml')
  const config = readFileSync(path, 'utf8')
  const localConfig = config.replace(/^project_id = "[^"]+"$/m, `project_id = "${project}"`)
  const gatewayPort = localConfig.match(/^\[api\][^]*?^port = (\d+)$/m)?.[1]
  if (gatewayPort !== '56321' || !localConfig.includes(`project_id = "${project}"`)) {
    throw new Error('Expected a unique project ID and the reserved loopback gateway port 56321.')
  }
  writeFileSync(path, localConfig)
  return `http://127.0.0.1:${gatewayPort}`
}

function validateLoopback(docker, origin) {
  const ids = docker('ps', '-q', '--filter', `network=${project}`).split(/\s+/).filter(Boolean)
  if (!ids.length) throw new Error('No running containers on the dedicated Docker network.')
  const rows = docker('inspect', '--format', '{{json .NetworkSettings.Ports}} {{.Config.Image}} {{.Image}}', ...ids)
  const services = rows.split('\n').map((row) => {
    const [, ports, image, id] = row.match(/^(.*) (\S+) (\S+)$/)
    return { bindings: Object.values(JSON.parse(ports) ?? {}).flat().filter(Boolean), image, id }
  })
  const bindings = services.flatMap(({ bindings }) => bindings)
  if (!bindings.some(({ HostPort }) => HostPort === new URL(origin).port) ||
      bindings.some(({ HostIp }) => !['127.0.0.1', '::1'].includes(HostIp))) {
    throw new Error('The disposable Supabase ports could not be verified as loopback-only.')
  }
  return services.map(({ image, id }) => ({ image, id })).sort((a, b) => a.image.localeCompare(b.image))
}

async function waitForDeveloperEdge(origin, child) {
  let diagnostics = ''
  child.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-8192) })
  const agent = new Agent({ keepAlive: false })
  try {
    const call = createLocalClient(origin, agent, 2_000)
    for (let probe = 0; probe < workload.maxReadinessChecks; probe++) {
      if (child.exitCode !== null || child.signalCode !== null || child.killed) break
      const result = await call(workload.path)
      if (result.status === 401) {
        try {
          if (JSON.parse(result.body).error?.code === 'UNAUTHORIZED') return
        } catch {
          // The gateway may respond before the Edge Function is ready.
        }
      }
      await sleep(10_000)
    }
    const image = diagnostics.match(/(?:public\.ecr\.aws|ghcr\.io)\/supabase\/edge-runtime:[\w.-]+/)?.[0]
    if (image && /Forbidden|denied|manifest unknown/i.test(diagnostics)) {
      throw new Error(`Docker could not obtain required Edge Runtime image ${image} from its registry.`)
    }
    if (diagnostics.includes('error setting rlimit type 7: operation not permitted')) {
      throw new Error('Docker rejected the Edge Runtime file-descriptor limit (RLIMIT_NOFILE).')
    }
    throw new Error(`Local developer Edge Function readiness failed (serve exit ${child.exitCode ?? child.signalCode ?? 'unavailable'}).`)
  } finally {
    agent.destroy()
  }
}

async function main() {
  const workdir = mkdtempSync(join(tmpdir(), 'developer-locations-rehearsal-'))
  // Use a fresh CLI home to exclude linked Supabase projects and stored credentials.
  const cliDirectory = join(workdir, 'cli-home')
  const env = {
    PATH: process.env.PATH,
    HOME: cliDirectory,
    TMPDIR: workdir,
    DOCKER_HOST: dockerSocket,
    DO_NOT_TRACK: '1',
    SUPABASE_TELEMETRY_DISABLED: '1',
    SUPABASE_INTERNAL_IMAGE_REGISTRY: 'ghcr.io',
  }
  const docker = (...args) => run('Local Docker', 'docker', ['--host', dockerSocket, ...args], { env })
  const supabase = (label, args, timeout) => run(label, cli,
    [...args, '--workdir', workdir, '--network-id', project], { cwd: workdir, env, timeout })
  let networkCreated = false
  let serve
  let stage = 'dependency preflight'
  try {
    mkdirSync(cliDirectory)
    report.environment.gitHead = run('Git HEAD', 'git', ['rev-parse', 'HEAD'])
    report.environment.supabaseCli = run('Repository-pinned Supabase CLI', cli, ['--version'], { env })
    report.environment.docker = docker('version', '--format', '{{.Server.Version}}')
    const dockerMajor = Number.parseInt(report.environment.docker.split('.')[0], 10)
    if (!(dockerMajor >= 28)) throw new Error('The loopback rehearsal requires Docker Engine 28 or newer.')
    stage = 'local stack startup'
    const origin = prepare(workdir)
    docker('network', 'create', '--opt', 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1', project)
    networkCreated = true
    console.log('Starting the disposable loopback Supabase stack.')
    supabase('Disposable Supabase start', ['start', '--exclude', 'edge-runtime,studio,inbucket,meta'], 480_000)
    report.environment.images = validateLoopback(docker, origin)

    stage = 'local gateway status'
    const status = JSON.parse(supabase('Disposable Supabase status', ['status', '-o', 'json'], 15_000))
    if (status.API_URL !== origin || !status.ANON_KEY || !status.SERVICE_ROLE_KEY) {
      throw new Error('CLI status did not return the dedicated loopback gateway and its local keys.')
    }
    const edgeEnv = join(workdir, 'edge.env')
    writeFileSync(edgeEnv, [
      `AI_CREDENTIALS_MASTER_KEY_V1=${randomBytes(32).toString('base64')}`,
      'AI_CREDENTIALS_ACTIVE_KEY_VERSION=1',
      `ALLOWED_ORIGINS=${origin}`,
      'DEVELOPER_API_ALLOW_LOOPBACK_HTTP=true',
      '',
    ].join('\n'), { mode: 0o600 })

    stage = 'edge readiness'
    console.log('Waiting for the local developer Edge Function.')
    serve = spawn(cli, [
      'functions', 'serve', '--env-file', edgeEnv, '--workdir', workdir, '--network-id', project,
    ], { cwd: workdir, env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] })
    serve.once('error', () => serve.kill())
    await waitForDeveloperEdge(origin, serve)
    report.environment.images = validateLoopback(docker, origin)
    const limits = JSON.parse(docker('inspect', '--format', '{{json .HostConfig.Ulimits}}', `supabase_edge_runtime_${project}`))
    report.environment.edgeFileDescriptors = limits?.find(({ Name }) => Name === 'nofile') ?? null
    stage = 'fixture setup or workload'
    const clean = await rehearse({
      origin, anonKey: status.ANON_KEY, serviceRoleKey: status.SERVICE_ROLE_KEY, report,
    })
    report.status = clean ? 'completed' : 'unexpected_outcomes'
  } catch (error) {
    report.failure = { stage, reason: error instanceof SyntaxError ? 'Expected valid local JSON.' : error.message }
  } finally {
    if (serve?.pid) {
      try {
        process.kill(-serve.pid, 'SIGTERM')
      } catch (error) {
        if (error.code !== 'ESRCH') report.cleanupFailure = 'Could not stop the Edge CLI process group.'
      }
    }
    if (networkCreated) {
      try {
        supabase('Disposable Supabase stop', ['stop', '--project-id', project, '--no-backup'], 30_000)
        // Some CLI versions remove the explicitly supplied network on stop.
        if (docker('network', 'ls', '--filter', `name=^${project}$`, '--format', '{{.Name}}')) {
          docker('network', 'rm', project)
        }
      } catch (error) {
        report.cleanupFailure = error.message
      }
    }
    rmSync(workdir, { recursive: true, force: true })
    report.durationMs = performance.now() - start
    mkdirSync(resolve(output, '..'), { recursive: true })
    writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
    console.log(`Locations rehearsal ${report.status}. Report written to ${output}`)
  }
  if (report.failure) console.error(`${report.failure.stage} - ${report.failure.reason}`)
  if (report.cleanupFailure) console.error(report.cleanupFailure)
  if (report.status !== 'completed' || report.cleanupFailure) process.exitCode = 1
}

await main()
