import { describe, expect, test } from "bun:test"
import * as net from "node:net"
import { StartingResponder } from "@novaclaw/core/starting-responder"
import { StartupProgress } from "@novaclaw/core/startup-progress"

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const port = (probe.address() as net.AddressInfo).port
      probe.close(() => resolve(port))
    })
  })

describe("a starting server answers before it can serve", () => {
  test("health says starting, names the step, lets a browser read it, then hands the port over", async () => {
    const port = await freePort()
    const responder = await StartingResponder.start({ hostname: "127.0.0.1", port })
    StartupProgress.beat("giving agents nameless ids: event 40%")
    const health = await fetch(`http://127.0.0.1:${port}/global/health`, { headers: { origin: "nc://renderer" } })
    expect(health.status).toBe(503)
    expect(health.headers.get(StartupProgress.HEADER)).toBe("1")
    expect(health.headers.get("access-control-allow-origin")).toBe("nc://renderer")
    const body = (await health.json()) as { starting: boolean; step: string; lastProgressSecondsAgo: number }
    expect(body.starting).toBe(true)
    expect(body.step).toBe("giving agents nameless ids: event 40%")
    expect(body.lastProgressSecondsAgo).toBeLessThan(5)
    const preflight = await fetch(`http://127.0.0.1:${port}/global/health`, {
      method: "OPTIONS",
      headers: { origin: "nc://renderer" },
    })
    expect(preflight.status).toBe(204)

    await responder.release()
    await responder.release()
    const rebound = await new Promise<boolean>((resolve) => {
      const server = net.createServer()
      server.once("error", () => resolve(false))
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)))
    })
    expect(rebound).toBe(true)
  })

  test("without an explicit port, or with the port taken, it stands aside instead of failing the start", async () => {
    expect(await (await StartingResponder.start({ hostname: "127.0.0.1", port: 0 })).release()).toBeUndefined()
    const port = await freePort()
    const holder = net.createServer().listen(port, "127.0.0.1")
    await new Promise((resolve) => holder.once("listening", resolve))
    const notes: string[] = []
    const responder = await StartingResponder.start({ hostname: "127.0.0.1", port, onNote: (note) => notes.push(note) })
    await responder.release()
    expect(notes.join(" ")).toContain("cannot answer as starting")
    await new Promise((resolve) => holder.close(resolve))
  })
})
