import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { PermissionRuleset } from "@novaclaw/schema/permission-ruleset"
import { Config } from "@/config/config"
import { serviceUse } from "@novaclaw/core/effect/service-use"

import { LLM, LLMError, Message, SystemPart } from "@novaclaw/llm"
import { Catalog } from "@novaclaw/core/catalog"
import { Integration } from "@novaclaw/core/integration"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { llmClient } from "@novaclaw/core/effect/app-node-platform"

import PROMPT_GENERATE from "./generate.txt"
import { Permission } from "@/permission"
import { pipe, sortBy, values } from "remeda"
import { Global } from "@novaclaw/core/global"
import path from "path"
import { Effect, Context, Layer, Schema } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { AbsolutePath, type DeepMutable } from "@novaclaw/core/schema"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ModelV2 } from "@novaclaw/core/model"
import { ModelTaxonomy } from "@novaclaw/core/model-taxonomy"
import { AgentV2 } from "@novaclaw/core/agent"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { ServerLocationServiceMap } from "@/location-service-map"
import { Location } from "@novaclaw/core/location"
import { PluginV2 } from "@novaclaw/core/plugin"

export const Info = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  mode: Schema.Literals(["subagent", "primary", "all"]),
  native: Schema.optional(Schema.Boolean),
  hidden: Schema.optional(Schema.Boolean),
  service: Schema.optional(Schema.Boolean),
  topP: Schema.optional(Schema.Finite),
  temperature: Schema.optional(Schema.Finite),
  color: Schema.optional(Schema.String),
  permission: PermissionRuleset.Ruleset,
  model: Schema.optional(
    Schema.Struct({
      modelID: ModelV2.ID,
      providerID: ProviderV2.ID,
    }),
  ),
  variant: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  options: Schema.Record(Schema.String, Schema.Unknown),
  steps: Schema.optional(Schema.Finite),
}).annotate({ identifier: "Agent" })
export type Info = DeepMutable<Schema.Schema.Type<typeof Info>>

const NATIVE_IDS = new Set(["nova", "owner"])

export function fromV2(info: AgentV2.Info): Info {
  return {
    name: info.id,
    description: info.description,
    mode: info.mode,
    native: NATIVE_IDS.has(info.id) || undefined,
    hidden: info.hidden,
    service: info.service,
    color: info.color,
    permission: (info.permissions ?? []).map((r) => ({ permission: r.action, pattern: r.resource, action: r.effect })),
    model: info.model ? { modelID: info.model.id, providerID: info.model.providerID } : undefined,
    variant: info.model?.variant,
    prompt: info.system,
    options: {},
    steps: info.steps,
  }
}

export const listV2 = Effect.gen(function* () {
  const plugins = yield* PluginV2.Service
  yield* plugins.wait(PluginV2.ID.make("agent"))
  yield* plugins.wait(PluginV2.ID.make("config-agent"))
  const agents = yield* AgentV2.Service.use((svc) => svc.all())
  return agents.map(fromV2)
})

const GeneratedAgent = Schema.Struct({
  identifier: Schema.String,
  whenToUse: Schema.String,
  systemPrompt: Schema.String,
})

export class ModelUnconfiguredError extends Schema.TaggedErrorClass<ModelUnconfiguredError>()(
  "Agent.ModelUnconfiguredError",
  { requested: Schema.optional(Schema.String) },
) {
  override get message() {
    return this.requested ? `Requested model is not available: ${this.requested}` : "No model is configured"
  }
}

export class GenerateOutputError extends Schema.TaggedErrorClass<GenerateOutputError>()("Agent.GenerateOutputError", {
  detail: Schema.String,
}) {
  override get message() {
    return `The model did not return a valid agent configuration: ${this.detail}`
  }
}

export type GenerateError =
  | ModelUnconfiguredError
  | GenerateOutputError
  | SessionRunnerModel.UnsupportedApiError
  | Integration.AuthorizationError
  | LLMError

const extractJsonObject = (text: string): string => {
  const trimmed = text.trim()
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  const body = (fence ? fence[1] : trimmed).trim()
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  return start !== -1 && end > start ? body.slice(start, end + 1) : body
}

export interface Interface {
  readonly get: (agent: string) => Effect.Effect<Info>
  readonly list: () => Effect.Effect<Info[]>
  readonly defaultInfo: () => Effect.Effect<Info>
  readonly defaultAgent: () => Effect.Effect<string>
  readonly generate: (input: {
    description: string
    model?: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
  }) => Effect.Effect<
    {
      identifier: string
      whenToUse: string
      systemPrompt: string
    },
    GenerateError
  >
}

type State = Omit<Interface, "generate">

export class Service extends Context.Service<Service, Interface>()("@novaclaw/Agent") {}

