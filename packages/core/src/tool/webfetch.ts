export * as WebFetchTool from "./webfetch"

import { ToolFailure } from "@novaclaw/llm"
import { Duration, Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { Parser } from "htmlparser2"
import { makeLocationNode } from "../effect/app-node"
import { LayerNodePlatform } from "../effect/app-node-platform"
import { SessionOrigin } from "../session/origin"
import { collectBoundedResponseBody } from "./http-body"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { WebGovernor } from "../web/governor"
import { CalloutPolicy } from "../callout-policy"
import { DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS } from "../webfetch-deadline"

export const name = "webfetch"
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
export { DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS } from "../webfetch-deadline"

export const description =
  "Fetch URL. Static HTML only, no JavaScript: chat platforms (Telegram, Discord, VK) return empty shell, not missing content; use `messenger`. " +
  "Site refusing: record inaccessible, no retry. Large result may be preview, full output stored"

const Timeout = Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(MAX_TIMEOUT_SECONDS))

export const Input = Schema.Struct({
  url: Schema.String.annotate({ description: "HTTP(S) URL" }),
  format: Schema.Literals(["text", "markdown", "html"])
    .annotate({ description: "Default markdown" })
    .pipe(Schema.withDecodingDefault(Effect.succeed("markdown" as const))),
  timeout: Timeout.pipe(Schema.optional).annotate({
    description: `Seconds, max ${MAX_TIMEOUT_SECONDS}`,
  }),
})

const Output = Schema.Struct({
  url: Schema.String,
  contentType: Schema.String,
  format: Input.fields.format,
  output: Schema.String,
})

type Format = (typeof Input.Type)["format"]

const acceptHeader = (format: Format) => {
  switch (format) {
    case "markdown":
      return "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1"
    case "text":
      return "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1"
    case "html":
      return "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1"
  }
  return "*/*"
}

const headers = (format: Format, userAgent: string) => ({
  "User-Agent": userAgent,
  Accept: acceptHeader(format),
  "Accept-Language": "en-US,en;q=0.9",
})

const browserUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"

const isCloudflareChallenge = (error: unknown) => {
  if (!error || typeof error !== "object" || !("reason" in error)) return false
  const reason = error.reason
  if (
    !reason ||
    typeof reason !== "object" ||
    !("_tag" in reason) ||
    reason._tag !== "StatusCodeError" ||
    !("response" in reason)
  )
    return false
  const response = reason.response as HttpClientResponse.HttpClientResponse
  return response.status === 403 && response.headers["cf-mitigated"] === "challenge"
}

const request = (url: string, format: Format, userAgent = browserUserAgent) =>
  HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers(format, userAgent)))

const assertHttpUrl = (url: URL) => {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("URL must use http:// or https://")
}

const execute = (http: HttpClient.HttpClient, url: string, format: Format, userAgent = browserUserAgent) =>
  http.execute(request(url, format, userAgent)).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))

const collectBody = (response: HttpClientResponse.HttpClientResponse) =>
  collectBoundedResponseBody(
    response,
    MAX_RESPONSE_BYTES,
    () => new Error(`Response too large (exceeds ${MAX_RESPONSE_BYTES} byte limit)`),
  )

const mimeFrom = (contentType: string) => contentType.split(";", 1)[0]?.trim().toLowerCase() ?? ""
const isImageAttachment = (mime: string) =>
  mime.startsWith("image/") && mime !== "image/svg+xml" && mime !== "image/vnd.fastbidsheet"
const isTextualMime = (mime: string) =>
  !mime ||
  mime.startsWith("text/") ||
  mime === "application/json" ||
  mime.endsWith("+json") ||
  mime === "application/xml" ||
  mime.endsWith("+xml") ||
  mime === "application/javascript" ||
  mime === "application/x-javascript"

export const sourceLabel = (url: string): string => {
  try {
    return `fetched from ${new URL(url).host}`
  } catch {
    return `fetched from ${url}`
  }
}

export const toModelOutput = (output: { readonly url: string; readonly output: string }): string =>
  SessionOrigin.externalContentFrame(sourceLabel(output.url)) + output.output

