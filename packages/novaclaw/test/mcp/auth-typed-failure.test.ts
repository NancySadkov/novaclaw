import { describe, expect } from "bun:test"
import { Cause, Effect, Exit, Layer, Option } from "effect"
import { MCP } from "@/mcp"
import { EventV2Bridge } from "@/event-v2-bridge"
import { McpAuth } from "@/mcp/auth"
import { testEffect } from "../lib/effect"

const mcpTest = testEffect(Layer.mergeAll(MCP.defaultLayer, EventV2Bridge.defaultLayer, McpAuth.defaultLayer))

const localServer = {
  mcp: {
    servers: {
      "local-tool": {
        type: "local" as const,
        command: ["echo", "hello"],
      },
    },
  },
}

describe("MCP OAuth entry points", () => {
  mcpTest.instance(
    "starting auth for a server that is not remote FAILS typed, and does not die",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service
        const exit = yield* Effect.exit(mcp.startAuth("local-tool"))

        if (!Exit.isFailure(exit)) throw new Error("startAuth succeeded for a local server")
        expect(Cause.hasDies(exit.cause)).toBe(false)
        const found = Cause.findErrorOption(exit.cause)
        if (!Option.isSome(found)) throw new Error("the cause carried no typed error at all")
        const error = found.value
        if (!(error instanceof MCP.AuthUnavailableError))
          throw new Error(`expected a typed AuthUnavailableError, got ${String(error)}`)
        expect(error.name).toBe("local-tool")
        expect(error.reason).toContain("not a remote server")
      }),
    { config: localServer },
  )

  mcpTest.instance(
    "finishing auth with no flow in flight returns the failed STATUS the caller renders",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service
        const status = yield* mcp.finishAuth("local-tool", "some-authorization-code")

        expect(status.status).toBe("failed")
        if (status.status !== "failed") throw new Error("expected a failed status")
        expect(status.error).toContain("No pending OAuth flow")
      }),
    { config: localServer },
  )

  mcpTest.instance(
    "an unknown server still fails as NotFound, not as the new error (control)",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service
        const exit = yield* Effect.exit(mcp.finishAuth("no-such-server", "code"))

        if (!Exit.isFailure(exit)) throw new Error("finishAuth succeeded for an unknown server")
        expect(Cause.hasDies(exit.cause)).toBe(false)
        const found = Cause.findErrorOption(exit.cause)
        if (!Option.isSome(found)) throw new Error("the cause carried no typed error at all")
        const error = found.value
        if (!(error instanceof MCP.NotFoundError)) throw new Error(`expected NotFoundError, got ${String(error)}`)
        expect(error.name).toBe("no-such-server")
      }),
    { config: localServer },
  )
})
