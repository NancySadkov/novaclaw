export * as PromptEstimate from "./prompt-estimate"

import { mergeHttpOptions, SystemPart, type LLMRequest, type Usage } from "@novaclaw/llm"
import type { SessionMessage } from "@novaclaw/schema/session-message"
import { OldContext } from "../old-context"
import { Hash } from "../../util/hash"
import { Token } from "../../util/token"
import { PromptCalibration } from "./prompt-calibration"

type RequestShape = Pick<LLMRequest, "model" | "system" | "messages" | "tools" | "toolChannel" | "http">

export interface Scope {
  readonly sessionID: SessionMessage.PromptAnchor["sessionID"]
  readonly contextEpoch: number
  readonly providerID: string
  readonly modelID: string
  readonly variant?: string
  readonly serverKey: string
  readonly routeID: string
  readonly protocolID: string
  readonly servedBy?: string
  readonly controllerKey: string
}

export type Fallback =
  | "none"
  | "unavailable"
  | "session-changed"
  | "epoch-changed"
  | "provider-changed"
  | "model-changed"
  | "server-changed"
  | "route-changed"
  | "protocol-changed"
  | "serving-process-changed"
  | "controller-changed"
  | "shape-changed"
  | "invalid"
  | "unsupported"

export interface Result {
  readonly heuristicTokens: number
  readonly estimatedTokens: number
  readonly correctionTokens: number
  readonly marginTokens: number
  readonly deltaTokens: number
  readonly growth: number
  readonly confidence: "whole" | "anchored" | "low"
  readonly fallback: Fallback
  readonly anchorReportedTokens: number
  readonly anchorHeuristicTokens: number
}

export const MIN_RESPONSE_RESERVE = 2_048

export interface Capacity {
  readonly contextTokens: number
  readonly responseReserveTokens: number
  readonly prefixCacheRetentionTokens?: number
  readonly promptCeilingTokens: number
}

const positiveInt = (value: number | undefined): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value > 0

const nonNegativeInt = (value: number | undefined): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0

const tokenCount = (value: number | undefined): number => {
  if (value === Number.POSITIVE_INFINITY) return Number.MAX_SAFE_INTEGER
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value))
}

export const capacity = (input: {
  readonly contextTokens: number
  readonly minimumResponseReserveTokens?: number
  readonly prefixCacheRetentionTokens?: number
}): Capacity => {
  const contextTokens = tokenCount(input.contextTokens)
  const responseReserveTokens = Math.min(
    Math.floor(contextTokens / 4),
    Math.max(MIN_RESPONSE_RESERVE, tokenCount(input.minimumResponseReserveTokens)),
  )
  const prefixCacheRetentionTokens = positiveInt(input.prefixCacheRetentionTokens)
    ? input.prefixCacheRetentionTokens
    : undefined
  return {
    contextTokens,
    responseReserveTokens,
    ...(prefixCacheRetentionTokens === undefined ? {} : { prefixCacheRetentionTokens }),
    promptCeilingTokens: Math.max(0, contextTokens - responseReserveTokens),
  }
}

export const dispatchCeiling = (contextTokens: number, outputTokens: number): number =>
  Math.max(0, tokenCount(contextTokens) - tokenCount(outputTokens))

export const replyReserve = (input: {
  readonly contextTokens: number
  readonly promptTokens: number
  readonly marginTokens?: number
  readonly declaredOutputTokens: number
}): number => {
  const declared = Math.max(0, Math.trunc(input.declaredOutputTokens) || 0)
  if (declared === 0) return 0
  const answerFloorTokens = capacity({ contextTokens: input.contextTokens }).responseReserveTokens
  const unclaimedTokens = tokenCount(input.contextTokens) - tokenCount(input.promptTokens)
  const answerRoomTokens = unclaimedTokens - tokenCount(input.marginTokens)
  return Math.min(declared, Math.max(answerFloorTokens, answerRoomTokens))
}

export const withMargin = (estimate: Pick<Result, "estimatedTokens" | "marginTokens">): number => {
  const total = tokenCount(estimate.estimatedTokens) + tokenCount(estimate.marginTokens)
  return Math.min(Number.MAX_SAFE_INTEGER, total)
}

