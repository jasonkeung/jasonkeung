import {execFile} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {homedir, tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'

const exec = promisify(execFile)
// The shared uv environment can install kokoro-onnx, soundfile, and
// faster-whisper. Put the two Kokoro release files in the cache's kokoro
// directory. KOKORO_PYTHON, KOKORO_MODEL_DIR, and WHISPER_PYTHON override
// the default locations. FFmpeg handles decoding for every provider.
const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'tiny-world')
const localPython = join(cache, 'venv', 'bin', 'python')
const instructions = 'Casual, sharp, slightly deadpan tech storyteller leaning over at lunch. Natural conversational cadence, crisp pauses before punchlines, never sound like a corporate ad or textbook narrator.'
const defaultVoices = {
  kokoro: 'am_michael', openai: 'cedar', elevenlabs: 'JBFqnCBsd6RMkjVDRZzb', edge: 'en-US-AndrewNeural',
}
const voiceEnv = {
  kokoro: 'KOKORO_VOICE', openai: 'OPENAI_TTS_VOICE', elevenlabs: 'ELEVENLABS_VOICE_ID', edge: 'EDGE_TTS_VOICE',
}

export function resolveProvider({provider = 'kokoro', voice, voiceFile} = {}, env = process.env) {
  if (provider === 'file') {
    if (!voiceFile) throw new Error('--voice-provider file requires --voice-file <path>')
    return {provider, voiceFile}
  }
  if (!Object.hasOwn(defaultVoices, provider)) throw new Error(`Unknown voice provider: ${provider}`)
  return {provider, voice: voice || env[voiceEnv[provider]] || defaultVoices[provider]}
}

export function buildOpenAiTtsPayload(text, options = {}, env = process.env) {
  const model = env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts'
  return {
    model,
    input: text,
    voice: resolveProvider({...options, provider: 'openai'}, env).voice,
    response_format: 'wav',
    ...(!['tts-1', 'tts-1-hd'].includes(model) && {
      instructions: options.instructions ?? env.OPENAI_TTS_INSTRUCTIONS ?? instructions,
    }),
  }
}

// Hyphenated compounds stay together on screen. An em dash separates words.
export const tokenizeWords = (text) => text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []
const normalize = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const weight = (word) => 0.65 + ((normalize(word).match(/[aeiouy]+/g) ?? []).length || 1) + word.length * 0.055

// Work with mono signed 16-bit little-endian PCM. Use a relative threshold to
// accommodate different recording levels and bridge short unvoiced syllables.
export function alignWordsToEnvelope(text, pcm, sampleRate) {
  const words = tokenizeWords(text)
  if (!words.length) return []
  const window = Math.max(1, Math.round(sampleRate * 0.01))
  const length = Math.floor(pcm.length / 2)
  const energy = []
  for (let start = 0; start < length; start += window) {
    const end = Math.min(start + window, length)
    let sum = 0
    for (let i = start; i < end; i++) sum += pcm.readInt16LE(i * 2) ** 2
    energy.push(Math.sqrt(sum / (end - start)))
  }
  const sorted = energy.toSorted((a, b) => a - b)
  const peak = sorted.at(-1) ?? 0
  if (peak < 1) throw new Error('No speech energy in audio')
  const threshold = Math.min(peak * 0.15, Math.max(peak * 0.018, (sorted[Math.floor(sorted.length * 0.15)] ?? 0) * 2.5))
  const spans = []
  for (let i = 0; i < energy.length; i++) {
    if (energy[i] < threshold) continue
    const previous = spans.at(-1)
    if (previous && i * window - previous.end <= 5 * window) {
      previous.end = Math.min((i + 1) * window, length)
    } else {
      spans.push({start: Math.max(0, (i - 1) * window), end: Math.min((i + 1) * window, length)})
    }
  }

  const total = spans.reduce((sum, span) => sum + span.end - span.start, 0)
  const toSample = (position, isStart) => {
    for (const {start, end} of spans) {
      const size = end - start
      if (position < size || (!isStart && position === size)) return start + Math.round(position)
      position -= size
    }
    return spans.at(-1).end
  }
  const weights = words.map(weight)
  const scale = total / weights.reduce((sum, n) => sum + n, 0)
  let cursor = 0
  return words.map((word, i) => {
    const start = toSample(cursor, true)
    cursor += weights[i] * scale
    return {word, start, end: Math.max(start + 1, toSample(cursor, false))}
  })
}

