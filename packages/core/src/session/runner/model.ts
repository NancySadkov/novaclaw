export * as SessionRunnerModel from "./model"

import { makeLocationNode } from "../../effect/app-node"
import { Endpoint } from "./endpoint"
import { splitModelSampling } from "./sampling-split"
import { RepetitionFloor, withRepetitionFloor } from "./repetition-floor"
import { ModelHealth } from "./model-health"
import { ProviderRecovery } from "./provider-recovery"
import { ProviderSession } from "./provider-session"
import { EffortAcceptance, ReasoningEfforts, RejectedParameters, type Model, type ReasoningEffort } from "@novaclaw/llm"
import * as AnthropicMessages from "@novaclaw/llm/protocols/anthropic-messages"
import * as OpenAICompatibleChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import * as OpenAIResponses from "@novaclaw/llm/protocols/openai-responses"
import { Auth, type AnyRoute } from "@novaclaw/llm/route"
import { Clock, Context, Duration, Effect, Layer, Schema } from "effect"
import { produce } from "immer"
import { Log } from "@novaclaw/schema/log"
import { Catalog } from "../../catalog"
import { Config } from "../../config"
import { Credential } from "../../credential"
import { Integration } from "../../integration"
import { LocalModelManager } from "../../local-model-manager"
import { ModelV2 } from "../../model"
import { ModelTaxonomy } from "../../model-taxonomy"
import { SettingsConfigStore } from "../../settings-config-store"
import { PluginV2 } from "../../plugin"
import { ProbeWindow } from "../../probe-window"
import { ProviderCapability } from "../../provider-capability"
import { ProviderCapabilityStore } from "../../provider-capability-store"
import { ProviderV2 } from "../../provider"
import { DeviceRegistry } from "../device-registry"
import { SessionScheduler } from "../scheduler"
import { SessionSchema } from "../schema"
import { SessionNotice } from "../notice"

export class ModelNotSelectedError extends Schema.TaggedErrorClass<ModelNotSelectedError>()(
  "SessionRunnerModel.ModelNotSelectedError",
  {
    sessionID: SessionSchema.ID,
    reason: Schema.String.pipe(Schema.optional),
  },
) {
  override get message() {
    const cause = this.reason === undefined ? "" : `: ${this.reason}`
    return `No model is available for session ${this.sessionID}${cause}`
  }
}

export class NoDefaultModelError extends Schema.TaggedErrorClass<NoDefaultModelError>()(
  "SessionRunnerModel.NoDefaultModelError",
  { reason: Schema.String },
) {
  override get message() {
    return `This instance has no default model, so work without a session cannot pick one: ${this.reason}`
  }
}

export class ModelUnavailableError extends Schema.TaggedErrorClass<ModelUnavailableError>()(
  "SessionRunnerModel.ModelUnavailableError",
  {
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
  },
) {
  override get message() {
    return `Model unavailable: ${this.providerID}/${this.modelID}`
  }
}

export class VariantUnavailableError extends Schema.TaggedErrorClass<VariantUnavailableError>()(
  "SessionRunnerModel.VariantUnavailableError",
  {
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
    variant: ModelV2.VariantID,
  },
) {
  override get message() {
    return `Variant unavailable for ${this.providerID}/${this.modelID}: ${this.variant}`
  }
}

export const LEARNED_IMAGE_LIMIT_MS = 10 * 60_000

export const learnedLimits = (lifetimeMs: number, now: () => number = Date.now) => {
  const learned = new Map<string, { readonly limit: number; readonly at: number }>()
  return {
    get: (key: string): number | undefined => {
      const entry = learned.get(key)
      if (entry === undefined) return undefined
      if (now() - entry.at < lifetimeMs) return entry.limit
      learned.delete(key)
      return undefined
    },
    set: (key: string, limit: number): void => void learned.set(key, { limit, at: now() }),
  }
}

export class ImageBatchTooLargeError extends Schema.TaggedErrorClass<ImageBatchTooLargeError>()(
  "SessionRunnerModel.ImageBatchTooLargeError",
  {
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
    count: Schema.Int,
    limit: Schema.Int,
  },
) {
  override get message() {
    return `\`${this.modelID}\` accepts at most ${this.limit} images in one request, but this message has ${this.count}. Send a smaller batch; earlier images remain available in the chat.`
  }
}

export class UnsupportedApiError extends Schema.TaggedErrorClass<UnsupportedApiError>()(
  "SessionRunnerModel.UnsupportedApiError",
  {
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
    api: Schema.String,
  },
) {
  override get message() {
    return `Unsupported API for ${this.providerID}/${this.modelID}: ${this.api}`
  }
}

export class DevicePinError extends Schema.TaggedErrorClass<DevicePinError>()("SessionRunnerModel.DevicePinError", {
  deviceID: Schema.NonEmptyString,
  providerID: ProviderV2.ID,
  modelID: ModelV2.ID,
  reason: Schema.Literals(["unknown", "incompatible"]),
}) {
  override get message() {
    const problem =
      this.reason === "unknown"
        ? `device \`${this.deviceID}\` is no longer available`
        : `device \`${this.deviceID}\` cannot serve \`${this.providerID}/${this.modelID}\``
    return `This chat could not start because ${problem}. Remove its Device pin to use automatic placement`
  }
}

export type Error =
  | ModelNotSelectedError
  | NoDefaultModelError
  | ModelUnavailableError
  | VariantUnavailableError
  | UnsupportedApiError
  | ImageBatchTooLargeError
  | DevicePinError
  | LocalModelManager.UnavailableError
  | Integration.AuthorizationError

export interface ResolveOptions {
  readonly requested?: boolean
  readonly taxonomy?: ModelV2.Requirement
  readonly requiredCapabilities?: { readonly tools?: boolean }
  readonly recoveryWait?: {
    readonly started: (delayMs: number) => Effect.Effect<void>
    readonly ended: () => Effect.Effect<void>
  }
  readonly noSubstitute?: boolean
  readonly sliceMs?: number
  readonly sliceHeld?: (deviceKey: string) => Effect.Effect<boolean>
}

const RECOVERY_RECHECK_MS = 1_000

