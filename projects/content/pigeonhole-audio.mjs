#!/usr/bin/env node
import {spawnSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {alignWordsToEnvelope, resolveProvider, synthesizeShot, tokenizeWords} from './tts-engine.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const publicAudio = join(here, 'studio/public/audio')
const out = join(publicAudio, 'pigeonhole')
const fps = 30
const sampleRate = 48_000
const samplesPerFrame = sampleRate / fps
const breathFrames = 6

// Each cue is [id, spoken anchor, occurrence, sound, gain]. The frame is shared
// by the director and the SFX stem, so retiming narration also moves the hits.
const script = [
  ['hook_nyc', "Somewhere in New York City right now, two total strangers have the exact same number of hairs on their head. Sounds completely made up, right? You don't even have to check a single person to prove it.", [
    ['pair', 'same', 1, 'chime', 0.11],
  ]],
  ['socks_warmup', "Picture grabbing socks in a pitch-black room. Your drawer only has black and blue. Pull two—maybe you get unlucky: one black, one blue. Now grab a third. Doesn't matter what's in your hand—you've got a matching pair.", [
    ['sock1', 'black', 2, 'pop', 0.14],
    ['sock2', 'blue', 2, 'pop', 0.14],
    ['sock3', 'third', 1, 'pop', 0.14],
    ['match', 'matching', 1, 'chime', 0.17],
  ]],
  ['pigeons_rule', "Mathematicians call that the Pigeonhole Principle, and yeah, it sounds ridiculously obvious. Try stuffing four pigeons into three holes—somebody's getting a roommate. More stuff than slots means a collision has to happen.", [
    ['hop1', 'pigeons', 1, 'pop', 0.13],
    ['hop2', 'three', 1, 'pop', 0.13],
    ['hop3', 'holes', 1, 'pop', 0.13],
    ['squeeze', 'roommate', 1, 'soldout', 0.16],
    ['rule', 'collision', 1, 'chime', 0.12],
  ]],
  ['nyc_proof', "Watch what that dead-simple rule does to New York. Even the thickest head of hair tops out around a hundred fifty thousand strands. Line up a hundred fifty thousand buckets—one for every hair count. Drop eight point three million New Yorkers in, and at least fifty-six strangers get jammed into the same bucket.", [
    ['buckets', 'buckets', 1, 'tick', 0.09],
    ['population', 'million', 1, 'tick', 0.09],
    ['overflow', 'fifty-six', 1, 'soldout', 0.14],
  ]],
  ['zip_compression', "And this exact trap kills one of the biggest dreams in computer science: a ZIP app that shrinks every file. Look at every four-bit file—there are sixteen. Count every shorter file—only fourteen exist. Two different files get forced into the exact same compressed slot. Hit unzip, and your computer has no clue which file was yours.", [
    ['inputs', 'sixteen', 1, 'tick', 0.09],
    ['slots', 'fourteen', 1, 'tick', 0.09],
    ['collision', 'same', 1, 'soldout', 0.17],
    ['glitch', 'no', 1, 'soldout', 0.21],
  ]],
  ['loop_payoff', "A drawer of socks, a broken ZIP app, eight million people—same stubborn math. Which is why...", [
    ['recapSocks', 'socks', 1, 'pop', 0.09],
    ['recapZip', 'zip', 1, 'pop', 0.09],
    ['recapCity', 'million', 1, 'pop', 0.09],
    ['finalRule', 'same', 1, 'chime', 0.16],
  ]],
]

function run(command, args) {
  const result = spawnSync(command, args, {maxBuffer: 32 * 1024 * 1024})
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr.toString())
  return result
}

