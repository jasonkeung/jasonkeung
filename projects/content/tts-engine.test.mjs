import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {
  alignTranscript, alignWordsToEnvelope, buildOpenAiTtsPayload, resolveProvider, synthesizeShot,
} from './tts-engine.mjs'

const sampleRate = 16_000
function speechFixture() {
  const pcm = Buffer.alloc(sampleRate * 2)
  for (const [from, to] of [[0.10, 0.30], [0.61, 0.81]]) {
    for (let i = from * sampleRate; i < to * sampleRate; i++) {
      pcm.writeInt16LE(Math.round(6000 * Math.sin(i / 9)), i * 2)
    }
  }
  return pcm
}

function waveFixture() {
  const pcm = speechFixture()
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(pcm.length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

test('Voice selection defaults to Kokoro and honors overrides for all providers', () => {
  assert.deepEqual(resolveProvider({}, {}), {provider: 'kokoro', voice: 'am_michael'})
  assert.equal(resolveProvider({provider: 'kokoro'}, {KOKORO_VOICE: 'am_fenrir'}).voice, 'am_fenrir')
  assert.equal(resolveProvider({provider: 'edge'}, {}).voice, 'en-US-AndrewNeural')
  assert.equal(resolveProvider({provider: 'elevenlabs'}, {ELEVENLABS_VOICE_ID: 'voice-id'}).voice, 'voice-id')
  assert.deepEqual(resolveProvider({provider: 'file', voiceFile: 'voice.mp3'}, {}),
    {provider: 'file', voiceFile: 'voice.mp3'})
  assert.throws(() => resolveProvider({provider: 'file'}, {}), /requires --voice-file/)
  assert.throws(() => resolveProvider({provider: 'toString'}, {}), /Unknown voice provider/)
})

test('OpenAI payload includes WAV and style controls when the model supports them', () => {
  const payload = buildOpenAiTtsPayload('Hey.', {}, {})
  assert.equal(payload.model, 'gpt-4o-mini-tts')
  assert.equal(payload.voice, 'cedar')
  assert.equal(payload.response_format, 'wav')
  assert.match(payload.instructions, /slightly deadpan/)
  assert.equal(buildOpenAiTtsPayload('Hey.', {voice: 'ash'}, {OPENAI_TTS_VOICE: 'onyx'}).voice, 'ash')
  assert.equal(buildOpenAiTtsPayload('Hey.', {instructions: 'Just say it.'}, {}).instructions, 'Just say it.')
  assert.ok(!Object.hasOwn(buildOpenAiTtsPayload('Hey.', {}, {OPENAI_TTS_MODEL: 'tts-1'}), 'instructions'))
})

test('Envelope alignment skips head and tail silence and respects a long internal pause', () => {
  const [first, second] = alignWordsToEnvelope('Go—go!', speechFixture(), sampleRate)
  assert.equal(first.word, 'Go')
  assert.equal(second.word, 'go')
  assert.ok(first.start / sampleRate >= 0.08 && first.end / sampleRate <= 0.32)
  assert.ok(second.start / sampleRate >= 0.59 && second.end / sampleRate <= 0.82)
  assert.throws(() => alignWordsToEnvelope('Silent', Buffer.alloc(4000), sampleRate), /No speech energy/)
})

test('Alignment preserves script spelling and interpolates a normalized number between matched words', () => {
  const words = alignTranscript('At least fifty-six strangers', [
    {word: 'At', start: 0.1, end: 0.18}, {word: 'least', start: 0.18, end: 0.22},
    {word: '56', start: 0.22, end: 0.67}, {word: 'strangers.', start: 0.67, end: 0.81},
  ], speechFixture(), sampleRate)
  assert.deepEqual(words.map(({word}) => word), ['At', 'least', 'fifty-six', 'strangers'])
  assert.deepEqual(words[0], {word: 'At', start: 1600, end: 2880})
  assert.ok(words[2].start >= words[1].end && words[2].end <= words[3].start)
  assert.equal(alignTranscript('Unrelated text', [], speechFixture(), sampleRate), null)
})

test('A user WAV can be decoded as a single file or aligned to a supplied script', async () => {
  const stage = await mkdtemp(join(tmpdir(), 'tts-engine-test-'))
  try {
    const voiceFile = join(stage, 'voice.wav')
    await writeFile(voiceFile, waveFixture())
    const options = {provider: 'file', voiceFile, env: {TTS_ALIGNMENT: 'envelope'}, sampleRate}
    const track = await synthesizeShot('', options)
    assert.equal(track.alignment, 'none')
    assert.deepEqual(track.pcm, speechFixture())
    const timed = await synthesizeShot('Go go', options)
    assert.equal(timed.alignment, 'envelope')
    assert.equal(timed.words.length, 2)
  } finally {
    await rm(stage, {recursive: true, force: true})
  }
})

test('Cloud adapters send provider-specific authenticated payloads and align the returned audio', async () => {
  const env = {
    OPENAI_API_KEY: 'test-openai', ELEVENLABS_API_KEY: 'test-elevenlabs',
    ELEVENLABS_MODEL: 'test-model', TTS_ALIGNMENT: 'envelope',
  }
  const requests = []
  const fetcher = async (url, request) => {
    requests.push({url, headers: request.headers, data: JSON.parse(request.body)})
    return new Response(waveFixture())
  }
  for (const provider of ['openai', 'elevenlabs']) {
    const result = await synthesizeShot('Go go', {provider, env, fetcher, sampleRate})
    assert.equal(result.provider, provider)
    assert.equal(result.words.length, 2)
  }
  assert.equal(requests[0].url, 'https://api.openai.com/v1/audio/speech')
  assert.equal(requests[0].headers.Authorization, 'Bearer test-openai')
  assert.equal(requests[0].data.input, 'Go go')
  assert.match(requests[1].url, /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\//)
  assert.equal(requests[1].headers['xi-api-key'], 'test-elevenlabs')
  assert.deepEqual(requests[1].data, {text: 'Go go', model_id: 'test-model'})
})
