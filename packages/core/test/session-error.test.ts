import { describe, expect, test } from "bun:test"
import { SessionMessage } from "../src/session/message"
import {
  SESSION_ERROR_TEXT,
  endpointOf,
  faultEvidence,
  isMachineDetail,
  sessionErrorArms,
  sessionErrorEvidenceArms,
  sessionErrorDisplay,
  sessionErrorDiagnostic,
  sessionErrorEnglish,
  sessionErrorHeadline,
  sessionErrorLike,
  sessionErrorLines,
} from "../src/session/session-error"


const REAL_MESSAGES = [
  "HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8000",
  "RequestExecutor.execute: HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8000 (target http://192.168.178.40:8000/v1/chat/completions)",
  "HTTP transport failed: connect ECONNREFUSED (target http://127.0.0.1:1/v1/chat/completions)",
  "HTTP transport failed: getaddrinfo ENOTFOUND api.example.invalid (target https://api.example.invalid/v1/chat/completions)",
  "The operation timed out (target http://192.168.178.40:8000/v1/chat/completions)",
  "HTTP transport failed: RequestError",
  "fetch failed",
  "Error: socket hang up\n    at TLSSocket.onHangUp (node:_tls_wrap:1594:8)",
]

const OFFLINE_VERDICT =
  "Offline mode: request to host 'api.example.com' blocked (fail-closed). " +
  "Only loopback and the configured model-provider hosts are reachable (allowed: none). " +
  "To allow it: add the provider globally (Settings → Models), extend NOVACLAW_OFFLINE_ALLOW " +
  "(comma-separated hosts), or turn offline mode off."

