export * as AdhocGuidance from "./guidance"

import { makeLocationNode } from "../effect/app-node"
import { Context, Effect, Layer, Schema } from "effect"
import { Session } from "@novaclaw/schema/session"
import { listSessionRecipes, mergeRecipes, storeRootIn, type Recipe } from "../adhoc-tools"
import { Global } from "../global"
import { SessionEffectiveConfig } from "../session/effective-config"
import { SystemContext } from "../system-context/index"
import { Log } from "@novaclaw/schema/log"

const Summary = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
})
type Summary = typeof Summary.Type

const render = (tools: ReadonlyArray<Summary>) =>
  [
    "Ad-hoc tools are named recipes you run yourself through bash/curl (they are not tool-call",
    "functions). Before first use, call `tool_manual` with the tool's name to get its manual —",
    "the API shape and examples. You can also define new recipes for this session with",
    "`define_tool` when you work out a reusable command or API call.",
    ...(tools.length === 0
      ? ["No ad-hoc tools are currently configured."]
      : ["<adhoc_tools>", ...tools.map((tool) => `  ${tool.name} — ${tool.description}`), "</adhoc_tools>"]),
  ].join("\n")

export interface Interface {
  readonly load: (sessionID: Session.ID) => Effect.Effect<SystemContext.SystemContext>
  readonly configured: () => Effect.Effect<Recipe[]>
  readonly forSession: (sessionID: Session.ID) => Effect.Effect<Recipe[]>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/AdhocGuidance") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const global = yield* Global.Service
    const sessionStoreRoot = storeRootIn(global.data)
    const effective = yield* SessionEffectiveConfig.Service

    const configured = Effect.fn("AdhocGuidance.configured")(function* () {
      return mergeRecipes()
    })

    const readSession = (sessionID: Session.ID) =>
      Effect.tryPromise(() => listSessionRecipes(sessionID, { root: sessionStoreRoot })).pipe(
        Effect.catch((cause) =>
          Log.event("tool.adhoc.read.failed", { "session.id": sessionID, "tool.cause": Log.fault(cause) }).pipe(
            Effect.as([] as Recipe[]),
          ),
        ),
      )

    const forSession = Effect.fn("AdhocGuidance.forSession")(function* (sessionID: Session.ID) {
      const resolved = yield* effective.resolve(sessionID)
      const officer: Recipe[] = (resolved.adhocTools ?? []).map((recipe) => ({
        name: recipe.name,
        description: recipe.description,
        manual: recipe.manual ?? "",
        ...(recipe.enabled === undefined ? {} : { enabled: recipe.enabled }),
      }))
      return mergeRecipes(yield* configured(), officer, yield* readSession(sessionID))
    })

    return Service.of({
      configured,
      forSession,
      load: Effect.fn("AdhocGuidance.load")(function* (sessionID: Session.ID) {
        const available = (yield* forSession(sessionID)).map((recipe) => ({
          name: recipe.name,
          description: recipe.description,
        }))
        return SystemContext.make({
          key: SystemContext.Key.make("core/adhoc-tools"),
          codec: Schema.toCodecJson(Schema.Array(Summary)),
          load: Effect.succeed(available),
          baseline: render,
          update: (_previous, current) =>
            ["The available ad-hoc tools have changed. This list supersedes the previous one.", render(current)].join(
              "\n",
            ),
          removed: () => "Ad-hoc tool guidance is no longer available. Do not use previously listed recipes.",
        })
      }),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Global.node, SessionEffectiveConfig.node],
})
