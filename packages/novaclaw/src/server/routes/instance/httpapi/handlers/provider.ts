import { Config } from "@/config/config"
import { ConfigProviderConnection } from "@novaclaw/core/config/provider-connection"
import { EndpointURL } from "@novaclaw/core/config/endpoint-url"
import { ModelsDev } from "@novaclaw/core/models-dev"
import { ProbeWindow } from "@novaclaw/core/probe-window"
import { ProviderCatalogResult } from "@/provider/catalog-result"
import { Catalog } from "@novaclaw/core/catalog"
import { ModelV2 } from "@novaclaw/core/model"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { ServerLocationServiceMap } from "@/location-service-map"
import { Location } from "@novaclaw/core/location"
import { AbsolutePath } from "@novaclaw/core/schema"
import { InstanceState } from "@/effect/instance-state"

import { Duration, Effect, Layer, Schema } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { HttpBody, HttpClient, HttpClientError, HttpClientRequest } from "effect/unstable/http"
import { EffortAcceptance, acceptedReasoningEffortsFrom, isEgressBlocked, type ReasoningEffort } from "@novaclaw/llm"
import { InstanceHttpApi } from "../api"
import type { ProbePayload } from "../groups/provider"
import { ConfigProviderPreset } from "@novaclaw/core/config/provider-preset"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ProviderCapability } from "@novaclaw/core/provider-capability"
import { ProviderCapabilityStore } from "@novaclaw/core/provider-capability-store"
import { ProviderSession } from "@novaclaw/core/session/runner/provider-session"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { ProviderV2 } from "@novaclaw/core/provider"


export const AIRGAP_BLOCK_PREFIX = "Blocked by airgap — this request never left your computer."

export type ProbeTransport =
  | { readonly kind: "ok"; readonly body: unknown }
  /** The instance's own offline policy refused the host — a DECISION, not an outage. */
  | { readonly kind: "blocked"; readonly status: "error"; readonly host: string; readonly detail: string }
  | { readonly kind: "auth"; readonly status: "auth"; readonly detail: string }
  | { readonly kind: "http"; readonly status: "error"; readonly detail: string }
  | { readonly kind: "unreachable"; readonly status: "unreachable"; readonly detail: string }

function transportDetail(error: unknown): string {
  if (!HttpClientError.isHttpClientError(error)) return String(error)
  const reason = error.reason as { _tag: string; description?: string; cause?: unknown }
  const cause = reason.cause
  const causeText =
    cause instanceof Error
      ? `${cause.message}${cause.cause === undefined ? "" : `: ${String((cause.cause as { message?: unknown })?.message ?? cause.cause)}`}`
      : cause === undefined
        ? undefined
        : String(cause)
  return `${reason._tag}: ${reason.description ?? causeText ?? "no detail"}`
}

export const probeEndpoint = (
  client: HttpClient.HttpClient,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number = ConfigProviderConnection.DEFAULT_DISCOVERY_TIMEOUT_MS,
): Effect.Effect<ProbeTransport> =>
  client.execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers))).pipe(
    Effect.flatMap((response) => {
      if (response.status === 401 || response.status === 403)
        return Effect.succeed<ProbeTransport>({ kind: "auth", status: "auth", detail: `HTTP ${response.status}` })
      if (response.status < 200 || response.status >= 300)
        return Effect.succeed<ProbeTransport>({ kind: "http", status: "error", detail: `HTTP ${response.status}` })
      return response.json.pipe(
        Effect.map((body): ProbeTransport => ({ kind: "ok", body })),
        Effect.orElseSucceed((): ProbeTransport => ({ kind: "ok", body: undefined })),
      )
    }),
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.succeed<ProbeTransport>({
          kind: "unreachable",
          status: "unreachable",
          detail: `No answer within ${Duration.toSeconds(Duration.millis(timeoutMs))} seconds.`,
        }),
    }),
    Effect.catch((error) => {
      const blocked = "cause" in error.reason ? error.reason.cause : undefined
      if (isEgressBlocked(blocked))
        return Effect.succeed<ProbeTransport>({
          kind: "blocked",
          status: "error",
          host: blocked.host,
          detail: `${AIRGAP_BLOCK_PREFIX} ${blocked.reason}`,
        })
      return Effect.succeed<ProbeTransport>({
        kind: "unreachable",
        status: "unreachable",
        detail: transportDetail(error).slice(0, 300),
      })
    }),
  )

export interface DiscoveryAttempt {
  readonly baseURL: string
  readonly transport: ProbeTransport
  readonly discoveryMs: number
}

export type DiscoveryResult =
  | { readonly kind: "invalid"; readonly requestedURL: string }
  | {
      readonly kind: "probed"
      readonly attempts: readonly DiscoveryAttempt[]
      readonly selected: DiscoveryAttempt
    }

