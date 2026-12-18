import { createHash } from "node:crypto"

export type Random = () => number

export const seeded = (seed: string): Random => {
  let state = createHash("sha256").update(seed).digest().readUInt32LE(0)
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

export const shuffled = <T>(items: readonly T[], random: Random): T[] => {
  const out = [...items]
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[out[index], out[other]] = [out[other]!, out[index]!]
  }
  return out
}

export const sample = <T>(items: readonly T[], count: number, random: Random): T[] =>
  shuffled(items, random).slice(0, Math.max(0, Math.min(count, items.length)))

export const coin = (random: Random): boolean => random() < 0.5