// Align recognized words to the supplied script with a global edit alignment.
// Whisper may join compounds, normalize numbers or omit a word. Keep the
// script spelling and use the audio envelope inside gaps between matched words.
export function alignTranscript(text, timed, pcm, sampleRate) {
  const words = tokenizeWords(text)
  const expected = words.map(normalize)
  const heard = timed.map(({word}) => normalize(word))
  const distance = Array.from({length: words.length + 1}, () => new Uint32Array(heard.length + 1))
  for (let i = words.length; i >= 0; i--) {
    for (let j = heard.length; j >= 0; j--) {
      if (i === words.length) distance[i][j] = heard.length - j
      else if (j === heard.length) distance[i][j] = words.length - i
      else distance[i][j] = Math.min(
        distance[i + 1][j + 1] + (expected[i] === heard[j] ? 0 : 1),
        distance[i + 1][j] + 1,
        distance[i][j + 1] + 1,
      )
    }
  }

  const aligned = Array.from({length: words.length})
  const last = pcm.length / 2
  let i = 0
  let j = 0
  while (i < words.length && j < heard.length) {
    const same = expected[i] === heard[j]
    if (distance[i][j] === distance[i + 1][j + 1] + (same ? 0 : 1)) {
      if (same) {
        const {start, end} = timed[j]
        const from = Math.max(0, Math.min(last - 1, Math.round(start * sampleRate)))
        const to = Math.max(from + 1, Math.min(last, Math.round(end * sampleRate)))
        aligned[i] = {word: words[i], start: from, end: to}
      }
      i++
      j++
    } else if (distance[i][j] === distance[i][j + 1] + 1) {
      j++
    } else {
      i++
    }
  }

  if (aligned.filter(Boolean).length < words.length * 0.6) return null
  for (let from = 0; from < words.length;) {
    if (aligned[from]) {
      from++
      continue
    }
    let to = from + 1
    while (to < words.length && !aligned[to]) to++
    const left = aligned[from - 1]
    const right = aligned[to]
    const start = left?.end ?? 0
    const end = right?.start ?? last
    const missing = words.slice(from, to)
    const gap = pcm.subarray(start * 2, end * 2)
    if (gap.length && gap.some(Boolean)) {
      for (const [offset, entry] of alignWordsToEnvelope(missing.join(' '), gap, sampleRate).entries()) {
        aligned[from + offset] = {...entry, start: entry.start + start, end: entry.end + start}
      }
    } else {
      // ASR sometimes assigns the full duration of a contraction to its
      // neighbor. Use that span when there is no gap to distribute.
      const owner = left ?? right
      const range = {...owner}
      const count = missing.length + 1
      const split = (index) => range.start + Math.floor((range.end - range.start) * index / count)
      const first = left ? from - 1 : from
      for (let k = 0; k < count; k++) {
        const fromSample = Math.min(last - 1, split(k))
        aligned[first + k] = {word: words[first + k], start: fromSample, end: Math.max(fromSample + 1, split(k + 1))}
      }
    }
    from = to
  }
  return aligned
}

export async function decodeVoice(file, sampleRate = 48_000, tempo = 1) {
  const {stdout} = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vn',
    ...(tempo === 1 ? [] : ['-af', `atempo=${tempo}`]),
    '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', '-'], {
    encoding: 'buffer', maxBuffer: 128 * 1024 * 1024,
  })
  if (!stdout.length) throw new Error('Voice track is empty')
  return stdout
}

const whisperScript = `
import json, subprocess, sys
import numpy as np
from faster_whisper import WhisperModel

file, rate, model, cache = sys.argv[1:]
decoded = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-f", "s16le", "-ar", rate,
                                   "-ac", "1", "-i", file, "-ar", "16000", "-f", "f32le", "-"])
audio = np.frombuffer(decoded, dtype="<f4")
recognizer = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=4, download_root=cache)
segments, _ = recognizer.transcribe(audio, language="en", word_timestamps=True, condition_on_previous_text=False)
print(json.dumps([{"word": w.word, "start": w.start, "end": w.end} for s in segments for w in s.words]))
`