export const probeDiscovery = (
  client: HttpClient.HttpClient,
  input: {
    readonly requestedURL: string
    readonly headers: Record<string, string>
    readonly timeoutMs?: number
  },
): Effect.Effect<DiscoveryResult> =>
  Effect.gen(function* () {
    const candidates = EndpointURL.candidates(input.requestedURL)
    if (candidates.length === 0) return { kind: "invalid" as const, requestedURL: input.requestedURL }

    const attempts: DiscoveryAttempt[] = []
    for (const candidate of candidates) {
      const started = Date.now()
      const transport = yield* probeEndpoint(client, `${candidate}models`, input.headers, input.timeoutMs)
      attempts.push({ baseURL: candidate, transport, discoveryMs: Date.now() - started })
      if (transport.kind === "blocked") break
      if (transport.kind === "ok" && EndpointURL.modelListCount(transport.body) > 0) break
    }

    const selected =
      attempts.find((a) => a.transport.kind === "ok" && EndpointURL.modelListCount(a.transport.body) > 0) ??
      attempts.find((a) => a.transport.kind === "auth") ??
      attempts.find((a) => a.transport.kind === "ok") ??
      attempts.find((a) => a.transport.kind === "blocked") ??
      attempts[0]!
    return { kind: "probed" as const, attempts, selected }
  })


export interface ProbeLimits {
  readonly timeout: Duration.Duration
  readonly maxTokens: number
}

export const probeLimits = (connection: ConfigProviderConnection.Info | undefined): ProbeLimits => ({
  timeout: Duration.millis(ConfigProviderConnection.capabilityProbeTimeoutMs(connection)),
  maxTokens: ConfigProviderConnection.capabilityProbeMaxTokens(connection),
})


let seenFingerprint: string | undefined

const capabilityAsk = (
  client: HttpClient.HttpClient,
  input: {
    baseURL: string
    path: string
    headers: Record<string, string>
    body: Record<string, unknown>
    timeout: Duration.Duration
  },
): Effect.Effect<ProviderCapability.Response> =>
  client
    .execute(
      HttpClientRequest.post(`${input.baseURL.replace(/\/+$/, "")}/${input.path}`, {
        headers: new Headers({ ...input.headers, "content-type": "application/json" }),
        body: HttpBody.jsonUnsafe(input.body),
      }),
    )
    .pipe(
      Effect.flatMap((response) =>
        response.status < 200 || response.status >= 300
          ? response.text.pipe(
              Effect.map((body): ProviderCapability.Response => ({ kind: "http", status: response.status, body })),
              Effect.catch(() =>
                Effect.succeed<ProviderCapability.Response>({ kind: "http", status: response.status, body: "" }),
              ),
            )
          : response.json.pipe(
              Effect.map((payload): ProviderCapability.Response => {
                const reported = (payload as { system_fingerprint?: unknown } | null)?.system_fingerprint
                if (typeof reported === "string" && reported.length > 0) seenFingerprint ??= reported
                return { kind: "body", payload }
              }),
              Effect.catch(() =>
                Effect.succeed<ProviderCapability.Response>({
                  kind: "http",
                  status: response.status,
                  body: "The endpoint answered 2xx with a body that is not JSON.",
                }),
              ),
            ),
      ),
      Effect.timeoutOrElse({
        duration: input.timeout,
        orElse: () =>
          Effect.succeed<ProviderCapability.Response>({
            kind: "transport",
            detail: `no answer within ${Duration.toSeconds(input.timeout)}s`,
          }),
      }),
      Effect.catch((error) =>
        Effect.succeed<ProviderCapability.Response>({
          kind: "transport",
          detail: transportDetail(error).slice(0, 200),
        }),
      ),
    )

const budgetFault = (wire: ProviderCapability.Wire, payload: unknown): ProviderCapability.Outcome | undefined =>
  wire.exhausted(payload) && wire.text(payload).trim().length === 0
    ? {
        kind: "unknown",
        fault: "budget",
        detail: "The model spent the probe's whole token budget without answering — often a reasoning pass.",
      }
    : undefined

const malformed = (): ProviderCapability.Outcome => ({
  kind: "unknown",
  fault: "malformed",
  detail: "The response did not match this endpoint's expected response shape.",
})

export type ProbeWire = keyof typeof ProviderCapability.WIRES

const WIRE_FOR_CHANNEL: Readonly<Record<ConfigProviderPreset.ApiChannel, ProbeWire>> = {
  "@ai-sdk/openai-compatible": "openai-chat",
  "@ai-sdk/openai": "openai-responses",
  "@ai-sdk/anthropic": "anthropic-messages",
}

