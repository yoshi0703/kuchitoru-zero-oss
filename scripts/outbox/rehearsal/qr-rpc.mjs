import { readFileSync } from 'node:fs'

// This process runs inside the rehearsal's internal Docker network.
const { schema, name, params, token } = JSON.parse(readFileSync(0, 'utf8'))
const response = await fetch('http://rehearsal-postgrest:3000/rpc/' + name, {
  method: 'POST',
  headers: {
    authorization: 'Bearer ' + token,
    'content-profile': schema,
    'content-type': 'application/json',
  },
  body: JSON.stringify(params),
  redirect: 'error',
  signal: AbortSignal.timeout(5_000),
})
const data = await response.json()
process.stdout.write(JSON.stringify(response.ok ? { data, error: null } : { data: null, error: data }))