function pythonError(error) {
  return (error.stderr || '').trim().split('\n').at(-1) || error.message
}

export async function alignWords(text, pcm, sampleRate, {
  timed, env = process.env, warn = console.warn,
} = {}) {
  if (!tokenizeWords(text).length) return {words: [], alignment: 'none'}
  if (timed?.length) {
    const words = alignTranscript(text, timed, pcm, sampleRate)
    if (words) return {words, alignment: 'edge-boundaries'}
  }
  const python = env.WHISPER_PYTHON || (existsSync(localPython) ? localPython : null)
  if (python && env.TTS_ALIGNMENT !== 'envelope') {
    try {
      const model = env.WHISPER_MODEL || 'base.en'
      const folder = join(cache, 'whisper')
      await mkdir(folder, {recursive: true})
      const digest = createHash('sha256').update(`${model}:${sampleRate}:`).update(pcm).digest('hex')
      const cached = join(folder, digest + '.json')
      let transcript
      try {
        transcript = JSON.parse(await readFile(cached, 'utf8'))
      } catch {
        const stage = await mkdtemp(join(tmpdir(), 'tiny-world-align-'))
        const temporary = `${cached}.${process.pid}.${randomUUID()}.tmp`
        try {
          const file = join(stage, 'voice.pcm')
          await writeFile(file, pcm)
          const {stdout} = await exec(python, ['-c', whisperScript, file, String(sampleRate), model, folder], {
            timeout: 180_000, env: {...env, HF_HUB_DISABLE_XET: env.HF_HUB_DISABLE_XET ?? '1'},
          })
          transcript = JSON.parse(stdout)
          await writeFile(temporary, stdout)
          await rename(temporary, cached)
        } finally {
          await Promise.all([rm(stage, {recursive: true, force: true}), rm(temporary, {force: true})])
        }
      }
      const words = alignTranscript(text, transcript, pcm, sampleRate)
      if (words) return {words, alignment: 'faster-whisper'}
      throw new Error('recognized fewer than 60% of the scripted words')
    } catch (error) {
      warn(`Faster Whisper alignment unavailable: ${pythonError(error)}. Using the speech envelope.`)
    }
  }
  return {words: alignWordsToEnvelope(text, pcm, sampleRate), alignment: 'envelope'}
}

const kokoroScript = `
import sys
import onnxruntime as rt
import soundfile as sf
from kokoro_onnx import Kokoro

model, voices, voice, speed, output, text = sys.argv[1:]
options = rt.SessionOptions()
options.intra_op_num_threads = 4
session = rt.InferenceSession(model, sess_options=options, providers=["CPUExecutionProvider"])
kokoro = Kokoro.from_session(session, voices)
lang = "en-gb" if voice.startswith("b") else "en-us"
samples, rate = kokoro.create(text, voice=voice, speed=float(speed), lang=lang)
sf.write(output, samples, rate)
`

const edgeScript = `
import asyncio, json, sys, edge_tts

async def main():
    text, voice, rate, output = sys.argv[1:]
    words = []
    with open(output, "wb") as audio:
        async for part in edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary").stream():
            if part["type"] == "audio":
                audio.write(part["data"])
            elif part["type"] == "WordBoundary":
                words.append({"word": part["text"], "start": part["offset"] / 1e7,
                              "end": (part["offset"] + part["duration"]) / 1e7})
    print(json.dumps(words))

asyncio.run(main())
`

async function postAudio(url, headers, payload, output, fetcher) {
  const response = await fetcher(url, {
    method: 'POST', headers: {'Content-Type': 'application/json', ...headers},
    body: JSON.stringify(payload), signal: AbortSignal.timeout(90_000),
  })
  if (!response.ok) throw new Error(`TTS request failed (HTTP ${response.status}): ${(await response.text()).slice(0, 500)}`)
  await writeFile(output, Buffer.from(await response.arrayBuffer()))
}

