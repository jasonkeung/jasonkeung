#!/usr/bin/env node
/**
 * End-to-end experiment: Tiny World 3D Bones -> OpenRouter Video API -> Remotion HUD Composite.
 *
 * Usage:
 *   node projects/content/experiment-openrouter-video.mjs <bones|generate|composite|compare|all>
 */
import {spawnSync} from 'node:child_process'
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const studioDir = join(scriptDir, 'studio')
const publicDir = join(studioDir, 'public')
const outDir = join(scriptDir, 'out', 'experiment')
const publicExpDir = join(publicDir, 'experiment')
const chromePath = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
const envFiles = [
  process.env.CONTENT_ENV,
  process.env.TINY_WORLD_ENV,
  join(os.homedir(), '.config', 'content', '.env'),
  join(os.homedir(), '.config', 'tiny-world', '.env'),
].filter(Boolean)

const CLIP_START = 0
const CLIP_END = 140 // 141 frames = 4.70s @ 30fps (fits cleanly inside a 5s AI clip)

const STYLE_PROMPT =
  'Transform this miniature 3D coffee street diorama into a lush, tactile Pixar and Laika stop-motion miniature film set. ' +
  'Warm late-morning golden sunlight with soft violet-blue shadows, handcrafted brick and painted wood storefronts, striped fabric awnings, ' +
  'cozy glowing cafe windows with faint espresso steam drifting out, textured stone sidewalk, lush sculpted miniature trees, ' +
  'and expressive stylized miniature clay characters walking smoothly along the street holding takeaway coffee cups. ' +
  'Preserve the exact camera framing, storefront layout, and vertical 9:16 miniature diorama composition. No floating text or UI overlays.'

const V2V_PROMPT =
  'Restyle this exact 3D miniature coffee street animation into a warm, sunlit handcrafted stop-motion Pixar/Laika miniature diorama. ' +
  'Keep the exact camera movement, building positions, awning colors, shop signage, trees, lamppost, and every walking character trajectory identical, ' +
  'while upgrading all surfaces to tactile miniature brick, painted wood, woven fabric awnings, warm glowing cafe glass, subtle steam, and expressive miniature figures. ' +
  'No text overlays.'

function run(cmd, args, {cwd = scriptDir, env = process.env, capture = false} = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
  })
  if (res.error) throw new Error(`${cmd} failed to start: ${res.error.message}`)
  if (res.status !== 0) {
    throw new Error(`${cmd} exited ${res.status}${res.stderr ? `:\n${res.stderr.trim()}` : ''}`)
  }
  return res
}

function ffprobe(file) {
  const res = run(
    'ffprobe',
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
    {capture: true},
  )
  return JSON.parse(res.stdout)
}

function loadApiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim()
  for (const file of envFiles) {
    if (!existsSync(file)) continue
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*OPENROUTER_API_KEY\s*=\s*(.+?)\s*$/)
      if (m) return m[1].replace(/^['"]|['"]$/g, '')
    }
  }
  throw new Error(`OPENROUTER_API_KEY not found in env or ${envFiles.join(', ')}`)
}

async function fetchKeyUsage(apiKey) {
  const res = await fetch('https://openrouter.ai/api/v1/key', {
    headers: {Authorization: `Bearer ${apiKey}`},
  })
  if (!res.ok) return null
  const json = await res.json()
  return json.data ?? json
}

function loadCoffeeInputs() {
  const trace = JSON.parse(readFileSync(join(scriptDir, 'trace-llm.json'), 'utf8'))
  const voRoot = join(studioDir, 'out', '.episode-vo')
  const cacheDirs = existsSync(voRoot)
    ? readdirSync(voRoot).filter((d) => d.startsWith('coffee-'))
    : []
  if (cacheDirs.length === 0) {
    throw new Error('No cached coffee VO found. Run `node projects/content/build-episode.mjs coffee --mode vo` first.')
  }
  const cacheDir = join(voRoot, cacheDirs[0])
  const current = JSON.parse(readFileSync(join(cacheDir, 'current.json'), 'utf8'))
  const takeDir = join(cacheDir, current.generation ?? current.take)
  const manifest = JSON.parse(readFileSync(join(takeDir, 'manifest.json'), 'utf8'))

  const targetVoDir = join(publicDir, 'audio', 'vo')
  mkdirSync(targetVoDir, {recursive: true})
  for (const file of readdirSync(takeDir)) {
    if (file.endsWith('.mp3') || file.endsWith('.json')) {
      copyFileSync(join(takeDir, file), join(targetVoDir, file))
    }
  }

  const shotWindows = manifest.shots.map((s) => ({
    id: s.id,
    startFrame: s.startFrame,
    endFrame: s.endFrame,
    words: s.words,
  }))
  const voiceover = manifest.shots.map((s) => ({
    startFrame: s.startFrame,
    src: s.src,
    volume: 1,
  }))

  return {trace, manifest, shotWindows, voiceover}
}

