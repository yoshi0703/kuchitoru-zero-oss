#!/usr/bin/env node
import { runStdio } from '../src/mcp.mjs'

try {
  await runStdio()
} catch {
  process.stderr.write('The local MCP stdio transport closed unexpectedly.\n')
  process.exitCode = 1
}
