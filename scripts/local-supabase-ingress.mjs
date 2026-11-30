import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const bindingOption = 'com.docker.network.bridge.host_binding_ipv4'

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function projectId() {
  const config = readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8')
  const id = config.match(/^project_id[ \t]*=[ \t]*"([A-Za-z0-9_-]+)"[ \t]*$/m)?.[1]
  if (!id) throw new Error('Could not identify the local Supabase Docker project')
  return id
}

export function prepareLocalSupabaseIngress() {
  const major = Number(docker('version', '--format', '{{.Server.Version}}').split('.')[0])
  if (!(major >= 28)) throw new Error('Loopback ingress requires Docker Engine 28 or newer')
  const id = projectId()
  const defaultNetwork = `supabase_network_${id}`
  const network = process.env.SUPABASE_NETWORK_ID || defaultNetwork
  const names = docker('network', 'ls', '--format', '{{.Name}}').split('\n')
  if (!names.includes(network) && network === defaultNetwork) {
    docker('network', 'create', '--driver', 'bridge', '--opt', `${bindingOption}=127.0.0.1`,
      '--label', `com.supabase.cli.project=${id}`, network)
  }
  if (docker('network', 'inspect', '--format', `{{.Driver}} {{index .Options "${bindingOption}"}}`, network)
      !== 'bridge 127.0.0.1') {
    throw new Error('Local Supabase requires a loopback-bound Docker bridge. Stop the old local stack and run pnpm supabase:start.')
  }
}

export function assertLocalSupabaseGateway(apiUrl) {
  const { hostname, protocol, port } = new URL(apiUrl)
  const loopback = new Set(['127.0.0.1', '::1'])
  const ports = JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', `supabase_kong_${projectId()}`))
  const published = Object.values(ports).flatMap((bindings) => bindings ?? [])
  if (
    protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(hostname) ||
    !published.some(({ HostPort }) => HostPort === port) ||
    published.some(({ HostIp }) => !loopback.has(HostIp))
  ) {
    throw new Error('The Supabase gateway is not published exclusively on loopback. Stop it and run pnpm supabase:start.')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    prepareLocalSupabaseIngress()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
