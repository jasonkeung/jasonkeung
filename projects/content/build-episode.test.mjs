import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {makeVoicePreview, normalizeAudio, parseOptions, representativeFrames, verifyFinal} from './build-episode.mjs'
import {auditCharacterSpacing, MIN_CHARACTER_SPACING} from './qa-audit.mjs'

test('uses available cores and accepts explicit render overrides', () => {
  assert.equal(parseOptions(['coffee', '--mode', 'draft'], 64, 16).concurrency, 12)
  assert.equal(parseOptions(['coffee', '--mode', 'draft'], 1, 1).concurrency, 1)
  assert.equal(parseOptions(['coffee', '--mode', 'stills'], 64, 16).concurrency, 2)
  const qa = parseOptions(['career', '--mode', 'qa'], 64, 16)
  assert.equal(qa.mode, 'qa')
  assert.equal(qa.concurrency, 2)
  const options = parseOptions(['career', '--mode', 'final', '--seed', '0',
    '--concurrency', '20', '--gl', 'vulkan', '--keep-tmp'], 8, 8)
  assert.equal(options.seed, 0)
  assert.equal(options.concurrency, 20)
  assert.equal(options.gl, 'vulkan')
  assert.equal(options.keepTmp, true)
})

test('handles help and rejects invalid flags or values', () => {
  assert.equal(parseOptions(['--help']), null)
  for (const flags of [
    ['--mode', 'preview'], ['--concurrency', '0'], ['--seed', '1.5'],
    ['--gl', 'software'], ['--trace'], ['--unknown'],
  ]) {
    assert.throws(() => parseOptions(['coffee', '--mode', 'stills', ...flags]))
  }
  assert.throws(() => parseOptions(['toString', '--mode', 'vo']))
})

test('samples across the shot order and includes the opening and payoff', () => {
  const shots = Array.from({length: 11}, (_, index) => ({
    startFrame: index * 30, endFrame: (index + 1) * 30,
  }))
  assert.deepEqual(representativeFrames(shots), [0, 76, 136, 196, 256, 325])
  assert.deepEqual(representativeFrames(shots.slice(0, 4)), [0, 46, 76, 115])
  assert.deepEqual(representativeFrames([{startFrame: 0, endFrame: 1}]), [0])
})

test('the overlap audit passes actors in separate lanes, including at the threshold', () => {
  const actors = [
    {id: 'east', x: 0, z: 0},
    {id: 'west', x: 0, z: MIN_CHARACTER_SPACING},
  ]
  const report = auditCharacterSpacing(3, () => ({shot: 'street', actors}))
  assert.deepEqual(report, {totalFrames: 3, minimumDistance: MIN_CHARACTER_SPACING, violations: []})
})

test('the overlap audit reports the exact colliding pair and shot at a cut', () => {
  const report = auditCharacterSpacing(3, (frame) => ({
    shot: frame === 2 ? 'payoff' : 'street',
    actors: [
      {id: 'solo', x: 4, z: 4},
      {id: 'loyal', x: 0, z: 0},
      {id: 'hopper', x: frame === 2 ? 0.3 : 1, z: 0.4},
    ],
  }))
  assert.deepEqual(report, {
    totalFrames: 3, minimumDistance: 0.5,
    violations: [{frame: 2, shot: 'payoff', actorA: 'loyal', actorB: 'hopper', distance: 0.5}],
  })
})

function duration(file) {
  return Number(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file,
  ], {encoding: 'utf8'}))
}

test('voice preview preserves timing for short clips and trims clips past their shot', (context) => {
  const temp = mkdtempSync(join(tmpdir(), 'tw-vo-test-'))
  context.after(() => rmSync(temp, {recursive: true, force: true}))
  for (const [index, length] of [0.2, 0.8].entries()) {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `sine=duration=${length}`,
      join(temp, `shot-${index}.mp3`)])
  }
  const shots = [0, 1].map((index) => ({
    startFrame: index * 15, endFrame: (index + 1) * 15, src: `audio/vo/shot-${index}.mp3`,
  }))
  const output = join(temp, 'preview.mp3')
  makeVoicePreview({shots}, temp, output)
  assert.ok(Math.abs(duration(output) - 1) < 0.06)
})

test('final post-processing normalizes audio and preserves video stream metadata', (context) => {
  const temp = mkdtempSync(join(tmpdir(), 'tw-final-test-'))
  context.after(() => rmSync(temp, {recursive: true, force: true}))
  const input = join(temp, 'input.mp4')
  const output = join(temp, 'output.mp4')
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=1080x1920:r=30:d=3',
    '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '2', '-c:a', 'aac', input])
  normalizeAudio(input, output)
  verifyFinal(output, 90)
  assert.throws(() => verifyFinal(output, 30), /ffprobe/)
  const analysis = spawnSync('ffmpeg', ['-hide_banner', '-i', output, '-vn',
    '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], {encoding: 'utf8'})
  assert.equal(analysis.status, 0, analysis.stderr)
  const levels = JSON.parse(analysis.stderr.match(/\{\s*"input_i"[\s\S]*?\}/)[0])
  assert.ok(Math.abs(Number(levels.input_i) + 14) < 0.5)
  assert.ok(Number(levels.input_tp) <= -1.2)
})
