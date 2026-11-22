import { describe, expect, test } from "bun:test"
import { BrowserCdp } from "./client"

type Handler = (socket: Bun.ServerWebSocket<unknown>, message: any) => void

const serve = (handler: Handler) =>
  Bun.serve({
    port: 0,
    fetch(request, server) {
      if (server.upgrade(request)) return undefined
      return new Response("not a websocket")
    },
    websocket: {
      message(socket, raw) {
        handler(socket as unknown as Bun.ServerWebSocket<unknown>, JSON.parse(String(raw)))
      },
    },
  })

const socketFor = (server: { port?: number }) => `ws://127.0.0.1:${server.port}/devtools/page/t`

describe("the CDP client", () => {
  test("matches a response to its request", async () => {
    const server = serve((socket, message) => {
      socket.send(JSON.stringify({ id: message.id, result: { value: message.method } }))
    })
    try {
      const cdp = await BrowserCdp.connect(socketFor(server), 2000)
      const response = await cdp.send<{ value: string }>("Runtime.evaluate", { expression: "1" })
      expect(response).toEqual({ value: "Runtime.evaluate" })
      cdp.close()
    } finally {
      server.stop(true)
    }
  })

  test("delivers an event to a listener attached before the request", async () => {
    const server = serve((socket, message) => {
      socket.send(JSON.stringify({ method: "Page.loadEventFired", params: { timestamp: 7 } }))
      socket.send(JSON.stringify({ id: message.id, result: {} }))
    })
    try {
      const cdp = await BrowserCdp.connect(socketFor(server), 2000)
      const seen: unknown[] = []
      cdp.on("Page.loadEventFired", (params) => seen.push(params))
      await cdp.send("Page.enable")
      expect(seen).toEqual([{ timestamp: 7 }])
      cdp.close()
    } finally {
      server.stop(true)
    }
  })

  test("a protocol error carries the browser's own message", async () => {
    const server = serve((socket, message) => {
      socket.send(JSON.stringify({ id: message.id, error: { code: -32601, message: "Nope.method is not a method" } }))
    })
    try {
      const cdp = await BrowserCdp.connect(socketFor(server), 2000)
      let caught: Error | undefined
      try {
        await cdp.send("Nope.method")
      } catch (error) {
        caught = error as Error
      }
      expect(caught?.message ?? "nothing was raised").toContain("Nope.method is not a method")
      cdp.close()
    } finally {
      server.stop(true)
    }
  })

  test("an unanswered request times out instead of hanging", async () => {
    const server = serve(() => {})
    try {
      const cdp = await BrowserCdp.connect(socketFor(server), 300)
      let caught: Error | undefined
      try {
        await cdp.send("Silent.method")
      } catch (error) {
        caught = error as Error
      }
      expect(caught?.message ?? "nothing was raised").toContain("did not answer")
      cdp.close()
    } finally {
      server.stop(true)
    }
  })

  test("closing fails a request that was still waiting", async () => {
    const server = serve(() => {})
    try {
      const cdp = await BrowserCdp.connect(socketFor(server), 5000)
      const waiting = cdp.send("Silent.method")
      cdp.close()
      let caught: Error | undefined
      try {
        await waiting
      } catch (error) {
        caught = error as Error
      }
      expect(caught?.message ?? "nothing was raised").toContain("closed")
    } finally {
      server.stop(true)
    }
  })

  test("a closed client refuses new work", async () => {
    const server = serve(() => {})
    try {
      const cdp = await BrowserCdp.connect(socketFor(server), 2000)
      cdp.close()
      let caught: Error | undefined
      try {
        await cdp.send("Page.enable")
      } catch (error) {
        caught = error as Error
      }
      expect(caught?.message ?? "nothing was raised").toContain("closed")
    } finally {
      server.stop(true)
    }
  })
})