describe("sessionErrorDisplay — the one formatter", () => {
  const FORBIDDEN = ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "cause:", "fetch failed", "\n    at ", "RequestError"]

  test("never leaks machine detail into anything a surface renders", () => {
    for (const message of REAL_MESSAGES)
      for (const error of [
        { type: "unknown", message },
        { type: "unknown", message, _tag: "Transport", retryable: true },
        { type: "unknown", message, _tag: "OfflineBlocked" },
        { type: "unknown", message, _tag: "SomeFutureArm" },
      ]) {
        const shown = sessionErrorDisplay(error)
        expect(shown.headline.length).toBeGreaterThan(0)
        for (const needle of FORBIDDEN) {
          expect(shown.headline).not.toContain(needle)
          expect(shown.detail ?? "").not.toContain(needle)
        }
        expect(isMachineDetail(shown.headline)).toBe(false)
        expect(isMachineDetail(shown.detail ?? "")).toBe(false)
      }
  })

  test("the powered-off model server reads as a sentence that still names the endpoint", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: "HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8000",
      _tag: "Transport",
      retryable: true,
    })
    expect(shown.headline).toContain("192.168.178.40:8000")
    expect(shown.headline).not.toContain("ECONNREFUSED")
    expect(shown.headline).not.toContain("cause:")
    expect(shown.params?.endpoint).toBe("192.168.178.40:8000")
    expect(shown.key).toBe("session.error.transportEndpoint")
    expect(shown.canRetry).toBe(true)
  })

  test("the endpoint is read from the executor's own (target …) suffix when present", () => {
    expect(
      endpointOf("HTTP transport failed: connect ECONNREFUSED (target http://127.0.0.1:1/v1/chat/completions)"),
    ).toBe("127.0.0.1:1")
    expect(endpointOf("getaddrinfo ENOTFOUND api.example.invalid (target https://api.example.invalid/v1/chat)")).toBe(
      "api.example.invalid",
    )
    expect(endpointOf("(target https://user:secret@host.example:8443/v1)")).toBe("host.example:8443")
  })

  test("a recognised class leads with a translatable sentence and keeps the provider's words", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: "Rate limit reached for this key: 40000 tokens per minute",
      _tag: "RateLimit",
      retryable: true,
    })
    expect(shown.key).toBe("session.error.rateLimit")
    expect(shown.headline).toBe("The model provider is rate-limiting this account — try again in a moment.")
    expect(shown.detail).toBe("Rate limit reached for this key: 40000 tokens per minute")
    expect(shown.retryable).toBe(true)
  })

  test("HTTP 524 explains the gateway timeout instead of claiming an internal error", () => {
    const error = {
      type: "unknown",
      message: "Provider request failed with HTTP 524: origin timed out",
      _tag: "ProviderInternal",
      status: 524,
      retryable: true,
    }
    const shown = sessionErrorDisplay(error)
    expect(shown.key).toBe("session.error.gatewayTimeout")
    expect(shown.headline).toBe(
      "The gateway reached the model server, but stopped waiting before it replied (HTTP 524).",
    )
    expect(shown.canRetry).toBe(true)
    expect(sessionErrorDiagnostic(error)).toContain("HTTP status: 524")
    expect(sessionErrorDiagnostic(error)).toContain("Details: Provider request failed with HTTP 524")
  })

  test("a stop is a stop, structurally — no phrase sniffing needed once the tag is there", () => {
    const tagged = sessionErrorDisplay({ type: "unknown", message: "Tool execution interrupted", _tag: "Interrupted" })
    expect(tagged.kind).toBe("interrupted")
    expect(tagged.canRetry).toBe(false)
    const notAStop = sessionErrorDisplay({
      type: "unknown",
      message: "The stream was interrupted by the upstream proxy",
      _tag: "ProviderInternal",
    })
    expect(notAStop.kind).toBe("fault")
  })

  test("OLD ROWS render as they always did — untagged prose is passed through verbatim", () => {
    expect(sessionErrorDisplay({ type: "unknown", message: "Provider did not return a tool result" }).headline).toBe(
      "Provider did not return a tool result",
    )
    expect(
      sessionErrorDisplay({ type: "unknown", message: "Provider did not return a tool result" }).key,
    ).toBeUndefined()
    expect(sessionErrorDisplay({ type: "unknown", message: "Provider turn interrupted" }).kind).toBe("interrupted")
    const old = sessionErrorDisplay({
      type: "unknown",
      message: "HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8000",
    })
    expect(old.headline).toBe(
      "Can't reach the model server at 192.168.178.40:8000. It may be turned off, still starting, or on another network.",
    )
  })

  test("retryable is reported verbatim; canRetry is the display default and never invents it", () => {
    expect(sessionErrorDisplay({ type: "unknown", message: "x", _tag: "Authentication" }).retryable).toBeUndefined()
    expect(sessionErrorDisplay({ type: "unknown", message: "x", _tag: "Authentication" }).canRetry).toBe(false)
    expect(sessionErrorDisplay({ type: "unknown", message: "x", _tag: "Transport", retryable: false }).canRetry).toBe(
      false,
    )
    expect(sessionErrorDisplay({ type: "unknown", message: "x", _tag: "ProviderInternal" }).canRetry).toBe(true)
  })

  test("degenerate inputs still produce something honest", () => {
    expect(sessionErrorDisplay(undefined).headline).toBe("The turn failed before it finished.")
    expect(sessionErrorDisplay({ type: "unknown", message: "" }).headline).toBe("The turn failed before it finished.")
    expect(sessionErrorDisplay({ type: "unknown", message: "   ", _tag: "NoRoute" }).headline).toBe(
      "No route is configured for this model.",
    )
  })

  test("the display covers the schema's tag vocabulary exactly", () => {
    expect([...sessionErrorArms].sort()).toEqual([...SessionMessage.ErrorTags].sort())
  })
})

