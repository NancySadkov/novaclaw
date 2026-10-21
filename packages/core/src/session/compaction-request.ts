export * as SessionCompactionRequest from "./compaction-request"

import { eq, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import type { SessionSchema } from "./schema"
import { SessionCompactionRequestTable } from "./compaction-request.sql"

export type Mode = "fold" | "break"

export interface Interface {
  readonly request: (sessionID: SessionSchema.ID, mode?: Mode) => Effect.Effect<void>
  readonly consume: (sessionID: SessionSchema.ID) => Effect.Effect<Mode | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionCompactionRequest") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    return Service.of({
      request: (sessionID, mode = "fold") =>
        db
          .insert(SessionCompactionRequestTable)
          .values({ session_id: sessionID, requested_at: Date.now(), mode })
          // Re-pressing Compact is idempotent rather than an error: the user cannot see whether the
          // first press is still pending, so pressing twice must mean "yes, compact" and not "fail".
          .onConflictDoUpdate({
            target: SessionCompactionRequestTable.session_id,
            set: {
              requested_at: Date.now(),
              mode: sql`CASE WHEN ${SessionCompactionRequestTable.mode} = 'break' OR excluded.mode = 'break' THEN 'break' ELSE 'fold' END`,
            },
          })
          .run()
          .pipe(Effect.orDie, Effect.asVoid),
      consume: (sessionID) =>
        db
          .delete(SessionCompactionRequestTable)
          .where(eq(SessionCompactionRequestTable.session_id, sessionID))
          .returning({ mode: SessionCompactionRequestTable.mode })
          .all()
          // The DELETE is the consume: whoever removes the row is the one that runs the cycle, so two
          // drains racing cannot both compact.
          .pipe(
            Effect.map((rows) => rows[0]?.mode),
            Effect.orDie,
          ),
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Database.defaultLayer))

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