export const probeCapabilities = (
  client: HttpClient.HttpClient,
  input: {
    baseURL: string
    modelID: string
    wire: ProbeWire
    headers: Record<string, string>
    chat: ProviderCapability.Outcome
    limits?: ProbeLimits
  },
): Effect.Effect<ProviderCapability.Report & { readonly servedBy?: string }> =>
  Effect.gen(function* () {
    seenFingerprint = undefined
    const skip = (why: string) =>
      ProviderCapability.report({
        chat: input.chat,
        json: ProviderCapability.notAttempted(why),
        "native-tools": ProviderCapability.notAttempted(why),
        "text-tools": ProviderCapability.notAttempted(why),
      })
    if (input.chat.kind !== "supported") return skip("the endpoint did not return a plain completion")

    const spec = ProviderCapability.WIRES[input.wire]
    const limits = input.limits ?? probeLimits(undefined)
    const base = spec.base(input.modelID, limits.maxTokens)
    const ask = (body: Record<string, unknown>) =>
      capabilityAsk(client, { ...input, path: spec.path, body, timeout: limits.timeout })

    const json =
      spec.jsonMode === undefined
        ?
          ProviderCapability.notAttempted(`the ${spec.path} wire has no response-format parameter to ask with`)
        : ProviderCapability.outcomeOf(
            yield* ask({
              ...base,
              ...spec.jsonMode.request,
              ...spec.ask('Reply with only this JSON object: {"ok":true}'),
            }),
            {
              parameter: spec.jsonMode.parameter,
              read: (payload) => {
                if (!spec.answered(payload)) return malformed()
                const spent = budgetFault(spec, payload)
                if (spent) return spent
                try {
                  JSON.parse(spec.text(payload))
                  return { kind: "supported" }
                } catch {
                  return {
                    kind: "unsupported",
                    detail: "The endpoint accepted a JSON response format and answered prose.",
                  }
                }
              },
            },
          )

    const nativeTools = ProviderCapability.outcomeOf(
      yield* ask({
        ...base,
        ...spec.offerCaptureTool(),
        ...spec.ask(`Call ${ProviderCapability.CAPTURE_TOOL.name} once with all three arguments filled in.`),
      }),
      {
        parameter: spec.toolsParameter,
        read: (payload) => {
          if (!spec.answered(payload)) return malformed()
          const call = spec.toolCall(payload)
          if (call === undefined) {
            const spent = budgetFault(spec, payload)
            if (spent) return spent
          }
          return ProviderCapability.readToolCall(call, [ProviderCapability.CAPTURE_TOOL.name])
        },
      },
    )

    const textTools = ProviderCapability.outcomeOf(
      yield* ask({ ...base, ...spec.ask(ProviderCapability.TEXT_TOOL_PROMPT) }),
      {
        read: (payload) => {
          if (!spec.answered(payload)) return malformed()
          const spent = budgetFault(spec, payload)
          if (spent) return spent
          return ProviderCapability.readToolCall(
            ProviderCapability.recoverTextToolCall(spec.text(payload), [ProviderCapability.CAPTURE_TOOL.name]),
            [ProviderCapability.CAPTURE_TOOL.name],
          )
        },
      },
    )

    return {
      ...ProviderCapability.report({ chat: input.chat, json, "native-tools": nativeTools, "text-tools": textTools }),
      ...(seenFingerprint === undefined ? {} : { servedBy: seenFingerprint }),
    }
  })

type CompletionProbe =
  | { readonly kind: "ok"; readonly latencyMs: number }
  | {
      readonly kind: "failed"
      readonly latencyMs: number
      readonly status: "auth" | "unreachable" | "error"
      readonly httpStatus?: number
      readonly detail: string
    }

export interface ProbeTarget {
  readonly baseURL: string | undefined
  readonly apiKey: string | undefined
  readonly authStyle: "bearer" | "anthropic"
  readonly wire: ProbeWire
  readonly authHeaders: Record<string, string>
}

