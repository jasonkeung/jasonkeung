#!/usr/bin/env node
/**
 * Procedural Micro-SFX generator (zero dependencies, pure Node.js).
 *
 * Writes clean 44.1 kHz / 16-bit / mono WAV files into
 * `studio/public/audio/sfx/` for Coffee Street's event-driven sound design:
 *
 *   whoosh.wav   ~180 ms filtered noise sweep       (camera cuts)
 *   pop.wav      ~75 ms  warm short sine pop        (customer purchases)
 *   soldout.wav  ~220 ms muted low double-buzz      (SOLD OUT!)
 *   chime.wav    ~320 ms bright two-note cash chime (profit / hero buy / payoff)
 *   tick.wav     ~45 ms  subtle soft tick           (Day 2→5 time-lapse)
 *
 * Every sound is synthesized deterministically (seeded noise, fixed envelopes)
 * so repeated runs produce byte-identical files.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SAMPLE_RATE = 44100
const OUT_DIR = join(__dirname, 'studio', 'public', 'audio', 'sfx')

/** Tiny deterministic PRNG (no Math.random) so the noise sounds are stable. */
function mulberry32(seed) {
  let a = seed >>> 0
  return function next() {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function seconds(s) {
  return Math.round(s * SAMPLE_RATE)
}

/** Clamp a float sample to 16-bit PCM and write a minimal RIFF/WAVE file. */
function writeWav(filePath, samples) {
  const numChannels = 1
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = Buffer.alloc(44 + dataSize)

  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(numChannels, 22)
  buffer.writeUInt32LE(SAMPLE_RATE, 24)
  buffer.writeUInt32LE(SAMPLE_RATE * numChannels * bytesPerSample, 28)
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataSize, 40)

  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2)
  }
  writeFileSync(filePath, buffer)
}

/** Scale a signal down to a safe peak so nothing clips. */
function normalize(samples, peak = 0.92) {
  let max = 0
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i])
    if (a > max) max = a
  }
  if (max < 1e-6) return samples
  const gain = peak / max
  if (gain >= 1) return samples
  const out = new Float64Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain
  return out
}

/** ~180 ms filtered noise sweep — one-pole low-pass with rising brightness. */
function whoosh() {
  const n = seconds(0.18)
  const samples = new Float64Array(n)
  const rand = mulberry32(0x5eed)
  let lp = 0
  for (let i = 0; i < n; i++) {
    const t = i / n
    const noise = rand() * 2 - 1
    // Sweep the cutoff from dark (0.03) to bright (0.42) across the whoosh.
    const cutoff = 0.03 + 0.39 * t
    const k = 1 - Math.exp(-2 * Math.PI * cutoff)
    lp += k * (noise - lp)
    // Quick attack, longer tail.
    const env = Math.min(1, t / 0.15) * Math.pow(1 - t, 1.5)
    samples[i] = lp * env * 0.9
  }
  return normalize(samples)
}

/** ~75 ms warm short sine pop — quick gliss down plus fast exponential decay. */
function pop() {
  const n = seconds(0.075)
  const samples = new Float64Array(n)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / n
    const freq = 290 + 130 * Math.exp(-t * 9)
    phase += (2 * Math.PI * freq) / SAMPLE_RATE
    const env = Math.exp(-t * 9) * (1 - Math.exp(-t * 60))
    samples[i] = Math.sin(phase) * env * 0.8
  }
  return normalize(samples)
}

/** ~220 ms muted low double-buzz — two soft, smoothed square-ish bumps. */
function soldout() {
  const n = seconds(0.22)
  const samples = new Float64Array(n)
  const bump = (startIndex, endIndex, freq) => {
    let phase = 0
    for (let i = startIndex; i < endIndex; i++) {
      const local = (i - startIndex) / (endIndex - startIndex)
      phase += (2 * Math.PI * freq) / SAMPLE_RATE
      // Low, quiet, slightly hollow harmonic stack.
      const wave = Math.sin(phase) + 0.4 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase)
      samples[i] += wave * Math.sin(Math.PI * local) * 0.24
    }
  }
  bump(0, seconds(0.11), 130)
  bump(seconds(0.11), n, 98)
  return normalize(samples)
}

/** ~320 ms bright two-note cash chime (A5 → E6), bell-style decay. */
function chime() {
  const n = seconds(0.32)
  const samples = new Float64Array(n)
  const note = (startSeconds, durationSeconds, freq, amp) => {
    const start = Math.round(startSeconds * SAMPLE_RATE)
    const count = seconds(durationSeconds)
    let phase = 0
    for (let i = 0; i < count; i++) {
      const t = i / count
      phase += (2 * Math.PI * freq) / SAMPLE_RATE
      const env = Math.exp(-t * 4.5) * (1 - Math.exp(-t * 120))
      const wave = Math.sin(phase) + 0.35 * Math.sin(2 * phase) + 0.15 * Math.sin(3 * phase)
      samples[start + i] += wave * env * amp
    }
  }
  note(0.0, 0.16, 880.0, 0.5)
  note(0.12, 0.2, 1318.51, 0.5)
  return normalize(samples)
}

/** ~45 ms subtle soft tick — tiny high sine blip with a fast decay. */
function tick() {
  const n = seconds(0.045)
  const samples = new Float64Array(n)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / n
    phase += (2 * Math.PI * 1800) / SAMPLE_RATE
    samples[i] = Math.sin(phase) * Math.exp(-t * 40) * 0.4
  }
  return normalize(samples)
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true })
  const sounds = {
    'whoosh.wav': whoosh(),
    'pop.wav': pop(),
    'soldout.wav': soldout(),
    'chime.wav': chime(),
    'tick.wav': tick(),
  }
  for (const [name, samples] of Object.entries(sounds)) {
    const file = join(OUT_DIR, name)
    writeWav(file, samples)
    const ms = ((samples.length / SAMPLE_RATE) * 1000).toFixed(0)
    console.log(`wrote ${file} (${samples.length} samples, ~${ms} ms)`)
  }
}

main()
