export * as SessionEffectiveConfig from "./effective-config"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "../effect/app-node"
import {
  EFFECTIVE_CONFIG_DEFAULTS,
  agentOf,
  ownerAgentOf,
  resolveConfig,
  sessionConfigChain,
  type EffectiveConfig,
} from "./config-resolve"
import { AgentConfigStore } from "../agent-config-store"
import { AgentV2 } from "../agent"
import { AgentDefaults } from "./agent-defaults"
import { OfficerHarness } from "./officer-harness"
import type { ConfigAgent } from "../config/agent"
import type { SessionSchema } from "./schema"
import { SessionStore } from "./store"


export interface Resolution {
  readonly config: EffectiveConfig
  readonly defaults: EffectiveConfig
  readonly applied: readonly string[]
  readonly refused: readonly string[]
  readonly deferred: readonly string[]

  readonly agent?: { readonly id: string; readonly applied: readonly string[] }
}


export interface Interface {
  readonly resolution: (sessionID: SessionSchema.ID) => Effect.Effect<Resolution>
  readonly resolve: (sessionID: SessionSchema.ID) => Effect.Effect<EffectiveConfig>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionEffectiveConfig") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* SessionStore.Service
    const agents = yield* AgentConfigStore.Service

    const declaredFor = Effect.fn("SessionEffectiveConfig.agent")(function* (agentID: string) {
      const stored = yield* agents.agents()
      return AgentConfigStore.fold(stored[agentID] ?? [])
    })

    const resolution = Effect.fn("SessionEffectiveConfig.resolution")(function* (sessionID: SessionSchema.ID) {
      yield* sessions.get(sessionID)
      const chain = yield* sessionConfigChain(sessionID, (id) => sessions.get(id as SessionSchema.ID))
      const declaredAgentID = agentOf(chain)
      const agentID = declaredAgentID ?? AgentV2.DEFAULT_COLLEAGUE_ID
      const ownerColleague = yield* declaredFor(agentID)
      const colleague = ownerColleague
      const defaults = AgentDefaults.fold(EFFECTIVE_CONFIG_DEFAULTS, colleague as ConfigAgent.Info | undefined)
      const inherited = resolveConfig(defaults, chain)
      const ceoTools = OfficerHarness.withCeoDirectWorkDenials({
        isCeo: agentID === AgentV2.NOVA_ID,
        tools: inherited.tools,
      })
      const withCeiling = ceoTools === inherited.tools ? inherited : { ...inherited, tools: ceoTools }
      const resolved =
        agentID === AgentV2.OWNER_ID || AgentV2.kindOf(colleague) !== "agent"
          ? { ...withCeiling, shortChat: true }
          : withCeiling
      return {
        config: resolved,
        defaults,
        applied: [],
        refused: [],
        deferred: [],
        agent: { id: agentID, applied: AgentDefaults.declaredBy(colleague as ConfigAgent.Info | undefined) },
      } satisfies Resolution
    })

    return Service.of({
      resolution,
      resolve: Effect.fn("SessionEffectiveConfig.resolve")(function* (sessionID: SessionSchema.ID) {
        return (yield* resolution(sessionID)).config
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [SessionStore.node, AgentConfigStore.node],
})
