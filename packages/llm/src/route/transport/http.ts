import { Duration, Effect, Stream } from "effect"
import { Headers, HttpClientRequest } from "effect/unstable/http"
import { Auth } from "../auth"
import { render as renderEndpoint } from "../endpoint"
import { Framing, type Framing as FramingDef } from "../framing"
import type { Transport, TransportPrepareInput } from "./index"
import * as ProviderShared from "../../protocols/shared"
import { mergeJsonRecords, type LLMRequest } from "../../schema"
import * as ProviderTimeouts from "@novaclaw/schema/provider-timeouts"
import { RejectedParameters } from "../../rejected-parameters"
import { firstResponseBound } from "../executor"

export type JsonRequestInput<Body> = TransportPrepareInput<Body>

export interface JsonRequestParts<Body = unknown> {
  readonly url: string
  readonly jsonBody: Body | Record<string, unknown>
  readonly bodyText: string
  readonly headers: Headers.Headers
}

export interface HttpPrepared<Frame> {
  readonly request: HttpClientRequest.HttpClientRequest
  readonly framing: FramingDef<Frame>
  readonly bodyText: string
}

const applyQuery = (url: string, query: Record<string, string> | undefined) => {
  if (!query) return url
  const next = new URL(url)
  Object.entries(query).forEach(([key, value]) => next.searchParams.set(key, value))
  return next.toString()
}

const PROTOCOL_BODY_OVERLAY_DENYLIST = new Set([
  "content",
  "contents",
  "frequencyPenalty",
  "frequency_penalty",
  "generationConfig",
  "inferenceConfig",
  "input",
  "maxTokens",
  "max_tokens",
  "messages",
  "model",
  "presencePenalty",
  "presence_penalty",
  "prompt_cache_key",
  "responseFormat",
  "response_format",
  "seed",
  "stop",
  "stopSequences",
  "stop_sequences",
  "stream",
  "streamOptions",
  "stream_options",
  "system",
  "systemInstruction",
  "system_instruction",
  "temperature",
  "thinking",
  "toolChoice",
  "toolConfig",
  "tool_choice",
  "tool_config",
  "tools",
  "topK",
  "topP",
  "top_k",
  "top_p",
])

const forbiddenBodyOverlayKeys = (body: Record<string, unknown>) =>
  Object.keys(body).filter((key) => PROTOCOL_BODY_OVERLAY_DENYLIST.has(key))

const withoutRejected = <Body>(body: Body, request: LLMRequest): Body => {
  if (!ProviderShared.isRecord(body)) return body
  return RejectedParameters.strip(body, RejectedParameters.rejectedFor(request.model)).body as Body
}

const bodyWithOverlay = <Body>(body: Body, request: LLMRequest, encodeBody: (body: Body) => string) =>
  Effect.gen(function* () {
    if (request.http?.body === undefined) {
      const sent = withoutRejected(body, request)
      return { jsonBody: sent, bodyText: sent === body ? encodeBody(body) : ProviderShared.encodeJson(sent) }
    }
    const forbiddenKeys = forbiddenBodyOverlayKeys(request.http.body)
    if (forbiddenKeys.length > 0)
      return yield* ProviderShared.invalidRequest(
        `http.body cannot overlay protocol-owned field(s): ${forbiddenKeys.join(", ")}`,
      )
    if (ProviderShared.isRecord(body)) {
      const overlaid = withoutRejected(mergeJsonRecords(body, request.http.body) ?? {}, request)
      return { jsonBody: overlaid, bodyText: ProviderShared.encodeJson(overlaid) }
    }
    return yield* ProviderShared.invalidRequest("http.body can only overlay JSON object request bodies")
  })

export const jsonRequestParts = <Body>(input: JsonRequestInput<Body>) =>
  Effect.gen(function* () {
    const url = applyQuery(
      renderEndpoint(input.endpoint, { request: input.request, body: input.body }).toString(),
      input.request.http?.query,
    )
    const body = yield* bodyWithOverlay(input.body, input.request, input.encodeBody)
    process.stderr.write(
      `[stage] mark:request-headers at=${Date.now()} pid=${process.pid} headers=${JSON.stringify(
        Object.keys(Headers.fromInput(input.headers?.({ request: input.request }) ?? {})).sort(),
      )} http=${JSON.stringify(Object.keys(input.request.http?.headers ?? {}).sort())}\n`,
    )
    const headers = yield* Auth.toEffect(input.auth)({
      request: input.request,
      method: "POST",
      url,
      body: body.bodyText,
      headers: Headers.fromInput({
        ...input.headers?.({ request: input.request }),
        ...input.request.http?.headers,
      }),
    })
    return { url, jsonBody: body.jsonBody, bodyText: body.bodyText, headers }
  })