export const probeTarget = (input: {
  readonly entry:
    | {
        readonly api?: {
          readonly settings?: Record<string, unknown>
          readonly url?: string
          readonly type?: string
          readonly package?: string
        }
        readonly request?: { readonly body?: Record<string, unknown> }
      }
    | undefined
  readonly savedModel:
    | {
        readonly api?: { readonly type?: string; readonly package?: string }
        readonly apiKey?: string
      }
    | undefined
  readonly catalogApi?: string
  readonly payload?: {
    readonly baseURL?: string
    readonly apiKey?: string
    readonly authStyle?: "bearer" | "anthropic"
  }
}): ProbeTarget => {
  const options = {
    ...(input.entry?.api?.settings ?? {}),
    ...(input.entry?.request?.body ?? {}),
    ...(input.entry?.api?.url ? { baseURL: input.entry.api.url } : {}),
  } as Record<string, unknown>
  const baseURL =
    input.payload?.baseURL ??
    (typeof options.baseURL === "string" ? options.baseURL : undefined) ??
    input.catalogApi
  const apiKey =
    (input.payload?.apiKey !== undefined && input.payload.apiKey.length > 0 ? input.payload.apiKey : undefined) ??
    (input.savedModel?.apiKey !== undefined && input.savedModel.apiKey.length > 0
      ? input.savedModel.apiKey
      : undefined) ??
    (typeof options.apiKey === "string" && options.apiKey.length > 0 ? options.apiKey : undefined)
  const savedPackage = input.savedModel?.api?.type === "aisdk" ? input.savedModel.api.package : undefined
  const entryPackage = input.entry?.api?.type === "aisdk" ? input.entry.api.package : undefined
  const channel = savedPackage ?? entryPackage
  const authStyle = channel === "@ai-sdk/anthropic" ? "anthropic" : (input.payload?.authStyle ?? "bearer")
  const wire: ProbeWire =
    channel !== undefined && channel in WIRE_FOR_CHANNEL
      ? WIRE_FOR_CHANNEL[channel as ConfigProviderPreset.ApiChannel]
      : authStyle === "anthropic"
        ? "anthropic-messages"
        : "openai-chat"
  const authHeaders: Record<string, string> = apiKey
    ? authStyle === "anthropic"
      ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
      : { authorization: `Bearer ${apiKey}` }
    : authStyle === "anthropic"
      ? { "anthropic-version": "2023-06-01" }
      : {}
  return { baseURL, apiKey, authStyle, wire, authHeaders }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined

const said = (value: unknown): boolean => typeof value === "string" && value.trim() !== ""

const counted = (usage: unknown, ...fields: string[]): boolean =>
  fields.some((field) => {
    const tokens = record(usage)?.[field]
    return typeof tokens === "number" && tokens > 0
  })

export const generatedTokens = (wire: ProbeWire, value: unknown): boolean => {
  const body = record(value)
  if (body === undefined) return false
  if (wire === "anthropic-messages") {
    const content = Array.isArray(body.content) ? body.content : []
    return (
      body.stop_reason === "max_tokens" ||
      counted(body.usage, "output_tokens") ||
      content.some((part) => said(record(part)?.text) || said(record(part)?.thinking) || record(part)?.type === "tool_use")
    )
  }
  if (wire === "openai-responses") {
    const output = Array.isArray(body.output) ? body.output : []
    const incomplete = record(body.incomplete_details)?.reason
    return (
      (body.status === "incomplete" && incomplete !== "content_filter") ||
      counted(body.usage, "output_tokens") ||
      output.some((item) => {
        const entry = record(item)
        if (entry?.type === "function_call") return true
        const parts = Array.isArray(entry?.content) ? entry.content : Array.isArray(entry?.summary) ? entry.summary : []
        return parts.some((part) => said(record(part)?.text))
      })
    )
  }
  const choices = Array.isArray(body.choices) ? body.choices : []
  return (
    counted(body.usage, "completion_tokens") ||
    choices.some((choice) => {
      const entry = record(choice)
      const message = record(entry?.message)
      return (
        entry?.finish_reason === "length" ||
        said(message?.content) ||
        said(message?.reasoning_content) ||
        said(message?.reasoning) ||
        (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0)
      )
    })
  )
}

export const probeCompletion = (
  client: HttpClient.HttpClient,
  input: {
    baseURL: string
    modelID: string
    wire: ProbeWire
    headers: Record<string, string>
    timeoutMs?: number
  },
): Effect.Effect<CompletionProbe> => {
  const timeoutMs = input.timeoutMs ?? ConfigProviderConnection.DEFAULT_COMPLETION_TIMEOUT_MS
  const path =
    input.wire === "anthropic-messages"
      ? "messages"
      : input.wire === "openai-responses"
        ? "responses"
        : "chat/completions"
  const url = `${input.baseURL.replace(/\/+$/, "")}/${path}`
  const body =
    input.wire === "anthropic-messages"
      ? { model: input.modelID, messages: [{ role: "user", content: "Reply OK" }], max_tokens: 1, stream: false }
      : input.wire === "openai-responses"
        ? {
            model: input.modelID,
            input: [{ role: "user", content: [{ type: "input_text", text: "Reply OK" }] }],
            max_output_tokens: 16,
            stream: false,
          }
        : {
            model: input.modelID,
            messages: [{ role: "user", content: "Reply OK" }],
            max_tokens: 1,
            temperature: 0,
            stream: false,
          }
  const started = Date.now()
  return client
    .execute(
      HttpClientRequest.post(url, {
        headers: new Headers({ ...input.headers, "content-type": "application/json" }),
        body: HttpBody.jsonUnsafe(body),
      }),
    )
    .pipe(
      Effect.flatMap((response) => {
        const latencyMs = Date.now() - started
        if (response.status === 401 || response.status === 403)
          return Effect.succeed<CompletionProbe>({
            kind: "failed",
            status: "auth",
            httpStatus: response.status,
            latencyMs,
            detail: `Generation rejected the credentials (HTTP ${response.status}).`,
          })
        if (response.status < 200 || response.status >= 300)
          return response.text.pipe(
            Effect.map(
              (text): CompletionProbe => ({
                kind: "failed",
                status: "error",
                httpStatus: response.status,
                latencyMs,
                detail: `Generation returned HTTP ${response.status}${text ? `: ${text.slice(0, 240)}` : ""}`,
              }),
            ),
          )
        return response.json.pipe(
          Effect.map((value): CompletionProbe => {
            const valid =
              input.wire === "anthropic-messages"
                ? typeof value === "object" && value !== null && Array.isArray((value as { content?: unknown }).content)
                : input.wire === "openai-responses"
                  ? typeof value === "object" && value !== null && Array.isArray((value as { output?: unknown }).output)
                  : typeof value === "object" &&
                    value !== null &&
                    Array.isArray((value as { choices?: unknown }).choices)
            if (!valid)
              return {
                kind: "failed",
                status: "error",
                latencyMs,
                detail: "Generation answered, but its JSON did not match this endpoint's response format.",
              }
            if (!generatedTokens(input.wire, value))
              return {
                kind: "failed",
                status: "error",
                latencyMs,
                detail: "Generation answered, but produced no tokens.",
              }
            return { kind: "ok", latencyMs }
          }),
          Effect.catch(() =>
            Effect.succeed<CompletionProbe>({
              kind: "failed",
              status: "error",
              latencyMs,
              detail: "Generation answered with invalid JSON.",
            }),
          ),
        )
      }),
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () =>
          Effect.succeed<CompletionProbe>({
            kind: "failed",
            status: "unreachable",
            latencyMs: Date.now() - started,
            detail:
              `The model accepted discovery but did not generate within ` +
              `${Duration.toSeconds(Duration.millis(timeoutMs))} seconds. It may be loading or overloaded; ` +
              `try again, or raise provider_connection.completion_timeout_ms.`,
          }),
      }),
      Effect.catch((error) =>
        Effect.succeed<CompletionProbe>({
          kind: "failed",
          status: "unreachable",
          latencyMs: Date.now() - started,
          detail: `Discovery worked, but generation could not connect: ${transportDetail(error).slice(0, 240)}`,
        }),
      ),
    )
}

