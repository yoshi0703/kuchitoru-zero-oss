import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = process.env.COMPOSE_PROJECT_NAME
const tls = project === 'community-ci-install-https'
if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || (!tls && project !== 'community-ci-install')) {
  console.log('CLEAN_INSTALL_DIAGNOSTICS_DISABLED')
  process.exit()
}

const bundle = fileURLToPath(new URL('../../deploy/self-hosted/supabase/', import.meta.url))
const migrationFiles = new Set(readdirSync(new URL('../../supabase/migrations/', import.meta.url)))
const services = ['db', 'supavisor', 'auth', 'rest', 'functions', 'api-gw', 'community-migrate', 'web', ...(tls ? ['https'] : [])]
const containerStates = new Set(['created', 'running', 'restarting', 'paused', 'exited', 'dead', 'removing'])
const healthStates = new Set(['starting', 'healthy', 'unhealthy', 'not-configured'])
const exitReasons = new Map([
  ['0', 'clean'],
  ['1', 'application-failure'],
  ['2', 'shell-failure'],
  ['126', 'not-executable'],
  ['127', 'executable-missing'],
  ['134', 'aborted'],
  ['137', 'killed'],
  ['139', 'segmentation-fault'],
  ['143', 'terminated'],
])
const healthStatuses = new Map([
  ['000', 'no-response'],
  ['200', 'ok'],
  ['204', 'ok'],
  ['401', 'unauthorized'],
  ['403', 'forbidden'],
  ['404', 'not-found'],
  ['405', 'method-not-allowed'],
  ['500', 'internal-error'],
  ['503', 'unavailable'],
])
const sqlstates = [
  ['28P01', /\b28P01\b/i], ['3D000', /\b3D000\b/i], ['3F000', /\b3F000\b/i],
  ['42501', /\b42501\b/i], ['42P01', /\b42P01\b/i], ['42703', /\b42703\b/i],
  ['42704', /\b42704\b/i], ['42883', /\b42883\b/i], ['23505', /\b23505\b/i],
  ['25006', /\b25006\b/i], ['53300', /\b53300\b/i], ['57P03', /\b57P03\b/i],
]
const signatures = [
  ['DB_AUTHENTICATION_FAILED', /password authentication failed|\binvalid_password\b/i],
  ['DB_ACCESS_DENIED', /permission denied for (?:database|schema|relation|table)|\binsufficient_privilege\b/i],
  ['DB_OBJECT_MISSING', /(?:database|relation|schema|function) [^\n]{1,130} does not exist|\bundefined_table\b/i],
  ['DB_CONNECTION_REFUSED', /\beconnrefused\b|connection refused/i],
  ['DB_CONNECTION_CLOSED', /\b(?:econnreset|tcp_error|tcp_closed)\b|connection (?:closed|reset)|ssl is not enabled/i],
  ['DNS_RESOLUTION_FAILED', /\b(?:nxdomain|enotfound|eai_again)\b|could not translate host name/i],
  ['CONNECTION_TIMEOUT', /timeout|timed out/i],
  ['NOFILE_LIMIT_RAISE_FAILED', /ulimit[^\n]{0,180}(?:cannot modify limit|operation not permitted)|invalid argument.*nofile/i],
  ['PRESTART_EXEC_FAILED', /no such file or directory|exec format error|executable file not found|error while loading shared libraries/i],
  ['FILESYSTEM_PERMISSION_DENIED', /\beacces\b|\berofs\b|permission denied, open/i],
  ['NAMESPACE_MIGRATION_FAILED', /migration[_ ]repo|could not create schema migrations|migration failed/i],
  ['ELIXIR_CONFIG_INVALID', /\b(?:ArgumentError|MatchError|KeyError|CompileError|SyntaxError)\b|invalid configuration/i],
  ['RELEASE_START_FAILED', /\bfailed to start (?:application|child)\b|application .* exited|init terminating in do_boot/i],
  ['ERLANG_SCHEDULER_START_FAILED', /failed to create .*scheduler thread/i],
  ['POOLER_HEALTH_DATABASE_UNREACHABLE', /failing health checks:[^\n]*database_reachable/i],
  ['POOLER_HEALTH_RPC_LATENCY_FAILED', /failing health checks:[^\n]*acceptable_erpc_latencies/i],
  ['ERLANG_DISTRIBUTION_FAILED', /\b(?:nodistribution|eaddrinuse|epmd)\b.*(?:error|failed)|failed to start .*distribution/i],
  ['VAULT_KEY_INVALID', /vault[_ ]enc[_ ]key.*(?:invalid|length|missing)|invalid key length/i],
  ['GATEWAY_VALIDATION_FAILED', /configuration.*(?:invalid|error)|error initializing configuration/i],
  ['FUNCTION_BOOT_ERROR', /\bBOOT_ERROR\b|worker boot error|failed to create worker|failed to load module/i],
  ['REGISTRY_RATE_LIMIT', /toomanyrequests|429 too many requests|pull rate limit/i],
  ['NO_SPACE_LEFT', /no space left on device/i],
  ['TLS_CERTIFICATE_ERROR', /unknownissuer|x509: certificate|certificate verify failed|cannot load certificate/i],
]

