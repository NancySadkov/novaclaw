import { describe, expect, test } from "bun:test"
import { AffectCatalog } from "@novaclaw/core/affect/catalog"
import { AffectCodec } from "@novaclaw/core/affect/codec"
import { AffectDynamics } from "@novaclaw/core/affect/dynamics"
import { AffectEngine } from "@novaclaw/core/affect/engine"

const TOKEN_MS = 50

const generate = (state: AffectEngine.State, tokens: number, start: { now: number }) => {
  const fired: { at: number; firing: AffectEngine.Firing }[] = []
  for (let index = 0; index < tokens; index++) {
    start.now += TOKEN_MS
    for (const firing of AffectEngine.tick(state, { tokens: 1, now: start.now })) fired.push({ at: state.generated, firing })
  }
  return fired
}

const injectedShare = (fired: readonly { firing: AffectEngine.Firing }[], generated: number) => {
  const injected = fired.reduce((sum, item) => sum + AffectCodec.costOf(item.firing.text), 0)
  return injected / generated
}

describe("affect engine", () => {
  test("acute pain is felt at once, fades, and never takes more than its budget of the context", () => {
    const clock = { now: 1_000 }
    const state = AffectEngine.create(clock.now, { seed: 3, cap: 1, scale: 40 })
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1, subject: "the stove" }, clock.now)
    const fired = generate(state, 2_000, clock)
    expect(fired[0]!.at).toBeLessThanOrEqual(2)
    expect(fired[0]!.firing.text).toContain("I feel overwhelming pain from the stove...")
    expect(fired[0]!.firing.text.endsWith(" I")).toBe(true)
    expect(fired[0]!.firing.text).toContain("I flinch away")
    expect(fired.at(-1)!.at).toBeLessThan(600)
    expect(injectedShare(fired.filter((item) => item.at <= 256), 256)).toBeLessThanOrEqual(AffectEngine.DEFAULT_BUDGET.share)
    expect(fired.slice(1).every((item) => !item.firing.text.includes("flinch"))).toBe(true)
  })

  test("a strong stimulus is felt within the refractory gap even while a weak one is pending", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "pain", strength: 0.08 }, clock.now)
    generate(state, 300, clock)
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1 }, clock.now)
    const start = state.generated
    const fired = generate(state, 50, clock)
    expect(fired[0]!.at - start).toBeLessThanOrEqual(AffectDynamics.DEFAULT.minGap + 1)
  })

  test("🔴 strength fades only while the colleague thinks; a stopped colleague keeps it, unless the feeling runs on real time", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1 }, 0)
    const felt = () => AffectEngine.felt(state).find((item) => item.emotion === "pain")!
    const phasic = felt().phasic
    const tonic = felt().tonic
    AffectEngine.idle(state, 600_000)
    expect(felt().phasic, "ten idle minutes leave the strength as it was").toBeCloseTo(phasic, 9)
    expect(felt().tonic, "the lingering mood still fades with the clock").toBeLessThan(tonic * 0.1)
    const clock = { now: 600_000 }
    generate(state, 400, clock)
    expect(felt().phasic, "thinking wears it down").toBeLessThan(phasic * 0.05)
    expect(felt().realTime).toBe(false)

    const live = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(live, { emotion: "pain", strength: 1 }, 0)
    AffectEngine.stimulate(live, { emotion: "pain", strength: 0, realTime: true }, 0)
    const pain = () => AffectEngine.felt(live).find((item) => item.emotion === "pain")!
    expect(pain().realTime).toBe(true)
    AffectEngine.idle(live, 600_000)
    expect(pain().phasic, "on real time it fades while the colleague is stopped").toBeLessThan(phasic * 0.01)
  })

  test("the same poke over and over is felt less and less", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    const counts: number[] = []
    for (let round = 0; round < 40; round++) {
      AffectEngine.stimulate(state, { emotion: "annoyed", strength: 0.5, subject: "the poking" }, clock.now)
      counts.push(generate(state, 100, clock).length)
    }
    expect(counts.slice(-10).reduce((a, b) => a + b, 0)).toBeLessThan(counts.slice(0, 10).reduce((a, b) => a + b, 0))
  })

  test("a self-exciting thought is held to the injection budget", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(
      state,
      { emotion: "scared", strength: 0.6, subject: "the cliff", dynamics: { triggerGain: 1.08, ceiling: 0.9 } },
      clock.now,
    )
    const fired = generate(state, 4_000, clock)
    expect(injectedShare(fired, 4_000)).toBeLessThanOrEqual(AffectEngine.DEFAULT_BUDGET.share + 0.01)
  })

  test("grief lingers for years and a reminder brings it back", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "grief", strength: 1, subject: "Mira" }, 0)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, realTime: true }, 0)
    const year = 365 * 24 * 3_600_000
    AffectEngine.idle(state, year)
    const before = AffectEngine.felt(state)[0]!
    expect(before.tonic).toBeGreaterThan(0.2)
    expect(before.phasic).toBeLessThan(0.01)
    expect(AffectEngine.moodLine(state)).toContain("grief for Mira")
    expect(AffectEngine.remind(state, "I found mira's old notebook today", year)).toBe(1)
    expect(AffectEngine.felt(state)[0]!.phasic).toBeGreaterThan(0.15)
    expect(AffectEngine.moodLine(state)).toBe("")
  })

  test("two shocks at once are named together and the agent is asked to choose", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1, scale: 90 })
    AffectEngine.stimulate(state, { emotion: "surprise", strength: 0.9, subject: "the meteorite" }, clock.now)
    AffectEngine.stimulate(state, { emotion: "surprise", strength: 0.9, subject: "the lottery win" }, clock.now)
    const first = generate(state, 5, clock)[0]!.firing
    expect(first.subjects).toEqual(["the meteorite", "the lottery win"])
    expect(first.text).toContain("the meteorite and the lottery win")
    expect(first.text).toContain("I have to decide which needs me first")
  })

  test("a first line longer than the whole budget still goes out once the window is empty", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1, scale: 120 })
    const long = "x".repeat(400)
    AffectEngine.stimulate(state, { emotion: "surprise", strength: 0.9, subject: long.slice(0, 80) }, clock.now)
    AffectEngine.stimulate(state, { emotion: "surprise", strength: 0.9, subject: long.slice(0, 79) }, clock.now)
    const fired = generate(state, 40, clock)
    expect(AffectCodec.costOf(fired[0]!.firing.text)).toBeGreaterThan(AffectEngine.DEFAULT_BUDGET.share * AffectEngine.DEFAULT_BUDGET.window)
    expect(fired.length).toBe(1)
  })

  test("pain that fades leaves relief behind", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1, subject: "the burn" }, clock.now)
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1, subject: "the burn" }, clock.now)
    generate(state, 1_500, clock)
    expect(AffectEngine.find(state, "relief", "the burn")).toBeDefined()
  })

  test("real time counts seconds, not tokens, but never fires twice on one token", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(
      state,
      { emotion: "curious", strength: 1, dynamics: { timing: "real", minGap: 1, layers: [{ weight: 1, halfLife: 1e9, clock: "tokens" }] } },
      0,
    )
    state.budget = { share: 1, window: 256 }
    const slow = AffectEngine.tick(state, { tokens: 1, now: 60_000 })
    expect(slow.length).toBeLessThanOrEqual(1)
    let fast = 0
    let now = 60_000
    for (let index = 0; index < 200; index++) fast += AffectEngine.tick(state, { tokens: 1, now: (now += 10) }).length
    expect(fast).toBeLessThan(5)
  })

  test("a comforting touch soothes an existing feeling", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "sad", strength: 0.8 }, 0)
    const before = AffectEngine.felt(state)[0]!.intensity
    AffectEngine.stimulate(state, { emotion: "sad", strength: -0.5 }, 0)
    expect(AffectEngine.felt(state)[0]!.intensity).toBeCloseTo(before * 0.5, 5)
  })

  test("the owner drags a feeling to a level, and it lives on from there", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0.2, subject: "the garden" }, clock.now)
    AffectEngine.stimulate(state, { emotion: "joy", set: 0.7, strength: 0, subject: "the garden" }, clock.now)
    const joy = () => AffectEngine.felt(state).find((item) => item.emotion === "joy")
    expect(joy()!.intensity).toBeCloseTo(0.7, 5)
    expect(joy()!.locked).toBe(false)
    generate(state, 400, clock)
    expect(joy()?.intensity ?? 0).toBeLessThan(0.5)
    AffectEngine.stimulate(state, { emotion: "awe", set: 0.6, strength: 0 }, clock.now)
    expect(AffectEngine.find(state, "awe")).toBeDefined()
    AffectEngine.stimulate(state, { emotion: "awe", set: 0, strength: 0 }, clock.now)
    expect(AffectEngine.find(state, "awe"), "dragged to 0 it stays, asleep").toBeDefined()
    expect(AffectEngine.felt(state).find((item) => item.emotion === "awe")!.intensity).toBe(0)
    AffectEngine.stimulate(state, { emotion: "awe", strength: 0, forget: true }, clock.now)
    expect(AffectEngine.find(state, "awe"), "only letting go removes it").toBeUndefined()
  })

  test("🔴 a handcrafted feeling that fades to nothing is never removed, and keeps its settings", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    const dynamics = {
      layers: [
        { weight: 0.75, halfLife: 60, clock: "tokens", phasic: true },
        { weight: 0.25, halfLife: 100, clock: "wall", phasic: false },
      ],
      threshold: 0.05,
      gamma: 1.5,
      minGap: 16,
    }
    const name = "affection-and-desire-to-dominate-keep-sa"
    AffectEngine.stimulate(state, { emotion: name, strength: 0.6, subject: "Nancy", dynamics, manual: true }, clock.now)
    AffectEngine.stimulate(state, { emotion: name, strength: 0, subject: "Nancy", set: 0, part: "sharp", manual: true }, clock.now)
    generate(state, 20_000, clock)
    AffectEngine.idle(state, clock.now + 30 * 24 * 3_600_000)
    const back = AffectEngine.restore(AffectEngine.serialize(state), clock.now + 30 * 24 * 3_600_000)
    const kept = AffectEngine.find(back, name, "Nancy")
    expect(kept).toBeDefined()
    expect(AffectEngine.felt(back).find((item) => item.emotion === name)!.intensity).toBeCloseTo(0, 3)
    expect(kept!.dynamics.threshold).toBe(0.05)
    expect(kept!.dynamics.gamma).toBe(1.5)
    expect(kept!.dynamics.minGap).toBe(16)
    AffectEngine.stimulate(back, { emotion: name, strength: 0.5, subject: "Nancy", manual: true }, clock.now + 30 * 24 * 3_600_000)
    expect(AffectEngine.felt(back).find((item) => item.emotion === name)!.intensity).toBeGreaterThan(0.05)
  })

  test("the owner's stir moves a locked feeling and it stays locked there; the colleague's own stir does not", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0, set: 0.2, lock: true, manual: true }, 0)
    const level = () => AffectEngine.felt(state).find((item) => item.emotion === "joy")!.intensity
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0.8 }, 0)
    expect(level()).toBeCloseTo(0.2, 5)
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0.8, manual: true }, 0)
    const raised = level()
    expect(raised).toBeGreaterThan(0.3)
    AffectEngine.idle(state, 3_600_000)
    expect(level()).toBeCloseTo(raised, 5)
    expect(AffectEngine.felt(state).find((item) => item.emotion === "joy")!.locked).toBe(true)
  })

  test("🔴 at strength E a feeling is felt every N/E tokens; at 0 never, and the interval says so", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    state.budget = { share: 1, window: 256 }
    AffectEngine.stimulate(state, { emotion: "awe", strength: 0, set: 0.5, part: "sharp", every: 10, lock: true, manual: true }, clock.now)
    const awe = () => AffectEngine.felt(state).find((item) => item.emotion === "awe")!
    expect(awe().every).toBe(10)
    expect(awe().interval).toBeCloseTo(20, 5)
    generate(state, 50, clock)
    const fired = generate(state, 2_000, clock).filter((item) => item.firing.emotion === "awe")
    expect(fired.length).toBeGreaterThanOrEqual(99)
    expect(fired.length).toBeLessThanOrEqual(101)
    const gaps = fired.slice(1).map((item, index) => item.at - fired[index]!.at)
    expect(Math.min(...gaps)).toBe(20)
    expect(Math.max(...gaps)).toBe(20)
    AffectEngine.stimulate(state, { emotion: "awe", strength: 0, set: 1, part: "sharp", every: 1, manual: true }, clock.now)
    expect(awe().interval!, "every 1 at full strength: as often as the lines themselves allow").toBeGreaterThanOrEqual(Math.max(1, awe().perTrigger * 0.5))
    expect(awe().interval!).toBeLessThan(awe().perTrigger * 2)
    AffectEngine.stimulate(state, { emotion: "awe", strength: 0, set: 0, part: "sharp", manual: true }, clock.now)
    expect(awe().interval, "infinite").toBeNull()
    expect(generate(state, 5_000, clock).filter((item) => item.firing.emotion === "awe")).toEqual([])
  })

  test("when the lines would take more than the injection budget allows, the interval shown is the one it really gets", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "awe", strength: 0, set: 0.5, part: "sharp", every: 10, lock: true, manual: true }, clock.now)
    const awe = () => AffectEngine.felt(state).find((item) => item.emotion === "awe")!
    const shown = awe().interval!
    expect(shown).toBeGreaterThan(20)
    generate(state, 300, clock)
    const fired = generate(state, 3_000, clock).filter((item) => item.firing.emotion === "awe")
    const average = (fired.at(-1)!.at - fired[0]!.at) / (fired.length - 1)
    expect(average).toBeGreaterThan(shown * 0.85)
    expect(average).toBeLessThan(shown * 1.25)
  })

  test("🔴 the lingering half-life reaches a hundred years and back to seconds, or never", () => {
    const year = 365.25 * 24 * 3_600
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "grief", strength: 1, subject: "Mira" }, 0)
    const grief = () => AffectEngine.felt(state).find((item) => item.emotion === "grief")!
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, halfLife: 50 * year, part: "lingering", set: 0.8, manual: true }, 0)
    expect(grief().halfLife).toBeCloseTo(50 * year, 0)
    AffectEngine.idle(state, 50 * year * 1_000)
    expect(grief().tonic, "half of it after fifty years").toBeCloseTo(0.4, 3)
    const back = AffectEngine.restore(AffectEngine.serialize(state), 50 * year * 1_000)
    expect(AffectEngine.felt(back)[0]!.halfLife).toBeCloseTo(50 * year, 0)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, halfLife: 1e12, manual: true }, 50 * year * 1_000)
    expect(grief().halfLife).toBeCloseTo(AffectEngine.MAX_HALF_LIFE_SECONDS, 0)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, halfLife: 0.01, manual: true }, 50 * year * 1_000)
    expect(grief().halfLife).toBe(AffectEngine.MIN_HALF_LIFE_SECONDS)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, halfLife: Number.POSITIVE_INFINITY, manual: true }, 50 * year * 1_000)
    expect(grief().halfLife, "never fades").toBeNull()
  })

  test("a full set of feelings refuses a new one instead of dropping one that is asleep", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    for (let index = 0; index < AffectEngine.MAX_INSTANCES; index++)
      AffectEngine.stimulate(state, { emotion: `feeling-${index}`, strength: 0, set: 0, lock: true, manual: true }, 0)
    expect(state.instances.length).toBe(AffectEngine.MAX_INSTANCES)
    expect(AffectEngine.stimulate(state, { emotion: "joy", strength: 1 }, 0)).toBeUndefined()
    expect(state.instances.length).toBe(AffectEngine.MAX_INSTANCES)
    expect(AffectEngine.find(state, "feeling-0")).toBeDefined()
  })

  test("a locked feeling holds its level through thinking, idling, stirring, soothing and firing, until unlocked", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    state.budget = { share: 1, window: 256 }
    AffectEngine.stimulate(state, { emotion: "pain", set: 0.6, lock: true, strength: 0 }, clock.now)
    const pain = () => AffectEngine.felt(state).find((item) => item.emotion === "pain")!
    expect(pain().locked).toBe(true)
    const fired = generate(state, 600, clock)
    expect(fired.length).toBeGreaterThan(2)
    expect(pain().intensity).toBeCloseTo(0.6, 5)
    AffectEngine.idle(state, clock.now + 3_600_000)
    expect(pain().intensity).toBeCloseTo(0.6, 5)
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1 }, clock.now + 3_600_000)
    AffectEngine.stimulate(state, { emotion: "pain", strength: -1 }, clock.now + 3_600_000)
    expect(AffectEngine.remind(state, "pain", clock.now + 3_600_000)).toBe(0)
    expect(pain().intensity).toBeCloseTo(0.6, 5)
    expect(AffectEngine.find(state, "relief")).toBeUndefined()
    AffectEngine.stimulate(state, { emotion: "pain", set: 0.3, strength: 0 }, clock.now + 3_600_000)
    expect(pain().intensity).toBeCloseTo(0.3, 5)
    expect(pain().locked).toBe(true)
    const back = AffectEngine.restore(AffectEngine.serialize(state), clock.now + 3_600_000)
    AffectEngine.idle(back, clock.now + 7_200_000)
    expect(AffectEngine.felt(back)[0]!.intensity).toBeCloseTo(0.3, 5)
    expect(AffectEngine.felt(back)[0]!.locked).toBe(true)
    AffectEngine.stimulate(back, { emotion: "pain", lock: false, realTime: true, strength: 0 }, clock.now + 7_200_000)
    expect(AffectEngine.felt(back)[0]!.locked).toBe(false)
    AffectEngine.idle(back, clock.now + 9_000_000)
    expect(AffectEngine.felt(back)[0]?.intensity ?? 0).toBeLessThan(0.05)
  })

  test("the sharp and the lingering part each drag and lock on their own", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0.5 }, clock.now)
    AffectEngine.stimulate(state, { emotion: "joy", set: 0.3, lock: true, part: "lingering", strength: 0 }, clock.now)
    const joy = () => AffectEngine.felt(state).find((item) => item.emotion === "joy")!
    expect(joy().tonic).toBeCloseTo(0.3, 5)
    expect(joy().lingeringLocked).toBe(true)
    expect(joy().sharpLocked).toBe(false)
    expect(joy().locked).toBe(false)
    expect(joy().stings && joy().lingers).toBe(true)
    AffectEngine.stimulate(state, { emotion: "joy", set: 0.6, part: "sharp", strength: 0 }, clock.now)
    expect(joy().phasic).toBeCloseTo(0.6, 5)
    generate(state, 500, clock)
    AffectEngine.idle(state, clock.now + 3_600_000)
    expect(joy().phasic).toBeLessThan(0.1)
    expect(joy().tonic).toBeCloseTo(0.3, 5)
    AffectEngine.stimulate(state, { emotion: "joy", strength: 1 }, clock.now + 3_600_000)
    expect(joy().phasic).toBeGreaterThan(0.3)
    expect(joy().tonic).toBeCloseTo(0.3, 5)
    AffectEngine.stimulate(state, { emotion: "joy", set: 0.6, lock: true, part: "sharp", strength: 0 }, clock.now + 3_600_000)
    expect(joy().locked).toBe(true)
    AffectEngine.stimulate(state, { emotion: "joy", lock: false, part: "lingering", strength: 0 }, clock.now + 3_600_000)
    expect(joy().lingeringLocked).toBe(false)
    expect(joy().sharpLocked).toBe(true)
    expect(joy().phasic).toBeCloseTo(0.6, 5)
  })

  test("each feeling counts the tokens it wrote into the thinking", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1 }, clock.now)
    const fired = generate(state, 400, clock)
    const written = fired
      .filter((item) => item.firing.emotion === "pain")
      .reduce((sum, item) => sum + AffectCodec.costOf(item.firing.text), 0)
    const pain = AffectEngine.felt(state).find((item) => item.emotion === "pain")!
    expect(written).toBeGreaterThan(0)
    expect(pain.tokens).toBe(Math.round(written))
    const back = AffectEngine.restore(AffectEngine.serialize(state), clock.now)
    expect(AffectEngine.felt(back).find((item) => item.emotion === "pain")!.tokens).toBe(pain.tokens)
  })

  test("a lock saved as a single level comes back as both parts locked", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "joy", set: 0.6, lock: true, strength: 0 }, 0)
    const old = JSON.parse(AffectEngine.serialize(state))
    old.instances[0].held = 0.6
    const back = AffectEngine.restore(JSON.stringify(old), 0)
    AffectEngine.idle(back, 3_600_000)
    expect(AffectEngine.felt(back)[0]!.locked).toBe(true)
    expect(AffectEngine.felt(back)[0]!.intensity).toBeCloseTo(0.6, 5)
  })

  test("🔴 Strength stays inside its segment: 0 to 0.20 by default, Lingering free", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now)
    AffectEngine.stimulate(state, { emotion: "grief", strength: 1, subject: "Mira" }, clock.now)
    const grief = () => AffectEngine.felt(state).find((item) => item.emotion === "grief")!
    expect(grief().cap).toBeCloseTo(AffectEngine.DEFAULT_CAP, 5)
    expect(grief().floor).toBe(0)
    expect(grief().phasic).toBeLessThanOrEqual(AffectEngine.DEFAULT_CAP + 1e-9)
    expect(grief().tonic, "lingering is never held down by the strength cap").toBeGreaterThan(AffectEngine.DEFAULT_CAP)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "lingering", set: 0.6 }, clock.now)
    expect(grief().tonic).toBeCloseTo(0.6, 5)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "sharp", set: 0.9 }, clock.now)
    expect(grief().phasic).toBeCloseTo(AffectEngine.DEFAULT_CAP, 5)
    expect(grief().tonic).toBeCloseTo(0.6, 2)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "cap", set: 1 }, clock.now)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "sharp", set: 0.35 }, clock.now)
    expect(grief().phasic, "with the cap at 1 strength goes anywhere").toBeCloseTo(0.35, 5)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "floor", set: 0.05 }, clock.now)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "sharp", set: 0 }, clock.now)
    expect(grief().phasic, "the floor holds strength up").toBeCloseTo(0.05, 5)
    generate(state, 3_000, clock)
    expect(grief().phasic, "and it does not fade below it").toBeCloseTo(0.05, 5)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "cap", set: 0.02 }, clock.now)
    expect(grief().cap).toBeCloseTo(0.02, 5)
    expect(grief().floor, "the knobs never cross: the floor comes down with the cap").toBeCloseTo(0.02, 5)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "floor", set: 0 }, clock.now)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 0, part: "cap", set: 0.1 }, clock.now)
    expect(grief().cap).toBeCloseTo(0.1, 5)
    expect(grief().phasic, "raising the cap does not raise strength").toBeCloseTo(0.02, 5)
    expect(grief().tonic).toBeCloseTo(0.6, 2)
    AffectEngine.stimulate(state, { emotion: "grief", subject: "Mira", strength: 1, dynamics: { ceiling: 1 } }, clock.now)
    expect(grief().phasic, "a stir cannot lift a locked cap").toBeLessThanOrEqual(0.1 + 1e-9)
  })

  test("🔴 strength fades a little every time the feeling is felt, by its own fade, unless it is locked", () => {
    const fadesBy = (fade: number | undefined, lock: boolean) => {
      const clock = { now: 0 }
      const state = AffectEngine.create(clock.now, { cap: 1 })
      state.budget = { share: 1, window: 256 }
      AffectEngine.stimulate(
        state,
        { emotion: "curious", strength: 1, dynamics: { layers: [{ weight: 1, halfLife: 1e9, clock: "tokens" }], minGap: 1 } },
        clock.now,
      )
      if (fade !== undefined) AffectEngine.stimulate(state, { emotion: "curious", strength: 0, fade }, clock.now)
      if (lock) AffectEngine.stimulate(state, { emotion: "curious", strength: 0, part: "sharp", lock: true }, clock.now)
      const before = AffectEngine.felt(state)[0]!.phasic
      const fired = generate(state, 40, clock)
      return { fired: fired.length, ratio: AffectEngine.felt(state)[0]!.phasic / before, fade: AffectEngine.felt(state)[0]!.fade }
    }
    const usual = fadesBy(undefined, false)
    expect(usual.fade).toBeCloseTo(0.15, 5)
    expect(usual.fired).toBeGreaterThan(1)
    expect(usual.ratio).toBeLessThan(0.9)
    const steep = fadesBy(0.5, false)
    expect(steep.fade).toBeCloseTo(0.5, 5)
    expect(steep.ratio).toBeLessThan(usual.ratio)
    const none = fadesBy(0, false)
    expect(none.ratio).toBeCloseTo(1, 5)
    const held = fadesBy(0.5, true)
    expect(held.fired).toBeGreaterThan(1)
    expect(held.ratio).toBeCloseTo(1, 5)
  })

  test("🔴 the header lock freezes a feeling as it is, without reshuffling its parts", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0.6 }, 0)
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0, part: "lingering", set: 0.05 }, 0)
    const before = AffectEngine.felt(state)[0]!
    AffectEngine.stimulate(state, { emotion: "joy", strength: 0, lock: true }, 0)
    const frozen = AffectEngine.felt(state)[0]!
    expect(frozen.locked).toBe(true)
    expect(frozen.phasic).toBeCloseTo(before.phasic, 9)
    expect(frozen.tonic).toBeCloseTo(before.tonic, 9)
    AffectEngine.stimulate(state, { emotion: "joy", strength: 1 }, 0)
    AffectEngine.idle(state, 3_600_000)
    expect(AffectEngine.felt(state)[0]!.phasic).toBeCloseTo(before.phasic, 9)
  })

  test("🔴 with feelings locked, nothing of the colleague's own starts a feeling, not even a rebound; the owner still can", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "pain", strength: 1 }, clock.now)
    AffectEngine.stimulate(state, { emotion: "", strength: 0, closed: true }, clock.now)
    expect(AffectEngine.stimulate(state, { emotion: "joy", strength: 1 }, clock.now)).toBeUndefined()
    expect(AffectEngine.stimulate(state, { emotion: "happy", strength: 0.6, manual: true }, clock.now), "Add a feeling works").toBeDefined()
    expect(AffectEngine.stimulate(state, { emotion: "awe", strength: 0, set: 0.5, lock: true }, clock.now), "so does a slider").toBeDefined()
    AffectEngine.stimulate(state, { emotion: "happy", strength: 0, forget: true }, clock.now)
    AffectEngine.stimulate(state, { emotion: "awe", strength: 0, forget: true }, clock.now)
    const before = AffectEngine.felt(state)[0]!.intensity
    AffectEngine.stimulate(state, { emotion: "pain", strength: -0.5 }, clock.now)
    expect(AffectEngine.felt(state)[0]!.intensity).toBeLessThan(before)
    generate(state, 1_500, clock)
    expect(AffectEngine.find(state, "relief")).toBeUndefined()
    expect(AffectEngine.find(state, "joy")).toBeUndefined()
    const back = AffectEngine.restore(AffectEngine.serialize(state), clock.now)
    expect(back.closed).toBe(true)
    AffectEngine.stimulate(back, { emotion: "", strength: 0, closed: false }, clock.now)
    expect(AffectEngine.stimulate(back, { emotion: "joy", strength: 1 }, clock.now)).toBeDefined()
  })

  test("the mood is still told under the default cap", () => {
    const state = AffectEngine.create(0)
    AffectEngine.stimulate(state, { emotion: "grief", strength: 1, subject: "Mira" }, 0)
    generate(state, 2_000, { now: 0 })
    AffectEngine.idle(state, 24 * 3_600_000)
    expect(AffectEngine.moodLine(state)).toContain("grief for Mira")
  })

  test("feelings saved earlier come back with a 0.20 Strength cap, or none when their cap was unlocked", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "joy", strength: 1 }, 0)
    const before = JSON.parse(AffectEngine.serialize(state))
    delete before.cap
    delete before.instances[0].cap
    delete before.instances[0].capLocked
    const old = AffectEngine.restore(JSON.stringify(before), 0)
    expect(AffectEngine.felt(old)[0]!.cap).toBeCloseTo(AffectEngine.DEFAULT_CAP, 5)
    expect(AffectEngine.felt(old)[0]!.floor).toBe(0)
    const unlocked = JSON.parse(AffectEngine.serialize(state))
    unlocked.instances[0].cap = 0.3
    unlocked.instances[0].capLocked = false
    expect(AffectEngine.felt(AffectEngine.restore(JSON.stringify(unlocked), 0))[0]!.cap).toBe(1)
    expect(old.cap).toBeCloseTo(AffectEngine.DEFAULT_CAP, 5)
    const lastRelease = JSON.parse(AffectEngine.serialize(state))
    delete lastRelease.instances[0].cap
    lastRelease.instances[0].capLocked = true
    lastRelease.instances[0].dynamics.ceiling = 0.2
    const back = AffectEngine.restore(JSON.stringify(lastRelease), 0)
    AffectEngine.stimulate(back, { emotion: "joy", strength: 0, part: "lingering", set: 0.5 }, 0)
    expect(AffectEngine.felt(back)[0]!.cap).toBeCloseTo(0.2, 5)
    expect(AffectEngine.felt(back)[0]!.tonic, "the whole-feeling ceiling the last release stored is undone").toBeCloseTo(0.5, 5)
  })

  test("🔴 each trigger writes about Strength x Scale tokens: the feeling always, then its urge and reflex, then more as room allows", () => {
    const pain = AffectCatalog.byId("pain")!
    const event = (budget: number | undefined) => ({
      emotion: pain,
      intensity: 0.8,
      subjects: ["the stove"],
      source: "",
      elapsedSeconds: 0,
      count: 1,
      first: true,
      reflex: pain.reflex!,
      ...(budget === undefined ? {} : { budget }),
    })
    const tiny = AffectCodec.text.encode(event(2))
    expect(tiny).toBe("I feel overwhelming pain from the stove... I")
    const full = AffectCodec.text.encode(event(undefined))
    expect(full).toContain("I flinch away")
    expect(AffectCodec.text.encode(event(AffectCodec.costOf(full)))).toBe(full)
    const roomy = AffectCodec.text.encode(event(80))
    expect(roomy.startsWith(full.slice(0, -2))).toBe(true)
    expect(AffectCodec.costOf(roomy)).toBeLessThanOrEqual(80)
    expect(AffectCodec.costOf(roomy)).toBeGreaterThan(AffectCodec.costOf(full))
    expect(roomy.endsWith(" I")).toBe(true)

    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    state.budget = { share: 1, window: 256 }
    AffectEngine.stimulate(state, { emotion: "pain", strength: 0, part: "sharp", set: 0.5, lock: true }, clock.now)
    const felt = () => AffectEngine.felt(state).find((item) => item.emotion === "pain")!
    expect(felt().scale).toBe(AffectEngine.DEFAULT_SCALE)
    const quiet = felt().perTrigger
    AffectEngine.stimulate(state, { emotion: "pain", strength: 0, scale: 120 }, clock.now)
    expect(felt().scale).toBe(120)
    expect(felt().perTrigger).toBeGreaterThan(quiet)
    const promised = felt().perTrigger
    const said = generate(state, 40, clock)[0]!.firing.text
    expect(AffectCodec.costOf(said), "the tokens shown per trigger are what the trigger writes").toBe(promised)
    expect(AffectCodec.costOf(said)).toBeLessThanOrEqual(60)
  })

  test("a feeling locked at nothing stays silenced: stirring it does not wake it", () => {
    const clock = { now: 0 }
    const state = AffectEngine.create(clock.now, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "fear", set: 0, lock: true, strength: 0 }, clock.now)
    AffectEngine.stimulate(state, { emotion: "fear", strength: 1 }, clock.now)
    expect(generate(state, 300, clock).length).toBe(0)
    expect(AffectEngine.felt(state)[0]!.locked).toBe(true)
    expect(AffectEngine.felt(state)[0]!.intensity).toBe(0)
  })

  test("the state survives a round trip, latched layers included", () => {
    const state = AffectEngine.create(0, { cap: 1 })
    AffectEngine.stimulate(state, { emotion: "tired", strength: 0.7 }, 0)
    const back = AffectEngine.restore(AffectEngine.serialize(state), 10)
    AffectEngine.idle(back, 365 * 24 * 3_600_000)
    expect(AffectEngine.felt(back)[0]!.latched).toBe(true)
    expect(AffectEngine.felt(back)[0]!.tonic).toBeGreaterThan(0.3)
    expect(AffectEngine.restore("not json", 0).instances).toEqual([])
  })

  test("templates take every documented variable and strip our own marks", () => {
    const text = AffectCodec.text.encode({
      emotion: AffectCatalog.resolve("love"),
      intensity: 0.42,
      subjects: ["Nancy"],
      source: "kiss_lips",
      elapsedSeconds: 7_200,
      count: 3,
      first: true,
      template: "*%E% %LEVEL% %EMOTION% %FEELING% %ABOUT% %SOURCE% %ELAPSED% %COUNT%* ~x~",
    })
    expect(text).toBe("0.42 strong Love love for Nancy kiss_lips 2 hours 3 x I")
    for (const name of AffectCodec.VARIABLES) expect(AffectCodec.render(name, { emotion: AffectCatalog.resolve("pain"), intensity: 0.5, subjects: [], source: "", elapsedSeconds: 0, count: 1, first: true })).not.toContain("%")
  })

  test("the opt-in caps voice shouts the same words", () => {
    const event = { emotion: AffectCatalog.resolve("pain"), intensity: 0.9, subjects: ["the stove"], source: "", elapsedSeconds: 0, count: 1, first: true }
    expect(AffectCodec.caps.encode(event)).toBe(AffectCodec.text.encode(event).toUpperCase())
    expect(AffectCodec.codecOf("caps")).toBe(AffectCodec.caps)
    expect(AffectCodec.codecOf("nonsense")).toBe(AffectCodec.text)
  })

  test("every default emotion has words to say and an urge", () => {
    expect(AffectCatalog.EMOTIONS.length).toBeGreaterThanOrEqual(20)
    for (const emotion of AffectCatalog.EMOTIONS) {
      expect(emotion.urge.length).toBeGreaterThan(5)
      expect(emotion.dynamics.layers.length).toBeGreaterThan(0)
    }
  })
})