function remotionCli(args) {
  const env = {...process.env, TMPDIR: '/tmp'}
  const bin = join(studioDir, 'node_modules', '.bin', 'remotion')
  const common = ['--browser-executable', chromePath, '--gl', 'swangle']
  return run(bin, [...args, ...common], {cwd: studioDir, env})
}

function normalizeLoudness(inputMp4, outputMp4) {
  const measure = run(
    'ffmpeg',
    [
      '-nostdin', '-hide_banner', '-i', inputMp4,
      '-af', 'loudnorm=I=-14:TP=-1.2:LRA=11:print_format=json',
      '-f', 'null', '-',
    ],
    {capture: true},
  )
  const match = measure.stderr.match(/\{[\s\S]*"input_i"[\s\S]*?\}/)
  if (!match) {
    copyFileSync(inputMp4, outputMp4)
    return
  }
  const stats = JSON.parse(match[0])
  const filter = [
    'loudnorm=I=-14:TP=-1.2:LRA=11',
    `measured_I=${stats.input_i}`,
    `measured_TP=${stats.input_tp}`,
    `measured_LRA=${stats.input_lra}`,
    `measured_thresh=${stats.input_thresh}`,
    `offset=${stats.target_offset}`,
    'linear=true',
  ].join(':')
  run('ffmpeg', [
    '-nostdin', '-hide_banner', '-y', '-i', inputMp4,
    '-c:v', 'copy',
    '-af', filter,
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart',
    outputMp4,
  ])
}

function stepBones() {
  mkdirSync(outDir, {recursive: true})
  const {trace, manifest, shotWindows, voiceover} = loadCoffeeInputs()
  const tmp = mkdtempSync(join('/tmp', 'tw-exp-'))
  try {
    const bonesPropsPath = join(tmp, 'bones-props.json')
    writeFileSync(
      bonesPropsPath,
      JSON.stringify({
        trace,
        shotWindows,
        durationInFrames: manifest.totalFrames,
        renderLayer: {kind: 'bones'},
      }),
    )

    const baselinePropsPath = join(tmp, 'baseline-props.json')
    writeFileSync(
      baselinePropsPath,
      JSON.stringify({
        trace,
        shotWindows,
        voiceover,
        durationInFrames: manifest.totalFrames,
        renderLayer: {kind: '3d'},
      }),
    )

    console.log('1) Rendering clean 3D bones keyframes (frames 0 & 140, 540x960)...')
    remotionCli([
      'still', 'src/index.ts', 'CoffeeStreet', join(outDir, 'bones-first.png'),
      '--frame', String(CLIP_START), '--scale', '0.5', '--props', bonesPropsPath,
    ])
    remotionCli([
      'still', 'src/index.ts', 'CoffeeStreet', join(outDir, 'bones-last.png'),
      '--frame', String(CLIP_END), '--scale', '0.5', '--props', bonesPropsPath,
    ])

    console.log('2) Rendering clean 3D bones blocking MP4 (frames 0-140, 540x960, no HUD)...')
    remotionCli([
      'render', 'src/index.ts', 'CoffeeStreet', join(outDir, 'bones-shot0.mp4'),
      '--frames', `${CLIP_START}-${CLIP_END}`, '--scale', '0.5', '--crf', '22',
      '--concurrency', '2', '--props', bonesPropsPath,
    ])

    console.log('3) Rendering baseline Three.js + HUD + VO MP4 (frames 0-140, 1080x1920)...')
    const rawBaseline = join(tmp, 'baseline-raw.mp4')
    remotionCli([
      'render', 'src/index.ts', 'CoffeeStreet', rawBaseline,
      '--frames', `${CLIP_START}-${CLIP_END}`, '--crf', '20',
      '--concurrency', '2', '--props', baselinePropsPath,
    ])
    normalizeLoudness(rawBaseline, join(outDir, 'baseline-shot0.mp4'))
    console.log('Bones & baseline ready in', outDir)
  } finally {
    rmSync(tmp, {recursive: true, force: true})
  }
}