export interface Interface {
  readonly resolve: (session: SessionSchema.Info, options?: ResolveOptions) => Effect.Effect<Model, Error>
  readonly resolveWithDevice: (
    session: SessionSchema.Info,
    options?: ResolveOptions,
  ) => Effect.Effect<Resolution, Error>
  readonly observeServing: (
    model: { readonly providerID: string; readonly id: string },
    servedBy: string,
  ) => Effect.Effect<void>
  readonly providerFailed: (
    model: ModelV2.Ref,
    at: number,
    fault: ProviderRecovery.Fault,
    detail?: string,
    options?: ProviderRecovery.RecordOptions,
  ) => Effect.Effect<boolean>
  readonly providerRecoveryFailures: (model: ModelV2.Ref) => Effect.Effect<number>
  readonly providerSucceeded: (model: ModelV2.Ref) => Effect.Effect<void>
  readonly dispatchAllowed: (model: ModelV2.Ref) => Effect.Effect<boolean>
  readonly assignedRecovered: (model: ModelV2.Ref) => Effect.Effect<boolean>
  readonly guardDispatch: <A, E, R>(
    model: ModelV2.Ref,
    attempt: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ModelUnavailableError, R>
  readonly resolveDefault: () => Effect.Effect<Model, Error>
  readonly taxonomy: (session: SessionSchema.Info) => Effect.Effect<ModelV2.Taxonomy | undefined>
  readonly retryAttempts: (session: SessionSchema.Info) => Effect.Effect<number | undefined>
  readonly capabilities: (session: SessionSchema.Info) => Effect.Effect<ModelV2.Capabilities | undefined>
  readonly imageLimit: (session: SessionSchema.Info) => Effect.Effect<number | undefined>
  readonly learnedImageLimit: (model: ModelV2.Ref) => Effect.Effect<number | undefined>
  readonly rememberImageLimit: (model: ModelV2.Ref, limit: number) => Effect.Effect<void>
  readonly rememberRepetitionFloor: (endpoint: string | undefined) => Effect.Effect<void>
  readonly rememberSessionAffinity: (endpoint: string | undefined, header: string) => Effect.Effect<void>
  readonly ref: (session: SessionSchema.Info) => Effect.Effect<ModelV2.Ref | undefined>
  readonly device: (session: SessionSchema.Info) => Effect.Effect<ScheduledDevice | undefined>
}

export interface ScheduledDevice extends DeviceRegistry.SchedulingProfile {
  readonly key: string
}

export type DispatchGuard = <A, E, R>(attempt: Effect.Effect<A, E, R>) => Effect.Effect<A, E | ModelUnavailableError, R>

export const dispatchGuard = (
  models: Pick<Interface, "guardDispatch">,
  model: Pick<ModelV2.Info, "providerID" | "id"> | ModelV2.Ref | undefined,
): DispatchGuard =>
  model === undefined
    ? (attempt) => attempt
    : (attempt) => models.guardDispatch({ providerID: model.providerID, id: model.id }, attempt)

export interface Resolution {
  readonly model: Model
  readonly device: ScheduledDevice
  readonly ran: ModelV2.Info | undefined
  readonly substituted?: Substitution
}

export interface Substitution {
  readonly requested: ModelV2.Ref
  readonly requestedName: string
  readonly reason: "disabled" | "unavailable" | "unhealthy"
  readonly detail?: string
}

export const perTurnFacts = (
  model: ModelV2.Info,
): {
  readonly ref: ModelV2.Ref
  readonly taxonomy: ModelV2.Taxonomy
  readonly retryAttempts: number | undefined
  readonly capabilities: ModelV2.Capabilities | undefined
  readonly imageLimit: number | undefined
} => ({
  ref: { providerID: model.providerID, id: model.id },
  taxonomy: ModelTaxonomy.of(model),
  retryAttempts: model.retry?.attempts,
  capabilities: model.capabilities,
  imageLimit: model.limit.images,
})

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionRunnerModel") {}

export const usableFallback = <M>(input: {
  readonly fallback: M | undefined
  readonly available: readonly M[]
  readonly supported: (model: M) => boolean
}): M | undefined =>
  input.fallback !== undefined && input.supported(input.fallback)
    ? input.fallback
    : input.available.find(input.supported)

export const healthyAlternative = <M>(input: {
  readonly selected: M
  readonly fallback: M | undefined
  readonly available: readonly M[]
  readonly supported: (model: M) => boolean
  readonly sick: (model: M) => boolean
  readonly same: (a: M, b: M) => boolean
}): M | undefined => {
  const healthy =
    input.fallback !== undefined && input.supported(input.fallback) && !input.sick(input.fallback)
      ? input.fallback
      : input.available.find((entry) => input.supported(entry) && !input.sick(entry))
  return healthy !== undefined && !input.same(healthy, input.selected) ? healthy : undefined
}

export const ownFallbackFirst = (pinned: { readonly lora?: ModelV2.Lora | undefined } | undefined, ranked: readonly ModelV2.Info[]): ModelV2.Info[] => {
  const fallback = pinned?.lora?.fallback
  const own = fallback === undefined ? undefined : ranked.find((model) => `${model.providerID}/${model.id}` === fallback)
  return own === undefined ? [...ranked] : [own, ...ranked.filter((model) => model !== own)]
}

export const rankByCapability = (
  required: ModelV2.Capabilities | undefined,
  candidates: readonly ModelV2.Info[],
  preferred?: ModelV2.Ref | undefined,
): ModelV2.Info[] =>
  candidates
    .map((model) => ({
      model,
      distance: ProviderRecovery.capabilityDistance(required, model.capabilities),
      preferred:
        preferred !== undefined && model.providerID === preferred.providerID && model.id === preferred.id ? 1 : 0,
    }))
    .toSorted(
      (left, right) =>
        left.distance - right.distance ||
        right.preferred - left.preferred ||
        `${left.model.providerID}/${left.model.id}`.localeCompare(`${right.model.providerID}/${right.model.id}`),
    )
    .map((entry) => entry.model)

export const substitutionNotice = (input: {
  readonly assigned: string
  readonly ran: string
  readonly reason: Substitution["reason"]
  readonly detail?: string
}): string => {
  if (input.reason === "disabled")
    return `This turn ran on \`${input.ran}\`. Your assigned model \`${input.assigned}\` is switched off under Settings → Models, so it cannot serve until you re-enable it there — no one else may.`
  const detail = input.detail?.trim()
  const why = detail === undefined || detail === "" ? "" : ` (${detail})`
  return `This turn ran on \`${input.ran}\`. Your assigned model \`${input.assigned}\` could not be reached${why}, so the harness is retrying it in the background and will return to it when it answers.`
}

export const outageAlreadyTold = (
  messages: readonly { readonly type: string; readonly id?: string; readonly text?: string }[],
  names: readonly string[],
): boolean =>
  messages.some(
    (message) =>
      message.type === "synthetic" &&
      SessionNotice.isOutage(message.id) &&
      names.some((name) => message.text?.includes(name) === true),
  )

export const layerWith = (
  resolve: Interface["resolve"],
  taxonomy: Interface["taxonomy"] = () => Effect.succeed(undefined),
  capabilities: Interface["capabilities"] = () => Effect.succeed(undefined),
  ref: Interface["ref"] = () => Effect.succeed(undefined),
  retryAttempts: Interface["retryAttempts"] = () => Effect.succeed(undefined),
  device: Interface["device"] = () => Effect.succeed(undefined),
  resolveDefault: Interface["resolveDefault"] = () =>
    Effect.fail(new NoDefaultModelError({ reason: "this SessionRunnerModel seam provides no default resolver" })),
  observeServing: Interface["observeServing"] = () => Effect.void,
  imageLimit: Interface["imageLimit"] = () => Effect.succeed(undefined),
  learnedImageLimit: Interface["learnedImageLimit"] = () => Effect.succeed(undefined),
  rememberImageLimit: Interface["rememberImageLimit"] = () => Effect.void,
  rememberRepetitionFloor: Interface["rememberRepetitionFloor"] = () => Effect.void,
  rememberSessionAffinity: Interface["rememberSessionAffinity"] = () => Effect.void,
  providerFailed: Interface["providerFailed"] = () => Effect.succeed(false),
  providerSucceeded: Interface["providerSucceeded"] = () => Effect.void,
  providerRecoveryFailures: Interface["providerRecoveryFailures"] = () => Effect.succeed(0),
  dispatchAllowed: Interface["dispatchAllowed"] = () => Effect.succeed(true),
  guardDispatch: Interface["guardDispatch"] = (_model, attempt) => attempt,
  assignedRecovered: Interface["assignedRecovered"] = () => Effect.succeed(false),
) =>
  Layer.succeed(
    Service,
    Service.of({
      resolve,
      resolveWithDevice: (session, options) =>
        Effect.all({ model: resolve(session, options), device: device(session) }).pipe(
          Effect.map(({ model, device }) => ({
            model,
            device: device ?? { key: `${model.provider}/${model.id}` },
            ran: undefined,
          })),
        ),
      resolveDefault,
      learnedImageLimit,
      rememberImageLimit,
      rememberRepetitionFloor,
      rememberSessionAffinity,
      taxonomy,
      retryAttempts,
      capabilities,
      imageLimit,
      ref,
      device,
      observeServing,
      providerFailed,
      providerSucceeded,
      providerRecoveryFailures,
      dispatchAllowed,
      guardDispatch,
      assignedRecovered,
    }),
  )

export interface DeviceOverride {
  readonly endpoints?: DeviceRegistry.EndpointMap
}

export const deviceKeyFor = (model: ModelV2.Info, _override?: DeviceOverride): string =>
  `${model.providerID}/${model.id}`

export type DevicePlacement =
  | { readonly _tag: "placed"; readonly model: ModelV2.Info; readonly key: string }
  | { readonly _tag: "refused"; readonly reason: "unknown" | "incompatible" }

export const resolveDevicePlacement = (input: {
  readonly selected: ModelV2.Info
  readonly available: readonly ModelV2.Info[]
  readonly declared?: string
  readonly declaredKnown?: boolean
  readonly endpoints?: DeviceRegistry.EndpointMap
}): DevicePlacement => {
  if (input.declared === undefined || input.declared === "")
    return { _tag: "placed", model: input.selected, key: deviceKeyFor(input.selected, input) }

  const onDevice = input.available.filter((candidate) => deviceKeyFor(candidate, input) === input.declared)
  const current = onDevice.find(
    (candidate) =>
      candidate.providerID === input.selected.providerID &&
      candidate.id === input.selected.id &&
      candidate.api.id === input.selected.api.id,
  )
  if (current !== undefined) return { _tag: "placed", model: current, key: input.declared }

  const alternate = onDevice.find(
    (candidate) =>
      candidate.id === input.selected.id && candidate.api.id === input.selected.api.id && supported(candidate),
  )
  if (alternate !== undefined) return { _tag: "placed", model: alternate, key: input.declared }

  return {
    _tag: "refused",
    reason: input.declaredKnown === true || onDevice.length > 0 ? "incompatible" : "unknown",
  }
}

const apiKey = (model: ModelV2.Info, credential?: Credential.Value) => {
  if (credential?.type === "key") return Auth.value(credential.key)
  if (credential?.type === "oauth") return Auth.value(credential.access)
  if (typeof model.apiKey === "string" && model.apiKey !== "") return Auth.value(model.apiKey)
}

export const configuredToolChannel = (body: Record<string, unknown>): "native" | "prompted" | undefined => {
  const raw = body["toolChannel"]
  return raw === "prompted" || raw === "native" ? raw : undefined
}

export const configuredReasoningContent = (body: Record<string, unknown>): "optional" | "required" | undefined => {
  const raw = body["reasoningContent"]
  return raw === "optional" || raw === "required" ? raw : undefined
}

export const configuredNamedSpeakers = (body: Record<string, unknown>): boolean => body["namedSpeakers"] === true

const requiresReasoningContent = (url: string | undefined): boolean => {
  if (url === undefined) return false
  try {
    return new URL(url).hostname.toLowerCase() === "api.deepseek.com"
  } catch {
    return false
  }
}

const asReasoningEffort = (value: unknown): ReasoningEffort | undefined =>
  typeof value === "string" && (ReasoningEfforts as readonly string[]).includes(value)
    ? (value as ReasoningEffort)
    : undefined

const withDefaults = (
  model: ModelV2.Info,
  route: AnyRoute,
  extraHeaders: Record<string, string> | undefined,
  effortChannel: "openai" | "body",
) => {
  const body = model.request.body
  const rawBudget = body.thinkingBudget
  const configuredBudget = typeof rawBudget === "number" ? rawBudget : undefined
  const configuredEffort = effortChannel === "openai" ? asReasoningEffort(body.reasoning_effort) : undefined
  const httpBody = Object.fromEntries(
    Object.entries(body).filter(
      ([key]) =>
        key !== "apiKey" &&
        key !== "thinkingBudget" &&
        key !== "toolChannel" &&
        key !== "reasoningContent" &&
        key !== "namedSpeakers" &&
        !(configuredEffort !== undefined && key === "reasoning_effort"),
    ),
  )
  const split = splitModelSampling(httpBody)
  const context = ProbeWindow.get(model.providerID, model.id) ?? model.limit.context
  const headers = extraHeaders === undefined ? model.request.headers : { ...model.request.headers, ...extraHeaders }
  return route.with({
    provider: model.providerID,
    endpoint: model.api.url === undefined ? undefined : { baseURL: model.api.url },
    headers,
    ...(Object.keys(split.generation).length > 0 ? { generation: split.generation } : {}),
    ...(configuredEffort === undefined ? {} : { providerOptions: { openai: { reasoningEffort: configuredEffort } } }),
    http: { body: split.http },
    limits: {
      context,
      output: model.limit.output,
      thinkingBudget: defaultThinkingBudget(configuredBudget, context, model.limit.output),
    },
  })
}

export const resolveImageLimit = (input: {
  readonly declared?: number | undefined
  readonly discovered?: number | undefined
  readonly persisted?: number | undefined
}): number => input.declared ?? input.discovered ?? input.persisted ?? ModelV2.DEFAULT_IMAGE_LIMIT

export const defaultThinkingBudget = (
  configured: number | undefined,
  context: number,
  output: number,
): number | undefined => {
  const reachable = output > 0 ? (context > 0 ? Math.min(output, context) : output) : context
  if (configured !== undefined) {
    const wanted = Math.max(0, Math.floor(configured))
    return reachable > 0 ? Math.min(wanted, reachable) : wanted
  }
  if (context <= 0) return undefined
  const quarter = Math.floor(context / 4)
  return output > 0 ? Math.min(quarter, output) : quarter
}

const withVariant = (
  model: ModelV2.Info,
  variantID: ModelV2.VariantID | undefined,
): Effect.Effect<ModelV2.Info, VariantUnavailableError> => {
  const id = variantID === "default" || variantID === undefined ? model.request.variant : variantID
  const variant = model.variants.find((item) => item.id === id)
  if (!variant && variantID !== undefined && variantID !== "default")
    return Effect.fail(
      new VariantUnavailableError({
        providerID: model.providerID,
        modelID: model.id,
        variant: variantID,
      }),
    )
  return Effect.succeed(
    variant
      ? produce(model, (draft) => {
          Object.assign(draft.request.headers, variant.headers)
          Object.assign(draft.request.body, variant.body)
        })
      : model,
  )
}

export const wireKey = (model: ModelV2.Info): string =>
  `${model.providerID}/${"id" in model.api && typeof model.api.id === "string" ? model.api.id : model.id}`

const apiName = (model: ModelV2.Info) =>
  model.api.type === "aisdk" ? `${model.api.type}:${model.api.package}` : model.api.type

export const fromCatalogModel = (
  model: ModelV2.Info,
  credential?: Credential.Value,
  measuredToolChannel?: "native" | "prompted",
  extraHeaders?: Record<string, string>,
  disableRepetitionFloor?: boolean,
  reasoningEfforts?: readonly ReasoningEffort[],
  rejectedParameters: readonly string[] = [],
): Effect.Effect<Model, UnsupportedApiError> => {
  const resolved =
    credential?.type !== "key" || credential.metadata === undefined
      ? model
      : produce(model, (draft) => {
          Object.assign(draft.request.body, credential.metadata)
        })
  const key = apiKey(resolved, credential)
  const modelInput = (id: ModelV2.ID) => {
    const toolChannel = configuredToolChannel(resolved.request.body) ?? measuredToolChannel
    const reasoningContent =
      configuredReasoningContent(resolved.request.body) ??
      (requiresReasoningContent(resolved.api.url) ? "required" : undefined)
    const namedSpeakers = configuredNamedSpeakers(resolved.request.body)
    return toolChannel === undefined &&
      reasoningContent === undefined &&
      !namedSpeakers &&
      reasoningEfforts === undefined &&
      rejectedParameters.length === 0
      ? { id }
      : {
          id,
          compatibility: {
            ...(toolChannel === undefined ? {} : { toolChannel }),
            ...(reasoningContent === undefined ? {} : { reasoningContent }),
            ...(namedSpeakers ? { namedSpeakers } : {}),
            ...(reasoningEfforts === undefined ? {} : { reasoningEfforts: [...reasoningEfforts] }),
            ...(rejectedParameters.length === 0 ? {} : { rejectedParameters: [...rejectedParameters] }),
          },
        }
  }
  if (resolved.api.type === "aisdk" && resolved.api.package === "@ai-sdk/openai") {
    return Effect.succeed(
      withDefaults(resolved, OpenAIResponses.route, extraHeaders, "openai")
        .with({ auth: key === undefined ? Auth.none : Auth.bearer(key) })
        .model(modelInput(resolved.api.id)),
    )
  }
  if (resolved.api.type === "aisdk" && resolved.api.package === "@ai-sdk/anthropic") {
    return Effect.succeed(
      withDefaults(resolved, AnthropicMessages.route, extraHeaders, "body")
        .with({ auth: key === undefined ? Auth.none : Auth.header("x-api-key", key) })
        .model(modelInput(resolved.api.id)),
    )
  }
  if (resolved.api.type === "aisdk" && resolved.api.package === "@ai-sdk/openai-compatible" && resolved.api.url) {
    const floored =
      disableRepetitionFloor === true || RepetitionFloor.isFloorRejected(resolved.api.url)
        ? resolved
        : withRepetitionFloor(resolved)
    return Effect.succeed(
      withDefaults(floored, OpenAICompatibleChat.route, extraHeaders, "openai")
        .with({ auth: key === undefined ? Auth.none : Auth.bearer(key) })
        .model(modelInput(resolved.api.id)),
    )
  }
  return Effect.fail(
    new UnsupportedApiError({
      providerID: resolved.providerID,
      modelID: resolved.id,
      api: apiName(resolved),
    }),
  )
}

export const resolve = (
  session: SessionSchema.Info,
  model: ModelV2.Info,
  credential?: Credential.Value,
  measuredToolChannel?: "native" | "prompted",
  disableRepetitionFloor?: boolean,
  sessionAffinityHeader?: string,
  reasoningEfforts?: readonly ReasoningEffort[],
  rejectedParameters?: readonly string[],
) =>
  withVariant(model, session.model?.variant).pipe(
    Effect.flatMap((model) =>
      fromCatalogModel(
        model,
        credential,
        measuredToolChannel,
        ProviderSession.headersFor({ header: sessionAffinityHeader, sessionID: session.id }),
        disableRepetitionFloor,
        reasoningEfforts,
        rejectedParameters,
      ),
    ),
  )

export const supported = (model: ModelV2.Info) =>
  model.api.type === "aisdk" &&
  (model.api.package === "@ai-sdk/openai" ||
    model.api.package === "@ai-sdk/anthropic" ||
    (model.api.package === "@ai-sdk/openai-compatible" && model.api.url !== undefined))

export const leastLoaded = (input: {
  readonly available: readonly ModelV2.Info[]
  readonly preferred?: ModelV2.Info
  readonly taxonomy?: ModelV2.Requirement
  readonly tools?: boolean
  readonly endpoints?: DeviceRegistry.EndpointMap
  readonly devices: readonly SessionScheduler.DeviceSnapshot[]
}): ModelV2.Info | undefined => {
  const capable = input.available.filter(
    (model) =>
      ModelTaxonomy.autoSelectable(model) &&
      supported(model) &&
      (input.tools === undefined || model.capabilities.tools === input.tools),
  )
  const adequate = ModelTaxonomy.requestModel({ taxonomy: input.taxonomy, available: capable })
  const candidates = adequate.length > 0 ? adequate : capable
  const snapshots = new Map(input.devices.map((snapshot) => [snapshot.deviceKey, snapshot]))
  const load = (model: ModelV2.Info) => {
    const snapshot = snapshots.get(deviceKeyFor(model, input))
    if (snapshot === undefined) return { ratio: 0, work: 0 }
    const work =
      snapshot.inFlightInteractive.length +
      snapshot.inFlightBatch.length +
      snapshot.waiting.length
    return { ratio: work / Math.max(1, snapshot.concurrency), work }
  }
  return candidates.toSorted((left, right) => {
    const a = load(left)
    const b = load(right)
    if (a.ratio !== b.ratio) return a.ratio - b.ratio
    if (a.work !== b.work) return a.work - b.work
    if (input.taxonomy !== undefined) {
      const leftFit = ModelTaxonomy.fitOf(left, input.taxonomy)
      const rightFit = ModelTaxonomy.fitOf(right, input.taxonomy)
      if (leftFit !== rightFit) return rightFit - leftFit
    }
    const leftPreferred = left.providerID === input.preferred?.providerID && left.id === input.preferred.id
    const rightPreferred = right.providerID === input.preferred?.providerID && right.id === input.preferred.id
    if (leftPreferred !== rightPreferred) return leftPreferred ? -1 : 1
    return `${left.providerID}/${left.id}`.localeCompare(`${right.providerID}/${right.id}`)
  })[0]
}

export const ensureManagedModel = (
  manager: LocalModelManager.Interface,
  selected: ModelV2.Info,
  overrides?: Parameters<LocalModelManager.Interface["ensure"]>[1],
) =>
  manager.ensure(
    {
      providerID: selected.providerID,
      modelID: selected.id,
      apiModelID: selected.api.id,
      baseURL: selected.api.url,
      context: selected.limit.context,
    },
    overrides,
  )

export const locationLayer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const catalog = yield* Catalog.Service
    const config = yield* Config.Service
    const devices = yield* DeviceRegistry.Service
    const scheduler = yield* SessionScheduler.Service
    const integrations = yield* Integration.Service
    const localModels = yield* LocalModelManager.Service
    const plugins = yield* PluginV2.Service
    const capabilities = yield* ProviderCapabilityStore.Service
    const settings = yield* SettingsConfigStore.Service

