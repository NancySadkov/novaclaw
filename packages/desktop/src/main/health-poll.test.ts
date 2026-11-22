import { describe, expect, test } from "bun:test"

import { pollUntilHealthy } from "./health-poll"


const tick = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

describe("pollUntilHealthy", () => {
  test("N subjects started and N stopped leave zero live polls", async () => {
    const SUBJECTS = 8
    const subjects = Array.from({ length: SUBJECTS }, () => ({ gone: false, probes: 0 }))

    const polls = subjects.map((subject) =>
      pollUntilHealthy({
        probe: async () => {
          subject.probes++
          return false
        },
        cancelled: () => subject.gone,
        intervalMs: 5,
        timeoutMs: 600_000,
      }),
    )

    await tick(60)
    const whileAlive = subjects.map((subject) => subject.probes)
    expect(whileAlive.every((count) => count > 0)).toBe(true)

    for (const subject of subjects) subject.gone = true
    expect(await Promise.all(polls)).toEqual(Array.from({ length: SUBJECTS }, () => "cancelled" as const))

    const atStop = subjects.map((subject) => subject.probes)
    await tick(120)
    expect(subjects.map((subject) => subject.probes)).toEqual(atStop)
  })

  test("a subject that stays alive and stays silent is bounded by the deadline", async () => {
    let probes = 0
    const clock = { at: 0 }

    await expect(
      pollUntilHealthy({
        probe: async () => {
          probes++
          clock.at += 100
          return false
        },
        cancelled: () => false,
        intervalMs: 100,
        timeoutMs: 1_000,
        now: () => clock.at,
        sleep: async () => {
          if (probes > 20) throw new Error(`the poll ran past its deadline: ${probes} probes`)
        },
      }),
    ).rejects.toThrow("did not pass within 1000ms")

    expect(probes).toBe(10)
  })

  test("the ordinary path still reaches healthy", async () => {
    let probes = 0
    const result = await pollUntilHealthy({
      probe: async () => ++probes >= 3,
      cancelled: () => false,
      intervalMs: 1,
      timeoutMs: 10_000,
    })

    expect(result).toBe("healthy")
    expect(probes).toBe(3)
  })

  test("a subject already gone is never probed at all", async () => {
    let probes = 0
    const result = await pollUntilHealthy({
      probe: async () => {
        probes++
        return true
      },
      cancelled: () => true,
      intervalMs: 1,
      timeoutMs: 10_000,
    })

    expect(result).toBe("cancelled")
    expect(probes).toBe(0)
  })

  test("a subject still reporting progress is given more time, up to the ceiling", async () => {
    const clock = { at: 0 }
    let progressedAt: number | undefined
    let probes = 0
    const outcome = pollUntilHealthy({
      probe: async () => {
        probes++
        clock.at += 1_000
        if (clock.at <= 150_000 && clock.at % 30_000 === 0) progressedAt = clock.at
        return clock.at >= 170_000
      },
      cancelled: () => false,
      intervalMs: 1_000,
      timeoutMs: 60_000,
      ceilingMs: 30 * 60_000,
      progressedAt: () => progressedAt,
      now: () => clock.at,
      sleep: async () => undefined,
    })
    expect(await outcome).toBe("healthy")
    expect(probes).toBe(170)
  })

  test("progress stops extending the wait once it goes quiet for the timeout", async () => {
    const clock = { at: 0 }
    await expect(
      pollUntilHealthy({
        probe: async () => {
          clock.at += 1_000
          return false
        },
        cancelled: () => false,
        intervalMs: 1_000,
        timeoutMs: 60_000,
        ceilingMs: 30 * 60_000,
        progressedAt: () => 50_000,
        now: () => clock.at,
        sleep: async () => undefined,
      }),
    ).rejects.toThrow("of the last sign of progress")
    expect(clock.at).toBe(110_000)
  })

  test("endless progress is still bounded by the ceiling", async () => {
    const clock = { at: 0 }
    await expect(
      pollUntilHealthy({
        probe: async () => {
          clock.at += 10_000
          return false
        },
        cancelled: () => false,
        intervalMs: 10_000,
        timeoutMs: 60_000,
        ceilingMs: 300_000,
        progressedAt: () => clock.at,
        now: () => clock.at,
        sleep: async () => undefined,
      }),
    ).rejects.toThrow("the most startup work may take")
    expect(clock.at).toBe(300_000)
  })
})