export const use = serviceUse(Service)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const locations = yield* LocationServiceMap.Service

    const state = yield* InstanceState.make<State>(
      Effect.fn("Agent.state")(function* (ctx) {
        const cfg = yield* config.get()
        const defaults = Permission.fromConfig({
          "*": "allow",
          plan_enter: "deny",
          plan_exit: "deny",
          read: {
            "*": "allow",
            "*.env": "ask",
            "*.env.*": "ask",
            "*.env.example": "allow",
          },
        })

        const user = (cfg.permissions ?? []).map((r) => ({
          permission: r.action,
          pattern: r.resource,
          action: r.effect,
        }))

        const agents: Record<string, Info> = {}

        for (const [key, value] of Object.entries(cfg.agents ?? {})) {
          if (AgentV2.RETIRED_ROLE_IDS.has(key)) continue
          if (value.disabled) {
            delete agents[key]
            continue
          }
          let item = agents[key]
          if (!item)
            item = agents[key] = {
              name: key,
              mode: "all",
              permission: Permission.merge(defaults, user),
              options: {},
              native: false,
            }
          if (value.model) item.model = ModelV2.parse(value.model)
          item.variant = value.variant ?? item.variant
          item.prompt = value.system ?? item.prompt
          item.description = value.description ?? item.description
          item.mode = value.mode ?? item.mode
          item.color = value.color ?? item.color
          item.hidden = value.hidden ?? item.hidden
          item.steps = value.steps ?? item.steps
          item.permission = Permission.merge(
            item.permission,
            (value.permissions ?? []).map((r) => ({ permission: r.action, pattern: r.resource, action: r.effect })),
          )
        }

        const get = Effect.fnUntraced(function* (agent: string) {
          return agents[agent]
        })

        const list = Effect.fnUntraced(function* () {
          const cfg = yield* config.get()
          return pipe(
            agents,
            values(),
            sortBy(
              [(x) => (cfg.default_agent ? x.name === cfg.default_agent : x.name === "build"), "desc"],
              [(x) => x.name, "asc"],
            ),
          )
        })

        const defaultInfo = Effect.fnUntraced(function* () {
          const c = yield* config.get()
          if (c.default_agent) {
            const agent = agents[c.default_agent]
            if (!agent) throw new Error(`default agent "${c.default_agent}" not found`)
            if (agent.mode === "subagent") throw new Error(`default agent "${c.default_agent}" is a subagent`)
            if (agent.hidden === true) throw new Error(`default agent "${c.default_agent}" is hidden`)
            return agent
          }
          const visible = Object.values(agents).find((a) => a.mode !== "subagent" && a.hidden !== true)
          if (!visible) throw new Error("no primary visible agent found")
          return visible
        })

        const defaultAgent = Effect.fnUntraced(function* () {
          return (yield* defaultInfo()).name
        })

        return {
          get,
          list,
          defaultInfo,
          defaultAgent,
        } satisfies State
      }),
    )

    return Service.of({
      get: Effect.fn("Agent.get")(function* (agent: string) {
        return yield* InstanceState.useEffect(state, (s) => s.get(agent))
      }),
      list: Effect.fn("Agent.list")(function* () {
        return yield* InstanceState.useEffect(state, (s) => s.list())
      }),
      defaultInfo: Effect.fn("Agent.defaultInfo")(function* () {
        return yield* InstanceState.useEffect(state, (s) => s.defaultInfo())
      }),
      defaultAgent: Effect.fn("Agent.defaultAgent")(function* () {
        return yield* InstanceState.useEffect(state, (s) => s.defaultAgent())
      }),
      generate: Effect.fn("Agent.generate")(function* (input: {
        description: string
        model?: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
      }) {
        const directory = yield* InstanceState.directory
        const system = [PROMPT_GENERATE]
        const existing = yield* InstanceState.useEffect(state, (s) => s.list())

        return yield* Effect.gen(function* () {
          const catalog = yield* Catalog.Service
          const integrations = yield* Integration.Service

          const selected = input.model
            ? (yield* catalog.model.available()).find(
                (m) => m.providerID === input.model!.providerID && m.id === input.model!.modelID,
              )
            : yield* Effect.gen(function* () {
                const preferred = yield* catalog.model.default()
                if (preferred && SessionRunnerModel.supported(preferred)) return preferred
                return (yield* catalog.model.available()).find(
                  (model) => ModelTaxonomy.autoSelectable(model) && SessionRunnerModel.supported(model),
                )
              })
          if (!selected)
            return yield* new ModelUnconfiguredError({
              requested: input.model ? `${input.model.providerID}/${input.model.modelID}` : undefined,
            })

          const provider = yield* catalog.provider.get(selected.providerID)
          const connection = yield* integrations.connection.active(
            provider?.integrationID ?? Integration.ID.make(selected.providerID),
          )
          const credential = connection ? yield* integrations.connection.resolve(connection) : undefined
          const model = yield* SessionRunnerModel.fromCatalogModel(selected, credential)

          const response = yield* LLM.generate(
            LLM.request({
              model,
              system: system.map((content) => SystemPart.make(content)),
              messages: [
                Message.user(
                  `Create an agent configuration based on this request: "${input.description}".\n\nIMPORTANT: The following identifiers already exist and must NOT be used: ${existing
                    .map((i) => i.name)
                    .join(", ")}\n  Return ONLY the JSON object, no other text, do not wrap in backticks`,
                ),
              ],
              generation: { temperature: 0.3 },
            }),
          )

          const parsed = yield* Effect.try({
            try: () => JSON.parse(extractJsonObject(response.text)) as unknown,
            catch: (error) =>
              new GenerateOutputError({ detail: error instanceof Error ? error.message : String(error) }),
          })
          return yield* Schema.decodeUnknownEffect(GeneratedAgent)(parsed).pipe(
            Effect.mapError((error) => new GenerateOutputError({ detail: String(error) })),
          )
        }).pipe(
          Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
          Effect.provide(AppNodeBuilder.build(llmClient)),
        )
      }),
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(Config.defaultLayer),
  Layer.provide(ServerLocationServiceMap.layer),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [Config.node, ServerLocationServiceMap.node],
})

export * as Agent from "./agent"
