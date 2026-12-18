import { describe, expect, test } from "bun:test"
import { Duration, Effect, Fiber, Layer, Schema } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { LayerNodePlatform } from "@novaclaw/core/effect/app-node-platform"
import { SessionV2 } from "@novaclaw/core/session"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { WebFetchTool } from "@novaclaw/core/tool/webfetch"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { testEffect } from "./lib/effect"
import { bypassedPolicyGate, toolIdentity, executeTool, settleTool, toolDefinitions } from "./lib/tool"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { ToolDeadline } from "@novaclaw/core/tool-deadline"

const sessionID = SessionV2.ID.make("ses_webfetch_test")
const requests: Array<{ readonly url: string; readonly headers: Record<string, string> }> = []
let respond = (_request: HttpClientRequest.HttpClientRequest) =>
  Effect.succeed(new Response("hello", { headers: { "content-type": "text/plain" } }))

const http = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.sync(() => requests.push({ url: request.url, headers: request.headers })).pipe(
      Effect.andThen(respond(request)),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    ),
  ),
)
const toolLayer = (replacements: LayerNode.Replacements = []) =>
  AppNodeBuilder.build(LayerNode.group([ToolRegistry.node, ToolRegistry.toolsNode, WebFetchTool.node]), [
    [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
    [ToolPolicyGate.node, bypassedPolicyGate],
    ...replacements,
  ])
const it = testEffect(toolLayer([[LayerNodePlatform.httpClient, http]]))
const live = testEffect(toolLayer())

const reset = () => {
  requests.length = 0
  respond = () => Effect.succeed(new Response("hello", { headers: { "content-type": "text/plain" } }))
}

const call = (input: typeof WebFetchTool.Input.Type, id = "call-webfetch") => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: "webfetch", input },
})

describe("WebFetchTool helpers", () => {
  test("defaults format and accepts any timeout, clamping it when used", () => {
    const decode = Schema.decodeUnknownSync(WebFetchTool.Input)
    expect(decode({ url: "https://example.com" })).toEqual({ url: "https://example.com", format: "markdown" })
    expect(decode({ url: "https://example.com", timeout: 0 }).timeout).toBe(0)
    expect(WebFetchTool.timeoutSeconds(0)).toBe(WebFetchTool.DEFAULT_TIMEOUT_SECONDS)
    expect(WebFetchTool.timeoutSeconds(WebFetchTool.MAX_TIMEOUT_SECONDS + 1)).toBe(WebFetchTool.MAX_TIMEOUT_SECONDS)
  })

  test("ports HTML text and markdown conversions without active content", async () => {
    const html = "<h1>Hello</h1><script>bad()</script><p>world <strong>wide</strong></p><style>.bad {}</style>"
    expect(WebFetchTool.extractTextFromHTML(html)).toBe("Helloworld wide")
    expect(await WebFetchTool.convertHTMLToMarkdown(html)).toBe("# Hello\n\nworld **wide**")
  })
})

