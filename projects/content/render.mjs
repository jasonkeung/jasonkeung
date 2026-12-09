#!/usr/bin/env node
// Tiny World · Coffee Street — zero-dependency MP4 exporter.
//
// Renders the page headlessly in Chrome, drives `window.__tinyWorld.renderAt()`
// frame by frame over the DevTools protocol, and pipes 1080×1920 PNG frames
// straight into ffmpeg. No npm packages: Node 24 built-ins only.
//
//   node projects/content/render.mjs --out coffee-street.mp4
//   node projects/content/render.mjs --seed 7 --audio music.mp3
//   node projects/content/render.mjs --trace trace.json --max-seconds 2
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { demo } from './simulation.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)))
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
const FFMPEG = process.env.FFMPEG_PATH ?? '/usr/bin/ffmpeg'

// Emulated viewport. deviceScaleFactor 2 makes every screenshot exactly 1080×1920.
const WIDTH = 540
const HEIGHT = 960
const SCALE = 2
const OUTPUT_WIDTH = WIDTH * SCALE
const OUTPUT_HEIGHT = HEIGHT * SCALE

const USAGE = `Tiny World · Coffee Street — MP4 exporter

Usage:
  node projects/content/render.mjs [options]

Options:
  --out <path>          Output MP4 (default: projects/content/coffee-street.mp4)
  --fps <n>             Frames per second, integer 1–60 (default: 30)
  --seed <n>            Seed for the built-in demo strategy (default: 42)
  --trace <path>        Load a generated/exported trace JSON instead of a seed
  --storyboard <path>   Load a storyboard JSON
  --audio <path>        MP3/WAV/M4A to mux in (encoded as AAC, trimmed to video)
  --max-seconds <n>     Stop after n seconds (handy for quick smoke tests)
  --help, -h            Show this help and exit

Environment:
  CHROME_PATH           Chrome binary (default: /usr/bin/google-chrome)
  FFMPEG_PATH           ffmpeg binary (default: /usr/bin/ffmpeg)

Examples:
  node projects/content/render.mjs
  node projects/content/render.mjs --out out/street.mp4 --fps 60 --seed 7
  node projects/content/render.mjs --trace trace.json --audio bed.mp3
  node projects/content/render.mjs --max-seconds 2 --out smoke.mp4
`

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

function fail(message) {
  console.error(`render: ${message}`)
  process.exit(1)
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function takeValue(argv, index, flag) {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) fail(`${flag} needs a value`)
  return value
}

function parseArgs(argv) {
  const options = {
    out: resolve(ROOT, 'coffee-street.mp4'),
    fps: 30,
    seed: 42,
    trace: undefined,
    storyboard: undefined,
    audio: undefined,
    maxSeconds: undefined,
    help: false,
  }

  // Support both `--flag value` and `--flag=value`.
  const args = []
  for (const arg of argv) {
    const match = /^(--[a-z-]+)=(.*)$/.exec(arg)
    if (match) args.push(match[1], match[2])
    else args.push(arg)
  }

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    switch (arg) {
      case '--help':
      case '-h':
        options.help = true
        break
      case '--out':
        options.out = resolve(process.cwd(), takeValue(args, index++, arg))
        break
      case '--fps': {
        const raw = takeValue(args, index++, arg)
        const fps = Number(raw)
        if (!Number.isInteger(fps) || fps < 1 || fps > 60) fail(`--fps must be an integer 1–60 (got ${raw})`)
        options.fps = fps
        break
      }
      case '--seed': {
        const raw = takeValue(args, index++, arg)
        const seed = Number(raw)
        if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) fail(`--seed must be an integer 0–${0xffffffff} (got ${raw})`)
        options.seed = seed
        break
      }
      case '--trace':
        options.trace = resolve(process.cwd(), takeValue(args, index++, arg))
        break
      case '--storyboard':
        options.storyboard = resolve(process.cwd(), takeValue(args, index++, arg))
        break
      case '--audio':
        options.audio = resolve(process.cwd(), takeValue(args, index++, arg))
        break
      case '--max-seconds': {
        const raw = takeValue(args, index++, arg)
        const seconds = Number(raw)
        if (!Number.isFinite(seconds) || seconds <= 0) fail(`--max-seconds must be a positive number (got ${raw})`)
        options.maxSeconds = seconds
        break
      }
      default:
        fail(`unknown option ${arg} (try --help)`)
    }
  }

  return options
}