export const probeCompletionWithAffinity = (
  client: HttpClient.HttpClient,
  input: {
    baseURL: string
    modelID: string
    wire: ProbeWire
    headers: Record<string, string>
    settings: Pick<SettingsConfigStore.Interface, "all" | "set">
    timeoutMs?: number
  },
): Effect.Effect<{
  readonly probe: CompletionProbe
  readonly attempts: number
  readonly latencyMs: number
  readonly header: string | undefined
}> =>
  Effect.gen(function* () {
    const withAffinity = (header: string | undefined) => ({
      ...input.headers,
      ...(ProviderSession.headersFor({ header, sessionID: undefined }) ?? {}),
    })
    const attempt = (header: string | undefined) =>
      probeCompletion(client, {
        baseURL: input.baseURL,
        modelID: input.modelID,
        wire: input.wire,
        headers: withAffinity(header),
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      })
    const stored = yield* ProviderSession.storedAffinityHeader(input.settings, input.baseURL)
    const first = yield* attempt(stored)
    const unchanged = { probe: first, attempts: 1, latencyMs: first.latencyMs, header: stored }
    if (
      first.kind !== "failed" ||
      !ProviderSession.rejectsMissingSession(first.detail) ||
      ProviderSession.isAffinityKnown(input.baseURL)
    )
      return unchanged
    const learned = ProviderSession.requiredHeaderFrom(first.detail) ?? ProviderSession.FALLBACK_AFFINITY_HEADER
    if (learned === stored) return unchanged
    ProviderSession.rememberAffinity(input.baseURL, learned)
    yield* ProviderSession.persistAffinityHeader(input.settings, input.baseURL, learned)
    const second = yield* attempt(learned)
    return { probe: second, attempts: 2, latencyMs: first.latencyMs + second.latencyMs, header: learned }
  })

const PACKAGE_FOR_WIRE: Readonly<Record<ProbeWire, ConfigProviderPreset.ApiChannel>> = {
  "openai-chat": "@ai-sdk/openai-compatible",
  "openai-responses": "@ai-sdk/openai",
  "anthropic-messages": "@ai-sdk/anthropic",
}

export const probeCompletionLearningWire = (
  client: HttpClient.HttpClient,
  input: {
    baseURL: string
    modelID: string
    wire: ProbeWire
    headers: Record<string, string>
    settings: Pick<SettingsConfigStore.Interface, "all" | "set">
    timeoutMs?: number
    learn: boolean
  },
): Effect.Effect<{
  readonly probe: CompletionProbe
  readonly attempts: number
  readonly latencyMs: number
  readonly wire: ProbeWire
  readonly learned?: ConfigProviderPreset.ApiChannel
}> =>
  Effect.gen(function* () {
    const attempt = (wire: ProbeWire) =>
      probeCompletionWithAffinity(client, {
        baseURL: input.baseURL,
        modelID: input.modelID,
        wire,
        headers: input.headers,
        settings: input.settings,
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      })
    const first = yield* attempt(input.wire)
    const unchanged = { probe: first.probe, attempts: first.attempts, latencyMs: first.latencyMs, wire: input.wire }
    if (first.probe.kind !== "failed" || first.probe.status !== "error" || !input.learn) return unchanged
    const others = (Object.keys(PACKAGE_FOR_WIRE) as ProbeWire[]).filter((candidate) => candidate !== input.wire)
    let attempts = first.attempts
    let latencyMs = first.latencyMs
    for (const candidate of others) {
      const next = yield* attempt(candidate)
      attempts += next.attempts
      latencyMs += next.latencyMs
      if (next.probe.kind === "ok")
        return { probe: next.probe, attempts, latencyMs, wire: candidate, learned: PACKAGE_FOR_WIRE[candidate] }
    }
    return { probe: first.probe, attempts, latencyMs, wire: input.wire }
  })