const ffmpeg = (args) => run('ffmpeg', ['-nostdin', '-hide_banner', ...args])
function prepareShot([id, text, anchors], {pcm, words: rawWords, provider, alignment}) {
  const spoken = alignWordsToEnvelope('speech', pcm, sampleRate)[0]
  const head = Math.max(0, Math.min(spoken.start, rawWords[0].start) - Math.round(0.055 * sampleRate))
  const tail = Math.min(pcm.length / 2, Math.max(spoken.end, rawWords.at(-1).end) + Math.round(0.065 * sampleRate))
  // Cut only the quiet center of unusually long pauses, leaving room for
  // sentence breaks and breaths. The low threshold protects consonant tails.
  const cuts = []
  if (provider !== 'file') {
    const window = sampleRate / 100
    let quietStart = head
    for (let start = head; start + window <= tail; start += window) {
      let sum = 0
      for (let sample = start; sample < start + window; sample++) sum += pcm.readInt16LE(sample * 2) ** 2
      if (sum / window < 75 ** 2) continue
      if (quietStart > head && start - quietStart > 0.32 * sampleRate) {
        cuts.push([quietStart + 0.105 * sampleRate, start - 0.105 * sampleRate])
      }
      quietStart = start + window
    }
  }
  const clips = []
  let cursor = head
  for (const [from, to] of cuts) {
    clips.push(pcm.subarray(cursor * 2, from * 2))
    cursor = to
  }
  clips.push(pcm.subarray(cursor * 2, tail * 2))
  const voicePcm = Buffer.concat(clips)
  const editedFrame = (sample) => (sample - head - cuts.reduce(
    (removed, [from, to]) => removed + Math.max(0, Math.min(to, sample) - from), 0,
  )) / samplesPerFrame
  const speechFrames = Math.ceil(voicePcm.length / 2 / samplesPerFrame)
  const words = rawWords.map(({word, start, end}) => ({
    word,
    startFrame: Math.max(0, Math.floor(editedFrame(start))),
    endFrame: Math.min(speechFrames, Math.ceil(editedFrame(end))),
  }))
  const events = anchors.map(([eventId, anchor, occurrence, sound, gain]) => {
    const matches = words.filter(({word}) => word.toLowerCase() === anchor)
    const word = matches[occurrence - 1]
    if (!word) throw new Error(`Missing cue anchor ${anchor} #${occurrence} in ${id}`)
    return {id: eventId, frame: Math.max(3, word.startFrame), sound, gain}
  })
  console.log(`${id}: ${provider} / ${alignment}, ${words.length} words, ${(speechFrames / fps).toFixed(2)} s`)
  return {id, text, words, events, speechFrames, voicePcm}
}

async function narrate(options) {
  if (options.provider === 'file') {
    // Align the voiceover in one pass so shot cuts follow the recording.
    const {words, pcm, provider, alignment} = await synthesizeShot(script.map(([, text]) => text).join(' '), options)
    let cursor = 0
    return script.map((shot) => {
      const length = tokenizeWords(shot[1]).length
      const window = words.slice(cursor, cursor + length)
      const first = window[0]
      const last = window.at(-1)
      const start = cursor === 0 ? 0 : Math.round((words[cursor - 1].end + first.start) / 2)
      cursor += length
      const end = cursor === words.length ? pcm.length / 2 : Math.round((last.end + words[cursor].start) / 2)
      return prepareShot(shot, {
        pcm: pcm.subarray(start * 2, end * 2), provider, alignment,
        words: window.map((word) => ({
          ...word,
          start: Math.max(start, word.start) - start,
          end: Math.min(end, word.end) - start,
        })),
      })
    })
  }
  const synthesize = async (choice) => {
    const shots = []
    const timing = choice.provider === 'kokoro' ? {speed: 1.08, tempo: 1.08} : {}
    for (const shot of script) {
      shots.push(await synthesizeShot(shot[1], {...choice, ...timing, fallback: false}))
    }
    return shots
  }
  let recordings
  try {
    recordings = await synthesize(options)
  } catch (error) {
    if (options.provider !== 'kokoro' || !error.message.startsWith('Kokoro:')) throw error
    console.warn(`${error.message}. Falling back to Edge for the entire episode.`)
    recordings = await synthesize({provider: 'edge'})
  }
  return recordings.map((recording, index) => prepareShot(script[index], recording))
}

function wav(pcm, channels) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * channels * 2, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

function stereoPcm(left, right, gain = 1) {
  const pcm = Buffer.alloc(left.length * 4)
  const encode = (value) => Math.round(Math.max(-1, Math.min(1, value * gain)) * 32767)
  for (let i = 0; i < left.length; i++) {
    pcm.writeInt16LE(encode(left[i]), i * 4)
    pcm.writeInt16LE(encode(right[i]), i * 4 + 2)
  }
  return pcm
}

