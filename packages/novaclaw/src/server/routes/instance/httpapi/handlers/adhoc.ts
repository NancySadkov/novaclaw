import { AdhocTools } from "@novaclaw/core/adhoc-tools"
import { Global } from "@novaclaw/core/global"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { notFound } from "../errors"

export const adhocHandlers = HttpApiBuilder.group(InstanceHttpApi, "adhoc", (handlers) =>
  Effect.gen(function* () {
    const settingsStore = yield* SettingsConfigStore.Service
    const sessionStoreRoot = AdhocTools.storeRootIn((yield* Global.Service).data)
    return handlers
      .handle(
        "list",
        Effect.fn("AdhocHttpApi.list")(function* (ctx) {
          return yield* Effect.promise(() =>
            AdhocTools.listSessionRecipes(ctx.params.sessionID, { root: sessionStoreRoot }),
          )
        }),
      )
      .handle(
        "discard",
        Effect.fn("AdhocHttpApi.discard")(function* (ctx) {
          const removed = yield* Effect.promise(() =>
            AdhocTools.removeSessionRecipe(ctx.params.sessionID, ctx.params.name, { root: sessionStoreRoot }),
          )
          return { removed }
        }),
      )
      .handle(
        "promote",
        Effect.fn("AdhocHttpApi.promote")(function* (ctx) {
          const recipes = yield* Effect.promise(() =>
            AdhocTools.listSessionRecipes(ctx.params.sessionID, { root: sessionStoreRoot }),
          )
          const recipe = recipes.find((item) => item.name === ctx.params.name)
          if (!recipe)
            return yield* Effect.fail(
              notFound(`No recipe "${ctx.params.name}" defined in session ${ctx.params.sessionID}`),
            )
          const current = ((yield* settingsStore.all()).adhoc_tools ?? []) as Array<{ name: string }>
          const next = [
            ...current.filter((item) => item.name !== recipe.name),
            { name: recipe.name, description: recipe.description, manual: recipe.manual },
          ]
          yield* settingsStore.set("adhoc_tools", next)
          return { promoted: "adhoc_tools" }
        }),
      )
  }),
)
