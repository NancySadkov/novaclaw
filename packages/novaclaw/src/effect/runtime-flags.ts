import { Cause, Config, ConfigProvider, Context, Effect, Exit, Layer, Option } from "effect"
import { ConfigService } from "@/effect/config-service"
import { Log } from "@novaclaw/schema/log"

const bool = (name: string) => Config.boolean(name).pipe(Config.withDefault(false))
const positiveInteger = (name: string) =>
  Config.number(name).pipe(
    Config.map((value) => (Number.isInteger(value) && value > 0 ? value : undefined)),
    Config.orElse(() => Config.succeed(undefined)),
  )
const experimental = bool("NOVACLAW_EXPERIMENTAL")
const enabledByExperimental = (name: string) =>
  Config.all({ experimental, enabled: Config.boolean(name).pipe(Config.option) }).pipe(
    Config.map((flags) => Option.getOrElse(flags.enabled, () => flags.experimental)),
  )

const fields = {
  disableEmbeddedWebUi: bool("NOVACLAW_DISABLE_EMBEDDED_WEB_UI"),
  disableClaudeCodePrompt: Config.all({
    broad: bool("NOVACLAW_DISABLE_CLAUDE_CODE"),
    direct: bool("NOVACLAW_DISABLE_CLAUDE_CODE_PROMPT"),
  }).pipe(Config.map((flags) => flags.broad || flags.direct)),
  enableExa: Config.all({
    experimental,
    enabled: bool("NOVACLAW_ENABLE_EXA"),
    legacy: bool("NOVACLAW_EXPERIMENTAL_EXA"),
  }).pipe(Config.map((flags) => flags.experimental || flags.enabled || flags.legacy)),
  enableParallel: Config.all({
    enabled: bool("NOVACLAW_ENABLE_PARALLEL"),
    legacy: bool("NOVACLAW_EXPERIMENTAL_PARALLEL"),
  }).pipe(Config.map((flags) => flags.enabled || flags.legacy)),
  enableExperimentalModels: bool("NOVACLAW_ENABLE_EXPERIMENTAL_MODELS"),
  experimentalReferences: enabledByExperimental("NOVACLAW_EXPERIMENTAL_REFERENCES"),
  experimentalBackgroundSubagents: enabledByExperimental("NOVACLAW_EXPERIMENTAL_BACKGROUND_SUBAGENTS"),
  experimentalOxfmt: enabledByExperimental("NOVACLAW_EXPERIMENTAL_OXFMT"),
  experimentalPlanMode: enabledByExperimental("NOVACLAW_EXPERIMENTAL_PLAN_MODE"),
  experimentalEventSystem: enabledByExperimental("NOVACLAW_EXPERIMENTAL_EVENT_SYSTEM"),
  experimentalWorkspaces: enabledByExperimental("NOVACLAW_EXPERIMENTAL_WORKSPACES"),
  experimentalIconDiscovery: enabledByExperimental("NOVACLAW_EXPERIMENTAL_ICON_DISCOVERY"),
  outputTokenMax: positiveInteger("NOVACLAW_EXPERIMENTAL_OUTPUT_TOKEN_MAX"),
  bashDefaultTimeoutMs: positiveInteger("NOVACLAW_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS"),
  experimentalNativeLlm: bool("NOVACLAW_EXPERIMENTAL_NATIVE_LLM"),
  experimentalWebSockets: bool("NOVACLAW_EXPERIMENTAL_WEBSOCKETS"),
  client: Config.string("NOVACLAW_CLIENT").pipe(Config.withDefault("cli")),
} as const

export class Service extends ConfigService.Service<Service>()("@novaclaw/RuntimeFlags", fields) {}

export type Info = Context.Service.Shape<typeof Service>

const noEnvironment = ConfigProvider.fromUnknown({})

export interface FlagFault {
  readonly field: string
  readonly variables: readonly string[]
  readonly cause: string
}

export interface Resolution {
  readonly flags: Info
  readonly faults: readonly FlagFault[]
}

const variablesOf = (config: Config.Config<unknown>): readonly string[] => {
  const seen = new Set<string>()
  const recorder = ConfigProvider.make((path) => {
    seen.add(path.map(String).join("_"))
    return Effect.succeed(undefined)
  })
  try {
    Effect.runSync(Effect.exit(config.pipe(Effect.provideService(ConfigProvider.ConfigProvider, recorder))))
  } catch {
    return []
  }
  return [...seen].sort()
}

export const resolve: Effect.Effect<Resolution> = Effect.gen(function* () {
  const flags: Record<string, unknown> = {}
  const faults: FlagFault[] = []
  const declarations = Object.entries(fields) as ReadonlyArray<readonly [string, Config.Config<unknown>]>
  for (const [field, config] of declarations) {
    const attempt = yield* Effect.exit(config)
    if (Exit.isSuccess(attempt)) {
      flags[field] = attempt.value
      continue
    }
    const fallback = yield* Effect.exit(config.pipe(Effect.provideService(ConfigProvider.ConfigProvider, noEnvironment)))
    flags[field] = Exit.isSuccess(fallback) ? fallback.value : undefined
    faults.push({ field, variables: variablesOf(config), cause: Cause.pretty(attempt.cause) })
  }
  return { flags: flags as Info, faults }
})

const announced = Effect.flatMap(resolve, (resolution) =>
  resolution.faults.length === 0
    ? Effect.succeed(resolution.flags)
    : Log.event("instance.flags.parse.failed", {
        "instance.flags": resolution.faults.flatMap((fault) => fault.variables).join(","),
        "instance.cause": resolution.faults.map((fault) => `${fault.field}: ${fault.cause}`).join(" | "),
      }).pipe(Effect.as(resolution.flags)),
)

export const defaultLayer = Layer.effect(Service, Effect.map(announced, Service.of))

const emptyConfigLayer = defaultLayer.pipe(Layer.provide(ConfigProvider.layer(noEnvironment)))

export const layer = (overrides: Partial<Info> = {}) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const flags = yield* Service
      return Service.of({ ...flags, ...overrides })
    }),
  ).pipe(Layer.provide(emptyConfigLayer))

export const node = LayerNode.make({ service: Service, layer: defaultLayer, deps: [] })

export * as RuntimeFlags from "./runtime-flags"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