    const selectSnapshot = Effect.fnUntraced(function* (session: SessionSchema.Info, options?: ResolveOptions) {
      const defaultModel = session.model ? undefined : yield* catalog.model.default()
      const available = yield* catalog.model.available()
      const chosen = session.model
        ? available.find((model) => model.providerID === session.model?.providerID && model.id === session.model.id)
        : options?.taxonomy !== undefined || options?.requiredCapabilities !== undefined
          ? leastLoaded({
              available,
              preferred: defaultModel,
              taxonomy: options.taxonomy,
              tools: options.requiredCapabilities?.tools,
              endpoints: yield* devices.endpoints(),
              devices: yield* scheduler.snapshot(),
            })
          : defaultModel && supported(defaultModel)
            ? defaultModel
            : available.filter(ModelTaxonomy.autoSelectable).find(supported)
      if (chosen !== undefined && session.model === undefined && session.agent !== undefined)
        yield* Log.event("session.model.default.used", {
          "session.id": session.id,
          "session.agent": String(session.agent),
          "model.used": `${chosen.providerID}/${chosen.id}`,
          "model.reason": options?.taxonomy !== undefined ? "taxonomy" : "no-session-model",
        })
      return chosen
    })

    const noRoutableModelReason = Effect.fnUntraced(function* () {
      const entries = yield* catalog.model.available()
      if (entries.some((model) => supported(model) && ModelTaxonomy.autoSelectable(model))) return undefined
      const blocked = entries.filter((model) => supported(model) && !ModelTaxonomy.autoSelectable(model))
      if (blocked.length === 0) return undefined
      return (
        `every runnable model is rated Special (${blocked.map((model) => `${model.providerID}/${model.id}`).join(", ")}). ` +
        `Special models are reserved for a colleague that names one explicitly, so nothing is chosen automatically — ` +
        `re-rate one as Usual in Settings → Models`
      )
    })