// ---------------------------------------------------------------------------
// Static file server (same surface as serve.mjs, ephemeral port)
// ---------------------------------------------------------------------------

function startServer() {
  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'X-Content-Type-Options': 'nosniff',
      })
      response.end(body)
    }

    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return send(405, 'Method Not Allowed\n')

      const url = new URL(request.url ?? '/', 'http://localhost')
      let pathname
      try {
        pathname = decodeURIComponent(url.pathname)
      } catch {
        return send(400, 'Bad Request\n')
      }
      if (pathname.includes('\0')) return send(400, 'Bad Request\n')
      if (pathname.endsWith('/')) pathname += 'index.html'

      const candidate = resolve(ROOT, '.' + pathname)
      if (candidate !== ROOT && !candidate.startsWith(ROOT + sep)) return send(403, 'Forbidden\n')

      let info
      try {
        info = await stat(candidate)
      } catch {
        return send(404, 'Not Found\n')
      }
      if (!info.isFile()) return send(404, 'Not Found\n')

      const type = CONTENT_TYPES[extname(candidate).toLowerCase()] ?? 'application/octet-stream'
      response.writeHead(200, {
        'Content-Type': type,
        'Content-Length': info.size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      if (request.method === 'HEAD') return response.end()

      const stream = createReadStream(candidate)
      stream.on('error', () => response.destroy())
      stream.pipe(response)
    } catch {
      if (!response.headersSent) send(500, 'Internal Server Error\n')
      else response.destroy()
    }
  })

  return new Promise((resolveServer, rejectServer) => {
    server.once('error', rejectServer)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectServer)
      resolveServer({ server, port: server.address().port })
    })
  })
}

// ---------------------------------------------------------------------------
// Chrome + DevTools protocol
// ---------------------------------------------------------------------------

async function launchChrome(userDataDir) {
  const child = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    `--force-device-scale-factor=${SCALE}`,
    '--hide-scrollbars',
    '--mute-audio',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  let log = ''
  const endpoint = await new Promise((resolveEndpoint, rejectEndpoint) => {
    const timer = setTimeout(() => {
      rejectEndpoint(new Error(`Chrome did not report a DevTools endpoint within 30s.\n${log.slice(-4000)}`))
    }, 30_000)

    const onData = chunk => {
      log += chunk
      if (log.length > 200_000) log = log.slice(-100_000)
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(log)
      if (match) {
        clearTimeout(timer)
        resolveEndpoint(match[1])
      }
    }
    const onClose = code => {
      clearTimeout(timer)
      rejectEndpoint(new Error(`Chrome exited before DevTools was ready (code ${code}).\n${log.slice(-4000)}`))
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.once('error', error => {
      clearTimeout(timer)
      rejectEndpoint(error)
    })
    child.once('close', onClose)
  })

  return { child, endpoint }
}

async function findPageTarget(endpoint) {
  const { port } = new URL(endpoint)
  const base = `http://127.0.0.1:${port}`

  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`${base}/json/list`)
      if (response.ok) {
        const targets = await response.json()
        const page = targets.find(target => target.type === 'page' && target.webSocketDebuggerUrl)
        if (page) return page.webSocketDebuggerUrl
      }
    } catch {
      // DevTools HTTP endpoint may not be listening yet.
    }

    // No page target yet — ask Chrome to open one (newer Chrome only allows PUT).
    if (attempt === 10) {
      for (const method of ['PUT', 'GET']) {
        try {
          const created = await fetch(`${base}/json/new?about:blank`, { method })
          if (created.ok) break
        } catch {
          // ignore and keep polling
        }
      }
    }
    await sleep(100)
  }

  throw new Error('Chrome exposed no page target to drive')
}

