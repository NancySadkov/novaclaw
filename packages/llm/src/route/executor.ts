import { Cause, Context, Duration, Effect, Layer, Stream } from "effect"
import { readBoundedText } from "@novaclaw/schema/bounded-stream"
import {
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http"
import {
  AuthenticationReason,
  ContentPolicyReason,
  HttpContext,
  HttpRateLimitDetails,
  HttpRequestDetails,
  HttpResponseDetails,
  InvalidRequestReason,
  LLMError,
  OfflineBlockedReason,
  ProviderInternalReason,
  QuotaExceededReason,
  RateLimitReason,
  TransportReason,
  UnknownProviderReason,
  isEgressBlocked,
} from "../schema"
import { classify, isQuotaBody } from "../provider-error"

export interface ExecuteOptions {
  readonly firstResponseMs?: number
}

export const firstResponseBound = (fixedMs: number, firstResponseMs: number | undefined): number =>
  firstResponseMs !== undefined && Number.isFinite(firstResponseMs) && firstResponseMs > fixedMs
    ? firstResponseMs
    : fixedMs

export interface Interface {
  readonly execute: (
    request: HttpClientRequest.HttpClientRequest,
    options?: ExecuteOptions,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, LLMError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/LLM/RequestExecutor") {}

const BODY_LIMIT = 16_384
const REDACTED = "<redacted>"

const SENSITIVE_NAME_SOURCE =
  "authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|credential|signature|x-amz-signature"
const SENSITIVE_NAME = new RegExp(SENSITIVE_NAME_SOURCE, "i")
const SHORT_QUERY_NAME = /^(key|sig)$/i
const SENSITIVE_BODY_FIELD = new RegExp(`(?:${SENSITIVE_NAME_SOURCE}|key)`, "i")
const REDACT_JSON_FIELD = new RegExp(`("(?:${SENSITIVE_BODY_FIELD.source})"\\s*:\\s*)"[^"]*"`, "gi")
const REDACT_QUERY_FIELD = new RegExp(`((?:${SENSITIVE_BODY_FIELD.source})=)[^&\\s"]+`, "gi")

const isSensitiveHeaderName = (name: string) => SENSITIVE_NAME.test(name)

const isSensitiveQueryName = (name: string) => isSensitiveHeaderName(name) || SHORT_QUERY_NAME.test(name)

const redactHeaders = (headers: Headers.Headers, redactedNames: ReadonlyArray<string | RegExp>) =>
  Object.fromEntries(
    Object.entries(Headers.redact(headers, [...redactedNames, SENSITIVE_NAME])).map(([name, value]) => [
      name,
      String(value),
    ]),
  )

const redactUrl = (value: string) => {
  if (!URL.canParse(value)) return REDACTED
  const url = new URL(value)
  url.searchParams.forEach((_, key) => {
    if (isSensitiveQueryName(key)) url.searchParams.set(key, REDACTED)
  })
  return url.toString()
}

const normalizedHeaders = (headers: Headers.Headers) =>
  Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))

const requestId = (headers: Record<string, string>) => {
  return (
    headers["x-request-id"] ??
    headers["request-id"] ??
    headers["x-amzn-requestid"] ??
    headers["x-amz-request-id"] ??
    headers["x-goog-request-id"] ??
    headers["cf-ray"]
  )
}

const withStream = (
  response: HttpClientResponse.HttpClientResponse,
  stream: HttpClientResponse.HttpClientResponse["stream"],
): HttpClientResponse.HttpClientResponse =>
  Object.defineProperty(Object.create(response), "stream", { value: stream, enumerable: true })

const retryableStatus = (status: number) => status === 429 || status === 503 || status === 504 || status === 529

const retryAfterMs = (headers: Record<string, string>) => {
  const millis = Number(headers["retry-after-ms"])
  if (Number.isFinite(millis)) return Math.max(0, millis)

  const value = headers["retry-after"]
  if (!value) return undefined

  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)

  const date = Date.parse(value)
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now())
  return undefined
}

const addRateLimitValue = (target: Record<string, string>, key: string, value: string) => {
  if (key.length > 0) target[key] = value
}