function docker(args) {
  // Tool responses can include credential-bearing config or server messages.
  // All stdout and stderr stay in memory and are reduced to known labels.
  const result = spawnSync('docker', args, {
    cwd: existsSync(bundle) ? bundle : undefined,
    encoding: 'utf8',
    timeout: 12000,
    maxBuffer: 1024 * 1024,
  })
  return { ok: result.status === 0, out: result.stdout ?? '', err: result.stderr ?? '' }
}

function labels(content) {
  return {
    classifications: signatures.filter(([, pattern]) => pattern.test(content)).map(([name]) => name),
    sqlstates: sqlstates.filter(([, pattern]) => pattern.test(content)).map(([code]) => code),
  }
}

function migrationFailure(content) {
  const pattern = /^psql:\/community\/migrations\/([0-9]{14}_[A-Za-z0-9_-]{1,100}\.sql):([1-9][0-9]{0,6}): (?:ERROR|FATAL):[ \t]+([^\r\n]*)/gm
  for (const [, file, line, message] of content.matchAll(pattern)) {
    if (!migrationFiles.has(file)) continue
    const reportedState = /^([0-9A-Z]{5}):[ \t]/.exec(message)?.[1]
    if (/^(?:42883:[ \t]+)?function auth\.jwt\(\) does not exist[ \t]*$/.test(message)) {
      return { file, line: Number(line), sqlstate: '42883', classification: 'AUTH_JWT_FUNCTION_MISSING' }
    }
    const sqlstate = sqlstates.some(([code]) => code === reportedState) ? reportedState : undefined
    return { file, line: Number(line), sqlstate }
  }
}

const containers = new Map()
if (tls && process.env.RUNNER_TEMP) {
  const startupLog = join(process.env.RUNNER_TEMP, 'kuchitoru-https-compose.log')
  if (existsSync(startupLog)) {
    console.log(JSON.stringify({ service: 'compose-startup', ...labels(readFileSync(startupLog, 'utf8')) }))
  }
}
for (const service of services) {
  const id = docker(['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`,
    '--filter', `label=com.docker.compose.service=${service}`]).out.trim()
  if (!/^[a-f0-9]{12,64}$/.test(id)) {
    console.log(JSON.stringify({ service, state: 'missing' }))
    continue
  }
  containers.set(service, id)
  const state = docker(['inspect', '--format',
    '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}not-configured{{end}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.State.Error}}',
    id])
  const [status, health, exit, oom, stateError] = state.out.trim().split('|')
  const log = docker(['logs', '--tail', '180', id])
  const migration = service === 'community-migrate' ? migrationFailure(log.err + '\n' + log.out) : undefined
  const reason = service === 'community-migrate' && exit === '3' ? 'migration-statement-failed' : exitReasons.get(exit)
  console.log(JSON.stringify({
    service,
    state: containerStates.has(status) ? status : 'unknown',
    health: healthStates.has(health) ? health : 'unknown',
    process: oom === 'true' ? 'out-of-memory' : (reason ?? 'other-exit'),
    ...(migration ? { migration } : {}),
    ...labels([log.out, log.err, stateError].join('\n')),
  }))
}

const pooler = containers.get('supavisor')
if (pooler) {
  // Replay only the pinned image's entrypoint with no database, keys, or network.
  // A successful probe reaches /bin/true after the image's resource-limit setup.
  const limit = docker(['inspect', '--format',
    '{{range .HostConfig.Ulimits}}{{if eq .Name "nofile"}}{{.Soft}}:{{.Hard}}{{end}}{{end}}',
    pooler]).out.trim()
  const ulimits = /^\d{1,7}:\d{1,7}$/.test(limit) ? ['--ulimit', `nofile=${limit}`] : []
  const entrypoint = docker(['run', '--rm', '--pull', 'never', '--network', 'none',
    ...ulimits, 'supabase/supavisor:2.9.5', '/bin/true'])
  console.log(JSON.stringify({
    service: 'supavisor-image-entrypoint',
    state: entrypoint.ok ? 'ready' : 'prestart-failed',
    ...labels(entrypoint.out + entrypoint.err),
  }))

  const health = docker(['exec', pooler, 'curl', '-sS', '--max-time', '3', '--head',
    '--output', '/dev/null', '--write-out', '%{http_code}', 'http://127.0.0.1:4000/api/health'])
  console.log(JSON.stringify({
    service: 'supavisor-http',
    health: healthStatuses.get(health.out.trim()) ?? (health.ok ? 'other-http-status' : 'probe-failed'),
    ...labels(health.err),
  }))
}

const db = containers.get('db')
if (db) {
  const query = "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = '_supavisor') THEN 'metadata-schema-present' ELSE 'metadata-schema-missing' END"
  const metadata = docker(['exec', db, 'psql', '-XqAt', '-w', '-v', 'VERBOSITY=verbose',
    '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', '_supabase', '-c', query])
  const answer = metadata.out.trim()
  console.log(JSON.stringify({
    service: 'supavisor-metadata-db',
    state: ['metadata-schema-present', 'metadata-schema-missing'].includes(answer) ? answer : 'probe-failed',
    ...labels(metadata.err),
  }))
}
