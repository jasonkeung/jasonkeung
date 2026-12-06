#!/usr/bin/env node
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {createRequire, syncBuiltinESMExports} from 'node:module'
import os from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {isDeepStrictEqual, parseArgs} from 'node:util'
import {auditCharacterSpacing, MIN_CHARACTER_SPACING} from './qa-audit.mjs'

const script = fileURLToPath(import.meta.url)
const project = dirname(script)
const studio = join(project, 'studio')
const studioOut = join(studio, 'out')
const publicDir = join(studio, 'public')
const requireStudio = createRequire(join(studio, 'package.json'))
const fps = 30
const bundledCoffeeTrace = join(project, 'trace-llm.json')
const episodes = {
  coffee: {composition: 'CoffeeStreet', voiceover: 'voiceover.mjs', audio: 'audio/vo'},
  career: {composition: 'CareerEquity', voiceover: 'career-voiceover.mjs', audio: 'audio/career-vo'},
}

// Coffee's director uses these windows when no narration manifest is available.
const coffeeCuts = [0, 75, 165, 300, 450, 540, 660]
const coffeeWindows = coffeeCuts.slice(1).map((endFrame, index) => ({
  startFrame: coffeeCuts[index],
  endFrame,
}))

const help = `Usage:
  node projects/tiny-world/build-episode.mjs <coffee|career> --mode <vo|stills|draft|qa|final>
    [--seed 42] [--trace path/to/trace.json] [--concurrency N]
    [--gl angle|swangle|vulkan|metal] [--keep-tmp]

  vo      Generate narration, print the timed script, and stitch the MP3 checkpoint.
  stills  Render representative PNGs and a contact sheet.
  draft   Render a 540×960 review MP4 (CRF 26).
  qa      Audit character spacing on every frame and render a labeled QA sheet.
  final   Render 1080×1920 at 30 fps (CRF 18), normalize, and verify the MP4.

Coffee defaults to the checked-in LLM trace. Pass --seed for the scripted simulation.
Career defaults to seed 42. A provided trace takes precedence and supplies its seed.
The default GL backend is swangle. metal selects ANGLE/Metal on macOS.
`

function integer(value, option, min) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) {
    throw new Error(`--${option} must be a whole number ≥ ${min}.`)
  }
  return number
}

