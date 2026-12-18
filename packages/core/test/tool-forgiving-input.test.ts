import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { readdirSync, readFileSync } from "fs"
import path from "path"
import { WebAddress } from "@novaclaw/core/web/address"
import { FailureCause } from "@novaclaw/core/tool/failure-cause"
import { AdvertisedInput } from "@novaclaw/core/util/advertised-input"
import { WebSearchTool } from "@novaclaw/core/tool/websearch"
import { WebFetchTool } from "@novaclaw/core/tool/webfetch"

const toolDirectory = path.join(import.meta.dir, "..", "src", "tool")
const toolSources = readdirSync(toolDirectory)
  .filter((file) => file.endsWith(".ts"))
  .map((file) => ({ file, source: readFileSync(path.join(toolDirectory, file), "utf8") }))

const callbackBodies = (source: string, opener: string): string[] => {
  const bodies: string[] = []
  let from = 0
  for (;;) {
    const start = source.indexOf(opener, from)
    if (start === -1) return bodies
    let depth = 0
    let index = start + opener.length - 1
    for (; index < source.length; index++) {
      if (source[index] === "(") depth++
      if (source[index] === ")" && --depth === 0) break
    }
    bodies.push(source.slice(start, index + 1))
    from = index
  }
}

describe("a web address without its scheme is completed, not refused", () => {
  test.each([
    ["en.wikipedia.org/wiki/Reddit", "https://en.wikipedia.org/wiki/Reddit"],
    ["wikipedia.org/wiki/Reddit", "https://wikipedia.org/wiki/Reddit"],
    ["m.wikipedia.org/wiki/Reddit", "https://m.wikipedia.org/wiki/Reddit"],
    ["  <https://example.com/a>  ", "https://example.com/a"],
    ["`example.com`", "https://example.com/"],
    ["//cdn.example.com/x.js", "https://cdn.example.com/x.js"],
    ["https:example.com", "https://example.com/"],
    ["HTTP://Example.com/A", "http://example.com/A"],
    ["localhost:3000/health", "http://localhost:3000/health"],
    ["192.168.1.105:8010/v1/models", "http://192.168.1.105:8010/v1/models"],
    ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
  ])("%s", (raw, expected) => {
    expect(WebAddress.parse(raw)).toMatchObject({ ok: true, href: expected })
  })

  test("what cannot be a web page is refused with the reason", () => {
    expect(WebAddress.parse("file:///etc/passwd")).toEqual({
      ok: false,
      reason: "file addresses are not web pages; only http and https can be fetched",
    })
    expect(WebAddress.parse("   ")).toEqual({ ok: false, reason: "no web address was given" })
    expect(WebAddress.parse("mailto:someone@example.com")).toMatchObject({ ok: false, reason: "mailto addresses are not web pages; only http and https can be fetched" })
    expect(WebAddress.parse("javascript:alert(1)")).toMatchObject({ ok: false })
  })
})

describe("a failure names its cause", () => {
  test("an HTTP status is spelled out with what to do about it", () => {
    const refused = { _tag: "HttpClientError", reason: { _tag: "StatusCodeError", response: { status: 403 } } }
    expect(FailureCause.sentence("Unable to fetch https://x.org/", refused)).toBe(
      "Unable to fetch https://x.org/: the site answered HTTP 403: it refuses this reader. Record it as inaccessible; retrying will not help.",
    )
    const transport = {
      _tag: "HttpClientError",
      reason: { _tag: "TransportError", description: "getaddrinfo ENOTFOUND nowhere.invalid" },
    }
    expect(FailureCause.of(transport)).toBe("could not reach the site (getaddrinfo ENOTFOUND nowhere.invalid)")
  })

  test("an error's message, reason and inner cause are kept; an opaque value still says something", () => {
    expect(FailureCause.of(new Error("outer", { cause: new Error("inner") }))).toBe("outer: inner")
    expect(FailureCause.of({ _tag: "WebBudgetError", message: "en.wikipedia.org was asked 40 times today." })).toBe(
      "en.wikipedia.org was asked 40 times today",
    )
    expect(FailureCause.of({})).toBe("an unexplained internal error")
    expect(FailureCause.of({ _tag: "FileMutation.TargetExistsError" })).toBe("target exists")
  })
})

describe("input a model plausibly sends is accepted", () => {
  const decode = <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S, value: unknown) =>
    Effect.runSync(Effect.result(AdvertisedInput.decode(schema)(value)))

  test("numbers and booleans written as text are read as what they say", () => {
    const Shape = Schema.Struct({ count: Schema.optional(Schema.Number), on: Schema.optional(Schema.Boolean) })
    expect(decode(Shape, { count: "10", on: "true" })).toMatchObject({ _tag: "Success", success: { count: 10, on: true } })
  })

  test("a string field keeps its text even when it looks like a number", () => {
    const Shape = Schema.Struct({ name: Schema.String })
    expect(decode(Shape, { name: "10" })).toMatchObject({ _tag: "Success", success: { name: "10" } })
  })

  test("out-of-range counts and timeouts are clamped, not refused", () => {
    expect(WebSearchTool.resultCount(500)).toBe(WebSearchTool.MAX_NUM_RESULTS)
    expect(WebSearchTool.resultCount(0)).toBe(1)
    expect(WebSearchTool.resultCount(2.6)).toBe(3)
    expect(WebFetchTool.timeoutSeconds(10_000)).toBe(WebFetchTool.MAX_TIMEOUT_SECONDS)
    expect(WebFetchTool.timeoutSeconds(-1)).toBe(WebFetchTool.DEFAULT_TIMEOUT_SECONDS)
  })
})

describe("ratchets", () => {
  test("every tool error handler that builds a failure carries the cause into it", () => {
    const silent = toolSources.flatMap(({ file, source }) =>
      callbackBodies(source, "Effect.mapError(")
        .filter((body) => /ToolFailure|failure\(|fail\(/.test(body))
        .filter((body) => !/FailureCause|\.message|\.reason|readFailureMessage|fail\([^)]*, error\)/.test(body))
        .map((body) => `${file}: ${body.split("\n").slice(0, 3).join(" ").replace(/\s+/g, " ").slice(0, 140)}`),
    )
    expect(silent).toEqual([])
  })

  test("tool inputs refuse a range only where clamping would change what the user asked for", () => {
    const deliberate = new Set([
      "media-create.ts: items: Schema.optional(Schema.Array(Item).check(Schema.isMaxLength(MAX_ITEMS))).annotate({",
      "revert.ts: steps: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(MAX_STEPS))",
    ])
    const refusing = toolSources.flatMap(({ file, source }) =>
      source
        .split("\n")
        .filter((line) => /Schema\.(isLessThan|isLessThanOrEqualTo|isBetween|isMaxLength|isGreaterThan)\(/.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    )
    expect(refusing.filter((line) => !deliberate.has(line))).toEqual([])
  })

  test("tools parse web addresses through WebAddress, never a bare new URL on model input", () => {
    const bare = toolSources.flatMap(({ file, source }) =>
      source
        .split("\n")
        .filter((line) => /new URL\((input\.|raw\b|args\.)/.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    )
    expect(bare).toEqual([])
  })
})
