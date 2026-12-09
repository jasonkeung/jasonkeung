#!/usr/bin/env node
// Tiny, zero-dependency static server for Tiny World · Coffee Street.
// Usage: node serve.mjs [port]   (or set PORT=... in the environment)
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)))
const DEFAULT_PORT = 4173

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
}

function parsePort(raw) {
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid port: ${raw}`)
    process.exit(1)
  }
  return port
}

const port = parsePort(process.argv[2] ?? process.env.PORT ?? DEFAULT_PORT)

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  })
  response.end(body)
}

// Resolve a URL pathname to a file inside ROOT, or null if it escapes ROOT.
function resolveWithinRoot(pathname) {
  const candidate = resolve(ROOT, '.' + pathname)
  if (candidate !== ROOT && !candidate.startsWith(ROOT + sep)) return null
  return candidate
}

const server = createServer(async (request, response) => {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(response, 405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' })
      return
    }

    const url = new URL(request.url ?? '/', 'http://localhost')
    let pathname
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      send(response, 400, 'Bad Request\n')
      return
    }
    if (pathname.includes('\0')) {
      send(response, 400, 'Bad Request\n')
      return
    }
    if (pathname.endsWith('/')) pathname += 'index.html'

    let filePath = resolveWithinRoot(pathname)
    if (!filePath) {
      send(response, 403, 'Forbidden\n')
      return
    }

    let info
    try {
      info = await stat(filePath)
    } catch {
      send(response, 404, 'Not Found\n')
      return
    }

    // Serve a directory's index.html (e.g. /sub -> /sub/index.html).
    if (info.isDirectory()) {
      filePath = resolveWithinRoot(pathname.replace(/\/?$/, '/') + 'index.html')
      if (!filePath) {
        send(response, 403, 'Forbidden\n')
        return
      }
      try {
        info = await stat(filePath)
      } catch {
        send(response, 404, 'Not Found\n')
        return
      }
    }

    if (!info.isFile()) {
      send(response, 404, 'Not Found\n')
      return
    }

    const type = CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
    response.writeHead(200, {
      'Content-Type': type,
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })

    if (request.method === 'HEAD') {
      response.end()
      return
    }

    const stream = createReadStream(filePath)
    stream.on('error', () => response.destroy())
    stream.pipe(response)
  } catch (error) {
    console.error(error)
    if (!response.headersSent) send(response, 500, 'Internal Server Error\n')
    else response.destroy()
  }
})

server.on('error', error => {
  console.error(`Server error: ${error.message}`)
  process.exit(1)
})

server.listen(port, () => {
  console.log(`Tiny World · Coffee Street running at http://localhost:${port}/`)
})
