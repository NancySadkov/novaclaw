export * as CommunityWork from "./work"

import { createHash } from "node:crypto"
import type { CommunityMessage } from "./message"


export const DEFAULT_DIFFICULTY = 16

export const MAX_DIFFICULTY = 32

const digest = (signature: string, nonce: number): Buffer =>
  createHash("sha256").update(`${signature}:${nonce}`).digest()

const leadingZeroBits = (hash: Buffer): number => {
  let bits = 0
  for (const byte of hash) {
    if (byte === 0) {
      bits += 8
      continue
    }
    bits += Math.clz32(byte) - 24
    break
  }
  return bits
}

export const solve = (
  signature: string,
  difficulty: number = DEFAULT_DIFFICULTY,
  maxAttempts = 50_000_000,
): number | undefined => {
  for (let nonce = 0; nonce < maxAttempts; nonce++) {
    if (leadingZeroBits(digest(signature, nonce)) >= difficulty) return nonce
  }
  return undefined
}

export const verify = (
  signature: string,
  nonce: number,
  difficulty: number = DEFAULT_DIFFICULTY,
): boolean => {
  if (!Number.isInteger(nonce) || nonce < 0) return false
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > MAX_DIFFICULTY) return false
  return leadingZeroBits(digest(signature, nonce)) >= difficulty
}

export const prove = <T extends { readonly signature: string }>(
  message: T,
  difficulty: number = DEFAULT_DIFFICULTY,
): (T & { readonly nonce: number }) | undefined => {
  const nonce = solve(message.signature, difficulty)
  return nonce === undefined ? undefined : { ...message, nonce }
}
