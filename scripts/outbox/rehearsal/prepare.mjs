import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { destinationKey } from '../signature.mjs'

const [directory, workflowPath] = process.argv.slice(2)
const makeKey = () => randomBytes(32).toString('hex')
const master = makeKey()
const writerPassword = makeKey()
const gatewayPassword = makeKey()
const jwtKey = makeKey()
const save = (file, value) => writeFileSync(join(directory, file), value, { mode: 0o600 })
const workflow = JSON.parse(readFileSync(workflowPath, 'utf8'))
workflow.id = 'OutboxRehearsal1'
const postgresNode = workflow.nodes.find((node) => node.name === 'Record event once')
const credentials = { id: 'OutboxReceiver01', name: 'Rehearsal Postgres' }
postgresNode.credentials = { postgres: credentials }
save('workflow.json', JSON.stringify(workflow))
save('credentials.json', JSON.stringify([{
  ...credentials,
  type: 'postgres',
  data: {
    host: 'rehearsal-postgres',
    port: 5432,
    database: 'postgres',
    user: 'outbox_receiver',
    password: writerPassword,
    ssl: 'disable',
  },
}]))
save('master.key', master)
save('postgres.env', [
  'POSTGRES_PASSWORD=' + makeKey(),
  'OUTBOX_REHEARSAL_WRITER_PASSWORD=' + writerPassword,
  'OUTBOX_REHEARSAL_GATEWAY_PASSWORD=' + gatewayPassword,
  '',
].join('\n'))
save('postgrest.env', [
  `PGRST_DB_URI=postgres://outbox_qr_gateway:${gatewayPassword}@rehearsal-postgres:5432/postgres`,
  'PGRST_DB_SCHEMAS=api',
  'PGRST_DB_ANON_ROLE=anon',
  'PGRST_OPENAPI_MODE=disabled',
  'PGRST_JWT_SECRET=' + jwtKey,
  '',
].join('\n'))
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const unsigned = [
  encode({ alg: 'HS256', typ: 'JWT' }),
  encode({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 900 }),
].join('.')
save('qr.jwt', unsigned + '.' + createHmac('sha256', jwtKey).update(unsigned).digest('base64url'))
save('n8n.env', [
  'OUTBOX_DESTINATION_KEY=' + destinationKey(master, 'e1000000-0000-4000-8000-000000000003').toString('hex'),
  'N8N_ENCRYPTION_KEY=' + makeKey(),
  'N8N_LISTEN_ADDRESS=127.0.0.1',
  'N8N_HOST=127.0.0.1',
  'N8N_DIAGNOSTICS_ENABLED=false',
  'N8N_VERSION_NOTIFICATIONS_ENABLED=false',
  'N8N_TEMPLATES_ENABLED=false',
  'N8N_PERSONALIZATION_ENABLED=false',
  'N8N_COMMUNITY_PACKAGES_ENABLED=false',
  'N8N_PUBLIC_API_DISABLED=true',
  'N8N_BLOCK_ENV_ACCESS_IN_NODE=false',
  'N8N_RUNNERS_ENABLED=true',
  'NODE_FUNCTION_ALLOW_BUILTIN=crypto',
  'N8N_LOG_LEVEL=error',
  'N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=true',
  '',
].join('\n'))
