import { describe, expect, test } from "bun:test"
import { CommunityWork } from "@novaclaw/core/community/work"


const SIGNATURE = "sig_" + "a".repeat(86)

describe("CommunityWork", () => {
  test("a solved nonce verifies, at a difficulty cheap enough to test", () => {
    const nonce = CommunityWork.solve(SIGNATURE, 8)
    expect(nonce).toBeDefined()
    expect(CommunityWork.verify(SIGNATURE, nonce!, 8)).toBe(true)
  })

  test("🔴 work does not transfer to another message", () => {
    const nonce = CommunityWork.solve(SIGNATURE, 8)!
    expect(CommunityWork.verify("sig_" + "b".repeat(86), nonce, 8)).toBe(false)
  })

  test("🔴 a wrong or absent nonce fails, and a HARDER demand fails a weaker proof", () => {
    const nonce = CommunityWork.solve(SIGNATURE, 8)!
    expect(CommunityWork.verify(SIGNATURE, nonce + 1, 8)).toBe(false)
    expect(CommunityWork.verify(SIGNATURE, nonce, 20)).toBe(false)
  })

  test("🔴 a hostile difficulty cannot make a receiver burn CPU", () => {
    const nonce = CommunityWork.solve(SIGNATURE, 8)!
    expect(CommunityWork.verify(SIGNATURE, nonce, CommunityWork.MAX_DIFFICULTY + 1)).toBe(false)
    expect(CommunityWork.verify(SIGNATURE, nonce, 0)).toBe(false)
    expect(CommunityWork.verify(SIGNATURE, nonce, -5)).toBe(false)
  })

  test("garbage nonces are refused rather than throwing", () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(CommunityWork.verify(SIGNATURE, bad, 8)).toBe(false)
  })

  test("solving reports failure instead of hanging", () => {
    expect(CommunityWork.solve(SIGNATURE, 32, 1)).toBeUndefined()
  })
})
