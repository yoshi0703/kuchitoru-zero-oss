import { open } from 'node:fs/promises'
import { stdin, stdout, stderr } from 'node:process'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { clearCredentials, loadCredentials, maxTokenBytes, normalizeOrigin, saveCredentials } from './config.mjs'
import { ClientError, errorEnvelope } from './errors.mjs'
import { callDeveloperApi } from './http-client.mjs'
import { operations, toolDefinitions } from './operations.mjs'

const maxInputBytes = 128 * 1024

function flags(args, options) {
  try {
    return parseArgs({ args, options, strict: true }).values
  } catch {
    throw new ClientError('USAGE', 'Check the command options with kuchitoru --help.')
  }
}

function cliName(name) {
  return name.replaceAll('_', '-')
}

function usage() {
  return [
    'Kuchitoru Zero Community Developer API client',
    '',
    '  kuchitoru auth login --origin <origin> [--token-stdin]',
    '  kuchitoru auth logout',
    '  kuchitoru operations',
    '  kuchitoru <operation> [--location-id <id>] [--proposal-id <id>] [--limit <n>] [--cursor <cursor>]',
    '  kuchitoru <mutation> --input <file|->',
    '  kuchitoru <operation> --help',
    '',
    ...Object.entries(operations).map(([name, { description }]) => `  ${cliName(name).padEnd(20)} ${description}`),
    '',
  ].join('\n')
}

function writeJson(stream, value) {
  stream.write(`${JSON.stringify(value, null, 2)}\n`)
}

async function readLimited(stream, limit) {
  const chunks = []
  let total = 0
  for await (const chunk of stream) {
    total += chunk.length
    if (total > limit) throw new ClientError('INPUT_TOO_LARGE', 'The input exceeds the allowed size.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function readInput(path) {
  if (!path || stdin.isTTY && path === '-') {
    throw new ClientError('USAGE', 'Provide a JSON file or pipe JSON to --input -.')
  }
  try {
    if (path === '-') return JSON.parse(await readLimited(stdin, maxInputBytes))
    const file = await open(path, 'r')
    try {
      return JSON.parse(await readLimited(file.createReadStream({ autoClose: false }), maxInputBytes))
    } finally {
      await file.close()
    }
  } catch (error) {
    if (error instanceof ClientError) throw error
    throw new ClientError('INVALID_ARGUMENTS', 'Could not read a JSON operation input.')
  }
}

async function readToken(fromPipe) {
  if (fromPipe) {
    if (stdin.isTTY) throw new ClientError('USAGE', 'Pipe a token to --token-stdin or use the hidden prompt.')
    return (await readLimited(stdin, maxTokenBytes + 2)).replace(/\r?\n$/, '')
  }
  if (!stdin.isTTY) throw new ClientError('USAGE', 'Use a terminal for the hidden prompt or pipe a token to --token-stdin.')

  const prompt = createInterface({ input: stdin, terminal: true, historySize: 0 })
  try {
    return await new Promise((resolve, reject) => {
      prompt.once('line', resolve)
      prompt.once('SIGINT', () => prompt.close())
      prompt.once('close', () => reject(new ClientError('USAGE', 'Token entry was cancelled.')))
      stderr.write('Scoped bearer token: ')
    })
  } finally {
    prompt.close()
    stderr.write('\n')
  }
}

async function authenticate(command, args) {
  if (command === 'login') {
    const options = flags(args, { origin: { type: 'string' }, 'token-stdin': { type: 'boolean' } })
    const origin = normalizeOrigin(options.origin)
    await saveCredentials(origin, await readToken(options['token-stdin']))
    writeJson(stdout, { data: { origin, saved: true } })
    return
  }
  if (command === 'logout') {
    flags(args, {})
    await clearCredentials()
    writeJson(stdout, { data: { removed: true } })
    return
  }
  throw new ClientError('USAGE', 'Choose auth login or auth logout.')
}

async function operationInput(operation, args) {
  if (operation.method === 'POST') {
    return readInput(flags(args, { input: { type: 'string' } }).input)
  }
  const readFlags = {
    'location-id': 'locationId',
    'group-id': 'groupId',
    'proposal-id': 'proposalId',
    limit: 'limit',
    cursor: 'cursor',
  }
  const options = Object.fromEntries(Object.entries(readFlags)
    .filter(([, key]) => Object.hasOwn(operation.inputSchema.properties, key))
    .map(([flag]) => [flag, { type: 'string' }]))
  return Object.fromEntries(Object.entries(flags(args, options)).map(([flag, value]) => [
    readFlags[flag],
    flag === 'limit' ? (/^\d+$/.test(value) ? Number(value) : NaN) : value,
  ]))
}

async function run([command, ...args]) {
  if (command === undefined || (['--help', '-h'].includes(command) && args.length === 0)) {
    stdout.write(usage())
    return
  }
  if (command === 'auth') {
    await authenticate(args[0], args.slice(1))
    return
  }
  if (command === 'operations') {
    flags(args, {})
    writeJson(stdout, { data: toolDefinitions() })
    return
  }

  const name = command.replaceAll('-', '_')
  if (!Object.hasOwn(operations, name)) {
    throw new ClientError('USAGE', 'Choose a listed operation from kuchitoru --help.')
  }
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    writeJson(stdout, { data: toolDefinitions().find((tool) => tool.name === operations[name].toolName) })
    return
  }
  const input = await operationInput(operations[name], args)
  writeJson(stdout, await callDeveloperApi(loadCredentials, name, input))
}

export async function runCli(args) {
  try {
    await run(args)
  } catch (error) {
    const payload = errorEnvelope(error)
    writeJson(stderr, payload)
    process.exitCode = ['USAGE', 'INVALID_ARGUMENTS'].includes(payload.error.code) ? 2 : 1
  }
}