export function parseOptions(args, cores = os.cpus().length, available = os.availableParallelism()) {
  const {values, positionals} = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: {type: 'boolean', short: 'h'},
      mode: {type: 'string'},
      seed: {type: 'string'},
      trace: {type: 'string'},
      concurrency: {type: 'string'},
      gl: {type: 'string', default: 'swangle'},
      'keep-tmp': {type: 'boolean'},
    },
  })
  if (values.help) return null
  const [episode] = positionals
  if (positionals.length !== 1 || !Object.hasOwn(episodes, episode)) {
    throw new Error('Choose an episode: coffee or career. See --help.')
  }
  if (!['vo', 'stills', 'draft', 'qa', 'final'].includes(values.mode)) {
    throw new Error('Choose --mode vo, stills, draft, qa, or final. See --help.')
  }
  if (!['angle', 'swangle', 'vulkan', 'metal'].includes(values.gl)) {
    throw new Error('Choose --gl angle, swangle, vulkan, or metal.')
  }
  const cpus = Math.max(1, Math.min(cores, available))
  const defaultConcurrency = Math.min(cpus, Math.max(2, Math.floor(cpus * 0.75)))
  const softwareStills = ['stills', 'qa'].includes(values.mode) && values.gl === 'swangle'
  return {
    episode,
    mode: values.mode,
    seed: values.seed === undefined ? undefined : integer(values.seed, 'seed', 0),
    tracePath: values.trace === undefined ? undefined : resolve(values.trace),
    concurrency: values.concurrency === undefined
      ? Math.min(defaultConcurrency, softwareStills ? 2 : cpus)
      : integer(values.concurrency, 'concurrency', 1),
    gl: values.gl,
    keepTmp: values['keep-tmp'] ?? false,
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function execute(program, args, {capture = false} = {}) {
  const result = spawnSync(program, args, {
    cwd: project,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
  })
  if (result.error) throw new Error(`Could not run ${program}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`${program} failed (${result.signal ?? result.status})${result.stderr ? `:\n${result.stderr.trim()}` : ''}`)
  }
  return result
}

function ffmpeg(args, options) {
  return execute('ffmpeg', ['-nostdin', '-hide_banner', ...args], options)
}

function probe(path) {
  return JSON.parse(execute('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', path,
  ], {capture: true}).stdout)
}

function checkManifest(manifest, path) {
  let end = 0
  if ((manifest.fps ?? fps) !== fps || !Array.isArray(manifest.shots) || !manifest.shots.length) {
    throw new Error(`Expected a non-empty 30 fps shot manifest at ${path}.`)
  }
  for (const [index, shot] of manifest.shots.entries()) {
    if (shot.startFrame !== end || !Number.isInteger(shot.endFrame) || shot.endFrame <= end
      || typeof shot.src !== 'string' || basename(shot.src) !== `shot-${index}.mp3`) {
      throw new Error(`Invalid window or audio clip for shot ${index + 1} in ${path}.`)
    }
    end = shot.endFrame
  }
  if (end !== manifest.totalFrames) throw new Error(`Shot windows do not match totalFrames in ${path}.`)
  return manifest
}

async function episodeInput(options) {
  const {episode, tracePath} = options
  const bundledTrace = episode === 'coffee' && existsSync(bundledCoffeeTrace) ? readJson(bundledCoffeeTrace) : undefined
  let trace = tracePath ? readJson(tracePath) : undefined
  let hasMatchingBundledVo = false
  let canNarrate = true
  if (episode === 'coffee') {
    const {demo} = await import('./simulation.mjs')
    trace ??= options.seed === undefined && bundledTrace ? bundledTrace : demo(options.seed ?? 42)
    if (!Array.isArray(trace.events) || !Array.isArray(trace.agents) || !Array.isArray(trace.cash)) {
      throw new Error('Expected a Coffee trace with events, agents, and cash arrays.')
    }
    hasMatchingBundledVo = isDeepStrictEqual(trace, bundledTrace)
  } else {
    const {runCareerSim} = await import('./career-sim.mjs')
    const seededTrace = runCareerSim(trace ? trace.seed : options.seed ?? 42)
    trace ??= seededTrace
    if (!Array.isArray(trace.engineers) || !Array.isArray(trace.yearly) || !trace.summary) {
      throw new Error('Expected a Career trace with engineers, yearly stats, and a summary.')
    }
    canNarrate = isDeepStrictEqual(trace, seededTrace)
    hasMatchingBundledVo = canNarrate
  }
  if (!Number.isSafeInteger(trace.seed) || trace.seed < 0) throw new Error('The trace needs a valid seed.')
  const digest = createHash('sha256').update(JSON.stringify(trace)).digest('hex').slice(0, 20)
  return {
    trace,
    canNarrate,
    hasMatchingBundledVo,
    cache: join(studioOut, '.episode-vo', `${episode}-${digest}`),
  }
}

function loadNarration(options, input) {
  const {episode, mode} = options
  const bundled = join(publicDir, episodes[episode].audio)
  const pointer = join(input.cache, 'current.json')
  const cached = existsSync(pointer) ? join(input.cache, readJson(pointer).generation) : undefined
  const folder = cached ?? bundled
  const path = join(folder, 'manifest.json')
  if (!existsSync(path)) {
    if (episode === 'career') throw new Error(`Missing Career manifest at ${path}. See RENDER_WORKFLOW.md.`)
    return {}
  }
  const manifest = checkManifest(readJson(path), path)
  const matches = cached || (input.hasMatchingBundledVo && (episode === 'coffee' || manifest.seed === input.trace.seed))
  if (!matches && episode === 'coffee') return {}
  if (!matches && mode !== 'stills') {
    throw new Error('There is no Career narration matching this trace. Generate it with --mode vo using the same inputs.')
  }
  if (matches && !manifest.shots.every(({src}) => existsSync(join(folder, basename(src))))) {
    throw new Error(`Narration clips are missing from ${folder}. Run --mode vo with the same inputs.`)
  }
  return {manifest, cached}
}

function publish(source, target) {
  // Stage beside the destination so the final rename is atomic across mount points.
  const dir = dirname(target)
  mkdirSync(dir, {recursive: true})
  const stage = mkdtempSync(join(dir, '.episode-publish-'))
  try {
    const file = join(stage, basename(target))
    cpSync(source, file)
    renameSync(file, target)
  } finally {
    rmSync(stage, {recursive: true, force: true})
  }
}

export function makeVoicePreview(manifest, audioDir, output) {
  const clips = []
  const filters = manifest.shots.map(({src, startFrame, endFrame}, index) => {
    clips.push('-i', join(audioDir, basename(src)))
    const duration = (endFrame - startFrame) / fps
    return `[${index}:a]aformat=sample_rates=48000:channel_layouts=mono,apad,atrim=duration=${duration}[shot${index}]`
  })
  const inputs = manifest.shots.map((_, index) => `[shot${index}]`).join('')
  ffmpeg(['-loglevel', 'error', ...clips, '-filter_complex',
    `${filters.join(';')};${inputs}concat=n=${manifest.shots.length}:v=0:a=1[a]`,
    '-map', '[a]', '-c:a', 'libmp3lame', '-b:a', '128k', output])
}

function voiceover(options, input, temp) {
  const {episode} = options
  if (!input.canNarrate) {
    throw new Error('Career’s voiceover script derives its narration from the seed. Pass a seeded Career simulation trace or use --seed.')
  }
  const audio = join(temp, 'vo')
  const traceFile = join(temp, 'trace.json')
  writeFileSync(traceFile, JSON.stringify(input.trace))
  const selector = episode === 'coffee' ? ['--trace', traceFile] : ['--seed', String(input.trace.seed)]
  execute(process.execPath, [join(project, episodes[episode].voiceover), ...selector, '--out', audio])
  const path = join(audio, 'manifest.json')
  const manifest = checkManifest(readJson(path), path)
  const output = join(project, 'out', `${episode}-vo-preview.mp3`)
  const preview = join(temp, 'preview.mp3')
  makeVoicePreview(manifest, audio, preview)

  mkdirSync(input.cache, {recursive: true})
  const generation = mkdtempSync(join(input.cache, 'take-'))
  try {
    cpSync(audio, generation, {recursive: true})
    publish(preview, output)
    const pointer = join(temp, 'current.json')
    writeFileSync(pointer, JSON.stringify({generation: basename(generation)}))
    publish(pointer, join(input.cache, 'current.json'))
  } catch (error) {
    rmSync(generation, {recursive: true, force: true})
    throw error
  }

  for (const [index, shot] of manifest.shots.entries()) {
    const seconds = (shot.endFrame - shot.startFrame) / fps
    console.log(`${index + 1}. ${shot.id} (${seconds.toFixed(2)}s) — ${shot.text}`)
  }
  console.log(`Total: ${(manifest.totalFrames / fps).toFixed(2)}s | ${output}`)
}

export function representativeFrames(shots) {
  const count = Math.min(shots.length, 6)
  return Array.from({length: count}, (_, index) => {
    const shot = shots[Math.round(index * (shots.length - 1) / Math.max(1, count - 1))]
    const progress = index === 0 ? 0 : index === count - 1 ? 0.87 : 0.55
    return shot.startFrame + Math.round((shot.endFrame - shot.startFrame - 1) * progress)
  })
}

async function prepareQa(episode, inputProps, shots, temp) {
  const career = episode === 'career'
  const bundlePath = join(temp, 'qa-director.mjs')
  const {build} = requireStudio('esbuild')
  await build({
    entryPoints: [join(studio, career ? 'src/career/director.ts' : 'src/director.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile: bundlePath,
  })
  const {getCareerFrameState, getFrameState} = await import(pathToFileURL(bundlePath).href)
  const {trace, manifest, shotWindows} = inputProps
  const frameState = career
    ? (frame) => {
      const {shot, engineers} = getCareerFrameState(trace, frame, manifest)
      return {shot, actors: engineers.map(({id, position: [x, , z]}) => ({id, x, z}))}
    }
    : (frame) => {
      const {shot, walkers} = getFrameState(trace, frame, fps, shotWindows)
      return {shot, actors: walkers}
    }
  const audit = auditCharacterSpacing(shots.at(-1).endFrame, frameState)
  const count = audit.violations.length
  const minimum = audit.minimumDistance === null ? 'no active character pairs'
    : `${audit.minimumDistance.toFixed(3)} m`
  console.log(`Character overlap audit ${count ? 'FAIL' : 'PASS'} (${episode}): ${audit.totalFrames} frames, `
    + `minimum spacing ${minimum}, ${count} collisions (< ${MIN_CHARACTER_SPACING} m).`)
  for (const violation of audit.violations) console.error(JSON.stringify(violation))
  if (count) throw new Error('Character overlap audit failed.')

  const frames = new Set([shots[0].startFrame])
  for (const window of shots) {
    const {startFrame, endFrame, words} = window
    const at = (progress) => startFrame + Math.round((endFrame - startFrame - 1) * progress)
    const beat = (word, fallback, delay) => {
      const timing = words?.find((entry) => entry.word.toLowerCase() === word)
      return timing ? Math.min(endFrame - 1, startFrame + timing.startFrame + delay) : at(fallback)
    }
    frames.add(at(0.5))
    switch (frameState(startFrame).shot) {
      case 'closeup_customer':
        frames.add(beat('undercut', 0.41, 5))
        break
      case 'wide_crowd':
        frames.add(at(0.8))
        break
      case 'gag_loyalty_tax':
        frames.add(beat('bonus', 0.76, 8))
        break
      case 'meet_hopper':
        frames.add(beat('bonus', 0.70, 9))
        break
      case 'gag_startup_wipeout':
        frames.add(beat('box', 0.85, 5))
        break
      case 'unicorn_jackpot':
        frames.add(beat('hits', 0.69, 12))
        break
    }
  }
  return [...frames].sort((a, b) => a - b).map((frame) => ({frame, shot: frameState(frame).shot}))
}

async function renderStills(options, temp, samples, {renderer, composition, ...context}) {
  const qa = options.mode === 'qa'
  const frames = samples.map(({frame}) => frame)
  const sheet = qa ? 'qa-sheet' : 'contact-sheet'
  console.log(`${qa ? 'QA stills' : 'Stills'} at frames ${frames.join(', ')}`)
  const stillDir = join(temp, 'stills')
  await renderer.renderFrames({
    ...context, composition, frames, outputDir: stillDir, imageFormat: 'png',
    imageSequencePattern: 'still-[frame].[ext]', scale: 1 / 3, muted: true,
    concurrency: Math.min(options.concurrency, frames.length),
    onFrameUpdate: () => {},
  })
  const stills = new Map(readdirSync(stillDir).flatMap((name) => {
    const match = /^still-(\d+)\.png$/.exec(name)
    return match ? [[Number(match[1]), join(stillDir, name)]] : []
  }))
  for (const [index, {frame, shot}] of samples.entries()) {
    const still = stills.get(frame)
    if (!still) throw new Error(`Remotion did not produce the requested keyframe ${frame}.`)
    const tile = join(temp, `tile-${index}.png`)
    if (qa) {
      const label = `pad=iw:ih+30:0:0:color=0x1a120d,drawtext=text='${shot}  |  frame ${frame}'`
        + ':expansion=none:fontsize=16:fontcolor=white:x=8:y=h-24'
      ffmpeg(['-loglevel', 'error', '-filter_threads', '1', '-i', still, '-vf', label,
        '-frames:v', '1', '-threads', '1', tile])
    } else {
      cpSync(still, tile)
    }
  }
  const columns = frames.length > 9 ? 4 : 3
  const grid = qa ? `${columns}x${Math.ceil(frames.length / columns)}` : frames.length > 4 ? '3x2' : '2x2'
  const output = join(temp, `${sheet}.png`)
  ffmpeg(['-loglevel', 'error', '-filter_threads', '1', '-i', join(temp, 'tile-%d.png'), '-vf',
    `tile=${grid}:padding=4:margin=4:color=0x1a120d`,
    '-frames:v', '1', '-threads', '1', output])
  const destination = join(project, 'out', `${options.episode}-${sheet}.png`)
  publish(output, destination)
  console.log(destination)
}

const loudnorm = 'loudnorm=I=-14:TP=-1.2:LRA=11'
export function normalizeAudio(input, output) {
  const analysis = ffmpeg(['-i', input, '-vn', '-af', `${loudnorm}:print_format=json`,
    '-f', 'null', '-'], {capture: true})
  const fields = JSON.parse(analysis.stderr.match(/\{\s*"input_i"[\s\S]*?\}/)?.[0] ?? '{}')
  if (![fields.input_i, fields.input_tp, fields.input_lra, fields.input_thresh, fields.target_offset]
    .every((value) => typeof value === 'string' && Number.isFinite(Number(value)))) {
    throw new Error('FFmpeg could not measure a finite loudness for the audio mix.')
  }
  const filter = `${loudnorm}:measured_I=${fields.input_i}:measured_TP=${fields.input_tp}`
    + `:measured_LRA=${fields.input_lra}:measured_thresh=${fields.input_thresh}:offset=${fields.target_offset}:linear=true`
  ffmpeg(['-loglevel', 'error', '-i', input, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy',
    '-af', filter, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-shortest', '-movflags', '+faststart', output])
}

export function verifyFinal(file, expectedFrames) {
  const {streams, format} = probe(file)
  const video = streams.find(({codec_type}) => codec_type === 'video')
  const audio = streams.find(({codec_type}) => codec_type === 'audio')
  const [numerator, denominator] = (video?.avg_frame_rate ?? '0/1').split('/').map(Number)
  const duration = Number(format.duration)
  const expected = expectedFrames / fps
  const onTimeline = (value) => Math.abs(Number(value) - expected) <= 2 / fps
  if (video?.codec_name !== 'h264' || video.width !== 1080 || video.height !== 1920
    || numerator / denominator !== fps || audio?.codec_name !== 'aac'
    || ![duration, video.duration, audio.duration].every(onTimeline)) {
    throw new Error(
      `ffprobe did not find a 1080×1920 / 30 fps H.264 video and AAC audio at ${expected.toFixed(2)}s `
      + `(got video=${video?.codec_name} ${video?.width}x${video?.height}@${video?.avg_frame_rate} `
      + `${video?.duration}s, audio=${audio?.codec_name} ${audio?.duration}s, format=${format.duration}s).`,
    )
  }
  console.log(`ffprobe: H.264 1080×1920 @ 30 fps, AAC audio, ${duration.toFixed(2)}s.`)
}

async function renderEpisode(options, input, temp) {
  const {episode, mode, concurrency} = options
  const {composition: id, audio} = episodes[episode]
  const {manifest, cached} = loadNarration(options, input)
  const inputProps = {seed: input.trace.seed, trace: input.trace}
  if (episode === 'career') {
    inputProps.manifest = manifest
  } else if (manifest) {
    inputProps.shotWindows = manifest.shots
    inputProps.durationInFrames = manifest.totalFrames
    inputProps.voiceover = manifest.shots.map(({startFrame, src}) => ({startFrame, src}))
  }
  const shots = manifest?.shots ?? coffeeWindows
  writeFileSync(join(temp, 'props.json'), JSON.stringify(inputProps, null, 2))
  const stillSamples = mode === 'qa' ? await prepareQa(episode, inputProps, shots, temp)
    : mode === 'stills' ? representativeFrames(shots).map((frame) => ({frame})) : undefined

  let assets = publicDir
  if (cached) {
    assets = join(temp, 'public')
    const narrationDirs = Object.values(episodes).map(({audio}) => join(publicDir, audio))
    cpSync(publicDir, assets, {
      recursive: true,
      filter: (source) => !narrationDirs.includes(source),
    })
    cpSync(cached, join(assets, audio), {recursive: true})
  }

  if (options.gl === 'metal' && process.platform !== 'darwin') {
    throw new Error('--gl metal requires macOS. Use --gl angle or --gl vulkan on a compatible Linux GPU.')
  }
  const chromiumOptions = options.gl === 'metal'
    ? {gl: 'angle', flags: {'use-angle': 'metal'}}
    : {gl: options.gl}
  const browserExecutable = process.platform === 'linux' && existsSync('/usr/bin/google-chrome')
    ? '/usr/bin/google-chrome'
    : null

  // Keep the inherited Linux TMPDIR at /tmp for Chromium. Route Node's Remotion
  // bundle/profile allocations into this run's short, owned subdirectory.
  const systemTmpdir = os.tmpdir
  os.tmpdir = () => temp
  syncBuiltinESMExports()
  let browser
  let stopRendering
  try {
    const {bundle} = requireStudio('@remotion/bundler')
    const renderer = requireStudio('@remotion/renderer')
    const {NormalModuleReplacementPlugin} = requireStudio('@rspack/core')
    const {cancel, cancelSignal} = renderer.makeCancelSignal()
    let interrupted = false
    stopRendering = () => {
      interrupted = true
      cancel()
    }
    process.once('SIGINT', stopRendering)
    process.once('SIGTERM', stopRendering)

    // Both compositions are registered. Supply a placeholder for the bundled
    // Career manifest because the runner passes the active manifest as props.
    const placeholder = JSON.stringify({
      seed: 42, fps, totalFrames: 1, shots: [],
    })
    const serveUrl = await bundle({
      entryPoint: join(studio, 'src/index.ts'), rootDir: studio, publicDir: assets,
      symlinkPublicDir: true, outDir: join(temp, 'remotion-rspack-bundle-studio'),
      rspack: true,
      rspackOverride: (config) => ({
        ...config,
        plugins: [
          ...config.plugins,
          new NormalModuleReplacementPlugin(
            /public\/audio\/career-vo\/manifest\.json$/,
            `data:application/json,${encodeURIComponent(placeholder)}`,
          ),
        ],
      }),
    })
    if (interrupted) throw new Error('Render canceled.')
    browser = await renderer.openBrowser('chrome', {browserExecutable, chromiumOptions})
    if (interrupted) throw new Error('Render canceled.')
    const context = {serveUrl, inputProps, puppeteerInstance: browser, cancelSignal, chromiumOptions}
    const composition = await renderer.selectComposition({...context, id})
    if (stillSamples) {
      await renderStills(options, temp, stillSamples, {...context, renderer, composition})
      return
    }

    const final = mode === 'final'
    const raw = join(temp, 'render.mp4')
    const scale = final ? 1 : 0.5
    const crf = final ? 18 : 26
    console.log(`Rendering ${id} at ${scale}×, CRF ${crf}, concurrency ${concurrency}, GL ${options.gl}.`)
    let reported = -1
    await renderer.renderMedia({
      ...context, composition, outputLocation: raw, codec: 'h264', imageFormat: 'jpeg',
      scale, crf, concurrency, enforceAudioTrack: true,
      onProgress: ({progress}) => {
        const increment = Math.floor(progress * 10)
        if (increment > reported) {
          reported = increment
          console.log(`Render ${increment * 10}%`)
        }
      },
    })
    let result = raw
    if (final) {
      result = join(temp, 'normalized.mp4')
      normalizeAudio(raw, result)
      verifyFinal(result, composition.durationInFrames)
    }
    const destination = join(studioOut, `${episode}-${mode}.mp4`)
    publish(result, destination)
    console.log(destination)
  } finally {
    try {
      await browser?.close({silent: true})
    } finally {
      if (stopRendering) {
        process.removeListener('SIGINT', stopRendering)
        process.removeListener('SIGTERM', stopRendering)
      }
      os.tmpdir = systemTmpdir
      syncBuiltinESMExports()
    }
  }
}

async function main(args) {
  const options = parseOptions(args)
  if (!options) {
    console.log(help)
    return
  }
  if (process.platform === 'linux') process.env.TMPDIR = '/tmp'
  const input = await episodeInput(options)
  const temp = mkdtempSync(join(os.tmpdir(), 'tw-'))
  try {
    if (options.mode === 'vo') voiceover(options, input, temp)
    else await renderEpisode(options, input, temp)
  } finally {
    if (options.keepTmp) console.log(`Kept temporary files: ${temp}`)
    else rmSync(temp, {recursive: true, force: true})
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Tiny World: ${error.message}`)
    process.exitCode = 1
  })
}