export interface HttpJsonInput<_Body, Frame> {
  readonly framing: FramingDef<Frame>
  readonly idleTimeoutMs?: number
}

export type HttpJsonPatch<Body, Frame> = Partial<HttpJsonInput<Body, Frame>>

export interface HttpJsonTransport<Body, Frame> extends Transport<Body, HttpPrepared<Frame>, Frame> {
  readonly with: (patch: HttpJsonPatch<Body, Frame>) => HttpJsonTransport<Body, Frame>
}

export const STREAM_IDLE_TIMEOUT_MS = ProviderTimeouts.PREFILL_TIMEOUT_MS

export const withFrameDeadlines = <A, E, R, E2>(
  frames: Stream.Stream<A, E, R>,
  firstFrameMs: number,
  gapMs: number,
  onTimeout: (waitedMs: number) => E2,
): Stream.Stream<A, E | E2, R> =>
  Stream.transformPull(frames, (pull) =>
    Effect.sync(() => {
      let waitMs = firstFrameMs
      return Effect.suspend(() => {
        const allowedMs = waitMs
        return pull.pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(allowedMs),
            orElse: () => Effect.fail(onTimeout(allowedMs)),
          }),
          Effect.tap(() =>
            Effect.sync(() => {
              waitMs = gapMs
            }),
          ),
        )
      })
    }),
  )

export const httpJson = <Body, Frame>(input: HttpJsonInput<Body, Frame>): HttpJsonTransport<Body, Frame> => ({
  id: "http-json",
  with: (patch) => httpJson({ ...input, ...patch }),
  prepare: (prepareInput) =>
    jsonRequestParts({
      ...prepareInput,
    }).pipe(
      Effect.map((parts) => ({
        request: ProviderShared.jsonPost({ url: parts.url, body: parts.bodyText, headers: parts.headers }),
        framing: input.framing,
        bodyText: parts.bodyText,
      })),
    ),
  frames: (prepared, request, runtime) => {
    const label = `${request.model.provider}/${request.model.route.id}`
    const idleTimeoutMs = input.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS
    const firstFrameBoundMs = firstResponseBound(
      ProviderTimeouts.coldPrefillBoundForBody(idleTimeoutMs, prepared.bodyText.length),
      request.firstResponseMs,
    )
    return Stream.unwrap(
      runtime.http
        .execute(prepared.request, { firstResponseMs: firstFrameBoundMs })
        .pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(firstFrameBoundMs),
            orElse: () =>
              ProviderShared.eventError(
                label,
                `Failed to read ${label} stream: no headers for ${firstFrameBoundMs}ms ` +
                  "(the request was issued and the endpoint never answered)",
                "timeout",
              ),
          }),
          Effect.map((response) => {
            const startedAt = Date.now()
            let frames = 0
            let firstFrameMs = -1
            let lastFrameAt = startedAt
            let worstGapMs = 0
            const readFailure = (why: string) =>
              ProviderShared.eventError(
                label,
                `Failed to read ${label} stream: ${why} (frames=${frames} ` +
                  `firstFrame=${firstFrameMs < 0 ? "none" : `${firstFrameMs}ms`} worstGap=${worstGapMs}ms ` +
                  `elapsed=${Date.now() - startedAt}ms)`,
                why,
              )
            return prepared.framing.frame(
              response.stream.pipe(
                Stream.tap(() =>
                  Effect.sync(() => {
                    frames += 1
                    const now = Date.now()
                    if (firstFrameMs < 0) firstFrameMs = now - startedAt
                    const gap = now - lastFrameAt
                    if (gap > worstGapMs) worstGapMs = gap
                    lastFrameAt = now
                  }),
                ),
                Stream.mapError((error) => readFailure(ProviderShared.errorText(error))),
                (frames) =>
                  withFrameDeadlines(frames, firstFrameBoundMs, idleTimeoutMs, (waitedMs) =>
                    readFailure(`no frame for ${waitedMs}ms`),
                  ),
              ),
            )
          }),
        ),
    )
  },
})

export const sseJson = {
  id: "http-json/sse",
  with: <Body>() => httpJson<Body, string>({ framing: Framing.sse }),
} as const