const rateLimitDetails = (headers: Record<string, string>, retryAfter: number | undefined) => {
  const limit: Record<string, string> = {}
  const remaining: Record<string, string> = {}
  const reset: Record<string, string> = {}

  Object.entries(headers).forEach(([name, value]) => {
    const openaiLimit = /^x-ratelimit-limit-(.+)$/.exec(name)?.[1]
    if (openaiLimit) return addRateLimitValue(limit, openaiLimit, value)

    const openaiRemaining = /^x-ratelimit-remaining-(.+)$/.exec(name)?.[1]
    if (openaiRemaining) return addRateLimitValue(remaining, openaiRemaining, value)

    const openaiReset = /^x-ratelimit-reset-(.+)$/.exec(name)?.[1]
    if (openaiReset) return addRateLimitValue(reset, openaiReset, value)

    const anthropic = /^anthropic-ratelimit-(.+)-(limit|remaining|reset)$/.exec(name)
    if (!anthropic) return
    if (anthropic[2] === "limit") return addRateLimitValue(limit, anthropic[1], value)
    if (anthropic[2] === "remaining") return addRateLimitValue(remaining, anthropic[1], value)
    return addRateLimitValue(reset, anthropic[1], value)
  })

  if (
    retryAfter === undefined &&
    Object.keys(limit).length === 0 &&
    Object.keys(remaining).length === 0 &&
    Object.keys(reset).length === 0
  )
    return undefined

  return new HttpRateLimitDetails({
    retryAfterMs: retryAfter,
    limit: Object.keys(limit).length === 0 ? undefined : limit,
    remaining: Object.keys(remaining).length === 0 ? undefined : remaining,
    reset: Object.keys(reset).length === 0 ? undefined : reset,
  })
}

const requestDetails = (request: HttpClientRequest.HttpClientRequest, redactedNames: ReadonlyArray<string | RegExp>) =>
  new HttpRequestDetails({
    method: request.method,
    url: redactUrl(request.url),
    headers: redactHeaders(request.headers, redactedNames),
  })

const responseDetails = (
  response: HttpClientResponse.HttpClientResponse,
  redactedNames: ReadonlyArray<string | RegExp>,
) =>
  new HttpResponseDetails({
    status: response.status,
    headers: redactHeaders(response.headers, redactedNames),
  })

const secretValues = (request: HttpClientRequest.HttpClientRequest) => {
  const values = new Set<string>()
  const add = (value: string) => {
    if (value.length < 4) return
    values.add(value)
    values.add(encodeURIComponent(value))
  }

  Object.entries(request.headers).forEach(([name, value]) => {
    if (!isSensitiveHeaderName(name)) return
    add(value)
    const bearer = /^Bearer\s+(.+)$/i.exec(value)?.[1]
    if (bearer) add(bearer)
  })

  if (!URL.canParse(request.url)) return values
  new URL(request.url).searchParams.forEach((value, key) => {
    if (isSensitiveQueryName(key)) add(value)
  })
  return values
}

const redactBody = (body: string, request: HttpClientRequest.HttpClientRequest) =>
  Array.from(secretValues(request)).reduce(
    (text, secret) => text.split(secret).join(REDACTED),
    body.replace(REDACT_JSON_FIELD, `$1"${REDACTED}"`).replace(REDACT_QUERY_FIELD, `$1${REDACTED}`),
  )

const responseBody = (body: string | void, request: HttpClientRequest.HttpClientRequest, readTruncated = false) => {
  if (body === undefined) return {}
  const redacted = redactBody(body, request)
  if (redacted.length <= BODY_LIMIT) return readTruncated ? { body: redacted, bodyTruncated: true } : { body: redacted }
  return { body: redacted.slice(0, BODY_LIMIT), bodyTruncated: true }
}

const providerMessage = (status: number, body: { readonly body?: string }) => {
  if (body.body && body.body.length <= 500) return `Provider request failed with HTTP ${status}: ${body.body}`
  return `Provider request failed with HTTP ${status}`
}

const responseHttp = (input: {
  readonly request: HttpClientRequest.HttpClientRequest
  readonly response: HttpClientResponse.HttpClientResponse
  readonly redactedNames: ReadonlyArray<string | RegExp>
  readonly body: ReturnType<typeof responseBody>
  readonly requestId?: string | undefined
  readonly rateLimit?: HttpRateLimitDetails | undefined
}) =>
  new HttpContext({
    request: requestDetails(input.request, input.redactedNames),
    response: responseDetails(input.response, input.redactedNames),
    ...input.body,
    requestId: input.requestId,
    rateLimit: input.rateLimit,
  })