function loudness(file, mono = false) {
  const report = ffmpeg(['-i', file, '-af', mono ? 'pan=stereo|c0=c0|c1=c0,ebur128' : 'ebur128', '-f', 'null', '-']).stderr.toString()
  const integrated = Number([...report.matchAll(/\bI:\s+(-?[\d.]+) LUFS/g)].at(-1)?.[1])
  if (!Number.isFinite(integrated)) throw new Error(`Unable to measure loudness for ${file}`)
  return integrated
}

function music(manifest) {
  const count = manifest.totalFrames * samplesPerFrame
  const left = new Float32Array(count)
  const right = new Float32Array(count)
  const beat = 60 / 110
  const note = (time, midi, duration, level, pan = 0) => {
    const start = Math.round(time * sampleRate)
    const hz = 440 * 2 ** ((midi - 69) / 12)
    const end = Math.min(count - start, Math.round(duration * sampleRate))
    for (let i = 0; i < end; i++) {
      const t = i / sampleRate
      const phase = 2 * Math.PI * hz * t
      const wave = Math.sin(phase) + 0.12 * Math.sin(phase * 2) * Math.exp(-t * 15)
      const env = Math.min(1, t / 0.008, (duration - t) / 0.045) * Math.exp(-t * 3.8)
      left[start + i] += wave * env * level * Math.sqrt(0.5 - pan / 2)
      right[start + i] += wave * env * level * Math.sqrt(0.5 + pan / 2)
    }
  }
  const acts = [
    {root: 45, notes: [69, 72, 76, 79], step: 0.5, pattern: [0, 2, 1, 3, 2, 1, 0, 2]},
    {root: 48, notes: [67, 72, 76, 79], step: 0.5, pattern: [0, 1, 2, 1, 3, 2, 1, 0]},
    {root: 43, notes: [67, 71, 74, 76], step: 0.5, pattern: [0, 1, 3, 2, 0, 2, 1, 3]},
    {root: 41, notes: [65, 69, 72, 76], step: 0.25, pattern: [0, 1, 2, 1, 0, 2, 1, 3]},
    {root: 40, notes: [64, 67, 71, 77], step: 0.5, pattern: [0, 1, 2, 0, 3, 2, 1, 2]},
    {root: 48, notes: [60, 64, 67, 72], step: 1, pattern: [0, 2, 1, 3]},
  ]
  const speaking = new Uint8Array(manifest.totalFrames)
  manifest.shots.forEach((shot, act) => {
    const {root, notes, step, pattern} = acts[act]
    const start = shot.startFrame / fps
    const end = shot.endFrame / fps
    for (let i = 0; start + i * beat * step < end; i++) {
      const time = start + i * beat * step
      const duration = Math.min(0.39, end - time)
      note(time, notes[pattern[i % pattern.length]], duration, i % 2 ? 0.068 : 0.095, i % 2 ? 0.29 : -0.29)
      if (i % Math.round(1 / step) === 0) {
        note(time, root, Math.min(0.49, end - time), 0.11)
      }
      if (act === 5 && i % 2 === 0) {
        notes.slice(1, 3).forEach((midi, n) => note(time, midi, Math.min(0.8, end - time), 0.058, (n - 0.5) * 0.7))
      }
    }
    for (const {startFrame, endFrame} of shot.words) {
      speaking.fill(1, shot.startFrame + startFrame, shot.startFrame + endFrame)
    }
  })
  const zip = manifest.shots.find(({id}) => id === 'zip_compression')
  const phrase = zip.words.find(({word}) => word.toLowerCase() === 'your')
  const cut = (zip.startFrame + phrase.startFrame - 2) * samplesPerFrame
  const resume = (zip.startFrame + zip.events.find(({id}) => id === 'glitch').frame) * samplesPerFrame
    + 1.5 * sampleRate
  let duck = 1
  for (let i = 0; i < count; i++) {
    const target = speaking[Math.floor(i / samplesPerFrame)] ? 10 ** (-3 / 20) : 1
    duck += (target - duck) / (target < duck ? 240 : 960)
    const dropout = i < cut ? Math.min(1, (cut - i) / 300) : Math.max(0, Math.min(1, (i - resume) / 600))
    const gain = duck * dropout * Math.min(1, (count - 1 - i) / 2400)
    left[i] *= gain
    right[i] *= gain
  }
  return [left, right]
}

