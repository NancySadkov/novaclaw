import { describe, expect, test } from "bun:test"
import { StartupFault } from "@novaclaw/schema/startup-fault"
import { StartupFaultServer } from "@novaclaw/core/startup-fault-server"

const freePort = async (): Promise<number> => {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
  const port = Number(probe.port)
  probe.stop(true)
  return port
}

const FAULT = {
  message: "Configuration is invalid at sqlite-stores",
  detail: "Unrecognized key: disabled_providers",
}

describe("StartupFaultServer", () => {
  test("answers every path with the fault, its marker, and never a success status", async () => {
    const port = await freePort()
    const publication = await StartupFaultServer.publish({ hostname: "127.0.0.1", port, fault: FAULT })
    expect(publication).toBeDefined()
    try {
      for (const path of ["/global/health", "/config", "/"]) {
        const response = await fetch(`http://127.0.0.1:${port}${path}`)
        expect(response.status).toBe(StartupFault.STATUS)
        expect(response.headers.get(StartupFault.HEADER)).toBe("1")
        expect(StartupFault.read(await response.json())).toEqual(FAULT)
      }
    } finally {
      await publication?.stop()
    }
  })

  test("🔴 the desktop renderer can read it: the preflight passes and the marker is exposed", async () => {
    const port = await freePort()
    const publication = await StartupFaultServer.publish({ hostname: "127.0.0.1", port, fault: FAULT })
    try {
      const url = `http://127.0.0.1:${port}/global/health`
      const preflight = await fetch(url, {
        method: "OPTIONS",
        headers: { origin: "nc://renderer", "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
      })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get("access-control-allow-origin")).toBe("nc://renderer")
      expect(preflight.headers.get("access-control-allow-headers")).toBe("authorization")
      const answer = await fetch(url, { headers: { origin: "nc://renderer", authorization: "Basic eDp5" } })
      expect(answer.status).toBe(StartupFault.STATUS)
      expect(answer.headers.get("access-control-allow-origin")).toBe("nc://renderer")
      expect(answer.headers.get("access-control-expose-headers")).toBe(StartupFault.HEADER)
      expect(answer.headers.get(StartupFault.HEADER)).toBe("1")
    } finally {
      await publication?.stop()
    }
  })

  test("releases the port on stop, so the instance can serve again", async () => {
    const port = await freePort()
    const publication = await StartupFaultServer.publish({ hostname: "127.0.0.1", port, fault: FAULT })
    expect(publication).toBeDefined()
    await publication!.stop()

    const after = await StartupFaultServer.publish({ hostname: "127.0.0.1", port, fault: { message: "second" } })
    expect(after).toBeDefined()
    await after!.stop()
  })

  test("a port someone else holds is NOT an error — the answer is undefined and the caller notes it", async () => {
    const holder = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("mine") })
    const heldPort = Number(holder.port)
    const notes: string[] = []
    try {
      const publication = await StartupFaultServer.publish({
        hostname: "127.0.0.1",
        port: heldPort,
        fault: FAULT,
        onNote: (message) => notes.push(message),
      })
      expect(publication).toBeUndefined()
      expect(notes.length).toBe(1)
      expect(await (await fetch(`http://127.0.0.1:${holder.port}/`)).text()).toBe("mine")
    } finally {
      holder.stop(true)
    }
  })

  test("an aborted owner leaves nothing bound, even when its stop() is unreachable", async () => {
    const port = await freePort()
    const controller = new AbortController()
    const publication = await StartupFaultServer.publish({
      hostname: "127.0.0.1",
      port,
      fault: FAULT,
      signal: controller.signal,
    })
    expect(publication).toBeDefined()
    controller.abort()
    for (let i = 0; i < 40 && (await reachable(port)); i++) await new Promise((done) => setTimeout(done, 25))
    expect(await reachable(port)).toBe(false)
  })

  test("an already-aborted owner publishes nothing", async () => {
    const port = await freePort()
    const controller = new AbortController()
    controller.abort()
    expect(
      await StartupFaultServer.publish({ hostname: "127.0.0.1", port, fault: FAULT, signal: controller.signal }),
    ).toBeUndefined()
  })
})

async function reachable(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/global/health`)
    return true
  } catch {
    return false
  }
}

describe("StartupFaultServer.ownLines / faultFromLines", () => {
  const REAL = [
    "[supervise] server exited (code 1) - restarting in 1s",
    "\u001b[91m\u001b[1mError: \u001b[0mConfiguration is invalid at sqlite-stores",
    "? Unrecognized key: disabled_providers",
    "[lock] taking stmt=select 1 site=internal/effect.js:444",
    "[supervise] crash loop - supervision gave up",
  ].join("\n")

  test("keeps the child's own error and drops the supervisor's commentary about it", () => {
    expect(StartupFaultServer.ownLines(REAL)).toEqual([
      "Error: Configuration is invalid at sqlite-stores",
      "? Unrecognized key: disabled_providers",
    ])
  })

  test("strips colour, and an empty tail is an ABSENCE rather than an empty fault", () => {
    expect(StartupFaultServer.ownLines("\u001b[31mboom\u001b[0m")).toEqual(["boom"])
    expect(StartupFaultServer.ownLines("[supervise] only commentary")).toEqual([])
    expect(StartupFaultServer.faultFromLines([])).toBeUndefined()
    expect(StartupFaultServer.faultFromLines(["", "   "])).toBeUndefined()
  })

  test("the instance's OWN bracketed lines survive — only a supervisor's commentary is dropped", () => {
    expect(StartupFaultServer.ownLines("[novaclaw] The file is a database, but it is not NovaClaw's.")).toEqual([
      "[novaclaw] The file is a database, but it is not NovaClaw's.",
    ])
  })

  test("the first kept line is the message and the rest is the detail", () => {
    expect(StartupFaultServer.faultFromLines(["Error: one", "more", "more"])).toEqual({
      message: "Error: one",
      detail: "more\nmore",
    })
    expect(StartupFaultServer.faultFromLines(["Error: one"])).toEqual({ message: "Error: one" })
  })

  test("a long tail keeps the LAST lines when there is no structure to read", () => {
    const lines = Array.from({ length: StartupFaultServer.TAIL_LINES + 5 }, (_, index) => `line ${index}`)
    const fault = StartupFaultServer.faultFromLines(lines)
    expect(fault?.message).toBe("line 5")
    expect(fault?.detail?.split("\n")).toHaveLength(StartupFaultServer.TAIL_LINES - 1)
  })

  test("the NEWEST block wins, and its first line is the message", () => {
    const fault = StartupFaultServer.faultFromLines([
      "[novaclaw] an older diagnostic",
      "[novaclaw]   tables:   unrelated",
      "",
      "Error: Configuration is invalid at sqlite-stores",
      "? Unrecognized key: disabled_providers",
    ])
    expect(fault).toEqual({
      message: "Error: Configuration is invalid at sqlite-stores",
      detail: "? Unrecognized key: disabled_providers",
    })
  })

  test("the accumulator keeps only the tail across pushes, and reads the same fault", () => {
    const buffer = StartupFaultServer.tail()
    buffer.push("[supervise] starting\n")
    buffer.push("Error: first\n")
    for (let index = 0; index < StartupFaultServer.TAIL_LINES + 3; index++) buffer.push(`noise ${index}\n`)
    const fault = buffer.fault()
    expect(fault?.message).toBe("noise 3")
  })
})