const adapters = {
  async kokoro({text, voice, speed = 1.06, env, stage}) {
    const python = env.KOKORO_PYTHON || localPython
    const folder = env.KOKORO_MODEL_DIR || join(cache, 'kokoro')
    const file = join(stage, 'voice.wav')
    for (const needed of [python, join(folder, 'kokoro-v1.0.onnx'), join(folder, 'voices-v1.0.bin')]) {
      if (!existsSync(needed)) throw new Error(`missing ${needed}`)
    }
    await exec(python, ['-c', kokoroScript, join(folder, 'kokoro-v1.0.onnx'),
      join(folder, 'voices-v1.0.bin'), voice, String(speed), file, text], {timeout: 90_000})
    return {file}
  },
  async openai({text, voice, instructions, env, stage, fetcher}) {
    if (!env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY to use the openai voice provider')
    const file = join(stage, 'voice.wav')
    await postAudio('https://api.openai.com/v1/audio/speech', {Authorization: `Bearer ${env.OPENAI_API_KEY}`},
      buildOpenAiTtsPayload(text, {voice, instructions}, env), file, fetcher)
    return {file}
  },
  async elevenlabs({text, voice, env, stage, fetcher}) {
    if (!env.ELEVENLABS_API_KEY) throw new Error('Set ELEVENLABS_API_KEY to use the elevenlabs voice provider')
    const file = join(stage, 'voice.mp3')
    await postAudio(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
      {'xi-api-key': env.ELEVENLABS_API_KEY}, {text, model_id: env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5'}, file, fetcher)
    return {file}
  },
  async edge({text, voice, env, stage}) {
    let python = env.EDGE_TTS_PYTHON
    if (!python) {
      const {stdout} = await exec('which', ['edge-tts']).catch(() => {
        throw new Error('edge-tts is missing from PATH')
      })
      const shebang = (await readFile(stdout.trim(), 'utf8')).split('\n', 1)[0]
      python = shebang.match(/^#!\s*(\S*python[\d.]*)/)?.[1] || 'python3'
    }
    const file = join(stage, 'voice.mp3')
    for (let attempt = 1; ; attempt++) {
      try {
        const {stdout} = await exec(python, ['-c', edgeScript, text, voice, env.EDGE_TTS_RATE || '+8%', file],
          {timeout: 30_000})
        const timed = JSON.parse(stdout)
        if (!timed.length) throw new Error('Empty Edge word boundaries')
        return {file, timed}
      } catch (error) {
        if (attempt === 4) throw new Error(pythonError(error))
        await delay(attempt * 1000)
      }
    }
  },
  async file({voiceFile}) {
    return {file: voiceFile}
  },
}

// Returns decoded mono PCM and script words with start/end sample indexes.
export async function synthesizeShot(text, options = {}) {
  const {sampleRate = 48_000, tempo = 1, env = process.env, warn = console.warn, fetcher = fetch} = options
  let selection = resolveProvider(options, env)
  if (selection.provider !== 'file' && !tokenizeWords(text).length) throw new Error('Narration text is empty')
  const stage = await mkdtemp(join(tmpdir(), 'tiny-world-tts-'))
  const render = async () => {
    const {file, timed} = await adapters[selection.provider]({...options, ...selection, text, env, stage, fetcher})
    return {
      pcm: await decodeVoice(file, sampleRate, tempo),
      timed: timed?.map(({word, start, end}) => ({word, start: start / tempo, end: end / tempo})),
    }
  }
  try {
    let audio
    try {
      audio = await render()
    } catch (error) {
      if (selection.provider !== 'kokoro') throw error
      const reason = pythonError(error)
      if (options.fallback === false) throw new Error(`Kokoro: ${reason}`, {cause: error})
      warn(`Kokoro failed: ${reason}. Falling back to Edge.`)
      selection = resolveProvider({provider: 'edge'}, env)
      audio = await render()
    }
    const {pcm} = audio
    return {...selection, pcm, sampleRate, ...await alignWords(text, pcm, sampleRate, {...audio, env, warn})}
  } finally {
    await rm(stage, {recursive: true, force: true})
  }
}