function waitForOpen(socket) {
  return new Promise((resolveOpen, rejectOpen) => {
    const cleanup = () => {
      socket.removeEventListener('open', onOpen)
      socket.removeEventListener('error', onError)
      socket.removeEventListener('close', onClose)
    }
    const onOpen = () => {
      cleanup()
      resolveOpen()
    }
    const onError = event => {
      cleanup()
      rejectOpen(new Error(`DevTools WebSocket failed: ${event?.message ?? event?.error?.message ?? 'unknown error'}`))
    }
    const onClose = () => {
      cleanup()
      rejectOpen(new Error('DevTools WebSocket closed before it opened'))
    }
    socket.addEventListener('open', onOpen)
    socket.addEventListener('error', onError)
    socket.addEventListener('close', onClose)
  })
}

class CdpSession {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.pageErrors = []

    socket.addEventListener('message', event => {
      const text = typeof event.data === 'string'
        ? event.data
        : Buffer.from(event.data).toString('utf8')
      let message
      try {
        message = JSON.parse(text)
      } catch {
        return
      }

      if (message.id !== undefined) {
        const entry = this.pending.get(message.id)
        if (!entry) return
        this.pending.delete(message.id)
        if (message.error) {
          entry.reject(new Error(`${entry.method}: ${message.error.message}${message.error.data ? ` (${message.error.data})` : ''}`))
        } else {
          entry.resolve(message.result)
        }
        return
      }

      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params?.exceptionDetails
        this.pageErrors.push(details?.exception?.description ?? details?.text ?? 'uncaught exception')
      } else if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        const line = (message.params.args ?? []).map(arg => arg.value ?? arg.description ?? '').join(' ')
        this.pageErrors.push(line)
      }
    })
  }

  send(method, params = {}, timeoutMs = 60_000) {
    const id = this.nextId++
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectCall(new Error(`${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pending.set(id, {
        method,
        resolve: value => {
          clearTimeout(timer)
          resolveCall(value)
        },
        reject: error => {
          clearTimeout(timer)
          rejectCall(error)
        },
      })

      try {
        this.socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        rejectCall(error)
      }
    })
  }

  async evaluate(expression, timeoutMs = 60_000) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    }, timeoutMs)

    if (result.exceptionDetails) {
      const details = result.exceptionDetails
      throw new Error(details.exception?.description ?? details.text ?? 'evaluation failed')
    }
    return result.result?.value
  }

  close() {
    try {
      this.socket.close()
    } catch {
      // already gone
    }
  }
}

// ---------------------------------------------------------------------------
// ffmpeg
// ---------------------------------------------------------------------------

function createEncoder(args) {
  const child = spawn(FFMPEG, args, { stdio: ['pipe', 'ignore', 'pipe'] })
  const state = { error: null, stderr: '' }

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => {
    state.stderr = (state.stderr + chunk).slice(-8000)
  })
  child.stdin.on('error', error => {
    state.error ??= error
  })
  child.stdin.on('close', () => {
    state.error ??= new Error('ffmpeg closed its input early')
  })

  const done = new Promise((resolveDone, rejectDone) => {
    child.once('error', rejectDone)
    child.once('close', code => {
      if (code === 0) resolveDone()
      else rejectDone(new Error(`ffmpeg exited with code ${code}\n${state.stderr.trim()}`))
    })
  })

  return { child, state, done }
}

function writeWithBackpressure(encoder, buffer) {
  if (encoder.state.error) return Promise.reject(encoder.state.error)

  const stdin = encoder.child.stdin
  if (stdin.write(buffer)) return Promise.resolve()

  return new Promise((resolveWrite, rejectWrite) => {
    const cleanup = () => {
      stdin.off('drain', onDrain)
      stdin.off('error', onError)
      stdin.off('close', onClose)
    }
    const onDrain = () => {
      cleanup()
      resolveWrite()
    }
    const onError = error => {
      cleanup()
      rejectWrite(error)
    }
    const onClose = () => {
      cleanup()
      rejectWrite(new Error('ffmpeg closed its input early'))
    }
    stdin.once('drain', onDrain)
    stdin.once('error', onError)
    stdin.once('close', onClose)
  })
}

function pngSize(buffer) {
  // PNG: 8-byte signature, then a 4-byte length, "IHDR", width, height.
  if (buffer.length < 24 || buffer.readUInt32BE(12) !== 0x49484452) return null
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

function jsonLiteral(value) {
  return JSON.stringify(value)
    .replace(/[\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16)}`)
}

async function loadIntoPage(cdp, method, payload) {
  const expression = `(async () => {
    const api = window.__tinyWorld
    if (!api || typeof api.${method} !== 'function') throw new Error('window.__tinyWorld.${method} is not available')
    await api.${method}(${jsonLiteral(payload)})
    return true
  })()`
  await cdp.evaluate(expression, 120_000)
}

function frameExpression(timeMs) {
  // Await the app's render, then let the compositor paint. The rAF race against
  // a timer keeps headless Chrome from stalling if frames are being throttled.
  return `(async () => {
    const api = window.__tinyWorld
    if (!api || typeof api.renderAt !== 'function') throw new Error('window.__tinyWorld.renderAt is not available')
    await api.renderAt(${timeMs})
    await Promise.race([
      new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      new Promise(done => setTimeout(done, 250)),
    ])
    return true
  })()`
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(USAGE)
    return
  }

  const cleanupTasks = []
  const cleanup = async () => {
    while (cleanupTasks.length) {
      const task = cleanupTasks.pop()
      try {
        await task()
      } catch {
        // best effort
      }
    }
  }

  process.once('SIGINT', () => {
    console.error('\nrender: interrupted')
    cleanup().finally(() => process.exit(130))
  })

  try {
    await mkdir(dirname(options.out), { recursive: true })

    const { server, port } = await startServer()
    cleanupTasks.push(() => new Promise(done => {
      server.closeAllConnections?.()
      server.close(() => done())
    }))
    console.log(`Serving ${ROOT} at http://127.0.0.1:${port}/`)

    const userDataDir = await mkdtemp(resolve(tmpdir(), 'tiny-world-render-'))
    cleanupTasks.push(() => rm(userDataDir, { recursive: true, force: true }))

    const { child: chrome, endpoint } = await launchChrome(userDataDir)
    cleanupTasks.push(async () => {
      if (chrome.exitCode !== null || chrome.signalCode !== null) return
      chrome.kill('SIGTERM')
      const exited = await Promise.race([
        new Promise(done => chrome.once('exit', () => done(true))),
        sleep(3000).then(() => false),
      ])
      if (!exited) chrome.kill('SIGKILL')
    })

    const pageSocketUrl = await findPageTarget(endpoint)
    const socket = new WebSocket(pageSocketUrl)
    await waitForOpen(socket)
    const cdp = new CdpSession(socket)
    cleanupTasks.push(async () => cdp.close())

    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')

    const applyMetrics = () => cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: SCALE,
      mobile: true,
    })
    await applyMetrics()

    console.log('Navigating to the video surface…')
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/?mode=video` })

    const readyDeadline = Date.now() + 30_000
    let ready = false
    while (Date.now() < readyDeadline) {
      ready = await cdp.evaluate('Boolean(window.__tinyWorld && window.__tinyWorld.ready)')
      if (ready) break
      await sleep(100)
    }
    if (!ready) {
      const errors = cdp.pageErrors.slice(-5)
      throw new Error([
        'window.__tinyWorld.ready never became true after 30s.',
        'The page must expose the video API (ready/loadTrace/loadStoryboard/getDurationMs/renderAt).',
        ...errors,
      ].join('\n'))
    }

    // Guarantee the capture surface is the emulated one even if the page
    // tried to resize it.
    await applyMetrics()

    if (options.trace) {
      const trace = JSON.parse(await readFile(options.trace, 'utf8'))
      await loadIntoPage(cdp, 'loadTrace', trace)
      console.log(`Loaded trace ${options.trace}`)
    } else if (options.seed !== 42) {
      await loadIntoPage(cdp, 'loadTrace', demo(options.seed))
      console.log(`Loaded demo(seed=${options.seed})`)
    }

    if (options.storyboard) {
      const storyboard = JSON.parse(await readFile(options.storyboard, 'utf8'))
      await loadIntoPage(cdp, 'loadStoryboard', storyboard)
      console.log(`Loaded storyboard ${options.storyboard}`)
    }

    let durationMs = await cdp.evaluate('window.__tinyWorld.getDurationMs()')
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      throw new Error(`window.__tinyWorld.getDurationMs() returned ${durationMs}`)
    }
    if (options.maxSeconds !== undefined) {
      durationMs = Math.min(durationMs, options.maxSeconds * 1000)
    }

    const { fps } = options
    const totalFrames = Math.max(1, Math.ceil((durationMs / 1000) * fps))
    console.log(`Rendering ${totalFrames} frames at ${fps} fps (${(totalFrames / fps).toFixed(2)}s, ${OUTPUT_WIDTH}×${OUTPUT_HEIGHT})…`)

    const ffmpegArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'png',
      '-r', String(fps),
      '-i', 'pipe:0',
    ]
    if (options.audio) ffmpegArgs.push('-i', options.audio)
    ffmpegArgs.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
    )
    if (options.audio) ffmpegArgs.push('-c:a', 'aac', '-b:a', '192k', '-shortest')
    ffmpegArgs.push(options.out)

    const encoder = createEncoder(ffmpegArgs)
    cleanupTasks.push(async () => {
      if (encoder.child.exitCode !== null || encoder.child.signalCode !== null) return
      encoder.child.stdin.destroy()
      encoder.child.kill('SIGTERM')
      await sleep(300)
      if (encoder.child.exitCode === null) encoder.child.kill('SIGKILL')
    })

    let measured = null
    const started = Date.now()

    for (let frame = 0; frame < totalFrames; frame++) {
      const timeMs = (frame * 1000) / fps
      await cdp.evaluate(frameExpression(timeMs), 120_000)

      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      }, 60_000)

      const buffer = Buffer.from(shot.data, 'base64')
      if (!measured) {
        measured = pngSize(buffer)
        if (measured && (measured.width !== OUTPUT_WIDTH || measured.height !== OUTPUT_HEIGHT)) {
          console.warn(`render: warning — frame size is ${measured.width}×${measured.height}, expected ${OUTPUT_WIDTH}×${OUTPUT_HEIGHT}`)
        }
      }

      await writeWithBackpressure(encoder, buffer)

      if (frame === 0 || (frame + 1) % 30 === 0 || frame + 1 === totalFrames) {
        const percent = Math.round(((frame + 1) / totalFrames) * 100)
        console.log(`  frame ${frame + 1}/${totalFrames} (${percent}%)`)
      }
    }

    encoder.child.stdin.end()
    await encoder.done

    const { size } = await stat(options.out)
    const seconds = totalFrames / fps
    const resolution = measured ? `${measured.width}x${measured.height}` : `${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}`

    console.log('')
    console.log(`✔ ${options.out}`)
    console.log(`  ${resolution} · ${fps} fps · ${totalFrames} frames · ${seconds.toFixed(2)}s`)
    console.log(`  ${(size / 1024 / 1024).toFixed(2)} MB · rendered in ${((Date.now() - started) / 1000).toFixed(1)}s`)
    if (cdp.pageErrors.length) {
      console.warn(`  (page reported ${cdp.pageErrors.length} error(s); last: ${cdp.pageErrors.at(-1)})`)
    }
  } finally {
    await cleanup()
  }
}

await main().catch(error => {
  console.error(`render: ${error?.message ?? error}`)
  process.exit(1)
})
