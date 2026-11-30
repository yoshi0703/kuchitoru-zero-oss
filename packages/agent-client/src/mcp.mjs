import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline'
import { loadCredentials } from './config.mjs'
import { errorEnvelope } from './errors.mjs'
import { callDeveloperApi } from './http-client.mjs'
import { operationForTool, prepareOperation, toolDefinitions } from './operations.mjs'
import { isObject } from './schema.mjs'

const serverInfo = { name: 'kuchitoru-zero-community', version: '0.1.0' }
const protocolVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const structuredOutputVersions = new Set(['2025-11-25', '2025-06-18'])
const maxLineBytes = 256 * 1024

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function validId(id) {
  return typeof id === 'string' || Number.isSafeInteger(id)
}

function validInitialize(params) {
  return typeof params?.protocolVersion === 'string' && isObject(params.capabilities) &&
    isObject(params.clientInfo) && typeof params.clientInfo.name === 'string' &&
    typeof params.clientInfo.version === 'string'
}

export async function runStdio() {
  let protocolVersion
  let ready = false

  function toolResult(value, isError = false) {
    const result = { content: [{ type: 'text', text: JSON.stringify(value) }] }
    if (!isError && structuredOutputVersions.has(protocolVersion)) result.structuredContent = value
    if (isError) result.isError = true
    return result
  }

  async function dispatch(message) {
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
        (Object.hasOwn(message, 'id') && !validId(message.id))) {
      return rpcError(null, -32600, 'Invalid Request')
    }
    const { id, method, params } = message
    if (id === undefined) {
      if (method === 'notifications/initialized' && protocolVersion) ready = true
      return undefined
    }
    if (params !== undefined && !isObject(params)) return rpcError(id, -32602, 'Invalid params')
    if (method === 'ping') return rpcResult(id, {})
    if (method === 'initialize') {
      if (protocolVersion) return rpcError(id, -32600, 'Already initialized')
      if (!validInitialize(params)) return rpcError(id, -32602, 'Invalid initialize params')
      protocolVersion = protocolVersions.includes(params.protocolVersion) ? params.protocolVersion : protocolVersions[0]
      return rpcResult(id, { protocolVersion, capabilities: { tools: {} }, serverInfo })
    }
    if (!ready) return rpcError(id, -32002, 'Complete MCP initialization first')
    if (method === 'tools/list') {
      if (params?.cursor !== undefined) return rpcError(id, -32602, 'This tool list is not paginated')
      return rpcResult(id, { tools: toolDefinitions(structuredOutputVersions.has(protocolVersion)) })
    }
    if (method === 'tools/call') {
      const operation = operationForTool(params?.name)
      if (operation === undefined) {
        return rpcError(id, -32602, 'Use a supported tool name from tools/list')
      }
      const input = Object.hasOwn(params, 'arguments') ? params.arguments : {}
      try {
        prepareOperation(operation, input)
      } catch (error) {
        return rpcError(id, -32602, errorEnvelope(error).error.message)
      }
      try {
        const result = await callDeveloperApi(loadCredentials, operation, input)
        return rpcResult(id, toolResult(result))
      } catch (error) {
        return rpcResult(id, toolResult(errorEnvelope(error), true))
      }
    }
    return rpcError(id, -32601, 'Method not found')
  }

  const lines = createInterface({ input: stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    let reply
    if (Buffer.byteLength(line) > maxLineBytes) {
      reply = rpcError(null, -32600, 'Message too large')
    } else {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        reply = rpcError(null, -32700, 'Parse error')
      }
      if (!reply) {
        try {
          reply = await dispatch(message)
        } catch {
          reply = rpcError(validId(message?.id) ? message.id : null, -32603, 'Internal error')
        }
      }
    }
    if (reply) await new Promise((resolve, reject) => {
      stdout.write(`${JSON.stringify(reply)}\n`, (error) => error ? reject(error) : resolve())
    })
  }
}