export const whole = (request: RequestShape, imagePatchPixels?: number): number =>
  Token.estimateStructured(
    { system: request.system, messages: request.messages, tools: request.tools },
    imagePatchPixels,
  )

export const reportedPromptTokens = (usage: Usage | undefined): number | undefined => {
  if (usage === undefined) return undefined
  const parts = [usage.nonCachedInputTokens, usage.cacheReadInputTokens, usage.cacheWriteInputTokens]
  const complete = parts.every(nonNegativeInt)
  const sum = complete ? parts.reduce<number>((total, value) => total + value!, 0) : undefined
  if (positiveInt(usage.inputTokens)) {
    if (sum !== undefined && sum !== usage.inputTokens) return undefined
    return usage.inputTokens
  }
  return positiveInt(sum) ? sum : undefined
}

const TEMPLATE_BODY_FIELDS = [
  "chat_template",
  "chat_template_kwargs",
  "chat_template_content_format",
  "continue_final_message",
  "add_generation_prompt",
  "documents",
  "mm_processor_kwargs",
  "truncate_prompt_tokens",
] as const

const canonicalJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonicalJson(item)))
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter((entry) => entry[1] !== undefined)
        // Code-unit order is host/locale independent; an identity cannot depend on ICU settings.
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, item]) => [key, canonicalJson(item)]),
    )
  if (typeof value === "number") return Number.isFinite(value) ? (value === 0 ? 0 : value) : null
  return value
}

const templateOptions = (
  request: Pick<RequestShape, "model" | "tools" | "toolChannel" | "http">,
): Readonly<Record<string, unknown>> => {
  const body = mergeHttpOptions(request.model.route.defaults.http, request.model.defaults?.http, request.http)?.body
  const fields = Object.fromEntries(
    TEMPLATE_BODY_FIELDS.flatMap((field) => {
      const value = body?.[field]
      return value === undefined ? [] : [[field, canonicalJson(value)] as const]
    }),
  )
  return {
    toolChannel:
      request.tools.length === 0
        ? "native"
        : (request.toolChannel ?? request.model.compatibility?.toolChannel ?? "native"),
    body: fields,
  }
}

export const shapeKey = (
  request: Pick<RequestShape, "model" | "system" | "tools" | "toolChannel" | "http">,
  imagePatchPixels?: number,
): string => {
  const resolvedImagePatchPixels =
    imagePatchPixels !== undefined && Number.isSafeInteger(imagePatchPixels) && imagePatchPixels > 0
      ? imagePatchPixels
      : Token.DEFAULT_IMAGE_PATCH_PIXELS
  const system = SystemPart.content(request.system)
  return Hash.sha256(
    JSON.stringify({
      system: system.some(OldContext.isTombstone)
        ? system.filter((part) => !OldContext.isTombstone(part))
        : request.system,
      tools: request.tools,
      templateOptions: templateOptions(request),
      imagePatchPixels: resolvedImagePatchPixels,
    }),
  )
}

export const serverKey = (baseURL: string | undefined, fallback: string): string => {
  const normalized = baseURL?.replace(/\/+$/, "")
  return normalized === undefined || normalized === "" ? fallback : normalized
}

const mismatch = (anchor: SessionMessage.PromptAnchor, scope: Scope, currentShapeKey: string): Fallback => {
  if (anchor.sessionID !== scope.sessionID) return "session-changed"
  if (anchor.contextEpoch !== scope.contextEpoch) return "epoch-changed"
  if (anchor.providerID !== scope.providerID) return "provider-changed"
  if (anchor.modelID !== scope.modelID || anchor.variant !== scope.variant) return "model-changed"
  if (anchor.serverKey !== scope.serverKey) return "server-changed"
  if (anchor.routeID !== scope.routeID) return "route-changed"
  if (anchor.protocolID !== scope.protocolID) return "protocol-changed"
  if (anchor.servedBy !== scope.servedBy) return "serving-process-changed"
  if (anchor.controllerKey !== scope.controllerKey) return "controller-changed"
  if (anchor.shapeKey !== currentShapeKey) return "shape-changed"
  return "none"
}