function toDataUri(filePath, mime) {
  return `data:${mime};base64,${readFileSync(filePath).toString('base64')}`
}

async function runOpenRouterVideoJob(apiKey, name, payload, outPath) {
  if (existsSync(outPath)) {
    console.log(`[${name}] Cached at ${outPath}, skipping API call.`)
    return {name, cached: true, path: outPath}
  }
  const t0 = Date.now()
  console.log(`[${name}] Submitting to POST /api/v1/videos (model=${payload.model})...`)
  const submitRes = await fetch('https://openrouter.ai/api/v1/videos', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://jasonkeung.com',
      'X-Title': 'Tiny World Video Factory Experiment',
    },
    body: JSON.stringify(payload),
  })
  const submitText = await submitRes.text()
  let submitJson
  try {
    submitJson = JSON.parse(submitText)
  } catch {
    submitJson = {raw: submitText}
  }
  if (!submitRes.ok) {
    console.error(`[${name}] Submit failed (${submitRes.status}):`, JSON.stringify(submitJson))
    return {name, ok: false, status: submitRes.status, error: submitJson}
  }
  const jobId = submitJson.id
  const pollUrl = submitJson.polling_url || `https://openrouter.ai/api/v1/videos/${jobId}`
  console.log(`[${name}] Accepted job=${jobId} status=${submitJson.status} poll=${pollUrl}`)

  let statusJson = submitJson
  while (['pending', 'queued', 'processing', 'in_progress', 'running'].includes(statusJson.status)) {
    await new Promise((r) => setTimeout(r, 8000))
    const pollRes = await fetch(pollUrl, {
      headers: {Authorization: `Bearer ${apiKey}`},
    })
    statusJson = await pollRes.json()
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1)
    console.log(`[${name}] ${elapsed}s -> status=${statusJson.status}${statusJson.progress != null ? ` (${statusJson.progress}%)` : ''}`)
    if (!pollRes.ok) {
      return {name, ok: false, jobId, error: statusJson}
    }
  }

  const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(1))
  if (statusJson.status !== 'completed') {
    console.error(`[${name}] Terminal failure (${elapsedSec}s):`, JSON.stringify(statusJson))
    return {name, ok: false, jobId, elapsedSec, error: statusJson}
  }

  const contentUrl = `${pollUrl.replace(/\/$/, '')}/content`
  let dlRes = await fetch(contentUrl, {headers: {Authorization: `Bearer ${apiKey}`}})
  if (!dlRes.ok && Array.isArray(statusJson.unsigned_urls) && statusJson.unsigned_urls[0]) {
    dlRes = await fetch(statusJson.unsigned_urls[0])
  }
  if (!dlRes.ok) {
    const errText = await dlRes.text()
    return {name, ok: false, jobId, elapsedSec, error: `Download failed ${dlRes.status}: ${errText}`}
  }
  const buf = Buffer.from(await dlRes.arrayBuffer())
  writeFileSync(outPath, buf)
  const info = ffprobe(outPath)
  const vStream = info.streams.find((s) => s.codec_type === 'video')
  const aStream = info.streams.find((s) => s.codec_type === 'audio')
  const report = {
    name,
    ok: true,
    model: payload.model,
    jobId,
    elapsedSec,
    cost: statusJson.usage?.cost ?? null,
    bytes: buf.length,
    width: vStream?.width,
    height: vStream?.height,
    duration: Number(info.format?.duration ?? 0),
    hasAudio: Boolean(aStream),
    path: outPath,
  }
  console.log(`[${name}] Done:`, JSON.stringify(report))
  return report
}

