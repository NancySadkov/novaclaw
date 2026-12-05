export * as VisceralSound from "./sound"

export const AUDIO_EXTENSIONS = ["mp3", "wav", "flac", "ogg", "opus", "m4a", "aac"] as const

const RATE = 22050

export interface Default {
  readonly name: string
  readonly about?: string
  readonly samples: () => Float32Array
}

const seconds = (length: number) => new Float32Array(Math.round(RATE * length))

const fadeOut = (out: Float32Array, length: number): Float32Array => {
  const span = Math.min(out.length, Math.round(length * RATE))
  for (let index = 0; index < span; index++) out[out.length - 1 - index] = (out[out.length - 1 - index] ?? 0) * (index / span)
  return out
}

const normalize = (out: Float32Array, peak: number): Float32Array => {
  const top = out.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0)
  return top === 0 ? out : out.map((sample) => (sample * peak) / top)
}

const squareBelowNyquist = (frequency: number, time: number): number => {
  let sum = 0
  for (let harmonic = 1; harmonic * frequency < RATE / 2; harmonic += 2) sum += Math.sin(2 * Math.PI * frequency * harmonic * time) / harmonic
  return sum
}

const alarm = (): Float32Array => {
  const beep = 0.11
  const gap = 0.05
  const group = 4 * (beep + gap) + 0.3
  const out = seconds(4 * group)
  for (let index = 0; index < out.length; index++) {
    const time = index / RATE
    const inGroup = time % group
    const slot = Math.floor(inGroup / (beep + gap))
    const intoSlot = inGroup % (beep + gap)
    if (slot >= 4 || intoSlot >= beep) continue
    const frequency = slot % 2 === 0 ? 1760 : 2350
    const edge = Math.min(1, intoSlot / 0.004, (beep - intoSlot) / 0.004)
    out[index] = squareBelowNyquist(frequency, time) * edge
  }
  return normalize(out, 0.9)
}

const tone = (out: Float32Array, start: number, frequency: number, decay: number, level: number, partials: readonly (readonly [number, number])[] = [[1, 1]]) => {
  const first = Math.round(start * RATE)
  for (let index = first; index < out.length; index++) {
    const time = (index - first) / RATE
    const attack = Math.min(1, time / 0.005)
    let sum = 0
    for (const [ratio, weight] of partials) sum += weight * Math.sin(2 * Math.PI * frequency * ratio * time) * Math.exp(-time * ratio / decay)
    out[index] = (out[index] ?? 0) + level * attack * sum
  }
}

const chime = (): Float32Array => {
  const out = seconds(2.6)
  tone(out, 0, 1318.5, 0.45, 0.4)
  tone(out, 0.28, 1046.5, 0.6, 0.4)
  return fadeOut(out, 0.3)
}

const bell = (): Float32Array => {
  const out = seconds(3.5)
  tone(out, 0, 660, 0.9, 0.35, [[1, 1], [2.76, 0.5], [5.4, 0.25], [8.93, 0.12]])
  return fadeOut(out, 0.4)
}

const ping = (): Float32Array => {
  const out = seconds(0.7)
  tone(out, 0, 1760, 0.12, 0.5)
  return fadeOut(out, 0.1)
}

const knock = (): Float32Array => {
  const out = seconds(1.1)
  let seed = 0x2545f491
  const noise = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return ((seed >>> 0) / 0xffffffff) * 2 - 1
  }
  for (const start of [0, 0.22, 0.44]) {
    const first = Math.round(start * RATE)
    let low = 0
    for (let index = first; index < Math.min(out.length, first + Math.round(0.12 * RATE)); index++) {
      const time = (index - first) / RATE
      low += 0.18 * (noise() - low)
      out[index] = 0.9 * (low + 0.6 * Math.sin(2 * Math.PI * 140 * time)) * Math.exp(-time / 0.025)
    }
  }
  return out
}

export const DEFAULTS: readonly Default[] = [
  { name: "alarm", about: "loud, to wake or call someone", samples: alarm },
  { name: "chime", about: "gentle", samples: chime },
  { name: "bell", samples: bell },
  { name: "ping", samples: ping },
  { name: "knock", samples: knock },
]

export const DEFAULT_LIST = DEFAULTS.map((sound) => (sound.about === undefined ? sound.name : `${sound.name} (${sound.about})`)).join(", ")

export const wav = (samples: Float32Array): Uint8Array => {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string) => [...value].forEach((char, at) => view.setUint8(offset + at, char.charCodeAt(0)))
  text(0, "RIFF")
  view.setUint32(4, 36 + samples.length * 2, true)
  text(8, "WAVE")
  text(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, "data")
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true))
  return bytes
}