    const select = selectSnapshot

    const repetitionFloorDisabled = Effect.fnUntraced(function* (url: string | undefined) {
      const key = Endpoint.endpointKey(url)
      if (key === undefined) return false
      const all: Record<string, unknown> = yield* settings.all().pipe(Effect.orElseSucceed(() => ({})))
      const stored = all["provider_repetition_floor"]
      return typeof stored === "object" && stored !== null && (stored as Record<string, unknown>)[key] === true
    })

    const providerUrl = (provider: unknown): string | undefined => {
      const record = provider as
        | { readonly api?: { readonly url?: string }; readonly layers?: ReadonlyArray<{ readonly api?: { readonly url?: string } }> }
        | undefined
      return record?.api?.url ?? record?.layers?.[0]?.api?.url
    }
    const sessionAffinityHeader = Effect.fnUntraced(function* (url: string | undefined) {
      return yield* ProviderSession.storedAffinityHeader(settings, url)
    })

    const measuredChannel = Effect.fn("SessionRunnerModel.measuredChannel")(function* (model: ModelV2.Info) {
      const url = model.api.url
      if (url === undefined) return undefined
      const entry = yield* capabilities
        .get(
          model.providerID,
          model.id,
          ProviderCapability.fingerprint({
            endpoint: url,
            model: model.api.type === "aisdk" ? model.api.id : model.id,
            protocol:
              model.api.type === "aisdk" && model.api.package === "@ai-sdk/anthropic"
                ? "anthropic-messages"
                : "openai-chat",
          }),
        )
        .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
      return entry?.choice === "native" || entry?.choice === "prompted" ? entry.choice : undefined
    })

