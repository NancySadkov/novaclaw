import { describe, expect, test } from "bun:test"
import { CommunityAdmission } from "@novaclaw/core/community/admission"

describe("the ingress governor", () => {
  const at = (state: CommunityAdmission.State, source: string, now: number) => {
    const refusal = CommunityAdmission.admit(state, source, now)
    if (refusal === undefined) CommunityAdmission.release(state)
    return refusal
  }

  test("🔴 one source cannot spend the instance's whole minute", () => {
    const state = CommunityAdmission.make()
    for (let i = 0; i < CommunityAdmission.PER_SOURCE_PER_MINUTE; i++)
      expect(at(state, "1.2.3.4", 1_000), `request ${i} is within the allowance`).toBeUndefined()
    expect(at(state, "1.2.3.4", 1_000)).toBe("rate")

    expect(at(state, "5.6.7.8", 1_000)).toBeUndefined()

    expect(at(state, "1.2.3.4", 1_000 + 60_000)).toBeUndefined()
  })

  test("🔴 a source's REFUSED requests do not spend the instance's global allowance", () => {
    const state = CommunityAdmission.make()
    let admitted = 0
    for (let i = 0; i < CommunityAdmission.GLOBAL_PER_MINUTE; i++)
      if (at(state, "1.2.3.4", 1_000) === undefined) admitted++
    expect(admitted).toBe(CommunityAdmission.PER_SOURCE_PER_MINUTE)

    expect(at(state, "5.6.7.8", 1_000)).toBeUndefined()

    expect(state.global.count).toBe(CommunityAdmission.PER_SOURCE_PER_MINUTE + 1)
  })

  test("🔴 many sources cannot walk past the per-source limit — the global ceiling", () => {
    const state = CommunityAdmission.make()
    let admitted = 0
    for (let i = 0; i < CommunityAdmission.GLOBAL_PER_MINUTE * 2; i++)
      if (at(state, `10.0.${Math.floor(i / 200)}.${i % 200}`, 2_000) === undefined) admitted++
    expect(admitted).toBe(CommunityAdmission.GLOBAL_PER_MINUTE)
  })

  test("🔴 concurrency is bounded even when the rate is not spent", () => {
    const state = CommunityAdmission.make()
    for (let i = 0; i < CommunityAdmission.MAX_CONCURRENT; i++)
      expect(CommunityAdmission.admit(state, `src-${i}`, 3_000)).toBeUndefined()
    expect(CommunityAdmission.admit(state, "one-more", 3_000)).toBe("busy")

    CommunityAdmission.release(state)
    expect(CommunityAdmission.admit(state, "one-more", 3_000)).toBeUndefined()
  })

  test("🔴 the source table is BOUNDED — the key is attacker-chosen", () => {
    const state = CommunityAdmission.make()
    for (let i = 0; i < 10_000; i++) at(state, `2001:db8::${i.toString(16)}`, 4_000)
    expect(state.sources.size).toBeLessThanOrEqual(4_096)
  })

  test("⚠️ an unknown source is one shared bucket, never an exemption", () => {
    const state = CommunityAdmission.make()
    let admitted = 0
    for (let i = 0; i < CommunityAdmission.PER_SOURCE_PER_MINUTE * 2; i++)
      if (at(state, "unknown", 5_000) === undefined) admitted++
    expect(admitted).toBe(CommunityAdmission.PER_SOURCE_PER_MINUTE)
  })
})
