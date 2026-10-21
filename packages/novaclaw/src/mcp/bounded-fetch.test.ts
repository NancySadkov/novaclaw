import { describe, expect, test } from "bun:test"

import { boundedMcpFetch, McpResponseTooLarge } from "./bounded-fetch"

const body = (bytes: number, type = "application/json") =>
  new Response(new Uint8Array(bytes).fill(65), { headers: { "content-type": type } })

describe("the MCP bounded fetch", () => {
  test("🔴 refuses an oversized JSON body instead of truncating it", async () => {
    const fetchBounded = boundedMcpFetch(100, async () => body(500))
    expect(fetchBounded("https://mcp.example/rpc")).rejects.toBeInstanceOf(McpResponseTooLarge)
  })

  test("🔴 an SSE stream is NEVER bounded — it is long-lived by design", async () => {
    const fetchBounded = boundedMcpFetch(100, async () => body(500, "text/event-stream"))
    const response = await fetchBounded("https://mcp.example/sse")
    expect(response.status).toBe(200)
  })

  test("a body under the cap passes through with its status and headers", async () => {
    const fetchBounded = boundedMcpFetch(1_000, async () => body(50))
    const response = await fetchBounded("https://mcp.example/rpc")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("application/json")
    expect((await response.arrayBuffer()).byteLength).toBe(50)
  })

  test("a bodyless response is not a failure", async () => {
    const fetchBounded = boundedMcpFetch(10, async () => new Response(null, { status: 204 }))
    expect((await fetchBounded("https://mcp.example/rpc")).status).toBe(204)
  })
})