    const storedRejections = Effect.fnUntraced(function* () {
      const all: Record<string, unknown> = yield* settings.all().pipe(Effect.orElseSucceed(() => ({})))
      const stored = all["provider_unsupported_parameters"]
      return typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {}
    })

    const rejectedParametersFor = Effect.fnUntraced(function* (model: ModelV2.Info) {
      const value = (yield* storedRejections())[wireKey(model)]
      return Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
        : []
    })

    const persistRejections = Effect.fnUntraced(function* (key: string, added: readonly string[]) {
      const rows = yield* storedRejections()
      const existing = Array.isArray(rows[key])
        ? (rows[key] as unknown[]).filter((entry): entry is string => typeof entry === "string")
        : []
      const merged = [...new Set([...existing, ...added])].slice(0, RejectedParameters.MAX_PER_MODEL)
      if (merged.length === existing.length) return
      yield* settings.set("provider_unsupported_parameters", { ...rows, [key]: merged }).pipe(Effect.ignore)
      yield* Log.event("llm.parameter.refused", {
        "provider.model": key,
        "sampling.parameters": added.join(","),
      })
    })

    const stopPersisting = RejectedParameters.onLearned((model, added) => {
      Effect.runFork(persistRejections(`${model.provider}/${model.id}`, added))
    })
    yield* Effect.addFinalizer(() => Effect.sync(stopPersisting))

    const storedAcceptedEfforts = Effect.fnUntraced(function* () {
      const all: Record<string, unknown> = yield* settings.all().pipe(Effect.orElseSucceed(() => ({})))
      const stored = all["provider_reasoning_efforts"]
      return typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {}
    })

    const asEfforts = (value: unknown): readonly ReasoningEffort[] | undefined => {
      if (!Array.isArray(value)) return undefined
      const efforts = ReasoningEfforts.filter((effort) => value.includes(effort))
      return efforts.length > 0 ? efforts : undefined
    }

    const acceptedEffortsFor = Effect.fnUntraced(function* (model: ModelV2.Info) {
      return asEfforts((yield* storedAcceptedEfforts())[wireKey(model)])
    })

    const persistAcceptedEfforts = Effect.fnUntraced(function* (key: string, accepted: readonly ReasoningEffort[]) {
      const rows = yield* storedAcceptedEfforts()
      const current = asEfforts(rows[key])
      if (current !== undefined && current.length === accepted.length && current.every((e) => accepted.includes(e)))
        return
      yield* settings.set("provider_reasoning_efforts", { ...rows, [key]: [...accepted] }).pipe(Effect.ignore)
      yield* Log.event("llm.reasoning.effort.learned", {
        "provider.model": key,
        "reasoning.efforts": accepted.join(","),
      })
    })

    const stopPersistingAcceptedEfforts = EffortAcceptance.onLearned((model, accepted) => {
      Effect.runFork(persistAcceptedEfforts(`${model.provider}/${model.id}`, accepted))
    })
    yield* Effect.addFinalizer(() => Effect.sync(stopPersistingAcceptedEfforts))

