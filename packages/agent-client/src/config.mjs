import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { ClientError } from './errors.mjs'

const privateFileMode = 0o600
const privateDirectoryMode = 0o700
const maxConfigBytes = 8192
export const maxTokenBytes = 4096

export function normalizeOrigin(value) {
  let url
  if (typeof value === 'string' && value === value.trim() && /^https?:\/\/[^/?#\\\s]+\/?$/i.test(value)) {
    try {
      url = new URL(value)
    } catch {
      // Report a constant error below.
    }
  }
  if (url && !url.username && !url.password && !value.includes('@')) {
    const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' ||
      /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
    if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) return url.origin
  }
  throw new ClientError('INVALID_ORIGIN',
    'Use an operator HTTPS origin with no path, credentials, query, or fragment. HTTP is available on loopback.')
}

export function validateToken(token) {
  if (typeof token !== 'string' || token.length > maxTokenBytes || /\s/.test(token) ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new ClientError('INVALID_TOKEN', 'Provide one opaque bearer token with no whitespace.')
  }
  return token
}

function configPath(env = process.env) {
  const base = isAbsolute(env.XDG_CONFIG_HOME || '') ? env.XDG_CONFIG_HOME : join(homedir(), '.config')
  const path = env.KUCHITORU_CONFIG ?? join(base, 'kuchitoru', 'credentials.json')
  if (!isAbsolute(path)) throw new ClientError('INVALID_CONFIG', 'KUCHITORU_CONFIG must be an absolute path.')
  if (typeof process.getuid !== 'function' || constants.O_NOFOLLOW === undefined) {
    throw new ClientError('CONFIG_UNSUPPORTED', 'The credential file requires POSIX file permissions.')
  }
  return path
}

function checkPrivate(stats, expected) {
  if (!expected || stats.uid !== process.getuid() || (stats.mode & 0o077) !== 0) {
    throw new ClientError('INSECURE_CONFIG', 'Use an owner-only regular credential file in an owner-only directory.')
  }
}

async function checkDirectory(path) {
  const stats = await lstat(dirname(path))
  checkPrivate(stats, stats.isDirectory())
}

async function checkExistingFile(path) {
  try {
    const stats = await lstat(path)
    checkPrivate(stats, stats.isFile() && stats.nlink === 1)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function configError(error, missingMessage) {
  if (error instanceof ClientError) return error
  if (missingMessage && error.code === 'ENOENT') return new ClientError('AUTH_REQUIRED', missingMessage)
  return new ClientError('CONFIG_ERROR', 'Could not access the credential file.')
}

export async function loadCredentials(env) {
  const path = configPath(env)
  let file
  try {
    await checkDirectory(path)
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stats = await file.stat()
    checkPrivate(stats, stats.isFile() && stats.nlink === 1)
    if (stats.size > maxConfigBytes) throw new ClientError('INVALID_CONFIG', 'The credential file is too large.')
    const { origin, token } = JSON.parse(await file.readFile('utf8'))
    return { origin: normalizeOrigin(origin), token: validateToken(token) }
  } catch (error) {
    throw configError(error, 'Save a scoped token with kuchitoru auth login.')
  } finally {
    await file?.close()
  }
}

export async function saveCredentials(origin, token, env) {
  const credentials = { origin: normalizeOrigin(origin), token: validateToken(token) }
  const path = configPath(env)
  const temporary = join(dirname(path), `.credentials-${randomUUID()}`)
  let file
  let created = false
  try {
    await mkdir(dirname(path), { recursive: true, mode: privateDirectoryMode })
    await checkDirectory(path)
    await checkExistingFile(path)
    file = await open(temporary, 'wx', privateFileMode)
    created = true
    await file.writeFile(`${JSON.stringify(credentials)}\n`)
    await file.close()
    file = undefined
    await rename(temporary, path)
    created = false
  } catch (error) {
    throw configError(error)
  } finally {
    await file?.close()
    if (created) await unlink(temporary).catch(() => {})
  }
}

export async function clearCredentials(env) {
  const path = configPath(env)
  try {
    await checkDirectory(path)
    await checkExistingFile(path)
    await unlink(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw configError(error)
  }
}