export const probeAcceptedReasoningEfforts = (
  client: HttpClient.HttpClient,
  input: {
    baseURL: string
    modelID: string
    wire: ProbeWire
    headers: Record<string, string>
    timeoutMs?: number
  },
): Effect.Effect<readonly ReasoningEffort[] | undefined> => {
  const path =
    input.wire === "anthropic-messages"
      ? "messages"
      : input.wire === "openai-responses"
        ? "responses"
        : "chat/completions"
  const url = `${input.baseURL.replace(/\/+$/, "")}/${path}`
  const body =
    input.wire === "openai-responses"
      ? {
          model: input.modelID,
          input: [{ role: "user", content: [{ type: "input_text", text: "Reply OK" }] }],
          reasoning: { effort: "none" },
          max_output_tokens: 16,
          stream: false,
        }
      : input.wire === "openai-chat"
        ? {
            model: input.modelID,
            messages: [{ role: "user", content: "Reply OK" }],
            reasoning_effort: "none",
            max_tokens: 1,
            temperature: 0,
            stream: false,
          }
        :
          undefined
  if (body === undefined) return Effect.succeed(undefined)
  return client
    .execute(
      HttpClientRequest.post(url, {
        headers: new Headers({ ...input.headers, "content-type": "application/json" }),
        body: HttpBody.jsonUnsafe(body),
      }),
    )
    .pipe(
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed<readonly ReasoningEffort[] | undefined>(undefined)
          : response.text.pipe(Effect.map((text) => acceptedReasoningEffortsFrom(text, "none"))),
      ),
      Effect.orElseSucceed(() => undefined),
      Effect.timeoutOrElse({
        duration: Duration.millis(input.timeoutMs ?? ConfigProviderConnection.DEFAULT_COMPLETION_TIMEOUT_MS),
        orElse: () => Effect.succeed(undefined),
      }),
    )
}

export function modelContextWindow(model: Record<string, unknown>): number | undefined {
  const direct = positiveInteger(
    model.max_model_len ?? model.context_length ?? model.max_context_length ?? model.context_window,
  )
  if (direct !== undefined) return direct
  const meta = model.meta
  if (typeof meta !== "object" || meta === null) return undefined
  return positiveInteger((meta as Record<string, unknown>).n_ctx)
}

export function modelOutputLimit(model: Record<string, unknown>): number | undefined {
  return positiveInteger(
    model.max_completion_tokens ?? model.max_output_tokens ?? model.output_token_limit ?? model.outputTokenLimit,
  )
}

export function discoveredModelLimits(
  models: ReadonlyArray<Record<string, unknown>>,
): Record<string, { context?: number; output?: number }> {
  return Object.fromEntries(
    models.flatMap((model) => {
      if (typeof model.id !== "string") return []
      const context = modelContextWindow(model)
      const output = modelOutputLimit(model)
      if (context === undefined && output === undefined) return []
      return [
        [model.id, { ...(context === undefined ? {} : { context }), ...(output === undefined ? {} : { output }) }],
      ]
    }),
  )
}

export function sharedContextWindow(models: ReadonlyArray<Record<string, unknown>>): number | undefined {
  if (models.length === 0) return undefined
  const windows = models.map(modelContextWindow)
  const first = windows[0]
  return first !== undefined && windows.every((window) => window === first) ? first : undefined
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return undefined
  return value
}

