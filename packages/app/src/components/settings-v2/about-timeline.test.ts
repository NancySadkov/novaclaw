import { describe, expect, test } from "bun:test"
import { BAR, CUES, FIRST_DOWNBEAT, TRACK_SECONDS, creditCue, frameAt } from "./about-timeline"

const onDownbeat = (time: number) => {
  const bars = (time - FIRST_DOWNBEAT) / BAR
  return Math.abs(bars - Math.round(bars)) < 1e-9
}

describe("the About roll is cut to the soundtrack's bars", () => {
  test("the drop the track was measured to hit at 30.05 s is a downbeat cue", () => {
    expect(CUES.drop).toBeCloseTo(30.05, 1)
    for (const [name, time] of Object.entries(CUES)) expect(onDownbeat(time), name).toBe(true)
  })

  test("every credit enters on a downbeat and all have floated away before the finale", () => {
    for (let index = 0; index < 17; index++) {
      const cue = creditCue(index)
      expect(onDownbeat(cue.start)).toBe(true)
      expect(cue.end).toBeLessThanOrEqual(CUES.finale)
    }
  })

  test("the acts hand over in order and the loop starts and ends dark", () => {
    expect(frameAt(0).fadeIn).toBe(0)
    expect(frameAt(TRACK_SECONDS - 0.2).fadeOut).toBeLessThan(0.05)
    expect(frameAt(CUES.risen).eyeRise).toBe(1)
    expect(frameAt(CUES.drop - 0.5).eyeOpen).toBeLessThan(0.5)
    expect(frameAt(CUES.drop + 2).eyeOpen).toBe(1)
    expect(frameAt(CUES.dive - 0.01).portal).toBeGreaterThan(0.99)
    expect(frameAt(CUES.dive + BAR * 2).tunnel).toBe(1)
    expect(frameAt(CUES.arrive + BAR).ascent).toBe(1)
    expect(frameAt(CUES.arrive + BAR).sea).toBe(0)
    expect(frameAt(TRACK_SECONDS + 1).time).toBeCloseTo(1, 6)
  })
})