const emptyExtractionNote = (bytes: number, format: Format, title: string) =>
  `[No readable text could be extracted. The server returned ${bytes} bytes of HTML and its body ` +
  `carried no text` +
  (title === "" ? "" : ` — only the page title, ${JSON.stringify(title)}`) +
  `. Typically a page that renders its content with JavaScript, or an interstitial. The fetch itself ` +
  `succeeded, so this is an extraction result and not a network failure; requesting the same URL ` +
  `again will return the same thing.]`

const convert = async (content: string, contentType: string, format: Format) => {
  if (!contentType.includes("text/html")) return content
  if (format !== "markdown" && format !== "text") return content
  const extracted = format === "markdown" ? await convertHTMLToMarkdown(content) : extractTextFromHTML(content)
  if (content.length === 0 || bodyTextFromHTML(content) !== "") return extracted
  return emptyExtractionNote(content.length, format, titleFromHTML(content))
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const http = yield* HttpClient.HttpClient
    const governor = yield* WebGovernor.Service

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "read",
          description,
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* Effect.try({
                try: () => assertHttpUrl(new URL(input.url)),
                catch: (error) => error,
              })


              const policy = CalloutPolicy.webfetch((input.timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1_000)
              const { body, contentType } = yield* governor.guard({
                url: input.url,
                sessionID: context.sessionID,
                fetch: Effect.gen(function* () {
                  const response = yield* execute(http, input.url, input.format).pipe(
                    Effect.catchIf(isCloudflareChallenge, () => execute(http, input.url, input.format, "novaclaw")),
                  )
                  const contentType = response.headers["content-type"] || ""
                  const mime = mimeFrom(contentType)
                  if (isImageAttachment(mime))
                    return yield* Effect.fail(new Error(`Unsupported fetched image content type: ${mime}`))
                  if (!isTextualMime(mime))
                    return yield* Effect.fail(new Error(`Unsupported fetched file content type: ${mime}`))
                  return { body: yield* collectBody(response), contentType }
                }).pipe(
                  Effect.timeoutOrElse({
                    duration: Duration.millis(policy.timeoutMs),
                    orElse: () => Effect.fail(new Error("Request timed out")),
                  }),
                ),
              })
              const content = new TextDecoder().decode(body)
              const output = yield* Effect.tryPromise({
                try: () => convert(content, contentType, input.format),
                catch: (error) => error,
              })
              return {
                url: input.url,
                contentType,
                format: input.format,
                output,
              }
            }).pipe(
              Effect.mapError((error) => {
                return new ToolFailure({ message: `Unable to fetch ${input.url}` })
              }),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/webfetch",
  layer,
  deps: [ToolRegistry.node, LayerNodePlatform.httpClient, WebGovernor.node],
})

export function bodyTextFromHTML(html: string) {
  let text = ""
  let skipDepth = 0
  let headDepth = 0
  const parser = new Parser({
    onopentag(name) {
      if (name === "head" || headDepth > 0) headDepth++
      else if (skipDepth > 0 || UNREADABLE_ELEMENTS.includes(name)) skipDepth++
    },
    ontext(input) {
      if (skipDepth === 0 && headDepth === 0) text += input
    },
    onclosetag() {
      if (headDepth > 0) headDepth--
      else if (skipDepth > 0) skipDepth--
    },
  })
  parser.write(html)
  parser.end()
  return text.trim()
}

export function titleFromHTML(html: string) {
  let title = ""
  let inTitle = false
  const parser = new Parser({
    onopentag(name) {
      if (name === "title") inTitle = true
    },
    ontext(input) {
      if (inTitle) title += input
    },
    onclosetag(name) {
      if (name === "title") inTitle = false
    },
  })
  parser.write(html)
  parser.end()
  return title.trim()
}

const UNREADABLE_ELEMENTS = ["script", "style", "noscript", "iframe", "object", "embed"]

export function extractTextFromHTML(html: string) {
  let text = ""
  let skipDepth = 0
  const parser = new Parser({
    onopentag(name) {
      if (skipDepth > 0 || UNREADABLE_ELEMENTS.includes(name)) skipDepth++
    },
    ontext(input) {
      if (skipDepth === 0) text += input
    },
    onclosetag() {
      if (skipDepth > 0) skipDepth--
    },
  })
  parser.write(html)
  parser.end()
  return text.trim()
}

export async function convertHTMLToMarkdown(html: string) {
  const { default: TurndownService } = await import("turndown")
  const turndown = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
  })
  turndown.remove(["script", "style", "meta", "link"])
  return turndown.turndown(html)
}