describe("the offline/airgap block is its own verdict, not an outage", () => {
  const blocked = {
    type: "unknown",
    message: `Offline mode blocked this request. ${OFFLINE_VERDICT} (target https://api.example.com/v1/chat/completions)`,
    _tag: "OfflineBlocked",
    retryable: false,
  }

  test("it names the host it refused and says who refused it", () => {
    const shown = sessionErrorDisplay(blocked)
    expect(shown.key).toBe("session.error.offlineBlockedEndpoint")
    expect(shown.params?.endpoint).toBe("api.example.com")
    expect(shown.headline).toBe("Offline mode blocked this request to api.example.com, so it never left your computer.")
    expect(shown.detail).toContain("turn offline mode off")
    expect(shown.kind).toBe("fault")
  })

  test("it is never retryable, and never claims the server is unreachable", () => {
    const shown = sessionErrorDisplay(blocked)
    expect(shown.canRetry).toBe(false)
    expect(shown.headline).not.toContain("Can't reach")
    expect(sessionErrorDisplay({ ...blocked, retryable: undefined }).canRetry).toBe(false)
  })

  test("with no recoverable endpoint it still says what happened", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: "Offline mode blocked this request.",
      _tag: "OfflineBlocked",
    })
    expect(shown.key).toBe("session.error.offlineBlocked")
    expect(shown.headline).toBe("Offline mode blocked this request, so it never left your computer.")
    expect(shown.params).toBeUndefined()
    expect(shown.canRetry).toBe(false)
  })

  test("BACK-COMPAT: a row written before the tag existed keeps the verdict's own words", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message:
        "HTTP transport failed: InvalidUrlError — Offline mode blocked api.example.com. Allow it in Settings → Offline.",
      _tag: "Transport",
    })
    expect(shown.headline).toBe("Offline mode blocked api.example.com. Allow it in Settings → Offline.")
    expect(shown.canRetry).toBe(false)
    expect(shown.key).toBeUndefined()
  })
})

