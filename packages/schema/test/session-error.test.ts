import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { SessionEvent } from "../src/session-event"
import { SessionMessage } from "../src/session-message"


const stepFailed = (error: unknown) => ({
  id: "evt_01",
  type: "session.next.step.failed",
  data: {
    timestamp: 1_700_000_000_000,
    sessionID: "ses_taxonomy",
    assistantMessageID: "msg_taxonomy",
    error,
  },
})

const toolFailed = (error: unknown) => ({
  id: "evt_02",
  type: "session.next.tool.failed",
  data: {
    timestamp: 1_700_000_000_000,
    sessionID: "ses_taxonomy",
    assistantMessageID: "msg_taxonomy",
    callID: "call_1",
    error,
    provider: { executed: false },
  },
})

describe("Session.Error.Unknown carries the taxonomy across the wire", () => {
  test("a tagged error survives decode with taxonomy, retry verdict and HTTP status intact", () => {
    const decoded = Schema.decodeUnknownSync(SessionEvent.Step.Failed)(
      stepFailed({
        type: "unknown",
        message: "HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8000",
        _tag: "Transport",
        retryable: true,
        status: 524,
      }),
    )
    expect(decoded.data.error._tag).toBe("Transport")
    expect(decoded.data.error.retryable).toBe(true)
    expect(decoded.data.error.status).toBe(524)
    expect(decoded.data.error.message).toContain("ECONNREFUSED")
  })

  test("the encode leg carries them too, so a replayed durable row is not lossy", () => {
    const decoded = Schema.decodeUnknownSync(SessionEvent.Step.Failed)(
      stepFailed({ type: "unknown", message: "boom", _tag: "RateLimit", retryable: true, status: 429 }),
    )
    const encoded = Schema.encodeUnknownSync(SessionEvent.Step.Failed)(decoded) as {
      data: { error: Record<string, unknown> }
    }
    expect(encoded.data.error).toEqual({
      type: "unknown",
      message: "boom",
      _tag: "RateLimit",
      retryable: true,
      status: 429,
    })
  })

  test("the same widening applies to a tool failure, which shares the shape", () => {
    const decoded = Schema.decodeUnknownSync(SessionEvent.Tool.Failed)(
      toolFailed({ type: "unknown", message: "Tool execution interrupted", _tag: "Interrupted" }),
    )
    expect(decoded.data.error._tag).toBe("Interrupted")
    expect(decoded.data.error.retryable).toBeUndefined()
    expect(decoded.data.error.status).toBeUndefined()
  })

  test("OLD ROWS: a pre-change error decodes unchanged, with the new fields simply absent", () => {
    const decoded = Schema.decodeUnknownSync(SessionEvent.Step.Failed)(
      stepFailed({ type: "unknown", message: "Provider turn interrupted" }),
    )
    expect(decoded.data.error.message).toBe("Provider turn interrupted")
    expect(decoded.data.error._tag).toBeUndefined()
    expect(decoded.data.error.retryable).toBeUndefined()
    const encoded = Schema.encodeUnknownSync(SessionEvent.Step.Failed)(decoded) as {
      data: { error: Record<string, unknown> }
    }
    expect(encoded.data.error).toEqual({ type: "unknown", message: "Provider turn interrupted" })
  })

  test("an UNRECOGNISED tag decodes rather than failing the whole event", () => {
    const decoded = Schema.decodeUnknownSync(SessionEvent.Step.Failed)(
      stepFailed({ type: "unknown", message: "something new", _tag: "SomeFutureArm", retryable: false }),
    )
    expect(decoded.data.error._tag).toBe("SomeFutureArm")
    expect(decoded.data.error.message).toBe("something new")
  })

  test("NEGATIVE CONTROL: a wrong-typed retryable still fails the decode", () => {
    expect(() =>
      Schema.decodeUnknownSync(SessionEvent.Step.Failed)(
        stepFailed({ type: "unknown", message: "boom", retryable: "yes" }),
      ),
    ).toThrow()
  })

  test("the tag vocabulary mirrors LLMErrorReason's arms plus the runner's own two", () => {
    expect([...SessionMessage.ErrorTags]).toEqual([
      "InvalidRequest",
      "NoRoute",
      "Authentication",
      "RateLimit",
      "QuotaExceeded",
      "ContentPolicy",
      "ProviderInternal",
      "Transport",
      "OfflineBlocked",
      "InvalidProviderOutput",
      "UnknownProvider",
      "Interrupted",
      "ToolFailure",
    ])
  })
})