export const providerHandlers = HttpApiBuilder.group(InstanceHttpApi, "provider", (handlers) =>
  Effect.gen(function* () {
    const cfg = yield* Config.Service
    const locations = yield* LocationServiceMap.Service
    const http = yield* HttpClient.HttpClient
    const capabilityStore = yield* ProviderCapabilityStore.Service

    const list = Effect.fn("ProviderHttpApi.list")(function* () {
      const directory = (yield* InstanceState.context).directory
      return yield* ProviderCatalogResult.listCatalog.pipe(
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
      )
    })

    const presets = Effect.fn("ProviderHttpApi.presets")(function* () {
      const config = yield* cfg.get()
      return ConfigProviderPreset.effective(config.provider_presets)
    })

    const probe = Effect.fn("ProviderHttpApi.probe")(function* (ctx: {
      params: { providerID: ProviderV2.ID }
      payload: ProbePayload
    }) {
      const directory = (yield* InstanceState.context).directory
      const scope = locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))
      const entry = yield* Catalog.Service.use((c) => c.provider.get(ctx.params.providerID)).pipe(
        Effect.provide(scope),
        Effect.orElseSucceed(() => undefined),
      )
      const savedModel = ctx.payload.modelID
        ? yield* Catalog.Service.use((c) =>
            c.model.get(ctx.params.providerID, ModelV2.ID.make(ctx.payload.modelID!)),
          ).pipe(
            Effect.provide(scope),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined
      const catalog: Record<string, { api?: string }> = yield* ModelsDev.Service.use((s) => s.get()).pipe(
        Effect.orElseSucceed(() => ({})),
      )
      const target = probeTarget({
        entry,
        savedModel,
        catalogApi: catalog[ctx.params.providerID]?.api,
        payload: ctx.payload,
      })
      const requestedURL = target.baseURL
      if (!requestedURL)
        return {
          status: "no-url" as const,
          detail: "Add the server address for this provider (for example http://localhost:8000/v1), then test again.",
        }
      const authStyle = target.authStyle
      const wire: ProbeWire = target.wire
      const authHeaders = target.authHeaders
      const connection = (yield* cfg.get()).provider_connection
      const settings = yield* SettingsConfigStore.Service
      const started = Date.now()

      const discovery = yield* probeDiscovery(http, {
        requestedURL,
        headers: authHeaders,
        timeoutMs: ConfigProviderConnection.discoveryTimeoutMs(connection),
      })
      if (discovery.kind === "invalid")
        return {
          status: "error" as const,
          latencyMs: Date.now() - started,
          detail: `"${requestedURL}" is not a web address. Enter the server address, for example http://localhost:8000/v1.`,
        }
      const baseURL = discovery.selected.baseURL
      const transport = discovery.selected.transport
      const latencyMs = Date.now() - started
      if (transport.kind !== "ok") return { status: transport.status, latencyMs, baseURL, detail: transport.detail }
      const body = transport.body
      const data =
        typeof body === "object" && body !== null && Array.isArray((body as { data?: unknown }).data)
          ? ((body as { data: unknown[] }).data as Array<Record<string, unknown>>)
          : []
      const listed = data
        .filter((item): item is Record<string, unknown> & { id: string } => typeof item.id === "string")
        .slice(0, 50)
      const models = listed.map((item) => item.id)
      const limits = discoveredModelLimits(listed)
      const found = ctx.payload.modelID ? data.find((item) => item.id === ctx.payload.modelID) : undefined
      const configuredIDUnlisted = ctx.payload.modelID !== undefined && !found
      const window = found ? modelContextWindow(found) : sharedContextWindow(data)
      let completionLatencyMs: number | undefined
      let completionAttempts: number | undefined
      let effectiveWire = wire
      let learnedPackage: ConfigProviderPreset.ApiChannel | undefined
      let learnedEffort: ReasoningEffort | undefined
      if (ctx.payload.modelID) {
        const wireModelID = ModelV2.ID.make(savedModel?.api?.id ?? ctx.payload.modelID)
        const completion = yield* probeCompletionLearningWire(http, {
          baseURL,
          modelID: wireModelID,
          wire,
          headers: authHeaders,
          settings,
          timeoutMs: ConfigProviderConnection.completionTimeoutMs(connection),
          learn: ctx.payload.baseURL === undefined,
        })
        completionAttempts = completion.attempts
        completionLatencyMs = completion.latencyMs
        effectiveWire = completion.wire
        learnedPackage = completion.learned
        if (learnedPackage !== undefined)
          yield* ConfigStoreWrite.apply(
            Schema.decodeUnknownSync(ConfigV2.Info)({
              models: {
                [ctx.payload.modelID]: {
                  url: baseURL,
                  api: { id: wireModelID, type: "aisdk" as const, package: learnedPackage },
                },
              },
            }),
            { writer: "instance" },
          ).pipe(Effect.ignore)
        if (completion.probe.kind === "failed")
          return {
            status: completion.probe.status,
            latencyMs: Date.now() - started,
            baseURL,
            discoveryLatencyMs: latencyMs,
            completionLatencyMs,
            completionAttempts,
            completed: false,
            models,
            ...(Object.keys(limits).length === 0 ? {} : { limits }),
            ...(window === undefined ? {} : { window }),
            detail: `Model discovery is healthy. ${completion.probe.detail}`,
            ...(configuredIDUnlisted
              ? {
                  detail: `The configured id "${ctx.payload.modelID}" is not advertised by /models. Generation also failed: ${completion.probe.detail}`,
                }
              : {}),
          }
        if (ctx.payload.baseURL === undefined && entry?.api !== undefined && baseURL !== requestedURL) {
          const refused = yield* ConfigStoreWrite.apply(
            Schema.decodeUnknownSync(ConfigV2.Info)({
              models: {
                [ctx.payload.modelID!]: { url: baseURL, api: { ...entry.api, url: baseURL } },
              },
            }),
            { writer: "instance" },
          ).pipe(
            Effect.as(undefined),
            Effect.catchTag("ConfigStoreWrite.ConfigWriteRefused", (error) => Effect.succeed(error)),
          )
          if (refused !== undefined)
            return {
              status: "error" as const,
              latencyMs: Date.now() - started,
              baseURL,
              discoveryLatencyMs: latencyMs,
              completionLatencyMs,
              completionAttempts,
              completed: true,
              models,
              ...(Object.keys(limits).length === 0 ? {} : { limits }),
              ...(window === undefined ? {} : { window }),
              detail: `Model generation is healthy, but NovaClaw could not save its corrected server address: ${refused.message}`,
            }
        }
        if (ctx.payload.baseURL === undefined)
          yield* settings.update("provider_recovery", (current) =>
            ProviderRecovery.probeAnswered(
              ProviderRecovery.decode(current),
              { providerID: ctx.params.providerID, id: ctx.payload.modelID! },
              Date.now(),
            ),
          )
        if (ctx.payload.baseURL === undefined) {
          const affinity = yield* ProviderSession.storedAffinityHeader(settings, baseURL)
          const modelKey = ModelV2.ID.make(savedModel?.api?.id ?? ctx.payload.modelID)
          const accepted = yield* probeAcceptedReasoningEfforts(http, {
            baseURL,
            modelID: modelKey,
            wire: effectiveWire,
            headers: {
              ...authHeaders,
              ...(ProviderSession.headersFor({ header: affinity, sessionID: undefined }) ?? {}),
            },
            timeoutMs: ConfigProviderConnection.completionTimeoutMs(connection),
          })
          if (accepted !== undefined && !accepted.includes("none")) {
            const all: Record<string, unknown> = yield* settings.all().pipe(Effect.orElseSucceed(() => ({})))
            const current = all["provider_reasoning_efforts"]
            const rows = typeof current === "object" && current !== null ? (current as Record<string, unknown>) : {}
            yield* settings
              .set("provider_reasoning_efforts", { ...rows, [`${ctx.params.providerID}/${modelKey}`]: [...accepted] })
              .pipe(Effect.ignore)
            learnedEffort = EffortAcceptance.fit(
              { provider: ctx.params.providerID, id: modelKey, compatibility: { reasoningEfforts: accepted } },
              "none",
            )
          }
        }
      }
      let capabilities: (ProviderCapability.Report & { readonly servedBy?: string }) | undefined
      if (ctx.payload.capabilities === true && ctx.payload.modelID) {
        const wireModel = savedModel?.api?.id ?? ctx.payload.modelID
        const affinity = yield* ProviderSession.storedAffinityHeader(settings, baseURL)
        capabilities = yield* probeCapabilities(http, {
          baseURL,
          modelID: wireModel,
          wire: effectiveWire,
          headers: {
            ...authHeaders,
            ...(ProviderSession.headersFor({ header: affinity, sessionID: undefined }) ?? {}),
          },
          chat: { kind: "supported" },
          limits: probeLimits(connection),
        })
        if (ctx.payload.baseURL === undefined)
          yield* capabilityStore
            .put(ctx.params.providerID, ctx.payload.modelID, {
              choice: capabilities.choice,
              rationale: capabilities.rationale,
              measuredAt: Date.now(),
              endpoint: baseURL,
              ...(capabilities.servedBy === undefined ? {} : { servedBy: capabilities.servedBy }),
              fingerprint: ProviderCapability.fingerprint({
                endpoint: baseURL,
                model: wireModel,
                protocol: effectiveWire,
              }),
            })
            // A store that will not write must not fail the probe: the user asked what this endpoint
            // can do, and they get that answer either way. The cost of the failure is that the next
            // turn re-measures, which is the behaviour before this store existed.
            .pipe(Effect.catchCause(() => Effect.void))
      }
      if (window !== undefined && ctx.payload.modelID !== undefined && ctx.payload.baseURL === undefined)
        ProbeWindow.remember(ctx.params.providerID, ctx.payload.modelID, window)
      const detail = [
        learnedPackage === undefined ? undefined : `Switched this model's API to ${learnedPackage}.`,
        learnedEffort === undefined
          ? undefined
          : `No-thinking requests will use reasoning effort "${learnedEffort}" — this endpoint rejects "none".`,
        configuredIDUnlisted
          ? `Generation succeeded with configured id "${ctx.payload.modelID}", although /models advertises ${models.length ? models.map((id) => `"${id}"`).join(", ") : "no model ids"}. The server is accepting an alias.`
          : undefined,
      ]
        .filter((note): note is string => note !== undefined)
        .join(" ")
      return {
        status: "ok" as const,
        latencyMs: Date.now() - started,
        baseURL,
        discoveryLatencyMs: latencyMs,
        ...(completionLatencyMs === undefined ? {} : { completionLatencyMs }),
        ...(completionAttempts === undefined ? {} : { completionAttempts }),
        ...(ctx.payload.modelID === undefined ? {} : { completed: true }),
        ...(capabilities === undefined
          ? {}
          : {
              capabilities: {
                choice: capabilities.choice,
                rationale: capabilities.rationale,
                outcomes: Object.fromEntries(
                  Object.entries(capabilities.outcomes).map(([name, outcome]) => [
                    name,
                    {
                      kind: outcome.kind,
                      ...(outcome.kind === "unknown" ? { fault: outcome.fault } : {}),
                      ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
                    },
                  ]),
                ),
              },
            }),
        ...(detail === "" ? {} : { detail }),
        models,
        ...(Object.keys(limits).length === 0 ? {} : { limits }),
        ...(window === undefined ? {} : { window }),
      }
    })

    return handlers.handle("list", list).handle("probe", probe).handle("presets", presets)
  }),
).pipe(Layer.provide(ServerLocationServiceMap.layer))