async function stepGenerate() {
  mkdirSync(outDir, {recursive: true})
  const apiKey = loadApiKey()
  const beforeKey = await fetchKeyUsage(apiKey)

  const firstFrameUri = toDataUri(join(outDir, 'bones-first.png'), 'image/png')
  const lastFrameUri = toDataUri(join(outDir, 'bones-last.png'), 'image/png')
  const bonesVideoUri = toDataUri(join(outDir, 'bones-shot0.mp4'), 'video/mp4')

  const jobs = [
    runOpenRouterVideoJob(
      apiKey,
      'wan3-i2v',
      {
        model: 'alibaba/wan-3.0',
        prompt: STYLE_PROMPT,
        aspect_ratio: '9:16',
        resolution: '720p',
        duration: 5,
        generate_audio: true,
        frame_images: [
          {type: 'image_url', frame_type: 'first_frame', image_url: {url: firstFrameUri}},
          {type: 'image_url', frame_type: 'last_frame', image_url: {url: lastFrameUri}},
        ],
      },
      join(outDir, 'openrouter-wan3-i2v.mp4'),
    ),
    runOpenRouterVideoJob(
      apiKey,
      'flux-v2v',
      {
        model: 'black-forest-labs/flux-video-edit',
        prompt: V2V_PROMPT,
        input_references: [
          {type: 'video_url', video_url: {url: bonesVideoUri}},
        ],
      },
      join(outDir, 'openrouter-flux-v2v.mp4'),
    ),
  ]

  const results = await Promise.all(jobs)

  // If flux-video-edit failed (e.g. rejects data URI or size), try google/gemini-omni-1.2-flash V2V (720p, 5s, ~$0.35)
  const v2v = results[1]
  if (v2v && v2v.ok === false) {
    console.log('[fallback] Trying google/gemini-omni-1.2-flash V2V (720p, 5s)...')
    const fallback = await runOpenRouterVideoJob(
      apiKey,
      'gemini-omni-v2v',
      {
        model: 'google/gemini-omni-1.2-flash',
        prompt: V2V_PROMPT,
        aspect_ratio: '9:16',
        resolution: '720p',
        duration: 5,
        generate_audio: true,
        input_references: [
          {type: 'video_url', video_url: {url: bonesVideoUri}},
        ],
      },
      join(outDir, 'openrouter-gemini-v2v.mp4'),
    )
    results.push(fallback)
  }

  const afterKey = await fetchKeyUsage(apiKey)
  const deltaSpend =
    beforeKey?.usage != null && afterKey?.usage != null
      ? Number((afterKey.usage - beforeKey.usage).toFixed(4))
      : null

  const summary = {
    timestamp: new Date().toISOString(),
    deltaSpendUsd: deltaSpend,
    remainingUsd: afterKey?.limit_remaining ?? null,
    results,
  }
  writeFileSync(join(outDir, 'generate-report.json'), JSON.stringify(summary, null, 2))
  console.log('\n=== OpenRouter Generation Summary ===')
  console.log(JSON.stringify(summary, null, 2))
}

function stepComposite() {
  mkdirSync(publicExpDir, {recursive: true})
  const {trace, manifest, shotWindows, voiceover} = loadCoffeeInputs()
  const candidates = [
    {id: 'wan3-i2v', file: 'openrouter-wan3-i2v.mp4', volume: 0.15},
    {id: 'flux-v2v', file: 'openrouter-flux-v2v.mp4', volume: 0},
    {id: 'gemini-v2v', file: 'openrouter-gemini-v2v.mp4', volume: 0.15},
  ].filter((c) => existsSync(join(outDir, c.file)))

  if (candidates.length === 0) {
    throw new Error('No generated OpenRouter MP4s found in out/experiment/')
  }

  const tmp = mkdtempSync(join('/tmp', 'tw-comp-'))
  try {
    for (const c of candidates) {
      copyFileSync(join(outDir, c.file), join(publicExpDir, c.file))
      const propsPath = join(tmp, `props-${c.id}.json`)
      writeFileSync(
        propsPath,
        JSON.stringify({
          trace,
          shotWindows,
          voiceover,
          durationInFrames: manifest.totalFrames,
          renderLayer: {
            kind: 'composite',
            videoSrc: `experiment/${c.file}`,
            startFrame: CLIP_START,
            videoVolume: c.volume,
          },
        }),
      )
      const rawOut = join(tmp, `composite-${c.id}-raw.mp4`)
      const finalOut = join(outDir, `composite-${c.id}.mp4`)
      console.log(`Compositing ${c.id} into Remotion HUD + VO + SFX (1080x1920)...`)
      remotionCli([
        'render', 'src/index.ts', 'CoffeeStreet', rawOut,
        '--frames', `${CLIP_START}-${CLIP_END}`, '--crf', '18',
        '--concurrency', '2', '--props', propsPath,
      ])
      normalizeLoudness(rawOut, finalOut)
      const info = ffprobe(finalOut)
      const v = info.streams.find((s) => s.codec_type === 'video')
      console.log(`Wrote ${finalOut} (${v.width}x${v.height}, ${Number(info.format.duration).toFixed(2)}s)`)
    }
  } finally {
    rmSync(tmp, {recursive: true, force: true})
  }
}