function writeSfx(manifest, path) {
  const decoded = new Map()
  const samples = new Float32Array(manifest.totalFrames * samplesPerFrame)
  for (const shot of manifest.shots) {
    for (const event of shot.events) {
      if (!decoded.has(event.sound)) {
        const input = join(publicAudio, 'sfx', event.sound + '.wav')
        decoded.set(event.sound, ffmpeg(['-i', input, '-ar', String(sampleRate), '-ac', '1', '-f', 's16le', '-']).stdout)
      }
      const sound = decoded.get(event.sound)
      const start = (shot.startFrame + event.frame - 3) * samplesPerFrame
      for (let i = 0; i < sound.length / 2 && start + i < samples.length; i++) {
        samples[start + i] += sound.readInt16LE(i * 2) / 32768 * event.gain
      }
    }
  }
  writeFileSync(path, wav(stereoPcm(samples, samples), 2))
}

async function main() {
  const {values} = parseArgs({options: {
    'voice-provider': {type: 'string'},
    voice: {type: 'string'},
    'voice-file': {type: 'string'},
    mode: {type: 'string', default: 'mix'},
    help: {type: 'boolean', short: 'h'},
  }})
  if (values.help) {
    console.log('Usage: node pigeonhole-audio.mjs [--mode vo|mix] [--voice-provider kokoro|openai|elevenlabs|edge|file] [--voice <name>] [--voice-file <path>]')
    return
  }
  if (!['vo', 'mix'].includes(values.mode)) throw new Error('--mode must be vo or mix')
  const options = resolveProvider({provider: values['voice-provider'], voice: values.voice, voiceFile: values['voice-file']})
  const stage = mkdtempSync(join(tmpdir(), 'pigeonhole-audio-'))
  try {
    const speech = await narrate(options)
    const clips = []
    let totalFrames = 0
    const shots = speech.map(({voicePcm, speechFrames, ...shot}, index) => {
      const startFrame = totalFrames
      totalFrames += speechFrames + (index < speech.length - 1 ? breathFrames : 0)
      clips.push(voicePcm, Buffer.alloc((totalFrames - startFrame) * samplesPerFrame * 2 - voicePcm.length))
      if (index > 0) shot.events.unshift({id: 'entrance', frame: 3, sound: 'whoosh', gain: 0.09})
      return {...shot, startFrame, endFrame: totalFrames}
    })
    const manifest = {fps, totalFrames, shots}
    const voicePath = join(stage, 'voice.wav')
    const musicPath = join(stage, 'music.wav')
    writeFileSync(voicePath, wav(Buffer.concat(clips), 1))
    const preview = join(here, 'out', 'pigeonhole-vo-v2-preview.mp3')
    mkdirSync(dirname(preview), {recursive: true})
    ffmpeg(['-y', '-i', voicePath, '-c:a', 'libmp3lame', '-b:a', '128k', preview])
    if (values.mode === 'vo') return
    const [left, right] = music(manifest)
    writeFileSync(musicPath, wav(stereoPcm(left, right), 2))
    const adjust = loudness(voicePath, true) - 11 - loudness(musicPath)
    writeFileSync(musicPath, wav(stereoPcm(left, right, 10 ** (adjust / 20)), 2))
    writeSfx(manifest, join(stage, 'sfx.wav'))
    writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    mkdirSync(out, {recursive: true})
    for (const filename of ['voice.wav', 'music.wav', 'sfx.wav', 'manifest.json']) {
      const target = join(out, filename)
      // The temp directory may be on a different filesystem from the worktree.
      writeFileSync(target + '.tmp', readFileSync(join(stage, filename)))
      renameSync(target + '.tmp', target)
    }
    console.log(`Rendered three stems, ${totalFrames} frames (${(totalFrames / fps).toFixed(3)} s)`)
  } finally {
    rmSync(stage, {recursive: true, force: true})
  }
}

await main()