    const base: Omit<Interface, "resolveWithDevice" | "resolve"> & {
      readonly resolve: (
        session: SessionSchema.Info,
        options?: { readonly requested?: boolean },
      ) => Effect.Effect<
        { readonly model: Model; readonly ran: ModelV2.Info; readonly substituted?: Substitution },
        Error
      >
    } = {
      observeServing: Effect.fn("SessionRunnerModel.observeServing")(function* (
        model: { readonly providerID: string; readonly id: string },
        servedBy: string,
      ) {
        yield* capabilities
          .forgetIfMoved(model.providerID, model.id, servedBy)
          .pipe(Effect.catchCause(() => Effect.succeed(false)))
      }),
      providerFailed: Effect.fn("SessionRunnerModel.providerFailed")(function* (model, at, fault, detail, options) {
        return yield* settings
          .update("provider_recovery", (current) =>
            ProviderRecovery.exhausted(ProviderRecovery.decode(current), model, at, fault, detail, options),
          )
          .pipe(
            Effect.as(true),
            Effect.catchCause(() => Effect.succeed(false)),
          )
      }),
      providerRecoveryFailures: Effect.fn("SessionRunnerModel.providerRecoveryFailures")(function* (model) {
        return yield* settings.all().pipe(
          Effect.map(
            (config) =>
              ProviderRecovery.decode(config["provider_recovery"])[ProviderRecovery.key(model)]?.failures ?? 0,
          ),
          Effect.catchCause(() => Effect.succeed(0)),
        )
      }),
      providerSucceeded: Effect.fn("SessionRunnerModel.providerSucceeded")(function* (model) {
        const at = yield* Clock.currentTimeMillis
        yield* settings
          .update("provider_recovery", (current) =>
            ProviderRecovery.served(ProviderRecovery.decode(current), model, at),
          )
          .pipe(Effect.ignore)
      }),
      assignedRecovered: Effect.fn("SessionRunnerModel.assignedRecovered")(function* (model) {
        const at = yield* Clock.currentTimeMillis
        const recovery = ProviderRecovery.decode((yield* settings.all())["provider_recovery"])
        return ProviderRecovery.provenAlive(recovery, model) && !ProviderRecovery.unavailable(recovery, model, at)
      }),
      dispatchAllowed: Effect.fn("SessionRunnerModel.dispatchAllowed")(function* (model) {
        return (yield* catalog.model.available()).some(
          (entry) => entry.providerID === model.providerID && entry.id === model.id,
        )
      }),
      guardDispatch: (model, attempt) =>
        Effect.gen(function* () {
          if (yield* base.dispatchAllowed(model)) return yield* attempt
          return yield* new ModelUnavailableError({ providerID: model.providerID, modelID: model.id })
        }),
      resolve: Effect.fn("SessionRunnerModel.resolve")(function* (
        session: SessionSchema.Info,
        options?: ResolveOptions,
      ) {
        const decision = yield* turnDecision(session, {
          requested: options?.requested,
          latch: true,
          report: true,
          recoveryWait: options?.recoveryWait,
          ...(options?.noSubstitute === undefined ? {} : { noSubstitute: options.noSubstitute }),
          ...(options?.sliceMs === undefined ? {} : { sliceMs: options.sliceMs }),
          ...(options?.sliceHeld === undefined ? {} : { sliceHeld: options.sliceHeld }),
        })
        const selected = decision.selected
        yield* ensureManagedModel(localModels, selected, Config.latest(yield* config.entries(), "local_model_catalog"))
        const provider = yield* catalog.provider.get(selected.providerID)
        const connection = yield* integrations.connection.active(
          provider?.integrationID ?? Integration.ID.make(selected.providerID),
        )
        const routed = yield* resolve(
          session,
          selected,
          connection ? yield* integrations.connection.resolve(connection) : undefined,
          yield* measuredChannel(selected),
          yield* repetitionFloorDisabled(selected.api.url),
          yield* sessionAffinityHeader(selected.api.url ?? providerUrl(provider)),
          yield* acceptedEffortsFor(selected),
          yield* rejectedParametersFor(selected),
        )
        return {
          model: routed,
          ran: selected,
          ...(decision.substituted === undefined ? {} : { substituted: decision.substituted }),
        }
      }),
      resolveDefault: Effect.fn("SessionRunnerModel.resolveDefault")(function* () {
        const sessionless = { model: undefined } as unknown as SessionSchema.Info
        let selected = yield* select(sessionless)
        if (!selected) {
          yield* plugins.ready.pipe(Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }))
          selected = yield* select(sessionless)
        }
        if (!selected)
          return yield* new NoDefaultModelError({
            reason: (yield* noRoutableModelReason()) ?? "the catalog offers no supported model",
          })
        yield* ensureManagedModel(localModels, selected, Config.latest(yield* config.entries(), "local_model_catalog"))
        const provider = yield* catalog.provider.get(selected.providerID)
        const connection = yield* integrations.connection.active(
          provider?.integrationID ?? Integration.ID.make(selected.providerID),
        )
        return yield* resolve(
          sessionless,
          selected,
          connection ? yield* integrations.connection.resolve(connection) : undefined,
          undefined,
          yield* repetitionFloorDisabled(selected.api.url),
          yield* sessionAffinityHeader(selected.api.url ?? providerUrl(provider)),
          yield* acceptedEffortsFor(selected),
          yield* rejectedParametersFor(selected),
        )
      }),
      taxonomy: Effect.fn("SessionRunnerModel.taxonomy")(function* (session) {
        const model = yield* turnModel(session).pipe(Effect.orElseSucceed(() => undefined))
        return model === undefined ? undefined : ModelTaxonomy.of(model)
      }),
      retryAttempts: Effect.fn("SessionRunnerModel.retryAttempts")(function* (session) {
        return (yield* turnModel(session).pipe(Effect.orElseSucceed(() => undefined)))?.retry?.attempts
      }),
      imageLimit: Effect.fn("SessionRunnerModel.imageLimit")(function* (session) {
        return (yield* turnModel(session).pipe(Effect.orElseSucceed(() => undefined)))?.limit?.images
      }),
      learnedImageLimit: Effect.fn("SessionRunnerModel.learnedImageLimit")(function* (model) {
        const all: Record<string, unknown> = yield* settings
          .all()
          .pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>))
        const stored = all["provider_media_limit"]
        if (typeof stored !== "object" || stored === null) return undefined
        const value = (stored as Record<string, unknown>)[`${model.providerID}/${model.id}`]
        return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined
      }),
      rememberImageLimit: Effect.fn("SessionRunnerModel.rememberImageLimit")(function* (model, limit) {
        const all: Record<string, unknown> = yield* settings
          .all()
          .pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>))
        const current = all["provider_media_limit"]
        const rows = typeof current === "object" && current !== null ? (current as Record<string, unknown>) : {}
        yield* settings
          .set("provider_media_limit", { ...rows, [`${model.providerID}/${model.id}`]: limit })
          .pipe(Effect.ignore)
      }),
      rememberRepetitionFloor: Effect.fn("SessionRunnerModel.rememberRepetitionFloor")(function* (endpoint) {
        const key = Endpoint.endpointKey(endpoint)
        if (key === undefined) return
        const all: Record<string, unknown> = yield* settings
          .all()
          .pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>))
        const current = all["provider_repetition_floor"]
        const rows = typeof current === "object" && current !== null ? (current as Record<string, unknown>) : {}
        yield* settings.set("provider_repetition_floor", { ...rows, [key]: true }).pipe(Effect.ignore)
      }),
      rememberSessionAffinity: Effect.fn("SessionRunnerModel.rememberSessionAffinity")(function* (endpoint, header) {
        yield* ProviderSession.persistAffinityHeader(settings, endpoint, header)
      }),
      capabilities: Effect.fn("SessionRunnerModel.capabilities")(function* (session) {
        return (yield* turnModel(session).pipe(Effect.orElseSucceed(() => undefined)))?.capabilities
      }),
      ref: Effect.fn("SessionRunnerModel.ref")(function* (session) {
        const model = yield* turnModel(session).pipe(Effect.orElseSucceed(() => undefined))
        return model === undefined ? undefined : { providerID: model.providerID, id: model.id }
      }),
      device: Effect.fn("SessionRunnerModel.device")(function* (session) {
        const model = yield* turnModel(session).pipe(Effect.orElseSucceed(() => undefined))
        if (model === undefined) return undefined
        const endpoints = yield* devices.endpoints()
        const declaredProfile = session.device === undefined ? undefined : yield* devices.profile(session.device)
        const placement = resolveDevicePlacement({
          selected: model,
          available: yield* catalog.model.available(),
          declared: session.device,
          declaredKnown: declaredProfile !== undefined,
          endpoints,
        })
        if (placement._tag === "refused") return undefined
        const profile = placement.key === session.device ? declaredProfile : yield* devices.profile(placement.key)
        return { key: placement.key, ...profile }
      }),
    }

    const turnDecision = Effect.fnUntraced(function* (
      session: SessionSchema.Info,
      options?: ResolveOptions & { readonly latch?: boolean; readonly report?: boolean },
    ) {
      const report = options?.report === true
      let substituted: Substitution | undefined
      let selected = yield* select(session, options)
      if (!selected && options?.latch === true) {
        yield* plugins.ready.pipe(Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }))
        selected = yield* select(session, options)
      }
      if (!selected && session.model) {
        const pinned = yield* catalog.model.get(session.model.providerID, session.model.id)
        const switchedOff = pinned !== undefined && !pinned.enabled
        if (options?.requested === true && !switchedOff)
          return yield* new ModelUnavailableError({
            providerID: session.model.providerID,
            modelID: session.model.id,
          })
        if (options?.noSubstitute === true)
          return yield* new ModelUnavailableError({
            providerID: session.model.providerID,
            modelID: session.model.id,
          })
        const recoveryForFallback = ProviderRecovery.decode((yield* settings.all())["provider_recovery"])
        const compatible = (entry: ModelV2.Info) =>
          ModelTaxonomy.autoSelectable(entry) &&
          supported(entry) &&
          ProviderRecovery.provenAlive(recoveryForFallback, entry) &&
          ProviderRecovery.capabilitiesMatch(pinned?.capabilities, entry.capabilities)
        const ranked = ownFallbackFirst(
          pinned,
          rankByCapability(pinned?.capabilities, (yield* catalog.model.available()).filter(compatible), yield* catalog.model.default()),
        )
        const usable = usableFallback({ fallback: ranked[0], available: ranked, supported: compatible })
        if (usable) {
          if (report)
            yield* Log.event("session.model.fallback", {
              "session.id": session.id,
              "model.requested": `${session.model.providerID}/${session.model.id}`,
              "model.used": `${usable.providerID}/${usable.id}`,
              "model.reason": switchedOff ? "disabled" : "unavailable",
            })
          substituted ??= {
            requested: { providerID: session.model.providerID, id: session.model.id },
            requestedName: pinned?.name?.trim() || String(session.model.id),
            reason: switchedOff ? "disabled" : "unavailable",
          }
          selected = usable
        } else
          return yield* new ModelUnavailableError({
            providerID: session.model.providerID,
            modelID: session.model.id,
          })
      }
      if (selected) {
        const at = yield* Clock.currentTimeMillis
        const recovery = ProviderRecovery.decode((yield* settings.all())["provider_recovery"])
        const selectedRecovery = recovery[ProviderRecovery.key(selected)]
        const unavailable = ProviderRecovery.unavailable(recovery, selected, at)
        const routeSick = (entry: ModelV2.Info) => {
          const row = recovery[ProviderRecovery.key(entry)]
          return ProviderRecovery.unavailable(recovery, entry, at) || (row === undefined && ModelHealth.sick(entry, at))
        }
        const heldOff = ProviderRecovery.substitutedHold(recovery, selected, at)
        const unproven = ProviderRecovery.awaitingProof(recovery, selected)
        const routeSickForSubstitution = (entry: ModelV2.Info) => routeSick(entry) || ProviderRecovery.substitutedHold(recovery, entry, at)
        const mayServeTraffic = (entry: ModelV2.Info) => ProviderRecovery.provenAlive(recovery, entry)
        if (routeSick(selected) || unproven || heldOff) {
          const required = selected.capabilities
          const available = yield* catalog.model.available()
          const healthyPool = ownFallbackFirst(
            selected,
            rankByCapability(
              required,
              available.filter(
                (entry) =>
                  ModelTaxonomy.autoSelectable(entry) &&
                  supported(entry) &&
                  mayServeTraffic(entry) &&
                  ProviderRecovery.capabilitiesMatch(required, entry.capabilities),
              ),
              yield* catalog.model.default(),
            ),
          )
          const healthy = healthyAlternative({
            selected,
            fallback: healthyPool[0],
            available: healthyPool,
            supported: (entry) =>
              ModelTaxonomy.autoSelectable(entry) &&
              supported(entry) &&
              mayServeTraffic(entry) &&
              ProviderRecovery.capabilitiesMatch(required, entry.capabilities),
            sick: routeSickForSubstitution,
            same: (a, b) => `${a.providerID}/${a.id}` === `${b.providerID}/${b.id}`,
          })
          const substitutePlacement =
            healthy === undefined
              ? undefined
              : yield* Effect.gen(function* () {
                  const endpoints = yield* devices.endpoints()
                  const declaredProfile =
                    session.device === undefined ? undefined : yield* devices.profile(session.device)
                  const placement = resolveDevicePlacement({
                    selected: healthy,
                    available,
                    declared: session.device,
                    declaredKnown: declaredProfile !== undefined,
                    endpoints,
                  })
                  if (placement._tag === "refused") return { key: undefined, minRunMs: SessionScheduler.DEFAULT_MIN_RUN_MS }
                  const profile =
                    placement.key === session.device ? declaredProfile : yield* devices.profile(placement.key)
                  return { key: placement.key, minRunMs: profile?.minRunMs ?? SessionScheduler.DEFAULT_MIN_RUN_MS }
                })
          const onlyTheHold = heldOff && !routeSick(selected) && !unproven
          const slicedOnSubstitute =
            !onlyTheHold || substitutePlacement?.key === undefined || options?.sliceHeld === undefined
              ? true
              : yield* options.sliceHeld(substitutePlacement.key)
          const keepAssigned = options?.noSubstitute === true || (onlyTheHold && !slicedOnSubstitute)
          if (healthy && !ProviderRecovery.seatReserved(recovery, selected) && !keepAssigned) {
            const demoted = selected
            if (selectedRecovery === undefined) {
              yield* settings
                .update("provider_recovery", (current) =>
                  ProviderRecovery.exhausted(
                    ProviderRecovery.decode(current),
                    demoted,
                    at,
                    "outage",
                    "unhealthy: the endpoint failed more than once inside the health window",
                  ),
                )
                .pipe(Effect.ignore)
            }
            if (report && selectedRecovery?.recoveredAt === undefined)
              yield* Log.event("session.model.fallback", {
                "session.id": session.id,
                "model.requested": `${selected.providerID}/${selected.id}`,
                "model.used": `${healthy.providerID}/${healthy.id}`,
                "model.reason": "unhealthy",
              })
            const substituteSlice =
              options?.sliceMs ?? substitutePlacement?.minRunMs ?? SessionScheduler.DEFAULT_MIN_RUN_MS
            yield* settings
              .update("provider_recovery", (current) =>
                ProviderRecovery.heldOnSubstitution(
                  ProviderRecovery.decode(current),
                  demoted,
                  at,
                  substituteSlice,
                ),
              )
              .pipe(
                Effect.catchCause(() => Effect.void),
                Effect.asVoid,
              )
            substituted ??= {
              requested: { providerID: selected.providerID, id: selected.id },
              requestedName: selected.name.trim() || String(selected.id),
              reason: "unhealthy",
              ...(selectedRecovery?.reason === undefined ? {} : { detail: selectedRecovery.reason }),
            }
            selected = healthy
          } else if (unavailable) {
            const compatible = [selected, ...available.filter(ModelTaxonomy.autoSelectable)].filter(
              (entry, index, all) =>
                supported(entry) &&
                ProviderRecovery.capabilitiesMatch(required, entry.capabilities) &&
                all.findIndex((other) => `${other.providerID}/${other.id}` === `${entry.providerID}/${entry.id}`) ===
                  index,
            )
            const probe = ProviderRecovery.earliest(recovery, compatible)
            if (probe === undefined || selectedRecovery === undefined)
              return yield* new ModelUnavailableError({ providerID: selected.providerID, modelID: selected.id })
            const delayMs = Math.max(0, probe.next - at)
            const waitingFor = selected
            yield* options?.recoveryWait?.started(delayMs) ?? Effect.void
            selected = yield* Effect.gen(function* () {
              for (;;) {
                const checkedAt = yield* Clock.currentTimeMillis
                const latest = ProviderRecovery.decode(yield* settings.get("provider_recovery"))
                if (latest[ProviderRecovery.key(waitingFor)] === undefined) {
                  ModelHealth.succeeded(waitingFor)
                  return waitingFor
                }
                if (!ProviderRecovery.unavailable(latest, waitingFor, checkedAt)) return waitingFor
                const latestProbe = ProviderRecovery.earliest(latest, compatible)
                if (latestProbe === undefined) return waitingFor
                if (!ProviderRecovery.unavailable(latest, latestProbe.model, checkedAt)) {
                  if (options?.noSubstitute === true || ProviderRecovery.seatReserved(latest, waitingFor)) {
                    yield* Effect.sleep(Duration.millis(RECOVERY_RECHECK_MS))
                    continue
                  }
                  substituted ??= {
                    requested: { providerID: waitingFor.providerID, id: waitingFor.id },
                    requestedName: waitingFor.name.trim() || String(waitingFor.id),
                    reason: "unavailable",
                    ...(latest[ProviderRecovery.key(latestProbe.model)]?.reason === undefined
                      ? {}
                      : { detail: latest[ProviderRecovery.key(latestProbe.model)]!.reason! }),
                  }
                  return latestProbe.model
                }
                yield* Effect.sleep(
                  Duration.millis(Math.min(RECOVERY_RECHECK_MS, Math.max(1, latestProbe.next - checkedAt))),
                )
              }
            }).pipe(
              Effect.ensuring(options?.recoveryWait?.ended() ?? Effect.void),
            )
          }
        }
      }
      if (!selected)
        return yield* new ModelNotSelectedError({ sessionID: session.id, reason: yield* noRoutableModelReason() })
      return { selected, ...(substituted === undefined ? {} : { substituted }) }
    })

    const turnModel = Effect.fnUntraced(function* (
      session: SessionSchema.Info,
      options?: ResolveOptions & { readonly latch?: boolean; readonly report?: boolean },
    ) {
      return (yield* turnDecision(session, options)).selected
    })

    const resolveWithDevice: Interface["resolveWithDevice"] = Effect.fn("SessionRunnerModel.resolveWithDevice")(
      function* (session, options) {
        if (session.device !== undefined && session.device !== "") {
          let selected = yield* select(session, options)
          if (!selected) {
            yield* plugins.ready.pipe(Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }))
            selected = yield* select(session, options)
          }
          const declaredProfile = yield* devices.profile(session.device)
          if (selected === undefined && session.model && options?.requested === true)
            return yield* new ModelUnavailableError({
              providerID: session.model.providerID,
              modelID: session.model.id,
            })
          if (selected === undefined && session.model)
            return yield* new DevicePinError({
              deviceID: session.device,
              providerID: session.model.providerID,
              modelID: session.model.id,
              reason: declaredProfile === undefined ? "unknown" : "incompatible",
            })
          if (selected === undefined)
            return yield* new ModelNotSelectedError({ sessionID: session.id, reason: yield* noRoutableModelReason() })

          const placement = resolveDevicePlacement({
            selected,
            available: yield* catalog.model.available(),
            declared: session.device,
            declaredKnown: declaredProfile !== undefined,
            endpoints: yield* devices.endpoints(),
          })
          if (placement._tag === "refused")
            return yield* new DevicePinError({
              deviceID: session.device,
              providerID: selected.providerID,
              modelID: selected.id,
              reason: placement.reason,
            })

          yield* ensureManagedModel(
            localModels,
            placement.model,
            Config.latest(yield* config.entries(), "local_model_catalog"),
          )
          const provider = yield* catalog.provider.get(placement.model.providerID)
          const connection = yield* integrations.connection.active(
            provider?.integrationID ?? Integration.ID.make(placement.model.providerID),
          )
          const routed = yield* resolve(
            session,
            placement.model,
            connection ? yield* integrations.connection.resolve(connection) : undefined,
            yield* measuredChannel(placement.model),
            yield* repetitionFloorDisabled(placement.model.api.url),
            yield* sessionAffinityHeader(placement.model.api.url ?? providerUrl(provider)),
            yield* acceptedEffortsFor(placement.model),
            yield* rejectedParametersFor(placement.model),
          )
          const endpointDeclared = DeviceRegistry.declaredDeviceFor(yield* devices.endpoints(), placement.model.api.url)
          const declared = declaredProfile ?? (endpointDeclared === undefined ? undefined : yield* devices.profile(endpointDeclared))
          const profile = DeviceRegistry.mergeProfiles(
            declared,
            yield* devices.profile(placement.key),
          )
          return { model: routed, device: { key: placement.key, ...profile }, ran: placement.model }
        }

        const resolved = yield* base.resolve(session, options)
        const endpoints = yield* devices.endpoints()
        const placement = resolveDevicePlacement({
          selected: resolved.ran,
          available: yield* catalog.model.available(),
          endpoints,
        })
        if (placement._tag === "refused")
          return { ...resolved, device: { key: `${resolved.model.provider}/${resolved.model.id}` } }
        const perModel = yield* devices.profile(placement.key)
        const endpointDeclared = DeviceRegistry.declaredDeviceFor(endpoints, resolved.ran.api.url)
        const endpointProfile =
          endpointDeclared === undefined ? undefined : yield* devices.profile(endpointDeclared)
        const profile = DeviceRegistry.mergeProfiles(endpointProfile, perModel)
        return { ...resolved, device: { key: placement.key, ...profile } }
      },
    )

    return Service.of({
      ...base,
      resolve: (session, options) => base.resolve(session, options).pipe(Effect.map((resolved) => resolved.model)),
      resolveWithDevice,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer: locationLayer,
  deps: [
    Catalog.node,
    Config.node,
    DeviceRegistry.node,
    SessionScheduler.node,
    Integration.node,
    LocalModelManager.node,
    PluginV2.node,
    ProviderCapabilityStore.node,
    SettingsConfigStore.node,
  ],
})