function stepCompare() {
  const columns = [
    {label: '1. Original Three.js + HUD', file: join(outDir, 'baseline-shot0.mp4')},
    {label: '2. Clean 3D Bones (Input)', file: join(outDir, 'bones-shot0.mp4')},
    {label: '3. Wan 3.0 I2V + Remotion HUD', file: join(outDir, 'composite-wan3-i2v.mp4')},
    {label: '4. V2V Restyle + Remotion HUD', file: existsSync(join(outDir, 'composite-flux-v2v.mp4'))
      ? join(outDir, 'composite-flux-v2v.mp4')
      : join(outDir, 'composite-gemini-v2v.mp4')},
  ].filter((c) => existsSync(c.file))

  const timestamps = [0.4, 2.2, 4.1]
  const tmp = mkdtempSync(join('/tmp', 'tw-grid-'))
  try {
    const rowFiles = []
    for (let r = 0; r < timestamps.length; r++) {
      const t = timestamps[r]
      const tiles = []
      for (let c = 0; c < columns.length; c++) {
        const tile = join(tmp, `r${r}_c${c}.png`)
        const header = r === 0 ? columns[c].label : `t=${t.toFixed(1)}s`
        run('ffmpeg', [
          '-nostdin', '-hide_banner', '-y',
          '-ss', String(t), '-i', columns[c].file, '-frames:v', '1',
          '-vf',
          `scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:(ow-iw)/2:(oh-ih)/2:black,` +
          `drawbox=x=0:y=0:w=360:h=36:color=black@0.75:t=fill,` +
          `drawtext=text='${header.replace(/:/g, '\\:').replace(/'/g, '')}':fontcolor=white:fontsize=16:x=10:y=10`,
          tile,
        ])
        tiles.push(tile)
      }
      const rowOut = join(tmp, `row_${r}.png`)
      const inputs = tiles.flatMap((f) => ['-i', f])
      run('ffmpeg', [
        '-nostdin', '-hide_banner', '-y',
        ...inputs,
        '-filter_complex', `hstack=inputs=${tiles.length}`,
        rowOut,
      ])
      rowFiles.push(rowOut)
    }
    const gridOut = join(outDir, 'comparison-sheet.png')
    run('ffmpeg', [
      '-nostdin', '-hide_banner', '-y',
      ...rowFiles.flatMap((f) => ['-i', f]),
      '-filter_complex', `vstack=inputs=${rowFiles.length}`,
      gridOut,
    ])
    console.log('Wrote comparison sheet:', gridOut)
  } finally {
    rmSync(tmp, {recursive: true, force: true})
  }
}

const cmd = process.argv[2] ?? 'all'
if (cmd === 'bones') {
  stepBones()
} else if (cmd === 'generate') {
  await stepGenerate()
} else if (cmd === 'composite') {
  stepComposite()
} else if (cmd === 'compare') {
  stepCompare()
} else if (cmd === 'all') {
  stepBones()
  await stepGenerate()
  stepComposite()
  stepCompare()
} else {
  console.error('Usage: experiment-openrouter-video.mjs <bones|generate|composite|compare|all>')
  process.exit(1)
}
