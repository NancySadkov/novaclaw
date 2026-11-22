export * as ClientState from "./client-state"

import { and, eq } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { ClientStateTable } from "./client-state.sql"

export const MAX_SCOPE_LENGTH = 128

export const MAX_KEY_LENGTH = 256

export const MAX_VALUE_BYTES = 4 * 1024 * 1024

export const MAX_KEYS_PER_SCOPE = 2_000

const NAME = /^[A-Za-z0-9._:\-]+$/

export class ClientStateError extends Schema.TaggedErrorClass<ClientStateError>()("ClientState.ClientStateError", {
  message: Schema.String,
}) {}

export const validScope = (scope: string): boolean => scope.length > 0 && scope.length <= MAX_SCOPE_LENGTH && NAME.test(scope)

export const validKey = (key: string): boolean => key.length > 0 && key.length <= MAX_KEY_LENGTH && !/[\u0000-\u001f]/.test(key)

export interface Interface {
  readonly read: (scope: string) => Effect.Effect<Readonly<Record<string, string>>, ClientStateError>
  readonly write: (scope: string, key: string, value: string) => Effect.Effect<void, ClientStateError>
  readonly remove: (scope: string, key: string) => Effect.Effect<void, ClientStateError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ClientState") {}

const refuse = (message: string) => Effect.fail(new ClientStateError({ message }))

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    const check = (scope: string, key?: string) => {
      if (!validScope(scope)) return refuse(`Not a client state scope: ${JSON.stringify(scope.slice(0, 40))}`)
      if (key !== undefined && !validKey(key)) return refuse(`Not a client state key: ${JSON.stringify(key.slice(0, 40))}`)
      return Effect.void
    }

    return Service.of({
      read: Effect.fn("ClientState.read")(function* (scope: string) {
        yield* check(scope)
        const rows = yield* db
          .select({ key: ClientStateTable.key, value: ClientStateTable.value })
          .from(ClientStateTable)
          .where(eq(ClientStateTable.scope, scope))
          .all()
          .pipe(Effect.orDie)
        return Object.fromEntries(rows.map((row) => [row.key, row.value]))
      }),

      write: Effect.fn("ClientState.write")(function* (scope: string, key: string, value: string) {
        yield* check(scope, key)
        if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES)
          return yield* refuse(`The value for ${key} is larger than ${MAX_VALUE_BYTES / 1024 / 1024} MB.`)
        const existing = yield* db
          .select({ key: ClientStateTable.key })
          .from(ClientStateTable)
          .where(eq(ClientStateTable.scope, scope))
          .all()
          .pipe(Effect.orDie)
        if (existing.length >= MAX_KEYS_PER_SCOPE && !existing.some((row) => row.key === key))
          return yield* refuse(`The scope ${scope} already holds ${MAX_KEYS_PER_SCOPE} keys.`)
        yield* db
          .insert(ClientStateTable)
          .values({ scope, key, value, time_updated: Date.now() })
          .onConflictDoUpdate({
            target: [ClientStateTable.scope, ClientStateTable.key],
            set: { value, time_updated: Date.now() },
          })
          .run()
          .pipe(Effect.orDie)
      }),

      remove: Effect.fn("ClientState.remove")(function* (scope: string, key: string) {
        yield* check(scope, key)
        yield* db
          .delete(ClientStateTable)
          .where(and(eq(ClientStateTable.scope, scope), eq(ClientStateTable.key, key)))
          .run()
          .pipe(Effect.orDie)
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
