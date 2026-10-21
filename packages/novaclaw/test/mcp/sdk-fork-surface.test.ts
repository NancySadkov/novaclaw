import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"


const sdkFile = (specifier: string): string => {
  const resolved = Bun.resolveSync(specifier, import.meta.dir)
  return readFileSync(resolved, "utf8")
}

describe("the MCP SDK fork's surface survives the install", () => {
  test("session recovery is present in the installed client", () => {
    const streamableHttp = sdkFile("@modelcontextprotocol/sdk/client/streamableHttp.js")
    const client = sdkFile("@modelcontextprotocol/sdk/client/index.js")

    expect(streamableHttp, "the transport lost `_recoverSession` — the fork did not apply").toContain(
      "_recoverSession",
    )
    expect(streamableHttp, "the transport lost `onsessionexpired` — the fork did not apply").toContain(
      "onsessionexpired",
    )
    expect(client, "the client lost `onsessionexpired` — the fork did not apply").toContain("onsessionexpired")
  })

  test("the scan is reading a real module, not an empty string", () => {
    const streamableHttp = sdkFile("@modelcontextprotocol/sdk/client/streamableHttp.js")
    expect(streamableHttp.length).toBeGreaterThan(1_000)
    expect(streamableHttp).toContain("StreamableHTTPClientTransport")
  })
})
