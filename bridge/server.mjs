#!/usr/bin/env node
// Local bridge that lets the game's AI players think with the Claude CLI on this machine
// (your Claude Code login) instead of an API key. No dependencies: `node bridge/server.mjs`.
//
// The game page (host's browser) POSTs a prompt here; this runs `claude -p` with every tool
// switched off and returns the structured answer. It listens on localhost only and answers
// only pages from the allowed origins below.
//
// Options:  --port 8765   --model <name>   --origin <https://your.site> (repeatable)
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const opt = (name) => args.flatMap((a, i) => (a === '--' + name && args[i + 1] ? [args[i + 1]] : []))
const PORT = Number(opt('port')[0] || 8765)
const MODEL = opt('model')[0]
const ORIGINS = new Set([
  'https://acensia.github.io',
  'http://localhost:5173',
  'http://localhost:4173',
  ...opt('origin'),
])
const EFFORTS = new Set(['low', 'medium', 'high'])
const workdir = mkdtempSync(join(tmpdir(), 'byeolitgi-bridge-')) // empty folder: nothing for the CLI to read

function runClaude({ system, prompt, schema, effort }) {
  return new Promise((resolve, reject) => {
    const cli = [
      '-p',
      '--tools', '', // no tools at all: the model can only answer
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--setting-sources', '',
      '--output-format', 'json',
      '--system-prompt', system,
      '--json-schema', JSON.stringify(schema),
      '--effort', EFFORTS.has(effort) ? effort : 'low',
      ...(MODEL ? ['--model', MODEL] : []),
    ]
    const child = spawn('claude', cli, { cwd: workdir, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill(), 120_000)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(new Error(e.code === 'ENOENT' ? 'The `claude` command was not found on this machine.' : e.message))
    })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const res = JSON.parse(out)
        if (res.is_error || res.structured_output == null) throw new Error(res.result || 'no structured output')
        resolve(res.structured_output)
      } catch (e) {
        reject(new Error(`claude failed: ${e.message} ${err.trim().slice(0, 300)}`))
      }
    })
    child.stdin.end(prompt)
  })
}

// One CLI run at a time.
let queue = Promise.resolve()
const enqueue = (job) => {
  const run = queue.then(job, job)
  queue = run.catch(() => {})
  return run
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin
  const send = (status, body) => {
    res.writeHead(status, {
      'content-type': 'application/json',
      ...(ORIGINS.has(origin) && {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-private-network': 'true',
        vary: 'origin',
      }),
    })
    res.end(JSON.stringify(body))
  }
  // Only the game page may use this; other websites and origin-less requests are refused.
  if (!ORIGINS.has(origin)) return send(403, { error: 'origin not allowed' })
  if (req.method === 'OPTIONS') return send(204, {})
  if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true })
  if (req.method !== 'POST' || req.url !== '/move') return send(404, { error: 'not found' })

  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 64_000) return send(413, { error: 'too large' })
  }
  try {
    const m = JSON.parse(body)
    if (typeof m.system !== 'string' || typeof m.prompt !== 'string' || typeof m.schema !== 'object')
      return send(400, { error: 'bad request' })
    const started = Date.now()
    const output = await enqueue(() => runClaude(m))
    console.log(`move in ${((Date.now() - started) / 1000).toFixed(1)}s: ${JSON.stringify(output)}`)
    send(200, { output })
  } catch (e) {
    console.error(String(e.message))
    send(500, { error: String(e.message) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`별잇기 Claude CLI bridge on http://localhost:${PORT}`)
  console.log(`Allowed pages: ${[...ORIGINS].join(', ')}`)
  console.log('Leave this running while you host a game. Ctrl+C to stop.')
})