describe("the English text table is the module's own fallback", () => {
  test("every arm's key resolves to a non-empty sentence", () => {
    for (const [key, text] of Object.entries(SESSION_ERROR_TEXT)) {
      expect(text.length, key).toBeGreaterThan(0)
      expect(isMachineDetail(text), key).toBe(false)
    }
  })

  test("only endpoint and gateway arms interpolate their declared parameter", () => {
    const interpolating = Object.entries(SESSION_ERROR_TEXT)
      .filter(([, text]) => text.includes("{{"))
      .map(([key]) => key)
      .sort()
    expect(interpolating).toEqual([
      "session.error.gatewayTimeout",
      "session.error.offlineBlockedEndpoint",
      "session.error.transportEndpoint",
    ])
    expect(
      [...SESSION_ERROR_TEXT["session.error.gatewayTimeout"].matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map(
        (match) => match[1],
      ),
    ).toEqual(["status"])
    for (const key of ["session.error.offlineBlockedEndpoint", "session.error.transportEndpoint"] as const)
      expect([...SESSION_ERROR_TEXT[key].matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((match) => match[1])).toEqual([
        "endpoint",
      ])
  })

  test("rendering substitutes the endpoint and leaves nothing templated behind", () => {
    expect(sessionErrorEnglish("session.error.transportEndpoint", { endpoint: "1.2.3.4:8000" })).toBe(
      "Can't reach the model server at 1.2.3.4:8000. It may be turned off, still starting, or on another network.",
    )
    expect(sessionErrorEnglish("session.error.interrupted")).toBe("Interrupted")
    expect(sessionErrorEnglish("session.error.offlineBlockedEndpoint", {})).not.toContain("{{")
  })
})

describe("sessionErrorLines — the headless CLI's diagnostic rendering", () => {
  test("a dead endpoint reads as a sentence AND keeps the errno underneath", () => {
    const lines = sessionErrorLines({
      type: "unknown",
      message: "HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8000",
      _tag: "Transport",
    })
    expect(lines[0]).toBe(
      "Can't reach the model server at 192.168.178.40:8000. It may be turned off, still starting, or on another network.",
    )
    expect(lines.at(-1)).toContain("ECONNREFUSED")
    expect(lines[0]).toBe(
      sessionErrorDisplay({
        type: "unknown",
        message: "HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8000",
        _tag: "Transport",
      }).headline,
    )
  })

  test("the provider's own words come second when they add something", () => {
    const lines = sessionErrorLines({
      type: "unknown",
      message: "Rate limit reached for this key: 40000 tokens per minute",
      _tag: "RateLimit",
    })
    expect(lines).toEqual([
      "The model provider is rate-limiting this account — try again in a moment.",
      "Rate limit reached for this key: 40000 tokens per minute",
    ])
  })

  test("no machine detail, no extra line — an interruption stays one clean line", () => {
    expect(sessionErrorLines({ type: "unknown", message: "Provider turn interrupted", _tag: "Interrupted" })).toEqual([
      "Interrupted",
    ])
    expect(sessionErrorLines({ type: "unknown", message: "Provider did not return a tool result" })).toEqual([
      "Provider did not return a tool result",
    ])
  })

  test("an offline block shows the verdict and its remedy, with nothing raw to add", () => {
    const lines = sessionErrorLines({
      type: "unknown",
      message: `${OFFLINE_VERDICT} (target https://api.example.com/v1/chat/completions)`,
      _tag: "OfflineBlocked",
    })
    expect(lines[0]).toBe("Offline mode blocked this request to api.example.com, so it never left your computer.")
    expect(lines[1]).toContain("turn offline mode off")
    expect(lines.length).toBe(2)
  })

  test("a degenerate fault still produces exactly one honest line", () => {
    expect(sessionErrorLines(undefined)).toEqual(["The turn failed before it finished."])
    expect(sessionErrorLines({ type: "unknown", message: "" })).toEqual(["The turn failed before it finished."])
  })
})

describe("sessionErrorHeadline — the translated headline", () => {
  const dict: Record<string, string> = {
    "session.error.transportEndpoint": "MODELLSERVER {{endpoint}} NICHT ERREICHBAR",
    "session.error.rateLimit": "ZU VIELE ANFRAGEN",
  }
  const translate = (key: string, params: Record<string, string>) => {
    const value = dict[key]
    if (value === undefined) return undefined
    return Object.entries(params).reduce((text, [name, v]) => text.replaceAll(`{{${name}}}`, v), value)
  }

  test("the key is translated and the endpoint interpolated", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: "HTTP transport failed: connect ECONNREFUSED (target http://127.0.0.1:1/v1/chat)",
      _tag: "Transport",
    })
    expect(sessionErrorHeadline(shown, translate)).toBe("MODELLSERVER 127.0.0.1:1 NICHT ERREICHBAR")
    expect(
      sessionErrorHeadline(
        sessionErrorDisplay({ type: "unknown", message: "slow down", _tag: "RateLimit" }),
        translate,
      ),
    ).toBe("ZU VIELE ANFRAGEN")
  })

  test("a MISSING translation falls back to English rather than rendering empty", () => {
    const shown = sessionErrorDisplay({ type: "unknown", message: "x", _tag: "Authentication" })
    expect(sessionErrorHeadline(shown, translate)).toBe("The model provider rejected this model's credentials.")
    expect(sessionErrorHeadline(shown, () => undefined)).toBe(shown.headline)
  })

  test("provider prose is never handed to a translator", () => {
    let calls = 0
    const shown = sessionErrorDisplay({ type: "unknown", message: "Provider did not return a tool result" })
    expect(shown.key).toBeUndefined()
    expect(
      sessionErrorHeadline(shown, () => {
        calls += 1
        return "TRANSLATED"
      }),
    ).toBe("Provider did not return a tool result")
    expect(calls).toBe(0)
  })

  test("an interpolating key ALWAYS arrives with the param it interpolates", () => {
    const tags = [undefined, "Transport", "OfflineBlocked", "ProviderInternal", "ToolFailure", "SomeFutureArm"]
    for (const message of [...REAL_MESSAGES, OFFLINE_VERDICT, "", "   "])
      for (const _tag of tags) {
        const shown = sessionErrorDisplay({ type: "unknown", message, ...(_tag === undefined ? {} : { _tag }) })
        if (shown.key === undefined) continue
        if (!SESSION_ERROR_TEXT[shown.key].includes("{{")) continue
        expect(shown.params?.endpoint, `${shown.key} for ${JSON.stringify(message)} / ${_tag}`).toBeString()
        expect(sessionErrorHeadline(shown, translate)).not.toContain("{{")
        expect(shown.headline).not.toContain("{{")
      }
  })
})