const CONTENT_POLICY =
  /"(?:code|type|reason|finish_reason)"\s*:\s*"[^"]*(?:content[-_ ]?policy|content[-_ ]?filter|safety)[^"]*"/i

const statusReason = (input: {
  readonly status: number
  readonly message: string
  readonly retryAfterMs?: number | undefined
  readonly rateLimit?: HttpRateLimitDetails | undefined
  readonly http: HttpContext
}) => {
  const body = input.http.body ?? ""
  if (input.status === 401) {
    return new AuthenticationReason({ message: input.message, kind: "invalid", http: input.http })
  }
  if (input.status === 403) {
    if (isQuotaBody(body)) return new QuotaExceededReason({ message: input.message, http: input.http })
    return new AuthenticationReason({ message: input.message, kind: "insufficient-permissions", http: input.http })
  }
  if (input.status === 429) {
    if (isQuotaBody(body)) {
      return new QuotaExceededReason({ message: input.message, http: input.http })
    }
    return new RateLimitReason({
      message: input.message,
      retryAfterMs: input.retryAfterMs,
      rateLimit: input.rateLimit,
      http: input.http,
    })
  }
  if (
    input.status === 400 ||
    input.status === 404 ||
    input.status === 409 ||
    input.status === 413 ||
    input.status === 422
  ) {
    if (isQuotaBody(body)) return new QuotaExceededReason({ message: input.message, http: input.http })
    const classification = classify(body)
    if (classification === undefined && CONTENT_POLICY.test(body))
      return new ContentPolicyReason({ message: input.message, http: input.http })
    return new InvalidRequestReason({ message: input.message, classification, http: input.http })
  }
  if (input.status >= 500 || retryableStatus(input.status)) {
    return new ProviderInternalReason({
      message: input.message,
      status: input.status,
      retryAfterMs: input.retryAfterMs,
      http: input.http,
    })
  }
  return new UnknownProviderReason({ message: input.message, status: input.status, http: input.http })
}

const statusError =
  (request: HttpClientRequest.HttpClientRequest, redactedNames: ReadonlyArray<string | RegExp>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    Effect.gen(function* () {
      if (response.status < 400) return response
      const read = yield* readBoundedText(response.stream, BODY_LIMIT).pipe(
        Effect.catch(() => Effect.succeed({ text: undefined as string | undefined, truncated: false })),
      )
      const body = read.text
      const headers = normalizedHeaders(response.headers)
      const retryAfter = retryAfterMs(headers)
      const rateLimit = rateLimitDetails(headers, retryAfter)
      const details = responseBody(body, request, read.truncated)
      return yield* new LLMError({
        module: "RequestExecutor",
        method: "execute",
        reason: statusReason({
          status: response.status,
          message: providerMessage(response.status, details),
          retryAfterMs: retryAfter,
          rateLimit,
          http: responseHttp({
            request,
            response,
            redactedNames,
            body: details,
            requestId: requestId(headers),
            rateLimit,
          }),
        }),
      })
    })

const toHttpError =
  (redactedNames: ReadonlyArray<string | RegExp>, outgoing: HttpClientRequest.HttpClientRequest) =>
  (error: unknown) => {
    if (error instanceof LLMError) return error
    const withTarget = (message: string, request: HttpClientRequest.HttpClientRequest | undefined) => {
      if (request === undefined || /\(target\s/.test(message)) return message
      return `${message} (target ${redactUrl(request.url)})`
    }
    const transportError = (input: {
      readonly message: string
      readonly kind?: string | undefined
      readonly request?: HttpClientRequest.HttpClientRequest | undefined
    }) =>
      new LLMError({
        module: "RequestExecutor",
        method: "execute",
        reason: new TransportReason({
          message: withTarget(input.message, input.request),
          kind: input.kind,
          url: input.request ? redactUrl(input.request.url) : undefined,
          http: input.request ? new HttpContext({ request: requestDetails(input.request, redactedNames) }) : undefined,
        }),
      })

    if (Cause.isTimeoutError(error)) {
      return transportError({
        message: `${error.message} (target ${redactUrl(outgoing.url)})`,
        kind: "Timeout",
        request: outgoing,
      })
    }
    if (!HttpClientError.isHttpClientError(error)) {
      const detail =
        error instanceof Error
          ? error.message +
            (error.cause !== undefined
              ? ` | cause: ${String((error.cause as { message?: unknown })?.message ?? error.cause)}`
              : "")
          : String(error)
      return transportError({
        message: `HTTP transport failed: ${detail} (target ${redactUrl(outgoing.url)})`,
        request: outgoing,
      })
    }
    const request = ("request" in error ? error.request : undefined) ?? outgoing
    const blocked = "cause" in error.reason ? error.reason.cause : undefined
    if (isEgressBlocked(blocked)) {
      return new LLMError({
        module: "RequestExecutor",
        method: "execute",
        reason: new OfflineBlockedReason({
          message: `${blocked.reason} (target ${redactUrl(request.url)})`,
          host: blocked.host,
          url: redactUrl(request.url),
          http: new HttpContext({ request: requestDetails(request, redactedNames) }),
        }),
      })
    }
    if (error.reason._tag === "TransportError") {
      return transportError({
        message: error.reason.description ?? "HTTP transport failed",
        kind: error.reason._tag,
        request,
      })
    }
    const described = "description" in error.reason && error.reason.description
    return transportError({
      message: described
        ? `HTTP transport failed: ${error.reason._tag} — ${error.reason.description}`
        : `HTTP transport failed: ${error.reason._tag}`,
      kind: error.reason._tag,
      request,
    })
  }

export const HEADERS_TIMEOUT_MS = 180_000

const headersTimeoutError = (
  request: HttpClientRequest.HttpClientRequest,
  redactedNames: ReadonlyArray<string | RegExp>,
  timeoutMs: number,
) =>
  new LLMError({
    module: "RequestExecutor",
    method: "execute",
    reason: new TransportReason({
      kind: "Timeout",
      message:
        `The model server sent no response headers for ${Math.round(timeoutMs / 1000)} seconds after the request ` +
        `was sent (target ${redactUrl(request.url)}). NovaClaw treats the request as lost and retries it on this ` +
        "model rather than leaving the turn hanging.",
      url: redactUrl(request.url),
      http: new HttpContext({ request: requestDetails(request, redactedNames) }),
    }),
  })

const makeLayer = (headersTimeoutMs: number): Layer.Layer<Service, never, HttpClient.HttpClient> =>
  Layer.effect(Service,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const mark = (name: string, request?: HttpClientRequest.HttpClientRequest) =>
      Effect.sync(() => {
        process.stderr.write(`[stage] mark:${name} at=${Date.now()} pid=${process.pid}\n`)
      })
    const noteOrigin = (request: HttpClientRequest.HttpClientRequest) => {
      const body: any = request.body
      const text =
        body === undefined
          ? ""
          : body._tag === "Json"
            ? JSON.stringify(body.value ?? "")
            : body.body instanceof Uint8Array
              ? new TextDecoder().decode(body.body)
              : typeof body.body === "string"
                ? body.body
                : ""
      const messages = (text.match(/"role":/g) ?? []).length
      const toolsAt = text.indexOf('"tools":')
      const toolsLength = toolsAt < 0 ? 0 : text.length - toolsAt
      process.stderr.write(
        `[stage] mark:request-body at=${Date.now()} pid=${process.pid} bodyTag=${body?._tag ?? "none"} bytes=${text.length} messages=${messages} tools=${toolsLength} tail=${text.slice(-220).replace(/\s+/g, " ")}\n`,
      )
    }
    const executeOnce = (request: HttpClientRequest.HttpClientRequest, options?: ExecuteOptions) =>
      Effect.gen(function* () {
        const headersBoundMs = firstResponseBound(headersTimeoutMs, options?.firstResponseMs)
        const redactedNames = yield* Headers.CurrentRedactedNames
        yield* mark("provider-send")
        noteOrigin(request)
        const responded = yield* http
          .execute(request)
          .pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(headersBoundMs),
              orElse: () => Effect.fail(headersTimeoutError(request, redactedNames, headersBoundMs)),
            }),
            Effect.tapError(() =>
              mark("provider-headers-failed", request),
            ),
            Effect.mapError(toHttpError(redactedNames, request)),
          )
        yield* mark("provider-headers", request)
        yield* statusError(request, redactedNames)(responded)
        let firstChunkSeen = false
        let chunks = 0
        let lastChunkAt = Date.now()
        const streamStartedAt = lastChunkAt
        const tapped = responded.stream.pipe(
          Stream.tap((chunk) =>
            Effect.sync(() => {
              const now = Date.now()
              chunks += 1
              if (!firstChunkSeen) {
                firstChunkSeen = true
                lastChunkAt = now
                process.stderr.write(
                  `[stage] mark:provider-first-chunk at=${now} pid=${process.pid} chunks=${chunks}\n`,
                )
                process.stderr.write(
                  `[stage] mark:provider-first-chunk-head at=${now} pid=${process.pid} head=${JSON.stringify(
                    new TextDecoder().decode(chunk).slice(0, 200),
                  )}\n`,
                )
                return
              }
              const gap = now - lastChunkAt
              if (gap > 5000)
                process.stderr.write(
                  `[stage] mark:provider-chunk-gap at=${now} pid=${process.pid} gapMs=${gap} chunks=${chunks}\n`,
                )
              lastChunkAt = now
            }),
          ),
          Stream.ensuring(
            Effect.sync(() =>
              process.stderr.write(
                `[stage] mark:provider-stream-end at=${Date.now()} pid=${process.pid} chunks=${chunks} elapsedMs=${
                  Date.now() - streamStartedAt
                }\n`,
              ),
            ),
          ),
        )
        return withStream(responded, tapped)
      })
    return Service.of({
      execute: executeOnce,
    })
  }),
)

export const layerWithHeadersTimeout = (
  headersTimeoutMs: number,
): Layer.Layer<Service, never, HttpClient.HttpClient> => makeLayer(headersTimeoutMs)

export const layer: Layer.Layer<Service, never, HttpClient.HttpClient> = layerWithHeadersTimeout(HEADERS_TIMEOUT_MS)

export const defaultLayer = layer.pipe(Layer.provide(FetchHttpClient.layer))

export * as RequestExecutor from "./executor"
