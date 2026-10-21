import { describe, expect, test } from "bun:test"
import type { ServerConnection } from "@/context/server"
import { dict as en } from "@/i18n/en"
import { checkServerHealth, connectionErrorCopy, serverReachability } from "./server-health"

const server: ServerConnection.HttpBase = { url: "http://localhost:4096" }

const answering = (status: number, body: unknown) =>
  (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof globalThis.fetch

const refusing = (async () => {
  throw new TypeError("fetch failed: ECONNREFUSED")
}) as unknown as typeof globalThis.fetch

const publishing = (fault: { message: string; detail?: string }) =>
  (async () =>
    new Response(JSON.stringify({ degraded: true, fault }), {
      status: 503,
      headers: { "content-type": "application/json", "x-novaclaw-fault": "1" },
    })) as unknown as typeof globalThis.fetch

const FAULT = {
  message: "Configuration is invalid at sqlite-stores",
  detail: "Unrecognized key: disabled_providers",
}

describe("server reachability", () => {
  test("a 401 from the wire is a REJECTION and a refusal is an OUTAGE", async () => {
    const rejected = await checkServerHealth(server, answering(401, { error: "unauthorized" }), { retryCount: 0 })
    const unreachable = await checkServerHealth(server, refusing, { retryCount: 0, retryDelayMs: 0 })

    expect(serverReachability(rejected)).toBe("rejected")
    expect(serverReachability(unreachable)).toBe("unreachable")
    expect(serverReachability(rejected)).not.toBe(serverReachability(unreachable))
  })

  test("403 rejects too, a healthy answer is ok, and a missing answer is an outage", async () => {
    const forbidden = await checkServerHealth(server, answering(403, { error: "forbidden" }), { retryCount: 0 })
    const healthy = await checkServerHealth(server, answering(200, { healthy: true, version: "1.2.3" }))

    expect(serverReachability(forbidden)).toBe("rejected")
    expect(serverReachability(healthy)).toBe("ok")
    expect(serverReachability(undefined)).toBe("unreachable")
    expect(serverReachability({ healthy: false })).toBe("unreachable")
  })

  test("the gate says CREDENTIALS for a rejection and OUTAGE for an unreachable instance", () => {
    const rejected = connectionErrorCopy({
      hasServer: true,
      reachability: "rejected",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })
    const unreachable = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })

    expect(rejected.headline).toBe("app.server.rejected")
    expect(rejected.detail).toBe("app.server.rejectedHint")
    expect(unreachable.headline).toBe("app.server.unreachable")
    expect(unreachable.detail).toBe("app.server.retrying")
    expect(rejected.headline).not.toBe(unreachable.headline)

    expect(en[rejected.headline]).toContain("{{server}}")
    expect(en[rejected.detail].toLowerCase()).toContain("password")
    expect(en[unreachable.detail].toLowerCase()).not.toContain("password")
  })

  test("a rejection does not promise a retry, and does not probe at the outage cadence", () => {
    const rejected = connectionErrorCopy({
      hasServer: true,
      reachability: "rejected",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })
    const unreachable = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })

    expect(rejected.probeEveryMs).toBeGreaterThan(unreachable.probeEveryMs)
    expect(rejected.probeEveryMs).toBeGreaterThan(0)
    expect(Number.isFinite(rejected.probeEveryMs)).toBe(true)
  })

  test("the no-instance and supervisor-stopped screens are unchanged", () => {
    const none = connectionErrorCopy({
      hasServer: false,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })
    const stopped = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: true,
      supervisorStarting: false,
    })

    expect(none).toEqual({ headline: "app.server.none", detail: "app.server.noneHint", probeEveryMs: 1_000 })
    expect(stopped.headline).toBe("app.server.unreachable")
    expect(stopped.detail).toBe("app.connection.stopped.description")
    expect(stopped.probeEveryMs).toBe(1_000)
    expect(
      connectionErrorCopy({
        hasServer: true,
        reachability: "rejected",
        supervisorGaveUp: true,
        supervisorStarting: false,
      }).headline,
    ).toBe("app.server.rejected")
  })

  test("an instance that is STARTING is never reported as an outage", () => {
    const starting = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: true,
    })
    const outage = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })

    expect(starting.headline).not.toBe(outage.headline)
    expect(starting.headline).toBe("app.server.starting")
    expect(en[starting.headline].toLowerCase()).not.toContain("could not reach")
    expect(en[starting.detail].toLowerCase()).not.toContain("retrying automatically")
  })

  test("a start is probed faster than an outage, because it is a countdown and not a fault", () => {
    const starting = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: true,
    })
    const outage = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })

    expect(starting.probeEveryMs).toBeLessThan(outage.probeEveryMs)
    expect(starting.probeEveryMs).toBeGreaterThan(0)
  })

  test("a start that turns into a refusal reports the REFUSAL, not the start", () => {
    const rejected = connectionErrorCopy({
      hasServer: true,
      reachability: "rejected",
      supervisorGaveUp: false,
      supervisorStarting: true,
    })

    expect(rejected.headline).toBe("app.server.rejected")
    expect(rejected.detail).toBe("app.server.rejectedHint")
  })

  test("a give-up outranks a start: the ladder stopped, so nothing is coming", () => {
    const gaveUpWhileStarting = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: true,
      supervisorStarting: true,
    })

    expect(gaveUpWhileStarting.headline).toBe("app.server.unreachable")
    expect(gaveUpWhileStarting.detail).toBe("app.connection.stopped.description")
  })

  test("a 503 that PUBLISHED a fault carries the instance's own reason; a bare 503 stays an outage", async () => {
    const published = await checkServerHealth(server, publishing(FAULT), { retryCount: 0 })
    expect(published.healthy).toBe(false)
    expect(published.fault).toEqual(FAULT)
    expect(serverReachability(published)).toBe("faulted")

    const bare = await checkServerHealth(server, answering(503, { error: "gateway" }), { retryCount: 0 })
    expect(bare.fault).toBeUndefined()
    expect(serverReachability(bare)).toBe("unreachable")
  })

  test("the fault screen says the instance reported a reason, and never that a retry is coming", () => {
    const faulted = connectionErrorCopy({
      hasServer: true,
      reachability: "faulted",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })
    const outage = connectionErrorCopy({
      hasServer: true,
      reachability: "unreachable",
      supervisorGaveUp: false,
      supervisorStarting: false,
    })

    expect(faulted.headline).toBe("app.server.faulted")
    expect(faulted.detail).toBe("app.server.faultedHint")
    expect(faulted.headline).not.toBe(outage.headline)
    expect(en[faulted.headline]).toContain("{{server}}")
    expect(en[faulted.detail].toLowerCase()).not.toContain("retrying")
    expect(en[faulted.detail].toLowerCase()).toContain("reason")
    expect(faulted.probeEveryMs).toBeGreaterThan(outage.probeEveryMs)
  })

  test("a fault outranks the supervisor's own account of the outage", () => {
    for (const phase of [
      { supervisorGaveUp: true, supervisorStarting: false },
      { supervisorGaveUp: false, supervisorStarting: true },
    ])
      expect(connectionErrorCopy({ hasServer: true, reachability: "faulted", ...phase }).headline).toBe(
        "app.server.faulted",
      )
  })
})
