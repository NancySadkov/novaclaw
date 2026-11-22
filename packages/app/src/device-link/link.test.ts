import { describe, expect, test } from "bun:test"
import * as Link from "./link"

const identity: Link.Identity = { key: "desktop:abc12345", label: "Ada's laptop", platform: "desktop", capabilities: ["shell", "files"] }

const rig = (execute: Link.Executor = async () => ({ ok: true, output: "done" })) => {
  const sent: Record<string, unknown>[] = []
  const states: Link.State[] = []
  const sockets: { url: string; socket: any }[] = []
  const requests: { url: string; init?: RequestInit }[] = []
  const link = Link.start({
    server: { url: "http://far.example:4096", username: "novaclaw", password: "secret" },
    identity,
    execute,
    onState: (state) => states.push(state),
    retryMs: () => 5,
    fetch: (async (url: URL, init?: RequestInit) => {
      requests.push({ url: String(url), init })
      return new Response(JSON.stringify({ ticket: `t${requests.length}`, expires_in: 60 }), { status: 200 })
    }) as unknown as typeof fetch,
    openSocket: (url) => {
      const socket: any = {
        send: (data: string) => sent.push(JSON.parse(data)),
        close: () => socket.onclose?.({}),
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      }
      sockets.push({ url, socket })
      queueMicrotask(() => socket.onopen?.({}))
      return socket
    },
  })
  const server = (frame: Record<string, unknown>) => sockets.at(-1)!.socket.onmessage({ data: JSON.stringify(frame) })
  return { link, sent, states, sockets, requests, server }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe("device link client", () => {
  test("🔴 it fetches a ticket with the server's password, opens the socket with it, and says hello", async () => {
    const { sockets, sent, requests, link } = rig()
    await settle()
    expect(requests[0]!.url).toBe("http://far.example:4096/api/device/connect-token")
    expect((requests[0]!.init!.headers as Record<string, string>).authorization).toBe("Basic " + btoa("novaclaw:secret"))
    expect(sockets[0]!.url).toBe("ws://far.example:4096/api/device/connect?ticket=t1")
    expect(sent[0]).toEqual({ type: "hello", ...identity })
    link.stop()
  })

  test("🔴 a call is executed and answered, and shows as activity", async () => {
    const { server, sent, link } = rig(async (call) => ({ ok: true, output: `ran ${call.args.command}`, exitCode: 0 }))
    await settle()
    server({ type: "welcome", deviceID: "dev_1", enabled: ["shell", "files"], disclose: true })
    expect(link.state()).toMatchObject({ status: "connected", deviceID: "dev_1", disclose: true })
    server({ type: "call", id: "c1", capability: "shell", action: "run", args: { command: "uptime" }, timeoutMs: 1000, agent: "Nova" })
    await settle()
    expect(sent.at(-1)).toEqual({ type: "result", id: "c1", ok: true, output: "ran uptime", exitCode: 0 })
    expect(link.state().activity[0]).toMatchObject({ agent: "Nova", action: "run", what: "uptime", ok: true })
    link.stop()
  })

  test("🔴 the client refuses a capability the owner switched off, even if the server asks", async () => {
    let ran = false
    const { server, sent, link } = rig(async () => {
      ran = true
      return { ok: true }
    })
    await settle()
    server({ type: "welcome", deviceID: "dev_1", enabled: ["files"], disclose: false })
    server({ type: "call", id: "c2", capability: "shell", action: "run", args: { command: "rm -rf ~" }, timeoutMs: 1000, agent: "Nova" })
    await settle()
    expect(ran).toBe(false)
    expect(sent.at(-1)).toMatchObject({ type: "result", id: "c2", ok: false })
    expect(link.state().activity[0]).toMatchObject({ ok: false, what: "rm -rf ~" })
    link.stop()
  })

  test("a cancel aborts the running call and no late answer is sent", async () => {
    let aborted = false
    const { server, sent, link } = rig(
      (_call, signal) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () => {
            aborted = true
            resolve({ ok: false, error: "stopped" })
          }),
        ),
    )
    await settle()
    server({ type: "welcome", deviceID: "dev_1", enabled: ["shell"], disclose: false })
    server({ type: "call", id: "c3", capability: "shell", action: "run", args: { command: "sleep 99" }, timeoutMs: 99_000, agent: "Nova" })
    server({ type: "cancel", id: "c3" })
    await settle()
    expect(aborted).toBe(true)
    expect(sent.some((frame) => frame.type === "result" && frame.id === "c3")).toBe(false)
    link.stop()
  })

  test("🔴 a dropped socket reconnects with a fresh ticket, and stop ends it for good", async () => {
    const { sockets, requests, link, server } = rig()
    await settle()
    server({ type: "ping" })
    sockets[0]!.socket.onclose({})
    await settle()
    expect(sockets.length).toBe(2)
    expect(sockets[1]!.url).toContain("ticket=t2")
    link.stop()
    await settle()
    expect(link.state().status).toBe("off")
    expect(requests.length).toBe(2)
  })
})