describe("sessionErrorLike — the untyped record-level payload", () => {
  test("the ONE shape the record-level session.error producer actually sends is understood", () => {
    const like = sessionErrorLike({ name: "UnknownError", data: { message: "Failed to parse skill review.md" } })
    expect(like?.message).toBe("Failed to parse skill review.md")
    expect(like?._tag).toBeUndefined()
    expect(sessionErrorDisplay(like).headline).toBe("Failed to parse skill review.md")
  })

  test("a bare string and a plain {message} both work", () => {
    expect(sessionErrorLike("boom")?.message).toBe("boom")
    expect(sessionErrorLike({ message: "boom" })?.message).toBe("boom")
    const tagged = sessionErrorLike({ message: "x", _tag: "RateLimit", retryable: true })
    expect(tagged).toEqual({ message: "x", _tag: "RateLimit", retryable: true })
  })

  test("nothing readable returns undefined rather than a fabricated sentence", () => {
    for (const value of [undefined, null, "", "   ", 42, {}, { data: {} }, { message: 7 }, []])
      expect(sessionErrorLike(value), JSON.stringify(value) ?? "undefined").toBeUndefined()
  })
})


describe("faultEvidence — the one place that decides what a fault is evidence ABOUT", () => {
  const like = (tag: string, message = "boom") => ({ type: "unknown" as const, message, _tag: tag })

  test("⭐ every arm of the schema's vocabulary is classified — a new tag cannot ship unclassified", () => {
    expect(Object.keys(sessionErrorEvidenceArms).sort()).toEqual([...sessionErrorArms].sort())
  })

  test("every provider-side and network-side fault is about the INSTRUMENT", () => {
    for (const tag of [
      "Transport",
      "ProviderInternal",
      "RateLimit",
      "QuotaExceeded",
      "Authentication",
      "NoRoute",
      "UnknownProvider",
      "InvalidRequest",
      "InvalidProviderOutput",
      "ContentPolicy",
      "OfflineBlocked",
    ])
      expect({ tag, evidence: faultEvidence(like(tag)) }).toEqual({ tag, evidence: "instrument" })
  })

  test("a tool failure is the ONE arm on the subject's side, and it earns it", () => {
    expect(faultEvidence(like("ToolFailure", "gcc: command not found"))).toBe("subject")
  })

  test("a person pressing stop is neither — there is no fault to attribute", () => {
    expect(faultEvidence(like("Interrupted"))).toBe("stopped")
    expect(faultEvidence({ type: "unknown", message: "The turn was interrupted" })).toBe("stopped")
  })

  test("⭐ the DEFAULT is the safe answer: an unclassified fault never accuses the user", () => {
    for (const error of [
      undefined,
      null,
      { type: "unknown" as const, message: "boom" },
      like("SomeTagFromANewerInstance"),
      like("ToolFailureV2"),
      { type: "unknown" as const, message: "connect ECONNREFUSED 192.168.178.40:8010" },
    ])
      expect({ error, evidence: faultEvidence(error) }).toEqual({ error, evidence: "instrument" })
  })

  test("⭐ no transport-shaped fault anywhere in the corpus classifies as `subject`", () => {
    for (const message of [
      "HTTP transport failed: fetch failed | cause: connect ECONNREFUSED 192.168.178.40:8010",
      "HTTP transport failed (target http://192.168.178.40:8010/v1/chat/completions)",
      "getaddrinfo ENOTFOUND api.example.com",
      "socket hang up",
      "read ECONNRESET",
    ]) {
      expect({ message, evidence: faultEvidence({ type: "unknown", message, _tag: "Transport" }) }).toEqual({
        message,
        evidence: "instrument",
      })
      expect(faultEvidence({ type: "unknown", message })).not.toBe("subject")
    }
  })
})

