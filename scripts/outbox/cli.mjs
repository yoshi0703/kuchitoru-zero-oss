import { DestinationDenied } from './destination.mjs'
import { destinationKey, uuid } from './signature.mjs'
import { registerDestination, runBatch } from './worker.mjs'

function databaseRpc(env) {
  const url = new URL(env.SUPABASE_URL)
  const loopbackHttp = url.protocol === 'http:' &&
    ['127.0.0.1', '[::1]'].includes(url.hostname)
  if ((!loopbackHttp && url.protocol !== 'https:') ||
    url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('INVALID_OUTBOX_DATABASE_URL')
  }
  const key = env.SUPABASE_SECRET_KEY
  if (typeof key !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(key)) {
    throw new Error('INVALID_OUTBOX_DATABASE_KEY')
  }
  const headers = { apikey: key, 'content-profile': 'api', 'content-type': 'application/json' }
  if (key.split('.').length === 3) headers.authorization = 'Bearer ' + key

  return async (name, params = {}) => {
    const response = await fetch(new URL('/rest/v1/rpc/' + name, url), {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('OUTBOX_DATABASE_REQUEST_FAILED')
    }
    return await response.json()
  }
}

async function main([command, id, url, recipientTokenId, ...extra], env) {
  if (extra.length === 0) {
    if (command === 'register' && id && url && recipientTokenId) {
      return await registerDestination(databaseRpc(env), id, url, recipientTokenId)
    }
    if (command === 'enable-feedback' && uuid.test(id) && url && recipientTokenId === undefined) {
      return await databaseRpc(env)('internal_outbox_enable_feedback_disclosure', {
        p_destination_id: id,
        p_recipient_label: url,
      })
    }
    if (command === 'disable-feedback' && uuid.test(id) && url === undefined) {
      return await databaseRpc(env)('internal_outbox_disable_feedback_disclosure', { p_disclosure_id: id })
    }
    if (command === 'disable' && uuid.test(id) && url === undefined && recipientTokenId === undefined) {
      return await databaseRpc(env)('internal_outbox_disable_destination', { p_destination_id: id })
    }
    if (command === 'signing-key' && uuid.test(id) && url === undefined) {
      return destinationKey(env.OUTBOX_SIGNING_KEY, id).toString('hex')
    }
    if (command === 'run' && id === undefined) {
      const key = env.OUTBOX_SIGNING_KEY
      if (!/^[0-9a-fA-F]{64}$/.test(key ?? '')) throw new Error('INVALID_OUTBOX_SIGNING_CONFIGURATION')
      return { settled: await runBatch(databaseRpc(env), key) }
    }
  }
  throw new Error('Usage: cli.mjs register <store-uuid> <url> <recipient-token-uuid> | enable-feedback <destination-uuid> <public-recipient-label> | disable-feedback <disclosure-uuid> | disable <destination-uuid> | signing-key <destination-uuid> | run')
}

if (import.meta.main) {
  try {
    const result = await main(process.argv.slice(2), process.env)
    console.log(result)
  } catch (error) {
    // Runtime exceptions can include destination URLs, paths, and network details.
    console.error(error instanceof DestinationDenied ? error.message : 'OUTBOX_COMMAND_FAILED')
    process.exitCode = 1
  }
}
