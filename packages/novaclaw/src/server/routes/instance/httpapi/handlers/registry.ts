import { DbRegistry } from "@novaclaw/core/db-registry"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { DbRegistryView } from "@novaclaw/core/db-registry-view"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { InvalidRequestError } from "../errors"

export const registryHandlers = HttpApiBuilder.group(InstanceHttpApi, "registry", (handlers) =>
  Effect.gen(function* () {
    const mapError = <A, R>(effect: Effect.Effect<A, DbRegistry.RegistryError, R>) =>
      effect.pipe(
        Effect.catchTag("DbRegistry.RegistryError", (error) =>
          Effect.fail(new InvalidRequestError({ message: error.message })),
        ),
      )

    const settings = yield* SettingsConfigStore.Service

    const writerTier = Effect.fn("RegistryHttpApi.writer")(function* () {
      const stored = yield* settings.all()
      const tier: DbRegistry.Writer = stored.expertise === "developer" ? "developer" : "agent"
      return tier
    })

    return handlers
      .handle(
        "tables",
        Effect.fn("RegistryHttpApi.tables")(function* () {
          return yield* DbRegistry.tables()
        }),
      )
      .handle(
        "rows",
        Effect.fn("RegistryHttpApi.rows")(function* (ctx) {
          const writer = yield* writerTier()
          if (
            writer === "agent" &&
            DbRegistry.configBackedTables().has(ctx.query.table) &&
            !DbRegistryView.configRoutes().has(ctx.query.table)
          )
            return yield* new InvalidRequestError({
              message:
                `"${ctx.query.table}" holds configuration and there is no redaction route for it, so it ` +
                `will not be read back at this tier. Use \`configure\` — {"op":"read"} shows what this ` +
                `instance stores, with credentials redacted.`,
            })
          const page = yield* mapError(
            DbRegistry.rows({ table: ctx.query.table, limit: ctx.query.limit, offset: ctx.query.offset }),
          )
          return writer === "agent" ? DbRegistryView.redactPage(page) : page
        }),
      )
      .handle(
        "updateRow",
        Effect.fn("RegistryHttpApi.updateRow")(function* (ctx) {
          const writer = yield* writerTier()
          yield* mapError(
            DbRegistry.updateRow({
              table: ctx.payload.table,
              rowid: ctx.payload.rowid,
              values: ctx.payload.values,
              writer,
            }),
          )
          return true
        }),
      )
      .handle(
        "insertRow",
        Effect.fn("RegistryHttpApi.insertRow")(function* (ctx) {
          const writer = yield* writerTier()
          yield* mapError(DbRegistry.insertRow({ table: ctx.payload.table, values: ctx.payload.values, writer }))
          return true
        }),
      )
      .handle(
        "deleteRow",
        Effect.fn("RegistryHttpApi.deleteRow")(function* (ctx) {
          const writer = yield* writerTier()
          yield* mapError(DbRegistry.deleteRow({ table: ctx.payload.table, rowid: ctx.payload.rowid, writer }))
          return true
        }),
      )
  }),
)