const calibrationFactor = (value: number | undefined): number =>
  value !== undefined && Number.isFinite(value) ? Math.min(1.25, Math.max(1, value)) : 1

const inflate = (tokens: number, factor: number): number =>
  Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(tokens * factor))

const full = (heuristicTokens: number, fallback: Fallback, factor: number = 1, contextTokens?: number): Result => {
  const estimatedTokens = inflate(heuristicTokens, factor)
  return {
    heuristicTokens,
    estimatedTokens,
    correctionTokens: estimatedTokens - heuristicTokens,
    marginTokens: PromptCalibration.marginTokens(estimatedTokens, [], contextTokens),
    deltaTokens: 0,
    growth: 0,
    confidence: "whole",
    fallback,
    anchorReportedTokens: 0,
    anchorHeuristicTokens: 0,
  }
}

export const observe = (input: {
  readonly request: RequestShape
  readonly usage: Usage | undefined
  readonly scope: Scope
  readonly imagePatchPixels?: number
}): SessionMessage.PromptAnchor | undefined => {
  const reportedTokens = reportedPromptTokens(input.usage)
  const heuristicTokens = whole(input.request, input.imagePatchPixels)
  if (!positiveInt(reportedTokens) || !positiveInt(heuristicTokens)) return undefined
  return {
    ...input.scope,
    shapeKey: shapeKey(input.request, input.imagePatchPixels),
    heuristicTokens,
    reportedTokens,
  }
}

export const resolve = (input: {
  readonly request: RequestShape
  readonly messages: readonly SessionMessage.Message[]
  readonly scope: Scope
  readonly calibrationFactor?: number
  readonly anchoredResidualRatios?: readonly number[]
  readonly imagePatchPixels?: number
}): Result => {
  const heuristicTokens = whole(input.request, input.imagePatchPixels)
  const factor = calibrationFactor(input.calibrationFactor)
  const residuals = input.anchoredResidualRatios ?? []
  if (!positiveInt(heuristicTokens))
    return full(heuristicTokens, "invalid", factor, input.request.model.route.defaults.limits?.context)
  const currentShapeKey = shapeKey(input.request, input.imagePatchPixels)
  let fallback: Fallback = "unavailable"
  let anchor: SessionMessage.PromptAnchor | undefined
  for (let index = input.messages.length - 1; index >= 0; index--) {
    const message = input.messages[index]!
    if (message.type === "compaction") break
    if (message.type !== "assistant" || message.context?.promptAnchor === undefined) continue
    const candidate = message.context.promptAnchor
    const reason = mismatch(candidate, input.scope, currentShapeKey)
    if (reason === "none") {
      anchor = candidate
      break
    }
    if (fallback === "unavailable") fallback = reason
  }
  if (anchor === undefined)
    return full(heuristicTokens, fallback, factor, input.request.model.route.defaults.limits?.context)
  if (!positiveInt(anchor.heuristicTokens) || !positiveInt(anchor.reportedTokens))
    return full(heuristicTokens, "invalid", factor, input.request.model.route.defaults.limits?.context)
  const deltaTokens = heuristicTokens - anchor.heuristicTokens
  const calibratedDelta = deltaTokens > 0 ? inflate(deltaTokens, factor) : deltaTokens
  const estimatedTokens = anchor.reportedTokens + calibratedDelta
  if (!positiveInt(estimatedTokens))
    return full(heuristicTokens, "invalid", factor, input.request.model.route.defaults.limits?.context)
  const growth = Math.max(0, calibratedDelta) / anchor.reportedTokens
  return {
    heuristicTokens,
    estimatedTokens,
    correctionTokens: estimatedTokens - heuristicTokens,
    marginTokens: PromptCalibration.marginTokens(
      estimatedTokens,
      residuals,
      input.request.model.route.defaults.limits?.context,
    ),
    deltaTokens,
    growth,
    confidence: growth > 0.15 ? "low" : "anchored",
    fallback: "none",
    anchorReportedTokens: anchor.reportedTokens,
    anchorHeuristicTokens: anchor.heuristicTokens,
  }
}

export const unsupported = (request: RequestShape, imagePatchPixels?: number): Result =>
  full(whole(request, imagePatchPixels), "unsupported", 1, request.model.route.defaults.limits?.context)