describe("WebFetchTool registration", () => {
  it.effect("registers and fetches an ordinary hostname HTTP URL without rewriting it", () =>
    Effect.gen(function* () {
      reset()
      const registry = yield* ToolRegistry.Service
      const url = "http://example.com/public"

      expect((yield* toolDefinitions(registry)).map((tool) => tool.name)).toEqual(["webfetch"])
      const framed = WebFetchTool.toModelOutput({ url, output: "hello" })
      expect(yield* settleTool(registry, call({ url, format: "text", timeout: 4 }))).toEqual({
        result: { type: "text", value: framed },
        output: {
          structured: { url, contentType: "text/plain", format: "text", output: "hello" },
          content: [{ type: "text", text: framed }],
        },
      })
      expect(requests).toMatchObject([{ url, headers: { accept: expect.stringContaining("text/plain;q=1.0") } }])
    }),
  )

  it.effect("accepts localhost URLs", () =>
    Effect.gen(function* () {
      reset()
      const registry = yield* ToolRegistry.Service
      const url = "http://localhost/private"

      expect(yield* executeTool(registry, call({ url, format: "text" }))).toEqual({
        type: "text",
        value: WebFetchTool.toModelOutput({ url, output: "hello" }),
      })
      expect(requests.map((request) => request.url)).toEqual([url])
    }),
  )

  live.effect("follows redirects while approving only the requested URL", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch: (request) =>
            new URL(request.url).pathname === "/redirect"
              ? new Response("", { status: 302, headers: { location: "/target" } })
              : new Response("redirected", { headers: { "content-type": "text/plain" } }),
        }),
      ),
      (server) =>
        Effect.gen(function* () {
          reset()
          const registry = yield* ToolRegistry.Service
          const url = new URL("/redirect", server.url).toString()

          expect(yield* executeTool(registry, call({ url, format: "text" }))).toEqual({
            type: "text",
            value: WebFetchTool.toModelOutput({ url, output: "redirected" }),
          })
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.effect("rejects non-HTTP schemes before transport", () =>
    Effect.gen(function* () {
      reset()
      const registry = yield* ToolRegistry.Service

      expect(yield* executeTool(registry, call({ url: "file:///etc/passwd", format: "text" }))).toEqual({
        type: "error",
        value: "Nothing was fetched: file addresses are not web pages; only http and https can be fetched.",
      })
      expect(requests).toEqual([])
    }),
  )

  it.effect("an address written without https:// is completed and fetched", () =>
    Effect.gen(function* () {
      reset()
      const registry = yield* ToolRegistry.Service

      for (const written of ["en.wikipedia.org/wiki/Reddit", "wikipedia.org/wiki/Reddit", "m.wikipedia.org/wiki/Reddit"])
        expect(yield* executeTool(registry, call({ url: written, format: "text" }))).toMatchObject({ type: "text" })
      expect(requests.map((request) => request.url)).toEqual([
        "https://en.wikipedia.org/wiki/Reddit",
        "https://wikipedia.org/wiki/Reddit",
        "https://m.wikipedia.org/wiki/Reddit",
      ])
    }),
  )

  it.effect("a refusing site is named as refusing, with the status", () =>
    Effect.gen(function* () {
      reset()
      respond = () => Effect.succeed(new Response("no", { status: 403 }))
      const registry = yield* ToolRegistry.Service

      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1/closed", format: "text" }))).toEqual({
        type: "error",
        value:
          "Unable to fetch https://1.1.1.1/closed: the site answered HTTP 403: it refuses this reader. Record it as inaccessible; retrying will not help.",
      })
    }),
  )

  it.effect("converts HTML to requested markdown and text", () =>
    Effect.gen(function* () {
      reset()
      respond = () =>
        Effect.succeed(
          new Response("<h1>Hello</h1><p>world</p><script>bad()</script>", {
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        )
      const registry = yield* ToolRegistry.Service

      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1", format: "markdown" }))).toEqual({
        type: "text",
        value: WebFetchTool.toModelOutput({ url: "https://1.1.1.1", output: "# Hello\n\nworld" }),
      })
      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1", format: "text" }))).toEqual({
        type: "text",
        value: WebFetchTool.toModelOutput({ url: "https://1.1.1.1", output: "Helloworld" }),
      })
    }),
  )

  it.effect("names an empty extraction instead of returning a blank page", () =>
    Effect.gen(function* () {
      reset()
      const shell = `<html><head><script>renderEverything()</script></head><body><div id="root"></div></body></html>`
      respond = () => Effect.succeed(new Response(shell, { headers: { "content-type": "text/html; charset=utf-8" } }))
      const registry = yield* ToolRegistry.Service

      for (const format of ["markdown", "text"] as const) {
        const result = yield* executeTool(registry, call({ url: "https://1.1.1.1", format }))
        const value = (result as { value: string }).value
        expect(value).toContain("No readable text could be extracted")
        expect(value).toContain(`${shell.length} bytes`)
        expect(value).toContain("not a network failure")
      }
    }),
  )

  it.effect("an SPA shell whose only text is its <title> is named, not returned as content", () =>
    Effect.gen(function* () {
      reset()
      const shell = `<html><head><title>App</title><script>boot()</script></head><body><div id="root"></div></body></html>`
      respond = () => Effect.succeed(new Response(shell, { headers: { "content-type": "text/html; charset=utf-8" } }))
      const registry = yield* ToolRegistry.Service

      for (const format of ["markdown", "text"] as const) {
        const value = (yield* executeTool(registry, call({ url: "https://1.1.1.1", format }))) as { value: string }
        expect(value.value).toContain("No readable text could be extracted")
        expect(value.value).toContain("only the page title")
        expect(value.value).toContain('"App"')
      }
    }),
  )

  it.effect("the body/head split is structural, not positional", () =>
    Effect.gen(function* () {
      expect(WebFetchTool.bodyTextFromHTML("<p>bare fragment</p>")).toBe("bare fragment")
      expect(WebFetchTool.bodyTextFromHTML("<body><title>Chapter</title>text</body>")).toContain("Chapter")
      expect(WebFetchTool.bodyTextFromHTML("<body><script>var x=1</script></body>")).toBe("")
      expect(WebFetchTool.bodyTextFromHTML("<head><title>App</title></head><body></body>")).toBe("")
      expect(WebFetchTool.titleFromHTML("<head><title>  App  </title></head>")).toBe("App")
      expect(WebFetchTool.titleFromHTML("<body>no title here</body>")).toBe("")
    }),
  )

  it.effect("NEGATIVE CONTROL: a page that does extract keeps its text and gains no note", () =>
    Effect.gen(function* () {
      reset()
      respond = () =>
        Effect.succeed(
          new Response("<div id='root'></div><p>real words</p>", {
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        )
      const registry = yield* ToolRegistry.Service

      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1", format: "markdown" }))).toEqual({
        type: "text",
        value: WebFetchTool.toModelOutput({ url: "https://1.1.1.1", output: "real words" }),
      })
    }),
  )

  it.effect("returns an error result when HTML-to-Markdown conversion throws", () =>
    Effect.gen(function* () {
      reset()
      respond = () =>
        Effect.succeed(
          new Response("<div>".repeat(10_000) + "content" + "</div>".repeat(10_000), {
            headers: { "content-type": "text/html" },
          }),
        )
      const registry = yield* ToolRegistry.Service
      const url = "https://1.1.1.1/deep-html"

      expect(yield* executeTool(registry, call({ url, format: "markdown" }))).toEqual({
        type: "error",
        value: `Unable to fetch ${url}: the page arrived but could not be converted (Maximum call stack size exceeded).`,
      })
    }),
  )

  it.effect("rejects declared and streamed oversized bodies", () =>
    Effect.gen(function* () {
      reset()
      const registry = yield* ToolRegistry.Service
      respond = () =>
        Effect.succeed(
          new Response("small", {
            headers: { "content-type": "text/plain", "content-length": String(WebFetchTool.MAX_RESPONSE_BYTES + 1) },
          }),
        )
      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1/declared", format: "text" }))).toEqual({
        type: "error",
        value: "Unable to fetch https://1.1.1.1/declared: the page is larger than the 5 MB limit.",
      })

      respond = () =>
        Effect.succeed(
          new Response("x".repeat(WebFetchTool.MAX_RESPONSE_BYTES + 1), { headers: { "content-type": "text/plain" } }),
        )
      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1/streamed", format: "text" }))).toEqual({
        type: "error",
        value: "Unable to fetch https://1.1.1.1/streamed: the page is larger than the 5 MB limit.",
      })
    }),
  )

  it.effect("keeps images and files unsupported until typed settlement can carry attachments", () =>
    Effect.gen(function* () {
      reset()
      const registry = yield* ToolRegistry.Service
      respond = () => Effect.succeed(new Response("png", { headers: { "content-type": "image/png" } }))
      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1/image", format: "html" }))).toEqual({
        type: "error",
        value: "Unable to fetch https://1.1.1.1/image: it is an image (image/png), which webfetch cannot return.",
      })

      respond = () => Effect.succeed(new Response("pdf", { headers: { "content-type": "application/pdf" } }))
      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1/file", format: "html" }))).toEqual({
        type: "error",
        value: "Unable to fetch https://1.1.1.1/file: it is not a text page (application/pdf).",
      })
    }),
  )

  it.effect("retries Cloudflare challenges with an honest user agent", () =>
    Effect.gen(function* () {
      reset()
      let count = 0
      respond = () =>
        Effect.succeed(
          ++count === 1
            ? new Response("challenge", { status: 403, headers: { "cf-mitigated": "challenge" } })
            : new Response("ok", { headers: { "content-type": "text/plain" } }),
        )
      const registry = yield* ToolRegistry.Service

      expect(yield* executeTool(registry, call({ url: "https://1.1.1.1", format: "text" }))).toEqual({
        type: "text",
        value: WebFetchTool.toModelOutput({ url: "https://1.1.1.1", output: "ok" }),
      })
      expect(requests).toHaveLength(2)
      expect(requests[0]?.headers["user-agent"]).toContain("Mozilla/5.0")
      expect(requests[1]?.headers["user-agent"]).toBe("novaclaw")
    }),
  )

  it.effect("times out stalled requests", () =>
    Effect.gen(function* () {
      reset()
      respond = () => Effect.never
      const registry = yield* ToolRegistry.Service
      const fiber = yield* executeTool(
        registry,
        call({ url: "https://1.1.1.1/slow", format: "text", timeout: 1 }),
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust(Duration.seconds(1))

      expect(yield* Fiber.join(fiber)).toEqual({ type: "error", value: ToolDeadline.expired("webfetch", 1000) })
    }),
  )
})