describe("a model the provider no longer serves", () => {
  const missing = (message: string) =>
    sessionErrorDisplay({ type: "unknown", message, _tag: "InvalidRequest", retryable: false })

  test("🔴 is not described as a rejection, and names the move that fixes it", () => {
    const shown = missing(
      'Provider request failed with HTTP 404: {"error":{"message":"The model `holo3.1` does not exist.","code":404}}',
    )
    expect(shown.headline).not.toContain("rejected")
    expect(shown.headline).toContain("Pick another model")
    expect(shown.canRetry).toBe(false)
  })

  test("the provider's own words still ride along, so the user can see WHICH model", () => {
    const shown = missing('HTTP 404: {"message":"The model `holo3.1` does not exist."}')
    expect(shown.detail ?? "").toContain("holo3.1")
  })

  test("CONTROL — an ordinary invalid request keeps its own wording", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: "HTTP 400: temperature must be between 0 and 2",
      _tag: "InvalidRequest",
      retryable: false,
    })
    expect(shown.headline).toContain("rejected")
    expect(shown.headline).not.toContain("Pick another model")
  })

  test("CONTROL — a missing TOOL or file is not a missing model", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: "HTTP 404: requested file was not found",
      _tag: "InvalidRequest",
      retryable: false,
    })
    expect(shown.headline).not.toContain("Pick another model")
  })
})

describe("a relayed upstream failure", () => {
  const MEASURED =
    'Provider request failed with HTTP 500: {"error":{"type":"server_error","message":"Upstream request failed: Endpoint is unavailable."}}'
  const input = { type: "unknown", message: MEASURED, _tag: "ProviderInternal", status: 500, retryable: true }

  test("does not claim the model server hit an internal error", () => {
    const shown = sessionErrorDisplay(input as never)
    expect(shown.key).toBe("session.error.upstreamUnavailable")
    expect(shown.headline).toContain("could not reach the model")
    expect(shown.headline).not.toContain("internal error")
  })

  test("⚠️ a sentence change only: still retryable, and the raw body still in the details", () => {
    expect(sessionErrorDisplay(input as never).canRetry).toBe(true)
    const diagnostic = sessionErrorDiagnostic(input as never)
    expect(diagnostic).toContain("Upstream request failed")
    expect(diagnostic).toContain("HTTP status: 500")
  })

  test("⚠️ a provider's OWN 500 still reads as an internal error", () => {
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: "Provider request failed with HTTP 500: the model crashed",
      _tag: "ProviderInternal",
      status: 500,
      retryable: true,
    } as never)
    expect(shown.key).toBe("session.error.providerInternal")
  })

  test("🔴 a 429 that relays its own upstream's failure is NOT described as rate limiting", () => {
    const relayed = sessionErrorDisplay({
      type: "unknown",
      message:
        'Provider request failed with HTTP 429: {"error":{"type":"server_error","message":"Upstream request failed: Endpoint is unavailable."}}',
      _tag: "RateLimit",
      status: 429,
      retryable: true,
    } as never)
    expect(relayed.key).toBe("session.error.upstreamUnavailable")
    expect(relayed.headline).toContain("could not reach the model")
    expect(relayed.headline).not.toContain("rate-limiting")
  })

  test("a bare 429 with nothing relayed still reads as a rate limit", () => {
    const throttled = sessionErrorDisplay({
      type: "unknown",
      message: "Provider request failed with HTTP 429: slow down",
      _tag: "RateLimit",
      status: 429,
      retryable: true,
    } as never)
    expect(throttled.key).toBe("session.error.rateLimit")
  })
})

