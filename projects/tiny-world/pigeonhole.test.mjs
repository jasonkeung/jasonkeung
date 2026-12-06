import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import test from 'node:test'
import {tokenizeWords} from './tts-engine.mjs'

const audio = new URL('./studio/public/audio/pigeonhole/', import.meta.url)
const skip = ['manifest.json', 'music.wav'].every(file => existsSync(new URL(file, audio)))
  ? false
  : 'Generated Pigeonhole audio artifacts are missing (manifest.json and music.wav)'
const manifest = () => JSON.parse(readFileSync(new URL('manifest.json', audio), 'utf8'))

test('Pigeonhole proof counts all bit strings and includes zero hairs', () => {
  const inputs = 2 ** 4
  const shorter = [1, 2, 3].reduce((sum, length) => sum + 2 ** length, 0)
  assert.equal(inputs, 16)
  assert.equal(shorter, 14)
  assert.ok(inputs > shorter)
  const residents = 8_300_000
  const hairCounts = 150_000 + 1
  assert.ok(residents > hairCounts)
  assert.equal(Math.ceil(residents / hairCounts), 56)
})

test('Six contiguous shots have bounded words, six-frame breaths and valid cues', {skip}, () => {
  const {fps, totalFrames, shots} = manifest()
  assert.equal(fps, 30)
  assert.deepEqual(shots.map(({id}) => id), [
    'hook_nyc', 'socks_warmup', 'pigeons_rule', 'nyc_proof', 'zip_compression', 'loop_payoff',
  ])
  let cursor = 0
  for (const [index, shot] of shots.entries()) {
    assert.equal(shot.startFrame, cursor)
    const length = shot.endFrame - shot.startFrame
    const breath = index < shots.length - 1 ? 6 : 0
    assert.deepEqual(shot.words.map(({word}) => word), tokenizeWords(shot.text))
    let previousStart = -1
    for (const {word, startFrame, endFrame} of shot.words) {
      assert.ok(word && startFrame >= 0 && startFrame >= previousStart)
      assert.ok(endFrame > startFrame && endFrame <= length - breath)
      previousStart = startFrame
    }
    for (const {frame, sound, gain} of shot.events) {
      assert.ok(frame >= 3 && frame < length)
      assert.ok(['pop', 'chime', 'soldout', 'whoosh', 'tick'].includes(sound))
      assert.ok(gain > 0 && gain < 1)
    }
    cursor = shot.endFrame
  }
  assert.equal(cursor, totalFrames)
})

test('The generated music is stereo 48 kHz PCM and drops out for the ZIP glitch', {skip}, () => {
  const wav = readFileSync(new URL('music.wav', audio))
  const {totalFrames, shots} = manifest()
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt16LE(20), 1)
  assert.equal(wav.readUInt16LE(22), 2)
  assert.equal(wav.readUInt32LE(24), 48_000)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.readUInt32LE(40), totalFrames * 1600 * 4)
  assert.ok(wav.subarray(44, 44 + 48_000 * 4).some(Boolean))
  const zip = shots.find(({id}) => id === 'zip_compression')
  const glitch = zip.events.find(({id}) => id === 'glitch')
  const phrase = zip.words.find(({word}) => word === 'your')
  const dropout = 44 + (zip.startFrame + phrase.startFrame - 2) * 1600 * 4
  const resume = 44 + (zip.startFrame + glitch.frame) * 1600 * 4 + 1.5 * 48_000 * 4
  assert.ok(dropout < resume && resume < wav.length)
  assert.ok(wav.subarray(dropout, resume).every((byte) => byte === 0))
})

test('The v2 punchlines trigger the matching scene events', {skip}, () => {
  const anchors = {
    hook_nyc: {pair: 'same'},
    socks_warmup: {sock3: 'third', match: 'matching'},
    pigeons_rule: {squeeze: 'roommate', rule: 'collision'},
    nyc_proof: {overflow: 'fifty-six'},
    zip_compression: {inputs: 'sixteen', slots: 'fourteen', collision: 'same', glitch: 'no'},
    loop_payoff: {recapZip: 'ZIP', recapCity: 'million', finalRule: 'same'},
  }
  for (const shot of manifest().shots) {
    for (const [id, anchor] of Object.entries(anchors[shot.id])) {
      const expected = shot.words.find(({word}) => word === anchor)
      assert.ok(expected, `${shot.id} contains ${anchor}`)
      assert.equal(shot.events.find((event) => event.id === id)?.frame, expected.startFrame)
    }
  }
})
